import { googleJson, SCOPES } from "../google/auth.ts";
import type { AuditFinding } from "./checks.ts";

/**
 * What Google Search Console adds to the audit (optional, free): whether
 * Google has indexed the key pages (URL Inspection API), pages losing
 * clicks (the last 28 days against the 28 before), and searches that show
 * the site but aren't clicked.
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

export type SearchAudit = {
  property: string;
  current: { start: string; end: string };
  previous: { start: string; end: string };
  inspections: { url: string; verdict: string; coverage: string; googleCanonical: string | null; lastCrawl: string | null }[];
  losingPages: { page: string; clicks: number; before: number }[];
  unclicked: { query: string; impressions: number; ctr: number; position: number }[];
};

const day = (date: Date) => date.toISOString().slice(0, 10);
const shift = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);
/** How many key pages to inspect: the API allows 2,000 a day per property; this stays well inside. */
const INSPECT_LIMIT = 15;

export async function searchAudit(property: string, pages: string[], options: { post?: SearchAuditPost; now?: Date } = {}): Promise<SearchAudit> {
  const post: SearchAuditPost = options.post ?? ((url, body) => googleJson(url, [SCOPES.searchConsole], body));
  const now = options.now ?? new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 3));
  const current = { start: day(shift(end, -27)), end: day(end) };
  const previous = { start: day(shift(end, -55)), end: day(shift(end, -28)) };
  const query = `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`;
  const rows = async (range: { start: string; end: string }, dimension: string) =>
    (((await post(query, { startDate: range.start, endDate: range.end, type: "web", dimensions: [dimension], rowLimit: 500 })) as { rows?: Row[] }).rows ?? []);

  const [pagesNow, pagesBefore, queries] = await Promise.all([rows(current, "page"), rows(previous, "page"), rows(current, "query")]);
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

  const inspections: SearchAudit["inspections"] = [];
  for (const url of pages.slice(0, INSPECT_LIMIT)) {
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
  return { property, current, previous, inspections, losingPages, unclicked };
}

export function searchFindings(search: SearchAudit): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const notIndexed = search.inspections.filter((item) => item.verdict !== "PASS");
  if (notIndexed.length) {
    findings.push({
      id: "not-indexed",
      severity: "high",
      scope: "pages",
      title: "Google hasn't indexed some key pages.",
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
  return findings;
}
