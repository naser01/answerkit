import fs from "node:fs";
import path from "node:path";
import { latestAudit } from "../audit/audit.ts";
import type { CrawledPage, CrawlResult } from "../audit/crawl.ts";
import type { AuditFetcher } from "../audit/http.ts";
import { aiCitations, importanceFrom, matchKey } from "../audit/order.ts";
import { noindexOf } from "../audit/page.ts";
import { latestCrawl } from "../audit/store.ts";
import { allPublished } from "../publishing/publish.ts";
import { repoSnapshot, type RepoSnapshot } from "../publishing/repo.ts";
import { classify } from "../site.ts";
import { FileCheckStore } from "../tracking/file-store.ts";
import { loadStatements } from "../tracking/statements.ts";
import type { Fact, Issue, Settings } from "../workspace/formats.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { parseDraft } from "../writing/draft.ts";
import { claimMarkers, normaliseMarker } from "../writing/editor.ts";
import { DRAFT_FILE, pieceDir } from "../writing/pieces.ts";
import type { Door, DoorKind } from "./doors.ts";
import type { LlmsFull } from "./full.ts";
import type { RobotsForAi } from "./robots.ts";
import { clip, linkName, llmsLinks, oneLine, parseLlms } from "./format.ts";

/* ---------------------------------------------------------------
   The site's llms.txt, written from what the kit knows and nothing
   else: the name and summary from profile.yaml, the facts worth
   stating from facts.md (those AI has got wrong first), every page from
   the latest crawl in a section by what it is for, ordered by search
   visits and AI citations, each described by its own description.
   Every line keeps where it came from, so it can be traced and checked.
   --------------------------------------------------------------- */

export const LLMS_DIR = "llms";
export const LLMS_FILES = { text: "llms.txt", full: "llms-full.txt", robots: "robots.txt", sources: "sources.json", report: "report.md", notes: "notes.md" } as const;

export type LlmsSource =
  | { kind: "page"; url: string; field: "description" | "opening" | "title" | "none" }
  | { kind: "fact"; line: number }
  | { kind: "profile"; field: "name" | "summary" }
  | { kind: "notes" }
  | { kind: "draft"; piece: string }
  | { kind: "door"; url: string };

export type LlmsEntry = { name: string; url: string; note: string; source: LlmsSource; score: number };
export type LlmsSection = { title: string; links: LlmsEntry[] };
export type SourcedLine = { line: number; text: string; source: LlmsSource };

export type LlmsBuild = {
  site: string;
  name: string;
  summary: { text: string; source: LlmsSource } | null;
  facts: { text: string; line: number; correction: boolean }[];
  ownNotes: string | null;
  sections: LlmsSection[];
  text: string;
  /** Each statement and link in the file, by line, and what it came from. */
  sources: SourcedLine[];
  /** What it was written from. */
  basis: { crawl: string | null; pages: number; audit: string | null; search: boolean; check: string | null; corrections: number; published: number };
  /** Pages left out because the file has enough (the least visited). */
  leftOut: number;
  /** Where the file breaks the format's rules, and statements that don't trace to a page or facts.md. */
  issues: Issue[];
};

const MAIN_LIMIT = 12;
const ARTICLE_LIMIT = 15;
const OPTIONAL_LIMIT = 100;
const FACT_LIMIT = 20;
const NOTE_LENGTH = 200;

/** Sections in the order a reader wants them; pages of other kinds go under "More pages" or "Optional". */
const SECTIONS: { kind: string; title: string; limit: number }[] = [
  { kind: "offer", title: "Products and services", limit: MAIN_LIMIT },
  { kind: "pricing", title: "Pricing", limit: MAIN_LIMIT },
  { kind: "audience", title: "Who it's for", limit: MAIN_LIMIT },
  { kind: "proof", title: "Customers and results", limit: MAIN_LIMIT },
  { kind: "compare", title: "Comparisons", limit: MAIN_LIMIT },
  { kind: "faq", title: "Questions and answers", limit: MAIN_LIMIT },
  { kind: "about", title: "About", limit: MAIN_LIMIT },
  { kind: "help", title: "Help and documentation", limit: MAIN_LIMIT },
  { kind: "doors", title: "For agents and developers", limit: MAIN_LIMIT },
  { kind: "blog", title: "Articles", limit: ARTICLE_LIMIT },
  { kind: "more", title: "More pages", limit: MAIN_LIMIT },
];

/** Pages that aren't for a reader: sign-in, carts, search, archive and tag lists. */
const NOT_LISTED = /^(login|log-in|signin|sign-in|signup|sign-up|register|logout|cart|checkout|basket|account|my-account|dashboard|app|admin|search|unsubscribe|thank-you|thanks|tags?|category|categories|author|authors|feed|wp-admin|wp-login\.php|wp-content|wp-json|404|500|preview|draft)(-|$|\.)/;
const LEGAL = /^(privacy|privacy-policy|terms|terms-of-service|terms-of-use|terms-and-conditions|tos|legal|cookies?|cookie-policy|refunds?|refund-policy|returns|imprint|impressum|gdpr|dpa|disclaimer|accessibility|acceptable-use|aup|sla|security)(-|$|\.)/;
const HELP = /^(help|support|docs?|documentation|developers?|dev|api|apis|kb|knowledge-base|help-center|status|changelog|release-notes|integrations?|sdks?)(-|$|\.)/;
const NOT_FOUND = /\b(not found|page not found|404)\b/i;

/** What a page is for, as the file groups it; null for a page that isn't listed. */
export function llmsKind(url: string, depth: number): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.search.length > 1) return null;
  const segments = parsed.pathname.toLowerCase().split("/").filter(Boolean);
  if (depth === 0 || !segments.length) return "home";
  if (segments.slice(0, 3).some((segment) => NOT_LISTED.test(segment)) || segments.includes("page")) return null;
  if (LEGAL.test(segments[0])) return "legal";
  if (HELP.test(segments[0])) return "help";
  const kind = classify(url);
  if (kind === "contact") return "about";
  return kind;
}

const SEPARATOR = /\s+[|–—·]\s+|\s+-\s+/;

/** A page's name for its link: its title without the brand, else its main heading. */
export function pageName(page: { title: string; h1: string }, brand: string[]) {
  const names = brand.map((name) => name.toLowerCase()).filter(Boolean);
  const parts = page.title.split(SEPARATOR).map((part) => part.trim()).filter(Boolean);
  const own = parts.filter((part) => !names.includes(part.toLowerCase()));
  const title = own.length ? own.join(" - ") : "";
  if (title && title.length <= 90) return linkName(title);
  if (page.h1 && page.h1.length <= 90) return linkName(page.h1);
  return linkName(clip(title || page.h1 || page.title, 90));
}

/** The brand as the site's titles carry it ("Pricing - Foreword"): the part most titles share, at their end or start. */
export function brandFromTitles(titles: string[]): string | null {
  const counts = new Map<string, number>();
  for (const title of titles) {
    const parts = title.split(SEPARATOR).map((part) => part.trim()).filter(Boolean);
    if (parts.length < 2) continue;
    for (const part of new Set([parts[0], parts[parts.length - 1]])) counts.set(part, (counts.get(part) ?? 0) + 1);
  }
  const [best] = [...counts].sort((a, b) => b[1] - a[1]);
  return best && best[1] >= 2 && best[1] >= titles.length / 2 ? best[0] : null;
}

const UPDATED = /^(?:last\s+updated|updated|published|posted)(?:\s+on)?:?\s+(?:\d{1,2}\s+\p{L}+\s+\d{4}|\p{L}+\s+\d{1,2},?\s+\d{4}|\d{4}-\d{2}-\d{2})[.,]?\s*/iu;

/** A page's opening without the headings run into it or a "last updated" date before it. */
export function cleanOpening(facts: Pick<NonNullable<CrawledPage["facts"]>, "opening" | "headings">) {
  let text = oneLine(facts.opening ?? "");
  for (let round = 0; round < 3; round++) {
    const before = text;
    text = text.replace(UPDATED, "");
    for (const heading of facts.headings ?? []) {
      const words = oneLine(heading.text);
      if (words && text.startsWith(`${words} `) && /^\p{Lu}/u.test(text.slice(words.length + 1))) text = text.slice(words.length + 1);
    }
    if (text === before) break;
  }
  return text;
}

/** A link's description: the page's own description, else the opening of its text (when the description is shared with other pages). */
function pageNote(page: CrawledPage, sharedDescriptions: Set<string>): { note: string; field: "description" | "opening" | "none" } {
  const description = oneLine(page.facts?.descriptions[0] ?? "");
  if (description && !sharedDescriptions.has(description.toLowerCase())) return { note: clip(description, NOTE_LENGTH), field: "description" };
  const opening = page.facts ? cleanOpening(page.facts) : "";
  if (opening.length >= 30) return { note: clip(opening, NOTE_LENGTH), field: "opening" };
  if (description) return { note: clip(description, NOTE_LENGTH), field: "description" };
  return { note: "", field: "none" };
}

/** Pages from the crawl that a reader would want: they answer, are meant for search, are their own canonical, and aren't sign-in or archive pages. */
export function listablePages(crawl: CrawlResult) {
  const seen = new Set<string>();
  const out: { page: CrawledPage; kind: string }[] = [];
  const ordered = [...crawl.pages].sort((a, b) => a.depth - b.depth);
  for (const page of ordered) {
    const facts = page.facts;
    if (page.status !== 200 || !facts || !/html/i.test(page.contentType || "text/html")) continue;
    if (noindexOf(facts, page.xRobotsTag)) continue;
    const canonical = facts.canonicals[0];
    if (canonical && matchKey(canonical) !== matchKey(page.finalUrl)) continue;
    if (NOT_FOUND.test(`${facts.titles[0] ?? ""} ${facts.h1[0] ?? ""}`) && facts.words < 300) continue;
    const kind = llmsKind(page.finalUrl, page.depth);
    if (!kind) continue;
    const key = matchKey(page.finalUrl);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ page, kind });
  }
  return out;
}

/** The facts worth stating: sourced ones (no rules, nothing unknown or to confirm), those AI has got wrong first. */
export function statedFacts(facts: Fact[], corrections: string[]) {
  const sourced = facts.filter((fact) => fact.status === "sourced" && fact.text.trim());
  const norm = (text: string) => oneLine(text).toLowerCase().replace(/[.\s]+$/, "");
  const wrong = new Set(corrections.map(norm));
  const corrected = sourced.filter((fact) => wrong.has(norm(fact.text)) || [...wrong].some((text) => text.length > 15 && norm(fact.text).includes(text)));
  const rest = sourced.filter((fact) => !corrected.includes(fact));
  return [...corrected.map((fact) => ({ text: oneLine(fact.text), line: fact.line, correction: true })), ...rest.map((fact) => ({ text: oneLine(fact.text), line: fact.line, correction: false }))].slice(0, FACT_LIMIT);
}

/** The facts the latest reviewed AI visibility check found assistants getting wrong (the "fact" each wrong statement contradicts). */
export async function latestCorrections(workspace: string): Promise<{ check: string | null; facts: string[] }> {
  const store = new FileCheckStore(workspace);
  for (const id of (await store.listChecks()).reverse()) {
    const statements = await loadStatements(store, id).catch(() => null);
    if (!statements) continue;
    return { check: id, facts: [...new Set(statements.value.map((statement) => statement.fact).filter(Boolean))] };
  }
  return { check: null, facts: [] };
}

/** The owner's own notes (llms/notes.md), put in as written: comments left out, headings kept below the levels the format reserves. */
export function ownNotes(workspace: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(workspace, LLMS_DIR, LLMS_FILES.notes), "utf8");
  } catch {
    return null;
  }
  const kept = text
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^#{1,2}(?=\s)/, "###"))
    .join("\n")
    .trim();
  return kept || null;
}

/** The site's repository as the audit reads it (at its base branch) when answerkit.yaml names one; null otherwise, or when it can't be read. */
export function siteRepository(workspace: string, settings: Pick<Settings, "publish">): RepoSnapshot | null {
  const repo = settings.publish.repo;
  if (!repo) return null;
  try {
    return repoSnapshot(path.resolve(workspace, repo.path), repo.base ?? undefined);
  } catch {
    return null;
  }
}

export type BuildOptions = {
  /** For tests: AI citations per page (by matchKey) instead of reading the latest check. */
  cited?: Map<string, number>;
  /** For tests: the doors for agents to list, instead of those the latest audit found answering. */
  doors?: LlmsEntry[];
};

/** The order of the section for agents and developers: what to connect to first, catalogs last. */
const DOOR_ORDER: Record<DoorKind, number> = { mcp: 60, "api-docs": 50, openapi: 40, "agent-card": 30, "docs-llms": 20, skills: 15, "ai-catalog": 10, "api-catalog": 5 };

/** A door that answers, as a link in the file. */
export function doorEntry(door: Door): LlmsEntry {
  return { name: linkName(door.name), url: door.url, note: door.note ? clip(door.note, NOTE_LENGTH) : "", source: { kind: "door", url: door.url }, score: DOOR_ORDER[door.kind] };
}

/** Writes the llms.txt from the workspace. Reads only files: no request is made. */
export async function buildLlms(workspace: string, options: BuildOptions = {}): Promise<LlmsBuild> {
  const loaded = loadWorkspace(workspace);
  const profile = loaded.profile;
  const latest = latestCrawl(workspace);
  const audit = latestAudit(workspace);
  const site = (profile.site || latest?.crawl.site || "").replace(/\/+$/, "");
  const pages = latest ? listablePages(latest.crawl) : [];
  const titled = brandFromTitles(pages.map(({ page }) => page.facts?.titles[0] ?? "").filter(Boolean));
  let host = "";
  try {
    host = site ? new URL(site).hostname.replace(/^www\./, "") : "";
  } catch {
    host = "";
  }
  const name = oneLine(profile.name) || titled || host || "This site";
  const brand = [profile.name, ...profile.aliases, titled ?? ""].filter(Boolean);

  const search = audit?.result.search ?? null;
  const visits = importanceFrom(search);
  const cited = options.cited ?? (site ? await aiCitations(workspace, site).catch(() => new Map<string, number>()) : new Map<string, number>());
  const linksIn = latest?.crawl.linkedFrom ?? {};
  const score = (url: string, depth: number) => {
    const key = matchKey(url);
    const inbound = Object.entries(linksIn).find(([target]) => matchKey(target) === key)?.[1].length ?? 0;
    return (visits?.(url) ?? 0) * 5 + (cited.get(key) ?? 0) * 20 + Math.min(inbound, 20) - depth;
  };

  // A description shared by several pages says nothing about each one.
  const descriptionCount = new Map<string, number>();
  for (const { page } of pages) {
    const description = oneLine(page.facts?.descriptions[0] ?? "").toLowerCase();
    if (description) descriptionCount.set(description, (descriptionCount.get(description) ?? 0) + 1);
  }
  const shared = new Set([...descriptionCount].filter(([, count]) => count > 1).map(([text]) => text));

  const entries: (LlmsEntry & { kind: string })[] = [];
  let summary: LlmsBuild["summary"] = profile.summary.trim() ? { text: oneLine(profile.summary), source: { kind: "profile", field: "summary" } } : null;
  for (const { page, kind } of pages) {
    const facts = page.facts!;
    const isHome = kind === "home";
    const note = isHome ? { note: clip(oneLine(facts.descriptions[0] ?? facts.opening ?? ""), NOTE_LENGTH), field: (facts.descriptions[0] ? "description" : facts.opening ? "opening" : "none") as "description" | "opening" | "none" } : pageNote(page, shared);
    if (isHome && !summary && note.note) summary = { text: note.note, source: { kind: "page", url: page.finalUrl, field: note.field === "none" ? "title" : note.field } };
    // The home page's description already stands under the title as the summary.
    if (isHome && summary && note.note === summary.text) note.note = "";
    // A legal page's opening is its small print (an address, a register number, a name): only its own description, if any.
    if (kind === "legal" && note.field === "opening") {
      note.note = "";
      note.field = "none";
    }
    entries.push({
      kind: isHome ? "about" : kind,
      name: isHome ? linkName(name) : pageName({ title: facts.titles[0] ?? "", h1: facts.h1[0] ?? "" }, brand),
      url: page.finalUrl,
      note: note.note,
      source: { kind: "page", url: page.finalUrl, field: note.field },
      score: score(page.finalUrl, page.depth) + (isHome ? 1000 : 0),
    });
  }

  // Pages the kit published that the crawl hasn't read yet are listed from their drafts.
  const known = new Set(entries.map((entry) => matchKey(entry.url)));
  let published = 0;
  for (const record of allPublished(workspace)) {
    const url = record.live?.url;
    if (!url || known.has(matchKey(url))) continue;
    let meta: Record<string, unknown> = {};
    try {
      meta = parseDraft(fs.readFileSync(path.join(pieceDir(workspace, record.piece), DRAFT_FILE), "utf8")).meta as Record<string, unknown>;
    } catch {
      continue;
    }
    const title = typeof meta.title === "string" ? meta.title : "";
    if (!title) continue;
    const kind = llmsKind(url, 1);
    if (!kind) continue;
    known.add(matchKey(url));
    published++;
    entries.push({
      kind: kind === "other" ? "blog" : kind,
      name: linkName(title),
      url,
      note: typeof meta.description === "string" ? clip(meta.description, NOTE_LENGTH) : "",
      source: { kind: "draft", piece: record.piece },
      score: score(url, 1) + 10,
    });
  }
  // What an agent or a developer can use, found answering by the latest audit; a page among them moves to their section.
  const doors = options.doors ?? (audit?.result.agents?.doors ?? []).filter((door) => door.answers).map(doorEntry);
  for (const door of doors) {
    const same = entries.find((entry) => matchKey(entry.url) === matchKey(door.url));
    if (same) {
      if (same.kind !== "about") Object.assign(same, { kind: "doors", score: door.score });
      continue;
    }
    known.add(matchKey(door.url));
    entries.push({ ...door, kind: "doors" });
  }

  // Pages of other kinds: grouped by their first folder when three or more share it, else "More pages".
  const folders = new Map<string, number>();
  for (const entry of entries.filter((item) => item.kind === "other")) {
    const folder = new URL(entry.url).pathname.split("/").filter(Boolean)[0];
    if (folder && new URL(entry.url).pathname.split("/").filter(Boolean).length > 1) folders.set(folder, (folders.get(folder) ?? 0) + 1);
  }
  const folderTitle = (folder: string) => {
    const words = decodeURIComponent(folder).replace(/[-_]+/g, " ").trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
  };

  const sections: LlmsSection[] = [];
  const optional: LlmsEntry[] = [];
  const byScore = (a: LlmsEntry, b: LlmsEntry) => b.score - a.score || a.url.length - b.url.length || a.url.localeCompare(b.url);
  const take = (title: string, items: LlmsEntry[], limit: number) => {
    const sorted = [...items].sort(byScore);
    if (sorted.length) sections.push({ title, links: sorted.slice(0, limit) });
    optional.push(...sorted.slice(limit));
  };
  for (const { kind, title, limit } of SECTIONS) {
    if (kind === "more") {
      const others = entries.filter((entry) => entry.kind === "other");
      const grouped = new Map<string, LlmsEntry[]>();
      const loose: LlmsEntry[] = [];
      for (const entry of others) {
        const segments = new URL(entry.url).pathname.split("/").filter(Boolean);
        const folder = segments.length > 1 ? segments[0] : null;
        if (folder && (folders.get(folder) ?? 0) >= 3) grouped.set(folder, [...(grouped.get(folder) ?? []), entry]);
        else loose.push(entry);
      }
      for (const [folder, items] of [...grouped].sort((a, b) => Math.max(...b[1].map((item) => item.score)) - Math.max(...a[1].map((item) => item.score)))) take(folderTitle(folder), items, MAIN_LIMIT);
      take(title, loose, limit);
      continue;
    }
    take(title, entries.filter((entry) => entry.kind === kind), limit);
  }
  optional.push(...entries.filter((entry) => entry.kind === "legal"));
  const optionalSorted = optional.sort(byScore);
  const leftOut = Math.max(0, optionalSorted.length - OPTIONAL_LIMIT);
  if (optionalSorted.length) sections.push({ title: "Optional", links: optionalSorted.slice(0, OPTIONAL_LIMIT) });

  const corrections = await latestCorrections(workspace);
  const facts = statedFacts(loaded.facts, corrections.facts);
  const notes = ownNotes(workspace);

  // The file, line by line, each statement with its source.
  const lines: string[] = [];
  const sources: SourcedLine[] = [];
  const add = (text: string, source?: LlmsSource) => {
    lines.push(text);
    if (source) sources.push({ line: lines.length, text, source });
  };
  add(`# ${name}`, { kind: "profile", field: "name" });
  if (summary) {
    add("");
    add(`> ${summary.text}`, summary.source);
  }
  if (facts.length) {
    add("");
    for (const fact of facts) add(`- ${fact.text}`, { kind: "fact", line: fact.line });
  }
  if (notes) {
    add("");
    for (const line of notes.split("\n")) add(line, line.trim() ? { kind: "notes" } : undefined);
  }
  for (const section of sections) {
    add("");
    add(`## ${section.title}`);
    add("");
    for (const link of section.links) add(`- [${link.name}](${link.url})${link.note ? `: ${link.note}` : ""}`, link.source);
  }
  const text = `${lines.join("\n")}\n`;

  const build: LlmsBuild = {
    site,
    name,
    summary,
    facts,
    ownNotes: notes,
    sections,
    text,
    sources,
    basis: {
      crawl: latest?.name ?? null,
      pages: pages.length,
      audit: audit?.name ?? null,
      search: Boolean(search?.pages?.length),
      check: corrections.check,
      corrections: facts.filter((fact) => fact.correction).length,
      published,
    },
    leftOut,
    issues: [],
  };
  build.issues = [...parseLlms(text).issues, ...traceLlms(build, loaded.facts, latest?.crawl ?? null, workspace)];
  return build;
}

/** The text a statement may draw on: its page (description, opening, title, headings), its draft, or the fact base. */
function sourceText(source: LlmsSource, crawl: CrawlResult | null, workspace: string, facts: Fact[]): string {
  if (source.kind === "fact") return facts.find((fact) => fact.line === source.line)?.text ?? "";
  if (source.kind === "page") {
    const page = crawl?.pages.find((item) => matchKey(item.finalUrl) === matchKey(source.url));
    if (!page?.facts) return "";
    return [page.facts.titles[0], page.facts.descriptions[0], page.facts.opening, ...page.facts.h1, page.facts.visibleText].filter(Boolean).join(" ");
  }
  if (source.kind === "draft") {
    try {
      return fs.readFileSync(path.join(pieceDir(workspace, source.piece), DRAFT_FILE), "utf8");
    } catch {
      return "";
    }
  }
  return "";
}

/**
 * Every number, price, percentage and year in the file must be in the
 * page or draft its line came from, or in facts.md. Names, links and
 * the owner's own notes are the owner's words and only checked the same way.
 */
export function traceLlms(build: Pick<LlmsBuild, "sources">, facts: Fact[], crawl: CrawlResult | null, workspace: string): Issue[] {
  const issues: Issue[] = [];
  const factMarkers = new Set(facts.filter((fact) => fact.status === "sourced").flatMap((fact) => claimMarkers(fact.text, true).map(normaliseMarker)));
  for (const item of build.sources) {
    if (item.source.kind === "profile" && item.source.field === "name") continue;
    const markers = claimMarkers(item.text.replace(/\]\([^)]*\)/g, "]"), true);
    if (!markers.length) continue;
    const own = new Set(claimMarkers(sourceText(item.source, crawl, workspace, facts), true).map(normaliseMarker));
    const loose = sourceText(item.source, crawl, workspace, facts).toLowerCase().replace(/\s+/g, "");
    const untraced = markers.filter((marker) => {
      const key = normaliseMarker(marker);
      return !own.has(key) && !factMarkers.has(key) && !loose.includes(key);
    });
    if (untraced.length) {
      const owners = item.source.kind === "notes" || item.source.kind === "profile";
      issues.push({
        level: owners ? "warn" : "problem",
        message: `Line ${item.line} says ${untraced.map((marker) => `"${marker}"`).join(", ")}, which ${owners ? "facts.md doesn't have" : "neither its source nor facts.md has"}.`,
        fix: item.source.kind === "notes" ? "Add it to facts.md with its source, or take it out of llms/notes.md." : item.source.kind === "profile" ? "Add it to facts.md with its source, or take it out of the summary in profile.yaml." : "Correct the page or facts.md, then build the file again.",
      });
    }
  }
  return issues;
}

export type LinkCheck = { url: string; status: number; error?: string; from: "crawl" | "fetched" };

/** Whether every link answers: pages the latest crawl read as 200 count as answering; the rest are fetched (a few at a time). */
export async function checkLlmsLinks(text: string, options: { crawl?: CrawlResult | null; fetch: AuditFetcher; concurrency?: number }): Promise<LinkCheck[]> {
  const links = [...new Set(llmsLinks(parseLlms(text)).map((link) => link.absolute).filter((url): url is string => Boolean(url)))];
  const crawled = new Map((options.crawl?.pages ?? []).filter((page) => page.status === 200).map((page) => [matchKey(page.finalUrl), page.status]));
  const results: LinkCheck[] = [];
  const queue = links.filter((url) => {
    if (crawled.has(matchKey(url))) {
      results.push({ url, status: 200, from: "crawl" });
      return false;
    }
    return true;
  });
  const workers = Array.from({ length: Math.min(options.concurrency ?? 4, queue.length) }, async () => {
    for (let url = queue.shift(); url; url = queue.shift()) {
      const answer = await options.fetch(url).catch((error: unknown) => ({ status: 0, error: error instanceof Error ? error.message : String(error) }));
      results.push({ url, status: answer.status, ...("error" in answer && answer.error ? { error: answer.error } : {}), from: "fetched" });
    }
  });
  await Promise.all(workers);
  return links.map((url) => results.find((result) => result.url === url)!);
}

export type LlmsChanges = { added: string[]; removed: string[]; first: boolean };

/** Links added and removed since the file last written to the workspace. */
export function llmsChanges(previous: string | null, next: string): LlmsChanges {
  if (previous === null) return { added: [], removed: [], first: true };
  const urls = (text: string) => new Set(llmsLinks(parseLlms(text)).map((link) => link.absolute ?? link.url));
  const before = urls(previous);
  const after = urls(next);
  return { added: [...after].filter((url) => !before.has(url)), removed: [...before].filter((url) => !after.has(url)), first: false };
}

const sourceWords = (source: LlmsSource) => {
  switch (source.kind) {
    case "page":
      return `${source.url} (${source.field === "none" ? "its address" : `its ${source.field}`})`;
    case "fact":
      return `facts.md, line ${source.line}`;
    case "profile":
      return `profile.yaml (${source.field})`;
    case "notes":
      return "llms/notes.md (the owner's words)";
    case "draft":
      return `content/${source.piece}/draft.md`;
    case "door":
      return `${source.url} (found and answering)`;
  }
};

export type LlmsExtras = { full?: LlmsFull | null; robots?: RobotsForAi | null; /** The report's "Where they go": where the files belong, and what was sent. */ where?: string[]; /** The latest answer test, in a line. */ answerTest?: string | null };

export function llmsReport(build: LlmsBuild, checks: { links: LinkCheck[] | null; changes: LlmsChanges } & LlmsExtras, now = new Date()) {
  const linkCount = build.sections.reduce((sum, section) => sum + section.links.length, 0);
  const dead = (checks.links ?? []).filter((link) => link.status !== 200);
  const problems = build.issues.filter((issue) => issue.level === "problem");
  const warnings = build.issues.filter((issue) => issue.level !== "problem");
  const lines = [
    `# llms.txt for ${build.name}`,
    "",
    `Written ${now.toISOString().slice(0, 10)} from ${[
      build.basis.crawl ? `the crawl of ${build.basis.crawl} (${build.basis.pages} page${build.basis.pages === 1 ? "" : "s"} listed)` : "no crawl yet (run `npx answerkit audit`)",
      `facts.md (${build.facts.length} fact${build.facts.length === 1 ? "" : "s"} stated)`,
      build.basis.search ? `Search Console's visits from the audit of ${build.basis.audit}` : "no search data (pages ordered by the site's own links)",
      build.basis.check ? `the check of ${build.basis.check} (${build.basis.corrections} correction${build.basis.corrections === 1 ? "" : "s"} first among the facts)` : null,
      build.basis.published ? `${build.basis.published} published piece${build.basis.published === 1 ? "" : "s"} the crawl hasn't read yet` : null,
    ]
      .filter(Boolean)
      .join("; ")}.`,
    "",
    "## Checks",
    "",
    `- **Format:** ${problems.length ? `${problems.length} problem${problems.length === 1 ? "" : "s"}` : "passes the rules of llmstxt.org"}${warnings.length ? `; ${warnings.length} warning${warnings.length === 1 ? "" : "s"}` : ""}.`,
    checks.links ? `- **Links:** ${dead.length ? `${dead.length} of ${checks.links.length} don't answer` : `every one answers (${checks.links.length})`}.` : "- **Links:** not checked this time.",
    `- **Statements:** ${build.issues.some((issue) => issue.message.includes("neither its source")) ? "some don't trace (below)" : "every number, price and year traces to its page or facts.md"}.`,
    ...build.issues.map((issue) => `  - ${issue.level === "problem" ? "Problem" : "Warning"}: ${issue.message}${issue.fix ? ` ${issue.fix}` : ""}`),
    ...dead.map((link) => `  - Doesn't answer: ${link.url} (${link.status || link.error || "no answer"})`),
    "",
    `${build.sections.length} section${build.sections.length === 1 ? "" : "s"}, ${linkCount} link${linkCount === 1 ? "" : "s"}${build.leftOut ? `; ${build.leftOut} more page${build.leftOut === 1 ? "" : "s"} left out (the least visited)` : ""}.`,
    "",
    "## What changed",
    "",
    ...(checks.changes.first
      ? ["The first time it was written."]
      : checks.changes.added.length || checks.changes.removed.length
        ? [...checks.changes.added.map((url) => `- Added: ${url}`), ...checks.changes.removed.map((url) => `- Removed: ${url}`)]
        : ["No link added or removed since it was last written."]),
    "",
    "## Answer test",
    "",
    checks.answerTest ?? "Not run yet. `npx answerkit llms --answer-test` puts the buyer questions to a model given only this file and scores its answers (a few cents, quoted first).",
    "",
    ...(checks.full
      ? ["## llms-full.txt", "", `${checks.full.pages.length} page${checks.full.pages.length === 1 ? "" : "s"} in one file (${Math.round(checks.full.text.length / 1000)} kB), each its own text as Markdown.`, ...checks.full.skipped.map((item) => `- Left out: ${item.url} (${item.reason})`), ""]
      : ["## llms-full.txt", "", "Not written this time (it reads each page, so it needs the links checked: run without --offline).", ""]),
    ...(checks.robots
      ? ["## robots.txt", "", checks.robots.changed ? "A new robots.txt is in llms/robots.txt: the site's own file as it is, with the kit's lines in a block of their own at the end." : "The site's robots.txt already says this.", ...checks.robots.notes.map((note) => `- ${note}`), ""]
      : []),
    "## Where they go",
    "",
    ...(checks.where ?? [`- llms.txt${checks.full ? " and llms-full.txt" : ""}: as plain text at the site's root (${build.site || "the site"}/llms.txt).`, ...(checks.robots?.changed ? ["- robots.txt: in place of the site's own."] : [])]),
    "",
    "## Where each line comes from",
    "",
    ...build.sources.map((item) => `- Line ${item.line}: ${sourceWords(item.source)}`),
    "",
  ];
  return lines.join("\n");
}

/** Saves the file, its sources and its report in the workspace (llms/); returns what changed since the last time. */
export function saveLlms(workspace: string, build: LlmsBuild, links: LinkCheck[] | null, now = new Date(), extras: LlmsExtras = {}) {
  const dir = path.join(workspace, LLMS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, LLMS_FILES.text);
  let previous: string | null = null;
  try {
    previous = fs.readFileSync(file, "utf8");
  } catch {
    previous = null;
  }
  const changes = llmsChanges(previous, build.text);
  fs.writeFileSync(file, build.text);
  fs.writeFileSync(path.join(dir, LLMS_FILES.sources), `${JSON.stringify({ writtenAt: now.toISOString(), basis: build.basis, sources: build.sources, links }, null, 2)}\n`);
  if (extras.full) fs.writeFileSync(path.join(dir, LLMS_FILES.full), extras.full.text);
  if (extras.robots) fs.writeFileSync(path.join(dir, LLMS_FILES.robots), extras.robots.text);
  fs.writeFileSync(path.join(dir, LLMS_FILES.report), llmsReport(build, { links, changes, ...extras }, now));
  return { file, changes, changed: previous !== build.text };
}
