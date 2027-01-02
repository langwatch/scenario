"""Cache keys of ``scenario_cache``: what goes in, and what stays the same."""

from __future__ import annotations

import functools
import importlib
import logging
import os
import subprocess
import sys
import threading
from collections import deque
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable, Iterator
from unittest.mock import Mock

import pytest
from pydantic import BaseModel

import scenario
from scenario.config import ScenarioConfig

# ``scenario.cache`` is the decorator, so the module needs its import path.
cache_module = importlib.import_module("scenario.cache")


class Client:
    def __init__(self, model: str, parent: Any = None) -> None:
        self.model = model
        self.parent = parent


class SlottedClient:
    __slots__ = ("model",)

    def __init__(self, model: str) -> None:
        self.model = model


class Tags(set[str]):
    def __init__(self, names: list[str], owner: str) -> None:
        super().__init__(names)
        self.owner = owner


class ReducedTags(set[str]):
    def __reduce__(self) -> tuple[Any, ...]:
        return (ReducedTags, (list(self),))


@dataclass
class Filter:
    names: Any
    parent: Any = None
    lock: Any = field(default=None, repr=False)


class Question(BaseModel):
    text: str
    limit: int = 3


class Labels(BaseModel):
    names: dict[tuple[str, int], str]


def first_tool() -> None: ...


def second_tool() -> None: ...


@functools.lru_cache
def cached_tool() -> None: ...


def make_local_tags() -> set[str]:
    class LocalTags(set[str]): ...

    return LocalTags(["a"])


def make_cached_tool(answer: str) -> Callable[[], str]:
    @functools.lru_cache
    def tool() -> str:
        return answer

    return tool


@scenario.cache()
def answer(value: Any) -> Any:
    return value


@pytest.fixture
def keys(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[str]]:
    """Collect the key of each cached call instead of reading the cache."""
    collected: list[str] = []

    def record(func: Callable, args: Any, kwargs: Any, cache_key: str) -> Any:
        collected.append(cache_key)
        return func(*args, **kwargs)

    monkeypatch.setattr(cache_module, "_cached_call", record)
    token = cache_module.context_scenario.set(
        SimpleNamespace(config=ScenarioConfig(cache_key="v1"))
    )
    yield collected
    cache_module.context_scenario.reset(token)


_CLIENT_SCRIPT = """
import importlib
import os
from collections import deque
from dataclasses import dataclass
from types import SimpleNamespace

import scenario
from scenario.config import ScenarioConfig

cache_module = importlib.import_module("scenario.cache")


@dataclass
class Filter:
    names: object


class Tags(set):
    pass


class Client:
    def __init__(self, model):
        self.model = model
        self.tags = {"red", "green", "blue", ("a", 1), frozenset({"x", "y"})}
        self.owner = self


def first_tool(): ...


@scenario.cache()
def answer(
    question,
    client=Client("small"),
    tool=first_tool,
    labels={("a", 1): {"x", "y", "z"}, b"b": 2},
    tags=frozenset({"red", "green", "blue"}),
    filters=(
        Filter({"red", "green", "blue"}),
        Filter([Filter({"k": {"red", "green", "blue"}})]),
        deque([{"red", "green", "blue"}]),
        Tags({"red", "green", "blue"}),
    ),
):
    return os.getpid()


cached_call = cache_module._cached_call


def record(func, args, kwargs, cache_key):
    print(cache_key)
    return cached_call(func, args, kwargs, cache_key=cache_key)


cache_module._cached_call = record
cache_module.context_scenario.set(
    SimpleNamespace(config=ScenarioConfig(cache_key="v1"))
)
# Shifts later allocations, so that addresses differ between the processes.
padding = [object() for _ in range(int(os.environ["PYTHONHASHSEED"]) * 1000)]
print(answer("hi", Client("small")))
print(answer("hi"))
"""


# Two fresh interpreters import the whole package, slow on a busy machine.
@pytest.mark.timeout(180)
def test_second_process_finds_the_answer_of_the_first(tmp_path: Path) -> None:
    script = tmp_path / "client_script.py"
    script.write_text(_CLIENT_SCRIPT)

    def run(seed: str) -> list[str]:
        finished = subprocess.run(
            [sys.executable, str(script)],
            env={
                **os.environ,
                "PYTHONHASHSEED": seed,
                "PYTHONPATH": str(Path(__file__).parents[1]),
                "SCENARIO_CACHE_DIR": str(tmp_path / "cache"),
            },
            capture_output=True,
            text=True,
            check=True,
        )
        return finished.stdout.splitlines()

    first, second = run("1"), run("2")

    assert len(first) == 4
    assert second == first


# The arguments part of the key, as written before plain objects, sets and
# unusual dictionary keys had a description of their own.
@pytest.mark.parametrize(
    ("value", "arguments"),
    [
        ("text", '{"value": "text"}'),
        (3, '{"value": 3}'),
        (0.5, '{"value": 0.5}'),
        (True, '{"value": true}'),
        (None, '{"value": null}'),
        ([1, "a", [2.5, None]], '{"value": [1, "a", [2.5, null]]}'),
        ((1, 2), '{"value": [1, 2]}'),
        ({"b": {"c": [1]}, "a": 2}, '{"value": {"b": {"c": [1]}, "a": 2}}'),
        ({1: "a", None: "b"}, '{"value": {"1": "a", "null": "b"}}'),
        (Question(text="hi"), '{"value": {"text": "hi"}}'),
        ([Question(text="hi", limit=4)], '{"value": [{"text": "hi", "limit": 4}]}'),
        (date(2026, 1, 2), '{"value": "2026-01-02"}'),
        (b"raw", '{"value": "b\'raw\'"}'),
        ({1, 2}, '{"value": "{1, 2}"}'),
        (Filter("a"), '{"value": "Filter(names=\'a\', parent=None)"}'),
        (Filter({1, 2}), '{"value": "Filter(names={1, 2}, parent=None)"}'),
        (Question, '{"value": "' + str(Question) + '"}'),
    ],
)
def test_ordinary_arguments_keep_their_key(
    keys: list[str], value: Any, arguments: str
) -> None:
    answer(value)

    assert keys[0].startswith('{"cache_key": "v1", "scenario": {')
    assert keys[0].endswith(f', "all_args": {arguments}}}')


@pytest.mark.parametrize(
    "make",
    [
        lambda: Client("small"),
        lambda: SlottedClient("small"),
        lambda: [{"client": Client("small", parent=Client("large"))}],
        lambda: first_tool,
        lambda: cached_tool,
        lambda: Filter({"a", "b"}),
        lambda: Tags(["a", "b"], owner="c"),
        lambda: Client("small").__init__,
        lambda: {("a", 1): "x"},
        lambda: {b"a": {"b", "c"}},
        lambda: {"outer": {frozenset({"a", "b"}): Client("small")}},
        lambda: {date(2026, 1, 2): 1},
        lambda: Labels(names={("a", 1): "x"}),
        lambda: {"a", b"b", ("c", 1)},
    ],
)
def test_equal_arguments_share_a_key(keys: list[str], make: Callable[[], Any]) -> None:
    first, second = make(), make()
    answer(first)
    answer(second)

    assert len(keys) == 2
    assert keys[0] == keys[1]
    assert " at 0x" not in keys[0]


@pytest.mark.parametrize(
    ("one", "other"),
    [
        (Client("small"), Client("large")),
        (Client("1"), Client(1)),  # pyright: ignore[reportArgumentType]
        (Client("small"), SlottedClient("small")),
        (Client("a", parent=date(2026, 1, 1)), Client("a", parent=date(2026, 1, 2))),
        (first_tool, second_tool),
        ({("a", 1): "x"}, {("a", 1): "y"}),
        ({("a", 1): "x"}, {("a", "1"): "x"}),
        ({(-1,): "x"}, {(-2,): "x"}),
        ({(1,): "x"}, {frozenset({1}): "x"}),
        ({b"a": "x"}, {"b'a'": "x"}),
        ({"a", "b"}, {"a", "c"}),
        ({"1"}, {1}),
        (Filter({"a", "b"}), Filter({"a", "c"})),
        (Tags(["a"], owner="b"), Tags(["a"], owner="c")),
        (Tags(["a"], owner="b"), {"a"}),
        (deque([{"a", "b"}]), deque([{"a", "c"}])),
    ],
)
def test_different_arguments_have_different_keys(
    keys: list[str], one: Any, other: Any
) -> None:
    answer(one)
    answer(other)

    assert len(keys) == 2
    assert keys[0] != keys[1]


def test_contents_of_an_object_are_not_written_into_the_key(keys: list[str]) -> None:
    answer(Client("a-secret-value"))

    assert "a-secret-value" not in keys[0]


@pytest.mark.parametrize(
    "make",
    [
        object,
        threading.Lock,
        lambda: lambda: None,
        Mock,
        lambda: Client("small", parent=threading.Lock()),
        lambda: Client("small", parent=object()),
        lambda: {("a", 1): threading.Lock()},
        lambda: make_cached_tool("a"),
        lambda: ReducedTags(["a"]),
        make_local_tags,
    ],
)
def test_call_runs_uncached_without_a_stable_description(
    keys: list[str], caplog: pytest.LogCaptureFixture, make: Callable[[], Any]
) -> None:
    value = make()
    with caplog.at_level(logging.WARNING, logger="scenario"):
        assert answer(value) is value

    assert keys == []
    assert "answer runs without the cache" in caplog.text
    assert 'ignore=["value"]' in caplog.text


def test_warning_names_the_keyword_argument_to_ignore(
    keys: list[str], caplog: pytest.LogCaptureFixture
) -> None:
    @scenario.cache()
    def call(**extra: Any) -> None: ...

    with caplog.at_level(logging.WARNING, logger="scenario"):
        call(city="Lisbon", lock=threading.Lock())

    assert keys == []
    assert 'ignore=["lock"]' in caplog.text


def test_iterator_reaches_the_function_unread(keys: list[str]) -> None:
    @scenario.cache()
    def total(numbers: Iterator[int]) -> int:
        return sum(numbers)

    assert total(number for number in (1, 2, 3)) == 6
    assert keys == []


def test_circular_argument_does_not_stop_the_call(keys: list[str]) -> None:
    value: list[Any] = []
    value.append(value)

    assert answer(value) is value
    assert keys == []


@pytest.mark.asyncio
async def test_async_call_runs_uncached_without_a_stable_description(
    keys: list[str],
) -> None:
    @scenario.cache()
    async def call(value: Any) -> Any:
        return value

    lock = threading.Lock()
    assert await call(lock) is lock


def test_ignored_name_has_no_effect_through_keyword_arguments(
    keys: list[str],
) -> None:
    received: list[dict[str, Any]] = []

    @scenario.cache(ignore=["timestamp"])
    def weather(city: str, **extra: Any) -> None:
        received.append(extra)

    weather("Lisbon", timestamp=1, unit="C")
    weather("Lisbon", timestamp=2, unit="C")
    weather("Lisbon", unit="C")
    weather("Lisbon", timestamp=1, unit="F")

    assert keys[0] == keys[1] == keys[2]
    assert keys[0] != keys[3]
    assert received[0] == {"timestamp": 1, "unit": "C"}


def test_self_passed_as_a_keyword_argument_counts(keys: list[str]) -> None:
    @scenario.cache()
    def call(**extra: Any) -> None: ...

    call(**{"self": 1})
    call(**{"self": 2})

    assert keys[0] != keys[1]
