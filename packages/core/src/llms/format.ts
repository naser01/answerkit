import type { Issue } from "../workspace/formats.ts";

/* ---------------------------------------------------------------
   llms.txt, the format (llmstxt.org): a title line, a one-paragraph
   summary as a quote, free-form notes, then sections of links, each
   "- [name](address): what it is". Only the title is required. Headings
   of the first and second level are kept for the title and the
   sections. An "Optional" section holds links a reader can skip.
   --------------------------------------------------------------- */

export type LlmsLink = { name: string; url: string; note: string; line: number };
export type LlmsSectionText = { title: string; summary: string; links: LlmsLink[]; line: number };
export type ParsedLlms = {
  title: string | null;
  summary: string | null;
  /** Free-form notes between the summary and the first section. */
  notes: string;
  baseUrl: string | null;
  sections: LlmsSectionText[];
  issues: Issue[];
};

const LINK_LINE = /^\s*[-*+]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*(?::\s*(.*\S))?\s*$/;

/** Reads an llms.txt and says where it breaks the format's rules. */
export function parseLlms(text: string): ParsedLlms {
  const issues: Issue[] = [];
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  let title: string | null = null;
  let summary: string | null = null;
  let baseUrl: string | null = null;
  const notes: string[] = [];
  const sections: LlmsSectionText[] = [];
  let section: LlmsSectionText | null = null;
  let fence = false;
  let index = 0;

  while (index < lines.length && !lines[index].trim()) index++;
  const first = lines[index]?.match(/^#\s+(.*\S)\s*$/);
  if (first) {
    title = first[1];
    index++;
  } else {
    issues.push({ level: "problem", message: "It doesn't start with the title line (# and the name).", fix: "Make the first line `# <the business's name>`." });
  }
  while (index < lines.length && !lines[index].trim()) index++;
  const quote: string[] = [];
  while (index < lines.length && /^>/.test(lines[index])) quote.push(lines[index++].replace(/^>\s?/, "").trim());
  if (quote.length) summary = quote.filter(Boolean).join(" ");
  else if (title) issues.push({ level: "warn", message: "There's no summary under the title (a line starting with >).", fix: "Add `> <what the business does, in a sentence or two>` under the title." });

  for (; index < lines.length; index++) {
    const raw = lines[index];
    const line = index + 1;
    if (/^\s*(```|~~~)/.test(raw)) fence = !fence;
    if (!fence && /^#\s/.test(raw)) {
      issues.push({ level: "problem", message: `Line ${line} is a second title line (#): only the first line may be one.`, fix: "Use ## for a section, or ### inside the notes." });
      continue;
    }
    const heading = fence ? null : raw.match(/^##\s+(.*\S)\s*$/);
    if (heading) {
      section = { title: heading[1], summary: "", links: [], line };
      sections.push(section);
      continue;
    }
    if (!section) {
      const base = raw.match(/^Base URL:\s*(\S+)\s*$/i);
      if (base && !notes.some((note) => note.trim())) baseUrl = base[1].endsWith("/") ? base[1] : `${base[1]}/`;
      else notes.push(raw);
      continue;
    }
    if (!raw.trim()) continue;
    const link = raw.match(LINK_LINE);
    if (link) {
      section.links.push({ name: link[1].trim(), url: link[2], note: link[3]?.trim() ?? "", line });
    } else if (!section.links.length && !/^\s*[-*+]\s/.test(raw)) {
      section.summary = `${section.summary} ${raw.trim()}`.trim();
    } else {
      issues.push({ level: "warn", message: `Line ${line} in "${section.title}" isn't a link line.`, fix: "Write each entry as `- [name](address): what it is`." });
    }
  }

  const seen = new Map<string, number>();
  for (const entry of sections) {
    if (!entry.links.length) issues.push({ level: "warn", message: `The section "${entry.title}" (line ${entry.line}) has no links.`, fix: "Add its links, or remove the heading." });
    for (const link of entry.links) {
      if (!/^https?:\/\//i.test(link.url) && !baseUrl) {
        issues.push({ level: "warn", message: `Line ${link.line} links to "${link.url}", which isn't a full address.`, fix: "Use full addresses (https://...), or add a `Base URL:` line under the summary." });
      }
      const key = link.url.replace(/\/+$/, "").toLowerCase();
      const earlier = seen.get(key);
      if (earlier !== undefined) issues.push({ level: "warn", message: `Line ${link.line} repeats the link on line ${earlier}.`, fix: "List each page once." });
      else seen.set(key, link.line);
    }
  }
  while (notes.length && !notes[0].trim()) notes.shift();
  while (notes.length && !notes[notes.length - 1].trim()) notes.pop();
  return { title, summary, notes: notes.join("\n"), baseUrl, sections, issues };
}

/** Every link in the file, with its full address. */
export function llmsLinks(parsed: Pick<ParsedLlms, "sections" | "baseUrl">, fileUrl?: string): (LlmsLink & { section: string; absolute: string | null })[] {
  return parsed.sections.flatMap((section) =>
    section.links.map((link) => {
      let absolute: string | null = null;
      try {
        absolute = new URL(link.url, parsed.baseUrl ?? fileUrl).toString();
      } catch {
        absolute = null;
      }
      return { ...link, section: section.title, absolute };
    }),
  );
}

/** One line of text, as llms.txt wants it: no line breaks, no stray Markdown that would end a link. */
export function oneLine(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

/** A link's name, safe inside [ ]. */
export function linkName(text: string) {
  return oneLine(text).replace(/\[/g, "(").replace(/\]/g, ")");
}

/** Cuts text to at most `max` characters at a sentence end, else a word, adding an ellipsis when cut. */
export function clip(text: string, max: number) {
  const clean = oneLine(text);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const sentence = cut.match(/^(.*[.!?])\s/);
  if (sentence && sentence[1].length >= max * 0.5) return sentence[1];
  return `${cut.replace(/\s+\S*$/, "").replace(/[,;:\s]+$/, "")}…`;
}

/** Which plugin made an llms.txt, from the line it signs it with (Yoast SEO, Rank Math and others on WordPress). */
export function llmsMaker(text: string | null): string | null {
  const head = (text ?? "").slice(0, 2000);
  const found = head.match(/generated by (Yoast SEO|Rank Math(?: SEO)?|All in One SEO|AIOSEO|Website LLMs\.txt|SEOPress)/i);
  if (!found) return null;
  const name = found[1].toLowerCase();
  return name.startsWith("rank math") ? "Rank Math" : name === "aioseo" || name === "all in one seo" ? "All in One SEO" : name === "yoast seo" ? "Yoast SEO" : name === "seopress" ? "SEOPress" : "Website LLMs.txt";
}

/** Where a maker's llms.txt is changed, for the ones whose settings say (checked December 2026). */
export const LLMS_MAKER_SETTINGS: Record<string, string> = {
  "Yoast SEO": "Yoast SEO → Settings → Site features → llms.txt (Manual page selection picks the pages)",
  "Rank Math": "Rank Math SEO → General Settings → Edit llms.txt (the post types and taxonomies it lists)",
};
