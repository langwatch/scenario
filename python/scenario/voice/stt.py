"""
Speech-to-text: pluggable STTProvider interface with an OpenAI default.

Planning-level addition — the source proposal (§4.3 L324) says "automatic
STT of all audio messages (always included)" but never names a provider.
We ship an abstract ``STTProvider`` base class plus a default OpenAI
implementation (``gpt-4o-transcribe``, reuses the existing ``openai`` dep).

Users who prefer Deepgram, Whisper, local inference, etc. implement
``STTProvider`` and pass it through ``scenario.run(..., voice=VoiceConfig(stt=...))``.
That per-run carrier reaches the judge without process-wide mutable state.

``set_stt_provider()`` remains a deprecated compatibility helper for direct
``transcribe()``/``transcribe_segments()`` utility calls. A run with no voice
configuration snapshots the registered provider once, at executor construction,
so a later ``set_stt_provider()`` cannot change an in-flight run; the helper
itself will be removed in the next major version.

The OpenAI default chunks audio longer than 25 minutes per request (the API
hard limit). Transcription happens per turn, so this is rarely triggered.
"""

from __future__ import annotations

import hashlib
import os
import uuid
import warnings
from abc import ABC, abstractmethod
from typing import Optional

from ..config.voice_models import OPENAI_STT_MODEL
from .audio_chunk import AudioChunk, PCM16_SAMPLE_RATE


def _key_partition(api_key: Optional[str]) -> str:
    """Non-reversible credential partition for the provider's cache identity:
    distinct explicit credentials must not share one, and the digest never
    reveals the key. ``None`` means the client resolves the process-wide
    credential at call time, which is identical across instances.
    """
    if not api_key:
        return "env"
    return hashlib.sha256(api_key.encode()).hexdigest()[:12]


class STTProvider(ABC):
    """Abstract base for speech-to-text providers.

    A provider instance reaches run configs, and the scenario cache derives
    its key from ``config.model_dump()``, so the repr is the identity two runs
    are compared on. The base repr keeps distinct instances distinct with a
    per-instance UUID: a subclass that does not override it cannot describe
    its state, a cache miss is safe while false sharing is not, and an object
    address would repeat once the freed instance's memory is reused. Built-ins
    override with a deterministic, credential-free identity and must keep it
    stable across instances with the same settings.
    """

    def __repr__(self) -> str:
        try:
            identity = self._cache_uuid
        except AttributeError:
            identity = uuid.uuid4().hex
            try:
                self._cache_uuid = identity
            except AttributeError:  # __slots__ subclass: no memo slot
                pass
        return f"{type(self).__name__}(cache={identity}, api_key='***')"

    @abstractmethod
    async def transcribe(self, audio: AudioChunk) -> str:
        """Return a text transcript of the audio chunk."""


# ---------------------------------------------------------------- OpenAI default

OPENAI_TRANSCRIBE_LIMIT_SECONDS = 25 * 60


class OpenAISTTProvider(STTProvider):
    """
    Default STT implementation using OpenAI's ``gpt-4o-transcribe`` model.

    Chunks audio exceeding 25 minutes per request (API hard limit). Chunks are
    transcribed independently and concatenated with single spaces.
    """

    def __init__(
        self,
        model: str = OPENAI_STT_MODEL,
        *,
        api_key: Optional[str] = None,
        language: Optional[str] = None,
    ) -> None:
        self.model = model
        self.api_key = api_key
        self.language = language

    def __repr__(self) -> str:
        return (
            f"{type(self).__name__}(model={self.model!r}, "
            f"language={self.language!r}, key={_key_partition(self.api_key)})"
        )

    async def transcribe(self, audio: AudioChunk) -> str:
        if audio.duration_seconds <= OPENAI_TRANSCRIBE_LIMIT_SECONDS:
            return await self._transcribe_single(audio)

        # Chunk: split by sample count into <25min slices.
        samples_per_chunk = OPENAI_TRANSCRIBE_LIMIT_SECONDS * PCM16_SAMPLE_RATE
        bytes_per_chunk = samples_per_chunk * 2  # PCM16 = 2 bytes/sample
        parts: list[str] = []
        for i in range(0, len(audio.data), bytes_per_chunk):
            sub = AudioChunk(data=audio.data[i : i + bytes_per_chunk])
            parts.append(await self._transcribe_single(sub))
        return " ".join(p for p in parts if p)

    async def _transcribe_single(self, audio: AudioChunk) -> str:
        import io

        from openai import AsyncOpenAI

        from .messages import _pcm16_to_wav_bytes

        wav_bytes = _pcm16_to_wav_bytes(audio.data)
        client = AsyncOpenAI(api_key=self.api_key) if self.api_key else AsyncOpenAI()
        buf = io.BytesIO(wav_bytes)
        buf.name = "audio.wav"
        if self.language:
            resp = await client.audio.transcriptions.create(
                model=self.model, file=buf, language=self.language
            )
        else:
            resp = await client.audio.transcriptions.create(model=self.model, file=buf)
        return getattr(resp, "text", "") or ""


# ---------------------------------------------------------------- ElevenLabs STT

ELEVENLABS_STT_ENDPOINT = "https://api.elevenlabs.io/v1/speech-to-text"
ELEVENLABS_STT_MODEL = "scribe_v1"


class ElevenLabsSTTProvider(STTProvider):
    """
    STT implementation backed by the ElevenLabs REST speech-to-text API.

    Uses the ``scribe_v1`` model. Audio is converted from the canonical
    PCM16/24kHz AudioChunk to a WAV byte payload before posting.

    Reads ``ELEVENLABS_API_KEY`` from the environment when ``api_key`` is not
    supplied explicitly.

    Only ``text`` is returned — no ElevenLabs-specific types cross the
    ``STTProvider`` interface boundary.
    """

    def __init__(
        self, api_key: Optional[str] = None, *, model: Optional[str] = None
    ) -> None:
        self.model = model or ELEVENLABS_STT_MODEL
        self.api_key = api_key or os.environ.get("ELEVENLABS_API_KEY", "")

    def __repr__(self) -> str:  # redact credentials
        return f"ElevenLabsSTTProvider(model={self.model!r}, key={_key_partition(self.api_key)})"

    async def transcribe(self, audio: AudioChunk) -> str:
        import logging

        import httpx

        from .messages import _pcm16_to_wav_bytes

        wav_bytes = _pcm16_to_wav_bytes(audio.data)
        async with httpx.AsyncClient() as client:
            response = await client.post(
                ELEVENLABS_STT_ENDPOINT,
                headers={"xi-api-key": self.api_key},
                files={"file": ("audio.wav", wav_bytes, "audio/wav")},
                data={"model_id": self.model},
            )
            if response.status_code >= 400:
                # Log detail at DEBUG; keep exception message minimal so response
                # body doesn't end up embedded in trace tooling output.
                logging.getLogger("scenario.voice.stt").debug(
                    "ElevenLabs STT %d: %s",
                    response.status_code,
                    response.text[:300],
                )
                raise RuntimeError(
                    f"ElevenLabs STT HTTP {response.status_code} "
                    "(see DEBUG log for response body)"
                )
            return response.json().get("text", "")


_legacy_provider: Optional[STTProvider] = None


def set_stt_provider(provider: STTProvider) -> None:
    """
    Set the compatibility provider for direct transcription helpers.

    Deprecated: pass ``voice=VoiceConfig(stt=provider)`` to ``scenario.run``
    or ``scenario.arun``. This helper will be removed in the next major version.

    Acceptance is structural, matching ``isSttProvider`` in the TypeScript
    resolver: anything with a callable ``transcribe`` qualifies, whether or not
    it subclasses ``STTProvider``.

    Raises:
        TypeError: if ``provider`` has no callable ``transcribe``. Rejecting
            here keeps the failure at the call the user wrote, instead of
            surfacing as a missing-attribute error deep in a transcription pass.
    """
    if not callable(getattr(provider, "transcribe", None)):
        raise TypeError(
            "set_stt_provider() expects an STTProvider, got "
            f"{type(provider).__name__}. Subclass scenario.voice.STTProvider, "
            "or pass any object with "
            "'async def transcribe(self, audio: AudioChunk) -> str'."
        )
    warnings.warn(
        "set_stt_provider() is deprecated; pass voice=VoiceConfig(stt=...) "
        "to scenario.run() instead. It will be removed in the next major version.",
        DeprecationWarning,
        stacklevel=2,
    )
    global _legacy_provider
    _legacy_provider = provider


def get_stt_provider() -> STTProvider:
    if _legacy_provider is not None:
        return _legacy_provider
    return OpenAISTTProvider()


async def transcribe(audio: AudioChunk) -> str:
    """Convenience wrapper around the globally configured provider."""
    if audio.transcript:
        return audio.transcript
    return await get_stt_provider().transcribe(audio)
