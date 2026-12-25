"""Text cut in the middle of an emoji must not crash a run or lose its events."""

import contextlib
import io
import json
import time
from collections.abc import Iterator

import httpx
import pytest
import respx

import scenario
from scenario._events.event_reporter import EventReporter
from scenario._events.events import (
    ScenarioRunStartedEvent,
    ScenarioRunStartedEventMetadata,
)
from scenario._utils.surrogates import replace_lone_surrogates
from scenario._utils.utils import print_openai_messages

CUT = "cut \ud83d"
REPAIRED = "cut \ufffd"


@contextlib.contextmanager
def utf8_stdout() -> Iterator[io.BytesIO]:
    """A strict UTF-8 stdout, like a terminal."""
    buffer = io.BytesIO()
    with io.TextIOWrapper(buffer, encoding="utf-8", write_through=True) as stdout:
        with contextlib.redirect_stdout(stdout):
            yield buffer


@pytest.mark.parametrize(
    "value, expected",
    [
        (CUT, REPAIRED),
        ("\ude00 cut", "\ufffd cut"),
        ("\ud83d\ude00", "\U0001f600"),
        ("whole \U0001f600", "whole \U0001f600"),
        ({CUT: [CUT, 1, None, {"a": CUT}]}, {REPAIRED: [REPAIRED, 1, None, {"a": REPAIRED}]}),
    ],
)
def test_replace_lone_surrogates(value: object, expected: object) -> None:
    assert replace_lone_surrogates(value) == expected


@pytest.mark.parametrize(
    "message",
    [
        {"role": "user", "content": CUT},
        {"role": "assistant", "content": CUT},
        {"role": "assistant", "content": [{"type": "text", "text": CUT}]},
        {"role": "tool", "content": CUT, "tool_call_id": "1"},
        {
            "role": "assistant",
            "tool_calls": [{"function": {"name": "search", "arguments": CUT}}],
        },
    ],
)
def test_prints_message_with_half_an_emoji(message) -> None:
    with utf8_stdout() as stdout:
        print_openai_messages("", [message])
        printed = stdout.getvalue().decode("utf-8")

    assert REPAIRED in printed


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "text, received", [(CUT, REPAIRED), ("whole \U0001f600", "whole \U0001f600")]
)
async def test_posts_event_with_half_an_emoji(text: str, received: str) -> None:
    event = ScenarioRunStartedEvent(
        batch_run_id="batch-1",
        scenario_id="scenario-1",
        scenario_run_id="run-1",
        metadata=ScenarioRunStartedEventMetadata(name="test", description=text),
        timestamp=int(time.time() * 1000),
    )
    reporter = EventReporter(endpoint="https://app.langwatch.ai", api_key="key")

    with respx.mock as mock:
        route = mock.post("https://app.langwatch.ai/api/scenario-events").respond(
            200, json={}
        )
        await reporter.post_event(event)

    request: httpx.Request = route.calls[0].request
    assert json.loads(request.content)["metadata"]["description"] == received


@pytest.mark.asyncio
async def test_verbose_run_survives_half_an_emoji() -> None:
    class CutAgent(scenario.AgentAdapter):
        async def call(self, input: scenario.AgentInput) -> scenario.AgentReturnTypes:
            return CUT

    with utf8_stdout() as stdout:
        result = await scenario.run(
            name="half an emoji",
            description="the agent returns text cut in the middle of an emoji",
            # The script gives the user's message, so the simulator calls no model.
            agents=[CutAgent(), scenario.UserSimulatorAgent(model="none")],
            script=[scenario.user("hi"), scenario.agent(), scenario.succeed()],
            verbose=True,
        )
        printed = stdout.getvalue().decode("utf-8")

    assert result.success
    assert REPAIRED in printed
