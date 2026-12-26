"""
OpenAI text-to-speech over the Realtime API, against a loopback server.

The websocket is real; only the address and the mint's HTTP transport are
replaced, so the frames asserted here are the ones OpenAI would receive.
"""

from __future__ import annotations

import base64
import functools
import json
import logging
from typing import Any, AsyncIterator, Dict, List

import httpx
import pytest
import pytest_asyncio
import websockets

from scenario.voice import _openai_speech, broker
from scenario.voice import tts as tts_module
from scenario.voice.tts import synthesize

TEXT = "What are your support hours?"
USAGE = {"input_tokens": 12, "output_tokens": 34}


def _audio(pcm: bytes) -> Dict[str, Any]:
    return {
        "type": "response.output_audio.delta",
        "delta": base64.b64encode(pcm).decode(),
    }


def _said(transcript: str) -> Dict[str, Any]:
    return {"type": "response.output_audio_transcript.done", "transcript": transcript}


def _done(status: str = "completed", **extra: Any) -> Dict[str, Any]:
    return {
        "type": "response.done",
        "response": {"status": status, "usage": USAGE, **extra},
    }


class RealtimeServer:
    """Answers ``response.create`` with a script, and records what it got."""

    def __init__(self) -> None:
        self.script: List[Dict[str, Any]] = []
        self.received: List[Dict[str, Any]] = []
        self.dials: List[Dict[str, str]] = []
        self.http: List[httpx.Request] = []

    async def handle(self, ws: Any) -> None:
        self.dials.append(
            {"path": ws.request.path, "auth": ws.request.headers["Authorization"]}
        )
        await ws.send(json.dumps({"type": "session.created"}))
        async for raw in ws:
            message = json.loads(raw)
            self.received.append(message)
            if message["type"] == "response.create":
                for event in self.script:
                    await ws.send(json.dumps(event))
                if self.script and self.script[-1]["type"] not in (
                    "response.done",
                    "error",
                ):
                    await ws.close()

    def answer_http(self, request: httpx.Request) -> httpx.Response:
        self.http.append(request)
        return httpx.Response(
            200,
            json={"value": "ek_test"},
            headers={broker.SESSION_ID_HEADER: "session-1"},
        )


@pytest_asyncio.fixture
async def server(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[RealtimeServer]:
    realtime = RealtimeServer()
    transport = httpx.MockTransport(realtime.answer_http)
    for name in ("mint_openai_realtime_session", "report_openai_realtime_usage"):
        monkeypatch.setattr(
            _openai_speech,
            name,
            functools.partial(getattr(broker, name), transport=transport),
        )
    monkeypatch.setenv("OPENAI_API_KEY", "vk-test")
    monkeypatch.setenv("OPENAI_BASE_URL", "https://gateway.example/v1")
    monkeypatch.delenv("OPENAI_REALTIME_API_KEY", raising=False)
    monkeypatch.setattr(_openai_speech, "_warned_voices", set())
    tts_module.clear_cache()
    async with websockets.serve(realtime.handle, "127.0.0.1", 0) as listening:
        port = listening.sockets[0].getsockname()[1]
        monkeypatch.setattr(
            _openai_speech,
            "REALTIME_URL_TEMPLATE",
            f"ws://127.0.0.1:{port}/v1/realtime?model={{model}}",
        )
        yield realtime
    tts_module.clear_cache()


@pytest.mark.asyncio
async def test_speaks_the_text_over_a_minted_realtime_session(server: RealtimeServer):
    # The second frame starts halfway through a sample.
    server.script = [_audio(b"\x01\x02\x03"), _audio(b"\x04\x05"), _said(TEXT), _done()]

    chunk = await synthesize(TEXT, "openai/marin")

    assert chunk.data == b"\x01\x02\x03\x04"
    assert chunk.transcript == TEXT
    assert server.dials == [
        {
            "path": "/v1/realtime?model=gpt-realtime-2.1-mini",
            "auth": "Bearer ek_test",
        }
    ]

    update, create = server.received
    assert update["session"] == {
        "type": "realtime",
        "audio": {
            "output": {
                "format": {"type": "audio/pcm", "rate": 24000},
                "voice": "marin",
            }
        },
    }
    response = create["response"]
    assert response["conversation"] == "none"
    assert response["input"] == []
    assert response["output_modalities"] == ["audio"]
    assert response["instructions"].endswith(f"Say exactly the following:\n{TEXT}")


@pytest.mark.asyncio
async def test_mints_with_the_tts_model_and_reports_the_usage(server: RealtimeServer):
    server.script = [_audio(b"\x01\x02"), _said(TEXT), _done()]

    await synthesize(TEXT, "openai/marin")

    mint, report = server.http
    assert mint.url.path == "/v1/realtime/client_secrets"
    assert json.loads(mint.content)["session"]["model"] == "gpt-realtime-2.1-mini"
    assert report.url.path == "/v1/realtime/sessions/session-1/usage"
    assert json.loads(report.content) == {"usage": USAGE}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("voice", "spoken_with"),
    [("nova", "marin"), ("onyx", "cedar"), ("fable", "ballad")],
)
async def test_replaces_a_voice_the_realtime_api_does_not_have(
    server: RealtimeServer,
    caplog: pytest.LogCaptureFixture,
    voice: str,
    spoken_with: str,
):
    server.script = [_audio(b"\x01\x02"), _said(TEXT), _done()]

    with caplog.at_level(logging.WARNING, "scenario.voice.openai_speech"):
        await synthesize(TEXT, f"openai/{voice}")

    update = server.received[0]
    assert update["session"]["audio"]["output"]["voice"] == spoken_with
    assert f"Set 'openai/{spoken_with}'" in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("script", "message"),
    [
        ([{"type": "error", "error": {"message": "bad voice"}}], "bad voice"),
        (
            [
                _audio(b"\x01\x02"),
                _done("incomplete", status_details={"reason": "content_filter"}),
            ],
            "incomplete.*content_filter",
        ),
        ([_done()], "no audio"),
        ([_audio(b"\x01\x02")], "OpenAI TTS: socket closed"),
    ],
)
async def test_raises_instead_of_returning_a_broken_line(
    server: RealtimeServer, script: List[Dict[str, Any]], message: str
):
    server.script = script

    with pytest.raises(RuntimeError, match=message):
        await synthesize(TEXT, "openai/marin")

    assert not tts_module._CACHE
    # The gateway's session is closed even when the line failed.
    assert server.http[-1].url.path.endswith("/usage")


@pytest.mark.asyncio
async def test_warns_when_the_model_answers_the_text(
    server: RealtimeServer, caplog: pytest.LogCaptureFixture
):
    server.script = [
        _audio(b"\x01\x02"),
        _said("We're open Monday through Friday, nine to six."),
        _done(),
    ]

    with caplog.at_level(logging.WARNING, "scenario.voice.openai_speech"):
        await synthesize(TEXT, "openai/marin")

    assert "said something else than the text" in caplog.text


@pytest.mark.parametrize(
    ("text", "spoken", "close"),
    [
        ("Hello, world!", "hello world", True),
        ("Qual é o horário?", "Qual é o horário", True),
        ("営業時間は何時ですか", "営業時間は何時ですか。", True),
        ("My order is AC-42, please.", "My order is A C forty-two, please.", True),
        ("What are your hours?", "Sure, I can help with that.", False),
        ("...", "", True),
    ],
)
def test_spoken_similarity(text: str, spoken: str, close: bool):
    similarity = _openai_speech.spoken_similarity(text, spoken)
    assert (similarity >= _openai_speech.MIN_SPOKEN_SIMILARITY) is close
