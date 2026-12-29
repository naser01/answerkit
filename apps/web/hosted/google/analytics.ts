import { classifySession, googleGet, googleJson, SCOPES } from "@answerkit/core";

/**
 * Google Analytics properties our service account can read, through the
 * Admin API's accountSummaries. That API must be enabled in the Google
 * Cloud project ("Google Analytics Admin API"); if it isn't, Google says
 * so and the caller shows that message.
 */
export async function listProperties() {
  const properties: { id: string; name: string; account: string }[] = [];
  let pageToken = "";
  do {
    const page = await googleGet<{
      accountSummaries?: { displayName?: string; propertySummaries?: { property?: string; displayName?: string }[] }[];
      nextPageToken?: string;
    }>(
      `https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`,
      [SCOPES.analytics],
    );
    for (const account of page.accountSummaries ?? []) {
      for (const property of account.propertySummaries ?? []) {
        properties.push({
          id: (property.property ?? "").replace("properties/", ""),
          name: property.displayName ?? "",
          account: account.displayName ?? "",
        });
      }
    }
    pageToken = page.nextPageToken ?? "";
  } while (pageToken);
  return properties;
}
import type { ArticleTarget } from "./targets.ts";
import { pathKey, urlKeyFromParts } from "./targets.ts";

/**
 * Daily views and AI-assistant visits per article, from the client's
 * Google Analytics 4 property, through the Data API's runReport
 * (developers.google.com/analytics/devguides/reporting/data/v1).
 *
 * Two reports:
 * - views: screenPageViews by date, hostName and pagePath
 * - visits: sessions by date, landingPage, sessionSource and
 *   sessionDefaultChannelGroup, i.e. visits that started on the article,
 *   which is how "AI sent someone to this article" shows up
 */

type GaReport = {
  rows?: { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] }[];
  rowCount?: number;
};

export type GaDay = { views: number; sessions: number; aiSessions: number; aiSources: Record<string, number> };
/** article id → day (YYYY-MM-DD) → numbers */
export type GaTraffic = Map<string, Map<string, GaDay>>;

const emptyDay = (): GaDay => ({ views: 0, sessions: 0, aiSessions: 0, aiSources: {} });

/** GA4 dates come as 20261128. */
export const gaDate = (value: string) => `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;

function dayFor(traffic: GaTraffic, articleId: string, day: string) {
  let days = traffic.get(articleId);
  if (!days) traffic.set(articleId, (days = new Map()));
  let entry = days.get(day);
  if (!entry) days.set(day, (entry = emptyDay()));
  return entry;
}

/** Adds a views report into the traffic map. Exported for tests. */
export function addViews(traffic: GaTraffic, report: GaReport, articles: ArticleTarget[]) {
  const byKey = new Map(articles.map((article) => [article.urlKey, article]));
  let matched = 0;
  for (const row of report.rows ?? []) {
    const [date, host, path] = (row.dimensionValues ?? []).map((value) => value.value ?? "");
    const article = byKey.get(urlKeyFromParts(host, path));
    if (!article || !/^\d{8}$/.test(date)) continue;
    dayFor(traffic, article.id, gaDate(date)).views += Number(row.metricValues?.[0]?.value ?? 0);
    matched++;
  }
  return matched;
}

/**
 * Adds a landing-page sessions report. Landing pages carry no host, so a
 * visit is matched to every tracked article with that path (in practice
 * one, since a property usually covers one site). Exported for tests.
 */
export function addSessions(traffic: GaTraffic, report: GaReport, articles: ArticleTarget[]) {
  const byPath = new Map<string, ArticleTarget[]>();
  for (const article of articles) byPath.set(article.pathKey, [...(byPath.get(article.pathKey) ?? []), article]);
  let matched = 0;
  for (const row of report.rows ?? []) {
    const [date, landingPage, source, channel] = (row.dimensionValues ?? []).map((value) => value.value ?? "");
    const targets = byPath.get(pathKey(landingPage));
    if (!targets || !/^\d{8}$/.test(date)) continue;
    const sessions = Number(row.metricValues?.[0]?.value ?? 0);
    const assistant = classifySession(source, channel);
    for (const article of targets) {
      const entry = dayFor(traffic, article.id, gaDate(date));
      entry.sessions += sessions;
      if (assistant) {
        entry.aiSessions += sessions;
        entry.aiSources[assistant] = (entry.aiSources[assistant] ?? 0) + sessions;
      }
    }
    matched++;
  }
  return matched;
}

async function runReport(propertyId: string, body: Record<string, unknown>): Promise<GaReport> {
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;
  const rows: NonNullable<GaReport["rows"]> = [];
  for (;;) {
    const page = await googleJson<GaReport>(url, [SCOPES.analytics], { ...body, limit: 100000, offset: rows.length });
    rows.push(...(page.rows ?? []));
    if (!page.rows?.length || !page.rowCount || rows.length >= page.rowCount) return { rows, rowCount: rows.length };
  }
}

/** Both spellings of each path, since GA records "/blog/x" and "/blog/x/" separately. */
function pathValues(articles: ArticleTarget[]) {
  const values = new Set<string>();
  for (const article of articles) {
    values.add(article.pathKey);
    if (article.pathKey !== "/") values.add(`${article.pathKey}/`);
  }
  return [...values];
}

export async function fetchAnalytics(propertyId: string, articles: ArticleTarget[], days: number) {
  const dateRanges = [{ startDate: `${Math.max(0, days - 1)}daysAgo`, endDate: "today" }];
  const values = pathValues(articles);
  const [views, visits] = await Promise.all([
    runReport(propertyId, {
      dateRanges,
      dimensions: [{ name: "date" }, { name: "hostName" }, { name: "pagePath" }],
      metrics: [{ name: "screenPageViews" }],
      dimensionFilter: { filter: { fieldName: "pagePath", inListFilter: { values, caseSensitive: false } } },
    }),
    runReport(propertyId, {
      dateRanges,
      dimensions: [{ name: "date" }, { name: "landingPage" }, { name: "sessionSource" }, { name: "sessionDefaultChannelGroup" }],
      metrics: [{ name: "sessions" }],
      dimensionFilter: { filter: { fieldName: "landingPage", inListFilter: { values, caseSensitive: false } } },
    }),
  ]);
  const traffic: GaTraffic = new Map();
  const matched = addViews(traffic, views, articles) + addSessions(traffic, visits, articles);
  return { traffic, rows: matched };
}
