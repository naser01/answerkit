import { googleJson, SCOPES } from "../google/auth.ts";

/**
 * Google Search for the check: clicks, impressions and position, in total
 * and by page and query, from the site's Search Console property through
 * searchAnalytics.query
 * (developers.google.com/webmaster-tools/v1/searchanalytics/query).
 *
 * Free, and optional: it needs a Google service account added to the
 * property as a user. As of late 2026 the API doesn't include the AI
 * Overviews and AI Mode figures that Search Console shows in its own
 * reports, so these are ordinary web results. Search data arrives two to
 * three days late, so the 28 days end three days before the check.
 */

export type SearchRow = { key: string; clicks: number; impressions: number; ctr: number; position: number };

export type SearchConsoleData = {
  property: string;
  fetchedAt: string;
  range: { start: string; end: string };
  totals: Omit<SearchRow, "key">;
  pages: SearchRow[];
  queries: SearchRow[];
  /** Which page was shown for which search (checks from before December 2026 don't have it). */
  pairs?: { query: string; page: string; clicks: number; impressions: number; position: number }[];
};

type ApiResponse = { rows?: { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number }[] };
export type SearchPost = (url: string, body: unknown) => Promise<ApiResponse>;

export const SEARCH_DAYS = 28;
const DELAY_DAYS = 3;
const TOP_ROWS = 50;

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** The 28 days the check reports: ending three days before `now` (UTC). */
export function searchRange(now = new Date()) {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - DELAY_DAYS));
  const start = new Date(end.getTime() - (SEARCH_DAYS - 1) * 86_400_000);
  return { start: isoDay(start), end: isoDay(end) };
}

/** A Search Console property as Google names it: "sc-domain:example.com" or a URL prefix ending in "/". */
export function validProperty(property: string) {
  return /^sc-domain:[a-z0-9.-]+\.[a-z]{2,}$/i.test(property) || /^https?:\/\/[^\s/]+\/(\S*\/)?$/i.test(property);
}

const row = (item: NonNullable<ApiResponse["rows"]>[number]): SearchRow => ({
  key: item.keys?.[0] ?? "",
  clicks: item.clicks ?? 0,
  impressions: item.impressions ?? 0,
  ctr: item.ctr ?? 0,
  position: item.position ?? 0,
});

export async function fetchSearchConsole(property: string, options: { now?: Date; post?: SearchPost } = {}): Promise<SearchConsoleData> {
  const post: SearchPost = options.post ?? ((url, body) => googleJson<ApiResponse>(url, [SCOPES.searchConsole], body));
  const url = `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`;
  const range = searchRange(options.now);
  const query = (dimensions: string[]) =>
    post(url, {
      startDate: range.start,
      endDate: range.end,
      type: "web",
      ...(dimensions.length ? { dimensions, rowLimit: TOP_ROWS } : {}),
    });
  const [totals, pages, queries, both] = await Promise.all([query([]), query(["page"]), query(["query"]), query(["query", "page"])]);
  const total = totals.rows?.[0];
  return {
    property,
    fetchedAt: (options.now ?? new Date()).toISOString(),
    range,
    totals: { clicks: total?.clicks ?? 0, impressions: total?.impressions ?? 0, ctr: total?.ctr ?? 0, position: total?.position ?? 0 },
    pages: (pages.rows ?? []).map(row),
    queries: (queries.rows ?? []).map(row),
    pairs: (both.rows ?? [])
      .filter((item) => (item.keys ?? []).length >= 2)
      .map((item) => ({ query: item.keys![0], page: item.keys![1], clicks: item.clicks ?? 0, impressions: item.impressions ?? 0, position: item.position ?? 0 })),
  };
}
