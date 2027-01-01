import { buildProof, latestProof, loadPlan, loadTracking, matchKey, saveProof, type Dashboard, type PageHistory, type Proof } from "@answerkit/core";
import type { Sql } from "postgres";
import { noLinks, record, screenOrg, DraftRefused, type Actor, type DraftRights, type ScreenOrg } from "./drafts.ts";
import { analyticsStatus, summariesFor, type AnalyticsStatus, type ArticleSummary } from "./portal-data.ts";
import { cachedReport, reportIndex } from "./report-cache.ts";
import { hasWorkspace, keyFilesIn, withWorkspaceLock, WorkspaceAccessError, workspaceDir } from "./workspaces.ts";

/* ---------------------------------------------------------------
   Results: "is this working?", from the kit's own proof
   (`answerkit proof`): the first counted check against the latest,
   each published piece's re-checks at two, four and eight weeks with
   its verdict, the fixes marked done and what moved in the search data
   after them, and what didn't work, said plainly.

   The proof is worked out by the daily job after each run (it files
   the re-checks' results, so a page view never does it), or by Update
   on the screen, under the workspace's lock, as the job does. The
   screen reads the newest saved (the kit's latestProof), beside the
   brand's tracked pages (articles, with their 28 days of visits) and
   the latest check's search and AI-visit figures, as the kit's report
   has them.
   --------------------------------------------------------------- */

export type ResultsScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  /** The newest proof saved; null before the first is worked out. */
  proof: Proof | null;
  /** Every page worked on, with what was done to it and what came of it: the latest plan's (Leave alone shows at once), or the proof's. */
  pages: PageHistory[];
  /** Pages left alone that have no history: nothing of the plan's went live on them. */
  leftAlone: string[];
  /** The newest check with counted answers, and whether the proof was worked out before it (Update brings it up to date). */
  newestCheck: string | null;
  stale: boolean;
  /** The brand's tracked pages, newest first, with their last 28 days. */
  articles: ArticleSummary[];
  analytics: AnalyticsStatus;
  /** The latest check's Google and AI-visit figures, as the kit's report has them (null when not connected or no check). */
  google: Dashboard["data"]["google"];
  visits: Dashboard["data"]["visits"];
};

/** The check a proof's "now" is: its latest, or its baseline when there's only one. */
export const proofCheck = (proof: Proof) => proof.latest?.id ?? proof.baseline?.id ?? null;

/**
 * The brand's results, read as the signed-in user: the database decides
 * whether the brand exists for them, then the workspace is read by the
 * id it returned. Two flights: the brand, then its tracked pages and
 * search connections together.
 */
export async function loadResults(sql: Sql, slug: string, now = new Date()): Promise<ResultsScreen | null> {
  const found = await screenOrg(sql, slug);
  if (!found) return null;
  const { org, rights, dir } = found;
  const [articles, analytics] = await Promise.all([summariesFor(sql, org.id, dir), analyticsStatus(sql, slug)]);
  const empty: ResultsScreen = { org, rights, proof: null, pages: [], leftAlone: [], newestCheck: null, stale: false, articles, analytics, google: null, visits: null };
  if (!hasWorkspace(org.id)) return empty;
  noLinks(dir, "proof");
  noLinks(dir, "checks");
  noLinks(dir, "plan.json");
  noLinks(dir, "tracking.yaml");
  const proof = latestProof(dir);
  const pages = loadPlan(dir)?.pages ?? proof?.pages ?? [];
  const leftAlone = loadTracking(dir).value.leaveAlone.filter((url) => !pages.some((page) => page.pages.includes(matchKey(url))));
  const index = await reportIndex(dir);
  const newestCheck = index.trend.at(-1)?.id ?? null;
  const report = newestCheck ? await cachedReport(dir, newestCheck, { days: null, assistant: null, topic: null }, now) : null;
  const data = report?.answers ? report.dashboard.data : null;
  return {
    ...empty,
    proof,
    pages,
    leftAlone,
    newestCheck,
    stale: Boolean(newestCheck && (!proof || proofCheck(proof) !== newestCheck)),
    google: data?.google ?? null,
    visits: data?.visits ?? null,
  };
}

/** The kit's proof worked out and saved, under the workspace's lock (what the daily job does after its run). */
export async function workOutResults(dir: string, now = new Date()) {
  // What the proof reads and writes: the checks, the published pieces' records, the audits and the fix list.
  for (const file of ["proof", "checks", "content", "audit", "fixes"]) noLinks(dir, file);
  const proof = await buildProof(dir, now);
  saveProof(dir, proof);
  return proof;
}

/**
 * Results → Update: the proof worked out now, as the daily job does
 * after its run. Free (no AI). Refused when there's no check yet, when
 * the workspace is busy, and when it holds files that look like keys.
 */
export async function refreshResults(sql: Sql, organizationId: string, actor: Actor, now = new Date()) {
  if (!hasWorkspace(organizationId)) throw new DraftRefused("This brand has no workspace yet.");
  const proof = await withWorkspaceLock(sql, organizationId, "results", async () => {
    const dir = workspaceDir(organizationId);
    if (keyFilesIn(dir).length) throw new WorkspaceAccessError("The workspace holds files that look like keys.");
    noLinks(dir, "checks");
    if (!(await reportIndex(dir)).checks.length) throw new DraftRefused("There's no check yet, so nothing to compare. Your results start after the first.");
    return workOutResults(dir, now);
  }, { waitMs: 5_000 });
  await record(sql, organizationId, actor, "results", null, { checks: proof.checks.length, published: proof.published.length, fixes: proof.fixes.length });
  return proof;
}
