import fs from "node:fs";
import path from "node:path";
import { appendLog, FILES } from "./files.ts";
import { parseFacts, type Fact } from "./formats.ts";

/* ---------------------------------------------------------------
   Changing facts.md from code: a fact added to its section, a fact
   corrected, a fact taken out. Each fact keeps where it came from
   ([source: ...], or [unknown] / [to confirm]); "Never claim" items
   need none. Everything else in the file (the explanations, examples,
   code blocks, other sections and the line endings) stays as it was,
   and the result is read back with the kit's own parser before it is
   written. The `facts` command and anything else that works on a
   workspace for its owner, such as a hosted service's screens, call
   these, so the file ends up the same whichever was used.
   --------------------------------------------------------------- */

/** A change to facts.md that can't be made, said as it is. */
export class FactError extends Error {}

/** facts.md's sections, as the template lays them out. Others the owner adds are kept and can be written to. */
export const FACT_SECTIONS = ["What we sell", "Prices", "Proof", "From the owner", "Never claim"] as const;

/** What a new or corrected fact says, and where it came from: a source, or that it is unknown or still to confirm. */
export type FactInput = { text: string; source?: string | null; status?: "unknown" | "to-confirm" };

/** A fact as listed (its line and its words): changed or taken out only while it is still there, as it was read. */
export type FactAt = { line: number; text: string };

const HEADING = /^#{2,6}\s+(.*?)\s*#*\s*$/;
const ITEM = /^(\s*[-*+]\s+)(.*\S)\s*$/;
const clean = (value: string) => value.replace(/\s+/g, " ").trim();
const neverClaim = (section: string) => /never\s+claim/i.test(section);

function readFacts(workspace: string) {
  const file = path.join(workspace, FILES.facts);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    throw new FactError("There's no facts.md.");
  }
  return { file, text, eol: text.includes("\r\n") ? "\r\n" : "\n" };
}

/** A list item's words for this fact in this section, refused when facts.md would read it differently. */
function itemFor(section: string, input: FactInput) {
  const text = clean(input.text);
  if (text.length < 2) throw new FactError("Write the fact.");
  if (text.length > 500) throw new FactError("Keep a fact under 500 characters: split a longer one.");
  if (/^example:/i.test(text)) throw new FactError('A fact can\'t start with "Example:": facts.md skips those lines.');
  if (neverClaim(section)) return { body: text, text, source: null, status: "never-claim" as const };
  const source = input.source ? clean(input.source) : "";
  if (source) {
    if (/[[\]]/.test(source)) throw new FactError("Leave square brackets out of the source.");
    if (source.length > 200) throw new FactError("Keep the source under 200 characters: a page's address, or who said it and when.");
    return { body: `${text} [source: ${source}]`, text, source, status: "sourced" as const };
  }
  if (input.status === "unknown") return { body: `${text} [unknown]`, text, source: null, status: "unknown" as const };
  if (input.status === "to-confirm") return { body: `${text} [to confirm]`, text, source: null, status: "to-confirm" as const };
  throw new FactError("Say where the fact came from (a page's address, or who said it and when), or mark it unknown or to confirm.");
}

/** facts.md as these lines, if it reads back with `expected` as the fact at `line`; refused otherwise, with nothing written. */
function save(file: string, lines: string[], eol: string, expected: { line: number; section: string; text: string; source: string | null; status: Fact["status"] } | null) {
  const out = lines.join(eol);
  if (expected) {
    const fact = parseFacts(out).value.find((item) => item.line === expected.line);
    if (!fact || fact.section !== expected.section || fact.text !== expected.text || fact.source !== expected.source || fact.status !== expected.status) {
      throw new FactError("facts.md wouldn't read that fact back as written (is the section inside a code block?); change it there by hand.");
    }
  }
  fs.writeFileSync(file, out);
  return out;
}

/** The fact as listed, if facts.md still has it on that line; refused otherwise. */
function factAt(text: string, at: FactAt) {
  const fact = parseFacts(text).value.find((item) => item.line === at.line);
  if (!fact || fact.text !== clean(at.text)) throw new FactError(`facts.md has changed since it was read: "${clean(at.text)}" isn't on line ${at.line} any more. Read the facts again.`);
  return fact;
}

/**
 * Adds a fact at the end of its section's list (after its explanation
 * and the facts already there), making the section at the end of the
 * file if there isn't one. Refused when the section already has it.
 * `quiet`: one of many, logged once by whoever adds them.
 */
export function addFact(workspace: string, sectionName: string, input: FactInput, now = new Date(), quiet = false): Fact {
  const wanted = clean(sectionName);
  if (!wanted) throw new FactError("Say which section the fact goes in.");
  const { file, text, eol } = readFacts(workspace);
  const lines = text.split(/\r?\n/);
  let at = lines.findIndex((line) => line.match(HEADING)?.[1].toLowerCase() === wanted.toLowerCase());
  const section = at >= 0 ? lines[at].match(HEADING)![1] : (FACT_SECTIONS.find((name) => name.toLowerCase() === wanted.toLowerCase()) ?? wanted);
  if (/[#\r\n]/.test(section) || section.length > 80) throw new FactError("Give the section a short name of its own.");
  const item = itemFor(section, input);
  const existing = parseFacts(text).value;
  if (existing.some((fact) => fact.section.toLowerCase() === section.toLowerCase() && fact.text.toLowerCase() === item.text.toLowerCase())) {
    throw new FactError(`"${item.text}" is already under ${section} in facts.md.`);
  }
  // A file that ends with a line break keeps it at the end.
  const trailing = lines.length > 1 && lines[lines.length - 1] === "";
  if (trailing) lines.pop();
  if (at < 0) {
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    lines.push("", `## ${section}`);
    at = lines.length - 1;
  }
  let end = lines.findIndex((line, index) => index > at && HEADING.test(line));
  if (end < 0) end = lines.length;
  let insert = end;
  while (insert > at + 1 && lines[insert - 1].trim() === "") insert--;
  const block = [`- ${item.body}`];
  if (!ITEM.test(lines[insert - 1] ?? "")) block.unshift("");
  if (insert < lines.length && lines[insert].trim() !== "") block.push("");
  lines.splice(insert, 0, ...block);
  if (trailing) lines.push("");
  const line = insert + block.indexOf(`- ${item.body}`) + 1;
  save(file, lines, eol, { line, section, text: item.text, source: item.source, status: item.status });
  if (!quiet) appendLog(workspace, { command: "facts", added: section }, now);
  return { line, section, text: item.text, source: item.source, status: item.status };
}

/**
 * Corrects a fact in place: its words, where it came from, or both.
 * Whatever isn't given stays as it was. False when nothing changed.
 */
export function changeFact(workspace: string, at: FactAt, change: Partial<FactInput>, now = new Date()): { changed: boolean; fact: Fact } {
  const { file, text, eol } = readFacts(workspace);
  const fact = factAt(text, at);
  const keepWhere = change.source === undefined && change.status === undefined;
  const input: FactInput = {
    text: change.text ?? fact.text,
    source: keepWhere ? fact.source : (change.source ?? null),
    status: keepWhere ? (fact.status === "unknown" || fact.status === "to-confirm" ? fact.status : undefined) : change.status,
  };
  if (keepWhere && fact.status === "unsourced" && !neverClaim(fact.section)) {
    throw new FactError("This fact has no source yet: say where it came from, or mark it unknown or to confirm.");
  }
  const item = itemFor(fact.section, input);
  const lines = text.split(/\r?\n/);
  const match = lines[fact.line - 1].match(ITEM);
  if (!match) throw new FactError(`Line ${fact.line} of facts.md isn't a list item; change it there by hand.`);
  const next = `${match[1]}${item.body}`;
  if (lines[fact.line - 1] === next) return { changed: false, fact };
  lines[fact.line - 1] = next;
  const result = { line: fact.line, section: fact.section, text: item.text, source: item.source, status: item.status };
  save(file, lines, eol, result);
  appendLog(workspace, { command: "facts", changed: fact.section }, now);
  return { changed: true, fact: result };
}

/** Takes a fact out of facts.md (its line only). Returns the fact as it was. */
export function removeFact(workspace: string, at: FactAt, now = new Date()): Fact {
  const { file, text, eol } = readFacts(workspace);
  const fact = factAt(text, at);
  const lines = text.split(/\r?\n/);
  const index = fact.line - 1;
  lines.splice(index, 1);
  // A blank line left on both sides of where it was becomes one.
  if (index > 0 && lines[index - 1].trim() === "" && lines[index]?.trim() === "") lines.splice(index, 1);
  const out = lines.join(eol);
  if (parseFacts(out).value.length !== parseFacts(text).value.length - 1) {
    throw new FactError("facts.md didn't read back with one fact fewer; take it out there by hand.");
  }
  fs.writeFileSync(file, out);
  appendLog(workspace, { command: "facts", removed: fact.section }, now);
  return fact;
}
