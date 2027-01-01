"""
When LangWatch refuses the events of a scenario run, the run says so once, at
its end, instead of logging one error per event and ending as if the run had
been stored. The run's own result is not touched.
"""

import io
import logging
import time
import threading
from typing import Any, Callable, List

import httpx
import pytest
import respx
from _pytest.logging import LogCaptureFixture
from rx import from_iterable

from scenario._events import ScenarioEventBus
from scenario._events.event_reporter import EventReporter
from scenario._events.events import (
    ScenarioEvent,
    ScenarioMessageSnapshotEvent,
    ScenarioRunFinishedEvent,
    ScenarioRunFinishedEventResults,
    ScenarioRunFinishedEventStatus,
    ScenarioRunFinishedEventVerdict,
    ScenarioRunStartedEvent,
    ScenarioRunStartedEventMetadata,
)
from scenario._events.messages import UserMessage

ENDPOINT = "https://langwatch.example.test"
EVENTS_URL = f"{ENDPOINT}/api/scenario-events"
SERVER_REASON = (
    "This is a personal project's own key, so it can only send traces, logs, "
    "metrics and tracked events. For anything else, create a personal key in "
    "Settings > API Keys and use that."
)
REFUSAL_BODY = {
    "type": "permission_denied",
    "code": "legacy_project_key_ingestion_only",
    "message": SERVER_REASON,
}


def _run_events(run_id: str = "run-1") -> List[ScenarioEvent]:
    now = int(time.time() * 1000)
    common = dict(batch_run_id="batch-1", scenario_id="scenario-1", scenario_run_id=run_id)
    return [
        ScenarioRunStartedEvent(
            **common,
            metadata=ScenarioRunStartedEventMetadata(name="greeting", description="d"),
            timestamp=now,
        ),
        ScenarioMessageSnapshotEvent(
            **common,
            messages=[UserMessage(id="1", role="user", content="hi")],
            timestamp=now,
        ),
        ScenarioRunFinishedEvent(
            **common,
            status=ScenarioRunFinishedEventStatus.SUCCESS,
            results=ScenarioRunFinishedEventResults(
                verdict=ScenarioRunFinishedEventVerdict.SUCCESS,
                met_criteria=[],
                unmet_criteria=[],
                reasoning="ok",
            ),
            timestamp=now,
        ),
    ]


def _drain(bus: ScenarioEventBus, timeout: float = 10.0) -> None:
    raised: List[BaseException] = []

    def run() -> None:
        try:
            bus.drain()
        except BaseException as error:  # handed to the test thread below
            raised.append(error)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    thread.join(timeout=timeout)
    assert not thread.is_alive(), "drain() deadlocked"
    if raised:
        raise raised[0]


def _run(caplog: LogCaptureFixture, run_id: str = "run-1") -> List[logging.LogRecord]:
    bus = ScenarioEventBus(
        event_reporter=EventReporter(endpoint=ENDPOINT, api_key="sk-lw-dummy"),
        max_retries=3,
    )
    with caplog.at_level(logging.DEBUG):
        bus.subscribe_to_events(from_iterable(_run_events(run_id)))
        _drain(bus)
    return [r for r in caplog.records if r.levelno >= logging.WARNING]


@pytest.fixture(autouse=True)
def _quiet_greeting(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SCENARIO_DISABLE_SIMULATION_REPORT_INFO", "1")


@respx.mock
def test_all_events_refused_says_once_that_the_run_is_not_in_langwatch(
    caplog: LogCaptureFixture,
) -> None:
    """Scenario: A run whose every event is refused says so once at its end."""
    respx.post(EVENTS_URL).mock(return_value=httpx.Response(403, json=REFUSAL_BODY))

    shown = _run(caplog)

    assert [r.getMessage() for r in shown] == [
        "LangWatch did not store any of the 3 events of this scenario run, "
        f"so the run is not in LangWatch. Reason: {SERVER_REASON}"
    ]


@respx.mock
def test_some_events_refused_says_how_many(caplog: LogCaptureFixture) -> None:
    """Scenario: A run with some events refused says how many at its end."""
    def answer(request: httpx.Request) -> httpx.Response:
        if b"SCENARIO_RUN_STARTED" in request.content:
            return httpx.Response(200, json={})
        return httpx.Response(403, json=REFUSAL_BODY)

    respx.post(EVENTS_URL).mock(side_effect=answer)

    shown = _run(caplog)

    assert [r.getMessage() for r in shown] == [
        "LangWatch did not store 2 of the 3 events of this scenario run. "
        f"Reason: {SERVER_REASON}"
    ]


@respx.mock
def test_refusal_without_a_json_reason_names_the_status(
    caplog: LogCaptureFixture,
) -> None:
    respx.post(EVENTS_URL).mock(return_value=httpx.Response(403, text="Forbidden"))

    shown = _run(caplog)

    assert [r.getMessage() for r in shown] == [
        "LangWatch did not store any of the 3 events of this scenario run, "
        "so the run is not in LangWatch. Reason: HTTP 403"
    ]


@respx.mock
def test_all_events_stored_prints_nothing_extra(caplog: LogCaptureFixture) -> None:
    """Scenario: A run whose every event is stored prints nothing extra."""
    respx.post(EVENTS_URL).mock(return_value=httpx.Response(200, json={}))

    shown = _run(caplog)

    assert shown == []


@respx.mock
def test_a_reused_bus_counts_each_run_on_its_own(caplog: LogCaptureFixture) -> None:
    route = respx.post(EVENTS_URL)
    route.mock(return_value=httpx.Response(403, json=REFUSAL_BODY))
    bus = ScenarioEventBus(
        event_reporter=EventReporter(endpoint=ENDPOINT, api_key="sk-lw-dummy"),
        max_retries=3,
    )
    bus.subscribe_to_events(from_iterable(_run_events("run-1")))
    _drain(bus)

    route.mock(return_value=httpx.Response(200, json={}))
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        bus.subscribe_to_events(from_iterable(_run_events("run-2")))
        _drain(bus)

    assert [r for r in caplog.records if r.levelno >= logging.WARNING] == []


@respx.mock
def test_two_runs_on_one_bus_are_counted_apart(caplog: LogCaptureFixture) -> None:
    """Scenario: Two runs on one bus are counted apart."""
    def answer(request: httpx.Request) -> httpx.Response:
        if b"run-refused" in request.content:
            return httpx.Response(403, json=REFUSAL_BODY)
        return httpx.Response(200, json={})

    respx.post(EVENTS_URL).mock(side_effect=answer)
    bus = ScenarioEventBus(
        event_reporter=EventReporter(endpoint=ENDPOINT, api_key="sk-lw-dummy"),
        max_retries=3,
    )
    mixed = [e for pair in zip(_run_events("run-refused"), _run_events("run-stored")) for e in pair]
    with caplog.at_level(logging.WARNING):
        bus.subscribe_to_events(from_iterable(mixed))
        _drain(bus)

    assert [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING] == [
        "LangWatch did not store any of the 3 events of this scenario run, "
        f"so the run is not in LangWatch. Reason: {SERVER_REASON}"
    ]


def test_a_drain_that_gives_up_waiting_says_what_it_knows_and_later_refusals_still_show(
    monkeypatch: pytest.MonkeyPatch, caplog: LogCaptureFixture
) -> None:
    """Scenario: A drain that gives up says only what it knows, and a later refusal shows on its own."""
    import asyncio
    from typing import Any, Dict

    from scenario._events import event_bus as event_bus_module

    monkeypatch.setattr(event_bus_module, "QUEUE_DRAIN_TIMEOUT_SECONDS", 0.2)
    monkeypatch.setattr(event_bus_module, "WORKER_HANDOVER_TIMEOUT_SECONDS", 0.2)

    class SlowSecondRefusalReporter(EventReporter):
        async def post_event(self, event: ScenarioEvent, http_client: Any = None) -> Dict[str, Any]:
            if event.type_ != "SCENARIO_RUN_STARTED":
                await asyncio.sleep(1.0)
            request = httpx.Request("POST", EVENTS_URL)
            raise httpx.HTTPStatusError(
                "refused", request=request, response=httpx.Response(403, json=REFUSAL_BODY, request=request)
            )

    bus = ScenarioEventBus(event_reporter=SlowSecondRefusalReporter(endpoint=ENDPOINT, api_key="sk-lw-dummy"))
    with caplog.at_level(logging.WARNING):
        bus.subscribe_to_events(from_iterable(_run_events()[:2]))
        _drain(bus)
        at_drain = [r.getMessage() for r in caplog.records if "LangWatch did not store" in r.getMessage()]
        worker = bus._worker_thread
        assert worker is not None
        worker.join(timeout=10.0)

    assert at_drain == [
        "LangWatch did not store 1 of the 1 events of this scenario run sent so far. "
        f"Reason: {SERVER_REASON}"
    ]
    late = [r.getMessage() for r in caplog.records if "LangWatch did not store" in r.getMessage()]
    assert late[1:] == [
        "LangWatch did not store a SCENARIO_MESSAGE_SNAPSHOT event of a scenario run that "
        f"already ended. Reason: {SERVER_REASON}"
    ]


def test_a_late_refusal_of_a_run_that_gave_up_is_not_counted_in_the_next_run(
    monkeypatch: pytest.MonkeyPatch, caplog: LogCaptureFixture
) -> None:
    """Scenario: A drain that gives up says only what it knows, and a later refusal shows on its own."""
    import asyncio
    from typing import Any, Dict

    from scenario._events import event_bus as event_bus_module

    monkeypatch.setattr(event_bus_module, "QUEUE_DRAIN_TIMEOUT_SECONDS", 0.2)
    monkeypatch.setattr(event_bus_module, "WORKER_HANDOVER_TIMEOUT_SECONDS", 0.2)

    class SlowFirstRunReporter(EventReporter):
        async def post_event(self, event: ScenarioEvent, http_client: Any = None) -> Dict[str, Any]:
            if event.scenario_run_id == "run-1" and event.type_ != "SCENARIO_RUN_STARTED":
                await asyncio.sleep(1.0)
            request = httpx.Request("POST", EVENTS_URL)
            raise httpx.HTTPStatusError(
                "refused", request=request, response=httpx.Response(403, json=REFUSAL_BODY, request=request)
            )

    bus = ScenarioEventBus(event_reporter=SlowFirstRunReporter(endpoint=ENDPOINT, api_key="sk-lw-dummy"))
    with caplog.at_level(logging.WARNING):
        bus.subscribe_to_events(from_iterable(_run_events("run-1")[:2]))
        _drain(bus)
        caplog.clear()
        monkeypatch.setattr(event_bus_module, "QUEUE_DRAIN_TIMEOUT_SECONDS", 10.0)
        bus.subscribe_to_events(from_iterable(_run_events("run-2")[:2]))
        _drain(bus)

    shown = [r.getMessage() for r in caplog.records if "LangWatch did not store" in r.getMessage()]
    assert shown == [
        "LangWatch did not store a SCENARIO_MESSAGE_SNAPSHOT event of a scenario run that "
        f"already ended. Reason: {SERVER_REASON}",
        "LangWatch did not store any of the 2 events of this scenario run, "
        f"so the run is not in LangWatch. Reason: {SERVER_REASON}",
    ]


@respx.mock
def test_the_conversation_is_written_out_before_the_summary(
    caplog: LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Piped stdout holds the conversation in a buffer; the summary must not jump ahead of it."""
    respx.post(EVENTS_URL).mock(return_value=httpx.Response(403, json=REFUSAL_BODY))
    order: List[str] = []

    class PipedStdout:
        def write(self, text: str) -> int:
            return len(text)

        def flush(self) -> None:
            order.append("stdout flushed")

    class Recorder(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            if record.levelno >= logging.WARNING:
                order.append("summary")

    monkeypatch.setattr("sys.stdout", PipedStdout())
    recorder = Recorder()
    logging.getLogger("scenario").addHandler(recorder)
    try:
        _run(caplog)
    finally:
        logging.getLogger("scenario").removeHandler(recorder)

    assert "summary" in order
    assert "stdout flushed" in order[: order.index("summary")]


def _closed_stdout() -> io.TextIOWrapper:
    """A closed text stream whose flush raises, as a closed sys.stdout does."""
    closed = io.TextIOWrapper(io.BytesIO())
    closed.close()
    return closed


class _StdoutWithoutFlush:
    def write(self, text: str) -> int:
        return len(text)


class _StdoutWhoseFlushFails(_StdoutWithoutFlush):
    def flush(self) -> None:
        raise RuntimeError("flush failed")


@respx.mock
@pytest.mark.parametrize(
    "stdout",
    [lambda: None, _closed_stdout, _StdoutWithoutFlush, _StdoutWhoseFlushFails],
    ids=[
        "stdout is None",
        "stdout is closed",
        "stdout has no flush",
        "stdout's flush raises",
    ],
)
def test_a_missing_or_broken_stdout_does_not_make_drain_raise(
    caplog: LogCaptureFixture, monkeypatch: pytest.MonkeyPatch, stdout: Callable[[], Any]
) -> None:
    """drain() runs in the runners' finally; raising there would replace the scenario's result."""
    route = respx.post(EVENTS_URL)
    route.mock(return_value=httpx.Response(403, json=REFUSAL_BODY))
    monkeypatch.setattr("sys.stdout", stdout())
    bus = ScenarioEventBus(
        event_reporter=EventReporter(endpoint=ENDPOINT, api_key="sk-lw-dummy"),
        max_retries=3,
    )

    with caplog.at_level(logging.WARNING):
        bus.subscribe_to_events(from_iterable(_run_events("run-1")))
        _drain(bus)
    assert [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING] == [
        "LangWatch did not store any of the 3 events of this scenario run, "
        f"so the run is not in LangWatch. Reason: {SERVER_REASON}"
    ]

    route.mock(return_value=httpx.Response(200, json={}))
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        bus.subscribe_to_events(from_iterable(_run_events("run-2")))
        _drain(bus)
    assert [r for r in caplog.records if r.levelno >= logging.WARNING] == []
