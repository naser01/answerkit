import type { RunProgress } from "@answerkit/core";

/* ---------------------------------------------------------------
   How far a run has got, in the words the workspace's lock carries: the runner turns the kit's onProgress into "check 6
   of 10", "draft <piece>", "audit 34 pages", and the pages that show a
   run (the first run's live list) read them back.

   The lock's holder is "<holder>: <progress>", and workspace_busy
   gives it up to " (": the words never hold a bracket.
   --------------------------------------------------------------- */

export type RunJob = RunProgress["job"];

export type ReadProgress = {
  /** Who holds the workspace: "first run", "scheduled run", "revise <piece>"… */
  holder: string;
  job: RunJob | null;
  piece?: string;
  done?: number;
  total?: number;
};

const JOBS: readonly RunJob[] = ["check", "plan", "topics", "research", "draft", "improve", "revise", "publish", "live", "fix", "audit", "llms", "brief"];
const PIECE = /^[a-z0-9][a-z0-9-]{0,120}$/;

/** The kit's progress, as words for the lock. */
export function progressWords(progress: RunProgress): string {
  if (progress.job === "audit") return `audit ${progress.done ?? 0} pages`;
  if (typeof progress.done === "number" && typeof progress.total === "number") return `${progress.job} ${progress.done} of ${progress.total}`;
  if (progress.piece && PIECE.test(progress.piece)) return `${progress.job} ${progress.piece}`;
  return progress.job;
}

/** What holds the workspace, read back from workspace_busy ("first run: check 6 of 10"). */
export function readProgress(busy: string | null): ReadProgress | null {
  if (!busy) return null;
  const at = busy.indexOf(": ");
  if (at < 0) return { holder: busy, job: null };
  const holder = busy.slice(0, at);
  const words = busy.slice(at + 2).trim().split(/\s+/);
  const job = JOBS.find((name) => name === words[0]) ?? null;
  if (!job) return { holder, job: null };
  const out: ReadProgress = { holder, job };
  const counted = /^(\d+) of (\d+)$/.exec(words.slice(1).join(" "));
  if (counted) {
    out.done = Number(counted[1]);
    out.total = Number(counted[2]);
  } else if (job === "audit" && /^\d+$/.test(words[1] ?? "")) {
    out.done = Number(words[1]);
  } else if (words[1] && PIECE.test(words[1])) {
    out.piece = words[1];
  }
  return out;
}

/** The holder's name alone, without how far it has got: a page redraws when the work changes, not at every step. */
export function holderOf(busy: string | null): string | null {
  return busy === null ? null : busy.split(": ")[0];
}

/** The site's first audit, as workspaces.first_audit has it (hosted/first-audit.ts writes it). */
export type FirstAuditState = {
  state: "running" | "done" | "failed";
  pages: number;
  startedAt: string;
  finishedAt?: string;
  score?: number;
  detail?: string;
};

export function readFirstAudit(value: unknown): FirstAuditState | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (item.state !== "running" && item.state !== "done" && item.state !== "failed") return null;
  return {
    state: item.state,
    pages: typeof item.pages === "number" ? item.pages : 0,
    startedAt: typeof item.startedAt === "string" ? item.startedAt : new Date(0).toISOString(),
    ...(typeof item.finishedAt === "string" ? { finishedAt: item.finishedAt } : {}),
    ...(typeof item.score === "number" ? { score: item.score } : {}),
    ...(typeof item.detail === "string" ? { detail: item.detail } : {}),
  };
}
