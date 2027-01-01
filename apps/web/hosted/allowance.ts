import { planWords, sellsPlans } from "./selling.ts";
import { improvementsWritten, loadFixes, loadWorkspace, FILES } from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { DraftRefused, noLinks } from "./drafts.ts";
import { improvementPace, limitsFor, sitePace, type Limits } from "./plans.ts";
import { monthUse } from "./report-cache.ts";
import { articlesSince, improvementsSince, openImprovements } from "./usage.ts";
import { hasWorkspace, workspaceDir, type PlanKey } from "./workspaces.ts";

/* ---------------------------------------------------------------
   What is left of a plan this month, counted across every
   site its subscription covers.

   The counts are read from the workspaces themselves, the same ones
   Settings → Usage shows, so nothing keeps a second tally that could
   drift. A revision is another version of an article already counted; a
   failed job leaves no draft and no fix; a page that didn't change has
   no fix to make: none of them uses anything.

   - Questions: a site may ask what the others leave. In a run, the sites
     come in order (the one that pays first), so what each asks is
     settled even if the plan was made smaller.
   - Answers: the kit's own ceiling (answers_per_month), lowered by what
     the other sites used.
   - Articles: a run may write only what's left (the kit's newPieces).
   - Improvements: no fix is prepared and no page is improved once the
     month's are made or waiting for someone to make or approve them.
     Only the ones made are "used". A page due to be improved goes before
     the day's fix when there's room for one of them.
   - Rewrites: of the improvements, how many may be whole rewrites.
     Counted when they're written, whatever becomes of them: each has
     been paid for by then.
   - Money: the monthly cap, lowered by what the other sites spent.
   --------------------------------------------------------------- */

export type SiteUse = { id: string; pays: boolean; /** Not paused: a paused site asks nothing, so it holds none of the plan's questions. */ runs: boolean; questions: number; answers: number; articles: number; improvements: number; waitingFixes: number; /** Written improvements nobody has approved yet: they hold their room. */ waitingImprovements: number; /** Existing pages in its plan still to be improved. */ toImprove: number; /** Whole rewrites written. */ rewrites: number; spentUsd: number };

export type Allowance = {
  limits: Limits;
  /** Every site of the subscription, the one that pays first; this one alone for a brand without others. */
  sites: SiteUse[];
  /** Used across the sites this month (on a trial, the articles and improvements of the whole trial). */
  used: { questions: number; answers: number; articles: number; improvements: number };
  /** The most questions this site may have asked now, given the others'. */
  questionsHere: number;
};

/** Active questions, read from the workspace's own file. */
function activeQuestions(dir: string) {
  noLinks(dir, FILES.questions);
  return loadWorkspace(dir).questions.filter((question) => !question.paused).length;
}

async function useOf(id: string, pays: boolean, runs: boolean, since: Date, now: Date): Promise<SiteUse> {
  if (!hasWorkspace(id)) return { id, pays, runs, questions: 0, answers: 0, articles: 0, improvements: 0, waitingFixes: 0, waitingImprovements: 0, toImprove: 0, rewrites: 0, spentUsd: 0 };
  const dir = workspaceDir(id);
  for (const file of ["checks", "plan.json", "content", "fixes", "log.jsonl"]) noLinks(dir, file);
  const month = await monthUse(dir, now);
  const open = openImprovements(dir);
  return {
    id,
    pays,
    runs,
    questions: activeQuestions(dir),
    answers: month.answers,
    articles: articlesSince(dir, since),
    improvements: improvementsSince(dir, since).total,
    waitingFixes: loadFixes(dir).fixes.filter((fix) => fix.status === "sent").length,
    waitingImprovements: open.waiting,
    toImprove: open.planned,
    rewrites: improvementsWritten(dir, since).rewrite,
    spentUsd: month.spent.total,
  };
}

/** The first moment of this calendar month, UTC. */
export const monthOf = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

/**
 * The plan's numbers and what's used of them. `sql` may be the server's
 * or a signed-in person's connection: the database gives the sites only
 * to someone who may read this brand.
 */
export async function allowanceFor(sql: Sql, organizationId: string, plan: PlanKey, now = new Date(), trialStartedAt: Date | null = null): Promise<Allowance> {
  const [limits, rows] = await Promise.all([
    limitsFor(sql, organizationId, plan, now),
    sql`select organization_id, pays, runs from public.plan_sites(${organizationId})`,
  ]);
  const listed = rows.map((row) => ({ id: row.organization_id as string, pays: Boolean(row.pays), runs: Boolean(row.runs) }));
  const ids = listed.length ? listed : [{ id: organizationId, pays: true, runs: true }];
  // A trial's articles and improvements are for the whole trial, which can cross into a new month.
  const since = plan === "trial" ? (trialStartedAt ?? new Date(0)) : monthOf(now);
  const sites = await Promise.all(ids.map(async (site) => {
    const use = await useOf(site.id, site.pays, site.runs, since, now);
    return site.runs || site.id === organizationId ? use : { ...use, questions: 0 };
  }));
  const sum = (field: "questions" | "answers" | "articles" | "improvements") => sites.reduce((total, site) => total + site[field], 0);
  const here = sites.find((site) => site.id === organizationId);
  return {
    limits,
    sites,
    used: { questions: sum("questions"), answers: sum("answers"), articles: sum("articles"), improvements: sum("improvements") },
    questionsHere: Math.max(0, limits.questions - (sum("questions") - (here?.questions ?? 0))),
  };
}

/** Questions the plan's other running sites ask now: what this one's room is lowered by. Asked beside other reads, for a page. */
export async function askedElsewhere(sql: Sql, organizationId: string) {
  const rows = await sql`select organization_id from public.plan_sites(${organizationId}) where runs and organization_id <> ${organizationId}`;
  return rows.reduce((sum, row) => sum + (hasWorkspace(row.organization_id as string) ? activeQuestions(workspaceDir(row.organization_id as string)) : 0), 0);
}

export type RunAllowance = {
  limits: Limits;
  newPieces: number | undefined;
  fixes: boolean;
  /** Existing pages the run may improve, and how many of them may be rewritten whole; undefined: no number. */
  improvements: number | undefined;
  rewrites: number | undefined;
};

/** The limits a run on this site keeps to: the plan's, less what its other sites used. */
export function runAllowance(allowance: Allowance, organizationId: string): RunAllowance {
  const { limits, sites, used } = allowance;
  const at = Math.max(0, sites.findIndex((site) => site.id === organizationId));
  const others = sites.filter((site) => site.id !== organizationId);
  const before = sites.slice(0, at).reduce((sum, site) => sum + site.questions, 0);
  const running = Math.max(1, sites.filter((site) => site.runs).length);
  const waiting = sites.reduce((sum, site) => sum + site.waitingFixes + site.waitingImprovements, 0);
  const room = limits.improvementsPerMonth === null ? null : Math.max(0, limits.improvementsPerMonth - used.improvements - waiting);
  // The day's fix takes one too: a page due to be improved goes first when only one is left.
  const due = (sites[at]?.toImprove ?? 0) > 0;
  const total = (field: "answers" | "spentUsd") => others.reduce((sum, site) => sum + site[field], 0);
  const perMonthUsd = Math.max(0, Math.round((limits.caps.perMonthUsd - total("spentUsd")) * 100) / 100);
  return {
    limits: {
      ...limits,
      questions: Math.max(0, limits.questions - before),
      perWeek: sitePace(limits, running),
      improvementsPerWeek: improvementPace(limits, undefined, running),
      answersPerMonth: limits.answersPerMonth === null ? null : Math.max(0, limits.answersPerMonth - total("answers")),
      caps: { perRunUsd: Math.min(limits.caps.perRunUsd, perMonthUsd), perMonthUsd },
    },
    newPieces: limits.articlesPerMonth === null ? undefined : Math.max(0, limits.articlesPerMonth - used.articles),
    fixes: room === null || room > (due ? 1 : 0),
    improvements: room === null ? undefined : room > 1 ? room - 1 : room,
    rewrites: limits.rewritesPerMonth === null ? undefined : Math.max(0, limits.rewritesPerMonth - sites.reduce((sum, site) => sum + site.rewrites, 0)),
  };
}

/* ---------- Said when a number is reached ---------- */

const across = (sites: number) => (sites > 1 ? ` across its ${sites} sites` : "");

/** Refuses one more question than the plan asks. `here`: the site's active ones, read under its lock. */
export function checkQuestionRoom(allowance: Allowance, here: number) {
  if (here < allowance.questionsHere) return;
  const { questions } = allowance.limits;
  const asked = questions - allowance.questionsHere + here;
  const words = planWords();
  throw new DraftRefused(`${words.your} ${sellsPlans() ? "asks" : "is"} ${questions} ${questions === 1 ? "question" : "questions"} a day${across(allowance.sites.length)}, and ${asked} are asked. Pause one first, or ${words.more("asks")}.`);
}

/** A question's place as the plans count it: its own country and language, or the brand's home one. */
export const placeOf = (question: { market?: { country: string } | null; language?: string | null }) => `${question.market?.country.toUpperCase() ?? ""}|${question.language?.toLowerCase() ?? ""}`;

/** Refuses a question in one more country or language than the plan covers. The home one always counts. */
export function checkPlaces(limits: Limits, questions: { market?: { country: string } | null; language?: string | null; paused?: boolean }[], added: { country: string | null; language: string | null }) {
  const place = placeOf({ market: added.country ? { country: added.country } : null, language: added.language });
  const places = new Set(["|", ...questions.filter((question) => !question.paused).map(placeOf)]);
  if (places.has(place) || places.size < limits.places) return;
  if (!sellsPlans()) {
    throw new DraftRefused(
      limits.places === 1
        ? "Your limit is one country and language. Ask whoever runs this server for more."
        : `Your limit is ${limits.places} countries and languages, and ${places.size} are in use, the usual one included. Pause the questions in one of them first, or ask whoever runs this server for more.`,
    );
  }
  throw new DraftRefused(
    limits.places === 1
      ? "Your plan asks in one country and language. Move to Growth or Pro to ask from others too."
      : `Your plan covers ${limits.places} countries and languages, and ${places.size} are in use, the usual one included. Pause the questions in one of them first, or move to a plan with more.`,
  );
}

/** Refuses one more competitor than the plan tracks. */
export function checkCompetitorRoom(limits: Limits, tracked: number) {
  if (limits.competitors === null || tracked < limits.competitors) return;
  const words = planWords();
  throw new DraftRefused(`${words.your} ${sellsPlans() ? "tracks" : "is"} ${limits.competitors} competitors, and ${tracked} are tracked. Remove one first, or ${words.more("tracks")}.`);
}

/** The allowance, asked by the server for a brand whose plan it has to look up. */
export async function allowanceOf(sql: Sql, organizationId: string, now = new Date()) {
  const [row] = await withRetry(() => sql`select plan, trial_started_at from workspaces where organization_id = ${organizationId}`);
  return allowanceFor(sql, organizationId, ((row?.plan as PlanKey | null) ?? "free_check") as PlanKey, now, row?.trial_started_at ? new Date(row.trial_started_at) : null);
}
