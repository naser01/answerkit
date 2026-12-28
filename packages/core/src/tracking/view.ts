import fs from "node:fs";
import path from "node:path";
import { AUDIT_DIR } from "../audit/audit.ts";
import { CRAWLERS_DIR, type CrawlerReport } from "../addons/crawlers.ts";
import { loadFixes } from "../fixes/fixes.ts";
import { fixWatches } from "../fixes/watch.ts";
import { loadPlan } from "../planning/plan.ts";
import { allPublished } from "../publishing/publish.ts";
import { answerRows, buildDashboard, DASHBOARD_DAYS, type AnswerRow, type Dashboard, type DashboardCheck } from "./dashboard.ts";
import { CHECK_FILES, FileCheckStore } from "./file-store.ts";
import { buildReport, compareChecks, reportMode, trendPoint, type Comparison, type CheckToCompare, type Report, type TrendPoint } from "./report.ts";
import type { SearchConsoleData } from "./search-console.ts";
import type { AnalyticsData } from "../addons/analytics.ts";
import type { BingData } from "../addons/bing.ts";
import { loadStatements, type Statement } from "./statements.ts";
import { spendOf, type Spend } from "./store.ts";
import { latestCrawl } from "../audit/store.ts";
import { FILES } from "../workspace/files.ts";
import { parseFacts, parseQuestions, type Issue } from "../workspace/formats.ts";
import type { Mode } from "../surfaces.ts";
import { loadCited } from "./cited-pages.ts";
import { loadTracking } from "./decisions.ts";
import type { SitePageTitle } from "./search-states.ts";
import { sitePages as ownPages } from "../planning/research.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { questionIdOf } from "../workspace/question-id.ts";
import { brandsFromWorkspace } from "./run.ts";
import type { TrackedBrand } from "./mentions.ts";

/** Everything the Markdown and HTML reports show for one check. */
export type ReportView = {
  report: Report;
  /** Against the previous check with counted answers, if there is one. */
  comparison: Comparison | null;
  trend: TrendPoint[];
  spend: Spend;
  /** Null until the agent has reviewed the answers (statements.yaml). */
  statements: Statement[] | null;
  statementIssues: Issue[];
  search: { now: SearchConsoleData; before: SearchConsoleData | null } | null;
  /** Optional add-ons: AI visits (Google Analytics) and Bing, against the last check that had them. */
  analytics?: { now: AnalyticsData; before: AnalyticsData | null } | null;
  bing?: { now: BingData; before: BingData | null } | null;
  damaged: number;
  generatedAt: string;
  /** The period the check ends: every check in it pooled, with the measures, the answers and their sources (the HTML report). */
  dashboard: Dashboard;
  /** Published pieces and their re-checks, when there are any (attached by the caller). */
  /** The one-line hosting offer for the footer, when offers are on (attached by the caller). */
  offer?: { text: string; link: string; talk: string } | null;
  published?: { piece: string; weeks: number; due: string; state: string; before: { question: string; questionId?: string | null; named: number | null; total: number | null }[]; after: { question: string; questionId?: string; named: number; total: number }[] | null; check: string | null; changed?: string[] }[];
};

function readJson<T>(store: FileCheckStore, id: string, name: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(store.file(id, name), "utf8")) as T;
  } catch {
    return null;
  }
}
const readSearch = (store: FileCheckStore, id: string) => readJson<SearchConsoleData>(store, id, CHECK_FILES.searchConsole);

/** What the report covers: the days up to the check (28 by default), and only one assistant, intent, topic, tag, country or language. */
export type ReportOptions = {
  days?: number;
  assistant?: string | null;
  intent?: string | null;
  topic?: string | null;
  tag?: string | null;
  /** Only questions asked from this country (two letters), or in this language (a code). */
  country?: string | null;
  language?: string | null;
  /** The way of asking the figures count (default: the app's when it was asked, else the API with search, else memory). */
  mode?: Mode | null;
  /** False: the report names none of the kit's commands (for a service's clients). */
  commands?: boolean;
};

/** A workspace file the dashboard reads, or the fallback when it is missing or can't be read. */
function attempt<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/**
 * The workspace files the dashboard reads beyond the checks: the brands
 * as they are now, the questions (topics, tags, paused), facts, the
 * owner's answers, the cited pages read, the site's pages (the crawl,
 * else the pages learned) and whether alerts are on.
 */
export function workspaceInputs(workspace: string, now: Date) {
  const text = (file: string) => attempt(() => fs.readFileSync(path.join(workspace, file), "utf8"), "");
  const crawl = attempt(() => latestCrawl(workspace), null);
  const crawled: SitePageTitle[] = (crawl?.crawl.pages ?? [])
    .filter((page) => page.status === 200 && page.facts)
    .map((page) => ({ url: page.finalUrl || page.url, title: page.facts?.titles[0] ?? page.facts?.h1[0] ?? "" }));
  const sitePages: SitePageTitle[] = crawled.length ? crawled : attempt(() => ownPages(workspace).map((page) => ({ url: page.url, title: page.title ?? "" })), []);
  // A competitor added since a check counts in its answers too; the check's own report keeps the brands it had.
  const loaded = attempt(() => loadWorkspace(workspace), null);
  const brands = loaded ? attempt(() => brandsFromWorkspace(loaded), [] as TrackedBrand[]) : [];
  return {
    brands: brands.some((brand) => brand.role === "self" && brand.name) ? brands : undefined,
    questionTags: parseQuestions(text(FILES.questions)).value.map((question) => ({ id: questionIdOf(question), text: question.text, market: question.market, topic: question.topic ?? null, tags: question.tags ?? [], intent: question.intent, paused: question.paused })),
    alerts: loaded?.settings.alerts !== false,
    factBase: parseFacts(text(FILES.facts)).value,
    profileText: text(FILES.profile),
    decisions: attempt(() => loadTracking(workspace).value, undefined),
    cited: attempt(() => loadCited(workspace, now), null),
    sitePages,
  };
}

/** The latest crawler report (npx answerkit crawlers), if there is one. */
function latestCrawlers(workspace: string): CrawlerReport | null {
  const dir = path.join(workspace, CRAWLERS_DIR);
  const files = attempt(() => fs.readdirSync(dir).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort(), [] as string[]);
  const last = files.at(-1);
  return last ? attempt(() => JSON.parse(fs.readFileSync(path.join(dir, last), "utf8")) as CrawlerReport, null) : null;
}

export async function loadView(store: FileCheckStore, id: string, now = new Date(), options: ReportOptions = {}): Promise<ReportView | null> {
  const run = await store.loadCheck(id);
  if (!run) return null;
  const inputs = workspaceInputs(store.workspace, now);
  // Compact rows: an answer's text is read only where it's shown.
  const records = await store.light(id, inputs.brands);
  const report = buildReport(run, records, options.mode ? { mode: options.mode } : {});
  // Everything it's compared with counts the same way of asking.
  const mode = options.mode ?? reportMode(report);

  const ids = await store.listChecks();
  const days = Math.max(1, Math.round(options.days ?? DASHBOARD_DAYS));
  const periodStart = Date.parse(run.createdAt) - days * 86_400_000;
  const checks: DashboardCheck[] = [];
  const trend: TrendPoint[] = [];
  let previous: CheckToCompare | null = null;
  let previousSearch: SearchConsoleData | null = null;
  let previousAnalytics: AnalyticsData | null = null;
  let previousBing: BingData | null = null;
  for (const other of ids) {
    const otherRun = other === id ? run : await store.loadCheck(other);
    if (!otherRun) continue;
    const otherRecords = other === id ? records : await store.light(other, inputs.brands);
    const point = trendPoint(otherRun, otherRecords, { mode });
    if (point) trend.push(point);
    const inPeriod = Date.parse(otherRun.createdAt) > periodStart;
    checks.push({ run: otherRun, records: otherRecords, statements: inPeriod ? ((await loadStatements(store, other))?.value ?? null) : null });
    if (other === id) break;
    if (point) previous = { run: otherRun, records: otherRecords };
    previousSearch = readSearch(store, other) ?? previousSearch;
    previousAnalytics = readJson<AnalyticsData>(store, other, CHECK_FILES.analytics) ?? previousAnalytics;
    previousBing = readJson<BingData>(store, other, CHECK_FILES.bing) ?? previousBing;
  }

  const statements = await loadStatements(store, id);
  const search = readSearch(store, id);
  const analytics = readJson<AnalyticsData>(store, id, CHECK_FILES.analytics);
  const bing = readJson<BingData>(store, id, CHECK_FILES.bing);
  if (!checks.some((check) => check.run.id === id)) checks.push({ run, records, statements: statements?.value ?? null });
  const workspace = store.workspace;
  const fixes = attempt(() => loadFixes(workspace), { format: 1 as const, audit: null, fixes: [] });
  const dashboard = buildDashboard({
    id,
    checks,
    days,
    assistant: options.assistant ?? null,
    intent: options.intent ?? null,
    topic: options.topic ?? null,
    tag: options.tag ?? null,
    country: options.country ?? null,
    language: options.language ?? null,
    mode: options.mode ?? null,
    now,
    ...inputs,
    commands: options.commands !== false,
    plan: attempt(() => loadPlan(workspace), null),
    fixes: fixes.fixes,
    fixesMade: fixes.audit !== null,
    audited: fixes.audit !== null || attempt(() => fs.readdirSync(path.join(workspace, AUDIT_DIR)).some((name) => name.endsWith(".json")), false),
    watches: attempt(() => fixWatches(workspace), []),
    published: attempt(() => allPublished(workspace), []),
    search: search ? { now: search, before: previousSearch } : null,
    analytics: analytics ? { now: analytics, before: previousAnalytics } : null,
    bing: bing ? { now: bing, before: previousBing } : null,
    crawlers: latestCrawlers(workspace),
  });
  return {
    report,
    comparison: previous && report.totals.answers ? compareChecks({ run, records }, previous, { mode }) : null,
    trend,
    spend: spendOf(records),
    statements: statements?.value ?? null,
    statementIssues: statements?.issues ?? [],
    search: search ? { now: search, before: previousSearch } : null,
    ...(analytics ? { analytics: { now: analytics, before: previousAnalytics } } : {}),
    ...(bing ? { bing: { now: bing, before: previousBing } } : {}),
    damaged: records.damaged,
    generatedAt: now.toISOString(),
    dashboard,
  };
}

/** Every answer in the report's period, one row each (for the CSV). */
export async function loadAnswerRows(store: FileCheckStore, id: string, options: ReportOptions = {}): Promise<AnswerRow[]> {
  const { questionTags, brands } = workspaceInputs(store.workspace, new Date());
  const checks: DashboardCheck[] = [];
  for (const other of await store.listChecks()) {
    const run = await store.loadCheck(other);
    if (run) checks.push({ run, records: await store.light(other, brands), statements: null });
    if (other === id) break;
  }
  if (!checks.some((check) => check.run.id === id)) return [];
  return answerRows({ id, checks, days: options.days, assistant: options.assistant ?? null, intent: options.intent ?? null, topic: options.topic ?? null, tag: options.tag ?? null, country: options.country ?? null, language: options.language ?? null, questionTags, now: new Date() });
}
