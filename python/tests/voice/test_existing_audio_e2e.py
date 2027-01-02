"""
E2E wrapper for examples/voice/existing_audio.py: recorded calls as the caller.

Spec: specs/voice-recorded-turns.feature
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "examples" / "voice"))


@pytest.mark.asyncio
async def test_existing_audio_e2e_success(requires_llm):
    from existing_audio import main  # type: ignore[import]

    result = await main()

    assert result.success, f"Expected success; verdict: {result.reasoning}"
    assert result.audio is not None and result.latency is not None
    caller_turns = [s for s in result.audio.segments if s.speaker == "user"]
    assert len(caller_turns) == 4
    assert result.latency.p95_response_time is not None
    assert result.latency.p95_response_time < 4
    assert "user_interrupt" in [event.type for event in result.timeline or []]
