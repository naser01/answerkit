import fs from "node:fs";
import path from "node:path";
import {
  auditHistory,
  FILES,
  fixWatches,
  latestAudit,
  llmsStatus,
  LLMS_DIR,
  LLMS_FILES,
  loadFixes,
  localDay,
  makeFix,
  pageSuggester,
  REPOSITORY_FIXES,
  repoTokens,
  runScheduled,
  setFixStatus,
  syncFixes,
  unfinishedCrawl,
  useEnvFile as keysFromEnvFile,
  WEEKDAYS,
  WORDPRESS_PLUGIN,
  type AuditResult,
  type FixRecord,
  type LlmsStatus,
  type RunStep,
} from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { loadEnv } from "./lib/env.ts";
import { ConnectionRefused, inConnectedRepository, KIND_NAMES, REQUEST_NAMES, siteScreenParts, TARGET_OF, isKind, type Kind, type SiteFetchers, type SiteScreen } from "./connections.ts";
import { auditChanges, DraftRefused, fixIds, noLinks, orderedFixes, record, screenOrg, type Actor, type AuditChanges, type DraftRights, type OrderedFix, type ScreenOrg } from "./drafts.ts";
import { isLocal } from "./local/mode.ts";
import { hostedSettingsYaml, limitsFor, readPreferences, trialState } from "./plans.ts";
import { saveSummary } from "./reports.ts";
import { localSitesAllowed, sitePageFetch, siteFetch } from "./site-fetch.ts";
import { hasWorkspace, insideWorkspace, keyFilesIn, withWorkspaceLock, workspaceDir, WorkspaceAccessError, WorkspaceBusy } from "./workspaces.ts";

/* ---------------------------------------------------------------
   Site health: what stops the site being found and read,
   in the kit's order of what is at stake, and getting each thing fixed.

   The screens read the workspace's files through the kit (the latest
   audit, fixes.json, the audits on file for the score over time,
   llms.txt's state), asked as the signed-in person so a brand they
   can't read is nothing. The actions change the workspace through the
   kit's own functions, as its commands do:

     Mark done, Ignore, Bring back   setFixStatus   fixes --done/--dismiss/--open
     Open a pull request             makeFix        fixes --make <id> --push
     Check again                     runScheduled, only the audit (and the
                                     llms.txt it makes due)   audit

   each under the workspace's lock, recorded with who did it.
   --------------------------------------------------------------- */

export type HealthTab = "fixes" | "crawlers" | "llms" | "changes";
export const FIX_FILTERS = ["todo", "sent", "done", "ignored", "rewrites"] as const;
export type FixFilter = (typeof FIX_FILTERS)[number];

/** One fix record of a row: a page of it, or the whole of it. */
type RecordView = Pick<FixRecord, "id" | "status" | "url" | "sentAt" | "doneAt" | "confirmedAt" | "reopenedAt" | "foundAt"> & { pullRequest: string | null };

/** A row of the fix list: one cause, in the kit's order, with how far its fix has got. */
export type FixRow = OrderedFix & {
  filter: FixFilter;
  records: RecordView[];
  /** A pull request can be opened for it: a repository is connected and it's a change the kit makes there. */
  pullRequest: boolean;
  /** The fix as made (the kit's steps file), for the latest record sent. */
  steps: string | null;
  /** The latest pull request opened for it. */
  opened: string | null;
  /** Its search numbers for the 28 days before and after it was done, once the audits have them. */
  watch: { before: { clicks: number; impressions: number } | null; after: { clicks: number; impressions: number } | null; state: "watching" | "done" | "no search data"; readyOn: string } | null;
};

export type HealthScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  site: string | null;
  /** The plan audits the site weekly (and makes a fix a day). */
  audits: boolean;
  latest: { day: string; site: string; score: number; pagesAudited: number; counts: Record<string, number>; startedAt: string } | null;
  history: { day: string; score: number }[];
  nextCrawl: string | null;
  /** A crawl under way: Check again's, live, or the weekly one a run stopped and the next carries on. */
  crawling: { pages: number | null; live: boolean } | null;
  /** Check again: whether it can be asked for now, and why not. Null for those who can't ask. */
  check: { can: boolean; why: string | null } | null;
  /** The connected repository's host, for "Open a pull request" (for those who plan the brand's content). */
  repository: { kind: Kind; request: string } | null;
  /** For the tabs: fixes to do, crawlers blocked (from the latest audit). */
  counts: { todo: number; blocked: number } | null;
  fixes: { explanation: string | null; rows: FixRow[]; today: FixRow | null; counts: Record<FixFilter, number> } | null;
  crawlers: { name: string; owner: string; kind: string; robots: string; rule: string | null; blockedPages: string[]; live: string }[] | null;
  changes: AuditChanges | null;
  llms: {
    status: LlmsStatus;
    text: string | null;
    truncated: boolean;
    full: { bytes: number; pages: number } | null;
    install: { kinds: Kind[]; hostedLlms: SiteScreen["hostedLlms"] } | null;
    plugin: { name: string; source: string };
  } | null;
};

const SHOWN_CHARS = 100_000;
const WEEK_MS = 7 * 86_400_000;
const FIX_STEPS = /^fixes\/[\w.-]+\.(md|txt|diff|patch)$/;

/* ---------- Reading every audit, once per change ---------- */

/** The audits folder as it stands: the cache's key, so the score over time and the fixes' numbers are read again only when an audit is added or fixes.json changes. */
function auditsKey(dir: string) {
  const folder = path.join(dir, "audit");
  const names = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort() : [];
  const stamp = (file: string) => {
    try {
      const stat = fs.statSync(file);
      return `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return "-";
    }
  };
  return `${dir}|${names.map((name) => `${name}:${stamp(path.join(folder, name))}`).join(",")}|${stamp(path.join(dir, "fixes", "fixes.json"))}`;
}

const kept = new Map<string, { history: { day: string; score: number }[]; watches: ReturnType<typeof fixWatches> }>();

function auditsRead(dir: string) {
  const key = auditsKey(dir);
  const hit = kept.get(key);
  if (hit) return hit;
  const value = { history: auditHistory(dir).map((item) => ({ day: item.day, score: item.score })), watches: fixWatches(dir) };
  for (const old of [...kept.keys()].filter((item) => item.startsWith(`${dir}|`))) kept.delete(old);
  if (kept.size > 200) kept.delete(kept.keys().next().value!);
  kept.set(key, value);
  return value;
}

/* ---------- The screen ---------- */

function readText(dir: string, relative: string) {
  try {
    return fs.readFileSync(insideWorkspace(dir, relative), "utf8");
  } catch (error) {
    if (error instanceof WorkspaceAccessError) throw error;
    return null;
  }
}

/** Which filter a row is under: a rewrite lives in Content; otherwise how far its fix has got. */
function filterOf(item: OrderedFix): FixFilter {
  if (item.rewrite) return "rewrites";
  if (item.status === "done") return "done";
  if (item.status === "dismissed") return "ignored";
  if (item.status === "sent") return "sent";
  return "todo";
}

/** A brand's Site health, asked as the signed-in user; null if they can't read the brand. */
export async function loadHealth(sql: Sql, slug: string, tab: HealthTab, now = new Date()): Promise<HealthScreen | null> {
  const found = await screenOrg(sql, slug);
  if (!found) return null;
  const { org, rights, dir } = found;
  const audits = org.writes || org.plan === "trial";
  // Those who plan the brand's content: its connections (all of the Website page's parts for llms.txt, the kinds otherwise), read as them.
  const parts = rights.plan && tab === "llms" ? await siteScreenParts(sql, org.id) : null;
  const kinds = parts
    ? parts.connections.map((connection) => connection.kind)
    : rights.plan
      ? (await sql`select kind from website_connections where organization_id = ${org.id}`).map((row) => String(row.kind)).filter(isKind)
      : [];
  const repoKind = kinds.find((kind) => kind === "github" || kind === "gitlab" || kind === "bitbucket") ?? null;
  const repo = repoKind ? { kind: repoKind } : null;
  const base: HealthScreen = {
    org,
    rights,
    site: org.website,
    audits,
    latest: null,
    history: [],
    nextCrawl: null,
    crawling: null,
    check: null,
    repository: repo ? { kind: repo.kind, request: REQUEST_NAMES[repo.kind as "github"] } : null,
    counts: null,
    fixes: null,
    crawlers: null,
    changes: null,
    llms: null,
  };
  const running = org.busy?.startsWith("audit") ? org.busy : null;
  if (!hasWorkspace(org.id)) {
    return { ...base, crawling: running ? { pages: pagesSaid(running), live: true } : null, check: rights.plan ? checkWhy(org, audits, null, running, now) : null };
  }
  for (const part of ["audit", "fixes", "crawl", LLMS_DIR]) noLinks(dir, part);
  const latest = latestAudit(dir);
  const result = latest?.result ?? null;
  const unfinished = unfinishedCrawl(dir);
  const { history, watches } = auditsRead(dir);
  const day = latest?.name.replace(/\.json$/, "") ?? null;
  const screen: HealthScreen = {
    ...base,
    latest: result && day ? { day, site: result.site, score: result.score, pagesAudited: result.pagesAudited, counts: result.counts, startedAt: result.startedAt } : null,
    history,
    // On the person's own computer a crawl comes when they ask, or on their schedule's days.
    nextCrawl: audits && result && org.plan !== "local" ? localDay(new Date(Math.max(Date.parse(result.startedAt) + WEEK_MS, now.getTime()))) : null,
    crawling: running ? { pages: pagesSaid(running), live: true } : unfinished ? { pages: unfinished.pages.length, live: false } : null,
    check: rights.plan ? checkWhy(org, audits, day, running, now) : null,
  };
  if (!result) {
    if (tab === "llms") screen.llms = llmsPart(dir, parts);
    return screen;
  }
  const records = loadFixes(dir).fixes;
  screen.counts = {
    todo: (orderedFixes(result, records)?.items ?? []).filter((item) => filterOf(item) === "todo").length,
    blocked: (result.crawlers ?? []).filter((crawler) => crawler.robots === "blocked").length,
  };
  if (tab === "fixes") screen.fixes = fixesPart(dir, result, records, Boolean(repo), watches);
  if (tab === "crawlers") {
    // Blocked first, then partly blocked, then the rest, as the audit lists them.
    const rank = (robots: string) => (robots === "blocked" ? 0 : robots === "partly blocked" ? 1 : 2);
    screen.crawlers = [...(result.crawlers ?? [])]
      .sort((a, b) => rank(a.robots) - rank(b.robots))
      .map((crawler) => ({ name: crawler.name, owner: crawler.owner, kind: crawler.kind, robots: crawler.robots, rule: crawler.rule ?? null, blockedPages: (crawler.blockedPages ?? []).slice(0, 10), live: crawler.live }));
  }
  if (tab === "changes") screen.changes = auditChanges(result);
  if (tab === "llms") screen.llms = llmsPart(dir, parts);
  return screen;
}

type RunOptions = NonNullable<Parameters<typeof runScheduled>[1]>;

/** "audit: 34 pages" (the lock's name while Check again runs): the count. */
function pagesSaid(busy: string) {
  const match = busy.match(/(\d+) pages?/);
  return match ? Number(match[1]) : null;
}

/** Check again, for those who plan the brand's content: refused while something runs, once the site was audited today, or when the plan doesn't audit. */
function checkWhy(org: ScreenOrg, audits: boolean, day: string | null, running: string | null, now: Date): { can: boolean; why: string | null } {
  if (running) return { can: false, why: "Reading your site now." };
  if (!audits) return { can: false, why: "Your plan doesn't include the site audit." };
  if (org.paused) return { can: false, why: "Your workspace is paused." };
  if (!org.website) return { can: false, why: "Add your website's address in Settings first." };
  if (org.plan !== "local" && day && day === localDay(now)) return { can: false, why: "Checked today already. You can check again tomorrow." };
  if (org.busy) return { can: false, why: "Your workspace is busy with a run. Try again in a few minutes." };
  return { can: true, why: null };
}

function fixesPart(dir: string, result: AuditResult, records: FixRecord[], repository: boolean, watches: ReturnType<typeof fixWatches>): HealthScreen["fixes"] {
  const order = orderedFixes(result, records);
  const byId = new Map(records.map((item) => [item.id, item]));
  const watchById = new Map(watches.map((watch) => [watch.id, watch]));
  const counts = Object.fromEntries(FIX_FILTERS.map((key) => [key, 0])) as Record<FixFilter, number>;
  const items = result.order?.items ?? [];
  const today = localDay(new Date());
  const rows: FixRow[] = (order?.items ?? []).map((item, index) => {
    const source = items[index];
    const mine = fixIds(source).flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
    const sent = [...mine].filter((record) => record.delivery).sort((a, b) => (b.sentAt ?? "").localeCompare(a.sentAt ?? ""))[0] ?? null;
    const watch = mine.map((record) => watchById.get(record.id)).find(Boolean) ?? null;
    const canOpen = repository && REPOSITORY_FIXES.has(source.finding) && mine.some((record) => makeable(record, today));
    const row: FixRow = {
      ...item,
      // How it gets fixed: with a repository connected, a change the kit makes there is a pull request we can open.
      effort: canOpen ? "a pull request we can open for you" : item.effort,
      filter: filterOf(item),
      records: mine.map((record) => ({ id: record.id, status: record.status, url: record.url, sentAt: record.sentAt, doneAt: record.doneAt, confirmedAt: record.confirmedAt, reopenedAt: record.reopenedAt, foundAt: record.foundAt, pullRequest: record.delivery?.pullRequest ?? null })),
      pullRequest: canOpen,
      steps: sent?.delivery && FIX_STEPS.test(sent.delivery.file) ? readText(dir, sent.delivery.file) : null,
      opened: mine.map((record) => record.delivery?.pullRequest).find(Boolean) ?? null,
      watch: watch ? { before: watch.before && { clicks: watch.before.clicks, impressions: watch.before.impressions }, after: watch.after && { clicks: watch.after.clicks, impressions: watch.after.impressions }, state: watch.state, readyOn: watch.readyOn } : null,
    };
    counts[row.filter] += 1;
    return row;
  });
  // Today's fix: the one sent most recently, in the last few days (the daily run makes one a day).
  const recent = localDay(new Date(Date.now() - 3 * 86_400_000));
  const latestSent = records.filter((record) => record.status === "sent" && record.sentAt && record.sentAt >= recent).sort((a, b) => (b.sentAt ?? "").localeCompare(a.sentAt ?? ""))[0];
  const todays = latestSent ? (rows.find((row) => row.records.some((record) => record.id === latestSent.id)) ?? null) : null;
  return { explanation: order?.explanation ?? null, rows, today: todays, counts };
}

/**
 * A record "Open a pull request" can make: one still to do, or one sent as
 * steps before today (a repository connected since, say). Once a day each,
 * so asking again can't spend the writing model's suggestion over and over.
 */
function makeable(record: Pick<FixRecord, "status" | "delivery" | "sentAt">, today: string) {
  return record.status === "open" || (record.status === "sent" && record.delivery?.kind === "steps" && record.sentAt !== today);
}

function llmsPart(dir: string, parts: Awaited<ReturnType<typeof siteScreenParts>> | null): HealthScreen["llms"] {
  const text = readText(dir, `${LLMS_DIR}/${LLMS_FILES.text}`);
  const full = readText(dir, `${LLMS_DIR}/${LLMS_FILES.full}`);
  return {
    status: llmsStatus(dir),
    text: text === null ? null : text.slice(0, SHOWN_CHARS),
    truncated: (text?.length ?? 0) > SHOWN_CHARS,
    full: full === null ? null : { bytes: Buffer.byteLength(full), pages: (full.match(/^Source: \S+$/gm) ?? []).length },
    install: parts ? { kinds: parts.connections.map((connection) => connection.kind), hostedLlms: parts.hostedLlms } : null,
    plugin: { name: WORDPRESS_PLUGIN.name, source: WORDPRESS_PLUGIN.source },
  };
}

/** The whole of llms.txt, for its download (null before it's written). */
export async function llmsFile(sql: Sql, slug: string, file: "text" | "full"): Promise<{ name: string; text: string } | null> {
  const found = await screenOrg(sql, slug);
  if (!found || !hasWorkspace(found.org.id)) return null;
  noLinks(found.dir, LLMS_DIR);
  const text = readText(found.dir, `${LLMS_DIR}/${LLMS_FILES[file]}`);
  return text === null ? null : { name: LLMS_FILES[file], text };
}

/* ---------- Answering a fix ---------- */

/** The row's fix records on the list from the latest audit, found by the row's id (the kit's order item). */
function rowRecords(dir: string, itemId: string) {
  const audit = latestAudit(dir);
  const item = audit?.result.order?.items.find((entry) => entry.id === itemId);
  if (!audit || !item) throw new DraftRefused("That fix isn't on the list from the latest audit any more.");
  const ids = new Set(fixIds(item));
  const records = loadFixes(dir).fixes.filter((record) => ids.has(record.id));
  if (!records.length) throw new DraftRefused(item.effort === "rewrite" ? "That one is a rewrite of the page's text: it's in your content plan." : "That fix isn't on the list from the latest audit any more.");
  return { item, records };
}

const DECISIONS = { done: "done", dismissed: "dismissed", open: "open" } as const;
export type FixDecision = keyof typeof DECISIONS;

/**
 * Mark done, Ignore, Bring back: `answerkit fixes --done`, `--dismiss` or
 * `--open` for each of the row's records (a cause on several pages has one
 * a page). One marked done stays done until a newer audit confirms it or
 * opens it again.
 */
export async function answerFix(sql: Sql, organizationId: string, itemId: string, decision: FixDecision, actor: Actor, now = new Date()) {
  if (!(decision in DECISIONS)) throw new DraftRefused("That isn't something a fix can be.");
  if (!hasWorkspace(organizationId)) throw new DraftRefused("This brand has no workspace yet.");
  const changed = await withWorkspaceLock(sql, organizationId, `fix ${itemId}`.slice(0, 120), async () => {
    const dir = workspaceDir(organizationId);
    if (keyFilesIn(dir).length) throw new WorkspaceAccessError("The workspace holds files that look like keys.");
    noLinks(dir, "fixes");
    noLinks(dir, "audit");
    // The fix list as the latest audit has it (an audit from the kit itself may not have updated it yet), as the command does.
    if (loadFixes(dir).audit !== latestAudit(dir)?.name) syncFixes(dir, now);
    const { item, records } = rowRecords(dir, itemId);
    const ids = records.filter((record) => (decision === "open" ? record.status === "dismissed" || record.status === "done" : record.status !== decision)).map((record) => record.id);
    if (!ids.length) throw new DraftRefused(decision === "done" ? "It's marked done already." : decision === "dismissed" ? "It's ignored already." : "It's on your list already.");
    for (const id of ids) setFixStatus(dir, id, DECISIONS[decision], now);
    return { item, ids };
  }, { waitMs: 5_000 });
  await record(sql, organizationId, actor, "fix", null, { decision, item: itemId, title: changed.item.title, fixes: changed.ids.slice(0, 25), count: changed.ids.length });
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return { title: changed.item.title, count: changed.ids.length };
}

/**
 * "Open a pull request": `answerkit fixes --make <id> --push`, in a fresh
 * clone of the connected repository, for the row's first record still to
 * make (a cause on several pages: one page now, the rest one a day). The
 * suggestion for a title or description is the writing model's, as the
 * daily fix's is, within the plan's caps; none without it.
 */
export async function makeFixNow(
  sql: Sql,
  organizationId: string,
  itemId: string,
  actor: Actor,
  options: { now?: Date; suggest?: NonNullable<Parameters<typeof makeFix>[1]>["suggest"]; pageFetch?: NonNullable<Parameters<typeof makeFix>[1]>["fetcher"] } & SiteFetchers = {},
) {
  const now = options.now ?? new Date();
  if (!hasWorkspace(organizationId)) throw new DraftRefused("This brand has no workspace yet.");
  const dir = workspaceDir(organizationId);
  keysFromEnvFile(null);
  loadEnv();
  const outcome = await withWorkspaceLock(sql, organizationId, `fix ${itemId}`.slice(0, 120), async () => {
    if (keyFilesIn(dir).length) throw new WorkspaceAccessError("The workspace holds files that look like keys.");
    noLinks(dir, "fixes");
    noLinks(dir, "audit");
    noLinks(dir, "crawl");
    const { item, records } = rowRecords(dir, itemId);
    if (!REPOSITORY_FIXES.has(item.finding)) throw new DraftRefused("This fix isn't a change we can make in your repository: its steps say what to change.");
    const today = localDay(now);
    const next = records.find((record) => record.status === "open") ?? records.find((record) => makeable(record, today));
    if (!next) throw new DraftRefused(records.some((record) => record.sentAt === today) ? "It was made today already: its steps or pull request are on the fix." : "There's nothing left to make for this fix.");
    const model = readModel(dir);
    const made = await inConnectedRepository(
      sql,
      organizationId,
      (repository) =>
        makeFix(dir, {
          id: next.id,
          now,
          push: true,
          token: repoTokens({ [repository.kind]: { token: repository.token } }),
          repo: { path: repository.path, base: repository.settings.base, contentDir: repository.settings.folder ?? null, format: repository.settings.format },
          repoFetcher: options.api ?? fetch,
          fetcher: options.pageFetch ?? sitePageFetch,
          suggest: options.suggest !== undefined ? options.suggest : model === "none" ? null : pageSuggester(model),
        }),
      options,
    );
    if (!made) throw new ConnectionRefused("Connect your site's repository first (Settings → Website).");
    if (!made.result) throw new DraftRefused("That fix isn't on the list from the latest audit any more.");
    return { item, record: made.result.record, others: records.length - 1 };
  }, { waitMs: 5_000 });
  const pullRequest = outcome.record.delivery?.kind === "pull request" ? (outcome.record.delivery.pullRequest ?? null) : null;
  await record(sql, organizationId, actor, "fix", null, { decision: "made", item: itemId, title: outcome.item.title, fixes: [outcome.record.id], delivery: outcome.record.delivery?.kind ?? null, pullRequest });
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return { title: outcome.item.title, url: outcome.record.url, delivery: outcome.record.delivery?.kind ?? "steps", pullRequest, others: outcome.others };
}

/** The writing model answerkit.yaml names (the run writes it from the plan). */
function readModel(dir: string) {
  try {
    return fs.readFileSync(path.join(dir, FILES.settings), "utf8").match(/^\s*writer_model:\s*(\S+)/m)?.[1] ?? "none";
  } catch {
    return "none";
  }
}

/* ---------- Check again ---------- */

/** Why Check again can't start now (as the screen says it), asked again as the server before it starts. */
export async function auditRefusal(sql: Sql, organizationId: string, now = new Date()): Promise<string | null> {
  const [row] = await withRetry(() => sql`
    select o.website, w.plan, w.status, w.managed_from, w.setup_done_at,
           (select holder from workspace_locks l where l.organization_id = o.id and l.locked_until > now()) as busy
    from organizations o left join workspaces w on w.organization_id = o.id
    where o.id = ${organizationId}`);
  if (!row) return "There's no such brand.";
  const writes = ["trial", "starter", "growth", "pro", "local"].includes(row.plan) || Boolean(row.managed_from);
  if (!writes) return "Your plan doesn't include the site audit.";
  if (row.status === "paused") return "Your workspace is paused.";
  if (!row.website) return "Add your website's address in Settings first.";
  if (row.plan === "trial" && !row.setup_done_at) return "Finish setting up first: the audit starts with your trial.";
  if (row.busy) return String(row.busy).startsWith("audit") ? "Your site is being read now." : "Your workspace is busy with a run. Try again in a few minutes.";
  // On the person's own computer they may check as often as `answerkit audit` lets them.
  if (row.plan !== "local" && hasWorkspace(organizationId) && latestAudit(workspaceDir(organizationId))?.name === `${localDay(now)}.json`) return "Your site was checked today already. You can check again tomorrow.";
  return null;
}

export type AuditNow = { outcome: "done" | "refused" | "busy" | "failed"; detail: string; score?: number; pages?: number };

/**
 * Check again: the kit's run with only the audit (and llms.txt, which a new
 * crawl makes due), today, as the daily run would audit, holding the
 * workspace as "audit" and saying how many pages it has read so far.
 * Free: no paid call is made. Once a day; refused while anything runs.
 */
export async function auditNow(sql: Sql, organizationId: string, actor: Actor, options: { now?: Date; auditFetch?: RunOptions["auditFetch"]; searchPost?: RunOptions["searchPost"]; publicOnly?: boolean } = {}): Promise<AuditNow> {
  const now = options.now ?? new Date();
  loadEnv();
  const refused = await auditRefusal(sql, organizationId, now);
  if (refused) return { outcome: "refused", detail: refused };
  const [org] = await withRetry(() => sql`
    select o.id, w.plan, w.trial_started_at, w.trial_written_before, w.preferences, w.managed_from
    from organizations o join workspaces w on w.organization_id = o.id where o.id = ${organizationId}`);
  if (!org || !hasWorkspace(organizationId)) return { outcome: "refused", detail: "This brand has no workspace yet." };
  const dir = workspaceDir(organizationId);
  let report: { steps: RunStep[] } | null = null;
  try {
    report = await withWorkspaceLock(sql, organizationId, "audit", async (say) => {
      if (keyFilesIn(dir).length) throw new WorkspaceAccessError("The workspace holds files that look like keys.");
      if (org.plan === "trial") {
        const trial = trialState(dir, org.trial_started_at ? new Date(org.trial_started_at) : null, now, org.trial_written_before ?? 0);
        if (trial.over) throw new DraftRefused(`The trial is over (${trial.why}).`);
      }
      // On the person's own computer: `answerkit audit`, with their settings as they are.
      if (isLocal()) {
        say("0 pages");
        return runScheduled(dir, { now, envFile: null, only: ["audit"], auditNow: true, onAuditPage: (pages) => say(`${pages} ${pages === 1 ? "page" : "pages"}`), ...(options.auditFetch ? { auditFetch: options.auditFetch } : {}) });
      }
      // Today's settings, as the daily run writes them, with the audit due today and nothing else of the day's run.
      const limits = await limitsFor(sql, organizationId, org.plan, now);
      const [connection] = await withRetry(() => sql`select ga4_property_id, gsc_site_url from analytics_connections where organization_id = ${organizationId}`);
      const kinds = (await withRetry(() => sql`select kind from website_connections where organization_id = ${organizationId}`)).map((row) => String(row.kind)).filter(isKind);
      const settings = hostedSettingsYaml(limits, {
        trackToday: null,
        auditToday: WEEKDAYS[now.getDay()],
        extras: { searchConsole: connection?.gsc_site_url ?? null, analytics: connection?.ga4_property_id ?? null, publish: ["document", ...kinds.map((kind) => TARGET_OF[kind])] },
        preferences: readPreferences(org.preferences),
      });
      fs.writeFileSync(path.join(dir, FILES.settings), settings);
      say("0 pages");
      return runScheduled(dir, {
        now,
        envFile: null,
        only: ["audit", "llms"],
        onAuditPage: (pages) => say(`${pages} ${pages === 1 ? "page" : "pages"}`),
        publicOnly: options.publicOnly ?? !localSitesAllowed(),
        pageFetcher: sitePageFetch,
        publishFetcher: siteFetch,
        ...(options.auditFetch ? { auditFetch: options.auditFetch } : {}),
        // For tests: a stand-in for Google, so the audit reads Search Console as it does with the service account.
        ...(options.searchPost ? { searchPost: options.searchPost } : {}),
      });
    });
  } catch (error) {
    if (error instanceof WorkspaceBusy) return { outcome: "busy", detail: "Your workspace is busy with a run. Try again in a few minutes." };
    if (error instanceof DraftRefused) return { outcome: "refused", detail: error.message };
    const detail = error instanceof Error ? error.message : String(error);
    await record(sql, organizationId, actor, "audit", null, { outcome: "failed", detail: detail.slice(0, 300) });
    return { outcome: "failed", detail };
  }
  const step = report.steps.find((item) => item.job === "audit");
  const audit = latestAudit(dir);
  const done = step?.outcome === "done" && audit?.name === `${localDay(now)}.json`;
  const outcome: AuditNow = done
    ? { outcome: "done", detail: step!.detail, score: audit!.result.score, pages: audit!.result.pagesAudited }
    : { outcome: "failed", detail: step?.detail ?? "The audit didn't run." };
  await record(sql, organizationId, actor, "audit", null, { outcome: outcome.outcome, detail: outcome.detail.slice(0, 300), ...(done ? { score: outcome.score, pages: outcome.pages } : {}) });
  await saveSummary(sql, organizationId, dir, now);
  return outcome;
}

/** For the Home's feed and the like: the words for a fix's decision. */
export const FIX_DECISION_WORDS: Record<string, string> = { done: "marked done", dismissed: "ignored", open: "brought back", made: "made" };

/** The kind names, for the screens. */
export { KIND_NAMES };
