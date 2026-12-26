"""
Default model identifiers for voice paths.

Single source of truth so demos, adapters, and the stub bot don't drift.
Anything outside `config/` that needs a model name should import from here.

Update strategy: when OpenAI / Google / ElevenLabs ship a new generation,
update this file and re-test once. Avoid sprinkling magic strings.
"""

# OpenAI Realtime — bidirectional streaming audio API.
# Used by OpenAIRealtimeAgentAdapter and the Pipecat-Twilio reference bot.
# `gpt-realtime-2.1-mini` is the cost-efficient model; `gpt-realtime-2.1`
# is the premium tier for higher voice quality.
OPENAI_REALTIME_MODEL: str = "gpt-realtime-2.1-mini"

# OpenAI chat completions for the stub bot's brain (STT → chat → TTS
# pipeline). `gpt-5.4-nano` is the cheapest current-GA chat model;
# bot replies cap at 60 tokens so we don't need mini-tier capability.
OPENAI_BOT_LLM_MODEL: str = "gpt-5.4-nano"

# OpenAI TTS: text-to-speech over the Realtime API. OpenAI names this model as
# the replacement for every `/v1/audio/speech` model, all of which shut down on
# 2027-01-06. It does not run on `/v1/audio/speech`.
OPENAI_TTS_MODEL: str = "gpt-realtime-2.1-mini"

# OpenAI STT — speech-to-text. Used by voice adapters that need to
# transcribe audio (e.g. the Realtime adapter's input_audio_transcription
# config). Standard tier — accuracy here directly drives downstream
# judge correctness on non-multimodal paths.
# `gpt-transcribe` takes audio files and committed Realtime turns, the two ways
# we use it. `gpt-live-transcribe` is for live partial transcripts only.
OPENAI_STT_MODEL: str = "gpt-transcribe"

# STT for the stub bot. OpenAI has no cheaper file transcription model.
OPENAI_BOT_STT_MODEL: str = OPENAI_STT_MODEL

# Gemini Live — bidirectional audio. `latest` follows whatever Google
# promotes so this doesn't bitrot when previews shift.
GEMINI_LIVE_MODEL: str = "gemini-2.5-flash-native-audio-latest"

# OpenAI multimodal audio chat — used by the example openai_voice_agent
# helper (chat completions with audio modality, separate API surface
# from Realtime). OpenAI has no mini tier for this surface.
OPENAI_AUDIO_CHAT_MODEL: str = "gpt-audio-1.5"

# Composable voice agent LLM — text-only, drives the brain of the
# `ComposableVoiceAgent` and `ElevenLabsVoiceAgent` stacks (STT → LLM
# → TTS). Litellm-style identifier ("openai/...", "anthropic/...").
COMPOSABLE_VOICE_LLM_MODEL: str = "openai/gpt-5.4-mini"
