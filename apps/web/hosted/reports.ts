import {
  buildReport,
  FileCheckStore,
  loadTrend,
  monthSpending,
  waitingForOwner,
  type Report as KitReport,
  type TrendPoint,
} from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { reportIndex } from "./report-cache.ts";
import { latestReport, periodFigures, rivalsOf, trendOf, type PeriodFigures } from "./tracking.ts";

/* ---------------------------------------------------------------
   Reports from a workspace's checks, in the shape the portal's
   screens show, and the small summary of each workspace the database
   keeps for lists (the brands page and the staff's all-brands view).
   --------------------------------------------------------------- */

/** One check's report as the portal shows it. */
export type Report = Omit<KitReport, "check"> & {
  checkId: string;
  label: string;
  createdAt: Date;
  finishedAt: Date | null;
  status: string;
  expired: boolean;
};

export type ReportAnswer = Report["questions"][number]["answers"][number];

export function toPortalReport(report: KitReport, expired = false): Report {
  const { check, ...rest } = report;
  return {
    ...rest,
    checkId: check.id,
    label: check.label,
    createdAt: new Date(check.createdAt),
    finishedAt: check.finishedAt ? new Date(check.finishedAt) : null,
    status: check.status,
    expired,
  };
}

const CHECK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

/** One check's report, or null if the workspace has no such check. */
export async function checkReport(dir: string, checkId: string, expired = false): Promise<Report | null> {
  if (!CHECK_ID.test(checkId)) return null;
  const store = new FileCheckStore(dir);
  if (!(await store.listChecks()).includes(checkId)) return null;
  const run = await store.loadCheck(checkId);
  return run ? toPortalReport(buildReport(run, await store.records(checkId)), expired) : null;
}

export type { TrendPoint };

/** Every check with counted answers, oldest first. */
export async function trend(dir: string): Promise<TrendPoint[]> {
  return loadTrend(new FileCheckStore(dir));
}

/** Everything a check cost, and how far it got, for the staff's settings page. */
export async function checkList(dir: string, limit = 4) {
  const store = new FileCheckStore(dir);
  const ids = await store.listChecks();
  const out: { id: string; label: string; status: string; startedAt: Date; ok: number; total: number; cost: number }[] = [];
  for (const id of ids.slice(-limit).reverse()) {
    const run = await store.loadCheck(id);
    if (!run) continue;
    const records = await store.records(id);
    const jobs = run.plan.reduce((sum, item) => sum + item.attempts * item.questions.length, 0);
    const answered = new Set(records.answers.map((answer) => answer.job));
    const cost =
      records.answers.reduce((sum, answer) => sum + answer.costUsd, 0) + records.extractions.reduce((sum, extraction) => sum + extraction.costUsd, 0);
    out.push({ id, label: run.label, status: run.status, startedAt: new Date(run.createdAt), ok: answered.size, total: Math.max(jobs, answered.size), cost });
  }
  return out;
}

export type WorkspaceSummary = {
  checks: number;
  latest: { id: string; at: string; answers: number; named: number } | null;
  previous: { id: string; at: string; answers: number; named: number } | null;
  /** The report's lead figure for the usual period to the latest check: what lists show. Missing in summaries saved before it. */
  period?: PeriodFigures | null;
  /** That figure at each check on the report's line, and the three brands named most besides the brand (the home's card). */
  trend?: { day: string; rate: number }[];
  rivals?: { name: string; rate: number }[];
  monthSpendUsd: number;
  waiting: number;
};

export async function summarise(dir: string, now = new Date()): Promise<WorkspaceSummary> {
  // The trend is kept between views (report-cache.ts): reading every check again is most of a summary's time.
  const points = (await reportIndex(dir)).trend;
  const point = (item: TrendPoint | undefined) => (item ? { id: item.id, at: item.at, answers: item.answers, named: item.named } : null);
  const spend = await monthSpending(dir, now);
  const report = await latestReport(dir, now);
  return {
    checks: (await new FileCheckStore(dir).listChecks()).length,
    latest: point(points.at(-1)),
    previous: point(points.at(-2)),
    period: report ? periodFigures(report) : null,
    trend: report ? trendOf(report) : [],
    rivals: report ? rivalsOf(report) : [],
    monthSpendUsd: Math.round(spend.total * 10000) / 10000,
    waiting: waitingForOwner(dir).length,
  };
}

/** Refreshes the summary the database keeps for lists. */
export async function saveSummary(sql: Sql, organizationId: string, dir: string, now = new Date()) {
  const summary = await summarise(dir, now);
  await withRetry(() => sql`update workspaces set summary = ${sql.json(summary as never)}, updated_at = now() where organization_id = ${organizationId}`);
  return summary;
}

/* ---------- Next steps drawn from a report (the free-check report page and the dashboard) ---------- */

/** Up to three plain-language next steps drawn from a report. */
export function fixesFor(report: Pick<Report, "totals" | "leaderboard" | "sites" | "questions" | "assistants">) {
  const fixes: { title: string; body: string }[] = [];
  const rate = report.totals.answers ? report.totals.named / report.totals.answers : 0;
  const rivals = report.leaderboard.filter((entry) => !entry.isSelf).slice(0, 3).map((entry) => entry.name);
  const sources = report.sites.filter((site) => !site.isOwn).slice(0, 4).map((site) => site.domain);

  if (rate < 0.5 && sources.length) {
    fixes.push({
      title: "Get onto the pages AI reads",
      body: `These sites shaped the answers most: ${sources.join(", ")}. Reviews, listings, comparisons and articles on sites like these are where assistants learn who to recommend.`,
    });
  }

  const gaps = report.questions
    .filter((question) => question.named === 0)
    .map((question) => {
      const names = new Map<string, number>();
      for (const answer of question.answers) {
        for (const name of answer.recommended.slice(0, 5)) names.set(name, (names.get(name) ?? 0) + 1);
      }
      const top = [...names.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name);
      return { question: question.text, top };
    })
    .filter((gap) => gap.top.length);
  if (gaps.length) {
    const gap = gaps[0];
    fixes.push({
      title: "Win the questions you're missing",
      body: `For "${gap.question}" AI named ${gap.top.join(", ")}, but not you. ${
        gaps.length > 1 ? `The same happened on ${gaps.length - 1} more question${gaps.length > 2 ? "s" : ""}.` : ""
      }`.trim(),
    });
  }

  const ownCited = report.assistants.reduce((sum, assistant) => sum + assistant.ownSiteCited, 0);
  if (!ownCited) {
    fixes.push({
      title: "Give AI a page of yours to cite",
      body: "No answer cited your website. Clear pages that answer these exact questions (pricing, comparisons, who it's for) give assistants something to quote.",
    });
  } else if (rate > 0) {
    fixes.push({
      title: "Build on what's working",
      body: `Your site was cited in ${ownCited} answer${ownCited === 1 ? "" : "s"}. Keeping those pages current and adding to them is the fastest way to be named more often.`,
    });
  }

  if (rivals.length && fixes.length < 3) {
    fixes.push({
      title: "Know who you're up against",
      body: `${rivals.join(", ")} came up most often. We'd start by studying where they're mentioned that you're not.`,
    });
  }
  return fixes.slice(0, 3);
}
