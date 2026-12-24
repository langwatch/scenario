"""
Provider cache identity: the repr carries the effective non-secret settings.

The scenario cache derives its key from the serialized scenario config
(``scenario_cache`` -> ``config.model_dump`` -> ``SerializableWithStringFallback``),
and the serializer's fallback for a provider instance is ``str(o)``, i.e. its
``__repr__``. A repr that names only the class made two runs transcribing with
different OpenAI models or languages share one cache identity, so an audio-only
judge input could return the first cached verdict without ever running the
newly selected transcriber.
"""

import gc
import json

from scenario._utils.utils import SerializableWithStringFallback
from scenario.voice import AudioChunk
from scenario.voice.stt import (
    STTProvider,
    ElevenLabsSTTProvider,
    OpenAISTTProvider,
)


def test_repr_separates_models_and_languages():
    assert repr(OpenAISTTProvider(model="whisper-1")) != repr(
        OpenAISTTProvider()
    )
    assert repr(OpenAISTTProvider(language="de")) != repr(OpenAISTTProvider())


def test_repr_is_stable_across_equivalent_instances():
    assert repr(OpenAISTTProvider(model="whisper-1", language="de")) == repr(
        OpenAISTTProvider(model="whisper-1", language="de")
    )
    assert repr(ElevenLabsSTTProvider(model="scribe_v1_excerpt")) == repr(
        ElevenLabsSTTProvider(model="scribe_v1_excerpt")
    )


def test_repr_carries_model_and_language_but_not_credentials():
    provider = OpenAISTTProvider(
        model="whisper-1", api_key="sk-secret", language="de"
    )
    rendered = repr(provider)
    assert "whisper-1" in rendered
    assert "'de'" in rendered
    assert "sk-secret" not in rendered
    assert "sk-sec" not in rendered

    eleven = ElevenLabsSTTProvider(model="scribe_v1_excerpt", api_key="ek-secret")
    assert "scribe_v1_excerpt" in repr(eleven)
    assert "ek-secret" not in repr(eleven)


def test_distinct_credentials_partition_the_identity():
    """Distinct explicit credentials must not share an identity, and the
    sha256 partition must not reveal the key."""
    assert repr(OpenAISTTProvider(api_key="sk-a")) != repr(
        OpenAISTTProvider(api_key="sk-b")
    )
    assert repr(OpenAISTTProvider(api_key="sk-a")) == repr(
        OpenAISTTProvider(api_key="sk-a")
    )
    assert repr(OpenAISTTProvider()) == repr(OpenAISTTProvider())
    assert repr(OpenAISTTProvider(api_key="sk-a")) != repr(OpenAISTTProvider())
    assert repr(ElevenLabsSTTProvider(api_key="ek-a")) != repr(
        ElevenLabsSTTProvider(api_key="ek-b")
    )


def test_custom_provider_instances_never_share_an_identity():

    class _StatefulProvider(STTProvider):
        def __init__(self, model: str) -> None:
            self.model = model

        async def transcribe(self, audio: AudioChunk) -> str:
            return ""

    a = _StatefulProvider("model-a")
    b = _StatefulProvider("model-b")
    assert repr(a) != repr(b)
    assert repr(a) == repr(a)

    # A freed instance's memory (and so its id()) can be reused by the next
    # allocation; the identity must not follow it into the cache.
    first = repr(a)
    del a
    gc.collect()
    assert repr(_StatefulProvider("model-c")) != first


def test_partitions_are_distinct_across_a_large_credential_sample():
    """sha256 truncated to 12 hex (48 bits) keeps every partition distinct
    across a realistic credential sample; a birthday collision needs ~16M
    keys, and a review probe did find one at the earlier 8-hex truncation
    (probe-key-13552 / probe-key-40971 -> 00098fb7)."""
    seen = {
        repr(OpenAISTTProvider(api_key=f"credential-{i}"))
        for i in range(5000)
    }
    assert len(seen) == 5000


def test_serialized_voice_config_distinguishes_provider_instances():
    """The serializer's str() fallback is the identity the runs compare on."""
    from scenario.voice.config import VoiceConfig

    def dump(config: VoiceConfig) -> str:
        return json.dumps(
            config.model_dump(), cls=SerializableWithStringFallback
        )

    with_model_a = VoiceConfig(stt=OpenAISTTProvider(model="whisper-1"))
    with_model_b = VoiceConfig(stt=OpenAISTTProvider())
    assert dump(with_model_a) != dump(with_model_b)
    assert dump(with_model_a) == dump(
        VoiceConfig(stt=OpenAISTTProvider(model="whisper-1"))
    )
