import { parseDocument } from "yaml";

/**
 * A draft is a Markdown file with a YAML header:
 *
 *   ---
 *   piece: how-much-does-bookkeeping-cost
 *   title: "What bookkeeping costs a small online shop"
 *   description: "..."
 *   slug: /guides/bookkeeping-cost
 *   language: en
 *   format: pricing-explainer
 *   target_questions:
 *     - How much does bookkeeping cost for a small online shop?
 *   images:
 *     - description: A table of monthly prices
 *       alt: Monthly bookkeeping prices by plan
 *   schema: |
 *     { "@context": "https://schema.org", "@type": "Article", ... }
 *   ---
 *   # The page's heading
 *   ...
 *
 * These helpers read it into lines, blocks and sentences, each with its
 * line number in the file, so every finding can say where it is.
 */

export type DraftMeta = {
  piece?: string;
  title?: string;
  description?: string;
  slug?: string;
  language?: string;
  format?: string;
  target_questions?: string[];
  images?: { description?: string; alt?: string }[];
  schema?: unknown;
  translation_of?: string;
  reviewed_by?: string;
};

export type Block = {
  kind: "heading" | "paragraph" | "list" | "ordered" | "tasks" | "table" | "quote" | "code";
  level?: number;
  /** First line of the block in the file, from 1. */
  line: number;
  lines: string[];
  /** The block as plain text (no Markdown). */
  text: string;
};

export type Draft = {
  meta: DraftMeta;
  metaError: string | null;
  /** Whether the file has a YAML header at all. */
  hasMeta: boolean;
  /** The body, after the header. */
  body: string;
  /** Line number (from 1) of the body's first line in the file. */
  bodyLine: number;
  blocks: Block[];
};

export function parseDraft(text: string): Draft {
  const normal = text.replace(/^﻿/, "");
  const header = normal.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/);
  let meta: DraftMeta = {};
  let metaError: string | null = null;
  let body = normal;
  let bodyLine = 1;
  if (header) {
    const doc = parseDocument(header[1], { uniqueKeys: true });
    if (doc.errors.length) metaError = doc.errors[0].message.split("\n")[0];
    else {
      const value = doc.toJS();
      if (value && typeof value === "object" && !Array.isArray(value)) meta = value as DraftMeta;
      else if (value !== null) metaError = "the header should hold `name: value` fields";
    }
    body = normal.slice(header[0].length);
    bodyLine = header[0].split("\n").length - (header[0].endsWith("\n") ? 0 : 1);
  }
  return { meta, metaError, hasMeta: Boolean(header), body, bodyLine, blocks: blocksOf(body, bodyLine) };
}

/** Markdown as plain text: links keep their text, images and markup go. */
export function plain(markdown: string) {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<(https?:\/\/[^>]+)>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, "$1$2")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "")
    .replace(/\|/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

export function blocksOf(body: string, firstLine = 1): Block[] {
  const lines = body.split(/\r?\n/);
  const blocks: Block[] = [];
  let index = 0;
  const push = (kind: Block["kind"], start: number, chunk: string[], level?: number) =>
    blocks.push({ kind, line: firstLine + start, lines: chunk, text: kind === "code" ? chunk.slice(1, -1).join("\n") : plain(chunk.join("\n")), ...(level ? { level } : {}) });
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index++;
      continue;
    }
    const fence = line.match(/^\s{0,3}(```|~~~)/);
    if (fence) {
      const start = index;
      index++;
      while (index < lines.length && !lines[index].trimStart().startsWith(fence[1])) index++;
      push("code", start, lines.slice(start, Math.min(index + 1, lines.length)));
      index++;
      continue;
    }
    const heading = line.match(/^\s{0,3}(#{1,6})\s+\S/);
    if (heading) {
      push("heading", index, [line], heading[1].length);
      index++;
      continue;
    }
    const start = index;
    const kindOf = (text: string): Block["kind"] =>
      /^\s*\|/.test(text) ? "table" : /^\s*>/.test(text) ? "quote" : /^\s*[-*+]\s+\[[ xX]\]\s/.test(text) ? "tasks" : /^\s*\d+[.)]\s/.test(text) ? "ordered" : /^\s*[-*+]\s/.test(text) ? "list" : "paragraph";
    const kind = kindOf(line);
    index++;
    while (index < lines.length && lines[index].trim() && !/^\s{0,3}(#{1,6}\s|```|~~~)/.test(lines[index])) {
      const next = kindOf(lines[index]);
      // A list continues with indented lines and items of the same kind.
      if (kind === "paragraph" && next !== "paragraph") break;
      if (kind !== "paragraph" && next === "paragraph" && !/^\s{2,}/.test(lines[index])) break;
      index++;
    }
    push(kind, start, lines.slice(start, index));
  }
  return blocks;
}

/** Sentences in the draft's prose (headings, lists, tables and quotes included), each with its line. */
export function sentences(blocks: Block[]): { line: number; text: string; raw: string; block: Block }[] {
  const out: { line: number; text: string; raw: string; block: Block }[] = [];
  for (const block of blocks) {
    if (block.kind === "code") continue;
    block.lines.forEach((raw, offset) => {
      if (block.kind === "table" && /^\s*\|?\s*:?-{3,}/.test(raw)) return;
      const text = plain(raw);
      if (!text) return;
      for (const sentence of text.split(/(?<=[.!?؟۔])\s+(?=["“(\[]?[\p{Lu}\p{Lo}\d])/u)) {
        if (sentence.trim()) out.push({ line: block.line + offset, text: sentence.trim(), raw, block });
      }
    });
  }
  return out;
}

export type Link = { line: number; text: string; url: string };

export function linksOf(blocks: Block[]): Link[] {
  const out: Link[] = [];
  for (const block of blocks) {
    if (block.kind === "code") continue;
    block.lines.forEach((raw, offset) => {
      for (const match of raw.matchAll(/(?<!!)\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)) out.push({ line: block.line + offset, text: match[1], url: match[2] });
      for (const match of raw.matchAll(/<(https?:\/\/[^>\s]+)>/g)) out.push({ line: block.line + offset, text: match[1], url: match[1] });
    });
  }
  return out;
}

export const wordCount = (text: string) => (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
