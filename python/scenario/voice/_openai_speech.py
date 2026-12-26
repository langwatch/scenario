"""
OpenAI text-to-speech over the Realtime API.

OpenAI has no model left for ``/v1/audio/speech`` after 6 January 2027, and
names ``OPENAI_TTS_MODEL`` on the Realtime API as the replacement. So each line
opens one short WebSocket session, asks the model to read the text out loud,
and collects raw PCM16 @ 24kHz mono, matching our internal AudioChunk.

The session is minted the same way as in ``OpenAIRealtimeAgentAdapter``, so
``OPENAI_BASE_URL`` and a gateway's budget apply to speech too.

A Realtime model is told to read the text, not forced to. When what it says is
far from the text, a warning is logged.

Port of ``javascript/src/voice/tts/openai-tts.ts``; the two SDKs keep the same
semantics on purpose.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
from collections import Counter
from typing import Any, Dict, Tuple

from ..config.voice_models import OPENAI_TTS_MODEL
from .broker import (
    REALTIME_MINT_PATH,
    REALTIME_URL_TEMPLATE,
    accumulate_realtime_usage,
    mint_openai_realtime_session,
    report_openai_realtime_usage,
    resolve_realtime_mint_endpoint,
    warn_direct_dial_fallback,
    zero_realtime_usage,
)


logger = logging.getLogger("scenario.voice.openai_speech")

#: How long the socket may stay silent before the line is given up on.
IDLE_TIMEOUT_S = 30.0

#: Below this similarity the model said something else than the text.
MIN_SPOKEN_SIMILARITY = 0.5

#: The speech endpoint's voices that the Realtime API does not have, and the
#: voice used in their place, so existing ``openai/nova`` setups keep running.
REPLACED_VOICES: Dict[str, str] = {
    "fable": "ballad",
    "nova": "marin",
    "onyx": "cedar",
}

_warned_voices: set[str] = set()


async def speak(text: str, voice: str) -> bytes:
    """Read ``text`` out loud and return PCM16 @ 24kHz mono bytes."""
    endpoint = resolve_realtime_mint_endpoint()
    realtime_key = os.environ.get("OPENAI_REALTIME_API_KEY")
    socket_key = realtime_key or os.environ.get("OPENAI_API_KEY", "")
    session_id = ""
    if endpoint is not None:
        minted = await mint_openai_realtime_session(endpoint, OPENAI_TTS_MODEL)
        if minted.minted:
            socket_key = minted.credential
            session_id = minted.session_id
        else:
            warn_direct_dial_fallback(
                endpoint.base_url,
                REALTIME_MINT_PATH,
                "OPENAI_REALTIME_API_KEY" if realtime_key else "OPENAI_API_KEY",
            )
    if not socket_key:
        raise RuntimeError("OpenAI TTS: no API key. Set OPENAI_API_KEY.")

    # Starts at zero so a line that fails still closes its gateway session.
    usage = zero_realtime_usage()
    try:
        response, pcm, transcript = await _read_aloud(
            socket_key, text, _realtime_voice(voice)
        )
        usage = accumulate_realtime_usage(usage, response.get("usage") or {})
        if response.get("status") != "completed":
            raise RuntimeError(
                f"OpenAI TTS: response {response.get('status')}: "
                f"{json.dumps(response.get('status_details'))}"
            )
        if not pcm:
            raise RuntimeError("OpenAI TTS: the model returned no audio")
    finally:
        if endpoint is not None:
            error = await report_openai_realtime_usage(endpoint, session_id, usage)
            if error is not None:
                logger.debug("OpenAI TTS: usage report failed: %r", error)

    if transcript and spoken_similarity(text, transcript) < MIN_SPOKEN_SIMILARITY:
        logger.warning(
            "OpenAI TTS said something else than the text. Text: %r. Spoken: %r",
            text,
            transcript,
        )
    return pcm


def spoken_similarity(a: str, b: str) -> float:
    """Share of letter pairs two texts have in common, ignoring case and
    punctuation."""

    def pairs(value: str) -> Counter[str]:
        chars = "".join(char for char in value.lower() if char.isalnum())
        if len(chars) < 2:
            return Counter(chars)
        return Counter(chars[i : i + 2] for i in range(len(chars) - 1))

    left, right = pairs(a), pairs(b)
    total = sum(left.values()) + sum(right.values())
    if total == 0:
        return 1.0
    return 2 * sum((left & right).values()) / total


def _realtime_voice(voice: str) -> str:
    replacement = REPLACED_VOICES.get(voice)
    if replacement is None:
        return voice
    if voice not in _warned_voices:
        _warned_voices.add(voice)
        logger.warning(
            "OpenAI voice %r does not exist on the Realtime API; using %r. "
            "Set 'openai/%s' to silence this warning.",
            voice,
            replacement,
            replacement,
        )
    return replacement


def _read_aloud_instructions(text: str) -> str:
    return (
        "You are a text-to-speech engine. Read the text below out loud, exactly "
        "as written and in the language it is written in. Do not answer it, "
        "comment on it or translate it, and do not add, drop or change any "
        f"words. Say exactly the following:\n{text}"
    )


async def _read_aloud(
    socket_key: str, text: str, voice: str
) -> Tuple[Dict[str, Any], bytes, str]:
    """Run one response over an authorised socket.

    Returns the finished response, the PCM16 audio and what the model says it
    said.
    """
    import websockets

    audio = bytearray()
    transcript = ""
    async with websockets.connect(
        REALTIME_URL_TEMPLATE.format(model=OPENAI_TTS_MODEL),
        additional_headers={"Authorization": f"Bearer {socket_key}"},
    ) as ws:
        await ws.send(
            json.dumps(
                {
                    "type": "session.update",
                    "session": {
                        "type": "realtime",
                        "audio": {
                            "output": {
                                "format": {"type": "audio/pcm", "rate": 24000},
                                "voice": voice,
                            }
                        },
                    },
                }
            )
        )
        await ws.send(
            json.dumps(
                {
                    "type": "response.create",
                    "response": {
                        "conversation": "none",
                        "input": [],
                        "output_modalities": ["audio"],
                        "instructions": _read_aloud_instructions(text),
                    },
                }
            )
        )
        while True:
            try:
                raw = await asyncio.wait_for(ws.recv(), IDLE_TIMEOUT_S)
            except websockets.ConnectionClosed as closed:
                raise RuntimeError(
                    f"OpenAI TTS: socket closed before the line was finished: {closed}"
                ) from closed
            event = json.loads(raw)
            event_type = event.get("type")
            if event_type == "response.output_audio.delta":
                audio += base64.b64decode(event.get("delta", ""))
            elif event_type == "response.output_audio_transcript.done":
                transcript = event.get("transcript") or ""
            elif event_type == "error":
                detail = event.get("error") or {}
                raise RuntimeError(
                    f"OpenAI TTS: {detail.get('message') or 'server error'}"
                )
            elif event_type == "response.done":
                # PCM16 is 2 bytes/sample; an odd trailing byte cannot be played.
                pcm = bytes(audio[: len(audio) - len(audio) % 2])
                return event.get("response") or {}, pcm, transcript
