/**
 * Optional add-on: Bing Webmaster Tools. For the check, the searches and
 * pages that brought the site clicks and impressions on Bing (which also
 * feeds Copilot and ChatGPT search) over the last 28 days, through the
 * Webmaster API's GetQueryStats and GetPageStats
 * (learn.microsoft.com/bingwebmaster). Free; needs the site verified in
 * Bing Webmaster Tools and an API key from its settings
 * (BING_WEBMASTER_API_KEY in .env).
 *
 * Bing reports in weekly rows, so the range is the rows dated in the
 * 28 days before the check.
 */

export type BingRow = { key: string; clicks: number; impressions: number; position: number };
export type BingData = {
  site: string;
  fetchedAt: string;
  range: { start: string; end: string };
  totals: { clicks: number; impressions: number };
  queries: BingRow[];
  pages: BingRow[];
};

type ApiRow = { Query?: string; Clicks?: number; Impressions?: number; AvgImpressionPosition?: number; Date?: string };

export class BingError extends Error {}

export const BING_DAYS = 28;
const TOP_ROWS = 50;
const API = "https://ssl.bing.com/webmaster/api.svc/json";

/** Bing's dates look like "/Date(1764547200000-0800)/". */
export function bingDate(value: string | undefined) {
  const match = /\/Date\((-?\d+)/.exec(value ?? "");
  return match ? new Date(Number(match[1])) : null;
}

/** Sums the rows dated in the range, by query or page; position weighted by impressions. Exported for tests. */
export function bingRows(rows: ApiRow[], range: { start: string; end: string }) {
  const out = new Map<string, BingRow & { weighted: number }>();
  for (const row of rows) {
    const date = bingDate(row.Date);
    const day = date ? date.toISOString().slice(0, 10) : "";
    if (!row.Query || !day || day < range.start || day > range.end) continue;
    let entry = out.get(row.Query);
    if (!entry) out.set(row.Query, (entry = { key: row.Query, clicks: 0, impressions: 0, position: 0, weighted: 0 }));
    entry.clicks += row.Clicks ?? 0;
    entry.impressions += row.Impressions ?? 0;
    entry.weighted += (row.AvgImpressionPosition ?? 0) * (row.Impressions ?? 0);
  }
  return [...out.values()]
    .map(({ weighted, ...row }) => ({ ...row, position: row.impressions ? Number((weighted / row.impressions).toFixed(1)) : 0 }))
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || a.key.localeCompare(b.key));
}

export function bingRange(now = new Date()) {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = new Date(end.getTime() - (BING_DAYS - 1) * 86_400_000);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

async function call(method: string, site: string, key: string, fetcher: typeof fetch): Promise<ApiRow[]> {
  const response = await fetcher(`${API}/${method}?siteUrl=${encodeURIComponent(site)}&apikey=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(60_000) });
  const text = await response.text();
  let body: { d?: ApiRow[]; Message?: string; ErrorCode?: number } = {};
  try {
    body = JSON.parse(text);
  } catch {}
  if (!response.ok) {
    const message = body.Message ?? `HTTP ${response.status}`;
    throw new BingError(
      /api ?key|unauthori[sz]ed/i.test(message) || response.status === 401
        ? `Bing refused the API key (${message}). Make one in Bing Webmaster Tools > Settings > API access and put it in .env as BING_WEBMASTER_API_KEY.`
        : /not authori[sz]ed|site/i.test(message)
          ? `Bing says ${message}. Check that \`bing\` in answerkit.yaml is written exactly as the site is listed in Bing Webmaster Tools, and that it's verified there.`
          : `Bing Webmaster API: ${message}`,
    );
  }
  return body.d ?? [];
}

export async function fetchBing(site: string, key: string, options: { now?: Date; fetcher?: typeof fetch } = {}): Promise<BingData> {
  const now = options.now ?? new Date();
  const fetcher = options.fetcher ?? fetch;
  const range = bingRange(now);
  const [queries, pages] = await Promise.all([call("GetQueryStats", site, key, fetcher), call("GetPageStats", site, key, fetcher)]);
  const queryRows = bingRows(queries, range);
  return {
    site,
    fetchedAt: now.toISOString(),
    range,
    totals: { clicks: queryRows.reduce((sum, row) => sum + row.clicks, 0), impressions: queryRows.reduce((sum, row) => sum + row.impressions, 0) },
    queries: queryRows.slice(0, TOP_ROWS),
    pages: bingRows(pages, range).slice(0, TOP_ROWS),
  };
}
