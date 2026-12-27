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
from typing import Dict, List, NamedTuple, Optional, Set, Tuple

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
#: How many zeros a scale word adds.
_ZEROS = {"hundred": 2, "thousand": 3, "million": 6, "billion": 9}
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
_UNITS = {
    **_SIGNS,
    **{word: word for word in "dollars euros pounds cents pence".split()},
    **{"dollar": "dollars", "euro": "euros", "pound": "pounds"},
    **{"cent": "cents", "\u00a2": "cents"},
}
_WEEKDAY = re.compile(r"(?:mon|tues|wednes|thurs|fri|satur|sun)day")
#: Words that belong to the number before them.
_JOINERS = frozenset("and percent cent cents pence".split())
#: Thai, Lao, Japanese and Chinese put no spaces between words.
_UNSPACED = "\u0e00-\u0eff\u3040-\u30ff\u3400-\u9fff"
_NEGATION = re.compile(r"no|not|never|minus|\w+nt")
_NUMBER = re.compile(r"\d+(?:\.\d)?")
_TOKEN = re.compile(rf"\d+|[{_UNSPACED}]|[^\W\d_{_UNSPACED}]+")
_PART = re.compile(r"\d+(?:[.,:]\d+)*|[^\W\d_]+|[$\u20ac\u00a3\u00a2]")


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


def _clean(text: str) -> str:
    text = unicodedata.normalize("NFKC", re.sub(r"\[[^\]]*\]", " ", text)).lower()
    # Digits of every script count the same.
    text = re.sub(r"\d", lambda digit: str(int(digit[0])), text)
    return re.sub(r"['\u2019]", "", text)


def _integer(words: List[str]) -> Optional[str]:
    """The digits of one whole number. None for "forty-nine ninety-five"."""
    if words and words[0].isdecimal():
        if not all(word in _ZEROS for word in words[1:]):
            return None
        return words[0] + "0" * sum(_ZEROS[word] for word in words[1:])
    scales = [_ZEROS[word] for word in words if word in _ZEROS and word != "hundred"]
    if scales != sorted(set(scales), reverse=True):
        return None
    number = _Number()
    for word in words:
        if word in _SMALL or word in _TENS:
            number.add_value(_VALUES[word])
        elif word in _ZEROS:
            number.scale(10 ** _ZEROS[word])
        elif word != "and":
            return None
    return None if number.digits else str(number) or None


#: The digits of a number without outer zeros, and its power of ten: 1.5 is ("15", -1).
_Value = Tuple[str, int]


def _value(digits: str, power: int) -> _Value:
    digits = digits.lstrip("0")
    short = digits.rstrip("0")
    return short, power + len(digits) - len(short) if short else 0


class _Amount(NamedTuple):
    values: Set[_Value]
    unit: str
    has_decimals: bool
    #: The line with 777 in place of the number.
    line: str


def _read_number(words: List[str]) -> Optional[Tuple[Set[_Value], bool]]:
    """The values of one number, and whether it has decimals."""
    zeros = 0
    written = re.fullmatch(r"(\d+)[.,](\d+)", words[0]) if words else None
    if "point" in words:
        at = words.index("point")
        whole, spelled = _integer(words[:at]), words[at + 1 :]
        if spelled and spelled[-1] in _ZEROS:
            zeros = _ZEROS[spelled.pop()]
        number = _Number()
        for word in spelled:
            if word in _SMALL or word in _TENS:
                number.add_value(_VALUES[word])
            elif word in ("oh", "o") or word.isdecimal():
                number.add_digits("0" if word in ("oh", "o") else word)
            else:
                return None
        decimals = str(number)
        if not decimals:
            return None
    elif written:
        whole, decimals = written.groups()
        if len(words) == 2 and words[1] in _ZEROS:
            zeros = _ZEROS[words[1]]
        elif len(words) > 1:
            return None
    else:
        whole, decimals = _integer(words), ""
    if whole is None:
        return None
    values = {_value(whole + decimals, zeros - len(decimals))}
    if written and len(decimals) == 3 and not zeros:
        # The point of 1.200 may separate thousands.
        values.add(_value(whole + decimals, 0))
    return values, bool(decimals)


def _find_amount(line: str) -> Optional[_Amount]:
    """The number of a line that has only one, such as "$1.5 million"."""
    parts = list(_PART.finditer(line))
    numeric = [
        index
        for index, part in enumerate(parts)
        if part[0][0].isdecimal() or part[0] in _VALUES or part[0] in _ZEROS
    ]
    if not numeric:
        return None
    first, last = numeric[0], numeric[-1]
    while last + 1 < len(parts) and parts[last + 1][0] in ("point", "oh", "o"):
        last += 1
    words = [_UNITS.get(part[0], part[0]) for part in parts]
    words = [re.sub(r",(?=\d{3}(?!\d))", "", word) for word in words]
    number, unit = words[first : last + 1], ""
    if first and parts[first - 1][0] in _SIGNS:
        first -= 1
        unit = words[first]
    elif last + 1 < len(parts) and words[last + 1] in _UNITS:
        last += 1
        unit = words[last]
    read = None
    currency = next((word for word in number if _CURRENCY.fullmatch(word)), None)
    if currency and unit == ("pence" if currency == "pounds" else "cents"):
        # "one dollar and five cents"
        at = number.index(currency)
        rest = number[at + 1 :]
        whole = _integer(number[:at])
        cents = _integer(rest[1:] if rest[:1] == ["and"] else rest)
        if whole and cents and len(cents) <= 2:
            read = {_value(whole + cents.zfill(2), -2)}, True
            unit = currency
    else:
        read = _read_number(number)
    start, end = parts[first].start(), parts[last].end()
    if read is None or re.search(r"(?<!\w)[-\u2212]\d", line[start:end]):
        return None
    said_unit = {"cents": "", "pence": "pounds"}.get(unit, unit)
    line = f"{line[:start]}777 {said_unit} {line[end:]}"
    return _Amount(read[0], unit, read[1], line)


def _same_amount(one: _Amount, other: _Amount) -> bool:
    def in_cents(amount: _Amount, unit: str) -> Set[_Value]:
        """The values, times 100 when only the other amount is in cents."""
        if unit not in ("cents", "pence") or amount.unit in ("", unit):
            return amount.values
        if (unit == "pence") != (amount.unit == "pounds"):
            return set()
        return {_value(digits, power + 2) for digits, power in amount.values}

    return bool(in_cents(one, other.unit) & in_cents(other, one.unit))


def _words(text: str) -> List[str]:
    """Split into words. A number becomes one word of digits."""
    text = _clean(text)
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
    one, other = _find_amount(_clean(text)), _find_amount(_clean(spoken))
    if one and other and (one.has_decimals or other.has_decimals):
        if not _same_amount(one, other):
            return False
        text, spoken = one.line, other.line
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