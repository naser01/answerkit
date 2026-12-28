/**
 * Names in any script: the key that groups a name's spellings, and the
 * search that finds a name in an answer's text.
 *
 * Latin names behave exactly as they always have: their key is stored on
 * every mention, so it can't change. Other scripts keep their letters
 * (before, they all became the same empty key).
 */

/** Scripts written without spaces between words, so a match has no word edge to test. */
const NO_SPACES = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u30fc\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}";
/** Korean has spaces, but particles are written onto the name. */
const NO_EDGE = new RegExp(`[${NO_SPACES}\\p{Script=Hangul}]`, "u");
const SPACE_BETWEEN = new RegExp(`(?<=[${NO_SPACES}]) +(?=[${NO_SPACES}])`, "gu");

/** Arabic's vowel marks, hamzas written as marks and stretching mark; Hebrew's points. */
const POINTS = /[\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06ed\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/g;
/** Letters typed differently for the same name: Arabic's final forms and Persian's keyboard, Greek's final sigma. */
const SAME_LETTER: Record<string, string> = { "ى": "ي", "ی": "ي", "ک": "ك", "ة": "ه", "ہ": "ه", "ە": "ه", "ٱ": "ا", "ς": "σ" };

/**
 * One spelling for the ways a name's letters can be typed: accents off,
 * lowercase, one form of each Arabic letter, ordinary digits. The Cyrillic
 * й, ў and ї stay: they are letters, not accented ones.
 */
function fold(text: string) {
  return text
    .normalize("NFKD")
    .replace(/([ИиУу]\u0306|[Іі]\u0308)|[\u0300-\u036f]/g, "$1")
    .toLowerCase()
    .replace(POINTS, "")
    .replace(/[ىیکةہەٱς]/g, (letter) => SAME_LETTER[letter])
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0))
    .normalize("NFC");
}

/** What a key drops: everything but a-z, digits, and other scripts' letters with the marks that belong to them. */
const NOT_KEPT = /(?:[^\p{L}\p{M}\p{Nd}]|(?![a-z])\p{Script=Latin}|\p{Script=Inherited}|[\u02b0-\u02ff])+/gu;

/** Key used to group spellings of the same name ("Siege Media, Inc." → "siege media"). */
export function nameKey(name: string): string {
  let key = keys.get(name);
  if (key === undefined) {
    // A month of answers names the same few hundred brands thousands of times.
    if (keys.size >= 20_000) keys.clear();
    keys.set(name, (key = makeKey(name)));
  }
  return key;
}
const keys = new Map<string, string>();

function makeKey(name: string): string {
  return (
    fold(name)
      .replace(/\.(com|io|ai|co|net|org|tech|app)\b/g, " ")
      .replace(/\b(inc|llc|ltd|gmbh|corp|corporation|limited|plc)\b\.?/g, " ")
      // Joiners inside an Indic word aren't a space.
      .replace(/(?<=\p{M})[\u200c\u200d](?=\p{L})/gu, "")
      .replace(NOT_KEPT, " ")
      .replace(SPACE_BETWEEN, "")
      .replace(/\s+(ai|agency|group|digital|hq)$/g, "")
      .trim()
      // "OtterlyAI" and "Otterly.AI" are the same brand.
      .replace(/^([a-z0-9]{5,})ai$/, "$1")
  );
}

/* ---------- Finding a name in text ---------- */

const LETTER = "\\p{L}\\p{M}\\p{Nd}";
/** What Arabic writes onto the front of a word: and, so; with, like, for, for the. */
const ARABIC_FRONT = "[وف]?(?:[بك]|لل?)?";
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type Matcher = { folded: boolean; pattern: RegExp };
const matchers = new Map<string, Matcher | null>();

/**
 * How to look for one name, or null for a name with nothing to look for.
 * `loose` also takes the forms grammar gives it: Arabic's article on its
 * front, and the endings of a Cyrillic name ("Тильда", "Тильду"). They can
 * be other words, so they're only for names that are checked after.
 */
function matcherFor(name: string, loose = false): Matcher | null {
  const id = `${loose ? "~" : "="}${name}`;
  const known = matchers.get(id);
  if (known !== undefined) return known;
  let matcher: Matcher | null = null;
  if (!/(?!\p{Script=Latin})\p{L}/u.test(name)) {
    // Latin: a whole word, as a-z and digits make one.
    if (name.trim()) matcher = { folded: false, pattern: new RegExp(`(?<![a-z0-9])${escape(name.toLowerCase())}(?![a-z0-9])`, "g") };
  } else {
    const needle = fold(name).replace(/\s+/g, " ").trim();
    if (needle) {
      const first = [...needle][0];
      const last = [...needle].at(-1)!;
      const edge = (char: string) => (/[a-z0-9]/.test(char) ? "[a-z0-9]" : NO_EDGE.test(char) ? null : `[${LETTER}]`);
      const [before, after] = [edge(first), edge(last)];
      const ending = loose && /[а-яёіїєґў]$/.test(needle) && needle.length >= 4;
      const right = `${ending ? "[а-яіїєґў]{0,3}" : ""}${after ? `(?!${after})` : ""}`;
      const word = escape(ending ? needle.replace(/[аеийоуыьэюя]$/, "") : needle).replace(/ /g, "\\s+");
      const front = loose && !needle.startsWith("ال") ? `[وف]?(?:[بك]?(?:ال)?|لل?)` : ARABIC_FRONT;
      let source = `${before ? `(?<!${before})` : ""}${word}${right}`;
      if (/\p{Script=Arabic}/u.test(first)) {
        source = `(?<=(?<![${LETTER}])${front})${word}${right}`;
        // "المتجر" with "for" in front is written "للمتجر": the article's first letter goes.
        if (needle.startsWith("ال") && needle.length > 4) source += `|(?<=(?<![${LETTER}])[وف]?)لل${escape(needle.slice(2)).replace(/ /g, "\\s+")}${right}`;
      }
      matcher = { folded: true, pattern: new RegExp(source, "gu") };
    }
  }
  if (matchers.size > 5_000) matchers.clear();
  matchers.set(id, matcher);
  return matcher;
}

/** A text folded letter by letter, with where each folded character came from. */
type Folded = { source: string; text: string; from: number[] };
const letters = new Map<string, string>();
let lastFolded: { of: string; folded: Folded } | null = null;

function foldText(of: string): Folded {
  if (lastFolded?.of === of) return lastFolded.folded;
  const source = of.normalize("NFKC");
  let text = "";
  const from: number[] = [];
  let at = 0;
  for (const char of source) {
    let folded = letters.get(char);
    if (folded === undefined) {
      // Marks that only set the direction of the text aren't part of a word.
      folded = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(char) ? "" : fold(char);
      letters.set(char, folded);
    }
    for (let index = 0; index < folded.length; index++) from.push(at);
    text += folded;
    at += char.length;
  }
  from.push(source.length);
  lastFolded = { of, folded: { source, text, from } };
  return lastFolded.folded;
}

/** Where a text has a name or a grammatical form of it, in order, and the text the places are in (letters typed another way are made plain first). */
export function nameMatches(text: string, names: string[]): { source: string; places: [number, number][] }[] {
  const found: { source: string; places: [number, number][] }[] = [];
  for (const name of names) {
    const matcher = matcherFor(name, true);
    if (!matcher) continue;
    const folded = matcher.folded ? foldText(text) : null;
    const places = [...(folded?.text ?? text.toLowerCase()).matchAll(matcher.pattern)].map((match): [number, number] => {
      const end = match.index + match[0].length;
      return folded ? [folded.from[match.index], folded.from[end]] : [match.index, end];
    });
    if (places.length) found.push({ source: folded?.source ?? text, places });
  }
  return found;
}

/**
 * Whether a text has a brand's name or one of its other names, as whole
 * words where the script has them ("سلة" is in "وسلة", and-Salla, but not
 * in "سلسلة"). It can't tell a brand from a common word or a company of
 * the same name: in an answer, a match the reading didn't list is checked
 * before it counts (checkMentions).
 */
export function textNames(text: string, brand: { name: string; aliases: string[] }): boolean {
  return [brand.name, ...brand.aliases].some((name) => {
    const matcher = matcherFor(name);
    return matcher !== null && (matcher.folded ? foldText(text).text : text.toLowerCase()).search(matcher.pattern) !== -1;
  });
}

/** The pattern that marks names in an answer's text: as `nameMatches` finds them, letters as typed. Null when there are none. */
export function markPattern(names: string[]): RegExp | null {
  const sorted = [...new Set(names.filter((name) => name.trim().length > 1))].sort((a, b) => b.length - a.length);
  // Not inside a word or a domain (acme.example).
  const sources = sorted.map((name) => {
    const [first, last] = [[...name.trim()][0], [...name.trim()].at(-1)!];
    const other = (char: string) => /(?!\p{Script=Latin})\p{L}/u.test(char);
    const left = !other(first) ? "(?<![A-Za-z0-9])" : NO_EDGE.test(first) ? "" : /\p{Script=Arabic}/u.test(first) ? `(?<=(?<![${LETTER}])${ARABIC_FRONT})` : `(?<![${LETTER}])`;
    const right = !other(last) ? "(?![A-Za-z0-9]|\\.[A-Za-z0-9])" : NO_EDGE.test(last) ? "" : `(?![${LETTER}])`;
    return `${left}${escape(name)}${right}`;
  });
  return sources.length ? new RegExp(`(?:${sources.join("|")})`, "giu") : null;
}
