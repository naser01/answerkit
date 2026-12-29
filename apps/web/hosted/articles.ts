import { fetchPage, loadServiceAccount, normaliseWebsite, readablePage } from "@answerkit/core";
import type { Sql } from "./lib/db.ts";
import { fetchAnalytics, type GaTraffic } from "./google/analytics.ts";
import { fetchSearchConsole, type GscTraffic } from "./google/search-console.ts";
import { articleTarget, urlKey, type ArticleTarget } from "./google/targets.ts";

/* ---------------------------------------------------------------
   Articles we track for a client: register them, then sync daily
   numbers from the client's Google Analytics and Search Console
   (signed in with the kit's Google code, as our service account).
   Citations in AI answers need no sync: they're matched straight
   from the answers in the brand's workspace (see portal-data.ts).
   --------------------------------------------------------------- */

export { urlKey };

/** Registers an article (or updates its title and questions). Returns its id. */
export async function addArticle(
  sql: Sql,
  input: {
    organizationId: string;
    url: string;
    title?: string | null;
    publishedOn?: string | null;
    /** The questions it should help win: the kit's ids with their wording. */
    targets?: { id: string; text: string }[];
    /** Read the page's title when none is given (default). Pass false inside a transaction. */
    fetchTitle?: boolean;
  },
) {
  const url = normaliseWebsite(input.url).toString();
  let title = input.title?.trim() || null;
  if (!title && input.fetchTitle !== false) {
    try {
      title = readablePage((await fetchPage(url)).html).title || null;
    } catch {
      // No title is fine; the portal shows the address instead.
    }
  }
  const [article] = await sql`
    insert into articles (organization_id, url, url_key, title, published_on)
    values (${input.organizationId}, ${url}, ${urlKey(url)}, ${title}, ${input.publishedOn ?? null})
    on conflict (organization_id, url_key) do update
      set title = coalesce(excluded.title, articles.title),
          published_on = coalesce(excluded.published_on, articles.published_on),
          status = case when articles.status = 'retired' then 'published' else articles.status end
    returning id, url, title`;
  if (input.targets?.length) {
    await sql`
      insert into article_targets (article_id, question_id, question_text)
      select ${article.id}, unnest(${input.targets.map((target) => target.id)}::text[]), unnest(${input.targets.map((target) => target.text)}::text[])
      on conflict do nothing`;
  }
  return article as { id: string; url: string; title: string | null };
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** Every day in the window, oldest first, so days with no traffic are stored as zero (measured), not left blank. */
export function windowDays(days: number) {
  const today = Date.now();
  return Array.from({ length: days }, (_, index) => isoDay(new Date(today - (days - 1 - index) * 86_400_000)));
}

/** All days to write: the window plus any day Google reported (its time zone can differ from UTC by a day). */
function daysFor(traffic: Map<string, Map<string, unknown>>, articleId: string, window: string[]) {
  return [...new Set([...window, ...(traffic.get(articleId)?.keys() ?? [])])].sort();
}

/** Writes Analytics numbers for the window. Exported for tests. */
export async function saveAnalytics(sql: Sql, articles: ArticleTarget[], traffic: GaTraffic, window: string[]) {
  const rows = articles.flatMap((article) =>
    daysFor(traffic, article.id, window).map((day) => {
      const entry = traffic.get(article.id)?.get(day);
      return {
        article_id: article.id,
        day,
        views: entry?.views ?? 0,
        sessions: entry?.sessions ?? 0,
        ai_sessions: entry?.aiSessions ?? 0,
        ai_sources: entry && Object.keys(entry.aiSources).length ? entry.aiSources : null,
      };
    }),
  );
  if (!rows.length) return;
  await sql`
    insert into article_daily (article_id, day, views, sessions, ai_sessions, ai_sources, ga4_synced_at)
    select r.article_id, r.day, r.views, r.sessions, r.ai_sessions, r.ai_sources, now()
    from jsonb_to_recordset(${sql.json(rows as never)}) as r(
      article_id uuid, day date, views int, sessions int, ai_sessions int, ai_sources jsonb)
    on conflict (article_id, day) do update set
      views = excluded.views, sessions = excluded.sessions, ai_sessions = excluded.ai_sessions,
      ai_sources = excluded.ai_sources, ga4_synced_at = excluded.ga4_synced_at`;
}

/** Writes Search Console numbers for the window. Exported for tests. */
export async function saveSearch(sql: Sql, articles: ArticleTarget[], traffic: GscTraffic, window: string[]) {
  const rows = articles.flatMap((article) =>
    daysFor(traffic, article.id, window).map((day) => {
      const entry = traffic.get(article.id)?.get(day);
      return {
        article_id: article.id,
        day,
        gsc_clicks: entry?.clicks ?? 0,
        gsc_impressions: entry?.impressions ?? 0,
        gsc_position: entry && entry.impressions ? Math.round((entry.positionSum / entry.impressions) * 100) / 100 : null,
      };
    }),
  );
  if (!rows.length) return;
  await sql`
    insert into article_daily (article_id, day, gsc_clicks, gsc_impressions, gsc_position, gsc_synced_at)
    select r.article_id, r.day, r.gsc_clicks, r.gsc_impressions, r.gsc_position, now()
    from jsonb_to_recordset(${sql.json(rows as never)}) as r(
      article_id uuid, day date, gsc_clicks int, gsc_impressions int, gsc_position numeric)
    on conflict (article_id, day) do update set
      gsc_clicks = excluded.gsc_clicks, gsc_impressions = excluded.gsc_impressions,
      gsc_position = excluded.gsc_position, gsc_synced_at = excluded.gsc_synced_at`;
}

export type SourceResult = { status: "ok" | "error" | "skipped"; at: string; rows?: number; error?: string };

/** Plain-language fixes for the errors a new client connection usually hits. */
function explain(error: unknown, source: "ga4" | "gsc") {
  const message = error instanceof Error ? error.message : String(error);
  const status = (error as { status?: number }).status;
  const robot = loadServiceAccount()?.client_email ?? "our service account";
  if (status === 403) {
    return source === "ga4"
      ? `No access. In Google Analytics, add ${robot} as a Viewer on this property (Admin → Property access management). ${message}`
      : `No access. In Search Console, add ${robot} as a Restricted user on this property (Settings → Users and permissions). ${message}`;
  }
  return message;
}

/**
 * Pulls the last `days` days for every tracked article of one organization
 * and rewrites those days. Safe to repeat: nothing is ever added twice.
 */
export async function syncOrganization(sql: Sql, organizationId: string, options: { days?: number; log?: (line: string) => void } = {}) {
  const days = options.days ?? 30;
  const [connection] = await sql`select ga4_property_id, gsc_site_url from analytics_connections where organization_id = ${organizationId}`;
  const articles = (
    await sql`select id, url_key from articles where organization_id = ${organizationId} and status <> 'retired'`
  ).map((row) => articleTarget(row as { id: string; url_key: string }));
  const window = windowDays(days);
  const at = new Date().toISOString();
  const result: { ga4: SourceResult; gsc: SourceResult } = {
    ga4: { status: "skipped", at },
    gsc: { status: "skipped", at },
  };
  if (!articles.length) {
    options.log?.("no articles to sync");
    return result;
  }

  if (connection?.ga4_property_id) {
    try {
      const { traffic, rows } = await fetchAnalytics(connection.ga4_property_id, articles, days);
      await saveAnalytics(sql, articles, traffic, window);
      result.ga4 = { status: "ok", at, rows };
      options.log?.(`Google Analytics: ${rows} matching rows for ${articles.length} articles`);
    } catch (error) {
      result.ga4 = { status: "error", at, error: explain(error, "ga4") };
      options.log?.(`Google Analytics failed: ${result.ga4.error}`);
    }
  }
  if (connection?.gsc_site_url) {
    try {
      const { traffic, rows } = await fetchSearchConsole(connection.gsc_site_url, articles, days);
      await saveSearch(sql, articles, traffic, window);
      result.gsc = { status: "ok", at, rows };
      options.log?.(`Search Console: ${rows} matching rows for ${articles.length} articles`);
    } catch (error) {
      result.gsc = { status: "error", at, error: explain(error, "gsc") };
      options.log?.(`Search Console failed: ${result.gsc.error}`);
    }
  }

  if (connection) {
    const recorded = Object.fromEntries(Object.entries(result).filter(([, value]) => value.status !== "skipped"));
    await sql`
      update analytics_connections
      set last_sync = last_sync || ${sql.json(recorded as never)}, updated_at = now()
      where organization_id = ${organizationId}`;
  }
  return result;
}
