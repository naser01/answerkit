import { DEFAULT_AUDIT_PAGES, extractionUsd, latestAudit, loadPlan, MAX_AUDIT_PAGES, parseSettings, SURFACES, WEEKDAYS, worstCaseFor } from "@answerkit/core";
import type { Sql } from "./lib/db.ts";
import { isLocal } from "./local/mode.ts";
import { localLimits } from "./local/limits.ts";
import { PLAN_CAPS } from "./plan-caps.ts";
import { workspaceDir, type PlanKey } from "./workspaces.ts";
import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   What each plan may do. The defaults are here; the
   owner can change Starter's, Growth's and Pro's in Admin → Plans
   (billing_plans.limits, checked by parseLimits before use), beside each
   plan's price and whether it is offered. The runner writes the limits
   into the workspace's answerkit.yaml before every run, so the kit's own
   caps are a second guard on our AI bill, and nothing a workspace holds
   (for example one brought in with `answerkit connect`) can raise them.
   --------------------------------------------------------------- */

export type Cadence = "off" | "daily" | "weekly" | "monthly";

/** The periods a report can cover, in days; a plan offers those up to its reportDays. */
export const REPORT_PERIODS = [7, 28, 90, 365] as const;
/** The most cited pages a plan can read after a check (none costs AI; it's requests to strangers' sites). */
export const MAX_CITED_PAGES = 200;

export type Limits = {
  /** Buyer questions asked in a check (the first ones not paused), across the plan's sites. */
  questions: number;
  assistants: string[];
  answersPerQuestion: number;
  checks: Cadence;
  /** New pieces of writing a week, written on `writeDays`. 0: none. */
  perWeek: number;
  writeDays: string[];
  /** A fix a day from the audit, and a weekly re-audit. */
  fixes: boolean;
  audit: boolean;
  /** The most pages the audit's crawl reads. The weekly crawl asks the site only for what changed. */
  crawlPages: number;
  /** New pages the answers cite, read after each check for who they name (0: none). */
  citedPages: number;
  /** The longest period a report covers (one of REPORT_PERIODS): the periods offered go up to it. */
  reportDays: number;
  /** Brands under one subscription. They share its questions, answers, articles and improvements. */
  sites: number;
  /** Countries and languages the questions can be asked in (each pair counts once; the home one is the first). */
  places: number;
  /** Competitors tracked for a site; null: no number (managed). */
  competitors: number | null;
  /** The most a calendar month (UTC) may use, across the plan's sites; null: no number, the caps alone. */
  answersPerMonth: number | null;
  articlesPerMonth: number | null;
  improvementsPerMonth: number | null;
  /** How many of the month's improvements may be whole rewrites; the rest are small (a title and description, a summary). null: no number. */
  rewritesPerMonth: number | null;
  /** Pages improved a week; left out, worked out from the month's (improvementPace). */
  improvementsPerWeek?: number;
  caps: { perRunUsd: number; perMonthUsd: number };
  writerModel: string;
};

const FOUR_ASSISTANTS = ["openai-luna-web", "or-perplexity-sonar", "or-gemini-web", "or-claude-web"];
/** As people see them, in the apps and on Google, collected through DataForSEO's queue. */
const TWO_APPS = ["chatgpt-app", "google-ai-overview"];
const FOUR_APPS = ["chatgpt-app", "gemini-app", "google-ai-overview", "google-ai-mode"];
const DAILY = [...WEEKDAYS];

/**
 * Self-serve plans. Every question is asked once a day, and
 * a month's answers are a 31-day month's. The dollar caps
 * (plan-caps.ts) are the second guard. Answers through the API with search
 * are in no plan: each costs many times one from the apps.
 */
export const PLANS: Record<"starter" | "growth" | "pro", Limits> = {
  starter: {
    questions: 15,
    assistants: TWO_APPS,
    answersPerQuestion: 1,
    checks: "daily",
    perWeek: 3,
    writeDays: DAILY,
    fixes: true,
    audit: true,
    crawlPages: 500,
    citedPages: 20,
    reportDays: 90,
    sites: 1,
    places: 1,
    competitors: 3,
    answersPerMonth: 930,
    articlesPerMonth: 10,
    improvementsPerMonth: 10,
    rewritesPerMonth: 5,
    caps: { ...PLAN_CAPS.starter },
    writerModel: "gpt-5.6-terra",
  },
  growth: {
    questions: 50,
    assistants: FOUR_APPS,
    answersPerQuestion: 1,
    checks: "daily",
    perWeek: 7,
    writeDays: DAILY,
    fixes: true,
    audit: true,
    crawlPages: 2000,
    citedPages: 50,
    reportDays: 365,
    sites: 1,
    places: 2,
    competitors: 10,
    answersPerMonth: 6200,
    articlesPerMonth: 30,
    improvementsPerMonth: 30,
    rewritesPerMonth: 15,
    caps: { ...PLAN_CAPS.growth },
    writerModel: "gpt-5.6-terra",
  },
  pro: {
    questions: 150,
    assistants: FOUR_APPS,
    answersPerQuestion: 1,
    checks: "daily",
    perWeek: 14,
    writeDays: DAILY,
    fixes: true,
    audit: true,
    crawlPages: 5000,
    citedPages: 100,
    reportDays: 365,
    sites: 3,
    places: 5,
    competitors: 25,
    answersPerMonth: 18600,
    articlesPerMonth: 60,
    improvementsPerMonth: 60,
    rewritesPerMonth: 30,
    caps: { ...PLAN_CAPS.pro },
    writerModel: "gpt-5.6-terra",
  },
};

/**
 * The free trial: the site audit, one check (10
 * questions on ChatGPT and Google's AI Overviews, asked at once so the
 * first results don't wait on a queue), the first 3 articles,
 * one a day, and 3 page improvements, within TRIAL.days of finishing setup. The runner stops writing at 3, and runs
 * nothing once the trial is over until a plan is chosen.
 */
export const TRIAL = { questions: 10, articles: 3, improvements: 3, rewrites: 1, days: 14 };

export const TRIAL_LIMITS: Limits = {
  questions: TRIAL.questions,
  assistants: TWO_APPS,
  answersPerQuestion: 1,
  checks: "monthly",
  perWeek: 7,
  writeDays: DAILY,
  fixes: true,
  audit: true,
  crawlPages: DEFAULT_AUDIT_PAGES,
  citedPages: 20,
  reportDays: 28,
  sites: 1,
  places: 1,
  competitors: 10,
  answersPerMonth: null,
  // For the whole trial, not a month (allowance.ts counts from its start).
  articlesPerMonth: TRIAL.articles,
  improvementsPerMonth: TRIAL.improvements,
  rewritesPerMonth: TRIAL.rewrites,
  // One a day, like its articles: a trial is over in days.
  improvementsPerWeek: 7,
  caps: { ...PLAN_CAPS.trial },
  writerModel: "gpt-5.6-terra",
};

export type TrialState = {
  startedAt: Date | null;
  endsAt: Date | null;
  /** Articles written in the trial (drafts in the plan). */
  written: number;
  articles: number;
  over: boolean;
  /** Why the trial is over, in a few words. */
  why: string | null;
};

const WRITTEN = new Set(["writing", "review", "approved", "published"]);

/** Articles of the plan that are written (or being written). Improvements of existing pages are counted on their own. */
export function writtenPieces(dir: string) {
  return (loadPlan(dir)?.pieces ?? []).filter((piece) => piece.kind !== "refresh" && WRITTEN.has(piece.status)).length;
}

/**
 * Where the trial stands: three articles, within TRIAL.days of starting.
 * `writtenBefore`: pieces the workspace already had written when the
 * trial started (one brought in from the kit); only the trial's own count.
 */
export function trialState(dir: string, startedAt: Date | null, now = new Date(), writtenBefore = 0): TrialState {
  const written = Math.max(0, writtenPieces(dir) - writtenBefore);
  const endsAt = startedAt ? new Date(startedAt.getTime() + TRIAL.days * 86_400_000) : null;
  const why = written >= TRIAL.articles ? `its ${TRIAL.articles} articles are written` : endsAt && now >= endsAt ? `${TRIAL.days} days have passed` : null;
  return { startedAt, endsAt, written: Math.min(written, TRIAL.articles), articles: TRIAL.articles, over: Boolean(why), why };
}

/** The website's free check: one check, never scheduled, no writing. */
export const FREE_CHECK: Limits = {
  questions: 10,
  assistants: FOUR_ASSISTANTS,
  answersPerQuestion: 2,
  checks: "off",
  perWeek: 0,
  writeDays: [],
  fixes: false,
  audit: false,
  crawlPages: DEFAULT_AUDIT_PAGES,
  citedPages: 0,
  reportDays: 28,
  sites: 1,
  places: 1,
  competitors: null,
  answersPerMonth: null,
  articlesPerMonth: null,
  improvementsPerMonth: null,
  rewritesPerMonth: null,
  caps: { ...PLAN_CAPS.free_check },
  writerModel: "none",
};

/** Managed brands: staff set the checks per brand (check_schedules); the staff write for them. */
export const MANAGED_MAX_QUESTIONS = 25;

export type PaidPlan = keyof typeof PLANS;
export const PAID_PLANS = Object.keys(PLANS) as PaidPlan[];

/** The fewest pages the owner can set a plan's crawl to (the kit's most is MAX_AUDIT_PAGES). */
export const MIN_CRAWL_PAGES = 50;
export { MAX_AUDIT_PAGES };

/** A limit the owner set that can't be used, said as it is (for the form). */
export class LimitsError extends Error {}

/**
 * The limits the owner saved for a plan, each checked, over the plan's
 * defaults (fields left out keep the default). Throws LimitsError for a
 * value out of range.
 */
export function parseLimits(value: unknown, defaults: Limits): Limits {
  const result: Limits = { ...defaults, assistants: [...defaults.assistants], writeDays: [...defaults.writeDays], caps: { ...defaults.caps } };
  if (value === null || value === undefined) return result;
  if (typeof value !== "object" || Array.isArray(value)) throw new LimitsError("Limits must be a set of named values.");
  const input = value as Record<string, unknown>;
  const whole = (name: string, min: number, max: number) => {
    const number = input[name];
    if (number === undefined) return undefined;
    if (typeof number !== "number" || !Number.isInteger(number) || number < min || number > max) throw new LimitsError(`${name} must be a whole number from ${min} to ${max}.`);
    return number;
  };
  const known = new Set(["questions", "assistants", "answersPerQuestion", "checks", "perWeek", "fixes", "crawlPages", "citedPages", "reportDays", "sites", "places", "competitors", "answersPerMonth", "articlesPerMonth", "improvementsPerMonth", "rewritesPerMonth", "caps"]);
  const unknown = Object.keys(input).filter((key) => !known.has(key));
  if (unknown.length) throw new LimitsError(`These can't be set here: ${unknown.join(", ")}.`);
  result.questions = whole("questions", 1, 500) ?? result.questions;
  result.answersPerQuestion = whole("answersPerQuestion", 1, 3) ?? result.answersPerQuestion;
  result.perWeek = whole("perWeek", 0, 14) ?? result.perWeek;
  result.sites = whole("sites", 1, 10) ?? result.sites;
  result.places = whole("places", 1, 20) ?? result.places;
  result.competitors = whole("competitors", 1, 50) ?? result.competitors;
  result.answersPerMonth = whole("answersPerMonth", 1, 200_000) ?? result.answersPerMonth;
  result.articlesPerMonth = whole("articlesPerMonth", 0, 200) ?? result.articlesPerMonth;
  result.improvementsPerMonth = whole("improvementsPerMonth", 0, 200) ?? result.improvementsPerMonth;
  result.rewritesPerMonth = whole("rewritesPerMonth", 0, 200) ?? result.rewritesPerMonth;
  result.crawlPages = whole("crawlPages", MIN_CRAWL_PAGES, MAX_AUDIT_PAGES) ?? result.crawlPages;
  result.citedPages = whole("citedPages", 0, MAX_CITED_PAGES) ?? result.citedPages;
  const reportDays = whole("reportDays", REPORT_PERIODS[0], REPORT_PERIODS.at(-1)!);
  if (reportDays !== undefined) {
    if (!(REPORT_PERIODS as readonly number[]).includes(reportDays)) throw new LimitsError(`reportDays must be one of ${REPORT_PERIODS.join(", ")}.`);
    result.reportDays = reportDays;
  }
  if (input.assistants !== undefined) {
    const allowed = new Set(PICKABLE_ASSISTANTS.map((surface) => surface.key));
    const assistants = input.assistants;
    if (!Array.isArray(assistants) || !assistants.length || assistants.length > allowed.size || assistants.some((item) => typeof item !== "string" || !allowed.has(item))) {
      throw new LimitsError(`Pick 1 or more assistants from: ${[...allowed].join(", ")}.`);
    }
    result.assistants = [...new Set(assistants as string[])];
  }
  if (input.checks !== undefined) {
    if (input.checks !== "daily" && input.checks !== "weekly" && input.checks !== "monthly" && input.checks !== "off") throw new LimitsError("checks must be daily, weekly, monthly or off.");
    result.checks = input.checks;
  }
  if (input.fixes !== undefined) {
    if (typeof input.fixes !== "boolean") throw new LimitsError("fixes must be on or off.");
    result.fixes = input.fixes;
  }
  if (input.caps !== undefined) {
    const caps = input.caps as Record<string, unknown> | null;
    const run = caps?.perRunUsd;
    const month = caps?.perMonthUsd;
    if (typeof run !== "number" || typeof month !== "number" || !(run >= 0.5 && run <= 100) || !(month >= 1 && month <= 500) || run > month) {
      throw new LimitsError("Caps: a run from $0.50 to $100, a month from $1 to $500, and a run no more than the month.");
    }
    result.caps = { perRunUsd: Math.round(run * 100) / 100, perMonthUsd: Math.round(month * 100) / 100 };
  }
  result.writeDays = result.perWeek > 0 ? (defaults.writeDays.length ? result.writeDays : DAILY) : [];
  return result;
}

/** A paid plan's limits: the owner's, if saved and valid, otherwise the defaults above. */
export async function paidPlanLimits(sql: Sql, plan: PaidPlan): Promise<Limits> {
  const [row] = await sql`select limits from billing_plans where key = ${plan}`;
  return savedLimits(plan, row?.limits ?? null);
}

/** A paid plan's limits from its saved row. */
function savedLimits(plan: PaidPlan, saved: unknown): Limits {
  try {
    return parseLimits((saved ?? null) as Parameters<typeof parseLimits>[0], PLANS[plan]);
  } catch (error) {
    // A bad value saved some other way: the defaults, rather than a run with odd limits.
    console.error(`billing_plans.limits for ${plan} can't be used (${(error as Error).message}); using the defaults.`);
    return parseLimits(null, PLANS[plan]);
  }
}

/**
 * What the kit spent, with the person's own keys, in the month their
 * workspace arrived (bridge.ts): added to that month's cap so it doesn't
 * use up the plan's. Nothing in any other month.
 */
export function connectAllowance(row: { connected_at?: Date | string | null; connected_spend_usd?: number | string | null } | undefined, now = new Date()) {
  if (!row?.connected_at) return 0;
  const at = new Date(row.connected_at);
  if (at.getUTCFullYear() !== now.getUTCFullYear() || at.getUTCMonth() !== now.getUTCMonth()) return 0;
  return Math.max(0, Number(row.connected_spend_usd ?? 0));
}

/**
 * What a brand may do now. In the month a workspace arrived from the kit,
 * the monthly cap is raised by what the kit had already spent that month
 * with the person's own keys (see bridge.ts), so it doesn't use up the
 * plan's. A brand handed over to Managed from a plan (managed_from) keeps
 * that plan's writing, fixes and audit, with the checks and the monthly
 * budget staff set for it.
 */
export async function limitsFor(sql: Sql, organizationId: string, plan: PlanKey, now = new Date()): Promise<Limits> {
  if (plan === "free_check") return FREE_CHECK;
  // On the person's own computer: what their answerkit.yaml says.
  if (plan === "local") return localLimits(workspaceDir(organizationId));
  // Everything it may need, asked together: one trip to the database (the plans' table is a few rows).
  const none = Promise.resolve([] as Record<string, unknown>[]);
  const [[row], schedules, planRows] = await Promise.all([
    sql`select connected_at, connected_spend_usd::float as connected_spend_usd, managed_from from workspaces where organization_id = ${organizationId}`,
    plan === "managed"
      ? sql`select cadence, surfaces, samples, monthly_budget_usd::float as budget from check_schedules where organization_id = ${organizationId}`
      : none,
    plan === "trial" ? none : sql`select key, limits from billing_plans`,
  ]);
  const saved = new Map(planRows.map((item) => [item.key as string, item.limits]));
  const limits = planLimits(plan, (row?.managed_from as PaidPlan | null) ?? null, schedules[0] as ScheduleRow | undefined, saved);
  const allowance = connectAllowance(row, now);
  if (allowance > 0) limits.caps = { ...limits.caps, perMonthUsd: Math.round((limits.caps.perMonthUsd + allowance) * 100) / 100 };
  return limits;
}

/** A managed brand's check schedule, as staff set it. */
type ScheduleRow = { cadence: string | null; surfaces: string[] | null; samples: number | null; budget: number | string | null };

function planLimits(
  plan: Exclude<PlanKey, "free_check" | "local">,
  managedFrom: PaidPlan | null,
  schedule: ScheduleRow | undefined,
  saved: Map<string, unknown>,
): Limits {
  if (plan === "trial") return { ...TRIAL_LIMITS, caps: { ...TRIAL_LIMITS.caps } };
  if (plan !== "managed") return savedLimits(plan, saved.get(plan));
  const budget = schedule ? Number(schedule.budget) : 5;
  if (managedFrom && managedFrom in PLANS) {
    const base = savedLimits(managedFrom, saved.get(managedFrom));
    return {
      ...base,
      assistants: schedule?.surfaces?.length ? schedule.surfaces : base.assistants,
      answersPerQuestion: schedule?.samples ?? base.answersPerQuestion,
      checks: (schedule?.cadence as Cadence) ?? base.checks,
      // Staff set its checks and budget: the plan's count of answers doesn't bind them.
      answersPerMonth: null,
      sites: 1,
      caps: schedule ? { perRunUsd: Math.min(base.caps.perRunUsd, budget), perMonthUsd: budget } : base.caps,
    };
  }
  return {
    questions: MANAGED_MAX_QUESTIONS,
    assistants: schedule?.surfaces?.length ? schedule.surfaces : ["openai-luna-web"],
    answersPerQuestion: schedule?.samples ?? 2,
    checks: (schedule?.cadence as Cadence) ?? "off",
    perWeek: 0,
    writeDays: [],
    fixes: false,
    audit: false,
    crawlPages: DEFAULT_AUDIT_PAGES,
    citedPages: 50,
    reportDays: 365,
    sites: 1,
    places: 5,
    competitors: null,
    answersPerMonth: null,
    articlesPerMonth: null,
    improvementsPerMonth: null,
    rewritesPerMonth: null,
    caps: { perRunUsd: budget, perMonthUsd: budget },
    writerModel: "none",
  };
}

/**
 * Extra settings the server provides: the brand's Google properties (read
 * with our service account), and where approved drafts go (Word documents,
 * plus each website the brand has connected; see connections.ts).
 */
export type HostedExtras = { searchConsole?: string | null; analytics?: string | null; publish?: ("document" | "repo" | "wordpress" | "webflow")[] };

const list = (items: string[]) => `[${items.join(", ")}]`;

/* ---------------------------------------------------------------
   The client's own choices for their content (Settings → Content),
   kept in workspaces.preferences: articles a week, pages improved a week
   and which days, hands-off approval, and whether an approved improvement
   goes live at once. They can only lower what the plan allows: the
   pace a run writes at is the lower of the two, on the chosen days among
   the plan's (contentPace), so nothing saved there can raise a limit.
   --------------------------------------------------------------- */

/** Hands-off approval: after this many days without a comment. */
export const HANDS_OFF_DAYS = [3, 5, 7] as const;

export type ContentPreferences = {
  /** Articles a week, at most the plan's; null: the plan's. */
  perWeek: number | null;
  /** Writing days among the plan's, Monday first; null: the plan's. */
  days: string[] | null;
  /** Hands-off approval after this many days; null: off. */
  handsOffDays: (typeof HANDS_OFF_DAYS)[number] | null;
  /** Existing pages improved a week, at most the plan's; missing: the plan's. */
  improvementsPerWeek?: number;
  /** An approved improvement goes live on the site at once (WordPress, Webflow); missing: it waits there. */
  improvementsLive?: boolean;
};

export const NO_PREFERENCES: ContentPreferences = { perWeek: null, days: null, handsOffDays: null };

/** Monday first, as a week is read. */
export const WEEK_ORDER = [...WEEKDAYS.slice(1), WEEKDAYS[0]];

/** What's saved, with anything unusable left out (a value saved some other way never breaks a run). */
export function readPreferences(value: unknown): ContentPreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...NO_PREFERENCES };
  const input = value as Record<string, unknown>;
  const aWeek = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 21 ? value : null);
  const given = Array.isArray(input.days) ? input.days.filter((day): day is string => typeof day === "string") : [];
  const days = WEEK_ORDER.filter((day) => given.includes(day));
  const handsOff = HANDS_OFF_DAYS.find((days) => days === input.handsOffDays) ?? null;
  const improvements = aWeek(input.improvementsPerWeek);
  return {
    perWeek: aWeek(input.perWeek),
    days: days.length ? days : null,
    handsOffDays: handsOff,
    ...(improvements === null ? {} : { improvementsPerWeek: improvements }),
    ...(input.improvementsLive === true ? { improvementsLive: true } : {}),
  };
}

/** The pace a run writes at: the plan's, lowered by the client's choice, never raised. */
export function contentPace(limits: Limits, preferences: ContentPreferences = NO_PREFERENCES) {
  const perWeek = preferences.perWeek === null ? limits.perWeek : Math.min(limits.perWeek, preferences.perWeek);
  const chosen = preferences.days ? WEEK_ORDER.filter((day) => preferences.days!.includes(day) && limits.writeDays.includes(day)) : [];
  return { perWeek, days: chosen.length ? chosen : limits.writeDays, improvementsPerWeek: improvementPace(limits, preferences) };
}

/**
 * Existing pages improved a week, so the month's number lasts the month:
 * an even share for each of the plan's sites, rounded up, lowered by the
 * client's choice. None where a plan makes no changes to existing pages.
 */
export function improvementPace(limits: Limits, preferences: ContentPreferences = NO_PREFERENCES, sites = 1) {
  if (!limits.fixes || limits.improvementsPerMonth === null) return 0;
  const most = limits.improvementsPerWeek ?? Math.min(21, Math.ceil((limits.improvementsPerMonth * 12) / 52 / Math.max(1, sites)));
  return preferences.improvementsPerWeek === undefined ? most : Math.min(most, preferences.improvementsPerWeek);
}

/**
 * Whether a brand's audit is due: none yet, or the latest is a week old.
 * Each brand's week counts from its own first audit, so the crawls spread
 * over the week rather than all falling on one day; a brand the daily job
 * didn't reach is audited the next day. (A crawl a run stopped at its
 * deadline is carried on by the kit whatever the day.)
 */
export function auditDue(dir: string, now = new Date()) {
  const latest = latestAudit(dir);
  if (!latest) return true;
  const at = Date.parse(latest.result.startedAt);
  return !Number.isFinite(at) || now.getTime() - at >= 6.5 * 86_400_000;
}

/**
 * answerkit.yaml for a run. `trackToday` says whether today's run starts a
 * check (the runner decides from the plan's cadence and the history),
 * `daily` that the plan checks every day (each day's check is then its
 * own, whatever became of the day before's), and
 * `auditToday` whether it audits the site (auditDue). The crawl reads up to
 * the plan's pages; llms.txt is written in the workspace only (the portal's
 * llms.txt page says how it reaches the site). The client's preferences
 * set the pace of new articles within the plan's (contentPace); the runs
 * themselves stay on the plan's days, so revisions, publishing and fixes
 * go on whatever the pace.
 */
export function hostedSettingsYaml(limits: Limits, options: { trackToday: string | null; daily?: boolean; auditToday?: string | null; extras?: HostedExtras; preferences?: ContentPreferences; fixes?: boolean }) {
  // The person's own settings are theirs: nothing here may replace them.
  if (isLocal()) throw new Error("answerkit.yaml isn't written from a plan on the person's own computer.");
  const writes = limits.perWeek > 0 && limits.writeDays.length > 0;
  const pace = contentPace(limits, options.preferences);
  const lines = [
    `# Answerkit workspace settings, written by ${instance.name}'s hosted service`,
    "# before every run from the account's plan. Changes made here are replaced.",
    "format: 1",
    `assistants: ${list(limits.assistants)}`,
    `answers_per_question: ${limits.answersPerQuestion}`,
    "caps:",
    `  per_run_usd: ${limits.caps.perRunUsd}`,
    `  per_month_usd: ${limits.caps.perMonthUsd}`,
    ...(limits.answersPerMonth === null ? [] : [`  answers_per_month: ${limits.answersPerMonth}`]),
    "content:",
    `  per_week: ${writes ? pace.perWeek : limits.perWeek}`,
    `  days: ${list(writes ? pace.days : ["monday"])}`,
    ...(writes ? [`  improvements_per_week: ${pace.improvementsPerWeek}`] : []),
    ...(writes && options.preferences?.improvementsLive ? ["  improvements_live: true"] : []),
    "schedule:",
    `  track: ${list(!options.trackToday ? [] : options.daily ? DAILY : [options.trackToday])}`,
    `  write: ${list(writes ? limits.writeDays : [])}`,
    `  writer_model: ${limits.writerModel}`,
    `  publish: ${list(options.extras?.publish?.length ? [...new Set(options.extras.publish)] : ["document"])}`,
    `  fix: ${list(limits.fixes && options.fixes !== false ? DAILY : [])}`,
    `  audit: ${list(limits.audit && options.auditToday ? [options.auditToday] : [])}`,
    "audit:",
    `  pages: ${limits.crawlPages}`,
    "llms:",
    "  send: off",
    "keywords:",
    `  research: ${writes && pace.perWeek > 0}`,
    // The site read again for the brand brief each month: free unless a page says something new.
    ...(writes && limits.writerModel !== "none" ? ["brief:", "  every_days: 30"] : []),
    "offers: false",
    ...(options.extras?.searchConsole ? [`search_console: ${JSON.stringify(options.extras.searchConsole)}`] : []),
    ...(options.extras?.analytics ? [`analytics: ${JSON.stringify(options.extras.analytics)}`] : []),
  ];
  const text = `${lines.join("\n")}\n`;
  const problems = parseSettings(text).issues.filter((issue) => issue.level === "problem");
  if (problems.length) throw new Error(`The hosted settings would have a problem: ${problems.map((issue) => issue.message).join("; ")}`);
  return text;
}

/** The assistants a plan, or a managed brand's checks, can ask: every one the kit has. */
export const PICKABLE_ASSISTANTS = Object.values(SURFACES);

/** The extraction model's worst case per answer, as the kit counts it. */
const EXTRACT_WORST = extractionUsd("gpt-5.6-luna", "worst");

/** Checks a month at a cadence (4.33 weeks a month; a daily pace, every day). */
export function checksPerMonth(cadence: Cadence) {
  return cadence === "daily" ? 365 / 12 : cadence === "weekly" ? 52 / 12 : cadence === "monthly" ? 1 : 0;
}

/**
 * The pace of new articles for each of a plan's sites, so its month's
 * number lasts the month: an even share, rounded up to whole articles a
 * week, never above the plan's pace.
 */
export function sitePace(limits: Limits, sites: number) {
  if (limits.articlesPerMonth === null) return limits.perWeek;
  return Math.min(limits.perWeek, Math.ceil((limits.articlesPerMonth * 12) / 52 / Math.max(1, sites)));
}

/** What a month allows where a plan sets no number (managed brands): its pace, over the month. */
export function monthAllowance(limits: Limits, now = new Date()) {
  const days = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const weeks = Math.ceil(days / 7);
  const checks = limits.checks === "daily" ? days : limits.checks === "weekly" ? weeks : limits.checks === "monthly" ? 1 : 0;
  return {
    answers: limits.answersPerMonth ?? limits.questions * limits.assistants.length * limits.answersPerQuestion * checks,
    articles: limits.articlesPerMonth ?? Math.min(days, limits.perWeek * weeks),
    improvements: limits.fixes ? (limits.improvementsPerMonth ?? days) : 0,
  };
}

/** An upper bound for one check, so the portal can say "at most $x" before starting. */
export function estimateCheck(surfaceKeys: string[], questions: number, samples: number) {
  const perAnswer = surfaceKeys.reduce((sum, key) => {
    const surface = SURFACES[key];
    return surface ? sum + worstCaseFor(surface) + EXTRACT_WORST : sum;
  }, 0);
  return perAnswer * Math.min(questions, MANAGED_MAX_QUESTIONS) * samples;
}
