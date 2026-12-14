import fs from "node:fs";
import path from "node:path";
import { classify } from "../site.ts";
import { localDay } from "../tracking/run.ts";
import { linkMap, onSiteOf, pageKey, type CrawledPage, type CrawlResult } from "./crawl.ts";
import { noindexOf } from "./page.ts";
import { isAllowed } from "./robots.ts";

/**
 * The crawl kept on file: crawl/<date>.jsonl in the workspace, one line
 * for the crawl (robots.txt, sitemaps, the crawlers' check) and one line
 * a page (address, status, redirects, title, description, headings,
 * words, a fingerprint of the content, links, structured data, timing).
 * The next crawl asks the server only for what changed, the audit says
 * what changed since, and the rest of the kit reads the pages from here
 * instead of fetching the site again. The last three crawls are kept;
 * bundles take only the latest.
 *
 * Kept small: links to the site's own pages are stored as paths, and a
 * page's full visible text only where the checks read it (pages with
 * structured data, and pricing pages).
 */

export const CRAWL_DIR = "crawl";
export const CRAWL_FORMAT = 1;
export const KEEP_CRAWLS = 3;
const NAME = /^\d{4}-\d{2}-\d{2}\.jsonl$/;

type CrawlLine = Omit<CrawlResult, "pages" | "linkedFrom" | "sitemapPages"> & { kind: "crawl"; format: number };
type PageLine = CrawledPage & { kind: "page" };

/** Whether the checks read this page's visible text (to match structured data and prices against it). */
const keepsText = (page: CrawledPage) => Boolean(page.facts && (page.facts.jsonLd.length || classify(page.finalUrl) === "pricing"));

export function crawlLines(crawl: CrawlResult): string[] {
  const { pages, linkedFrom: _links, sitemapPages: _listed, ...rest } = crawl;
  const origin = new URL(crawl.site).origin;
  const short = (url: string) => (url.startsWith(`${origin}/`) ? url.slice(origin.length) : url);
  const head: CrawlLine = { kind: "crawl", format: CRAWL_FORMAT, ...rest };
  const lines = [JSON.stringify(head)];
  for (const page of pages) {
    const line: PageLine = { kind: "page", ...page };
    if (page.facts) line.facts = { ...page.facts, links: page.facts.links.map(short), visibleText: keepsText(page) ? page.facts.visibleText.slice(0, 100_000) : "" };
    lines.push(JSON.stringify(line));
  }
  return lines;
}

export function parseCrawl(text: string): CrawlResult {
  const lines = text.split("\n").filter((line) => line.trim());
  const head = JSON.parse(lines[0] ?? "{}") as Partial<CrawlLine>;
  if (head.kind !== "crawl" || typeof head.site !== "string") throw new Error("not a crawl file");
  const origin = new URL(head.site).origin;
  const full = (url: string) => (url.startsWith("/") ? `${origin}${url}` : url);
  const pages: CrawledPage[] = lines.slice(1).map((line) => {
    const { kind: _kind, ...page } = JSON.parse(line) as PageLine;
    if (page.facts) page.facts = { ...page.facts, links: page.facts.links.map(full) };
    return page;
  });
  const { kind: _kind, format: _format, ...rest } = head as CrawlLine;
  const onSite = onSiteOf(head.site);
  const sitemapPages = [...new Set(rest.sitemaps.filter((file) => file.kind === "urlset").flatMap((file) => file.listed ?? []).filter(onSite).map(pageKey))];
  return { ...rest, sitemapPages, pages, linkedFrom: linkMap(head.site, pages) };
}

/** Writes crawl/<date>.jsonl (a crawl the same day replaces the earlier one) and keeps the last three. */
export function saveCrawl(workspace: string, crawl: CrawlResult, now = new Date()) {
  const dir = path.join(workspace, CRAWL_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${localDay(now)}.jsonl`);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${crawlLines(crawl).join("\n")}\n`);
  fs.renameSync(temporary, file);
  const names = crawlNames(workspace);
  for (const name of names.slice(0, Math.max(0, names.length - KEEP_CRAWLS))) fs.rmSync(path.join(dir, name), { force: true });
  return file;
}

/** The crawl files, oldest first. */
export function crawlNames(workspace: string) {
  const dir = path.join(workspace, CRAWL_DIR);
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => NAME.test(name)).sort() : [];
}

/** The latest crawl on file (or the latest before a day, given as YYYY-MM-DD), or null. A file that can't be read is passed over. */
export function latestCrawl(workspace: string, options: { before?: string } = {}): { name: string; crawl: CrawlResult } | null {
  const names = crawlNames(workspace).filter((name) => !options.before || name.slice(0, 10) < options.before);
  for (const name of names.reverse()) {
    try {
      return { name: name.slice(0, 10), crawl: parseCrawl(fs.readFileSync(path.join(workspace, CRAWL_DIR, name), "utf8")) };
    } catch {
      // A damaged file: try the one before.
    }
  }
  return null;
}

/**
 * A crawl a run stopped at its time limit (a run given a deadline), kept
 * as crawl/unfinished.jsonl for the next run to carry on from. It is no
 * crawl of record: latestCrawl and bundles pass it over.
 */
const UNFINISHED = "unfinished.jsonl";
/** How long an unfinished crawl is carried on from; an older one is started again. */
const CARRY_ON_DAYS = 7;

export function saveUnfinishedCrawl(workspace: string, crawl: CrawlResult) {
  const dir = path.join(workspace, CRAWL_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, UNFINISHED);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${crawlLines(crawl).join("\n")}\n`);
  fs.renameSync(temporary, file);
  return file;
}

/** The unfinished crawl, if there is one from the last week that can be read; otherwise null. */
export function unfinishedCrawl(workspace: string, now = new Date()): CrawlResult | null {
  try {
    const crawl = parseCrawl(fs.readFileSync(path.join(workspace, CRAWL_DIR, UNFINISHED), "utf8"));
    return now.getTime() - Date.parse(crawl.startedAt) < CARRY_ON_DAYS * 86_400_000 ? crawl : null;
  } catch {
    return null;
  }
}

export function clearUnfinishedCrawl(workspace: string) {
  fs.rmSync(path.join(workspace, CRAWL_DIR, UNFINISHED), { force: true });
}

/* ---------------------------------------------------------------
   What changed between two crawls
   --------------------------------------------------------------- */

export type CrawlChangeKind = "hidden" | "broken" | "gone" | "redirected" | "back" | "new" | "changed";
/** Most serious first: the order "what changed" lists them in. */
export const CHANGE_KINDS: CrawlChangeKind[] = ["hidden", "broken", "gone", "redirected", "back", "new", "changed"];
export type CrawlChange = { kind: CrawlChangeKind; url: string; detail: string };
export type CrawlChanges = {
  /** When the earlier crawl was made. */
  since: string;
  changes: CrawlChange[];
  counts: Record<CrawlChangeKind, number>;
  /** Site-wide: robots.txt changed. */
  robotsChanged: boolean;
};

type PageState = { status: number; redirectsTo: string | null; hiddenBy: string | null; fingerprint: string | null };

function stateOf(crawl: CrawlResult, page: CrawledPage): PageState {
  const redirectsTo = page.redirects.length && pageKey(page.finalUrl) !== pageKey(page.url) ? page.finalUrl : null;
  let hiddenBy: string | null = null;
  if (page.status === 200 && page.facts) {
    const canonical = page.facts.canonicals[0];
    const path = new URL(page.finalUrl).pathname;
    if (noindexOf(page.facts, page.xRobotsTag)) hiddenBy = "tells search engines not to index it (noindex)";
    else if (canonical && pageKey(canonical) !== pageKey(page.finalUrl) && (crawl.local ? new URL(canonical, page.finalUrl).pathname !== path : true)) hiddenBy = `names another page as its main version (${canonical})`;
    else if (crawl.robots.state === "present" && !isAllowed(crawl.robots.robots, "Googlebot", path)) hiddenBy = "is blocked for Google by robots.txt";
  }
  return { status: page.status, redirectsTo, hiddenBy, fingerprint: page.facts?.fingerprint ?? null };
}

const findable = (state: PageState) => state.status === 200 && !state.redirectsTo && !state.hiddenBy;

/** What changed on the site between an earlier crawl and this one, most serious first. */
export function crawlChanges(earlier: CrawlResult, now: CrawlResult): CrawlChanges {
  const changes: CrawlChange[] = [];
  const then = new Map(earlier.pages.map((page) => [page.url, page]));
  for (const page of now.pages) {
    const before = then.get(page.url);
    const current = stateOf(now, page);
    if (!before) {
      // A page the earlier crawl didn't reach because it stopped at its limit isn't new.
      if (findable(current) && page.source !== "referenced" && earlier.notFetched === 0) changes.push({ kind: "new", url: page.url, detail: page.facts?.titles[0] ?? "" });
      continue;
    }
    const previous = stateOf(earlier, before);
    if (findable(previous)) {
      if (current.status === 404 || current.status === 410) changes.push({ kind: "gone", url: page.url, detail: `now answers ${current.status}` });
      else if (current.status !== 200 && !current.redirectsTo) changes.push({ kind: "broken", url: page.url, detail: current.status ? `now answers ${current.status}` : `no answer (${page.error ?? "unreachable"})` });
      else if (current.redirectsTo) changes.push({ kind: "redirected", url: page.url, detail: `now redirects to ${current.redirectsTo}` });
      else if (current.hiddenBy) changes.push({ kind: "hidden", url: page.url, detail: `now ${current.hiddenBy}` });
      else if (current.fingerprint && previous.fingerprint && current.fingerprint !== previous.fingerprint) changes.push({ kind: "changed", url: page.url, detail: "its content changed" });
    } else if (findable(current) && (previous.status !== 200 || previous.hiddenBy)) {
      changes.push({ kind: "back", url: page.url, detail: previous.hiddenBy ? `no longer ${previous.hiddenBy.replace(/^is /, "")}` : `answers 200 again (was ${previous.status || "no answer"})` });
    }
  }
  changes.sort((a, b) => CHANGE_KINDS.indexOf(a.kind) - CHANGE_KINDS.indexOf(b.kind));
  const counts = Object.fromEntries(CHANGE_KINDS.map((kind) => [kind, changes.filter((change) => change.kind === kind).length])) as Record<CrawlChangeKind, number>;
  const robotsText = (crawl: CrawlResult) => (crawl.robots.state === "present" ? crawl.robots.text.trim() : crawl.robots.state);
  return { since: earlier.startedAt, changes, counts, robotsChanged: robotsText(earlier) !== robotsText(now) };
}
