import fs from "node:fs";
import path from "node:path";
import {
  apiBriefer,
  applyBrief,
  BRIEF_FILE,
  BriefError,
  briefWorstCase,
  monthSpending,
  readPages,
  writeBrief,
  type Briefer,
  type BriefApplied,
  type Fetcher,
} from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { loadEnv } from "./lib/env.ts";
import { noLinks, onWorkspace, record, RUN_ACTOR, type Actor } from "./drafts.ts";
import { limitsFor } from "./plans.ts";
import { clearReports } from "./report-cache.ts";
import { hasWorkspace, insideWorkspace, workspaceDir, type PlanKey } from "./workspaces.ts";

/* ---------------------------------------------------------------
   The brand brief, read from a brand's site: when it signs up (beside
   the site's first audit), and again when someone asks; the daily run
   reads it monthly by itself. A free check never gets one: it keeps its
   one-page draft.

   The pages are read and the one call made without holding the
   workspace, so the welcome steps save meanwhile; what was found is
   then filed by the kit under the workspace's lock, against the files
   as they are by then. What it costs is in the workspace's log, so it
   counts against the plan's caps like the writing.

   While it reads, sources/brief-progress.json says which pages are in.
   --------------------------------------------------------------- */

const PROGRESS_FILE = "sources/brief-progress.json";
/** A reading older than this died with its server: it holds nobody up. */
const STALE_MS = 5 * 60_000;

export type BriefProgress = { startedAt: string; pages: { url: string; title: string }[] };
export type BriefOutcome = { outcome: "done" | "skipped" | "failed"; detail: string; costUsd: number; applied?: BriefApplied };

/** The reading under way now, with the pages read so far; null when there is none. */
export function briefProgress(organizationId: string, now = new Date()): BriefProgress | null {
  try {
    const progress = JSON.parse(fs.readFileSync(insideWorkspace(workspaceDir(organizationId), PROGRESS_FILE), "utf8")) as BriefProgress;
    return now.getTime() - Date.parse(progress.startedAt) < STALE_MS ? progress : null;
  } catch {
    return null;
  }
}

/** Waits (up to `ms`) while the site is being read, so a new brand's first article is written from its brief. */
export async function waitForBrief(organizationId: string, ms = 3 * 60_000) {
  const until = Date.now() + ms;
  while (briefProgress(organizationId) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 2_000));
}

/**
 * Reads the brand's site and files the brief. Skipped for a free check,
 * with no writing model, while another reading is under way, and when it
 * could go over the plan's caps. A first reading fills what's empty;
 * a later one only proposes (the kit's applyBrief).
 */
export async function readBrandBrief(
  sql: Sql,
  organizationId: string,
  options: { now?: Date; briefer?: Briefer | null; fetcher?: Fetcher; actor?: Actor } = {},
): Promise<BriefOutcome> {
  const now = options.now ?? new Date();
  const skipped = (detail: string): BriefOutcome => ({ outcome: "skipped", detail, costUsd: 0 });
  if (!hasWorkspace(organizationId)) return skipped("no workspace yet");
  const [row] = await withRetry(() => sql`select plan, status from workspaces where organization_id = ${organizationId}`);
  const plan = row?.plan as PlanKey | undefined;
  if (!plan || plan === "free_check") return skipped("a free check keeps its one-page draft");
  if (row.status === "paused") return skipped("work is paused");
  const limits = await limitsFor(sql, organizationId, plan, now);
  const model = limits.writerModel;
  loadEnv();
  const briefer = options.briefer === undefined ? (model === "none" ? null : apiBriefer(model)) : options.briefer;
  if (!briefer) return skipped("no writing model for this brand");
  if (briefProgress(organizationId, now)) return skipped("the site is being read already");

  const dir = workspaceDir(organizationId);
  for (const file of ["sources", BRIEF_FILE, PROGRESS_FILE]) noLinks(dir, file);
  const progressFile = insideWorkspace(dir, PROGRESS_FILE);
  const progress: BriefProgress = { startedAt: now.toISOString(), pages: [] };
  const tell = () => {
    fs.mkdirSync(path.dirname(progressFile), { recursive: true });
    fs.writeFileSync(progressFile, JSON.stringify(progress));
  };
  let costUsd = 0;
  try {
    tell();
    const left = Math.min(limits.caps.perRunUsd, limits.caps.perMonthUsd - (await monthSpending(dir, now)).total);
    const read = await readPages(dir, {
      now,
      fetcher: options.fetcher,
      onPage: (page) => {
        progress.pages.push({ url: page.url, title: page.title });
        tell();
      },
    });
    const found = await writeBrief(dir, read, { briefer, now, mayCost: () => briefWorstCase(model) <= left });
    costUsd = found?.costUsd ?? 0;
    // Paid for by now: a step being saved, or the first run's start, is waited for.
    const applied = await onWorkspace(
      sql,
      organizationId,
      "brief",
      (workspace) => {
        for (const file of ["profile.yaml", "facts.md", "voice.md", "sources", BRIEF_FILE]) noLinks(workspace, file);
        const filed = applyBrief(workspace, read, found, now);
        clearReports(workspace);
        return filed;
      },
      120_000,
    );
    await record(sql, organizationId, options.actor ?? RUN_ACTOR, "business", null, { brief: read.first ? "read" : "read again", pages: read.learned.pages.length, lines: applied.added, proposals: applied.proposals.length });
    return { outcome: "done", detail: `${read.learned.pages.length} pages read; ${read.first ? `${applied.added} lines` : `${applied.proposals.length} changes to look at`}`, costUsd, applied };
  } catch (error) {
    return { outcome: error instanceof BriefError ? "skipped" : "failed", detail: error instanceof Error ? error.message : String(error), costUsd };
  } finally {
    fs.rmSync(progressFile, { force: true });
  }
}
