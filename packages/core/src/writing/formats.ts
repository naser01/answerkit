import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import type { Block } from "./draft.ts";

/**
 * Formats: how a kind of page is built. Each is a Markdown guide with a
 * header the editor checks against:
 *
 *   ---
 *   id: comparison
 *   name: Comparison page
 *   words: [1200, 2500]
 *   requires: [table, faq]
 *   compares: true      (optional: it compares or recommends options,
 *                        so it must present the business from its facts)
 *   ---
 *   (guidance for the writer)
 *
 * Built-in formats ship with the kit (templates/formats/); a workspace
 * can add its own, or replace one, in formats/<id>.md.
 */

export const FORMATS_DIR = "formats";
export const BUILT_IN_FORMATS = fileURLToPath(new URL("../../templates/formats/", import.meta.url));
export const REQUIREMENTS = ["table", "steps", "faq", "options", "price", "checklist", "definitions"] as const;
export type Requirement = (typeof REQUIREMENTS)[number];

export type Format = {
  id: string;
  name: string;
  words: [number, number];
  requires: Requirement[];
  /** It compares or recommends options (compares: true): it must then present the business itself, from its facts. */
  compares: boolean;
  guide: string;
  file: string;
  custom: boolean;
};

function readFormat(file: string, custom: boolean): Format | { error: string; file: string } {
  const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!header) return { error: "has no header between --- lines", file };
  const doc = parseDocument(header[1]);
  if (doc.errors.length) return { error: `has a broken header: ${doc.errors[0].message.split("\n")[0]}`, file };
  const meta = (doc.toJS() ?? {}) as { id?: unknown; name?: unknown; words?: unknown; requires?: unknown; compares?: unknown };
  const id = typeof meta.id === "string" && meta.id ? meta.id : path.basename(file, ".md");
  const words = Array.isArray(meta.words) && meta.words.length === 2 && meta.words.every((value) => Number.isInteger(value) && value > 0) ? (meta.words as [number, number]) : null;
  if (!words || words[0] > words[1]) return { error: "needs `words: [least, most]`", file };
  const requires = Array.isArray(meta.requires) ? meta.requires.map(String) : [];
  const unknown = requires.filter((item) => !(REQUIREMENTS as readonly string[]).includes(item));
  if (unknown.length) return { error: `requires ${unknown.join(", ")}, which the editor doesn't know (it knows ${REQUIREMENTS.join(", ")})`, file };
  if (meta.compares !== undefined && typeof meta.compares !== "boolean") return { error: "`compares` is true or false", file };
  return { id, name: typeof meta.name === "string" ? meta.name : id, words, requires: requires as Requirement[], compares: meta.compares === true, guide: text.slice(header[0].length).trim(), file, custom };
}

/** Every format: built in, then the workspace's own (which win on the same id). Broken custom files are reported, not fatal. */
export function loadFormats(workspace?: string) {
  const formats = new Map<string, Format>();
  const problems: { file: string; error: string }[] = [];
  const add = (dir: string, custom: boolean) => {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((name) => name.endsWith(".md"));
    } catch {
      return;
    }
    for (const name of names.sort()) {
      const format = readFormat(path.join(dir, name), custom);
      if ("error" in format) problems.push(format);
      else formats.set(format.id, format);
    }
  };
  add(BUILT_IN_FORMATS, false);
  if (workspace) add(path.join(workspace, FORMATS_DIR), true);
  return { formats, problems };
}

/** The format id for a format named in the plan ("Comparison page" → comparison). */
export function formatId(name: string | null | undefined): string | null {
  if (!name) return null;
  const text = name.toLowerCase();
  const known: [RegExp, string][] = [
    [/alternative/, "alternatives"],
    [/comparison|compare/, "comparison"],
    [/pricing|price/, "pricing-explainer"],
    [/best for/, "best-for"],
    [/how-to|how to/, "how-to"],
    [/checklist|template/, "checklist"],
    [/worked example|case/, "worked-example"],
    [/faq/, "faq-hub"],
    [/glossary/, "glossary"],
    [/landing/, "landing-page"],
    [/answer page/, "answer-page"],
  ];
  return known.find(([pattern]) => pattern.test(text))?.[1] ?? text.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

const MONEY = /[$€£¥₹]\s?\d|\d[\d,.]*\s?(usd|eur|gbp|aed|sar|dollars?|euros?|pounds?)\b|\bfree\b|\[to confirm\]/i;

/** Whether the draft has what a format requires, with what's missing in plain words. */
export function checkRequirement(requirement: Requirement, blocks: Block[]): string | null {
  const headings = blocks.filter((block) => block.kind === "heading");
  switch (requirement) {
    case "table": {
      const rows = blocks.filter((block) => block.kind === "table").map((block) => block.lines.filter((line) => !/^\s*\|?\s*:?-{3,}/.test(line)).length - 1);
      return rows.some((count) => count >= 2) ? null : "a table (a header and at least two rows)";
    }
    case "steps":
      return blocks.some((block) => block.kind === "ordered" && block.lines.filter((line) => /^\s*\d+[.)]\s/.test(line)).length >= 3) ? null : "numbered steps (at least three)";
    case "faq": {
      const questions = headings.filter((block) => block.text.trim().endsWith("?")).length + blocks.filter((block) => block.kind === "paragraph" && /^\*\*[^*]+\?\*\*/.test(block.lines[0])).length;
      return questions >= 3 ? null : "an FAQ (at least three questions as headings)";
    }
    case "options":
      return headings.filter((block) => (block.level ?? 0) >= 2).length >= 4 ? null : "a section per option (at least four headings below the title)";
    case "price":
      return blocks.some((block) => block.kind !== "code" && MONEY.test(block.text)) ? null : "prices (or [to confirm] where the owner must supply them)";
    case "checklist":
      return blocks.some((block) => (block.kind === "tasks" || block.kind === "ordered" || block.kind === "list") && block.lines.length >= 5) ? null : "a checklist (at least five items)";
    case "definitions": {
      const terms = headings.filter((block) => (block.level ?? 0) >= 3).length + blocks.filter((block) => /^\*\*[^*]+\*\*\s*[:—–-]/.test(block.lines[0] ?? "")).length;
      return terms >= 5 ? null : "definitions (at least five terms)";
    }
  }
}
