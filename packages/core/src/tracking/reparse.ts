import { randomBytes } from "node:crypto";
import { extractionUsd } from "../pricing.ts";
import { NO_AI_OVERVIEW } from "../providers/dataforseo.ts";
import { DEFAULT_EXTRACT_MODEL, extractMentions, READING, type TrackedBrand } from "./mentions.ts";
import { matchMentions, type Extractor } from "./run.ts";
import { recordsByJob, type CheckRecords, type CheckRun, type CheckStore } from "./store.ts";

/**
 * Reading past answers again: every answer is kept in full, so a newer
 * reading (tone and the points made, from reading 2) costs only the
 * reading call. Nothing is asked again. Records are only added: the new
 * reading goes beside the old one, and the newest is the one counted.
 */

export type ReparseJob = { check: string; job: string; question: string; text: string; free: boolean };

/** The answers of a check whose newest reading is older than this kit's (all of them with `all`). */
export function reparseJobs(run: CheckRun, records: CheckRecords, options: { all?: boolean } = {}): ReparseJob[] {
  const { answers, extractions } = recordsByJob(records);
  const questions = new Map(run.questions.map((question) => [question.id, question.text]));
  const jobs: ReparseJob[] = [];
  for (const [job, answer] of answers) {
    const reading = extractions.get(job)?.reading ?? (extractions.has(job) ? 1 : 0);
    if (!options.all && reading >= READING) continue;
    const question = questions.get(answer.question);
    if (question === undefined) continue;
    jobs.push({ check: run.id, job, question, text: answer.text ?? "", free: answer.text === NO_AI_OVERVIEW });
  }
  return jobs;
}

export function quoteReparse(jobs: ReparseJob[], model = DEFAULT_EXTRACT_MODEL, measuredUsd?: number) {
  const paid = jobs.filter((job) => !job.free).length;
  const typical = measuredUsd ?? extractionUsd(model, "typical");
  return { answers: jobs.length, paid, typicalUsd: paid * typical, maxUsd: paid * extractionUsd(model, "worst") };
}

export type ReparseResult = { read: number; failed: number; spentUsd: number; left: number; stopped: "budget" | "signal" | null };

/**
 * Reads the jobs again, at most `budgetUsd` (each call counted at the most
 * it could cost until it reports), a few at a time. Each check is locked
 * while it is read, so a check that is running isn't read under it.
 */
export async function reparse(
  store: CheckStore,
  jobs: ReparseJob[],
  options: {
    budgetUsd: number;
    /** The brands to judge: yours and your competitors as they are now (default: each check's own). */
    brands?: TrackedBrand[];
    model?: string;
    extract?: Extractor;
    concurrency?: number;
    now?: () => Date;
    signal?: AbortSignal;
    log?: (line: string) => void;
  },
): Promise<ReparseResult> {
  const now = options.now ?? (() => new Date());
  const extract: Extractor = options.extract ?? ((params) => extractMentions(params));
  const result: ReparseResult = { read: 0, failed: 0, spentUsd: 0, left: jobs.length, stopped: null };
  let committed = 0;
  const byCheck = new Map<string, ReparseJob[]>();
  for (const job of jobs) byCheck.set(job.check, [...(byCheck.get(job.check) ?? []), job]);

  for (const [id, list] of byCheck) {
    if (result.stopped) break;
    const run = await store.loadCheck(id);
    if (!run) continue;
    const model = options.model ?? run.extractModel ?? DEFAULT_EXTRACT_MODEL;
    const most = extractionUsd(model, "worst");
    const brands = options.brands ?? run.brands;
    const release = await store.lock(id);
    try {
      let next = 0;
      const worker = async () => {
        while (next < list.length && !result.stopped) {
          if (options.signal?.aborted) {
            result.stopped = "signal";
            return;
          }
          const job = list[next];
          if (!job.free && result.spentUsd + committed + most > options.budgetUsd) {
            result.stopped = "budget";
            return;
          }
          next += 1;
          const call = `call_${randomBytes(6).toString("hex")}`;
          if (job.free) {
            await store.addExtraction(id, { call, job: job.job, at: now().toISOString(), model: "none", costUsd: 0, reading: READING, named: false, position: null, mentions: [] });
            result.read += 1;
            result.left -= 1;
            continue;
          }
          await store.addCall(id, { call, job: job.job, stage: "extract", at: now().toISOString(), maxUsd: most });
          committed += most;
          try {
            const found = await extract({ model, question: job.question, answer: job.text, brands });
            const matched = matchMentions(found.mentions, brands, job.text);
            await store.addExtraction(id, { call, job: job.job, at: now().toISOString(), model: found.model ?? model, costUsd: found.costUsd, reading: READING, ...matched });
            result.spentUsd += found.costUsd;
            result.read += 1;
            result.left -= 1;
            options.log?.(`read    ${job.job} ${matched.mentions.length} brand(s)${matched.named ? ", you're named" : ""}`);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await store.addFailure(id, { call, job: job.job, stage: "extract", at: now().toISOString(), error: message.slice(0, 1000) });
            result.failed += 1;
            options.log?.(`failed  ${job.job}: ${message.slice(0, 160)}`);
            if (/credit|quota|402|insufficient/i.test(message)) result.stopped = "budget";
          } finally {
            committed -= most;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, Math.min(options.concurrency ?? 4, 8)) }, worker));
    } finally {
      await release();
    }
  }
  return result;
}
