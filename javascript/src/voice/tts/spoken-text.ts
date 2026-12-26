/**
 * Whether a spoken line is a reading of its text.
 *
 * Compares the text with the transcript word by word. Case, punctuation and
 * stage directions such as `[laughs]` do not count, numbers are equal as digits
 * and as English words, and a word equals its abbreviation.
 */

/** One word in this many may differ. Shorter lines must match completely. */
const WORDS_PER_DIFFERENCE = 10;

const SMALL =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const VALUES = new Map<string, number>([
  ...SMALL.map((word, value): [string, number] => [word, value]),
  ...TENS.map((word, index): [string, number] => [word, 20 + 10 * index]),
]);
const SCALES = new Map([
  ["hundred", 100],
  ["thousand", 1000],
  ["million", 1_000_000],
]);
/** Words that belong to the number before them. */
const JOINERS = new Set(
  "and point percent dollar dollars cent cents euro euros".split(" "),
);
/** Thai, Lao, Japanese and Chinese put no spaces between words. */
const UNSPACED = "\\u0e00-\\u0eff\\u3040-\\u30ff\\u3400-\\u9fff";
const TOKEN = new RegExp(
  `\\p{Nd}+|[${UNSPACED}]|(?:(?![${UNSPACED}])\\p{L})+`,
  "gu",
);

const isNumber = (word: string) => /^\p{Nd}+$/u.test(word);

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
      this.thousands = (this.thousands + this.rest) * factor;
      this.rest = 0;
    }
  }

  flush(): void {
    if (this.rest !== null) this.digits += String(this.thousands + this.rest);
    this.thousands = 0;
    this.rest = null;
  }
}

/** Splits into words. A number becomes one word of digits. */
function toWords(text: string): string[] {
  const clean = text
    .replace(/\[[^\]]*\]/g, " ")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .replace(/(?<=\d)(?:st|nd|rd|th|[.:]00)\b/g, "")
    .replace(/\ba (?=(?:hundred|thousand|million)\b)/g, "one ");

  const words: string[] = [];
  let number: SpokenNumber | null = null;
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
      if (JOINERS.has(token)) {
        if (token !== "and") number.flush();
        continue;
      }
      number.flush();
      words.push(number.digits);
      number = null;
      spelling = false;
    }
    // "A C" and "AC" are the same word.
    const letter = /^[a-z]$/.test(token);
    if (letter && spelling) words.push(`${words.pop()}${token}`);
    else words.push(token);
    spelling = letter;
  }
  if (number) {
    number.flush();
    words.push(number.digits);
  }
  return words;
}

function isSubsequence(short: string, long: string): boolean {
  let from = 0;
  for (const char of short) {
    const at = long.indexOf(char, from);
    if (at === -1) return false;
    from = at + char.length;
  }
  return true;
}

function alike(a = "", b = ""): boolean {
  if (a === b) return true;
  if (isNumber(a) && isNumber(b)) return false;
  // An ordinal, or a number in another language.
  if (isNumber(a) || isNumber(b)) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  // "can" and "can't" mean the opposite.
  if (long === `${short}t` || long === `${short}nt`) return false;
  return short[0] === long[0] && isSubsequence(short, long);
}

const countNegations = (words: string[]) =>
  words.filter((word) => /^(?:no|not|never|cannot|.+nt)$/.test(word)).length;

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
        const changed = diagonal + (alike(word, other) ? 0 : 1);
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
  const wanted = toWords(text);
  const said = toWords(spoken);
  if (wanted.length === 0) return true;
  if (said.length === 0) return false;
  if (wanted.join("") === said.join("")) return true;
  if (wanted.length === 1 && isNumber(wanted[0] ?? "")) return false;
  return (
    countNegations(wanted) === countNegations(said) &&
    alike(wanted[0], said[0]) &&
    alike(wanted.at(-1), said.at(-1)) &&
    countDifferences(wanted, said) <=
      Math.floor(wanted.length / WORDS_PER_DIFFERENCE)
  );
}
