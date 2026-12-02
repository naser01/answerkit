import { googleJson, SCOPES } from "../google/auth.ts";
import { classifySession } from "./ai-referrers.ts";

/**
 * Optional add-on: Google Analytics 4. For the check, the 28 days to
 * yesterday: page views by page, and visits by the page they started on,
 * with the ones AI assistants sent (by session source, or Google's own
 * "AI Assistant" channel). Through the Data API's runReport
 * (developers.google.com/analytics/devguides/reporting/data/v1); free, with
 * the Google service account added to the property as a Viewer.
 *
 * AI visits are always undercounted: assistants that hide where a visit
 * came from (common in mobile apps) arrive as "direct".
 */

type GaReport = {
  rows?: { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] }[];
  totals?: { metricValues?: { value?: string }[] }[];
  rowCount?: number;
};
export type AnalyticsPost = (url: string, body: unknown) => Promise<GaReport>;

export type AnalyticsPage = { path: string; views: number; sessions: number; aiSessions: number; aiSources: Record<string, number> };
export type AnalyticsData = {
  property: string;
  fetchedAt: string;
  range: { start: string; end: string };
  totals: { views: number; sessions: number; aiSessions: number; aiSources: Record<string, number> };
  pages: AnalyticsPage[];
};

export const ANALYTICS_DAYS = 28;
const TOP_PAGES = 50;
const ROW_LIMIT = 10_000;

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** The 28 days to yesterday (UTC): today's numbers are still coming in. */
export function analyticsRange(now = new Date()) {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  const start = new Date(end.getTime() - (ANALYTICS_DAYS - 1) * 86_400_000);
  return { start: isoDay(start), end: isoDay(end) };
}

/** A page path in one form: "/blog/x", "/" for the home page; GA counts "/x" and "/x/" apart. */
export function pagePath(path: string) {
  const clean = path.trim().split("#")[0].split("?")[0].toLowerCase().replace(/\/{2,}/g, "/").replace(/\/$/, "");
  return clean.startsWith("/") ? clean : `/${clean}`;
}

const number = (value: string | undefined) => Number(value ?? 0) || 0;

/** Turns the two reports into the check's numbers. Exported for tests. */
export function analyticsFrom(views: GaReport, visits: GaReport, property: string, range: { start: string; end: string }, now = new Date()): AnalyticsData {
  const pages = new Map<string, AnalyticsPage>();
  const page = (path: string) => {
    const key = pagePath(path);
    let entry = pages.get(key);
    if (!entry) pages.set(key, (entry = { path: key, views: 0, sessions: 0, aiSessions: 0, aiSources: {} }));
    return entry;
  };
  for (const row of views.rows ?? []) {
    const [path] = (row.dimensionValues ?? []).map((value) => value.value ?? "");
    if (path && path !== "(not set)") page(path).views += number(row.metricValues?.[0]?.value);
  }
  const totals = { views: 0, sessions: 0, aiSessions: 0, aiSources: {} as Record<string, number> };
  for (const row of visits.rows ?? []) {
    const [landing, source, channel] = (row.dimensionValues ?? []).map((value) => value.value ?? "");
    const sessions = number(row.metricValues?.[0]?.value);
    const assistant = classifySession(source, channel);
    const entry = landing && landing !== "(not set)" ? page(landing) : null;
    if (entry) entry.sessions += sessions;
    if (!assistant) continue;
    totals.aiSessions += sessions;
    totals.aiSources[assistant] = (totals.aiSources[assistant] ?? 0) + sessions;
    if (entry) {
      entry.aiSessions += sessions;
      entry.aiSources[assistant] = (entry.aiSources[assistant] ?? 0) + sessions;
    }
  }
  // Totals for every page, not just the rows returned.
  totals.views = number(views.totals?.[0]?.metricValues?.[0]?.value) || [...pages.values()].reduce((sum, item) => sum + item.views, 0);
  totals.sessions = number(visits.totals?.[0]?.metricValues?.[0]?.value) || [...pages.values()].reduce((sum, item) => sum + item.sessions, 0);
  return {
    property,
    fetchedAt: now.toISOString(),
    range,
    totals,
    pages: [...pages.values()].sort((a, b) => b.aiSessions - a.aiSessions || b.views - a.views || a.path.localeCompare(b.path)).slice(0, TOP_PAGES),
  };
}

export async function fetchAnalytics(property: string, options: { now?: Date; post?: AnalyticsPost } = {}): Promise<AnalyticsData> {
  const now = options.now ?? new Date();
  const range = analyticsRange(now);
  const post: AnalyticsPost = options.post ?? ((url, body) => googleJson<GaReport>(url, [SCOPES.analytics], body));
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${property}:runReport`;
  const dateRanges = [{ startDate: range.start, endDate: range.end }];
  const [views, visits] = await Promise.all([
    post(url, {
      dateRanges,
      dimensions: [{ name: "pagePath" }],
      metrics: [{ name: "screenPageViews" }],
      metricAggregations: ["TOTAL"],
      orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
      limit: ROW_LIMIT,
    }),
    post(url, {
      dateRanges,
      dimensions: [{ name: "landingPage" }, { name: "sessionSource" }, { name: "sessionDefaultChannelGroup" }],
      metrics: [{ name: "sessions" }],
      metricAggregations: ["TOTAL"],
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit: ROW_LIMIT,
    }),
  ]);
  return analyticsFrom(views, visits, property, range, now);
}
