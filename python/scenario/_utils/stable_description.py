"""
Descriptions of Python values that stay the same from one process to the next.

The cache builds its keys from them. ``str()`` is not enough there: the default
text of an object carries its memory address, and the text of a set follows the
order of its hashes, which Python randomises per process.
"""

import copyreg
import dataclasses
import hashlib
import json
import re
import sys
import types
from collections import deque
from typing import Any, Iterator

from pydantic import BaseModel

from .utils import SerializableWithStringFallback

# "<Client object at 0x7f...>" and "<MagicMock id='1403...'>"
_ADDRESS = re.compile(r"\bat 0x[0-9a-fA-F]+|<[^<>]*\bid='\d+'>")

_ENCODER = SerializableWithStringFallback()


class NoStableDescriptionError(TypeError):
    """Raised for a value that only its identity in this process sets apart."""

    def __init__(self, value: Any) -> None:
        super().__init__(
            f"{_qualified_name(type(value))} cannot be described the same way "
            "in every process"
        )


def stable_description(value: Any) -> Any:
    """
    Describe a value as plain JSON data that is the same in every process.

    Values that JSON or ``str()`` already describe the same way every time keep
    that description. Objects shown by their memory address, sets and
    dictionaries with keys JSON does not accept become a digest of their type
    and contents. It is a digest because the contents can hold credentials and
    the cache writes its keys to disk.

    Args:
        value: The value to describe

    Returns:
        A structure of dicts, lists, strings, numbers, booleans and None

    Raises:
        NoStableDescriptionError: If nothing but its identity describes the value
    """
    if value is None or isinstance(value, (str, int, float)):
        return value
    if isinstance(value, (list, tuple)):
        return [stable_description(item) for item in value]
    if isinstance(value, dict):
        if all(key is None or isinstance(key, (str, int, float)) for key in value):
            return {key: stable_description(item) for key, item in value.items()}
        return _digest(value)
    if isinstance(value, (set, frozenset)):
        # The hash of a number is not randomised, so the order is the same.
        if all(isinstance(item, (int, float)) for item in value):
            return str(value)
        return _digest(value)
    if isinstance(value, BaseModel):
        return stable_description(_ENCODER.default(value))
    if isinstance(value, Iterator):
        # Reading it here would leave it empty for the function itself.
        raise NoStableDescriptionError(value)

    text = str(value)
    if _ADDRESS.search(text) or _shows_unordered_set(value, set()):
        return _digest(value)
    return text


def _shows_unordered_set(value: Any, seen: set[int]) -> bool:
    """Tell whether the text of a value lists a set in the order of its hashes."""
    if id(value) in seen:
        return False
    seen.add(id(value))
    if isinstance(value, (set, frozenset)):
        return not all(isinstance(item, (int, float)) for item in value)
    if isinstance(value, dict):
        parts = [*value.keys(), *value.values()]
    elif isinstance(value, (list, tuple, deque)):
        parts = list(value)
    elif dataclasses.is_dataclass(value) and not isinstance(value, type):
        parts = [
            getattr(value, field.name, None)
            for field in dataclasses.fields(value)
            if field.repr
        ]
    else:
        return False
    return any(_shows_unordered_set(part, seen) for part in parts)


def _digest(value: Any) -> str:
    contents = json.dumps(_contents(value, {}))
    digest = hashlib.sha256(contents.encode()).hexdigest()
    return f"<{_qualified_name(type(value))} sha256:{digest}>"


def _contents(value: Any, seen: dict[int, tuple[int, Any]]) -> Any:
    """
    Spell out the type and the full contents of a value, the way pickle sees it.

    Args:
        value: The value to spell out
        seen: Position of each value already spelled out, by id. It also holds
              the value itself, so that no id is reused along the way.

    Returns:
        A JSON structure in which values of different types never look the same
    """
    kind = type(value)
    name = _qualified_name(kind)
    if value is None or kind in (bool, int, float, str, bytes):
        return [name, repr(value)]
    if isinstance(value, (type, types.FunctionType, types.BuiltinFunctionType)):
        return [name, _importable_name(value)]
    if id(value) in seen:
        return ["seen", seen[id(value)][0]]
    seen[id(value)] = (len(seen), value)

    if kind in (list, tuple):
        return [name, [_contents(item, seen) for item in value]]
    if kind is dict:
        return [name, _pairs(value.items(), seen)]
    if isinstance(value, (set, frozenset)):
        items = sorted(json.dumps(_contents(item, dict(seen))) for item in value)
        if kind in (set, frozenset):
            return [name, items]
        if (
            kind.__reduce_ex__ is not object.__reduce_ex__
            or kind.__reduce__ not in (set.__reduce__, frozenset.__reduce__)
        ):
            raise NoStableDescriptionError(value)
        return [_importable_name(kind), items, _contents(value.__reduce__()[2], seen)]
    if kind is object:
        raise NoStableDescriptionError(value)

    reduce = copyreg.dispatch_table.get(kind)
    try:
        reduced: Any = reduce(value) if reduce else value.__reduce_ex__(4)
    except Exception as error:
        raise NoStableDescriptionError(value) from error
    if isinstance(reduced, str):
        module = getattr(value, "__module__", None) or ""
        if _find(module, reduced) is not value:
            raise NoStableDescriptionError(value)
        return [name, module, reduced]
    build, args, state, items, pairs = (*reduced, None, None, None)[:5]
    return [
        name,
        _contents(build, seen),
        _contents(args, seen),
        _contents(state, seen),
        [_contents(item, seen) for item in items or ()],
        _pairs(pairs or (), seen),
    ]


def _pairs(pairs: Any, seen: dict[int, tuple[int, Any]]) -> list[Any]:
    return [[_contents(key, seen), _contents(item, seen)] for key, item in pairs]


def _importable_name(value: Any) -> str:
    """Name a class or function, if that name leads back to the same object."""
    if _find(value.__module__ or "", value.__qualname__) is not value:
        raise NoStableDescriptionError(value)
    return _qualified_name(value)


def _find(module: str, name: str) -> Any:
    found: Any = sys.modules.get(module)
    for part in name.split("."):
        found = getattr(found, part, None)
    return found


def _qualified_name(value: Any) -> str:
    return f"{value.__module__}.{value.__qualname__}"
