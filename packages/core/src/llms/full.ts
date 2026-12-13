import fs from "node:fs";
import path from "node:path";
import type { AuditFetcher } from "../audit/http.ts";
import { decodeEntities } from "../audit/page.ts";
import { mainRegion } from "../site.ts";
import { parseDraft } from "../writing/draft.ts";
import { DRAFT_FILE, pieceDir } from "../writing/pieces.ts";
import type { LlmsBuild } from "./build.ts";

/* ---------------------------------------------------------------
   llms-full.txt: the key pages' own text in one file, for an agent
   that wants all of it at once. The pages of llms.txt's sections
   (not "Optional"), in the same order, each under its name and
   address, its main content as Markdown: nothing added to it.
   --------------------------------------------------------------- */

const TAG = /<[^>]+>/g;
const MAX_PAGES = 40;
const MAX_CHARS = 400_000;

/** A page's main content as Markdown: headings, paragraphs, lists and table rows kept; navigation, scripts and forms left out. */
export function pageAsMarkdown(html: string): string {
  const region = mainRegion(html)
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => `\n\n${"#".repeat(Number(level))} ${inner.replace(TAG, " ")}\n\n`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(/<\/li>/gi, "")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<\/(p|div|section|blockquote|dd|dt|table|ul|ol)>/gi, "\n\n")
    .replace(TAG, " ");
  return decodeEntities(region)
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v ]+/g, " ").replace(/\s*\|\s*$/, "").trim())
    .filter((line, index, all) => line !== "-" && !(line === "" && all[index - 1] === ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Headings moved under the page's own: its first heading (the title) dropped when it repeats the name, the rest at level 3 or below. */
function underPage(markdown: string, name: string) {
  const lines = markdown.split("\n");
  const first = lines.findIndex((line) => /^#{1,6}\s/.test(line));
  if (first !== -1 && first < 3 && lines[first].replace(/^#+\s*/, "").trim().toLowerCase() === name.trim().toLowerCase()) lines.splice(first, 1);
  const levels = lines.filter((line) => /^#{1,6}\s/.test(line)).map((line) => line.match(/^#+/)![0].length);
  const shift = levels.length ? 3 - Math.min(...levels) : 0;
  return lines
    .map((line) => {
      const heading = line.match(/^(#{1,6})\s+(.*)$/);
      return heading ? `${"#".repeat(Math.min(6, Math.max(3, heading[1].length + shift)))} ${heading[2]}` : line;
    })
    .join("\n")
    .trim();
}

export type LlmsFull = { text: string; pages: { url: string; chars: number }[]; skipped: { url: string; reason: string }[] };

/** Writes llms-full.txt from the pages llms.txt lists outside "Optional": fetched pages as Markdown, the kit's own pieces from their drafts. */
export async function buildLlmsFull(workspace: string, build: Pick<LlmsBuild, "name" | "summary" | "sections">, options: { fetch: AuditFetcher; maxPages?: number; maxChars?: number }): Promise<LlmsFull> {
  const maxPages = options.maxPages ?? MAX_PAGES;
  const maxChars = options.maxChars ?? MAX_CHARS;
  const out = [`# ${build.name}`, ""];
  if (build.summary) out.push(`> ${build.summary.text}`, "");
  const pages: LlmsFull["pages"] = [];
  const skipped: LlmsFull["skipped"] = [];
  let chars = out.join("\n").length;
  const links = build.sections.filter((section) => section.title !== "Optional").flatMap((section) => section.links).filter((link) => link.source.kind === "page" || link.source.kind === "draft" || (link.source.kind === "door" && !/\.(json|ya?ml)$|\/\.well-known\//i.test(link.url)));
  for (const link of links) {
    if (pages.length >= maxPages) {
      skipped.push({ url: link.url, reason: `over ${maxPages} pages` });
      continue;
    }
    let text = "";
    if (link.source.kind === "draft") {
      try {
        text = parseDraft(fs.readFileSync(path.join(pieceDir(workspace, link.source.piece), DRAFT_FILE), "utf8")).body.trim();
      } catch {
        skipped.push({ url: link.url, reason: "its draft is gone" });
        continue;
      }
    } else {
      const answer = await options.fetch(link.url).catch(() => null);
      if (!answer || answer.status !== 200 || !/html/i.test(answer.headers["content-type"] ?? "text/html")) {
        skipped.push({ url: link.url, reason: answer ? `it answers ${answer.status}` : "no answer" });
        continue;
      }
      text = pageAsMarkdown(answer.body);
    }
    const body = underPage(text, link.name);
    if (body.split(/\s+/).length < 8) {
      skipped.push({ url: link.url, reason: "too little text in its HTML" });
      continue;
    }
    const block = [`## ${link.name}`, "", `Source: ${link.url}`, "", body, ""].join("\n");
    if (chars + block.length > maxChars) {
      skipped.push({ url: link.url, reason: `the file would pass ${Math.round(maxChars / 1000)} kB` });
      continue;
    }
    out.push(block);
    chars += block.length + 1;
    pages.push({ url: link.url, chars: block.length });
  }
  return { text: `${out.join("\n").trim()}\n`, pages, skipped };
}
