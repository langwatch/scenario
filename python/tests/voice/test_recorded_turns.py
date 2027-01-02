"""
Integration tests for scenario.audio(): a recording as the user's turn, through
the real executor and an in-memory agent.
Spec: specs/voice-recorded-turns.feature
"""

import asyncio
import base64
import io
import subprocess
import wave

import imageio_ffmpeg
import pytest

import scenario
from scenario.types import AgentInput, AgentReturnTypes
from scenario.voice import (
    AdapterCapabilities,
    AudioChunk,
    STTProvider,
    VoiceAgentAdapter,
    create_audio_message,
    get_stt_provider,
    set_stt_provider,
)
from scenario.voice.messages import extract_audio

SECOND = 24000


class _Words(STTProvider):
    async def transcribe(self, audio: AudioChunk) -> str:
        return "words"


@pytest.fixture(autouse=True)
def _no_paid_transcription():
    before = get_stt_provider()
    set_stt_provider(_Words())
    yield
    set_stt_provider(before)


def _wav(seconds: float) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(SECOND)
        writer.writeframes(b"\x01\x02" * int(seconds * SECOND))
    return buffer.getvalue()


class _Agent(VoiceAgentAdapter):
    """Replies with short pieces of sound, in real time."""

    capabilities = AdapterCapabilities(interruption=True)
    response_tail_silence = 0.2

    def __init__(self, reply_seconds: float = 0.2) -> None:
        super().__init__()
        self.reply_seconds = reply_seconds
        self.sent: list[AudioChunk] = []
        self.cancels = 0
        self._left = 0.0

    async def connect(self) -> None:
        pass

    async def disconnect(self) -> None:
        pass

    async def send_audio(self, chunk: AudioChunk) -> None:
        self.sent.append(chunk)
        self._left = self.reply_seconds

    async def recv_audio(self, timeout: float) -> AudioChunk:
        if self._left <= 0:
            await asyncio.sleep(timeout)
            raise asyncio.TimeoutError
        await asyncio.sleep(0.05)
        self._left -= 0.1
        return AudioChunk(data=b"\x01\x02" * 2400)

    async def interrupt(self) -> None:
        self.cancels += 1
        self._left = 0.0

    def seconds(self) -> list[float]:
        return [round(chunk.duration_seconds, 1) for chunk in self.sent]


class _Judge(scenario.JudgeAgent):
    def __init__(self) -> None:
        super().__init__(criteria=["The agent replies"], model="openai/none")
        self.sounds: list[str] = []

    async def call(self, input: AgentInput) -> AgentReturnTypes:
        self.sounds = [m["role"] for m in input.messages if extract_audio(m)]
        return scenario.ScenarioResult(
            success=True, messages=[], reasoning="done"
        )


class _User(scenario.AgentAdapter):
    role = scenario.AgentRole.USER

    async def call(self, input: AgentInput) -> AgentReturnTypes:
        return create_audio_message(AudioChunk(data=b"\x00\x02" * 2400))


async def _run(agent: _Agent, script: list, *others: scenario.AgentAdapter):
    judge = _Judge()
    result = await scenario.run(
        name="replay",
        description="A caller's recording is replayed",
        agents=[agent, judge, *others],
        script=[*script, scenario.judge()],
    )
    return result, judge


def _speakers(result: scenario.ScenarioResult) -> list[str]:
    assert result.audio is not None
    return [segment.speaker for segment in result.audio.segments]


@pytest.mark.asyncio
@pytest.mark.parametrize("others", [[], [_User()]], ids=["no simulator", "simulator"])
async def test_a_recording_is_a_user_turn(others):
    agent = _Agent()
    result, judge = await _run(
        agent, [scenario.audio(_wav(0.5)), scenario.agent()], *others
    )

    assert result.success
    assert agent.seconds() == [0.5]
    assert judge.sounds == ["user", "assistant"]
    assert _speakers(result) == ["user", "agent"]
    assert result.latency is not None
    assert len(result.latency.measurements) == 1


@pytest.mark.asyncio
async def test_two_recordings_in_a_row_both_reach_the_agent():
    agent = _Agent()
    result, _ = await _run(
        agent,
        [scenario.audio(_wav(0.4)), scenario.audio(_wav(0.2)), scenario.agent()],
    )

    assert agent.seconds() == [0.4, 0.2]
    assert _speakers(result) == ["user", "user", "agent"]


@pytest.mark.asyncio
async def test_a_later_turn_sends_only_what_is_new():
    agent = _Agent()
    await _run(
        agent,
        [
            scenario.audio(_wav(0.4)),
            scenario.agent(),
            scenario.audio(_wav(0.2)),
            scenario.agent(),
        ],
    )

    assert agent.seconds() == [0.4, 0.2]


@pytest.mark.asyncio
async def test_a_recording_interrupts_a_background_agent_turn():
    agent = _Agent(reply_seconds=5)
    result, _ = await _run(
        agent,
        [
            scenario.audio(_wav(0.5)),
            scenario.agent(wait=False),
            scenario.audio(_wav(0.2)),
            scenario.agent(),
        ],
    )

    assert agent.cancels == 1
    assert agent.seconds() == [0.5, 0.2]
    assert "user_interrupt" in [event.type for event in result.timeline or []]


@pytest.mark.asyncio
async def test_a_cut_in_is_sent_once_when_the_user_speaks_again():
    agent = _Agent(reply_seconds=5)
    await _run(
        agent,
        [
            scenario.audio(_wav(0.5)),
            scenario.agent(wait=False),
            scenario.audio(_wav(0.2)),
            scenario.audio(_wav(0.7)),
            scenario.agent(),
        ],
    )

    assert agent.seconds() == [0.5, 0.2, 0.7]


@pytest.mark.asyncio
async def test_a_prebuilt_message_reaches_an_agent_that_reads_audio_itself():
    memo = {
        "role": "user",
        "content": [
            {"type": "text", "text": "What does it say?"},
            {
                "type": "input_audio",
                "input_audio": {
                    "data": base64.b64encode(b"\xff" * 1001).decode(),
                    "format": "mp3",
                },
            },
        ],
    }
    read: list = []

    class _Model(scenario.AgentAdapter):
        async def call(self, input: AgentInput) -> AgentReturnTypes:
            read.append(input.new_messages[0].get("content"))
            return "Heard it."

    result = await scenario.run(
        name="memo",
        description="A model reads audio itself",
        agents=[_Model(), _Judge(), _User()],
        script=[scenario.user(memo), scenario.agent(), scenario.succeed()],  # type: ignore[arg-type]  # the memo is a plain dict
    )

    assert result.success
    assert read == [memo["content"]]


@pytest.mark.asyncio
async def test_audio_effects_apply_to_the_recording():
    agent = _Agent()
    mute = lambda pcm: bytes(len(pcm))
    await _run(
        agent,
        [scenario.audio(_wav(0.5), audio_effects=[mute]), scenario.agent()],
    )

    assert agent.seconds() == [0.5]
    assert set(agent.sent[0].data) == {0}


@pytest.mark.asyncio
async def test_interrupt_plays_a_phone_memo_and_does_not_read_its_name(tmp_path):
    memo = tmp_path / "memo.m4a"
    subprocess.run(
        [
            imageio_ffmpeg.get_ffmpeg_exe(),
            *("-f", "lavfi", "-i", "sine=frequency=440:duration=0.5"),
            *("-ar", "8000", str(memo)),
        ],
        check=True,
        capture_output=True,
    )
    agent = _Agent(reply_seconds=5)
    await _run(agent, [scenario.audio(_wav(0.2)), scenario.interrupt(str(memo))])

    assert agent.cancels == 1
    assert agent.sent[-1].duration_seconds == pytest.approx(0.5, abs=0.1)
