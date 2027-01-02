"""Repair of text that cannot be encoded as UTF-8."""

from typing import Any


def replace_lone_surrogates(value: Any) -> Any:
    """
    Replace lone surrogates with U+FFFD in a string, or in every string of a
    JSON-like structure.

    Python strings may hold half of a surrogate pair, for example when a model
    or a tool cuts text in the middle of an emoji. Such a string cannot be
    encoded as UTF-8, so printing or sending it raises UnicodeEncodeError. Two
    halves that do form a pair are joined into the character they stand for.

    Args:
        value: A string, or dicts, lists and tuples that hold strings

    Returns:
        The value with well-formed strings. Well-formed strings are returned as is.

    Example:
        ```
        replace_lone_surrogates("cut \\ud83d")       # "cut \\ufffd"
        replace_lone_surrogates({"content": "ok"})  # {"content": "ok"}
        ```
    """
    if isinstance(value, str):
        try:
            value.encode("utf-8")
            return value
        except UnicodeEncodeError:
            return value.encode("utf-16-le", "surrogatepass").decode(
                "utf-16-le", "replace"
            )
    if isinstance(value, dict):
        return {
            replace_lone_surrogates(key): replace_lone_surrogates(item)
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [replace_lone_surrogates(item) for item in value]
    return value
