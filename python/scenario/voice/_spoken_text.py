"""
Whether a spoken line is a reading of its text.

Compares the text with the transcript word by word. Case, punctuation and stage
directions such as ``[laughs]`` do not count, numbers are equal as digits and as
English words, and common abbreviations equal the full word. A number, currency
or weekday that changed is never accepted.

Port of ``javascript/src/voice/tts/spoken-text.ts``; the two SDKs keep the same
semantics on purpose.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Dict, List, Optional

#: One word in this many may differ. Shorter lines must match completely.
WORDS_PER_DIFFERENCE = 10

_SMALL = (
    "zero one two three four five six seven eight nine ten eleven twelve thirteen "
    "fourteen fifteen sixteen seventeen eighteen nineteen"
).split()
_ORDINALS = (
    "first second third fourth fifth sixth seventh eighth ninth tenth eleventh "
    "twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth "
    "nineteenth twentieth"
).split()
_TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split()
_VALUES = {
    **{word: value for value, word in enumerate(_SMALL)},
    **{word: value for value, word in enumerate(_ORDINALS, start=1)},
    **{word: 20 + 10 * index for index, word in enumerate(_TENS)},
    "thirtieth": 30,
}
_SCALES = {"hundred": 100, "thousand": 1000, "million": 1_000_000}
_FULL_WORDS: Dict[str, str] = {
    "u": "you",
    "ok": "okay",
    "pls": "please",
    "plz": "please",
    "thx": "thanks",
    "cannot": "cant",
    "mr": "mister",
    "mrs": "missus",
    "dr": "doctor",
    "st": "street",
    "ave": "avenue",
    "ext": "extension",
    "etc": "etcetera",
    "vs": "versus",
    "km": "kilometers",
    "kilometer": "kilometers",
    "kms": "kilometers",
    "cm": "centimeters",
    "centimeter": "centimeters",
    "kg": "kilograms",
    "kilogram": "kilograms",
    "kgs": "kilograms",
    "lb": "pounds",
    "lbs": "pounds",
    "mins": "minutes",
    "min": "minutes",
    "negative": "minus",
    "dollar": "dollars",
    "euro": "euros",
    "pound": "pounds",
}
_SIGNS = {"$": "dollars", "\u20ac": "euros", "\u00a3": "pounds"}
_CURRENCY = re.compile(r"dollars|euros|pounds")
_WEEKDAY = re.compile(r"(?:mon|tues|wednes|thurs|fri|satur|sun)day")
#: Words that belong to the number before them.
_JOINERS = frozenset("and percent cent cents pence".split())
#: Thai, Lao, Japanese and Chinese put no spaces between words.
_UNSPACED = "\u0e00-\u0eff\u3040-\u30ff\u3400-\u9fff"
_NEGATION = re.compile(r"no|not|never|minus|\w+nt")
_NUMBER = re.compile(r"\d+(?:\.\d)?")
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
            self._thousands += self._rest * factor
            self._rest = 0

    def flush(self) -> None:
        if self._rest is not None:
            self.digits += str(self._thousands + self._rest)
        self._thousands, self._rest = 0, None

    def __str__(self) -> str:
        """The digits. Only a single decimal keeps its point: 1.5 is not 15."""
        self.flush()
        if _NUMBER.fullmatch(self.digits):
            return self.digits
        return self.digits.replace(".", "")


def _words(text: str) -> List[str]:
    """Split into words. A number becomes one word of digits."""
    text = unicodedata.normalize("NFKC", re.sub(r"\[[^\]]*\]", " ", text)).lower()
    # Digits of every script count the same.
    text = re.sub(r"\d", lambda digit: str(int(digit[0])), text)
    text = re.sub(r"['\u2019]", "", text)
    text = re.sub(
        r"([$\u20ac\u00a3])\s*(\d(?:[\d.,]*\d)?)",
        lambda match: f"{match[2]} {_SIGNS[match[1]]} ",
        text,
    )
    text = re.sub(r"(?<!\S)[-\u2212](?=\d)", "minus ", text)
    text = re.sub(r"(?<=\d)(?:st|nd|rd|th|[.:]00)\b", "", text)
    text = re.sub(r"(?<=\d)[.,](?=\d(?!\d))", " point ", text)
    text = re.sub(r"\ba (?=(?:hundred|thousand|million)\b)", "one ", text)

    words: List[str] = []
    number: Optional[_Number] = None
    currencies: List[str] = []
    spelling = False
    token: str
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
            if token == "point":
                number.add_digits(".")
                continue
            currency = _FULL_WORDS.get(token, token)
            if _CURRENCY.fullmatch(currency):
                number.flush()
                currencies.append(currency)
                continue
            if token in _JOINERS:
                if token != "and":
                    number.flush()
                continue
            words += [str(number), *currencies]
            number, currencies, spelling = None, [], False
        # "A C" and "AC" are the same word.
        letter = len(token) == 1 and token.isascii()
        if letter and spelling:
            words[-1] += token
        else:
            words.append(token)
        spelling = letter
    if number is not None:
        words += [str(number), *currencies]
    return [_FULL_WORDS.get(word, word) for word in words]


def _pick(kind: "re.Pattern[str]", words: List[str]) -> List[str]:
    return [word for word in words if kind.fullmatch(word)]


def _drop_currencies(words: List[str]) -> List[str]:
    return [
        word
        for before, word in zip(["", *words], words)
        if not (_CURRENCY.fullmatch(word) and _NUMBER.fullmatch(before))
    ]


def _changed(kind: "re.Pattern[str]", wanted: List[str], said: List[str]) -> bool:
    """Whether both lists hold as many words of this kind, but not the same ones."""
    before, after = _pick(kind, wanted), _pick(kind, said)
    return len(before) == len(after) and before != after


def _equal_but_for_small_numbers(wanted: List[str], said: List[str]) -> bool:
    """Equal but for small numbers written as a word we cannot read: 3 and "drie"."""

    def same(word: str, other: str) -> bool:
        if word == other:
            return True
        numbers = _pick(_NUMBER, [word, other])
        return len(numbers) == 1 and len(numbers[0]) <= 2

    return 1 < len(wanted) == len(said) and all(map(same, wanted, said))


def _count_negations(words: List[str]) -> int:
    return sum(1 for word in words if _NEGATION.fullmatch(word))


def _differences(wanted: List[str], said: List[str]) -> int:
    """How many words must be added, dropped or changed to get the other list."""
    row = list(range(len(said) + 1))
    for i, word in enumerate(wanted, start=1):
        diagonal, row[0] = row[0], i
        for j, other in enumerate(said, start=1):
            changed = diagonal + (word != other)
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
    # "$5" may be read as "five".
    if not _pick(_CURRENCY, said):
        wanted = _drop_currencies(wanted)
    if not _pick(_CURRENCY, wanted):
        said = _drop_currencies(said)
    if "".join(wanted) == "".join(said):
        return True
    if (
        _count_negations(wanted) != _count_negations(said)
        or _changed(_CURRENCY, wanted, said)
        or _changed(_WEEKDAY, wanted, said)
    ):
        return False
    if _equal_but_for_small_numbers(wanted, said):
        return True
    return (
        _pick(_NUMBER, wanted) == _pick(_NUMBER, said)
        and wanted[0] == said[0]
        and wanted[-1] == said[-1]
        and _differences(wanted, said) <= len(wanted) // WORDS_PER_DIFFERENCE
    )