"""
OpenAI text-to-speech over the Realtime API.

OpenAI has no model left for ``/v1/audio/speech`` after 6 January 2027, and
names ``OPENAI_TTS_MODEL`` on the Realtime API as the replacement. So each line
opens one short WebSocket session, asks the model to read the text out loud,
and collects raw PCM16 @ 24kHz mono, matching our internal AudioChunk.

The session is minted at ``OPENAI_BASE_URL``, as in
``OpenAIRealtimeAgentAdapter``, so a gateway's budget applies to speech too.
``resolve_realtime_url`` says where the audio itself goes.

A Realtime model is told to read the text, not forced to. When what it says is
not the text, the line is asked for again, and after ``MAX_ATTEMPTS`` it fails:
a simulated user that answers its own line would make the test meaningless.

Port of ``javascript/src/voice/tts/openai-tts.ts``; the two SDKs keep the same
semantics on purpose.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
from typing import Any, Callable, Dict, Tuple

import httpx

from ..config.voice_models import OPENAI_TTS_MODEL
from ._spoken_text import said_the_text
from .broker import (
    REALTIME_MINT_PATH,
    VoiceGatewayMintError,
    accumulate_realtime_usage,
    host_label,
    mint_openai_realtime_session,
    openai_host,
    report_openai_realtime_usage,
    resolve_realtime_mint_endpoint,
    resolve_realtime_url,
    warn_direct_dial_fallback,
    zero_realtime_usage,
)


logger = logging.getLogger("scenario.voice.openai_speech")

#: How long the socket may stay silent before the line is given up on.
IDLE_TIMEOUT_S = 30.0

#: How often a line is asked for before a wrong reading is an error.
MAX_ATTEMPTS = 3

#: The speech endpoint's voices that the Realtime API does not have, and the
#: voice used in their place, so existing ``openai/nova`` setups keep running.
REPLACED_VOICES: Dict[str, str] = {
    "fable": "ballad",
    "nova": "marin",
    "onyx": "cedar",
}

#: How long to wait before trying once more after a temporary error.
RETRY_DELAY_S = 1.0

_warned_voices: set[str] = set()


async def speak(text: str, voice: str) -> bytes:
    """Read ``text`` out loud and return PCM16 @ 24kHz mono bytes.

    Tries once more after a dropped connection, a rate limit or a server error.
    """
    try:
        return await _speak_once(text, voice)
    except Exception as error:
        if not _is_temporary(error):
            raise
        logger.debug("OpenAI TTS: trying once more after %r", error)
    await asyncio.sleep(RETRY_DELAY_S)
    return await _speak_once(text, voice)


def _is_temporary(error: Exception) -> bool:
    import websockets

    if isinstance(error, VoiceGatewayMintError):
        return error.status is not None and (
            error.status == 429 or error.status >= 500
        )
    if isinstance(error, websockets.InvalidStatus):
        status = error.response.status_code
        return status == 429 or status >= 500
    return isinstance(
        error,
        (ConnectionError, websockets.ConnectionClosed, httpx.TransportError),
    )


async def _speak_once(text: str, voice: str) -> bytes:
    endpoint = resolve_realtime_mint_endpoint()
    realtime_key = os.environ.get("OPENAI_REALTIME_API_KEY")
    socket_key = realtime_key or os.environ.get("OPENAI_API_KEY", "")
    session_id = ""
    if endpoint is not None:
        minted = await mint_openai_realtime_session(endpoint, OPENAI_TTS_MODEL)
        if minted.minted:
            socket_key = minted.credential
            session_id = minted.session_id
        elif openai_host(endpoint.base_url) is None and not realtime_key:
            raise RuntimeError(
                f"OpenAI TTS: {REALTIME_MINT_PATH} does not exist at "
                f"{host_label(endpoint.base_url)}, and OPENAI_API_KEY belongs to that "
                "server. Set "
                "OPENAI_REALTIME_API_KEY to an OpenAI key to speak at OpenAI "
                "directly, or use a voice of another provider."
            )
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

    def add_usage(reported: Dict[str, Any]) -> None:
        nonlocal usage
        usage = accumulate_realtime_usage(usage, reported)

    try:
        return await _read_aloud(socket_key, text, _realtime_voice(voice), add_usage)
    finally:
        if endpoint is not None:
            error = await report_openai_realtime_usage(endpoint, session_id, usage)
            if error is not None:
                logger.debug("OpenAI TTS: usage report failed: %r", error)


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
    socket_key: str,
    text: str,
    voice: str,
    on_usage: Callable[[Dict[str, Any]], None],
) -> bytes:
    """Read one line over an authorised socket and return its PCM16 audio."""
    import websockets

    async with websockets.connect(
        resolve_realtime_url(OPENAI_TTS_MODEL),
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
        transcript = ""
        for attempt in range(1, MAX_ATTEMPTS + 1):
            await ws.send(
                json.dumps(
                    {
                        "type": "response.create",
                        "response": {
                            "conversation": "none",
                            "input": [],
                            "output_modalities": ["audio"],
                            # With more, it may announce the line first.
                            "reasoning": {"effort": "minimal"},
                            "instructions": _read_aloud_instructions(text),
                        },
                    }
                )
            )
            pcm, transcript = await _collect_response(ws, on_usage)
            if said_the_text(text, transcript):
                return pcm
            logger.debug("OpenAI TTS: attempt %d did not read the text", attempt)
        raise RuntimeError(
            f"OpenAI TTS: the model did not read the text in {MAX_ATTEMPTS} "
            f"attempts. Text: {text!r}. Spoken: {transcript!r}"
        )


async def _collect_response(
    ws: Any, on_usage: Callable[[Dict[str, Any]], None]
) -> Tuple[bytes, str]:
    """Wait for the running response. Returns its audio and what was said."""
    import websockets

    audio = bytearray()
    # One transcript per spoken part: the model may say something before the line.
    parts: list[str] = []
    while True:
        try:
            raw = await asyncio.wait_for(ws.recv(), IDLE_TIMEOUT_S)
        except websockets.ConnectionClosed as closed:
            raise ConnectionError(
                f"OpenAI TTS: socket closed before the line was finished: {closed}"
            ) from closed
        except asyncio.TimeoutError as silent:
            raise RuntimeError(
                f"OpenAI TTS: no event from the server for {IDLE_TIMEOUT_S:g}s"
            ) from silent
        event = json.loads(raw)
        event_type = event.get("type")
        if event_type == "response.output_audio.delta":
            audio += base64.b64decode(event.get("delta", ""))
        elif event_type == "response.output_audio_transcript.done":
            parts.append(event.get("transcript") or "")
        elif event_type == "error":
            detail = event.get("error") or {}
            raise RuntimeError(f"OpenAI TTS: {detail.get('message') or 'server error'}")
        elif event_type == "response.done":
            response = event.get("response") or {}
            on_usage(response.get("usage") or {})
            if response.get("status") != "completed":
                raise RuntimeError(
                    f"OpenAI TTS: response {response.get('status')}: "
                    f"{json.dumps(response.get('status_details'))}"
                )
            # PCM16 is 2 bytes/sample; an odd trailing byte cannot be played.
            pcm = bytes(audio[: len(audio) - len(audio) % 2])
            if not pcm:
                raise RuntimeError("OpenAI TTS: the model returned no audio")
            return pcm, " ".join(parts)