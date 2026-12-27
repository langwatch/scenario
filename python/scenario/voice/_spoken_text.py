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
_SCALES = {
    "hundred": 100,
    "thousand": 1000,
    "million": 1_000_000,
    "billion": 1_000_000_000,
}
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
_NUMBER = re.compile(r"\d[\d.;|&,]*")
_TOKEN = re.compile(rf"\d+|[{_UNSPACED}]|[^\W\d_{_UNSPACED}]+|,(?=\s)")


class _Number:
    """
    Collects numbers that follow each other, spoken or written, as one string of
    digits. "." marks a decimal point, ";" a currency, "&" or "," another end of
    an amount, and "|" the end of a group of digits: "5 dollars 20" is "5;20",
    "5 and 20" is "5&20", and "9:30" and "nine thirty" are "9|30".
    """

    def __init__(self) -> None:
        self._ended = ""
        self._digits = ""
        self._thousands = 0
        self._rest: Optional[int] = None

    def add_digits(self, digits: str) -> None:
        self.flush()
        if self._digits[-1:].isdigit():
            self._digits += "|"
        self._digits += digits

    def add_point(self) -> None:
        self.flush()
        if self._digits[-1:].isdigit():
            self._digits += "."

    def end_amount(self, mark: str) -> None:
        """End an amount, so "million" and "cents" apply only to what follows it."""
        self.flush()
        if self._digits:
            self._ended += re.sub(r"\.$", "", self._digits) + mark
        self._digits = ""

    def end_unless_round(self, mark: str) -> None:
        """For "and" or a comma, which only continues "one hundred and five"."""
        value = self._thousands + (self._rest or 0)
        if value == 0 or value % 100:
            self.end_amount(mark)

    def end_cents(self) -> None:
        """Read "one dollar and five cents" as 1.05 and "fifty cents" as 0.50."""

        def divide(amount: "re.Match[str]") -> str:
            cents = amount[1].zfill(3)
            return f"{cents[:-2]}.{cents[-2:]}{amount[2] or ''}"

        self.flush()
        if self._ended.endswith(";") and re.fullmatch(r"\d{1,2}", self._digits):
            self._ended = f"{self._ended[:-1]}."
            self._digits = self._digits.zfill(2)
        else:
            # "one oh five cents" is 105 cents.
            digits = re.sub(r"\|0\|(\d)$", r"0\1", self._digits)
            self._digits = re.sub(r"(\d+)(?:\.([\d|]+))?$", divide, digits)
        self.end_amount("&")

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
        zeros = str(factor)[1:]
        # "Two point five four hundred" is 2.5 and 400.
        separate = factor == 100 and re.search(r"\.\d", self._digits)
        if "." in self._digits and not separate:
            # 1.5 million is 1500000, and 1.2345 thousand is 1234.5.
            self.flush()
            whole, _, decimals = self._digits.rpartition(".")
            decimals = decimals.replace("|", "").ljust(len(zeros), "0")
            whole, left = whole + decimals[: len(zeros)], decimals[len(zeros) :]
            self._digits = re.sub(r"^0+(?=\d)", "", whole) + (left and f".{left}")
        elif self._rest is None:
            self._digits += zeros
        elif factor == 100:
            self._rest *= factor
        else:
            self._thousands += self._rest * factor
            self._rest = 0

    def flush(self) -> None:
        rest, thousands = self._rest, self._thousands
        self._thousands, self._rest = 0, None
        if rest is not None:
            self.add_digits(str(thousands + rest))

    def __str__(self) -> str:
        self.flush()
        return re.sub(r"[.;|&,]$", "", self._ended + self._digits)


def _words(text: str) -> List[str]:
    """Split into words. A number becomes one word of digits."""
    text = unicodedata.normalize("NFKC", re.sub(r"\[[^\]]*\]", " ", text)).lower()
    text = text.replace("\u00a2", " cents ")
    # Digits of every script count the same.
    text = re.sub(r"\d", lambda digit: str(int(digit[0])), text)
    text = re.sub(r"['\u2019]", "", text)
    text = re.sub(
        r"([$\u20ac\u00a3])\s*"
        r"(\d(?:[\d.,]*\d)?(?: ?(?:thousand|million|billion)\b)?)",
        lambda match: f"{match[2]} {_SIGNS[match[1]]} ",
        text,
    )
    text = re.sub(r"(?<!\S)[-\u2212](?=\d)", "minus ", text)
    text = re.sub(r"(?<=\d)(?:st|nd|rd|th|[.:]00)\b", "", text)
    # A version, address or phone number has several points and no decimals.
    text = re.sub(
        r"\d+(?:\.\d+){2,}", lambda parts: parts[0].replace(".", " "), text
    )
    # Before exactly three digits it may separate thousands, but not in "1.234 million".
    text = re.sub(
        r"(?<=\d)(?:\.(?=\d{3} ?(?:hundred|thousand|million|billion)\b)"
        r"|[.,](?=\d)(?!\d{3}(?!\d)))",
        " point ",
        text,
    )
    text = re.sub(r"\ba (?=(?:hundred|thousand|million|billion)\b)", "one ", text)

    words: List[str] = []
    number: Optional[_Number] = None
    currencies: List[str] = []
    spelling = False
    token: str
    for token in _TOKEN.findall(text):
        if token == ",":
            if number is not None:
                number.end_unless_round(",")
            continue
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
                number.add_point()
                continue
            currency = _FULL_WORDS.get(token, token)
            if _CURRENCY.fullmatch(currency):
                number.end_amount(";")
                currencies.append(currency)
                continue
            if token in _JOINERS:
                if token in ("cent", "cents", "pence"):
                    number.end_cents()
                elif token == "and":
                    number.end_unless_round("&")
                else:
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


def _marks(number: str) -> Dict[int, str]:
    """The mark that follows each count of digits: "9.30" is {1: ".", 3: ""}."""
    marks: Dict[int, str] = {}
    digits = 0
    for group, mark in re.findall(r"(\d*)([.;|&,]|$)", number):
        digits += len(group)
        marks.setdefault(digits, mark)
    return marks


def _keeps_points(one: str, other: str) -> bool:
    """
    Whether every decimal point and amount of ``one`` has its place in ``other``.
    9.30 may be read as "nine thirty", but 1.2 not as "one two" or "one and two".
    A comma may also group the digits of a code, so "48, 21" may be read as "4821".
    """
    marks = {0: "", **_marks(other)}
    end = 0
    for amount in re.findall(r"[^;&,]+[;&,]?", one):
        whole, *decimals = re.sub(r"[|;&,]", "", amount).split(".")
        start, point = end, end + len(whole)
        end = point + sum(map(len, decimals))
        # 1.2.3 is a version, not a decimal.
        decimal = len(decimals) == 1
        if (decimal or amount.endswith(";")) and start not in marks:
            return False
        if amount.endswith((";", "&")) and end not in marks:
            return False
        if not decimal:
            # In "1.2 3.4" each point still needs a mark in its place.
            at = start
            for group in re.sub(r"[;&,]", "", amount).split("|"):
                if group.count(".") == 1 and at + group.index(".") not in marks:
                    return False
                at += len(group.replace(".", ""))
        elif (
            any(marks.get(at) == "." for at in range(start + 1, end + 1) if at != point)
            or marks.get(point) not in ([".", "|", ";"] if end - point > 1 else ["."])
        ):
            return False
    return True


def _same_digits(one: str, other: str) -> bool:
    """Whether two numbers have the same digits and neither lost a decimal point."""
    return (
        re.sub(r"\D", "", one) == re.sub(r"\D", "", other)
        and _keeps_points(one, other)
        and _keeps_points(other, one)
    )


def _same_number(one: str, other: str) -> bool:
    """Whether two numbers are the same: 1.25 is not 125, and 1.50 is 1.5."""
    if _same_digits(one, other):
        return True

    def drop_trailing_zeros(number: str) -> str:
        number = re.sub(r"(\.\d*?)0+(?!\|?\d)", r"\1", number)
        return re.sub(r"\.(?!\d)", "", number)

    one, other = drop_trailing_zeros(one), drop_trailing_zeros(other)
    decimals = re.compile(r"\.\d+")
    return decimals.findall(one) == decimals.findall(other) and _same_digits(one, other)


def _align_numbers(wanted: List[str], said: List[str]) -> List[str]:
    """Write each number of ``said`` as in ``wanted`` when they are the same number."""
    numbers = _pick(_NUMBER, wanted)
    if len(numbers) != len(_pick(_NUMBER, said)):
        return said
    left = iter(numbers)
    aligned: List[str] = []
    for word in said:
        if _NUMBER.fullmatch(word):
            number = next(left)
            aligned.append(number if _same_number(number, word) else word)
        else:
            aligned.append(word)
    return aligned


def _drop_currencies(words: List[str]) -> List[str]:
    """Drop the currencies that follow a number."""
    kept: List[str] = []
    after_number = False
    for word in words:
        number = bool(_NUMBER.fullmatch(word))
        after_number = number or (after_number and bool(_CURRENCY.fullmatch(word)))
        if number or not after_number:
            kept.append(word)
    return kept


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
        return len(numbers) == 1 and bool(re.fullmatch(r"\d{1,2}", numbers[0]))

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
    said = _align_numbers(wanted, said)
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