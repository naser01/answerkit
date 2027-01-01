import { improvementInfo, latestAudit, listVersions, loadFixes, loadPlan, loadPublish, MODE_LABELS, modeOf, type Mode, type Piece } from "@answerkit/core";
import type { Sql } from "./lib/db.ts";
import { noLinks, screenOrg, type DraftRights, type ScreenOrg } from "./drafts.ts";
import { allowanceFor } from "./allowance.ts";
import { limitsFor, monthAllowance, type Cadence } from "./plans.ts";
import { monthUse, type MonthUse } from "./report-cache.ts";
import { assistantNames, latestReport } from "./tracking.ts";
import { hasWorkspace } from "./workspaces.ts";

/* ---------------------------------------------------------------
   Settings → Assistants and Settings → Usage.

   Assistants: the ones the plan asks, each with how it's asked (in the
   app, through the API with search, from memory) and how complete its
   answers are, from the latest report's own rows (the kit's health).

   Usage: this calendar month's answers, articles and page improvements
   against what the plan allows, the same month the kit's own caps
   count. An improvement is an existing page changed and approved: a
   refresh approved, or a fix from the audit made. A revision isn't one.
   On a plan with several sites the counts are the plan's, across
   them all, with this site's part beside each; no other site is named.

   Both are for those who plan the brand's content. What the month cost
   is read only for the agency's staff: for anyone else it is never in
   what the server sends, not merely left undrawn.
   --------------------------------------------------------------- */

const WRITTEN = new Set(["writing", "review", "approved", "published"]);

/** Articles first written since a day: new pages and pages elsewhere, not changes to an existing one. */
export function articlesSince(dir: string, since: Date) {
  return (loadPlan(dir)?.pieces ?? []).filter((piece) => {
    if (piece.kind === "refresh" || !WRITTEN.has(piece.status)) return false;
    const first = listVersions(dir, piece.id)[0]?.at;
    return first ? Date.parse(first) >= since.getTime() : false;
  }).length;
}

/** When a refresh was approved: the first time it was sent on, which follows approval at once, else when the plan last changed it. */
function approvedAt(dir: string, piece: Piece) {
  const sent = Object.values(loadPublish(dir, piece.id)?.targets ?? {})
    .map((target) => Date.parse(target?.at ?? ""))
    .filter(Number.isFinite);
  return sent.length ? Math.min(...sent) : Date.parse(piece.updatedAt);
}

/** Existing pages in the plan that a run may still improve, and the written ones nobody has approved yet. */
export function openImprovements(dir: string) {
  const refreshes = (loadPlan(dir)?.pieces ?? []).filter((piece) => piece.kind === "refresh");
  return {
    planned: refreshes.filter((piece) => piece.status === "planned" || piece.status === "researched").length,
    waiting: refreshes.filter((piece) => (piece.status === "writing" || piece.status === "review") && Boolean(improvementInfo(dir, piece.id)?.writtenAt)).length,
  };
}

/** Existing pages improved since a day: refreshes approved, and the audit's fixes made. A page put back as it was isn't one. */
export function improvementsSince(dir: string, since: Date) {
  const from = since.getTime();
  const refreshes = (loadPlan(dir)?.pieces ?? []).filter((piece) => piece.kind === "refresh" && (piece.status === "approved" || piece.status === "published") && improvementInfo(dir, piece.id)?.kind !== "back" && approvedAt(dir, piece) >= from).length;
  const fixes = loadFixes(dir).fixes.filter((fix) => fix.status === "done" && fix.doneAt && Date.parse(fix.doneAt) >= from).length;
  return { refreshes, fixes, total: refreshes + fixes };
}

/* ---------- Settings → Assistants ---------- */

export type PlanAssistant = {
  key: string;
  name: string;
  mode: Mode;
  modeLabel: string;
  /** Its answers in the latest report's period, as the kit counts them; null when it wasn't asked. */
  health: { expected: number; collected: number; failed: number; waiting: number; newest: string | null } | null;
};

export type AssistantsScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  assistants: PlanAssistant[];
  checks: Cadence | null;
  answersPerQuestion: number | null;
  questions: number | null;
  /** The days the health covers, and the day it's read on. */
  days: number | null;
  today: string;
};

/** The plan's assistants, asked as the signed-in user: two flights (the brand, its plan's numbers). Null for anyone who can't plan its content. */
export async function loadAssistants(sql: Sql, slug: string, now = new Date()): Promise<AssistantsScreen | null> {
  const found = await screenOrg(sql, slug);
  if (!found || !found.rights.plan) return null;
  const { org, rights, dir } = found;
  const limits = org.plan ? await limitsFor(sql, org.id, org.plan, now) : null;
  let report: Awaited<ReturnType<typeof latestReport>> = null;
  if (hasWorkspace(org.id)) {
    noLinks(dir, "checks");
    report = await latestReport(dir, now);
  }
  const health = new Map((report?.health ?? []).map((row) => [row.key, row]));
  return {
    org,
    rights,
    assistants: assistantNames(limits?.assistants ?? []).map(({ key, name }) => {
      const row = health.get(key);
      return {
        key,
        name,
        mode: modeOf(key),
        modeLabel: MODE_LABELS[modeOf(key)],
        health: row ? { expected: row.expected, collected: row.collected, failed: row.failed, waiting: row.waiting, newest: row.newest } : null,
      };
    }),
    checks: limits?.checks ?? null,
    answersPerQuestion: limits?.answersPerQuestion ?? null,
    questions: limits && Number.isFinite(limits.questions) ? limits.questions : null,
    days: report?.period.days ?? null,
    today: now.toISOString().slice(0, 10),
  };
}

/* ---------- Settings → Usage ---------- */

export type UsageScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  /** The first day of the month, and of the next one, when the counts start again. */
  since: Date;
  until: Date;
  /** Used this month, and the most the plan allows (null: no plan). */
  answers: { used: number; of: number | null; here: number };
  articles: { used: number; of: number | null; here: number };
  improvements: { used: number; of: number | null; here: number; refreshes: number; fixes: number };
  /** Questions asked now, of the plan's. */
  questions: { used: number; of: number | null; here: number };
  /** Sites sharing the plan (1: this one alone). */
  sites: number;
  /** How many sites the plan lets share it. */
  covers: number;
  /** Pages the latest audit read, and how many it may. */
  pages: { used: number | null; of: number | null };
  /** On a trial the articles are for the whole trial, not a month. */
  trial: boolean;
  /** What the month cost against its cap: for staff only, and for the person whose own keys paid for it (local mode); null for everyone else. */
  cost: (MonthUse["spent"] & { capUsd: number | null }) | null;
};

export async function loadUsage(sql: Sql, slug: string, now = new Date()): Promise<UsageScreen | null> {
  const found = await screenOrg(sql, slug);
  if (!found || !found.rights.plan) return null;
  const { org, rights, dir } = found;
  const trial = org.plan === "trial";
  const allowance = org.plan ? await allowanceFor(sql, org.id, org.plan, now) : null;
  const limits = allowance?.limits ?? null;
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const until = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  // On the person's own computer only their caps bind, and they are in money (the cost, below).
  const most = !limits ? null : org.plan === "local" ? { answers: limits.answersPerMonth, articles: null, improvements: null } : monthAllowance(limits, now);
  const ceiling = { answers: most?.answers ?? null, articles: most?.articles ?? null, improvements: most?.improvements ?? null };
  const sites = allowance?.sites.length ?? 1;
  const mine = allowance?.sites.find((site) => site.id === org.id);
  const questions = { used: allowance?.used.questions ?? 0, of: limits && Number.isFinite(limits.questions) ? limits.questions : null, here: mine?.questions ?? 0 };
  const base = { org, rights, since, until, trial, sites, covers: limits && Number.isFinite(limits.sites) ? limits.sites : 1, questions };
  if (!hasWorkspace(org.id)) {
    return {
      ...base,
      answers: { used: allowance?.used.answers ?? 0, of: ceiling.answers, here: 0 },
      articles: { used: allowance?.used.articles ?? 0, of: ceiling.articles, here: 0 },
      improvements: { used: allowance?.used.improvements ?? 0, of: ceiling.improvements, here: 0, refreshes: 0, fixes: 0 },
      pages: { used: null, of: limits?.audit ? limits.crawlPages : null },
      cost: null,
    };
  }
  for (const file of ["checks", "plan.json", "content", "fixes", "audit", "log.jsonl"]) noLinks(dir, file);
  const use = await monthUse(dir, now);
  const improved = improvementsSince(dir, trial ? new Date(0) : since);
  // A trial's three articles are for the whole trial, which can cross into a new month.
  const articles = articlesSince(dir, trial ? new Date(0) : since);
  return {
    ...base,
    answers: { used: allowance?.used.answers ?? use.answers, of: ceiling.answers, here: use.answers },
    articles: { used: allowance?.used.articles ?? articles, of: ceiling.articles, here: articles },
    improvements: { used: allowance?.used.improvements ?? improved.total, of: ceiling.improvements, here: improved.total, refreshes: improved.refreshes, fixes: improved.fixes },
    pages: { used: latestAudit(dir)?.result.pagesAudited ?? null, of: limits?.audit ? limits.crawlPages : null },
    cost: rights.staff || org.plan === "local" ? { ...use.spent, capUsd: limits?.caps.perMonthUsd ?? null } : null,
  };
}
