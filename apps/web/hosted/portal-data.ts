import {
  countedRows,
  FileCheckStore,
  loadWorkspace,
  monthSpending,
  nameKey,
  questionIdOf,
  surfaceOf,
  type TrendPoint,
} from "@answerkit/core";
import type { Sql } from "./lib/db.ts";
import { checkList, checkReport, type WorkspaceSummary } from "./reports.ts";
import { reportIndex } from "./report-cache.ts";
import { hasWorkspace, workspaceDir } from "./workspaces.ts";

/* ---------------------------------------------------------------
   What the portal shows, read from each brand's workspace.

   Every function takes a transaction scoped to the signed-in user (see
   asViewer), and starts by asking the database for the brand: row
   level security decides whether it exists for them, exactly as
   before. Only then is the brand's workspace read, from the id the
   database returned, never from anything the browser sent. A brand
   the user can't see is simply not found, and its workspace never
   opened.
   --------------------------------------------------------------- */

export type OrgKind = "agency" | "client" | "prospect";

export type OrgListItem = {
  id: string;
  slug: string;
  name: string;
  kind: OrgKind;
  website: string | null;
  lastCheckAt: Date | null;
  /** The report's lead figure for its usual period (the kit's numbers, saved after each run): answers counted, those naming the brand. */
  answers: number;
  named: number;
  days: number | null;
  /** The figure as the report shows it (34%), and its change on the period before (the brand table's). */
  value: string | null;
  moved: { change: number; margin: number; clear: boolean } | null;
  /** New since the previous check (the kit's alerts). */
  alerts: number;
  /** Drafts waiting for the client's review, as last saved. */
  waiting: number;
  plan: string | null;
  paused: boolean;
  setupDone: boolean;
  lastRunAt: Date | null;
};

/** One check on the trend line (`at` is an ISO date). */
export type RunPoint = TrendPoint;

export type ViewerAccess = { agencyRole: string | null; memberships: { organizationId: string; role: string }[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type OrgRow = { id: string; slug: string; name: string; kind: OrgKind; website: string | null };

/** The brand, if this user may read it (row level security), and its workspace folder. */
async function visibleOrg(sql: Sql, slug: string) {
  const [org] = await sql<OrgRow[]>`select id, slug, name, kind, website from organizations where slug = ${slug}`;
  if (!org) return null;
  return { org, dir: workspaceDir(org.id) };
}

const ready = (organizationId: string) => hasWorkspace(organizationId);

/** The signed-in user's own roles (their rows are the only ones they can read, unless they're agency). */
export async function viewerAccess(sql: Sql, userId: string): Promise<ViewerAccess> {
  const [[agency], memberships] = await Promise.all([
    sql`select role from agency_members where user_id = ${userId}`,
    sql`select organization_id, role from organization_members where user_id = ${userId}`,
  ]);
  return {
    agencyRole: (agency?.role as string) ?? null,
    memberships: memberships.map((row) => ({ organizationId: row.organization_id, role: row.role })),
  };
}

/** Every organization the user can read, clients first, with its latest check (from the workspace's summary). */
export async function listOrganizations(sql: Sql): Promise<OrgListItem[]> {
  const rows = await sql`
    select o.id, o.slug, o.name, o.kind, o.website, w.summary, w.plan, w.status, w.setup_done_at, w.last_run_at
    from organizations o left join workspaces w on w.organization_id = o.id
    order by case o.kind when 'client' then 0 when 'agency' then 1 else 2 end, o.name`;
  return rows.map((row) => {
    const summary = (row.summary as WorkspaceSummary | null) ?? null;
    const period = summary?.period ?? null;
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      kind: row.kind,
      website: row.website,
      lastCheckAt: summary?.latest ? new Date(summary.latest.at) : null,
      answers: period?.answers ?? 0,
      named: period?.named ?? 0,
      days: period?.days ?? null,
      value: period?.value ?? null,
      moved: period?.moved ?? null,
      alerts: period?.alerts ?? 0,
      waiting: summary?.waiting ?? 0,
      plan: (row.plan as string | null) ?? null,
      paused: row.status === "paused",
      setupDone: Boolean(row.setup_done_at),
      lastRunAt: row.last_run_at ? new Date(row.last_run_at) : null,
    };
  });
}

/* ---------- Answers and the sources they cited, across a workspace's checks ---------- */

/** The same key the database's url_key() gives a URL: no scheme, www., query, fragment, repeated or trailing slash. */
export function urlKey(url: string) {
  return url
    .trim()
    .split("#")[0]
    .split("?")[0]
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\/(www\.)?/, "")
    .replace(/\/{2,}/g, "/")
    .replace(/\/$/, "");
}

type IndexedAnswer = {
  id: string;
  checkId: string;
  at: Date;
  startedAt: Date;
  questionId: string;
  question: string;
  questionIndex: number;
  surface: string;
  attempt: number;
  counted: boolean;
  named: boolean;
  citations: { url: string; key: string }[];
};

/** Every answer in the workspace's checks, with whether the report counts it. */
async function answerIndex(dir: string): Promise<IndexedAnswer[]> {
  const store = new FileCheckStore(dir);
  const out: IndexedAnswer[] = [];
  for (const id of await store.listChecks()) {
    const run = await store.loadCheck(id);
    if (!run) continue;
    const records = await store.records(id);
    const counted = new Map(countedRows(run, records).map((row) => [row.answer.job, row.extraction.named]));
    const seen = new Set<string>();
    const questions = new Map(run.questions.map((question, index) => [question.id, { question, index }]));
    for (const answer of records.answers) {
      if (seen.has(answer.job)) continue;
      seen.add(answer.job);
      const question = questions.get(answer.question);
      out.push({
        id: `${id}/${answer.job}`,
        checkId: id,
        at: new Date(run.finishedAt ?? run.createdAt),
        startedAt: new Date(run.createdAt),
        questionId: answer.question,
        question: question?.question.text ?? "",
        questionIndex: question?.index ?? 0,
        surface: answer.surface,
        attempt: answer.attempt,
        counted: counted.has(answer.job),
        named: counted.get(answer.job) ?? false,
        citations: answer.citations.map((citation) => ({ url: citation.url, key: urlKey(citation.url) })),
      });
    }
  }
  return out;
}

/* ---------- Articles ---------- */

/*
   Three kinds of number, labelled differently in the portal:
   - views and Google clicks: measured by the client's Google tools
   - AI visits: observed, and always an undercount
   - AI citations: observed in our own sampled checks (the workspace)
*/

export const ARTICLE_WINDOW_DAYS = 28;

export type SyncInfo = { status: "ok" | "error"; at: string; rows?: number; error?: string };

/** Which Google sources are connected, and how the last sync of each went. */
export type AnalyticsStatus = { ga4: boolean; gsc: boolean; lastSync: { ga4?: SyncInfo; gsc?: SyncInfo } };

/** One tracked article with its last 28 days. A null number means "not measured", not zero. */
export type ArticleSummary = {
  id: string;
  url: string;
  title: string | null;
  publishedOn: Date | null;
  views: number | null;
  aiVisits: number | null;
  googleClicks: number | null;
  citedAnswers: number;
  citedQuestions: number;
  lastCitedAt: Date | null;
};

function citationsOf(index: IndexedAnswer[], key: string) {
  return index.filter((answer) => answer.citations.some((citation) => citation.key === key));
}

export async function articleSummaries(sql: Sql, slug: string): Promise<ArticleSummary[]> {
  const found = await visibleOrg(sql, slug);
  if (!found) return [];
  return summariesFor(sql, found.org.id, found.dir);
}

/** The brand's tracked pages, by the id the database returned for the address (one query, and the checks' citations). */
export async function summariesFor(sql: Sql, organizationId: string, dir: string): Promise<ArticleSummary[]> {
  const found = { org: { id: organizationId }, dir };
  const rows = await sql`
    select ar.id, ar.url, ar.url_key, ar.title, ar.published_on,
           t.views, t.ai, t.clicks, t.ga_days, t.gsc_days
    from articles ar
    left join lateral (
      select sum(d.views)::int as views, sum(d.ai_sessions)::int as ai, sum(d.gsc_clicks)::int as clicks,
             count(d.ga4_synced_at)::int as ga_days, count(d.gsc_synced_at)::int as gsc_days
      from article_daily d
      where d.article_id = ar.id and d.day > current_date - ${ARTICLE_WINDOW_DAYS}::int
    ) t on true
    where ar.organization_id = ${found.org.id} and ar.status <> 'retired'
    order by ar.published_on desc nulls last, ar.created_at desc`;
  const index = rows.length && ready(found.org.id) ? await answerIndex(found.dir) : [];
  return rows.map((row) => {
    const cited = citationsOf(index, row.url_key);
    const last = cited.reduce<Date | null>((max, answer) => (!max || answer.at > max ? answer.at : max), null);
    return {
      id: row.id,
      url: row.url,
      title: row.title,
      publishedOn: row.published_on,
      views: row.ga_days ? (row.views ?? 0) : null,
      aiVisits: row.ga_days ? (row.ai ?? 0) : null,
      googleClicks: row.gsc_days ? (row.clicks ?? 0) : null,
      citedAnswers: cited.length,
      citedQuestions: new Set(cited.map((answer) => answer.questionId)).size,
      lastCitedAt: last,
    };
  });
}

export async function analyticsStatus(sql: Sql, slug: string): Promise<AnalyticsStatus> {
  const [row] = await sql`
    select c.ga4_property_id is not null as ga4, c.gsc_site_url is not null as gsc, c.last_sync
    from analytics_connections c join organizations o on o.id = c.organization_id and o.slug = ${slug}`;
  return { ga4: Boolean(row?.ga4), gsc: Boolean(row?.gsc), lastSync: (row?.last_sync as AnalyticsStatus["lastSync"] | undefined) ?? {} };
}

export type ArticleDay = {
  day: string;
  views: number | null;
  sessions: number | null;
  aiVisits: number | null;
  aiSources: Record<string, number> | null;
  clicks: number | null;
  impressions: number | null;
  position: number | null;
};

export type ArticleCitation = {
  answerId: string;
  at: Date;
  assistant: string;
  question: string;
  questionId: string;
  /** The article's place among the answer's sources (1 = first). */
  position: number;
  attempt: number;
};

export type ArticleDetail = {
  org: { id: string; slug: string; name: string };
  article: ArticleSummary;
  analytics: AnalyticsStatus;
  days: ArticleDay[];
  citations: ArticleCitation[];
  /** Answers in this brand's checks, for "cited in N of M answers". */
  totalAnswers: number;
  /** Questions the article is meant to help win, with the latest check's result. */
  targets: { id: string; text: string; named: number; total: number; cited: number }[];
};

/** One article's page. Null when the user can't see it or it doesn't exist. */
export async function loadArticle(sql: Sql, slug: string, articleId: string): Promise<ArticleDetail | null> {
  if (!UUID.test(articleId)) return null;
  const found = await visibleOrg(sql, slug);
  if (!found) return null;
  const { org, dir } = found;
  const [summaries, analytics, [row], days, targets] = await Promise.all([
    summariesFor(sql, org.id, dir),
    analyticsStatus(sql, slug),
    sql`select url_key from articles where id = ${articleId} and organization_id = ${org.id}`,
    sql`
      select d.day::text as day, d.views, d.sessions, d.ai_sessions, d.ai_sources, d.gsc_clicks, d.gsc_impressions,
             d.gsc_position::float as position, d.ga4_synced_at, d.gsc_synced_at
      from article_daily d join articles ar on ar.id = d.article_id and ar.organization_id = ${org.id}
      where d.article_id = ${articleId} and d.day > current_date - 90
      order by d.day`,
    sql`
      select t.question_id, t.question_text from article_targets t
      join articles ar on ar.id = t.article_id and ar.organization_id = ${org.id}
      where t.article_id = ${articleId} order by t.created_at, t.question_id`,
  ]);
  const article = summaries.find((item) => item.id === articleId);
  if (!row || !article) return null;

  const index = ready(org.id) ? await answerIndex(dir) : [];
  // Targets in the order of questions.yaml (the order the questions were added).
  const tracked = ready(org.id) ? loadWorkspace(dir).questions : [];
  const order = new Map(tracked.map((question, position) => [questionIdOf(question), position]));
  const wording = new Map(tracked.map((question) => [questionIdOf(question), question.text]));
  const place = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  targets.sort((a, b) => place(a.question_id) - place(b.question_id));
  // Newest check first, then in question order.
  const citations: ArticleCitation[] = citationsOf(index, row.url_key)
    .sort(
      (a, b) =>
        b.startedAt.getTime() - a.startedAt.getTime() ||
        a.questionIndex - b.questionIndex ||
        (a.surface < b.surface ? -1 : a.surface > b.surface ? 1 : 0) ||
        a.attempt - b.attempt,
    )
    .map((answer) => ({
      answerId: answer.id,
      at: answer.at,
      assistant: surfaceOf(answer.surface)?.assistant ?? answer.surface,
      question: answer.question,
      questionId: answer.questionId,
      position: answer.citations.findIndex((citation) => citation.key === row.url_key) + 1,
      attempt: answer.attempt,
    }));

  return {
    org: { id: org.id, slug: org.slug, name: org.name },
    article,
    analytics,
    days: days.map((day) => ({
      day: day.day,
      views: day.ga4_synced_at ? day.views : null,
      sessions: day.ga4_synced_at ? day.sessions : null,
      aiVisits: day.ga4_synced_at ? day.ai_sessions : null,
      aiSources: day.ai_sources,
      clicks: day.gsc_synced_at ? day.gsc_clicks : null,
      impressions: day.gsc_synced_at ? day.gsc_impressions : null,
      position: day.position,
    })),
    citations,
    totalAnswers: index.filter((answer) => answer.counted).length,
    targets: targets.map((target) => {
      // The latest check that asked this question.
      const asked = index.filter((answer) => answer.questionId === target.question_id);
      const latest = asked.reduce<string | null>((max, answer) => (!max || answer.checkId > max ? answer.checkId : max), null);
      const inLatest = asked.filter((answer) => answer.checkId === latest && answer.counted);
      return {
        id: target.question_id,
        text: wording.get(target.question_id) ?? target.question_text,
        named: inLatest.filter((answer) => answer.named).length,
        total: inLatest.length,
        cited: citations.filter((citation) => citation.questionId === target.question_id).length,
      };
    }),
  };
}

/* ---------- The agency's side ---------- */

export type OverviewRow = {
  id: string;
  slug: string;
  name: string;
  kind: string;
  lastAt: Date | null;
  /** The report's lead figure for its usual period, and its change on the period before (the kit's numbers). */
  answers: number;
  named: number;
  value: string | null;
  days: number | null;
  moved: { change: number; margin: number; clear: boolean } | null;
  alerts: number;
  articles: number;
  canManage: boolean;
};

/** Every brand the staff member can see, side by side, with the change on the period before (the report's). */
export async function adminOverview(sql: Sql): Promise<OverviewRow[]> {
  const rows = await sql`
    select o.id, o.slug, o.name, o.kind, w.summary,
           (select count(*)::int from articles ar where ar.organization_id = o.id and ar.status <> 'retired') as articles,
           public.can_manage_org(o.id) as can_manage
    from organizations o
    left join workspaces w on w.organization_id = o.id
    order by case o.kind when 'client' then 0 when 'agency' then 1 else 2 end, o.name`;
  return rows.map((row) => {
    const summary = (row.summary as WorkspaceSummary | null) ?? null;
    const period = summary?.period ?? null;
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      kind: row.kind,
      lastAt: summary?.latest ? new Date(summary.latest.at) : null,
      answers: period?.answers ?? 0,
      named: period?.named ?? 0,
      value: period?.value ?? null,
      days: period?.days ?? null,
      moved: period?.moved ?? null,
      alerts: period?.alerts ?? 0,
      articles: row.articles,
      canManage: row.can_manage,
    };
  });
}

/**
 * Question-by-brand mentions in a brand's latest check: for each tracked
 * question, the share of answers that recommended each brand.
 */
export async function mentionsMatrix(sql: Sql, slug: string) {
  const found = await visibleOrg(sql, slug);
  if (!found || !ready(found.org.id)) return null;
  const latest = (await reportIndex(found.dir)).trend.at(-1);
  const report = latest ? await checkReport(found.dir, latest.id) : null;
  if (!report) return null;
  const selfKey = nameKey(report.brand.name);

  const totals = new Map<string, { key: string; name: string; answers: number }>();
  for (const question of report.questions) {
    for (const answer of question.answers) {
      for (const name of new Set(answer.recommended)) {
        const key = nameKey(name);
        if (key === selfKey) continue;
        const entry = totals.get(key) ?? { key, name, answers: 0 };
        entry.answers += 1;
        totals.set(key, entry);
      }
    }
  }
  const columns = [
    { key: selfKey, name: report.brand.name, isSelf: true },
    ...[...totals.values()]
      .sort((a, b) => b.answers - a.answers)
      .slice(0, 7)
      .map((entry) => ({ key: entry.key, name: entry.name, isSelf: false })),
  ];
  const rows = report.questions.map((question) => ({
    id: question.id,
    text: question.text,
    total: question.total,
    cells: columns.map((column) => {
      const count = question.answers.filter((answer) =>
        column.isSelf ? answer.named : answer.recommended.some((name) => nameKey(name) === column.key),
      ).length;
      return { count, share: question.total ? count / question.total : 0 };
    }),
  }));
  return { brand: report.brand.name, at: report.finishedAt ?? report.createdAt, answers: report.totals.answers, columns, rows };
}
export type MentionsMatrix = NonNullable<Awaited<ReturnType<typeof mentionsMatrix>>>;

/* ---------- Brand settings ---------- */

export type BrandSettings = {
  org: { id: string; slug: string; name: string; kind: string; website: string | null };
  canManage: boolean;
  canWrite: boolean;
  /** `id` is the kit's id for the question's wording. */
  questions: { id: string; text: string; intent: string | null; active: boolean; answers: number }[];
  /** Your brand (id "self") first, then competitors (id: their name's key). */
  brands: { id: string; name: string; role: "self" | "competitor"; aliases: string[]; domains: string[]; mentions: number }[];
  articles: { id: string; url: string; title: string | null; status: string; publishedOn: Date | null; questions: number }[];
  connection: { ga4: string | null; gsc: string | null; lastSync: Record<string, { status: string; at: string; error?: string }> } | null;
  schedule: { cadence: string; surfaces: string[]; samples: number; budget: number; nextRunAt: Date | null };
  plan: string;
  /** A brand handed over to Managed (from which plan it keeps writing as), and a client's request for it. */
  handover: { managedFrom: string | null; managedSince: Date | null; requestedAt: Date | null };
  monthSpend: number;
  checks: { id: string; label: string; status: string; startedAt: Date; ok: number; total: number; cost: number }[];
};

/** Everything staff can change about one brand. Null when they can't see it. */
export async function brandSettings(sql: Sql, slug: string): Promise<BrandSettings | null> {
  const [[org], articles, [connection], [schedule], [workspace]] = await Promise.all([
    sql`
      select id, slug, name, kind, website, public.can_manage_org(id) as can_manage, public.can_write_content(id) as can_write
      from organizations where slug = ${slug}`,
    sql`
      select ar.id, ar.url, ar.title, ar.status, ar.published_on,
             (select count(*)::int from article_targets t where t.article_id = ar.id) as questions
      from articles ar join organizations o on o.id = ar.organization_id and o.slug = ${slug}
      order by case ar.status when 'retired' then 1 else 0 end, ar.created_at desc`,
    sql`
      select c.ga4_property_id, c.gsc_site_url, c.last_sync
      from analytics_connections c join organizations o on o.id = c.organization_id and o.slug = ${slug}`,
    sql`
      select s.cadence, s.surfaces, s.samples, s.monthly_budget_usd::float as budget, s.next_run_at
      from check_schedules s join organizations o on o.id = s.organization_id and o.slug = ${slug}`,
    sql`select w.plan, w.managed_from, w.managed_since, w.handover_requested_at from workspaces w join organizations o on o.id = w.organization_id and o.slug = ${slug}`,
  ]);
  if (!org) return null;
  const dir = workspaceDir(org.id);
  const exists = ready(org.id);
  const files = exists ? loadWorkspace(dir) : null;

  // How often each question was answered, and each brand found, across the workspace's checks.
  const answered = new Map<string, number>();
  const found = new Map<string, number>();
  if (exists) {
    const store = new FileCheckStore(dir);
    for (const id of await store.listChecks()) {
      const run = await store.loadCheck(id);
      if (!run) continue;
      const records = await store.records(id);
      const seen = new Set<string>();
      for (const answer of records.answers) {
        if (seen.has(answer.job)) continue;
        seen.add(answer.job);
        answered.set(answer.question, (answered.get(answer.question) ?? 0) + 1);
      }
      const seenExtractions = new Set<string>();
      for (const extraction of records.extractions) {
        if (seenExtractions.has(extraction.job)) continue;
        seenExtractions.add(extraction.job);
        for (const mention of extraction.mentions) {
          if (mention.brand) found.set(nameKey(mention.brand), (found.get(nameKey(mention.brand)) ?? 0) + 1);
        }
      }
    }
  }

  const profile = files?.profile;
  const brands: BrandSettings["brands"] = [
    ...(profile?.name
      ? [{ id: "self", name: profile.name, role: "self" as const, aliases: profile.aliases, domains: profile.domains, mentions: found.get(nameKey(profile.name)) ?? 0 }]
      : []),
    ...[...(files?.competitors ?? [])]
      .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
      .map((competitor) => ({
        id: nameKey(competitor.name),
        name: competitor.name,
        role: "competitor" as const,
        aliases: competitor.aliases,
        domains: competitor.domains,
        mentions: found.get(nameKey(competitor.name)) ?? 0,
      })),
  ];
  const questions = (files?.questions ?? [])
    .map((question, index) => ({ question, index }))
    .sort((a, b) => Number(a.question.paused) - Number(b.question.paused) || a.index - b.index)
    .map(({ question }) => ({
      id: questionIdOf(question),
      text: question.text,
      intent: question.intent,
      active: !question.paused,
      answers: answered.get(questionIdOf(question)) ?? 0,
    }));

  return {
    org: { id: org.id, slug: org.slug, name: org.name, kind: org.kind, website: org.website },
    canManage: Boolean(org.can_manage),
    canWrite: Boolean(org.can_write),
    questions,
    brands,
    articles: articles.map((row) => ({ id: row.id, url: row.url, title: row.title, status: row.status, publishedOn: row.published_on, questions: row.questions })),
    connection: connection ? { ga4: connection.ga4_property_id, gsc: connection.gsc_site_url, lastSync: connection.last_sync ?? {} } : null,
    schedule: schedule
      ? { cadence: schedule.cadence, surfaces: schedule.surfaces, samples: schedule.samples, budget: schedule.budget, nextRunAt: schedule.next_run_at }
      : { cadence: "off", surfaces: ["openai-luna-web"], samples: 2, budget: 5, nextRunAt: null },
    plan: workspace?.plan ?? "managed",
    handover: {
      managedFrom: workspace?.managed_from ?? null,
      managedSince: workspace?.managed_since ? new Date(workspace.managed_since) : null,
      requestedAt: workspace?.handover_requested_at ? new Date(workspace.handover_requested_at) : null,
    },
    monthSpend: exists ? (await monthSpending(dir)).total : 0,
    checks: exists ? await checkList(dir) : [],
  };
}
