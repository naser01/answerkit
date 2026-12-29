import { googleGet, googleJson, SCOPES } from "@answerkit/core";

/** Search Console properties our service account has been added to. */
export async function listSites() {
  const response = await googleGet<{ siteEntry?: { siteUrl?: string; permissionLevel?: string }[] }>(
    "https://searchconsole.googleapis.com/webmasters/v3/sites",
    [SCOPES.searchConsole],
  );
  return (response.siteEntry ?? []).map((site) => ({ siteUrl: site.siteUrl ?? "", permission: site.permissionLevel ?? "" }));
}
import { urlKey, type ArticleTarget } from "./targets.ts";

/**
 * Daily Google Search clicks and impressions per article, from the
 * client's Search Console, through searchAnalytics.query
 * (developers.google.com/webmaster-tools/v1/searchanalytics/query).
 *
 * As of late 2026 the API doesn't include the AI Overviews / AI Mode
 * figures that Search Console shows in its own reports, so these are
 * ordinary web search results only. Data arrives two to three days late;
 * dataState "all" includes the newest, still-changing days, which the
 * next sync overwrites.
 */

type GscResponse = { rows?: { keys?: string[]; clicks?: number; impressions?: number; position?: number }[] };

export type GscDay = { clicks: number; impressions: number; positionSum: number };
export type GscTraffic = Map<string, Map<string, GscDay>>;

const escapeRe2 = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One case-insensitive pattern matching any of these articles' addresses. Exported for tests. */
export function pageExpression(articles: ArticleTarget[]) {
  const alternatives = articles.map(
    (article) => `${escapeRe2(article.host)}${article.pathKey === "/" ? "" : escapeRe2(article.pathKey)}`,
  );
  return `(?i)^https?://(www\\.)?(${alternatives.join("|")})/?$`;
}

/** Adds a response into the traffic map; position is kept as an impressions-weighted sum. Exported for tests. */
export function addSearchRows(traffic: GscTraffic, response: GscResponse, articles: ArticleTarget[]) {
  const byKey = new Map(articles.map((article) => [article.urlKey, article]));
  let matched = 0;
  for (const row of response.rows ?? []) {
    const [day, page] = row.keys ?? [];
    const article = page ? byKey.get(urlKey(page)) : undefined;
    if (!article || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? "")) continue;
    let days = traffic.get(article.id);
    if (!days) traffic.set(article.id, (days = new Map()));
    const entry = days.get(day) ?? { clicks: 0, impressions: 0, positionSum: 0 };
    const impressions = row.impressions ?? 0;
    entry.clicks += row.clicks ?? 0;
    entry.impressions += impressions;
    entry.positionSum += (row.position ?? 0) * impressions;
    days.set(day, entry);
    matched++;
  }
  return matched;
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

export async function fetchSearchConsole(siteUrl: string, articles: ArticleTarget[], days: number) {
  const url = `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const end = new Date();
  const start = new Date(end.getTime() - Math.max(0, days - 1) * 86_400_000);
  const traffic: GscTraffic = new Map();
  let matched = 0;

  // Keep each pattern short by asking about 15 articles at a time.
  for (let index = 0; index < articles.length; index += 15) {
    const chunk = articles.slice(index, index + 15);
    for (let startRow = 0; ; ) {
      const response = await googleJson<GscResponse>(url, [SCOPES.searchConsole], {
        startDate: isoDay(start),
        endDate: isoDay(end),
        dimensions: ["date", "page"],
        type: "web",
        dataState: "all",
        rowLimit: 25000,
        startRow,
        dimensionFilterGroups: [
          { groupType: "and", filters: [{ dimension: "page", operator: "includingRegex", expression: pageExpression(chunk) }] },
        ],
      });
      matched += addSearchRows(traffic, response, chunk);
      const count = response.rows?.length ?? 0;
      if (count < 25000) break;
      startRow += count;
    }
  }
  return { traffic, rows: matched };
}
