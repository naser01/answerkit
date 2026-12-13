import { googleJson, SCOPES } from "../google/auth.ts";
import type { AuditFinding } from "./checks.ts";

/**
 * What Google Search Console adds to the audit (optional, free): every
 * page's clicks, impressions and position (the last 28 days against the
 * 28 before) and its top searches, which order the fix list; whether
 * Google has indexed the pages that matter most and new ones (URL
 * Inspection API, within its daily allowance); pages losing clicks; and
 * searches that show the site but aren't clicked.
 * developers.google.com/webmaster-tools/v1/urlInspection.index/inspect
 * developers.google.com/webmaster-tools/v1/searchanalytics/query
 */

export type SearchAuditPost = (url: string, body: unknown) => Promise<unknown>;

type Row = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };
type Inspection = {
  inspectionResult?: {
    indexStatusResult?: {
      verdict?: string;
      coverageState?: string;
      robotsTxtState?: string;
      indexingState?: string;
      pageFetchState?: string;
      googleCanonical?: string;
      userCanonical?: string;
      lastCrawlTime?: string;
    };
  };
};

export type SearchPage = {
  url: string;
  clicks: number;
  impressions: number;
  position: number | null;
  clicksBefore: number;
  impressionsBefore: number;
  /** Its top searches by impressions (up to three). */
  queries: { query: string; clicks: number; impressions: number; position: number }[];
};

export type SearchAudit = {
  property: string;
  current: { start: string; end: string };
  previous: { start: string; end: string };
  inspections: { url: string; verdict: string; coverage: string; googleCanonical: string | null; lastCrawl: string | null }[];
  losingPages: { page: string; clicks: number; before: number }[];
  unclicked: { query: string; impressions: number; ctr: number; position: number }[];
  /** Every page Search Console has numbers for (older audits have none). */
  pages: SearchPage[];
  /** Searches for which two or more of the site's pages each get a real share of the showings (older audits have none). */
  competing?: { query: string; pages: { url: string; clicks: number; impressions: number; position: number }[] }[];
};

const day = (date: Date) => date.toISOString().slice(0, 10);
const shift = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);
/** How many pages to inspect in one audit: the API allows 2,000 a day per property; this stays well inside. */
export const INSPECT_LIMIT = 50;
const ROWS = 5000;

/**
 * `pages`: the addresses to inspect first (new pages, then key pages);
 * `others`: the rest of the crawl, inspected next in order of how often
 * Google showed them, up to INSPECT_LIMIT in all.
 */
export async function searchAudit(property: string, pages: string[], options: { post?: SearchAuditPost; now?: Date; others?: string[] } = {}): Promise<SearchAudit> {
  const post: SearchAuditPost = options.post ?? ((url, body) => googleJson(url, [SCOPES.searchConsole], body));
  const now = options.now ?? new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 3));
  const current = { start: day(shift(end, -27)), end: day(end) };
  const previous = { start: day(shift(end, -55)), end: day(shift(end, -28)) };
  const query = `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`;
  const rows = async (range: { start: string; end: string }, dimensions: string[], rowLimit: number) =>
    (((await post(query, { startDate: range.start, endDate: range.end, type: "web", dimensions, rowLimit })) as { rows?: Row[] }).rows ?? []);

  const [pagesNow, pagesBefore, queries, pageQueries] = await Promise.all([
    rows(current, ["page"], ROWS),
    rows(previous, ["page"], ROWS),
    rows(current, ["query"], 500),
    rows(current, ["page", "query"], ROWS),
  ]);
  const before = new Map(pagesBefore.map((row) => [row.keys?.[0] ?? "", row.clicks ?? 0]));
  const nowClicks = new Map(pagesNow.map((row) => [row.keys?.[0] ?? "", row.clicks ?? 0]));
  const losingPages = [...before.entries()]
    .map(([page, clicks]) => ({ page, clicks: nowClicks.get(page) ?? 0, before: clicks }))
    .filter((row) => row.before >= 10 && row.before - row.clicks >= 10 && row.clicks <= row.before * 0.7)
    .sort((a, b) => b.before - b.clicks - (a.before - a.clicks));
  const unclicked = queries
    .filter((row) => (row.impressions ?? 0) >= 100 && (row.ctr ?? 0) < 0.01 && (row.position ?? 99) <= 10)
    .map((row) => ({ query: row.keys?.[0] ?? "", impressions: row.impressions ?? 0, ctr: row.ctr ?? 0, position: row.position ?? 0 }))
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 20);

  // Every page with numbers, joined with its numbers before and its top searches.
  const byPage = new Map<string, SearchPage>();
  const entry = (url: string) => {
    let page = byPage.get(url);
    if (!page) byPage.set(url, (page = { url, clicks: 0, impressions: 0, position: null, clicksBefore: 0, impressionsBefore: 0, queries: [] }));
    return page;
  };
  for (const row of pagesNow) Object.assign(entry(row.keys?.[0] ?? ""), { clicks: row.clicks ?? 0, impressions: row.impressions ?? 0, position: row.position ?? null });
  for (const row of pagesBefore) Object.assign(entry(row.keys?.[0] ?? ""), { clicksBefore: row.clicks ?? 0, impressionsBefore: row.impressions ?? 0 });
  for (const row of pageQueries) {
    const page = byPage.get(row.keys?.[0] ?? "");
    if (page) page.queries.push({ query: row.keys?.[1] ?? "", clicks: row.clicks ?? 0, impressions: row.impressions ?? 0, position: row.position ?? 0 });
  }
  for (const page of byPage.values()) page.queries = page.queries.sort((a, b) => b.impressions - a.impressions).slice(0, 3);

  // Two pages for one search: each shown at least 20 times and for at least 15% of it, within the first three pages
  // of results. The home page is left out (it shows for the brand's own name beside every other page).
  const byQuery = new Map<string, { url: string; clicks: number; impressions: number; position: number }[]>();
  for (const row of pageQueries) {
    const [url, query] = row.keys ?? [];
    if (!url || !query) continue;
    byQuery.set(query, [...(byQuery.get(query) ?? []), { url, clicks: row.clicks ?? 0, impressions: row.impressions ?? 0, position: row.position ?? 99 }]);
  }
  const isHome = (url: string) => {
    try {
      return new URL(url).pathname === "/";
    } catch {
      return false;
    }
  };
  const competing = [...byQuery.entries()]
    .map(([query, rows]) => {
      const total = rows.reduce((sum, row) => sum + row.impressions, 0);
      const strong = rows.filter((row) => row.impressions >= 20 && row.impressions >= total * 0.15 && row.position <= 30).sort((a, b) => b.impressions - a.impressions);
      return { query, total, pages: strong };
    })
    .filter((entry) => entry.pages.length >= 2 && !entry.pages.some((row) => isHome(row.url)))
    .sort((a, b) => b.total - a.total)
    .slice(0, 20)
    .map(({ query, pages }) => ({ query, pages }));
  const searchPages = [...byPage.values()].filter((page) => page.url).sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks);

  // Inspect the pages asked for first, then the rest by how often Google showed them.
  const shownTimes = new Map(searchPages.map((page) => [page.url.replace(/\/$/, ""), page.impressions]));
  const shown = (url: string) => shownTimes.get(url.replace(/\/$/, "")) ?? 0;
  const toInspect = [...new Set([...pages, ...[...(options.others ?? [])].sort((a, b) => shown(b) - shown(a))])].slice(0, INSPECT_LIMIT);
  const inspections: SearchAudit["inspections"] = [];
  for (const url of toInspect) {
    const result = (await post("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", { inspectionUrl: url, siteUrl: property, languageCode: "en" })) as Inspection;
    const status = result.inspectionResult?.indexStatusResult ?? {};
    inspections.push({
      url,
      verdict: status.verdict ?? "VERDICT_UNSPECIFIED",
      coverage: status.coverageState ?? "unknown",
      googleCanonical: status.googleCanonical ?? null,
      lastCrawl: status.lastCrawlTime ?? null,
    });
  }
  return { property, current, previous, inspections, losingPages, unclicked, pages: searchPages, competing };
}

export function searchFindings(search: SearchAudit): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const notIndexed = search.inspections.filter((item) => item.verdict !== "PASS");
  if (notIndexed.length) {
    findings.push({
      id: "not-indexed",
      severity: "high",
      scope: "pages",
      title: "Google hasn't indexed some of the site's pages.",
      why: "A page that isn't in Google's index can't appear in Google Search or in AI answers built on it.",
      fix: "Fix what Search Console's URL Inspection reports for each page, then ask it to index the page again.",
      pages: notIndexed.map((item) => ({ url: item.url, detail: item.coverage })),
    });
  }
  const canonicalElsewhere = search.inspections.filter((item) => item.verdict === "PASS" && item.googleCanonical && item.googleCanonical !== item.url);
  if (canonicalElsewhere.length) {
    findings.push({
      id: "google-chose-other-canonical",
      severity: "medium",
      scope: "pages",
      title: "Google indexes another address instead of some key pages.",
      why: "Google decided another page is the main version, so this page's content may not be shown as you intended.",
      fix: "Check why the pages look like duplicates; make each one distinct, or point its canonical link where Google already looks.",
      pages: canonicalElsewhere.map((item) => ({ url: item.url, detail: `Google uses ${item.googleCanonical}` })),
    });
  }
  if (search.losingPages.length) {
    findings.push({
      id: "losing-clicks",
      severity: "medium",
      scope: "pages",
      title: "Pages getting far fewer clicks from Google than the month before.",
      why: `Compared ${search.current.start} to ${search.current.end} with the 28 days before.`,
      fix: "Check each page still answers its searches well and is current; see in Search Console which searches it lost.",
      pages: search.losingPages.map((row) => ({ url: row.page, detail: `${row.before} → ${row.clicks} clicks` })),
    });
  }
  if (search.unclicked.length) {
    findings.push({
      id: "shown-not-clicked",
      severity: "low",
      scope: "site",
      title: "Searches where you show on the first page but are rarely clicked.",
      why: "You're already visible for these; a clearer title and description can turn that into visits.",
      fix: "Rewrite the title and meta description of the page that shows for each search so it plainly answers it.",
      pages: search.unclicked.map((row) => ({
        url: `"${row.query}"`,
        detail: `${row.impressions} impressions, ${(row.ctr * 100).toFixed(1)}% clicked, position ${row.position.toFixed(1)}`,
      })),
    });
  }
  if (search.competing?.length) {
    const notes = new Map<string, string[]>();
    const short = (url: string) => {
      try {
        return new URL(url).pathname;
      } catch {
        return url;
      }
    };
    for (const entry of search.competing) {
      for (const page of entry.pages) {
        const others = entry.pages.filter((other) => other !== page).map((other) => `${short(other.url)} (position ${other.position.toFixed(1)})`);
        notes.set(page.url, [...(notes.get(page.url) ?? []), `"${entry.query}" at position ${page.position.toFixed(1)}, against ${others.join(", ")}`]);
      }
    }
    findings.push({
      id: "competing-pages",
      severity: "low",
      scope: "pages",
      title: "Two or more of your pages compete for the same searches.",
      why: "Google shows one of your pages per search and the choice swings between them, so neither does as well as one clear page would.",
      fix: "Decide which page should answer each search. Point the other one at it with a link (or merge the two, or give it a canonical to the chosen page), and make the chosen page answer the search fully.",
      pages: [...notes.entries()].map(([url, lines]) => ({ url, detail: `${lines.slice(0, 2).join("; ")}${lines.length > 2 ? `; and ${lines.length - 2} more searches` : ""}` })),
    });
  }
  return findings;
}
