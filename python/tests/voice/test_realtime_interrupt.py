"""After a cut-in, the rest of the cancelled reply is not read as the answer.

The server sends a reply faster than it is spoken, so sound of the cancelled
reply is still on its way when ``response.cancel`` goes out.
"""

from __future__ import annotations

import base64
import json
from typing import Any, List

import pytest

from scenario.voice.adapters.openai_realtime import OpenAIRealtimeAgentAdapter
from scenario.voice.audio_chunk import AudioChunk


class _ScriptedWS:
    def __init__(self, events: List[dict[str, Any]]) -> None:
        self._events = [json.dumps(event) for event in events]
        self.sent: List[str] = []

    async def send(self, message: str) -> None:
        self.sent.append(json.loads(message)["type"])

    async def recv(self) -> str:
        return self._events.pop(0)


def _sound(value: int) -> dict[str, Any]:
    pcm = bytes([value, 0]) * 480
    return {
        "type": "response.output_audio.delta",
        "delta": base64.b64encode(pcm).decode(),
    }


def _said(text: str) -> dict[str, Any]:
    return {"type": "response.output_audio_transcript.done", "transcript": text}


def _adapter(events: List[dict[str, Any]]) -> tuple[OpenAIRealtimeAgentAdapter, _ScriptedWS]:
    adapter = OpenAIRealtimeAgentAdapter(api_key="test-key", speaks_first=False)
    ws = _ScriptedWS(events)
    adapter._ws = ws
    return adapter, ws


@pytest.mark.asyncio
async def test_rest_of_the_cancelled_reply_is_dropped():
    adapter, ws = _adapter(
        [
            {"type": "response.created"},
            _sound(1),
            _sound(1),
            _said("the old reply"),
            {"type": "response.done"},
            {"type": "response.created"},
            _said("the new reply"),
            _sound(2),
        ]
    )
    assert (await adapter.recv_audio(1)).data[0] == 1

    await adapter.interrupt()
    await adapter.send_audio(AudioChunk(data=b"\x00\x00" * 480))
    answer = await adapter.recv_audio(1)

    assert answer.data[0] == 2
    assert adapter.last_agent_transcript == "the new reply"
    assert ws.sent.count("response.cancel") == 1
    assert ws.sent.count("response.create") == 1


@pytest.mark.asyncio
async def test_cancelled_reply_ends_its_turn_without_sound():
    adapter, _ = _adapter(
        [
            {"type": "response.created"},
            _sound(1),
            _sound(1),
            _said("the old reply"),
            {"type": "response.done"},
        ]
    )
    await adapter.recv_audio(1)

    await adapter.interrupt()

    assert (await adapter.recv_audio(1)).data == b""
    assert adapter.last_agent_transcript is None


@pytest.mark.asyncio
async def test_cancel_after_the_reply_was_complete_is_not_an_error():
    adapter, _ = _adapter(
        [
            {"type": "response.created"},
            _sound(1),
            {"type": "response.done"},
            {
                "type": "error",
                "error": {
                    "code": "response_cancel_not_active",
                    "message": "Cancellation failed: no active response found",
                },
            },
            {"type": "response.created"},
            _sound(2),
        ]
    )
    await adapter.recv_audio(1)

    await adapter.interrupt()
    await adapter.send_audio(AudioChunk(data=b"\x00\x00" * 480))

    assert (await adapter.recv_audio(1)).data[0] == 2
