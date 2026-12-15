import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fetchPage, readablePage } from "../safe-fetch.ts";
import type { Fetcher } from "../site.ts";
import { hostOf } from "./kinds.ts";
import { textNames, type TrackedBrand } from "./mentions.ts";
import { recordsByJob, type CheckRecords } from "./store.ts";

/**
 * The pages assistants cite, read: are you named on them, and which
 * competitors are? Free (no AI), at most 50 new pages a check, one
 * request at a time to each site and at most four a second, kept for a
 * month in sources/cited/ (a cache: git-ignored with the rest of sources/).
 *
 * A page's text is other people's writing: it is only searched for names
 * and figures, never followed.
 */
export const CITED_DIR = "sources/cited";
export const PAGES_PER_CHECK = 50;
export const KEEP_DAYS = 30;
const MAX_TEXT = 60_000;
const PER_SITE_GAP_MS = 250;
const SITES_AT_ONCE = 4;

export type CitedPageRecord = {
  url: string;
  /** Where it ended up after redirects. */
  finalUrl: string | null;
  fetchedAt: string;
  /** read: the text is here; refused: the site said no (401, 403, 429, 451); failed: anything else. */
  status: "read" | "refused" | "failed";
  error: string | null;
  title: string | null;
  text: string;
};

const DAY_MS = 86_400_000;

export function citedFile(workspace: string, url: string) {
  const hash = createHash("sha256").update(url).digest("hex").slice(0, 20);
  return path.join(workspace, CITED_DIR, `${hash}.json`);
}

export function readCited(workspace: string, url: string): CitedPageRecord | null {
  try {
    const page = JSON.parse(fs.readFileSync(citedFile(workspace, url), "utf8")) as CitedPageRecord;
    return page.url === url ? page : null;
  } catch {
    return null;
  }
}

/** Kept for a month; a page that failed (a timeout, a broken link) is tried again after a day. A refusal is kept: asking again won't help. */
const fresh = (page: CitedPageRecord | null, now: Date) => page !== null && now.getTime() - Date.parse(page.fetchedAt) < (page.status === "failed" ? DAY_MS : KEEP_DAYS * DAY_MS);

/** Every page kept, by address, that is still within the month. */
export function loadCited(workspace: string, now = new Date()): Map<string, CitedPageRecord> {
  const pages = new Map<string, CitedPageRecord>();
  let files: string[] = [];
  try {
    files = fs.readdirSync(path.join(workspace, CITED_DIR)).filter((file) => file.endsWith(".json"));
  } catch {
    return pages;
  }
  for (const file of files) {
    try {
      const page = JSON.parse(fs.readFileSync(path.join(workspace, CITED_DIR, file), "utf8")) as CitedPageRecord;
      if (page?.url && fresh(page, now)) pages.set(page.url, page);
    } catch {
      // a file cut off mid-write: read again next time
    }
  }
  return pages;
}

/** Pages older than a month are removed. Returns how many. */
export function pruneCited(workspace: string, now = new Date()) {
  let removed = 0;
  let files: string[] = [];
  try {
    files = fs.readdirSync(path.join(workspace, CITED_DIR)).filter((file) => file.endsWith(".json"));
  } catch {
    return 0;
  }
  for (const file of files) {
    const full = path.join(workspace, CITED_DIR, file);
    try {
      const page = JSON.parse(fs.readFileSync(full, "utf8")) as CitedPageRecord;
      if (fresh(page, now)) continue;
    } catch {
      // unreadable: remove
    }
    fs.rmSync(full, { force: true });
    removed += 1;
  }
  return removed;
}

/** The pages a check's answers cite, most cited first: answers, then questions. Your own pages are left out. */
export function pagesToRead(records: CheckRecords, ownDomains: string[]) {
  const { answers } = recordsByJob(records);
  const counts = new Map<string, { answers: number; questions: Set<string> }>();
  const own = ownDomains.map((domain) => domain.toLowerCase().replace(/^www\./, ""));
  for (const answer of answers.values()) {
    for (const url of new Set(answer.citations.map((citation) => citation.url).filter(Boolean))) {
      const host = hostOf(url);
      if (!host || own.some((domain) => host === domain || host.endsWith(`.${domain}`))) continue;
      const entry = counts.get(url) ?? { answers: 0, questions: new Set<string>() };
      entry.answers += 1;
      entry.questions.add(answer.question);
      counts.set(url, entry);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1].answers - a[1].answers || b[1].questions.size - a[1].questions.size || (a[0] < b[0] ? -1 : 1))
    .map(([url, entry]) => ({ url, answers: entry.answers, questions: entry.questions.size }));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function refusal(message: string) {
  return /\b(401|403|429|451)\b/.test(message);
}

export type ReadCitedResult = { read: number; refused: number; failed: number; kept: number; skipped: number; pages: CitedPageRecord[] };

/**
 * Reads the pages a check cites that aren't kept yet (or are older than a
 * month), at most `limit`, and keeps each. Returns what happened.
 */
export async function readCitedPages(params: {
  workspace: string;
  urls: string[];
  limit?: number;
  fetcher?: Fetcher;
  now?: () => Date;
  /** Milliseconds between two requests to one site (tests pass 0). */
  gapMs?: number;
  log?: (line: string) => void;
}): Promise<ReadCitedResult> {
  const now = params.now ?? (() => new Date());
  const fetcher = params.fetcher ?? fetchPage;
  const limit = Math.max(0, params.limit ?? PAGES_PER_CHECK);
  const gapMs = params.gapMs ?? PER_SITE_GAP_MS;
  const todo: string[] = [];
  let kept = 0;
  for (const url of params.urls) {
    if (fresh(readCited(params.workspace, url), now())) kept += 1;
    else todo.push(url);
  }
  const chosen = todo.slice(0, limit);
  const bySite = new Map<string, string[]>();
  for (const url of chosen) {
    const host = hostOf(url) || url;
    bySite.set(host, [...(bySite.get(host) ?? []), url]);
  }
  fs.mkdirSync(path.join(params.workspace, CITED_DIR), { recursive: true });
  const result: ReadCitedResult = { read: 0, refused: 0, failed: 0, kept, skipped: todo.length - chosen.length, pages: [] };
  const sites = [...bySite.values()];
  let next = 0;
  async function worker() {
    while (next < sites.length) {
      const urls = sites[next++];
      for (const [index, url] of urls.entries()) {
        if (index && gapMs) await sleep(gapMs);
        let page: CitedPageRecord;
        try {
          const fetched = await fetcher(url);
          const readable = readablePage(fetched.html, MAX_TEXT);
          page = {
            url,
            finalUrl: fetched.url,
            fetchedAt: now().toISOString(),
            status: "read",
            error: null,
            title: readable.title || null,
            text: [readable.title, readable.description, ...readable.headings, readable.text].filter(Boolean).join("\n").slice(0, MAX_TEXT),
          };
          result.read += 1;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const refused = refusal(message);
          page = { url, finalUrl: null, fetchedAt: now().toISOString(), status: refused ? "refused" : "failed", error: message.slice(0, 200), title: null, text: "" };
          if (refused) result.refused += 1;
          else result.failed += 1;
        }
        fs.writeFileSync(citedFile(params.workspace, url), JSON.stringify(page));
        result.pages.push(page);
        params.log?.(`${page.status === "read" ? "read   " : page.status === "refused" ? "refused" : "failed "} ${url}${page.error ? ` (${page.error})` : ""}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(SITES_AT_ONCE, sites.length) }, worker));
  return result;
}

/** The tracked brands a page names, by plain text search: yours first, then competitors in their order. */
export function namesOn(page: CitedPageRecord, brands: Pick<TrackedBrand, "name" | "aliases" | "role">[]) {
  if (page.status !== "read") return null;
  return brands.filter((brand) => brand.name && textNames(page.text, brand));
}

/**
 * Reads the pages a check cites most (your own left out), at most `limit`
 * new ones, after removing those older than a month. For `check`, the
 * daily run and `answerkit gaps`.
 */
export async function readCheckPages(
  workspace: string,
  check: { records: CheckRecords; ownDomains: string[] },
  options: { limit?: number; fetcher?: Fetcher; now?: () => Date; gapMs?: number; log?: (line: string) => void } = {},
) {
  const now = options.now ?? (() => new Date());
  pruneCited(workspace, now());
  const urls = pagesToRead(check.records, check.ownDomains).map((page) => page.url);
  return readCitedPages({ workspace, urls, limit: options.limit, fetcher: options.fetcher, now, gapMs: options.gapMs, log: options.log });
}
