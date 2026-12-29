import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { answersSince, FileCheckStore, loadTrend, loadView, monthSpending, monthStart, type CheckRun, type Dashboard, type Mode, type TrendPoint } from "@answerkit/core";
import { insideWorkspace, WorkspaceAccessError } from "./workspaces.ts";

/* ---------------------------------------------------------------
   The kit's report data, kept between views.

   Drawing a report reads every check up to the one asked for, and the
   kit builds the previous check's report too, to tell what's new: on a
   brand with history that is most of a page's time. What it draws
   depends only on files in the workspace, so it's kept in the
   workspace's cache/ folder (left out of bundles and backups) and used
   again until one of those files changes:

   - the list of checks and their trend: until anything under checks/
     changes;
   - a month's answers and spending (Settings → Usage): until a check or
     the run log changes;
   - a report (the kit's Dashboard): for one check, period, assistant,
     topic, way of asking, country and language, until anything it reads changes (checks, the crawl, the
     audit, fixes, published pieces, cited pages, the brand files and
     the settings), for one day at most, and for one version of the kit.

   A link anywhere in what is looked at refuses the workspace, as
   everywhere else (WorkspaceAccessError).
   --------------------------------------------------------------- */

const CACHE_DIR = "cache/portal";
const KEEP_FILES = 60;
const KEEP_MS = 3 * 86_400_000;

/** The installed kit, by its files' contents: a changed kit draws afresh, even under the same version. */
const KIT = (() => {
  try {
    const dist = path.join(/* turbopackIgnore: true */ process.cwd(), "node_modules", "@answerkit", "core", "dist");
    const hash = createHash("sha256");
    for (const file of fs.readdirSync(dist, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".js")).sort()) hash.update(file).update(fs.readFileSync(path.join(dist, file)));
    return hash.digest("hex");
  } catch {
    return "unknown";
  }
})();

type Stamp = { files: number; bytes: number; newest: number };

/** Adds one file or folder (walked) to the stamp; refuses links. */
function add(stamp: Stamp, target: string, deep: boolean) {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) throw new WorkspaceAccessError("Not a workspace file");
  stamp.files += 1;
  stamp.newest = Math.max(stamp.newest, stat.mtimeMs);
  if (stat.isDirectory()) {
    if (!deep) return;
    for (const name of fs.readdirSync(target)) add(stamp, path.join(target, name), true);
  } else stamp.bytes += stat.size;
}

const stampText = (stamp: Stamp) => `${stamp.files}:${stamp.bytes}:${Math.round(stamp.newest)}`;

/** What changes when the checks change. */
function checksStamp(dir: string) {
  const stamp: Stamp = { files: 0, bytes: 0, newest: 0 };
  add(stamp, insideWorkspace(dir, "checks"), true);
  return stampText(stamp);
}

/** What changes when anything the portal's summary is made from changes: a report's files, the pieces, Results and the run log too. */
export function workspaceStamp(dir: string) {
  const stamp: Stamp = { files: 0, bytes: 0, newest: 0 };
  for (const folder of ["content", "proof"]) add(stamp, insideWorkspace(dir, folder), true);
  add(stamp, insideWorkspace(dir, "log.jsonl"), false);
  return `${inputsStamp(dir)}|${stampText(stamp)}`;
}

/** What changes when anything a report reads changes. */
function inputsStamp(dir: string) {
  const stamp: Stamp = { files: 0, bytes: 0, newest: 0 };
  for (const folder of ["checks", "crawl", "crawlers", "audit", "sources/cited", "sources/site"]) add(stamp, insideWorkspace(dir, folder), true);
  for (const file of ["plan.json", "fixes/fixes.json", "profile.yaml", "competitors.yaml", "questions.yaml", "facts.md", "answerkit.yaml", "tracking.yaml"]) add(stamp, insideWorkspace(dir, file), false);
  // Of each piece, only whether and when it went live (publish.json) reaches the report.
  const content = insideWorkspace(dir, "content");
  add(stamp, content, false);
  let pieces: string[] = [];
  try {
    pieces = fs.readdirSync(content);
  } catch {
    pieces = [];
  }
  for (const piece of pieces) {
    add(stamp, path.join(content, piece), false);
    add(stamp, path.join(content, piece, "publish.json"), false);
  }
  return stampText(stamp);
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);

function cacheFolder(dir: string) {
  const folder = insideWorkspace(dir, CACHE_DIR);
  fs.mkdirSync(folder, { recursive: true });
  // Made, or found: either way not a link, all the way down.
  for (const step of ["cache", CACHE_DIR]) {
    if (fs.lstatSync(insideWorkspace(dir, step)).isSymbolicLink()) throw new WorkspaceAccessError("Not a workspace file");
  }
  return folder;
}

function readCache<T>(dir: string, name: string): T | null {
  try {
    const file = insideWorkspace(dir, `${CACHE_DIR}/${name}`);
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) return null;
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (error) {
    if (error instanceof WorkspaceAccessError) throw error;
    return null;
  }
}

function writeCache(dir: string, name: string, value: unknown) {
  try {
    const folder = cacheFolder(dir);
    const file = path.join(folder, name);
    const temporary = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(value));
    fs.renameSync(temporary, file);
    prune(folder);
  } catch (error) {
    if (error instanceof WorkspaceAccessError) throw error;
    // A full disk or a read-only folder only costs speed: the report is drawn each time.
    console.error(`report cache in ${path.basename(dir)}:`, error instanceof Error ? error.message : error);
  }
}

function prune(folder: string) {
  const now = Date.now();
  const files = fs
    .readdirSync(folder)
    .map((name) => {
      const file = path.join(folder, name);
      try {
        return { file, at: fs.lstatSync(file).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((item): item is { file: string; at: number } => item !== null)
    .sort((a, b) => b.at - a.at);
  for (const [index, item] of files.entries()) {
    if (index >= KEEP_FILES || now - item.at > KEEP_MS) fs.rmSync(item.file, { force: true });
  }
}

/**
 * Forgets every report kept for the workspace: after a change the
 * owner made in the portal, the next view draws afresh, even when the
 * change fell within the same instant as the stamp it would replace.
 */
export function clearReports(dir: string) {
  let folder: string;
  try {
    folder = insideWorkspace(dir, CACHE_DIR);
    if (!fs.lstatSync(folder).isDirectory()) return;
  } catch (error) {
    if (error instanceof WorkspaceAccessError) throw error;
    return;
  }
  for (const name of fs.readdirSync(folder)) if (name.startsWith("report-")) fs.rmSync(path.join(folder, name), { force: true });
}

/* ---------- The list of checks ---------- */

export type ReportIndex = {
  /** Every check, oldest first. */
  checks: { id: string; at: string; status: string }[];
  /** The kit's trend: one point per check with counted answers. */
  trend: TrendPoint[];
};

/** The workspace's checks and their trend, kept until a check changes. */
export async function reportIndex(dir: string): Promise<ReportIndex> {
  const name = `index-${hash([KIT, checksStamp(dir)])}.json`;
  const kept = readCache<ReportIndex>(dir, name);
  if (kept) return kept;
  const store = new FileCheckStore(dir);
  const checks: ReportIndex["checks"] = [];
  for (const id of await store.listChecks()) {
    const run = await store.loadCheck(id);
    if (run) checks.push({ id, at: run.createdAt, status: run.status });
  }
  const index = { checks, trend: await loadTrend(store) };
  writeCache(dir, name, index);
  return index;
}

/** One check's own record (its plan says which assistants it asked). */
export async function loadRun(dir: string, checkId: string): Promise<CheckRun | null> {
  return new FileCheckStore(dir).loadCheck(checkId);
}

/* ---------- A month's use ---------- */

export type MonthUse = {
  /** Answers asked this calendar month (UTC), as the kit's own ceiling on answers counts them. */
  answers: number;
  /** What the month cost, as the kit's own monthly cap counts it. Never sent to anyone but staff (hosted/usage.ts). */
  spent: { checks: number; writing: number; keywords: number; total: number };
};

/** This month's answers and spending, kept until a check or the run log changes. */
export async function monthUse(dir: string, now = new Date()): Promise<MonthUse> {
  const since = monthStart(now);
  const log: Stamp = { files: 0, bytes: 0, newest: 0 };
  add(log, insideWorkspace(dir, "log.jsonl"), false);
  const name = `month-${hash([KIT, since.toISOString(), checksStamp(dir), stampText(log)])}.json`;
  const kept = readCache<MonthUse>(dir, name);
  if (kept) return kept;
  const store = new FileCheckStore(dir);
  let answers = 0;
  for (const id of await store.listChecks()) answers += answersSince(await store.light(id), since);
  const use: MonthUse = { answers, spent: await monthSpending(dir, now) };
  writeCache(dir, name, use);
  return use;
}

/* ---------- One report ---------- */

export type ReportChoiceKey = { days: number | null; assistant: string | null; topic: string | null; mode?: Mode | null; country?: string | null; language?: string | null };

export type CachedReport = {
  /** Answers counted in the check (the kit's report for that check alone): none, and there's nothing to show. */
  answers: number;
  dashboard: Dashboard;
};

/**
 * The kit's report data for a check as chosen, without the kit's
 * commands, kept until what it reads changes. Null when the workspace
 * has no such check.
 */
export async function cachedReport(dir: string, checkId: string, choice: ReportChoiceKey, now = new Date()): Promise<CachedReport | null> {
  const store = new FileCheckStore(dir);
  if (!(await store.listChecks()).includes(checkId)) return null;
  const day = now.toISOString().slice(0, 10);
  const name = `report-${hash([KIT, checkId, choice.days, choice.assistant, choice.topic, choice.mode ?? null, choice.country ?? null, choice.language ?? null, day, inputsStamp(dir)])}.json`;
  const kept = readCache<CachedReport>(dir, name);
  // With PORTAL_TIMING=1, each report a page reads is logged: test:speed checks the home reads none.
  if (process.env.PORTAL_TIMING === "1") console.log(`[portal-timing] label=report:${kept ? "kept" : "drawn"} flights=0 queries=0 total=0ms`);
  if (kept) return kept;
  const view = await loadView(store, checkId, now, {
    ...(choice.days ? { days: choice.days } : {}),
    assistant: choice.assistant,
    topic: choice.topic,
    mode: choice.mode ?? null,
    country: choice.country ?? null,
    language: choice.language ?? null,
    commands: false,
  });
  if (!view) return null;
  const report = { answers: view.report.totals.answers, dashboard: view.dashboard };
  writeCache(dir, name, report);
  return report;
}
