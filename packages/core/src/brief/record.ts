import fs from "node:fs";
import path from "node:path";
import { addFact, changeFact, FactError, removeFact } from "../workspace/facts.ts";
import { appendLog, FILES } from "../workspace/files.ts";
import type { Fact, Profile } from "../workspace/formats.ts";
import { loadWorkspace, type Workspace } from "../workspace/load.ts";
import { SOURCES_DIR } from "../workspace/sources.ts";
import { writeProfile } from "../workspace/write.ts";
import { localDay } from "../tracking/run.ts";

/* ---------------------------------------------------------------
   The brand brief: who the business is, kept where it always was
   (profile.yaml, facts.md, voice.md), and beside it, in
   sources/brief.json, where each line came from: the page, the sentence
   on it, when it was read, and whether a person has confirmed it.

   The files are what counts. A line there that the record doesn't have,
   or has in other words, is a person's: nothing read from the site ever
   replaces it. A line the site didn't say is a guess; a claim about the
   business (an offer, a reason, a fact) that is a guess isn't put in the
   files at all: it waits in the record for a person to confirm it.
   --------------------------------------------------------------- */

export const BRIEF_FILE = `${SOURCES_DIR}/brief.json`;

export const BRIEF_PARTS = ["summary", "audience", "offers", "customers", "why", "not_for", "sell", "prices", "proof", "tone", "markets", "languages", "action"] as const;
export type BriefPart = (typeof BRIEF_PARTS)[number];

/** The parts kept in facts.md, and the section each goes in. */
export const FACT_PARTS = { sell: "What we sell", prices: "Prices", proof: "Proof" } as const;
type FactPart = keyof typeof FACT_PARTS;
const isFactPart = (part: BriefPart): part is FactPart => part in FACT_PARTS;
/** Claims about the business: never written into the files as a guess. The rest (who buys, the tone) may be, marked as one. */
const CLAIMS: readonly BriefPart[] = ["offers", "why", "not_for", "sell", "prices", "proof"];
export const isClaim = (part: BriefPart) => CLAIMS.includes(part);

export type BriefOffer = NonNullable<Profile["offers"]>[number];
export type BriefCustomer = NonNullable<Profile["customers"]>[number];
export type BriefValue = string | BriefOffer | BriefCustomer;

/** A line as it was read: what it says, and the sentence it rests on. `page` and `quote` are null for a guess. */
export type BriefLine = { part: BriefPart; value: BriefValue; page: string | null; quote: string | null; /** For a guess: the words it was said to rest on, which aren't on any page read. */ said?: string; readAt: string; confirmed?: string };
/** What the site says differently now, for a person to take or turn down. */
export type Proposal = BriefLine & { id: string; kind: "add" | "change" | "gone"; was?: BriefValue };

export type BriefRecord = {
  format: 1;
  site: string;
  readAt: string;
  /** The pages read, each with a fingerprint of its text. */
  pages: { url: string; kind: string; title: string; hash: string }[];
  /** Lines in the files, as read. */
  lines: BriefLine[];
  /** Claims the site didn't say: not in the files. */
  guesses: BriefLine[];
  proposals: Proposal[];
  /** What a person turned down or took out: not proposed again. */
  declined: { part: BriefPart; text: string }[];
  /** voice.md as it was written from the site; changed since, it's the person's. */
  voice?: string;
};

export class BriefError extends Error {}

/** A line's words, whatever its shape: what it is compared and shown by. */
export function lineText(value: BriefValue): string {
  if (typeof value === "string") return value;
  if ("about" in value) return value.about ? `${value.name}: ${value.about}` : value.name;
  const end = (text: string) => text.replace(/[.\s]+$/, "");
  return [`${value.name}: ${end(value.who)}`, value.wants && `Wants: ${end(value.wants)}`, value.asks.length && `Asks: ${value.asks.join(" / ")}`].filter(Boolean).join(". ");
}

/** Text as it is compared: one spacing, one kind of quotation mark and dash, western digits, no case. */
export function plainText(text: string) {
  return text
    .normalize("NFKC")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\u00ad]/g, "")
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[“”„‟«»″]/g, '"')
    .replace(/[‐‑‒–—―−]/g, "-")
    .replace(/(^|\n)\s*[-*•]\s+/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
export const sameLine = (a: BriefValue, b: BriefValue) => plainText(lineText(a)) === plainText(lineText(b));

const EMPTY: BriefRecord = { format: 1, site: "", readAt: "", pages: [], lines: [], guesses: [], proposals: [], declined: [] };

/** What was read from the site, or null when it never was. A file that can't be read counts as none. */
export function loadBriefRecord(workspace: string): BriefRecord | null {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(workspace, BRIEF_FILE), "utf8")) as Partial<BriefRecord>;
    const list = <T>(value: T[] | undefined) => (Array.isArray(value) ? value : []);
    return { ...EMPTY, ...data, format: 1, pages: list(data.pages), lines: list(data.lines), guesses: list(data.guesses), proposals: list(data.proposals), declined: list(data.declined) };
  } catch {
    return null;
  }
}

export function saveBriefRecord(workspace: string, record: BriefRecord) {
  const file = path.join(workspace, BRIEF_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`);
  fs.renameSync(temporary, file);
}

/* ---------- The lines as the files have them ---------- */

const readVoice = (workspace: string) => {
  try {
    return fs.readFileSync(path.join(workspace, FILES.voice), "utf8");
  } catch {
    return "";
  }
};

/** The words under "## Tone" in voice.md, each item's first part. */
export function toneIn(voice: string) {
  const section = voice.replace(/\r\n/g, "\n").match(/(?:^|\n)##\s+Tone\s*\n([\s\S]*?)(?=\n##\s|$)/i)?.[1] ?? "";
  return section.split("\n").flatMap((line) => line.match(/^\s*[-*+]\s+([^:]+?)\s*(?::.*)?$/)?.[1] ?? []);
}

const factPart = (fact: Fact): FactPart | null => (Object.keys(FACT_PARTS) as FactPart[]).find((part) => FACT_PARTS[part].toLowerCase() === fact.section.toLowerCase()) ?? null;

/** What a part holds now, in the files. */
export function valuesOf(loaded: Workspace, part: BriefPart, workspace = loaded.dir): BriefValue[] {
  const { profile } = loaded;
  switch (part) {
    case "summary":
    case "audience":
    case "action":
      return profile[part] ? [profile[part]] : [];
    case "offers":
      return profile.offers ?? [];
    case "customers":
      return profile.customers ?? [];
    case "why":
      return profile.whyUs ?? [];
    case "not_for":
      return profile.notFor ?? [];
    case "markets":
    case "languages":
      return profile[part];
    case "tone":
      return toneIn(readVoice(workspace));
    default:
      return loaded.facts.filter((fact) => factPart(fact) === part && fact.status !== "unknown").map((fact) => fact.text);
  }
}

/** Puts a part's lines in profile.yaml (every part but the facts and the tone). */
export function withPart(profile: Profile, part: BriefPart, values: BriefValue[]): Profile {
  const texts = () => values.filter((value): value is string => typeof value === "string");
  const list = <T>(items: T[]) => (items.length ? items : undefined);
  switch (part) {
    case "summary":
    case "audience":
    case "action":
      return { ...profile, [part]: texts()[0] ?? "" };
    case "markets":
    case "languages":
      return { ...profile, [part]: texts() };
    case "offers":
      return { ...profile, offers: list(values as BriefOffer[]) };
    case "customers":
      return { ...profile, customers: list(values as BriefCustomer[]) };
    case "why":
      return { ...profile, whyUs: list(texts()) };
    case "not_for":
      return { ...profile, notFor: list(texts()) };
    default:
      throw new BriefError(`${part} isn't kept in profile.yaml.`);
  }
}

/* ---------- The brief as it is shown ---------- */

/** page: the site says it. you: a person wrote it. document: from notes or a file. guess: nobody has said it. */
export type Origin = "page" | "you" | "document" | "guess";
export type ShownLine = { part: BriefPart; value: BriefValue; text: string; from: Origin; page: string | null; quote: string | null; readAt: string | null; confirmed: string | null; /** False for a claim that waits to be confirmed. */ inFiles: boolean };
export type Missing = { part: BriefPart; found: string; ask: string };
export type Brief = { site: string; readAt: string | null; pages: BriefRecord["pages"]; lines: ShownLine[]; missing: Missing[]; proposals: Proposal[] };

const onSite = (source: string, loaded: Workspace) => {
  if (!/^https?:\/\//i.test(source) || !URL.canParse(source)) return false;
  const host = new URL(source).hostname.replace(/^www\./, "");
  return loaded.profile.domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
};

/** Every line of the brief with where it came from, what couldn't be found, and what the site says differently. Works on any workspace, read or not. */
export function briefOf(workspace: string, loaded = loadWorkspace(workspace)): Brief {
  const record = loadBriefRecord(workspace);
  const lines: ShownLine[] = [];
  for (const part of BRIEF_PARTS) {
    for (const value of valuesOf(loaded, part, workspace)) {
      const read = record?.lines.find((line) => line.part === part && sameLine(line.value, value));
      const fact = isFactPart(part) ? loaded.facts.find((item) => factPart(item) === part && item.text === value) : undefined;
      const source = fact?.source ?? null;
      const from: Origin = read ? (read.page ? "page" : read.confirmed ? "you" : "guess") : fact?.status === "to-confirm" || fact?.status === "unsourced" ? "guess" : source && onSite(source, loaded) ? "page" : source?.startsWith("evidence:") ? "document" : "you";
      lines.push({ part, value, text: lineText(value), from, page: read?.page ?? (from === "page" ? source : null), quote: read?.quote ?? null, readAt: read?.readAt ?? null, confirmed: read?.confirmed ?? null, inFiles: true });
    }
    for (const guess of record?.guesses.filter((line) => line.part === part) ?? []) {
      lines.push({ part, value: guess.value, text: lineText(guess.value), from: "guess", page: null, quote: null, readAt: guess.readAt, confirmed: null, inFiles: false });
    }
  }
  return { site: loaded.profile.site, readAt: record?.readAt || null, pages: record?.pages ?? [], lines, missing: missingFrom(lines), proposals: record?.proposals ?? [] };
}

/** What the site didn't say, with the question that would settle it. Plain rules: a part with nothing but guesses is missing. */
function missingFrom(lines: ShownLine[]): Missing[] {
  const known = (...parts: BriefPart[]) => lines.some((line) => parts.includes(line.part) && line.from !== "guess");
  const all: [boolean, Missing][] = [
    [known("prices"), { part: "prices", found: "No prices on the pages read.", ask: "What do you charge, and for what?" }],
    [known("why"), { part: "why", found: "Nothing that says why customers choose you.", ask: "Why do customers choose you over the alternatives? In their words, if you've heard them." }],
    [known("proof"), { part: "proof", found: "No results, reviews or named customers.", ask: "Tell us about one recent result for a customer you're proud of." }],
    [known("customers"), { part: "customers", found: "No page says who it's for.", ask: "Who buys from you most often, and what are they trying to get done?" }],
    [known("offers", "sell"), { part: "offers", found: "No page lists what you sell, one thing at a time.", ask: "What do you sell, one thing at a time?" }],
    [known("not_for"), { part: "not_for", found: "Nothing about who it isn't for.", ask: "Who is a bad fit: who do you turn away or send elsewhere?" }],
    [known("action"), { part: "action", found: "No clear next step for a buyer.", ask: "What should a buyer do next: book a call, start a trial, buy?" }],
  ];
  return all.filter(([found]) => !found).map(([, missing]) => missing);
}

/* ---------- A person's answers to it ---------- */

const keep = (workspace: string, change: (record: BriefRecord) => BriefRecord) => {
  const record = loadBriefRecord(workspace);
  if (!record) throw new BriefError("The site hasn't been read yet.");
  saveBriefRecord(workspace, change(record));
};
const without = (lines: BriefLine[], part: BriefPart, value: BriefValue) => lines.filter((line) => !(line.part === part && sameLine(line.value, value)));

/** Puts one line in the files: a fact in its section, anything else in profile.yaml. */
function putLine(workspace: string, line: { part: BriefPart; value: BriefValue; was?: BriefValue }, source: string, now: Date) {
  const loaded = loadWorkspace(workspace);
  const { part, value, was } = line;
  if (isFactPart(part)) {
    const at = was === undefined ? undefined : loaded.facts.find((fact) => factPart(fact) === part && sameLine(fact.text, was));
    try {
      if (at) changeFact(workspace, at, { text: lineText(value), source }, now);
      else addFact(workspace, FACT_PARTS[part], { text: lineText(value), source }, now);
    } catch (error) {
      if (error instanceof FactError) throw new BriefError(error.message);
      throw error;
    }
    return;
  }
  const values = valuesOf(loaded, part, workspace);
  const single = part === "summary" || part === "audience" || part === "action";
  const index = was === undefined ? -1 : values.findIndex((item) => sameLine(item, was));
  writeProfile(workspace, withPart(loaded.profile, part, single ? [value] : index >= 0 ? values.map((item, i) => (i === index ? value : item)) : [...values, value]));
}

/** A person says a line is right. A guess that waited goes into the files, as theirs. */
export function confirmLine(workspace: string, part: BriefPart, text: string, now = new Date()) {
  const line = briefOf(workspace).lines.find((item) => item.part === part && sameLine(item.text, text));
  if (!line) throw new BriefError("That line isn't in the brief any more.");
  const day = localDay(now);
  const open = isFactPart(part) && line.inFiles && line.from === "guess";
  if (!line.inFiles || open) putLine(workspace, { ...line, ...(open ? { was: line.value } : {}) }, `confirmed by the owner, ${day}`, now);
  if (loadBriefRecord(workspace)) keep(workspace, (record) => {
    const read = [...record.lines, ...record.guesses].find((item) => item.part === part && sameLine(item.value, line.value));
    return read ? { ...record, guesses: without(record.guesses, part, line.value), lines: [...without(record.lines, part, line.value), { ...read, confirmed: day }] } : record;
  });
  appendLog(workspace, { command: "brief", confirmed: part }, now);
}

/** What the site says differently, taken: the line is added, changed or taken out. */
export function takeProposal(workspace: string, id: string, now = new Date()): Proposal {
  const proposal = loadBriefRecord(workspace)?.proposals.find((item) => item.id === id);
  if (!proposal) throw new BriefError("That change isn't waiting any more.");
  const { kind, was, id: _id, ...line } = proposal;
  if (kind === "gone") takeOut(workspace, line.part, line.value, now);
  else putLine(workspace, { ...line, was }, line.page ?? "the website", now);
  keep(workspace, (record) => ({
    ...record,
    proposals: record.proposals.filter((item) => item.id !== id),
    lines: [...without(was === undefined ? record.lines : without(record.lines, line.part, was), line.part, line.value), ...(kind === "gone" ? [] : [{ ...line, confirmed: localDay(now) }])],
  }));
  appendLog(workspace, { command: "brief", took: kind, part: line.part }, now);
  return proposal;
}

/** Turned down: the line stays as it is, and the same isn't proposed again. */
export function dropProposal(workspace: string, id: string, now = new Date()): Proposal {
  const proposal = loadBriefRecord(workspace)?.proposals.find((item) => item.id === id);
  if (!proposal) throw new BriefError("That change isn't waiting any more.");
  keep(workspace, (record) => ({ ...record, proposals: record.proposals.filter((item) => item.id !== id), declined: [...record.declined, { part: proposal.part, text: `${proposal.kind === "gone" ? "gone: " : ""}${lineText(proposal.value)}` }] }));
  appendLog(workspace, { command: "brief", dropped: proposal.kind, part: proposal.part }, now);
  return proposal;
}

/** A line taken out of the files. */
export function takeOut(workspace: string, part: BriefPart, value: BriefValue, now = new Date()) {
  const loaded = loadWorkspace(workspace);
  if (isFactPart(part)) {
    const fact = loaded.facts.find((item) => factPart(item) === part && sameLine(item.text, value));
    if (fact) removeFact(workspace, fact, now);
    return;
  }
  writeProfile(workspace, withPart(loaded.profile, part, valuesOf(loaded, part, workspace).filter((item) => !sameLine(item, value))));
}

/**
 * Lines something else drafted without a source (a one-page draft at
 * sign-up): noted as guesses, so a reading of the site may replace them,
 * as it never may a person's.
 */
export function noteGuesses(workspace: string, lines: { part: BriefPart; value: BriefValue }[], now = new Date()) {
  const record = loadBriefRecord(workspace) ?? { ...EMPTY };
  const readAt = now.toISOString();
  saveBriefRecord(workspace, { ...record, lines: [...record.lines, ...lines.filter((line) => lineText(line.value)).map((line) => ({ ...line, page: null, quote: null, readAt }))] });
}
