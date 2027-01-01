import fs from "node:fs";
import path from "node:path";
import { allPublished, checksToCollect, FILES, FileCheckStore, isWorkspace, loadPlan, loadPublish, runScheduled, WEEKDAYS, type RunReport } from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import type { Sender } from "./lib/email.ts";
import { loadEnv } from "./lib/env.ts";
import { ConnectionRefused, KIND_NAMES, publishingFor, waitingForRepository, withRepository } from "./connections.ts";
import { articleAddressOf, syncContentApi, type Sync } from "./content-api.ts";
import { record as recordEvent, RUN_ACTOR } from "./drafts.ts";
import { approveHandsOff, type HandsOff } from "./content-control.ts";
import { allowanceFor, runAllowance } from "./allowance.ts";
import { auditDue, hostedSettingsYaml, readPreferences, trialState, type Limits } from "./plans.ts";
import { localSitesAllowed, siteFetch, sitePageFetch } from "./site-fetch.ts";
import { saveSummary } from "./reports.ts";
import { citedPageFetch, rereadOnce, sendCheckEmails, sendDraftEmails, sendTrialNotes, type CheckEmails, type DraftEmails, type Reread, type TrialNotes } from "./tracking.ts";
import { progressWords } from "./progress.ts";
import { sendWeeklyDigest } from "./digest.ts";
import { workOutResults } from "./results.ts";
import { ensureWorkspace, keyFilesIn, withWorkspaceLock, WorkspaceAccessError, WorkspaceBusy, type PlanKey } from "./workspaces.ts";

/* ---------------------------------------------------------------
   Running the kit for an account: the kit's own scheduled run
   (runScheduled) on the account's workspace, one at a time per
   workspace, with our keys and the account's plan.

   - Keys come from this server's environment only. The run reads no
     .env file (envFile: null), and a workspace holding a key file is
     not run at all, so one account's keys can never reach another's run.
   - Before every run the plan's limits are written into the
     workspace's answerkit.yaml, so the kit's caps guard the bill too.
   - Whether today's run starts a check is decided here, from the plan's
     cadence (managed brands: the staff's schedule).
   - Approved drafts go to each website the brand connected, with
     its sign-in opened in memory for the run and handed to the kit.
   - A trial runs only once setup is done, and stops when its three
     articles are written or its days are up (counting only the ones it
     wrote: a workspace from the kit may arrive with some). A self-serve
     workspace's first run includes the site audit.
   - The audit comes a week after the last one, reading up to the
     plan's pages; the weekly crawl asks the site only for what changed.
     It reaches the client's site only on the public internet, on the
     usual port, never through a browser. Within the daily job, the crawl
     stops before the job's time is up and the next call carries on.
   - A brand handed over to Managed from a plan keeps writing as on
     that plan, with the checks staff schedule.
   - Tracking: a check daily, weekly or monthly, as the plan says;
     after it, up to the plan's number of cited pages are read, under
     the same rules as a client's site (no private address, no redirect
     followed, 5 MB and 30 seconds). A finished check emails its summary
     to the brand's client admins. Older answers are read again once
     per brand, within the month's cap.
   - Questions for the apps and for Google go through DataForSEO's queue
    , which can take a quarter of an hour: longer than the daily
     job has. The job posts them and leaves; the next run collects them
     first, whatever the plan's cadence, and that check's emails go then.
     A trial's one check is asked at once instead: people are waiting to
     see it, and it costs about five cents more.
   - What a plan counts by the month (answers, articles, page
     improvements) is counted across the sites of its subscription before
     each run (allowance.ts), and the run gets what's left. A site added
     to a plan runs once its own setup is done.
   - Pages found live: every run asks where each draft sent to the
     site went (the post published, the pull request merged), reads its
     page under the same rules (redirects followed only within the site)
     and records it as live when the page shows the article, in the
     piece's history too.
   - The content API: a brand whose site reads its articles through
     the API has each approved one looked for at the site's article
     address; after the run, what the API gives is compared with its last
     change, and the site's build hook is called once if it differs.
   - The client's own choices (workspaces.preferences): the pace of
     new articles, within the plan's, goes into answerkit.yaml; with
     hands-off approval on, drafts nobody has touched for the chosen days
     and with nothing in the way are approved before the run, which then
     sends them to the site as drafts.
   --------------------------------------------------------------- */

export type WorkspaceRun = {
  organizationId: string;
  name: string;
  outcome: "ran" | "skipped" | "busy" | "refused" | "failed";
  detail: string;
  report?: RunReport;
  emails?: CheckEmails | null;
  /** The email that a draft is ready for review. */
  drafts?: DraftEmails | null;
  reread?: Reread | null;
  /** The content API compared after the run, and the build hook if it changed (null: the brand hasn't set it up). */
  contentApi?: Sync | null;
  /** Drafts approved by hands-off approval before the run. */
  handsOff?: HandsOff[];
};

type Due = { check: boolean; why: string };

/**
 * How a run reaches the client's site for the crawl and llms.txt: the
 * public internet only, on the usual port, never through a browser (a
 * site on this computer only in local tests, as for connections).
 */
export const crawlRules = () => ({ publicOnly: !localSitesAllowed() });

const DAY_MS = 86_400_000;
/** How long a run asked for by name waits for answers still in a queue (the slowest seen took 14 minutes); the daily job doesn't wait. */
const QUEUE_WAIT_MS = 20 * 60_000;

async function latestCheck(dir: string) {
  const store = new FileCheckStore(dir);
  const ids = await store.listChecks();
  return ids.length ? store.loadCheck(ids.at(-1)!) : null;
}

/** Whether a check is due today, from the plan's cadence and the workspace's history. */
async function checkDue(sql: Sql, organizationId: string, plan: PlanKey, limits: Limits, dir: string, now: Date): Promise<Due> {
  if (plan === "free_check") return { check: false, why: "free checks are never scheduled" };
  if (plan === "managed") {
    const [schedule] = await withRetry(() => sql`select cadence, next_run_at from check_schedules where organization_id = ${organizationId}`);
    if (!schedule || schedule.cadence === "off") return { check: false, why: "checks are off for this brand" };
    if (schedule.next_run_at && new Date(schedule.next_run_at) > now) return { check: false, why: `next check ${new Date(schedule.next_run_at).toISOString().slice(0, 10)}` };
    return { check: true, why: `${schedule.cadence} check due` };
  }
  const latest = await latestCheck(dir);
  if (!latest) return { check: true, why: "first check" };
  const days = (now.getTime() - Date.parse(latest.createdAt)) / DAY_MS;
  const every = limits.checks === "daily" ? 1 : limits.checks === "weekly" ? 7 : limits.checks === "monthly" ? 28 : Infinity;
  return days >= every - 0.5 ? { check: true, why: `${limits.checks} check due` } : { check: false, why: `last check ${latest.id}` };
}

/**
 * Managed brands with no check due are only run to finish a check that was
 * cut off (never one stopped on purpose) or to collect answers already
 * paid for from a queue, unless they write (a brand
 * handed over from a plan keeps writing every day).
 */
async function worthRunning(plan: PlanKey, due: Due, limits: Limits, dir: string, now: Date, articleAddress: string | null) {
  if (plan !== "managed" || due.check || limits.perWeek > 0) return true;
  // A draft sent to the site and not live yet: the run looks for its page (free).
  if (allPublished(dir).some((record) => !record.live && (record.targets.wordpress || record.targets.webflow || record.targets.repo))) return true;
  // An approved article the site reads through the API: the run looks for it at the site's article address (free).
  if (articleAddress && (loadPlan(dir)?.pieces ?? []).some((piece) => piece.status === "approved")) return true;
  if ((await checksToCollect(new FileCheckStore(dir))).length) return true;
  const latest = await latestCheck(dir);
  return Boolean(latest && latest.status === "running" && now.getTime() - Date.parse(latest.createdAt) < 7 * DAY_MS);
}

/** Each page a run found live, in its piece's history: by the run (no person; this server's service). */
export async function recordFoundLive(sql: Sql, organizationId: string, dir: string, steps: RunReport["steps"]) {
  for (const step of steps) {
    if (step.job !== "live" || step.outcome !== "done" || !step.piece) continue;
    const record = loadPublish(dir, step.piece);
    if (record?.live) await recordEvent(sql, organizationId, RUN_ACTOR, "live", step.piece, { url: record.live.url, date: record.live.date, by: "run", readable: record.liveCheck?.outcome !== "unreadable" });
  }
}

/**
 * One run of the kit on one account's workspace. `check: true` starts a
 * check today whatever the cadence (the staff's "check now"); `capUsd`
 * lowers the plan's per-run cap for this run (never raises it);
 * `includePaused` runs a paused workspace too (a run asked for by
 * name; the daily job never sets it); `untilMs` is when the run must end
 * (the daily job's time), which the audit's crawl stops before.
 */
export async function runWorkspace(
  sql: Sql,
  organizationId: string,
  options: { now?: Date; check?: boolean; capUsd?: number; log?: (line: string) => void; waitMs?: number; holder?: string; includePaused?: boolean; untilMs?: number; send?: Sender } = {},
): Promise<WorkspaceRun> {
  loadEnv(); // the server's keys, into this process's environment
  const now = options.now ?? new Date();
  const log = options.log ?? (() => {});
  const [org] = await withRetry(() => sql`
    select o.id, o.name, o.kind, o.website, w.plan, w.status, w.setup_done_at, w.trial_started_at, w.trial_written_before, w.managed_from, w.preferences, w.covered_by
    from organizations o left join workspaces w on w.organization_id = o.id
    where o.id = ${organizationId}`);
  if (!org) throw new Error(`No organization ${organizationId}`);
  const base = { organizationId: org.id as string, name: org.name as string };
  if (org.status === "paused" && !options.includePaused) return { ...base, outcome: "skipped", detail: "workspace paused" };

  const { dir, row } = await ensureWorkspace(sql, org);
  try {
    return await withWorkspaceLock(sql, org.id, options.holder ?? "scheduled run", async (say) => {
      // A workspace never holds keys. One that does (say, brought in from a laptop) is not run until it's cleaned.
      const keyFiles = keyFilesIn(dir);
      if (keyFiles.length) return { ...base, outcome: "refused" as const, detail: `holds files that look like keys (${keyFiles.join(", ")}); not run` };

      if (row.plan === "trial") {
        if (!org.setup_done_at) return { ...base, outcome: "skipped" as const, detail: "setup isn't finished" };
        const trial = trialState(dir, org.trial_started_at ? new Date(org.trial_started_at) : null, now, org.trial_written_before ?? 0);
        if (trial.over) return { ...base, outcome: "skipped" as const, detail: `the trial is over (${trial.why}); it continues on a plan` };
      }
      if (org.covered_by && !org.setup_done_at) return { ...base, outcome: "skipped" as const, detail: "setup isn't finished" };
      const allowance = await allowanceFor(sql, org.id, row.plan, now, org.trial_started_at ? new Date(org.trial_started_at) : null);
      const { limits, newPieces, fixes, improvements, rewrites } = runAllowance(allowance, org.id);
      if (options.capUsd !== undefined) {
        limits.caps = { perRunUsd: Math.min(limits.caps.perRunUsd, options.capUsd), perMonthUsd: limits.caps.perMonthUsd };
      }
      const due = options.check ? { check: true, why: "check requested" } : await checkDue(sql, org.id, row.plan, limits, dir, now);
      const articleAddress = await articleAddressOf(sql, org.id);
      // The sign-ins, opened for the run; a repository's token asked for, which is also its daily check
      // (an app uninstalled or a grant revoked shows on the Website page), whether the run goes ahead or not.
      const site = await publishingFor(sql, org.id);
      for (const line of site.skipped) log(`  not sending to ${line}`);
      if (!(await worthRunning(row.plan, due, limits, dir, now, articleAddress))) return { ...base, outcome: "skipped" as const, detail: due.why };

      const [connection] = await withRetry(() => sql`select ga4_property_id, gsc_site_url from analytics_connections where organization_id = ${org.id}`);
      // Self-serve plans, and brands handed over to Managed from one, write and audit.
      const writes = row.plan === "trial" || row.plan === "starter" || row.plan === "growth" || row.plan === "pro" || Boolean(org.managed_from);
      // The client's own choices (Settings → Content): the pace within the plan's, and hands-off approval.
      const preferences = readPreferences(org.preferences);
      const settings = hostedSettingsYaml(limits, {
        trackToday: due.check ? WEEKDAYS[now.getDay()] : null,
        daily: limits.checks === "daily",
        auditToday: writes && limits.audit && auditDue(dir, now) ? WEEKDAYS[now.getDay()] : null,
        extras: { searchConsole: connection?.gsc_site_url ?? null, analytics: connection?.ga4_property_id ?? null, publish: site.targets },
        preferences: writes ? preferences : undefined,
        fixes,
      });
      fs.writeFileSync(path.join(dir, FILES.settings), settings);
      // Drafts nobody has touched for the chosen days, with nothing in the way, are approved before the run, so it sends them on.
      const handsOff = writes ? await approveHandsOff(sql, org.id, dir, preferences, now) : [];
      for (const item of handsOff) log(`  hands-off: approved ${item.piece} after ${item.days} days without a comment`);

      log(`${org.name}: ${due.why}`);
      const run = (repoPath?: string) =>
        runScheduled(dir, {
          now,
          envFile: null,
          questions: limits.questions,
          // The month's articles left on the plan: a revision isn't one, nor a draft that failed.
          ...(newPieces === undefined ? {} : { newPieces }),
          // The month's improvements left, and how many of them may be whole rewrites.
          ...(improvements === undefined ? {} : { improvements }),
          ...(rewrites === undefined ? {} : { rewrites }),
          // Cited pages, research and a site's colours are read under the rules for clients' sites, up to the plan's number.
          citedPages: limits.citedPages,
          fetcher: citedPageFetch,
          // A new self-serve account's first run writes its first article that day (the trial starts with one).
          firstPieceToday: writes,
          log: (line) => log(`  ${line}`),
          // How far it has got, on the lock, for the pages that show a run (the first run's live list).
          onProgress: (progress) => say(progressWords(progress)),
          // A client's site is reached only through the guarded fetch (no private addresses, no redirects).
          publishFetcher: siteFetch,
          // The brand's own pages (one found live, one a fix reads): the same rules, redirects followed only within the site.
          pageFetcher: sitePageFetch,
          // A site that reads its articles through the content API: each approved one is looked for at its address there.
          ...(articleAddress ? { articleAddress } : {}),
          ...crawlRules(),
          ...(options.untilMs ? { deadline: new Date(options.untilMs) } : {}),
          queue: row.plan === "trial" ? false : { waitMs: options.untilMs ? 0 : QUEUE_WAIT_MS },
          publish: {
            ...site.options,
            ...(repoPath && site.repository
              ? { repo: { path: repoPath, base: site.repository.settings.base, contentDir: site.repository.settings.folder ?? undefined, format: site.repository.settings.format } }
              : {}),
          },
        });
      // The repository is cloned only when an approved draft waits for it on a writing day;
      // if it can't be cloned, the run goes ahead without it (the draft waits for the next one).
      const repo = site.repository;
      let report: RunReport | null = null;
      if (repo && limits.writeDays.includes(WEEKDAYS[now.getDay()]) && waitingForRepository(dir)) {
        try {
          report = await withRepository(repo.settings, repo.token, (repoPath) => run(repoPath), undefined, repo.kind);
        } catch (error) {
          if (report || !(error instanceof ConnectionRefused)) throw error;
          log(`  not sending to ${KIND_NAMES[repo.kind]} today: ${error.message}`);
        }
      }
      report ??= await run();
      for (const step of report.steps) log(`  ${step.job}${step.piece ? ` ${step.piece}` : ""}: ${step.outcome}, ${step.detail}`);
      await recordFoundLive(sql, org.id, dir, report.steps);

      // A run may first collect an earlier check's answers from a queue, then start today's: one step each.
      const checks = report.steps.filter((step) => step.job === "check");
      const checked = checks.at(-1);
      const finished = checks.filter((step) => step.outcome === "done");
      if (row.plan === "managed") {
        if (due.check && !options.check) {
          const [schedule] = await withRetry(() => sql`select cadence from check_schedules where organization_id = ${org.id}`);
          const interval = schedule?.cadence === "weekly" ? "7 days" : "1 month";
          // A check that couldn't start (say, the month's budget is used up) is tried again tomorrow.
          const next = checked?.outcome === "done" || checked?.outcome === "stopped" ? interval : "1 day";
          await withRetry(() => sql`update check_schedules set next_run_at = ${now} + ${next}::interval where organization_id = ${org.id}`);
        }
      }

      // Older answers read again once, with what's left of this run's cap and the month's.
      let reread: Reread | null = null;
      try {
        reread = await rereadOnce(sql, org.id, dir, limits.caps, { now, spentUsd: report.spentUsd, log: (line) => log(`  reread: ${line}`) });
        if (reread.outcome !== "skipped" || !/already/.test(reread.detail)) log(`  reread: ${reread.outcome}, ${reread.detail}`);
      } catch (error) {
        log(`  reread: failed, ${error instanceof Error ? error.message : String(error)}`);
      }

      await withRetry(() => sql`
        update workspaces set last_run = ${sql.json({ day: report.day, steps: report.steps, spentUsd: report.spentUsd + (reread?.spentUsd ?? 0) } as never)}, last_run_at = ${now}
        where organization_id = ${org.id}`);
      await saveSummary(sql, org.id, dir, now);

      // Results: the kit's proof, worked out after the run, as `answerkit proof` does (it files the re-checks' results).
      try {
        if ((await new FileCheckStore(dir).listChecks()).length) {
          const proof = await workOutResults(dir, now);
          log(`  results: ${proof.checks.length} check(s), ${proof.published.length} published, ${proof.didntWork.length} that didn't work`);
        }
      } catch (error) {
        log(`  results: failed, ${error instanceof Error ? error.message : String(error)}`);
      }

      // What the content API gives may have changed (a piece written, published or withdrawn): the site's build hook is called once if so,
      // and again here if its last call failed.
      let contentApi: Sync | null = null;
      try {
        contentApi = await syncContentApi(sql, org.id, { now, retry: true });
        if (contentApi?.changed || contentApi?.called) {
          const again = contentApi.changed ? "" : " again";
          log(`  content API: version ${contentApi.version}${contentApi.called ? `, build hook ${contentApi.ok ? `called${again}` : `failed${again} (${contentApi.detail})`}` : ""}`);
        }
      } catch (error) {
        log(`  content API: failed, ${error instanceof Error ? error.message : String(error)}`);
      }

      // A finished check's summary, to the brand's client admins (a failure here never fails the run).
      let emails: CheckEmails | null = null;
      if (finished.length) {
        const checkId = finished.at(-1)!.check;
        try {
          if (checkId) emails = await sendCheckEmails(sql, org.id, checkId, { now, send: options.send });
          if (emails) log(`  emails: ${emails.summaries} summaries, ${emails.alerts} alerts${emails.skipped ? ` (${emails.skipped})` : ""}`);
        } catch (error) {
          log(`  emails: failed, ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      // A draft written (or revised to answer comments) and waiting for review: one email to the client admins.
      let drafts: DraftEmails | null = null;
      try {
        drafts = await sendDraftEmails(sql, org.id, report.steps, { now, send: options.send });
        if (drafts.pieces.length) log(`  draft emails: ${drafts.sent} sent for ${drafts.pieces.join(", ")}${drafts.skipped ? ` (${drafts.skipped})` : ""}`);
      } catch (error) {
        log(`  draft emails: failed, ${error instanceof Error ? error.message : String(error)}`);
      }
      // On the trial: a note when its last article is written.
      let trialNotes: TrialNotes | null = null;
      if (row.plan === "trial") {
        try {
          trialNotes = await sendTrialNotes(sql, org.id, { now, send: options.send });
          if (trialNotes.sent) log(`  trial note (${trialNotes.note}): ${trialNotes.sent} sent`);
        } catch (error) {
          log(`  trial note: failed, ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return { ...base, outcome: "ran" as const, detail: `${report.steps.length} step(s), ${(report.spentUsd + (reread?.spentUsd ?? 0)).toFixed(4)}`, report, emails, drafts, reread, contentApi, handsOff };
    }, { waitMs: options.waitMs ?? 0 });
  } catch (error) {
    if (error instanceof WorkspaceBusy) return { ...base, outcome: "busy", detail: error.message };
    if (error instanceof WorkspaceAccessError) return { ...base, outcome: "refused", detail: error.message };
    return { ...base, outcome: "failed", detail: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The daily job: every active workspace, one after another. Stops
 * starting new ones near `untilMs`; what's left runs next time (a check
 * cut off is finished by the next run, nothing asked twice).
 */
export async function runDue(sql: Sql, options: { now?: Date; untilMs?: number; log?: (line: string) => void } = {}) {
  const log = options.log ?? (() => {});
  const rows = await withRetry(() => sql`
    select w.organization_id, o.name, w.plan from workspaces w join organizations o on o.id = w.organization_id
    where w.status = 'active' and w.plan <> 'free_check'
    order by w.last_run_at nulls first, o.name`);
  const results: WorkspaceRun[] = [];
  for (const row of rows) {
    if (options.untilMs && Date.now() > options.untilMs - 60_000) {
      log(`${row.name}: left for the next run (out of time)`);
      continue;
    }
    const result = await runWorkspace(sql, row.organization_id, { now: options.now, log, untilMs: options.untilMs });
    if (result.outcome !== "ran") log(`${row.name}: ${result.outcome}, ${result.detail}`);
    // A trial that didn't run today still hears, three days before its end. Once each: sendLogged keeps it so.
    if (result.outcome !== "ran" && row.plan === "trial") {
      const notes = await sendTrialNotes(sql, row.organization_id, { now: options.now }).catch((error: unknown) => {
        log(`${row.name}: trial note failed, ${error instanceof Error ? error.message : String(error)}`);
        return null;
      });
      if (notes?.sent) log(`${row.name}: trial note (${notes.note}), ${notes.sent} sent`);
    }
    // Mondays, after the run (or the day it didn't run): the week, to the client admins who take it. Once a week: sendLogged keeps it so.
    if ((options.now ?? new Date()).getDay() === 1) {
      const digest = await sendWeeklyDigest(sql, row.organization_id, { now: options.now }).catch((error: unknown) => {
        log(`${row.name}: weekly digest failed, ${error instanceof Error ? error.message : String(error)}`);
        return null;
      });
      if (digest?.sent) log(`${row.name}: weekly digest, ${digest.sent} sent`);
    }
    results.push(result);
  }
  return results;
}

/** True if the organization's workspace exists (for pages that show "no checks yet"). */
export function workspaceReady(dir: string) {
  return isWorkspace(dir);
}
