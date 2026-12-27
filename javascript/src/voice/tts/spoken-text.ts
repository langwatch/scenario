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
  ["billion", 1_000_000_000],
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
const CURRENCY = /^(?:dollars|euros|pounds)$/;
const WEEKDAY = /^(?:mon|tues|wednes|thurs|fri|satur|sun)day$/;
/** Words that belong to the number before them. */
const JOINERS = new Set("and percent cent cents pence".split(" "));
/** Thai, Lao, Japanese and Chinese put no spaces between words. */
const UNSPACED = "\\u0e00-\\u0eff\\u3040-\\u30ff\\u3400-\\u9fff";
const TOKEN = new RegExp(
  `\\p{Nd}+|[${UNSPACED}]|(?:(?![${UNSPACED}])\\p{L})+|,(?=\\s)`,
  "gu",
);

/** The value of a digit of any script. Each script has its ten digits in a row. */
function digitValue(digit: string): string {
  const code = digit.codePointAt(0) ?? 0;
  let before = 0;
  while (/\p{Nd}/u.test(String.fromCodePoint(code - before - 1))) before += 1;
  return String(before % 10);
}

const isNumber = (word: string) => /^\d[\d.;|&,]*$/.test(word);

/**
 * Collects numbers that follow each other, spoken or written, as one string of
 * digits. "." marks a decimal point, ";" a currency, "&" or "," another end of
 * an amount, and "|" the end of a group of digits: "5 dollars 20" is "5;20",
 * "5 and 20" is "5&20", and "9:30" and "nine thirty" are "9|30".
 */
class SpokenNumber {
  private ended = "";
  private digits = "";
  private thousands = 0;
  private rest: number | null = null;

  addDigits(digits: string): void {
    this.flush();
    if (/\d$/.test(this.digits)) this.digits += "|";
    this.digits += digits;
  }

  addPoint(): void {
    this.flush();
    if (/\d$/.test(this.digits)) this.digits += ".";
  }

  /** Ends an amount, so "million" and "cents" apply only to what follows it. */
  endAmount(mark: ";" | "&" | ","): void {
    this.flush();
    if (this.digits) this.ended += this.digits.replace(/\.$/, "") + mark;
    this.digits = "";
  }

  /** For "and" or a comma, which only continues "one hundred and five". */
  endUnlessRound(mark: "&" | ","): void {
    const value = this.thousands + (this.rest ?? 0);
    if (value === 0 || value % 100 !== 0) this.endAmount(mark);
  }

  /** Reads "one dollar and five cents" as 1.05 and "fifty cents" as 0.50. */
  endCents(): void {
    this.flush();
    if (this.ended.endsWith(";") && /^\d{1,2}$/.test(this.digits)) {
      this.ended = `${this.ended.slice(0, -1)}.`;
      this.digits = this.digits.padStart(2, "0");
    } else {
      // "one oh five cents" is 105 cents.
      const digits = this.digits.replace(/\|0\|(\d)$/, "0$1");
      this.digits = digits.replace(
        /(\d+)(?:\.([\d|]+))?$/,
        (_, cents: string, decimals = "") => {
          const padded = cents.padStart(3, "0");
          return `${padded.slice(0, -2)}.${padded.slice(-2)}${decimals}`;
        },
      );
    }
    this.endAmount("&");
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
    const zeros = String(factor).slice(1);
    // "Two point five four hundred" is 2.5 and 400.
    const separate = factor === 100 && /\.\d/.test(this.digits);
    if (this.digits.includes(".") && !separate) {
      // 1.5 million is 1500000, and 1.2345 thousand is 1234.5.
      this.flush();
      const point = this.digits.lastIndexOf(".");
      const decimals = this.digits
        .slice(point + 1)
        .replaceAll("|", "")
        .padEnd(zeros.length, "0");
      const whole = this.digits.slice(0, point) + decimals.slice(0, zeros.length);
      const left = decimals.slice(zeros.length);
      this.digits = whole.replace(/^0+(?=\d)/, "") + (left && `.${left}`);
    } else if (this.rest === null) {
      this.digits += zeros;
    } else if (factor === 100) {
      this.rest *= factor;
    } else {
      this.thousands += this.rest * factor;
      this.rest = 0;
    }
  }

  flush(): void {
    const { rest, thousands } = this;
    this.thousands = 0;
    this.rest = null;
    if (rest !== null) this.addDigits(String(thousands + rest));
  }

  toString(): string {
    this.flush();
    return (this.ended + this.digits).replace(/[.;|&,]$/, "");
  }
}

/** Splits into words. A number becomes one word of digits. */
function toWords(text: string): string[] {
  const clean = text
    .replace(/\[[^\]]*\]/g, " ")
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("\u00a2", " cents ")
    .replace(/\p{Nd}/gu, digitValue)
    .replace(/['\u2019]/g, "")
    .replace(
      /([$\u20ac\u00a3])\s*(\d(?:[\d.,]*\d)?(?: ?(?:thousand|million|billion)\b)?)/g,
      (_, sign: string, amount: string) => `${amount} ${SIGNS.get(sign)} `,
    )
    .replace(/(?<!\S)[-\u2212](?=\d)/g, "minus ")
    .replace(/(?<=\d)(?:st|nd|rd|th|[.:]00)\b/g, "")
    // A version, address or phone number has several points and no decimals.
    .replace(/\d+(?:\.\d+){2,}/g, (parts) => parts.replaceAll(".", " "))
    // Before exactly three digits it may separate thousands, but not in "1.234 million".
    .replace(
      /(?<=\d)(?:\.(?=\d{3} ?(?:hundred|thousand|million|billion)\b)|[.,](?=\d)(?!\d{3}(?!\d)))/g,
      " point ",
    )
    .replace(/\ba (?=(?:hundred|thousand|million|billion)\b)/g, "one ");

  const words: string[] = [];
  let number: SpokenNumber | null = null;
  let currencies: string[] = [];
  let spelling = false;
  for (const token of clean.match(TOKEN) ?? []) {
    if (token === ",") {
      number?.endUnlessRound(",");
      continue;
    }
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
        number.addPoint();
        continue;
      }
      const currency = FULL_WORDS.get(token) ?? token;
      if (CURRENCY.test(currency)) {
        number.endAmount(";");
        currencies.push(currency);
        continue;
      }
      if (JOINERS.has(token)) {
        if (/^(?:cents?|pence)$/.test(token)) number.endCents();
        else if (token === "and") number.endUnlessRound("&");
        else number.flush();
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

/** The mark that follows each count of digits: "9.30" is 1 => "." and 3 => "". */
function marksOf(number: string): Map<number, string> {
  const marks = new Map<number, string>();
  let digits = 0;
  for (const [, group = "", mark = ""] of number.matchAll(/(\d*)([.;|&,]|$)/g)) {
    digits += group.length;
    if (!marks.has(digits)) marks.set(digits, mark);
  }
  return marks;
}

/**
 * Whether every decimal point and amount of `one` has its place in `other`.
 * 9.30 may be read as "nine thirty", but 1.2 not as "one two" or "one and two".
 * A comma may also group the digits of a code, so "48, 21" may be read as "4821".
 */
function keepsPoints(one: string, other: string): boolean {
  const marks = marksOf(other).set(0, "");
  let end = 0;
  for (const amount of one.match(/[^;&,]+[;&,]?/g) ?? []) {
    const [whole = "", ...decimals] = amount.replace(/[|;&,]/g, "").split(".");
    const start = end;
    const point = start + whole.length;
    end = point + decimals.join("").length;
    // 1.2.3 is a version, not a decimal.
    const decimal = decimals.length === 1;
    if ((decimal || amount.endsWith(";")) && !marks.has(start)) return false;
    if (/[;&]$/.test(amount) && !marks.has(end)) return false;
    if (!decimal) {
      // In "1.2 3.4" each point still needs a mark in its place.
      let at = start;
      for (const group of amount.replace(/[;&,]/g, "").split("|")) {
        const pieces = group.split(".");
        const [first = ""] = pieces;
        if (pieces.length === 2 && !marks.has(at + first.length)) return false;
        at += pieces.join("").length;
      }
      continue;
    }
    const allowed = end - point > 1 ? [".", "|", ";"] : ["."];
    if (!allowed.includes(marks.get(point) ?? "")) return false;
    for (let at = start + 1; at <= end; at += 1) {
      if (at !== point && marks.get(at) === ".") return false;
    }
  }
  return true;
}

/** Whether two numbers have the same digits and neither lost a decimal point. */
function sameDigits(one: string, other: string): boolean {
  return (
    one.replace(/\D/g, "") === other.replace(/\D/g, "") &&
    keepsPoints(one, other) &&
    keepsPoints(other, one)
  );
}

const dropTrailingZeros = (number: string) =>
  number.replace(/(\.\d*?)0+(?!\|?\d)/g, "$1").replace(/\.(?!\d)/g, "");
const decimalsOf = (number: string) => (number.match(/\.\d+/g) ?? []).join();

/** Whether two numbers are the same: 1.25 is not 125, and 1.50 is 1.5. */
function sameNumber(one: string, other: string): boolean {
  if (sameDigits(one, other)) return true;
  const left = dropTrailingZeros(one);
  const right = dropTrailingZeros(other);
  return decimalsOf(left) === decimalsOf(right) && sameDigits(left, right);
}

/** Writes each number of `said` as in `wanted` when they are the same number. */
function alignNumbers(wanted: string[], said: string[]): string[] {
  const numbers = wanted.filter(isNumber);
  if (numbers.length !== said.filter(isNumber).length) return said;
  return said.map((word) => {
    if (!isNumber(word)) return word;
    const number = numbers.shift() ?? word;
    return sameNumber(number, word) ? number : word;
  });
}

/** Drops the currencies that follow a number. */
function dropCurrencies(words: string[]): string[] {
  let afterNumber = false;
  return words.filter((word) => {
    afterNumber = isNumber(word) || (afterNumber && CURRENCY.test(word));
    return !afterNumber || isNumber(word);
  });
}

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
      return isNumber(word) !== isNumber(other) && /^\d{1,2}$/.test(number);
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
  let wanted = toWords(text);
  let said = toWords(spoken);
  if (wanted.length === 0) return true;
  if (said.length === 0) return false;
  // "$5" may be read as "five".
  if (!said.some((word) => CURRENCY.test(word))) wanted = dropCurrencies(wanted);
  if (!wanted.some((word) => CURRENCY.test(word))) said = dropCurrencies(said);
  said = alignNumbers(wanted, said);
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