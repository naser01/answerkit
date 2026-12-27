import { randomBytes } from "node:crypto";
import { checkingUsd, extractionUsd } from "../pricing.ts";
import { NO_AI_OVERVIEW } from "../providers/dataforseo.ts";
import { checkMentions, DEFAULT_EXTRACT_MODEL, extractMentions, READING, type Checker, type TrackedBrand } from "./mentions.ts";
import { countMentions, type Extractor } from "./run.ts";
import { recordsByJob, type CheckRecords, type CheckRun, type CheckStore } from "./store.ts";

/**
 * Reading past answers again: every answer is kept in full, so a newer
 * reading (tone and the points made, from reading 2; who a name really
 * is, from reading 3) costs only the reading. Nothing is asked again. Records are only added: the new
 * reading goes beside the old one, and the newest is the one counted.
 */

export type ReparseJob = { check: string; job: string; question: string; text: string; free: boolean };

/** The answers of a check whose newest reading is older than this kit's, or left names unchecked (all of them with `all`). */
export function reparseJobs(run: CheckRun, records: CheckRecords, options: { all?: boolean } = {}): ReparseJob[] {
  const { answers, extractions } = recordsByJob(records);
  const questions = new Map(run.questions.map((question) => [question.id, question.text]));
  const jobs: ReparseJob[] = [];
  for (const [job, answer] of answers) {
    const newest = extractions.get(job);
    if (!options.all && newest && !newest.unchecked && (newest.reading ?? 1) >= READING) continue;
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
    /** How names found only in the text are checked (default: the real provider; none with an `extract` of your own). */
    check?: Checker;
    concurrency?: number;
    now?: () => Date;
    signal?: AbortSignal;
    log?: (line: string) => void;
  },
): Promise<ReparseResult> {
  const now = options.now ?? (() => new Date());
  const extract: Extractor = options.extract ?? ((params) => extractMentions(params));
  const check = options.check ?? (options.extract ? null : checkMentions);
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
            await store.addExtraction(id, { call, job: job.job, at: now().toISOString(), model: "none", costUsd: 0, reading: READING, named: false, position: null, mentions: [], found: [] });
            result.read += 1;
            result.left -= 1;
            continue;
          }
          await store.addCall(id, { call, job: job.job, stage: "extract", at: now().toISOString(), maxUsd: most - checkingUsd(model) });
          committed += most;
          try {
            const found = await extract({ model, question: job.question, answer: job.text, brands });
            const counted = await countMentions(store, { id, job: job.job, question: job.question, text: job.text, model, brands, reading: found, check, now });
            await store.addExtraction(id, { call, job: job.job, at: now().toISOString(), model: found.model ?? model, ...counted });
            result.spentUsd += counted.costUsd;
            result.read += 1;
            result.left -= 1;
            options.log?.(`read    ${job.job} ${counted.mentions.length} brand(s)${counted.named ? ", you're named" : ""}`);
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
