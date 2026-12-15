import type { Fact } from "../workspace/formats.ts";
import type { CitedPageRecord } from "./cited-pages.ts";
import { textNames, type Point, type TrackedBrand } from "./mentions.ts";

/**
 * Wrong statements, proposed by rules: what an answer says about you is
 * compared with facts.md. A price, a number or a product name the fact
 * base doesn't have, or has differently, is proposed; nothing is marked
 * wrong without the agent or the owner (statements.yaml). The pages the
 * answer cites are searched for the same figure, to say where it
 * probably came from.
 */

export type ClaimValue = { kind: "price" | "number" | "name"; text: string; key: string };

export type ProposedStatement = {
  /** The check the answer belongs to, and the answer's id: `<surface>/<question id>/<attempt>`. */
  check: string;
  answer: string;
  assistant: string;
  question: string;
  /** The answer's words. */
  says: string;
  /** The point the reading made of it. */
  point: string;
  value: ClaimValue;
  /** wrong: facts.md has it differently; unsupported: facts.md doesn't have it. */
  kind: "wrong" | "unsupported";
  /** What facts.md has instead, in one line. */
  why: string;
  /** The fact line it contradicts, when there is one. */
  fact: string | null;
  /** A cited page that says the same, where it probably came from. */
  source: string | null;
  day: string;
};

const CURRENCY: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "¥": "JPY", usd: "USD", eur: "EUR", gbp: "GBP", dollars: "USD", dollar: "USD", euros: "EUR", euro: "EUR", pounds: "GBP", pound: "GBP" };
const SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", JPY: "¥" };

const amount = (text: string) => Number(text.replace(/,/g, ""));

/** Prices in a text: "$29", "€19.50", "29 USD", "US$ 49". */
export function claimedPrices(text: string): ClaimValue[] {
  const found: ClaimValue[] = [];
  const pattern = /(?:(us\$|[$€£¥])\s?(\d[\d,]*(?:\.\d+)?)(k)?)|(?:\b(\d[\d,]*(?:\.\d+)?)\s?(usd|eur|gbp|dollars?|euros?|pounds?)\b)/gi;
  for (const match of text.matchAll(pattern)) {
    const symbol = (match[1] ?? match[5] ?? "").toLowerCase().replace("us$", "$");
    const currency = CURRENCY[symbol] ?? "USD";
    const value = amount(match[2] ?? match[4]) * (match[3] ? 1000 : 1);
    if (!Number.isFinite(value)) continue;
    found.push({ kind: "price", text: match[0].trim(), key: `${currency}:${value}` });
  }
  return found;
}

const UNIT_STOP = new Set("and or the a an of to in on for with per at by from is are was were it its".split(" "));

/** Numbers that count something: "200 studios", "14-day trial", "3 projects", "40%". Prices and list markers left out. */
export function claimedNumbers(text: string): ClaimValue[] {
  const withoutPrices = text.replace(/(?:us\$|[$€£¥])\s?\d[\d,]*(?:\.\d+)?k?|\b\d[\d,]*(?:\.\d+)?\s?(?:usd|eur|gbp|dollars?|euros?|pounds?)\b/gi, " ");
  const found: ClaimValue[] = [];
  for (const match of withoutPrices.matchAll(/(?<![\w.#/-])(\d[\d,]*(?:\.\d+)?)(?:\s?(%)|[\s-]+(?:\+\s)?([a-z][a-z-]*))/gi)) {
    const value = amount(match[1]);
    if (!Number.isFinite(value) || value < 2) continue;
    const unit = (match[2] ?? match[3] ?? "").toLowerCase().replace(/-$/, "");
    if (!unit || UNIT_STOP.has(unit)) continue;
    found.push({ kind: "number", text: match[0].trim(), key: `${value}` });
  }
  return found;
}

const NAME_STOP = new Set(
  "Is Are Was Has Have Can Does Offers Offer Lets Helps Makes Gives Provides Includes Supports Works Also And Or But The A An For With In On Of To From By As If It Its This That These Those Which Who What When Where Why How".split(" "),
);

/** Product names: a capitalised word right after your brand's name ("Acme Studio"), as the answer writes it. */
export function claimedProducts(text: string, brand: Pick<TrackedBrand, "name" | "aliases">): ClaimValue[] {
  const found: ClaimValue[] = [];
  for (const name of [brand.name, ...brand.aliases].filter(Boolean)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const match of text.matchAll(new RegExp(`\\b${escaped}(?:'s)?\\s+([A-Z][A-Za-z0-9]+(?:\\s+[A-Z][A-Za-z0-9]+)?)`, "g"))) {
      const words = match[1].split(/\s+/).filter((word) => !NAME_STOP.has(word));
      if (!words.length || words[0] !== match[1].split(/\s+/)[0]) continue;
      const product = words.join(" ");
      found.push({ kind: "name", text: `${name} ${product}`, key: product.toLowerCase() });
    }
  }
  return found;
}

const squashSpace = (text: string) => text.replace(/\s+/g, " ").trim();

/** The sentence of `text` that holds `needle` (case-blind), or null. */
function sentenceWith(text: string, needle: string) {
  const flat = squashSpace(text);
  const at = flat.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return null;
  // The sentence starts after the last ". ", "! " or "? " before the figure, and ends at the next one.
  const before = [...flat.slice(0, at).matchAll(/[.!?]\s/g)].at(-1);
  const start = before?.index === undefined ? 0 : before.index + 2;
  const after = /[.!?](\s|$)/.exec(flat.slice(at + needle.length));
  const end = after ? at + needle.length + after.index + 1 : flat.length;
  const sentence = flat.slice(start, end).trim();
  return sentence.length > 300 ? `${sentence.slice(Math.max(0, at - start - 140), at - start + needle.length + 140).trim()}…` : sentence;
}

export type FactIndex = {
  prices: Map<string, Fact>;
  numbers: Map<string, Fact>;
  /** Units the fact base counts ("studios", "projects") and its lines. */
  units: Map<string, Fact>;
  text: string;
  facts: Fact[];
};

export function indexFacts(facts: Fact[], profileText = ""): FactIndex {
  const prices = new Map<string, Fact>();
  const numbers = new Map<string, Fact>();
  const units = new Map<string, Fact>();
  const real = facts.filter((fact) => fact.status !== "never-claim");
  for (const fact of real) {
    for (const price of claimedPrices(fact.text)) if (!prices.has(price.key)) prices.set(price.key, fact);
    for (const number of claimedNumbers(fact.text)) {
      if (!numbers.has(number.key)) numbers.set(number.key, fact);
      const unit = number.text.replace(/^[\d.,\s+-]+/, "").toLowerCase();
      if (unit && !units.has(unit)) units.set(unit, fact);
    }
  }
  return { prices, numbers, units, text: `${real.map((fact) => fact.text).join("\n")}\n${profileText}`.toLowerCase(), facts: real };
}

export type ClaimInput = {
  check: string;
  answer: string;
  assistant: string;
  question: string;
  day: string;
  /** The answer's whole text. */
  text: string;
  /** The points the reading made about you in it. */
  points: Point[];
  /** The pages the answer cites, as read (null when not read). */
  pages: (CitedPageRecord | null)[];
};

/** The proposals for one answer. */
export function claimsOf(input: ClaimInput, self: Pick<TrackedBrand, "name" | "aliases">, facts: FactIndex, rejected: Set<string>): ProposedStatement[] {
  const out: ProposedStatement[] = [];
  const seen = new Set<string>();
  for (const point of input.points) {
    const where = `${point.quote} ${point.point}`;
    const values = [...claimedPrices(where), ...claimedNumbers(where), ...claimedProducts(point.quote, self)];
    for (const value of values) {
      if (seen.has(`${value.kind}:${value.key}`)) continue;
      seen.add(`${value.kind}:${value.key}`);
      let kind: ProposedStatement["kind"];
      let why: string;
      let fact: Fact | null = null;
      if (value.kind === "price") {
        if (facts.prices.has(value.key)) continue;
        const stated = [...facts.prices.entries()];
        if (stated.length) {
          kind = "wrong";
          fact = stated[0][1];
          why = `facts.md gives ${stated.slice(0, 3).map(([key]) => { const [currency, n] = key.split(":"); return `${SYMBOL[currency] ?? `${currency} `}${Number(n).toLocaleString("en")}`; }).join(", ")}`;
        } else {
          kind = "unsupported";
          why = "facts.md states no price";
        }
      } else if (value.kind === "number") {
        if (facts.numbers.has(value.key)) continue;
        const unit = value.text.replace(/^[\d.,\s+-]+/, "").toLowerCase();
        const same = unit ? facts.units.get(unit) : undefined;
        if (same) {
          kind = "wrong";
          fact = same;
          why = `facts.md: ${same.text}`;
        } else {
          kind = "unsupported";
          why = "facts.md doesn't have this number";
        }
      } else {
        if (facts.text.includes(value.key)) continue;
        kind = "unsupported";
        why = "facts.md doesn't name this product";
      }
      // The answer's own words: the sentence holding the figure, else the reading's quote when it holds it.
      const says = sentenceWith(input.text, value.text) ?? (point.quote.toLowerCase().includes(value.text.toLowerCase()) ? squashSpace(point.quote) : null);
      if (!says || rejected.has(squashSpace(says).toLowerCase())) continue;
      const source = input.pages.find((page) => page?.status === "read" && page.text.toLowerCase().includes(value.text.toLowerCase()) && textNames(page.text, self));
      out.push({
        check: input.check,
        answer: input.answer,
        assistant: input.assistant,
        question: input.question,
        says,
        point: point.point,
        value,
        kind,
        why,
        fact: fact?.text ?? null,
        source: source?.url ?? null,
        day: input.day,
      });
    }
  }
  return out;
}

/** The line to add to the check's statements.yaml for a proposal, once it is confirmed. */
export function statementYaml(item: ProposedStatement) {
  const quote = (text: string) => JSON.stringify(text);
  return [`- answer: ${item.answer}`, `  says: ${quote(item.says)}`, `  fact: ${quote(item.fact ?? `${item.why} (write the right fact here)`)}`, `  kind: ${item.kind}`].join("\n");
}
