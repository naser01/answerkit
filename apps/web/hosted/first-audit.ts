import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { domainOf, FILES, latestAudit, loadWorkspace, localDay, runScheduled, WEEKDAYS, writeProfile } from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { loadEnv } from "./lib/env.ts";
import { record, RUN_ACTOR } from "./drafts.ts";
import { hostedSettingsYaml, limitsFor, readPreferences } from "./plans.ts";
import { saveSummary } from "./reports.ts";
import { localSitesAllowed, sitePageFetch, siteFetch } from "./site-fetch.ts";
import { readFirstAudit, type FirstAuditState } from "./progress.ts";
import { hasWorkspace, keyFilesIn, withWorkspaceLock, workspaceDir, WorkspaceBusy } from "./workspaces.ts";

/* ---------------------------------------------------------------
   The site's first audit, while a new sign-up fills in the welcome
   steps. Free: the kit's crawl of public
   pages, no paid call.

   It works on a copy of the workspace, so the steps' saves are never
   kept waiting by a crawl that takes minutes: the copy is made under
   the workspace's lock, the kit's run audits it (only the audit, today,
   as the daily run would), and what the audit made (audit/, crawl/,
   fixes/, its line in log.jsonl) is filed back under the lock, each
   file only where the workspace still has what the copy started from.
   The run's line in log.jsonl tells the first full run that today's
   audit is done, so it isn't made twice.

   workspaces.first_audit says how far it has got ({state, pages,
   score}), for the welcome page to show while it runs.
   --------------------------------------------------------------- */

export { readFirstAudit, type FirstAuditState };

type RunOptions = NonNullable<Parameters<typeof runScheduled>[1]>;

/** A first audit still says "running" after this long only if it died: another may start. */
const STALE_MS = 20 * 60_000;
/** Files the audit never makes, left as the workspace has them. */
const KEEP = new Set<string>([FILES.settings, FILES.profile, FILES.questions, FILES.competitors, FILES.facts, FILES.voice]);

/** Every file under a folder, by its path from there, with a hash of what it holds (links are left out). */
function filesIn(root: string) {
  const out = new Map<string, string>();
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.set(path.relative(root, full).split(path.sep).join("/"), createHash("sha1").update(fs.readFileSync(full)).digest("hex"));
    }
  };
  if (fs.existsSync(root)) walk(root);
  return out;
}

const hashOf = (file: string) => (fs.existsSync(file) ? createHash("sha1").update(fs.readFileSync(file)).digest("hex") : undefined);

/**
 * What the copy's audit made, filed into the workspace (the caller holds
 * its lock): new and changed files where the workspace still has what the
 * copy started from, files the audit removed likewise, and the log's new
 * lines added to the workspace's own.
 */
export function fileBack(dir: string, scratch: string, before: Map<string, string>, logBefore: string) {
  const after = filesIn(scratch);
  let filed = 0;
  for (const [relative, hash] of after) {
    if (KEEP.has(relative) || before.get(relative) === hash) continue;
    if (relative === FILES.log) {
      const added = fs.readFileSync(path.join(scratch, relative), "utf8").slice(logBefore.length).replace(/^\n+/, "");
      const log = path.join(dir, relative);
      const current = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
      if (added.trim()) fs.appendFileSync(log, current && !current.endsWith("\n") ? `\n${added}` : added);
      continue;
    }
    const target = path.join(dir, relative);
    if (hashOf(target) !== before.get(relative)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(scratch, relative), target);
    filed++;
  }
  for (const [relative, hash] of before) {
    if (KEEP.has(relative) || relative === FILES.log || after.has(relative)) continue;
    const target = path.join(dir, relative);
    if (hashOf(target) === hash) fs.rmSync(target, { force: true });
  }
  return filed;
}

async function setState(sql: Sql, organizationId: string, state: FirstAuditState) {
  await withRetry(() => sql`update workspaces set first_audit = ${sql.json(state as never)} where organization_id = ${organizationId}`);
}

export type FirstAuditOutcome = { outcome: "done" | "skipped" | "failed"; detail: string; score?: number; pages?: number };

/**
 * Audits a new sign-up's site while they set up. Skipped when the
 * workspace has an audit already, or one is running. Returns when it's
 * done (call it after the reply).
 */
export async function startFirstAudit(
  sql: Sql,
  organizationId: string,
  options: { now?: Date; auditFetch?: RunOptions["auditFetch"]; publicOnly?: boolean } = {},
): Promise<FirstAuditOutcome> {
  const now = options.now ?? new Date();
  loadEnv();
  if (!hasWorkspace(organizationId)) return { outcome: "skipped", detail: "no workspace yet" };
  const dir = workspaceDir(organizationId);
  if (latestAudit(dir)) return { outcome: "skipped", detail: "it has an audit already" };
  const started: FirstAuditState = { state: "running", pages: 0, startedAt: now.toISOString() };
  const [claimed] = await withRetry(() => sql`
    update workspaces set first_audit = ${sql.json(started as never)}
    where organization_id = ${organizationId}
      and (first_audit is null or first_audit->>'state' <> 'running' or (first_audit->>'startedAt')::timestamptz < ${new Date(now.getTime() - STALE_MS)})
    returning plan, preferences, (select website from organizations where id = ${organizationId}) as website`);
  if (!claimed) return { outcome: "skipped", detail: "a first audit is running already" };

  const scratch = path.join(os.tmpdir(), `answerkit-first-audit-${organizationId.slice(0, 8)}-${randomBytes(4).toString("hex")}`);
  let pages = 0;
  try {
    // The copy, made while nothing else changes the workspace.
    const { before, logBefore } = await withWorkspaceLock(sql, organizationId, "first audit", async () => {
      if (keyFilesIn(dir).length) throw new Error("the workspace holds files that look like keys");
      fs.cpSync(dir, scratch, { recursive: true, filter: (source) => !fs.lstatSync(source).isSymbolicLink() });
      const log = path.join(scratch, FILES.log);
      return { before: filesIn(scratch), logBefore: fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "" };
    }, { waitMs: 30_000 });

    // Today's settings, as the daily run writes them, with only the audit due; the site from the brand if the profile hasn't it yet.
    const limits = await limitsFor(sql, organizationId, claimed.plan, now);
    fs.writeFileSync(
      path.join(scratch, FILES.settings),
      hostedSettingsYaml(limits, { trackToday: null, auditToday: WEEKDAYS[now.getDay()], extras: { searchConsole: null, analytics: null, publish: ["document"] }, preferences: readPreferences(claimed.preferences) }),
    );
    const profile = loadWorkspace(scratch).profile;
    if (!profile.site && claimed.website) writeProfile(scratch, { ...profile, site: claimed.website, domains: profile.domains.length ? profile.domains : [domainOf(claimed.website)] });

    let told = 0;
    const report = await runScheduled(scratch, {
      now,
      envFile: null,
      only: ["audit"],
      onAuditPage: (count) => {
        pages = count;
        // A few writes, not one a page.
        if (count - told >= 3) {
          told = count;
          void setState(sql, organizationId, { ...started, pages: count }).catch(() => {});
        }
      },
      publicOnly: options.publicOnly ?? !localSitesAllowed(),
      pageFetcher: sitePageFetch,
      publishFetcher: siteFetch,
      ...(options.auditFetch ? { auditFetch: options.auditFetch } : {}),
    });
    const step = report.steps.find((item) => item.job === "audit");
    const audit = latestAudit(scratch);
    if (step?.outcome !== "done" || !audit) {
      const detail = step?.detail ?? "the audit didn't run";
      await setState(sql, organizationId, { ...started, state: "failed", pages, finishedAt: new Date().toISOString(), detail: detail.slice(0, 300) });
      return { outcome: "failed", detail };
    }

    // Filed back under the lock. A run holding it (the first run, say) audits for itself: the result here still shows.
    try {
      await withWorkspaceLock(sql, organizationId, "first audit", async () => fileBack(dir, scratch, before, logBefore), { waitMs: 60_000 });
    } catch (error) {
      if (!(error instanceof WorkspaceBusy)) throw error;
    }
    const score = audit.result.score;
    const done: FirstAuditState = { ...started, state: "done", pages: audit.result.pagesAudited, score, finishedAt: new Date().toISOString() };
    await setState(sql, organizationId, done);
    await record(sql, organizationId, RUN_ACTOR, "audit", null, { outcome: "done", by: "first audit", score, pages: done.pages, day: localDay(now) });
    if (latestAudit(dir)) await saveSummary(sql, organizationId, dir, now);
    return { outcome: "done", detail: step.detail, score, pages: done.pages };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await setState(sql, organizationId, { ...started, state: "failed", pages, finishedAt: new Date().toISOString(), detail: detail.slice(0, 300) }).catch(() => {});
    return { outcome: "failed", detail };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Waits (up to `ms`) while a first audit is running, so the first full run doesn't make a second. */
export async function waitForFirstAudit(sql: Sql, organizationId: string, ms = 10 * 60_000) {
  const until = Date.now() + ms;
  for (;;) {
    const [row] = await withRetry(() => sql`select first_audit from workspaces where organization_id = ${organizationId}`);
    const state = readFirstAudit(row?.first_audit);
    if (!state || state.state !== "running" || Date.now() - new Date(state.startedAt).getTime() > STALE_MS || Date.now() > until) return state;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
}
