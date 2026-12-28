import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { lightFile, readLight, stamp, writeLight } from "./light.ts";
import type { BrandToFind } from "./mentions.ts";
import {
  CHECK_FORMAT,
  CheckBusy,
  type AnswerRecord,
  type CallRecord,
  type CheckRecords,
  type CheckRun,
  type CheckStore,
  type ExtractionRecord,
  type FailureRecord,
  type PostedRecord,
} from "./store.ts";

/**
 * Checks as plain files in the workspace:
 *
 *   checks/2026-12-01/
 *     run.json              what was asked: questions, assistants, brands
 *     answers.jsonl         every answer in full, with the pages it cited
 *     mentions.jsonl        the brands each answer named, in order
 *     calls.jsonl           each paid call as it starts, with the most it could cost
 *     posted.jsonl          questions a provider's queue took, with its number for each
 *     failures.jsonl        calls that failed
 *     statements.yaml       wrong statements about you (written by your agent)
 *     search-console.json   Google Search clicks and impressions (optional)
 *
 * The .jsonl files are only ever added to, one JSON object per line, so a
 * check cut off at any moment loses at most the line being written.
 */
export const CHECKS_DIR = "checks";
export const CHECK_FILES = {
  run: "run.json",
  answers: "answers.jsonl",
  extractions: "mentions.jsonl",
  calls: "calls.jsonl",
  posted: "posted.jsonl",
  failures: "failures.jsonl",
  statements: "statements.yaml",
  searchConsole: "search-console.json",
  analytics: "analytics.json",
  bing: "bing.json",
} as const;
/** Locks live in the git-ignored cache folder, so a crashed run never leaves one in git. */
const LOCKS_DIR = path.join("cache", "locks");
/** A lock older than this is taken to be left over from a crash. */
const LOCK_MAX_AGE_MS = 12 * 3600_000;

const CHECK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
/** Lock files this process holds. */
const heldHere = new Set<string>();

export class CheckFileError extends Error {}

function readJsonl<T>(file: string): { items: T[]; damaged: number } {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { items: [], damaged: 0 };
    throw error;
  }
  const items: T[] = [];
  let damaged = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line) as T;
      if (value && typeof value === "object" && typeof (value as { job?: unknown }).job === "string") items.push(value);
      else damaged++;
    } catch {
      damaged++;
    }
  }
  return { items, damaged };
}

/** Replaces a file in one step, so a crash leaves the old or the new version, never half of one. */
function writeWhole(file: string, text: string) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text);
  try {
    fs.renameSync(temp, file);
  } catch {
    // Windows can refuse a rename while another program has the file open.
    fs.writeFileSync(file, text);
    fs.rmSync(temp, { force: true });
  }
}

function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class FileCheckStore implements CheckStore {
  readonly workspace: string;
  readonly root: string;
  /** Files already checked to end with a newline in this process. */
  private readonly ended = new Set<string>();
  /** Each check's run.json as last read: a report asks for it several times. */
  private readonly runs = new Map<string, { stamp: string; text: string }>();

  constructor(workspace: string) {
    this.workspace = path.resolve(workspace);
    this.root = path.join(this.workspace, CHECKS_DIR);
  }

  /** The folder of one check. */
  dir(id: string) {
    if (!CHECK_ID.test(id)) throw new CheckFileError(`"${id}" isn't a check name; use the folder name in ${CHECKS_DIR}/, such as 2026-12-01.`);
    return path.join(this.root, id);
  }

  file(id: string, name: string) {
    return path.join(this.dir(id), name);
  }

  async listChecks(): Promise<string[]> {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const runs: CheckRun[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !CHECK_ID.test(entry.name)) continue;
      const run = await this.loadCheck(entry.name).catch(() => null);
      if (run) runs.push(run);
    }
    return runs
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((run) => run.id);
  }

  async loadCheck(id: string): Promise<CheckRun | null> {
    let text: string;
    try {
      const file = this.file(id, CHECK_FILES.run);
      const now = JSON.stringify(stamp(file));
      const last = this.runs.get(id);
      text = last && last.stamp === now ? last.text : fs.readFileSync(file, "utf8");
      this.runs.set(id, { stamp: now, text });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    let run: CheckRun;
    try {
      run = JSON.parse(text) as CheckRun;
    } catch {
      throw new CheckFileError(`${CHECKS_DIR}/${id}/${CHECK_FILES.run} isn't valid JSON. It is written by Answerkit; restore it from git or delete the check.`);
    }
    if (run.format !== CHECK_FORMAT) {
      throw new CheckFileError(`${CHECKS_DIR}/${id}/${CHECK_FILES.run} is format ${run.format}; this version of Answerkit reads format ${CHECK_FORMAT}.`);
    }
    if (!Array.isArray(run.questions) || !Array.isArray(run.plan) || !Array.isArray(run.brands) || typeof run.createdAt !== "string") {
      throw new CheckFileError(`${CHECKS_DIR}/${id}/${CHECK_FILES.run} is missing its questions, plan or brands.`);
    }
    return { ...run, id };
  }

  async saveCheck(run: CheckRun): Promise<void> {
    fs.mkdirSync(this.dir(run.id), { recursive: true });
    this.runs.delete(run.id);
    writeWhole(this.file(run.id, CHECK_FILES.run), `${JSON.stringify(run, null, 2)}\n`);
  }

  async records(id: string): Promise<CheckRecords> {
    const calls = readJsonl<CallRecord>(this.file(id, CHECK_FILES.calls));
    const answers = readJsonl<AnswerRecord>(this.file(id, CHECK_FILES.answers));
    const extractions = readJsonl<ExtractionRecord>(this.file(id, CHECK_FILES.extractions));
    const failures = readJsonl<FailureRecord>(this.file(id, CHECK_FILES.failures));
    const posted = readJsonl<PostedRecord>(this.file(id, CHECK_FILES.posted));
    return {
      calls: calls.items,
      answers: answers.items,
      extractions: extractions.items,
      failures: failures.items,
      ...(posted.items.length ? { posted: posted.items } : {}),
      damaged: calls.damaged + answers.damaged + extractions.damaged + failures.damaged + posted.damaged,
    };
  }

  /**
   * The records for reading, from the check's compact rows (light.ts). They
   * are made from the stored answers when they're missing, out of date or
   * made without one of `brands`; a check still running is read whole.
   */
  async light(id: string, brands: BrandToFind[] = []): Promise<CheckRecords> {
    const run = await this.loadCheck(id).catch(() => null);
    if (!run || run.status === "running" || run.status === "planned") return this.records(id);
    const sources = [CHECK_FILES.answers, CHECK_FILES.extractions, CHECK_FILES.calls, CHECK_FILES.failures, CHECK_FILES.posted].map((name) => this.file(id, name));
    const target = lightFile(this.workspace, id);
    const wanted = [...run.brands, ...brands];
    const kept = readLight(target, sources, wanted);
    if (kept) return kept;
    const stamps = sources.map(stamp);
    return writeLight(target, sources, stamps, wanted, await this.records(id));
  }

  private append(id: string, name: string, record: object) {
    const file = this.file(id, name);
    let prefix = "";
    if (!this.ended.has(file)) {
      // A crash can cut the last line short; start on a fresh line so the next one is whole.
      try {
        const size = fs.statSync(file).size;
        if (size > 0) {
          const fd = fs.openSync(file, "r");
          const last = Buffer.alloc(1);
          fs.readSync(fd, last, 0, 1, size - 1);
          fs.closeSync(fd);
          if (last[0] !== 0x0a) prefix = "\n";
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        fs.mkdirSync(path.dirname(file), { recursive: true });
      }
      this.ended.add(file);
    }
    fs.appendFileSync(file, `${prefix}${JSON.stringify(record)}\n`);
  }

  async addCall(id: string, record: CallRecord) {
    this.append(id, CHECK_FILES.calls, record);
  }

  async addAnswer(id: string, record: AnswerRecord) {
    this.append(id, CHECK_FILES.answers, record);
  }

  async addExtraction(id: string, record: ExtractionRecord) {
    this.append(id, CHECK_FILES.extractions, record);
  }

  async addPosted(id: string, record: PostedRecord) {
    this.append(id, CHECK_FILES.posted, record);
  }

  async addFailure(id: string, record: FailureRecord) {
    this.append(id, CHECK_FILES.failures, record);
  }

  lockFile(id: string) {
    this.dir(id);
    return path.join(this.workspace, LOCKS_DIR, `check-${id}.lock`);
  }

  async lock(id: string): Promise<() => Promise<void>> {
    const file = this.lockFile(id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const mine = JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString() });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.writeFileSync(file, mine, { flag: "wx" });
        heldHere.add(file);
        return async () => {
          heldHere.delete(file);
          try {
            if (fs.readFileSync(file, "utf8") === mine) fs.rmSync(file, { force: true });
          } catch {
            // Already gone.
          }
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      let held: { pid?: number; host?: string; at?: string } = {};
      try {
        held = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        // Unreadable: treat as left over.
      }
      const age = Date.now() - Date.parse(held.at ?? "");
      const alive =
        Number.isFinite(age) &&
        age < LOCK_MAX_AGE_MS &&
        typeof held.pid === "number" &&
        (held.host !== os.hostname() || (held.pid === process.pid ? heldHere.has(file) : processAlive(held.pid)));
      if (alive) {
        throw new CheckBusy(
          `Check ${id} is already running (process ${held.pid}${held.host && held.host !== os.hostname() ? ` on ${held.host}` : ""}, since ${held.at}). Wait for it to finish, or stop it first.`,
        );
      }
      // Left over from a run that was killed: take it over.
      fs.rmSync(file, { force: true });
    }
    throw new CheckBusy(`Couldn't lock check ${id}; another run may have just started.`);
  }
}
