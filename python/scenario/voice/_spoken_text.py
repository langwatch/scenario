"""
Whether a spoken line is a reading of its text.

Compares the text with the transcript word by word. Case, punctuation and stage
directions such as ``[laughs]`` do not count, numbers are equal as digits and as
English words, and a word equals its abbreviation.

Port of ``javascript/src/voice/tts/spoken-text.ts``; the two SDKs keep the same
semantics on purpose.
"""

from __future__ import annotations

import re
import unicodedata
from typing import List, Optional

#: One word in this many may differ. Shorter lines must match completely.
WORDS_PER_DIFFERENCE = 10

_SMALL = (
    "zero one two three four five six seven eight nine ten eleven twelve thirteen "
    "fourteen fifteen sixteen seventeen eighteen nineteen"
).split()
_TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split()
_VALUES = {
    **{word: value for value, word in enumerate(_SMALL)},
    **{word: 20 + 10 * index for index, word in enumerate(_TENS)},
}
_SCALES = {"hundred": 100, "thousand": 1000, "million": 1_000_000}
#: Words that belong to the number before them.
_JOINERS = frozenset(
    "and point percent dollar dollars cent cents euro euros".split()
)
#: Thai, Lao, Japanese and Chinese put no spaces between words.
_UNSPACED = "\u0e00-\u0eff\u3040-\u30ff\u3400-\u9fff"
_NEGATION = re.compile(r"no|not|never|cannot|\w+nt")
_TOKEN = re.compile(rf"\d+|[{_UNSPACED}]|[^\W\d_{_UNSPACED}]+")


class _Number:
    """Collects one number, spoken or written, as a string of digits."""

    def __init__(self) -> None:
        self.digits = ""
        self._thousands = 0
        self._rest: Optional[int] = None

    def add_digits(self, digits: str) -> None:
        self.flush()
        self.digits += digits

    def add_value(self, value: int) -> None:
        rest = self._rest
        if rest is not None and value:
            space = 10 if value < 10 else 100
            follows_ten = rest % 100 == 10
            if (rest % space == 0 and not follows_ten and rest) or (
                rest == 0 and self._thousands
            ):
                self._rest = rest + value
                return
        self.flush()
        self._rest = value

    def scale(self, factor: int) -> None:
        if self._rest is None:
            self.digits += str(factor)[1:]
        elif factor == 100:
            self._rest *= factor
        else:
            self._thousands = (self._thousands + self._rest) * factor
            self._rest = 0

    def flush(self) -> None:
        if self._rest is not None:
            self.digits += str(self._thousands + self._rest)
        self._thousands, self._rest = 0, None


def _words(text: str) -> List[str]:
    """Split into words. A number becomes one word of digits."""
    text = unicodedata.normalize("NFKC", re.sub(r"\[[^\]]*\]", " ", text)).lower()
    text = re.sub(r"['\u2019]", "", text)
    text = re.sub(r"(?<=\d)(?:st|nd|rd|th|[.:]00)\b", "", text)
    text = re.sub(r"\ba (?=(?:hundred|thousand|million)\b)", "one ", text)

    words: List[str] = []
    number: Optional[_Number] = None
    spelling = False
    for token in _TOKEN.findall(text):
        if token.isdecimal() or token in _VALUES:
            number = number or _Number()
            if token.isdecimal():
                number.add_digits(token)
            else:
                number.add_value(_VALUES[token])
            continue
        if number is not None:
            if token in _SCALES:
                number.scale(_SCALES[token])
                continue
            if token in ("oh", "o"):
                number.add_digits("0")
                continue
            if token in _JOINERS:
                if token != "and":
                    number.flush()
                continue
            number.flush()
            words.append(number.digits)
            number, spelling = None, False
        # "A C" and "AC" are the same word.
        letter = len(token) == 1 and token.isascii()
        if letter and spelling:
            words[-1] += token
        else:
            words.append(token)
        spelling = letter
    if number is not None:
        number.flush()
        words.append(number.digits)
    return words


def _is_subsequence(short: str, long: str) -> bool:
    rest = iter(long)
    return all(char in rest for char in short)


def _alike(a: str, b: str) -> bool:
    if a == b:
        return True
    if a.isdecimal() and b.isdecimal():
        return False
    if a.isdecimal() or b.isdecimal():
        # An ordinal, or a number in another language.
        return True
    short, long = sorted((a, b), key=len)
    if long in (f"{short}t", f"{short}nt"):
        # "can" and "can't" mean the opposite.
        return False
    return short[0] == long[0] and _is_subsequence(short, long)


def _count_negations(words: List[str]) -> int:
    return sum(1 for word in words if _NEGATION.fullmatch(word))


def _differences(wanted: List[str], said: List[str]) -> int:
    """How many words must be added, dropped or changed to get the other list."""
    row = list(range(len(said) + 1))
    for i, word in enumerate(wanted, start=1):
        diagonal, row[0] = row[0], i
        for j, other in enumerate(said, start=1):
            changed = diagonal + (0 if _alike(word, other) else 1)
            diagonal = row[j]
            row[j] = min(changed, row[j] + 1, row[j - 1] + 1)
    return row[-1]


def said_the_text(text: str, spoken: str) -> bool:
    """Whether ``spoken`` is a reading of ``text``, from its first word to its last."""
    wanted, said = _words(text), _words(spoken)
    if not wanted:
        return True
    if not said:
        return False
    if "".join(wanted) == "".join(said):
        return True
    if len(wanted) == 1 and wanted[0].isdecimal():
        return False
    return (
        _count_negations(wanted) == _count_negations(said)
        and _alike(wanted[0], said[0])
        and _alike(wanted[-1], said[-1])
        and _differences(wanted, said) <= len(wanted) // WORDS_PER_DIFFERENCE
    )
