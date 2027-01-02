"""
Regression: validating an agent return value must not log pydantic
serialization warnings.

``check_valid_return_type`` serializes a ``ScenarioResult`` to prove that it
is JSON-safe. Pydantic tries each member of the ``ChatCompletionMessageParam``
union for each message and warns about each member that does not match. The
warning text includes the message content, so a voice scenario printed the
base64 audio of each agent turn to the log.
"""

from __future__ import annotations

import base64
import warnings
from typing import cast

from scenario._utils import check_valid_return_type
from scenario.types import ChatCompletionMessageParamWithTrace, ScenarioResult


def _result(*messages: dict) -> ScenarioResult:
    return ScenarioResult(
        success=True,
        messages=cast("list[ChatCompletionMessageParamWithTrace]", list(messages)),
        reasoning="All criteria passed",
    )


def _serialization_warnings(result: ScenarioResult) -> list[str]:
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        check_valid_return_type(result, "JudgeAgent")
    return [str(w.message) for w in caught]


def test_text_messages_log_no_serialization_warnings():
    result = _result(
        {"role": "user", "content": "Hello"},
        {"role": "assistant", "content": "Hi, how can I help?"},
    )

    assert _serialization_warnings(result) == []


def test_audio_messages_log_no_serialization_warnings():
    audio = base64.b64encode(b"\x00" * 64).decode()
    result = _result(
        {"role": "user", "content": "Hello"},
        {
            "role": "assistant",
            "content": [
                {"type": "text", "text": "Hi, how can I help?"},
                {"type": "input_audio", "input_audio": {"data": audio, "format": "wav"}},
            ],
        },
    )

    assert _serialization_warnings(result) == []
