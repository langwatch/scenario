/**
 * Whether a spoken line is a reading of its text.
 *
 * Compares the text with the transcript word by word. Case, punctuation and
 * stage directions such as `[laughs]` do not count, numbers are equal as digits
 * and as English words, and common abbreviations equal the full word. A number,
 * currency or weekday that changed is never accepted.
 */

/** One word in this many may differ. Shorter lines must match completely. */
const WORDS_PER_DIFFERENCE = 10;

const SMALL =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const ORDINALS =
  "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const VALUES = new Map<string, number>([
  ...SMALL.map((word, value): [string, number] => [word, value]),
  ...ORDINALS.map((word, index): [string, number] => [word, index + 1]),
  ...TENS.map((word, index): [string, number] => [word, 20 + 10 * index]),
  ["thirtieth", 30],
]);
const SCALES = new Map([
  ["hundred", 100],
  ["thousand", 1000],
  ["million", 1_000_000],
]);
/** How many zeros a scale word adds. */
const ZEROS = new Map([
  ["hundred", 2],
  ["thousand", 3],
  ["million", 6],
  ["billion", 9],
]);
const FULL_WORDS = new Map([
  ["u", "you"],
  ["ok", "okay"],
  ["pls", "please"],
  ["plz", "please"],
  ["thx", "thanks"],
  ["cannot", "cant"],
  ["mr", "mister"],
  ["mrs", "missus"],
  ["dr", "doctor"],
  ["st", "street"],
  ["ave", "avenue"],
  ["ext", "extension"],
  ["etc", "etcetera"],
  ["vs", "versus"],
  ["km", "kilometers"],
  ["kilometer", "kilometers"],
  ["kms", "kilometers"],
  ["cm", "centimeters"],
  ["centimeter", "centimeters"],
  ["kg", "kilograms"],
  ["kilogram", "kilograms"],
  ["kgs", "kilograms"],
  ["lb", "pounds"],
  ["lbs", "pounds"],
  ["mins", "minutes"],
  ["min", "minutes"],
  ["negative", "minus"],
  ["dollar", "dollars"],
  ["euro", "euros"],
  ["pound", "pounds"],
]);
const SIGNS = new Map([
  ["$", "dollars"],
  ["\u20ac", "euros"],
  ["\u00a3", "pounds"],
]);
const UNITS = new Map([
  ...SIGNS,
  ["\u00a2", "cents"],
  ["dollar", "dollars"],
  ["euro", "euros"],
  ["pound", "pounds"],
  ["cent", "cents"],
  ...["dollars", "euros", "pounds", "cents", "pence"].map(
    (word): [string, string] => [word, word],
  ),
]);
const CURRENCY = /^(?:dollars|euros|pounds)$/;
const WEEKDAY = /^(?:mon|tues|wednes|thurs|fri|satur|sun)day$/;
/** Words that belong to the number before them. */
const JOINERS = new Set("and percent cent cents pence".split(" "));
/** Thai, Lao, Japanese and Chinese put no spaces between words. */
const UNSPACED = "\\u0e00-\\u0eff\\u3040-\\u30ff\\u3400-\\u9fff";
const TOKEN = new RegExp(
  `\\p{Nd}+|[${UNSPACED}]|(?:(?![${UNSPACED}])\\p{L})+`,
  "gu",
);

const PART = /\d+(?:[.,:]\d+)*|\p{L}+|[$\u20ac\u00a3\u00a2]/gu;

/** The value of a digit of any script. Each script has its ten digits in a row. */
function digitValue(digit: string): string {
  const code = digit.codePointAt(0) ?? 0;
  let before = 0;
  while (/\p{Nd}/u.test(String.fromCodePoint(code - before - 1))) before += 1;
  return String(before % 10);
}

const isNumber = (word: string) => /^\p{Nd}+(?:\.\p{Nd})?$/u.test(word);

/** Collects one number, spoken or written, as a string of digits. */
class SpokenNumber {
  digits = "";
  private thousands = 0;
  private rest: number | null = null;

  addDigits(digits: string): void {
    this.flush();
    this.digits += digits;
  }

  addValue(value: number): void {
    const { rest } = this;
    if (rest !== null && value > 0) {
      const space = value < 10 ? 10 : 100;
      const followsTen = rest % 100 === 10;
      if (
        (rest % space === 0 && !followsTen && rest > 0) ||
        (rest === 0 && this.thousands > 0)
      ) {
        this.rest = rest + value;
        return;
      }
    }
    this.flush();
    this.rest = value;
  }

  scale(factor: number): void {
    if (this.rest === null) {
      this.digits += String(factor).slice(1);
    } else if (factor === 100) {
      this.rest *= factor;
    } else {
      this.thousands += this.rest * factor;
      this.rest = 0;
    }
  }

  flush(): void {
    if (this.rest !== null) this.digits += String(this.thousands + this.rest);
    this.thousands = 0;
    this.rest = null;
  }

  /** The digits. Only a single decimal keeps its point: 1.5 is not 15. */
  toString(): string {
    this.flush();
    return isNumber(this.digits)
      ? this.digits
      : this.digits.replaceAll(".", "");
  }
}

function cleanUp(text: string): string {
  return text
    .replace(/\[[^\]]*\]/g, " ")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\p{Nd}/gu, digitValue)
    .replace(/['\u2019]/g, "");
}

/** The value of a word such as "five" or "forty", and not of "fifth". */
const cardinal = (word: string) =>
  SMALL.includes(word) || TENS.includes(word) ? VALUES.get(word) : undefined;

/** The digits of one whole number. Null for "forty-nine ninety-five". */
function readInteger(words: string[]): string | null {
  const [first = "", ...others] = words;
  if (/^\d+$/.test(first)) {
    if (!others.every((word) => ZEROS.has(word))) return null;
    return first + others.map((word) => "0".repeat(ZEROS.get(word) ?? 0)).join("");
  }
  const scales = words.filter((word) => ZEROS.has(word) && word !== "hundred");
  const grows = (word: string, index: number) =>
    index > 0 && (ZEROS.get(word) ?? 0) >= (ZEROS.get(scales[index - 1] ?? "") ?? 0);
  if (scales.some(grows)) return null;
  const number = new SpokenNumber();
  for (const word of words) {
    const value = cardinal(word);
    const zeros = ZEROS.get(word);
    if (value !== undefined) number.addValue(value);
    else if (zeros !== undefined) number.scale(10 ** zeros);
    else if (word !== "and") return null;
  }
  return number.digits ? null : String(number) || null;
}

/** The digits of a number without outer zeros, and its power of ten: 1.5 is 15e-1. */
function toValue(digits: string, power: number): string {
  const short = digits.replace(/^0+/, "").replace(/0+$/, "");
  const zeros = digits.length - digits.replace(/0+$/, "").length;
  return short ? `${short}e${power + zeros}` : "0e0";
}

interface NumberRead {
  /** The point of 1.200 may separate thousands, so it has two values. */
  values: string[];
  hasDecimals: boolean;
}

interface Amount extends NumberRead {
  unit: string;
  /** The line with 777 in place of the number. */
  line: string;
}

function readNumber(words: string[]): NumberRead | null {
  const [first = "", ...others] = words;
  const written = /^(\d+)[.,](\d+)$/.exec(first);
  const point = words.indexOf("point");
  let whole: string | null;
  let decimals = "";
  let zeros = 0;
  if (point >= 0) {
    whole = readInteger(words.slice(0, point));
    const spelled = words.slice(point + 1);
    zeros = ZEROS.get(spelled.at(-1) ?? "") ?? 0;
    if (zeros) spelled.pop();
    const number = new SpokenNumber();
    for (const word of spelled) {
      const value = cardinal(word);
      if (value !== undefined) number.addValue(value);
      else if (/^(?:oh|o|\d+)$/.test(word)) number.addDigits(word.replace(/^oh?$/, "0"));
      else return null;
    }
    decimals = String(number);
    if (!decimals) return null;
  } else if (written) {
    [, whole = "", decimals = ""] = written;
    zeros = ZEROS.get(others[0] ?? "") ?? 0;
    if (others.length > (zeros ? 1 : 0)) return null;
  } else {
    whole = readInteger(words);
  }
  if (whole === null) return null;
  const digits = whole + decimals;
  const values = [toValue(digits, zeros - decimals.length)];
  if (written && decimals.length === 3 && !zeros) values.push(toValue(digits, 0));
  return { values, hasDecimals: decimals !== "" };
}

/** Reads "one dollar and five cents" as 1.05. */
function readCents(dollars: string[], rest: string[]): NumberRead | null {
  const whole = readInteger(dollars);
  const cents = readInteger(rest[0] === "and" ? rest.slice(1) : rest);
  if (!whole || !cents || cents.length > 2) return null;
  return { values: [toValue(whole + cents.padStart(2, "0"), -2)], hasDecimals: true };
}

/** The number of a line that has only one, such as "$1.5 million". */
function findAmount(line: string): Amount | null {
  const parts = [...line.matchAll(PART)];
  const isNumeric = ([word]: RegExpExecArray) =>
    /^\d/.test(word) || VALUES.has(word) || ZEROS.has(word);
  let first = parts.findIndex(isNumeric);
  let last = parts.findLastIndex(isNumeric);
  if (first < 0) return null;
  while (/^(?:point|oh?)$/.test(parts[last + 1]?.[0] ?? "")) last += 1;
  const words = parts.map(([word]) =>
    (UNITS.get(word) ?? word).replace(/,(?=\d{3}(?!\d))/g, ""),
  );
  const number = words.slice(first, last + 1);
  let unit = "";
  if (SIGNS.has(parts[first - 1]?.[0] ?? "")) {
    first -= 1;
    unit = words[first] ?? "";
  } else if (UNITS.has(parts[last + 1]?.[0] ?? "")) {
    last += 1;
    unit = words[last] ?? "";
  }
  const at = number.findIndex((word) => CURRENCY.test(word));
  let read: NumberRead | null;
  if (at >= 0 && unit === (number[at] === "pounds" ? "pence" : "cents")) {
    read = readCents(number.slice(0, at), number.slice(at + 1));
    unit = number[at] ?? "";
  } else {
    read = readNumber(number);
  }
  const start = parts[first];
  const end = parts[last];
  if (!read || !start || !end) return null;
  const stop = end.index + end[0].length;
  if (/(?<!\w)[-\u2212]\d/.test(line.slice(start.index, stop))) return null;
  const saidUnit = unit === "cents" ? "" : unit === "pence" ? "pounds" : unit;
  const before = line.slice(0, start.index);
  const after = line.slice(stop);
  return { ...read, unit, line: `${before}777 ${saidUnit} ${after}` };
}

function isSameAmount(one: Amount, other: Amount): boolean {
  /** The values, times 100 when only the other amount is in cents. */
  const inCents = ({ values, unit }: Amount, otherUnit: string) => {
    if (!/^(?:cents|pence)$/.test(otherUnit) || unit === "" || unit === otherUnit) {
      return values;
    }
    if ((otherUnit === "pence") !== (unit === "pounds")) return [];
    return values.map((value) => {
      const [digits = "", power] = value.split("e");
      return toValue(digits, Number(power) + 2);
    });
  };
  const others = inCents(other, one.unit);
  return inCents(one, other.unit).some((value) => others.includes(value));
}

/** Splits into words. A number becomes one word of digits. */
function toWords(text: string): string[] {
  const clean = cleanUp(text)
    .replace(
      /([$\u20ac\u00a3])\s*(\d(?:[\d.,]*\d)?)/g,
      (_, sign: string, amount: string) => `${amount} ${SIGNS.get(sign)} `,
    )
    .replace(/(?<!\S)[-\u2212](?=\d)/g, "minus ")
    .replace(/(?<=\d)(?:st|nd|rd|th|[.:]00)\b/g, "")
    .replace(/(?<=\d)[.,](?=\d(?!\d))/g, " point ")
    .replace(/\ba (?=(?:hundred|thousand|million)\b)/g, "one ");

  const words: string[] = [];
  let number: SpokenNumber | null = null;
  let currencies: string[] = [];
  let spelling = false;
  for (const token of clean.match(TOKEN) ?? []) {
    const value = VALUES.get(token);
    if (isNumber(token) || value !== undefined) {
      number ??= new SpokenNumber();
      if (value === undefined) number.addDigits(token);
      else number.addValue(value);
      continue;
    }
    if (number) {
      const factor = SCALES.get(token);
      if (factor !== undefined) {
        number.scale(factor);
        continue;
      }
      if (token === "oh" || token === "o") {
        number.addDigits("0");
        continue;
      }
      if (token === "point") {
        number.addDigits(".");
        continue;
      }
      const currency = FULL_WORDS.get(token) ?? token;
      if (CURRENCY.test(currency)) {
        number.flush();
        currencies.push(currency);
        continue;
      }
      if (JOINERS.has(token)) {
        if (token !== "and") number.flush();
        continue;
      }
      words.push(String(number), ...currencies);
      number = null;
      currencies = [];
      spelling = false;
    }
    // "A C" and "AC" are the same word.
    const letter = /^[a-z]$/.test(token);
    if (letter && spelling) words.push(`${words.pop()}${token}`);
    else words.push(token);
    spelling = letter;
  }
  if (number) words.push(String(number), ...currencies);
  return words.map((word) => FULL_WORDS.get(word) ?? word);
}

const dropCurrencies = (words: string[]) =>
  words.filter(
    (word, index) =>
      !(CURRENCY.test(word) && isNumber(words[index - 1] ?? "")),
  );

/** Whether both lists hold as many words of this kind, but not the same ones. */
function changed(kind: RegExp, wanted: string[], said: string[]): boolean {
  const before = wanted.filter((word) => kind.test(word));
  const after = said.filter((word) => kind.test(word));
  return before.length === after.length && before.join(" ") !== after.join(" ");
}

/** Equal but for small numbers written as a word we cannot read: 3 and "drie". */
function equalButForSmallNumbers(wanted: string[], said: string[]): boolean {
  return (
    wanted.length > 1 &&
    wanted.length === said.length &&
    wanted.every((word, index) => {
      const other = said[index] ?? "";
      if (word === other) return true;
      const number = isNumber(word) ? word : other;
      return isNumber(word) !== isNumber(other) && number.length <= 2;
    })
  );
}

const countNegations = (words: string[]) =>
  words.filter((word) => /^(?:no|not|never|minus|.+nt)$/.test(word)).length;

/** How many words must be added, dropped or changed to get the other list. */
function countDifferences(wanted: string[], said: string[]): number {
  let row = [0, ...said.map((_, index) => index + 1)];
  wanted.forEach((word, i) => {
    let left = i + 1;
    let diagonal = i;
    row = [
      left,
      ...said.map((other, j) => {
        const above = row[j + 1] ?? 0;
        const changed = diagonal + (word === other ? 0 : 1);
        diagonal = above;
        left = Math.min(changed, above + 1, left + 1);
        return left;
      }),
    ];
  });
  return row.at(-1) ?? 0;
}

/** Whether `spoken` is a reading of `text`, from its first word to its last. */
export function saidTheText(text: string, spoken: string): boolean {
  const one = findAmount(cleanUp(text));
  const other = findAmount(cleanUp(spoken));
  const isDecimal = one && other && (one.hasDecimals || other.hasDecimals);
  if (isDecimal && !isSameAmount(one, other)) return false;
  let wanted = toWords(isDecimal ? one.line : text);
  let said = toWords(isDecimal ? other.line : spoken);
  if (wanted.length === 0) return true;
  if (said.length === 0) return false;
  // "$5" may be read as "five".
  if (!said.some((word) => CURRENCY.test(word))) wanted = dropCurrencies(wanted);
  if (!wanted.some((word) => CURRENCY.test(word))) said = dropCurrencies(said);
  if (wanted.join("") === said.join("")) return true;
  if (
    countNegations(wanted) !== countNegations(said) ||
    changed(CURRENCY, wanted, said) ||
    changed(WEEKDAY, wanted, said)
  ) {
    return false;
  }
  if (equalButForSmallNumbers(wanted, said)) return true;
  return (
    wanted.filter(isNumber).join(" ") === said.filter(isNumber).join(" ") &&
    wanted[0] === said[0] &&
    wanted.at(-1) === said.at(-1) &&
    countDifferences(wanted, said) <=
      Math.floor(wanted.length / WORDS_PER_DIFFERENCE)
  );
}