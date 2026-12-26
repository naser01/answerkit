import { createHash, randomBytes } from "node:crypto";
import { extractionUsd } from "../pricing.ts";
import type { AskResult, Market } from "../providers/types.ts";
import { NO_AI_OVERVIEW } from "../providers/dataforseo.ts";
import { askOn, getSurface, marketTaken, SURFACES, typicalFor, worstCaseFor, type Surface } from "../surfaces.ts";
import type { Workspace } from "../workspace/load.ts";
import { DEFAULT_EXTRACT_MODEL, extractMentions, matchBrand, nameKey, READING, textNames, TONES, type Mention, type TrackedBrand } from "./mentions.ts";
import {
  CHECK_FORMAT,
  jobKey,
  recordsByJob,
  spendOf,
  type CheckQuestion,
  type CheckRecords,
  type CheckRun,
  type CheckStore,
  type MentionRecord,
  type PlanItem,
  type Stage,
} from "./store.ts";

/* ---------------------------------------------------------------
   Planning and running a check.

   A check asks each buyer question several times on each chosen
   assistant and stores every answer, then finds the brands each answer
   names. The queue is worked from what the store already holds, so a
   check can be cut off at any moment (a crash, Ctrl-C, the cap) and
   resumed without asking anything twice.

   Rewritten from the Growth Avenue engine's run queue for the
   CheckStore interface.
   --------------------------------------------------------------- */

/** Within this many days, `check` adds to the latest check instead of starting a new one. */
export const REUSE_DAYS = 7;
/** Tries per job in one run of the queue (each provider call also retries on its own). */
const MAX_TRIES = 3;

/** A stable id for a question: the same text gets the same id in every check. */
export function questionId(text: string) {
  const normal = text.trim().toLowerCase().replace(/\s+/g, " ");
  return `q-${createHash("sha256").update(normal).digest("hex").slice(0, 8)}`;
}

/** Your brand (from profile.yaml) and your competitors (from competitors.yaml). */
export function brandsFromWorkspace(workspace: Pick<Workspace, "profile" | "competitors">): TrackedBrand[] {
  const profile = workspace.profile;
  let domains = profile.domains;
  if (!domains.length && profile.site) {
    try {
      domains = [new URL(profile.site).hostname.replace(/^www\./, "").toLowerCase()];
    } catch {
      domains = [];
    }
  }
  return [
    { name: profile.name, aliases: profile.aliases, domains, role: "self" },
    ...workspace.competitors.map((competitor) => ({
      name: competitor.name,
      aliases: competitor.aliases,
      domains: competitor.domains,
      role: "competitor" as const,
    })),
  ];
}

export type PlanOptions = {
  /** Surface keys; default: the workspace's assistants. */
  surfaces?: string[];
  /** Answers per question per assistant; default: the workspace's setting. */
  answers?: number;
  /** Only the first n questions (of those not paused). */
  questions?: number;
};

/** The buyer questions a new check asks: every question that isn't paused. */
export const askedQuestions = (workspace: Pick<Workspace, "questions">) => workspace.questions.filter((question) => !question.paused);

/** What a check of this workspace would ask. Paused questions are left out. */
export function planFromWorkspace(workspace: Workspace, options: PlanOptions = {}) {
  const active = askedQuestions(workspace);
  const questions: CheckQuestion[] = active.slice(0, options.questions ?? active.length).map((question) => ({
    id: questionId(question.text),
    text: question.text,
    intent: question.intent,
    language: question.language,
    ...(question.topic ? { topic: question.topic } : {}),
    ...(question.tags?.length ? { tags: question.tags } : {}),
  }));
  const surfaces = options.surfaces ?? workspace.settings.assistants;
  const attempts = options.answers ?? workspace.settings.answersPerQuestion;
  const plan: PlanItem[] = surfaces.map((surface) => ({ surface, attempts, questions: questions.map((question) => question.id) }));
  const locale = { location: workspace.settings.keywords.location, language: workspace.settings.keywords.language ?? workspace.profile.languages[0]?.split("-")[0] ?? "en" };
  const market = workspace.settings.market ?? null;
  return { questions, plan, brands: brandsFromWorkspace(workspace), locale, ...(market ? { market } : {}) };
}

/** A new check's name: the day's date, with -2, -3 ... if that day already has one. */
export function newCheckId(existing: string[], now = new Date()) {
  const day = localDay(now);
  if (!existing.includes(day)) return day;
  for (let index = 2; ; index++) if (!existing.includes(`${day}-${index}`)) return `${day}-${index}`;
}

export function localDay(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Whole calendar days from a check's start to `now`, in local time. */
export function ageInDays(run: Pick<CheckRun, "createdAt">, now = new Date()) {
  const start = new Date(run.createdAt);
  const startDay = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((today - startDay) / 86_400_000);
}

/** A new check record. */
export function createRun(params: {
  id: string;
  questions: CheckQuestion[];
  plan: PlanItem[];
  brands: TrackedBrand[];
  extractModel?: string;
  locale?: { location: string; language: string };
  market?: Market | null;
  now?: Date;
}): CheckRun {
  return {
    format: CHECK_FORMAT,
    id: params.id,
    label: params.id,
    createdAt: (params.now ?? new Date()).toISOString(),
    finishedAt: null,
    status: "planned",
    notes: null,
    extractModel: params.extractModel ?? DEFAULT_EXTRACT_MODEL,
    brands: params.brands,
    questions: params.questions,
    plan: params.plan,
    ...(params.locale ? { locale: params.locale } : {}),
    ...(params.market ? { market: params.market } : {}),
  };
}

/**
 * Adds questions and assistants to a check that is being continued.
 * Nothing is removed: what was asked stays part of the check. The brands
 * are refreshed for answers not yet parsed.
 */
export function mergeRun(run: CheckRun, add: { questions: CheckQuestion[]; plan: PlanItem[]; brands: TrackedBrand[] }): CheckRun {
  const questions = [...run.questions];
  for (const question of add.questions) if (!questions.some((known) => known.id === question.id)) questions.push(question);
  const plan = run.plan.map((item) => ({ ...item, questions: [...item.questions] }));
  for (const item of add.plan) {
    const existing = plan.find((known) => known.surface === item.surface);
    if (!existing) {
      plan.push({ ...item, questions: [...item.questions] });
      continue;
    }
    existing.attempts = Math.max(existing.attempts, item.attempts);
    for (const id of item.questions) if (!existing.questions.includes(id)) existing.questions.push(id);
  }
  return { ...run, questions, plan, brands: add.brands };
}

export type Job = { job: string; question: CheckQuestion; surface: string; attempt: number };
export type JobState = Job & { state: "todo" | "parse" | "done" };

/** Every job in the plan, attempt by attempt (so a check cut short covers every question once first). */
export function jobsOf(run: CheckRun): Job[] {
  const byId = new Map(run.questions.map((question) => [question.id, question]));
  const maxAttempts = Math.max(0, ...run.plan.map((item) => item.attempts));
  const jobs: Job[] = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    for (const question of run.questions) {
      for (const item of run.plan) {
        if (attempt > item.attempts || !item.questions.includes(question.id) || !byId.has(question.id)) continue;
        jobs.push({ job: jobKey(item.surface, question.id, attempt), question, surface: item.surface, attempt });
      }
    }
  }
  return jobs;
}

/** Where each job stands: still to ask, asked but not yet parsed, or done. */
export function jobStates(run: CheckRun, records: CheckRecords): JobState[] {
  const { answers, extractions } = recordsByJob(records);
  return jobsOf(run).map((job) => ({
    ...job,
    state: !answers.has(job.job) ? "todo" : extractions.has(job.job) ? "done" : "parse",
  }));
}

export type CostHistory = Map<string, { answers: number; totalUsd: number }> & { extractUsd?: number };

/** What answers actually cost per assistant in earlier checks, for better quotes. */
export function costHistory(all: CheckRecords[]): CostHistory {
  const history: CostHistory = new Map();
  let extractions = 0;
  let extractUsd = 0;
  for (const records of all) {
    for (const answer of records.answers) {
      const entry = history.get(answer.surface) ?? { answers: 0, totalUsd: 0 };
      entry.answers += 1;
      entry.totalUsd += answer.costUsd;
      history.set(answer.surface, entry);
    }
    for (const extraction of records.extractions) {
      extractions += 1;
      extractUsd += extraction.costUsd;
    }
  }
  if (extractions) history.extractUsd = extractUsd / extractions;
  return history;
}

export type Quote = {
  /** Jobs in the check. */
  jobs: number;
  /** Answers already stored and parsed. */
  done: number;
  /** Questions still to ask. */
  toAsk: number;
  /** Answers stored but not yet parsed. */
  toParse: number;
  /** About what the remaining work usually costs. */
  typicalUsd: number;
  /** The most it could cost, by the deliberately high per-call guesses the cap uses. */
  maxUsd: number;
  perAssistant: { surface: string; assistant: string; toAsk: number; typicalUsd: number; maxUsd: number; measured: boolean }[];
};

/** Prices the work a check has left, from list prices or, better, what earlier answers cost. */
export function quoteJobs(states: JobState[], extractModel: string, history: CostHistory = new Map()): Quote {
  const extractTypical = history.extractUsd ?? extractionUsd(extractModel, "typical");
  const extractMax = extractionUsd(extractModel, "worst");
  const perAssistant = new Map<string, Quote["perAssistant"][number]>();
  let typicalUsd = 0;
  let maxUsd = 0;
  let toAsk = 0;
  let toParse = 0;
  for (const job of states) {
    if (job.state === "done") continue;
    if (job.state === "parse") {
      toParse += 1;
      typicalUsd += extractTypical;
      maxUsd += extractMax;
      continue;
    }
    toAsk += 1;
    const surface = getSurface(job.surface);
    const measured = history.get(job.surface);
    const typical = (measured?.answers ? measured.totalUsd / measured.answers : typicalFor(surface)) + extractTypical;
    const most = worstCaseFor(surface) + extractMax;
    typicalUsd += typical;
    maxUsd += most;
    const entry = perAssistant.get(job.surface) ?? {
      surface: job.surface,
      assistant: surface.assistant,
      toAsk: 0,
      typicalUsd: 0,
      maxUsd: 0,
      measured: Boolean(measured?.answers),
    };
    entry.toAsk += 1;
    entry.typicalUsd += typical;
    entry.maxUsd += most;
    perAssistant.set(job.surface, entry);
  }
  return {
    jobs: states.length,
    done: states.filter((job) => job.state === "done").length,
    toAsk,
    toParse,
    typicalUsd,
    maxUsd,
    perAssistant: [...perAssistant.values()],
  };
}

/** The start of the calendar month (UTC) that `now` is in: the monthly cap resets then. */
export function monthStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export type Allowance = {
  /** What may still be spent in this run of the queue. */
  usd: number;
  check: { capUsd: number; spentUsd: number };
  month: { capUsd: number; spentUsd: number };
  /** Which cap is the tighter one. */
  limit: "check" | "month";
};

/** How much a run may spend: the lower of what is left of the per-check cap and of the month's cap. */
export function allowance(params: {
  caps: { perRunUsd: number; perMonthUsd: number };
  check: CheckRecords;
  all: CheckRecords[];
  now?: Date;
  /** Spent this month outside checks (writing through the API), which counts against the monthly cap too. */
  otherMonthUsd?: number;
}): Allowance {
  const checkSpent = spendOf(params.check).total;
  const since = monthStart(params.now);
  const monthSpent = params.all.reduce((sum, records) => sum + spendOf(records, since).total, 0) + (params.otherMonthUsd ?? 0);
  const leftCheck = Math.max(0, params.caps.perRunUsd - checkSpent);
  const leftMonth = Math.max(0, params.caps.perMonthUsd - monthSpent);
  return {
    usd: Math.min(leftCheck, leftMonth),
    check: { capUsd: params.caps.perRunUsd, spentUsd: checkSpent },
    month: { capUsd: params.caps.perMonthUsd, spentUsd: monthSpent },
    limit: leftCheck <= leftMonth ? "check" : "month",
  };
}

/** The mentions an extraction found, matched to the tracked brands. */
export function matchMentions(mentions: Mention[], brands: TrackedBrand[], answerText: string) {
  let position: number | null = null;
  const records: MentionRecord[] = mentions.map((mention, index) => {
    const key = nameKey(mention.name);
    const brand = matchBrand(key, brands);
    if (brand?.role === "self" && position === null) position = index + 1;
    const record: MentionRecord = {
      name: mention.name,
      key,
      kind: mention.kind ?? null,
      recommended: Boolean(mention.recommended),
      brand: brand?.name ?? null,
      role: brand?.role ?? null,
      snippet: String(mention.snippet ?? "").slice(0, 280),
    };
    // Tone and points are kept for tracked brands only, as the reading was asked.
    if (brand && mention.tone !== undefined) {
      record.tone = (TONES as readonly string[]).includes(mention.tone) ? (mention.tone as MentionRecord["tone"]) : null;
      record.points = (mention.points ?? []).slice(0, 4).map((point) => ({
        point: String(point.point ?? "").slice(0, 120),
        theme: point.theme,
        tone: point.tone,
        quote: String(point.quote ?? "").slice(0, 240),
      }));
    }
    return record;
  });
  const self = brands.filter((brand) => brand.role === "self" && brand.name);
  const named = position !== null || self.some((brand) => textNames(answerText, brand));
  return { mentions: records, named, position };
}

export type Asker = (surface: Surface, question: string) => Promise<AskResult>;
export type Extractor = (params: { model: string; question: string; answer: string; brands: Pick<TrackedBrand, "name" | "aliases">[] }) => Promise<{ mentions: Mention[]; costUsd: number; model?: string }>;

export type ProcessOptions = {
  /** USD this run may spend (see allowance()). Jobs that could cross it are not started. */
  budgetUsd: number;
  /** Only ask these assistants (surface keys); the others' jobs wait for a later run. */
  only?: string[];
  concurrency?: number;
  /** Stop starting new jobs when this fires; calls in progress finish and are stored. */
  signal?: AbortSignal;
  /** Stop starting new jobs after this many milliseconds. */
  deadlineMs?: number;
  log?: (line: string) => void;
  /** Told how many of the check's answers are in (asked and read), of all it plans, at the start and after each one. */
  onProgress?: (done: number, total: number) => void;
  /** For tests: how to ask and how to find brands (default: the real providers). */
  ask?: Asker;
  extract?: Extractor;
  now?: () => Date;
};

export type ProcessResult = {
  status: "done" | "stopped" | "failed" | "running";
  /** Why it stopped short, in plain words. */
  reason: string | null;
  asked: number;
  parsed: number;
  failed: number;
  /** Spent in this run, including calls whose cost wasn't recorded. */
  spentUsd: number;
  remaining: number;
};

const callId = () => randomBytes(6).toString("hex");
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Works through a check's queue: asks what hasn't been asked, finds the
 * brands in what hasn't been parsed. Before each paid call it records the
 * call with the most it could cost, and it never starts a call that could
 * take spending past `budgetUsd`.
 */
export async function processCheck(store: CheckStore, id: string, options: ProcessOptions): Promise<ProcessResult> {
  const log = options.log ?? (() => {});
  const now = options.now ?? (() => new Date());
  const ask: Asker = options.ask ?? ((surface, question) => askOn(surface, question, run.locale, run.market));
  // An AI Overview Google didn't show names nobody: no need to pay to read it.
  const extract = options.extract ?? ((params) => (params.answer === NO_AI_OVERVIEW ? Promise.resolve({ mentions: [], costUsd: 0, model: "none" }) : extractMentions(params)));
  const deadline = options.deadlineMs ? Date.now() + options.deadlineMs : Infinity;

  const loaded = await store.loadCheck(id);
  if (!loaded) throw new Error(`There's no check called ${id}.`);
  let run: CheckRun = loaded;
  const extractModel = run.extractModel || DEFAULT_EXTRACT_MODEL;
  const extractMax = extractionUsd(extractModel, "worst");

  run = { ...run, status: "running", finishedAt: null, notes: null };
  await store.saveCheck(run);

  const startRecords = await store.records(id);
  const answerText = new Map<string, string>();
  for (const answer of startRecords.answers) if (!answerText.has(answer.job)) answerText.set(answer.job, answer.text);

  // Parse what was asked but not parsed first, then ask the rest.
  const states = jobStates(run, startRecords);
  const allowed = (job: JobState) => job.state === "parse" || !options.only || options.only.includes(job.surface);
  const queue: (JobState & { tries: number })[] = [
    ...states.filter((job) => job.state === "parse"),
    ...states.filter((job) => job.state === "todo" && allowed(job)),
  ].map((job) => ({ ...job, tries: 0 }));
  const waiting = new Set(states.filter((job) => !allowed(job)).map((job) => job.surface));
  let finished = states.filter((job) => job.state === "done").length;
  options.onProgress?.(finished, states.length);

  let spent = 0;
  let reserved = 0;
  // Jobs being worked on right now (their cost is held in `reserved`).
  let inFlight = 0;
  let asked = 0;
  let parsed = 0;
  let failed = 0;
  let budgetStop = false;
  // Providers that said the account is out of credit: their jobs wait for the next run.
  const outOfCredit = new Set<string>();
  // Finding brands is out of credit: nothing can be finished.
  let extractionOut = false;
  const exhausted = new Set<string>();

  const estimate = (job: JobState) => (job.state === "todo" ? worstCaseFor(getSurface(job.surface)) : 0) + extractMax;
  // Workers waiting for a job in progress to settle, so they can check the cap again.
  let waiters: (() => void)[] = [];
  const nextRelease = () => new Promise<void>((resolve) => waiters.push(resolve));
  const released = () => {
    const waking = waiters;
    waiters = [];
    for (const wake of waking) wake();
  };
  const stopping = () => budgetStop || extractionOut || options.signal?.aborted || Date.now() >= deadline;

  async function call<T>(job: JobState, stage: Stage, maxUsd: number, work: (call: string) => Promise<T>): Promise<T> {
    const ref = callId();
    await store.addCall(id, { call: ref, job: job.job, stage, at: now().toISOString(), maxUsd });
    try {
      return await work(ref);
    } catch (error) {
      await store.addFailure(id, { call: ref, job: job.job, stage, at: now().toISOString(), error: errorText(error).slice(0, 1000) });
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { stage });
    }
  }

  async function parse(job: JobState, text: string) {
    const extraction = await call(job, "extract", extractMax, async (callRef) => {
      const result = await extract({ model: extractModel, question: job.question.text, answer: text, brands: run.brands });
      const matched = matchMentions(result.mentions, run.brands, text);
      await store.addExtraction(id, {
        call: callRef,
        job: job.job,
        at: now().toISOString(),
        model: result.model ?? extractModel,
        costUsd: result.costUsd,
        reading: READING,
        ...matched,
      });
      return { costUsd: result.costUsd, ...matched };
    });
    spent += extraction.costUsd;
    parsed += 1;
    return extraction;
  }

  async function worker() {
    for (;;) {
      if (stopping()) return;
      const index = queue.findIndex((job) => !outOfCredit.has(SURFACES[job.surface]?.provider ?? ""));
      if (index === -1) return;
      const job = queue.splice(index, 1)[0];
      const surface = SURFACES[job.surface];
      if (!surface) {
        exhausted.add(job.job);
        failed += 1;
        log(`FAILED  ${job.job}: unknown assistant ${job.surface}`);
        continue;
      }
      // Hold back the most this job could cost; release each part as its real cost is known.
      let held = estimate(job);
      if (spent + reserved + held > options.budgetUsd) {
        queue.unshift(job);
        // Calls in progress are held at their most; once they settle at their
        // real cost there may be room after all. Only stop when there isn't.
        if (inFlight > 0) {
          await nextRelease();
          continue;
        }
        budgetStop = true;
        return;
      }
      reserved += held;
      inFlight += 1;
      job.tries += 1;
      const tag = `${surface.assistant} #${job.attempt} "${job.question.text.slice(0, 48)}${job.question.text.length > 48 ? "…" : ""}"`;
      try {
        let text = answerText.get(job.job);
        if (job.state === "todo") {
          const result = await call(job, "answer", worstCaseFor(surface), async (callRef) => {
            const answer = await ask(surface, job.question.text);
            await store.addAnswer(id, {
              call: callRef,
              job: job.job,
              question: job.question.id,
              surface: job.surface,
              attempt: job.attempt,
              at: now().toISOString(),
              model: answer.model,
              text: answer.text,
              citations: answer.citations,
              usage: answer.usage,
              searchCalls: answer.searchCalls,
              costUsd: answer.costUsd,
              costSource: answer.costSource,
              latencyMs: answer.latencyMs,
              raw: answer.raw,
              ...(run.market && marketTaken(surface) ? { market: run.market } : {}),
            });
            return answer;
          });
          spent += result.costUsd;
          const askPart = worstCaseFor(surface);
          reserved -= askPart;
          held -= askPart;
          asked += 1;
          text = result.text;
          answerText.set(job.job, text);
          job.state = "parse";
          log(`asked   ${tag} $${result.costUsd.toFixed(4)}, ${result.citations.length} page(s) cited`);
        }
        const extraction = await parse(job, text ?? "");
        job.state = "done";
        finished += 1;
        options.onProgress?.(finished, states.length);
        log(`parsed  ${tag} ${extraction.mentions.length} brand(s), ${extraction.named ? `you're named${extraction.position ? ` (#${extraction.position})` : ""}` : "you're not named"}`);
      } catch (error) {
        const message = errorText(error);
        const stage = (error as { stage?: Stage }).stage;
        if ((error as { code?: string }).code === "NO_CREDITS") {
          if (stage === "extract") {
            if (!extractionOut) log(`STOPPED finding brands: ${message.slice(0, 160)}`);
            extractionOut = true;
          } else {
            if (!outOfCredit.has(surface.provider)) log(`STOPPED ${surface.provider}: ${message.slice(0, 160)}`);
            outOfCredit.add(surface.provider);
          }
          queue.push(job);
        } else if (job.tries < MAX_TRIES) {
          log(`retry   ${tag}: ${message.slice(0, 160)}`);
          queue.push(job);
        } else {
          failed += 1;
          exhausted.add(job.job);
          log(`FAILED  ${tag}: ${message.slice(0, 200)}`);
        }
      } finally {
        reserved -= held;
        inFlight -= 1;
        released();
      }
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 4) }, worker));

  const finalRecords = await store.records(id);
  const left = jobStates(run, finalRecords).filter((job) => job.state !== "done");
  const remaining = left.length;
  const interrupted = Boolean(options.signal?.aborted);
  const status: ProcessResult["status"] =
    remaining === 0
      ? "done"
      : budgetStop || outOfCredit.size || extractionOut || interrupted || left.some((job) => waiting.has(job.surface) && job.state === "todo")
        ? "stopped"
        : left.every((job) => exhausted.has(job.job))
          ? "failed"
          : "running";
  const reason =
    status === "done"
      ? null
      : interrupted
        ? `Interrupted; ${remaining} answer(s) left.`
        : outOfCredit.size || extractionOut
          ? `${[...outOfCredit, ...(extractionOut ? ["Finding brands"] : [])].join(", ")} has no credit left; ${remaining} answer(s) left.`
          : budgetStop
            ? `Stopped before going over the spending cap; ${remaining} answer(s) left.`
            : status === "stopped"
              ? `${remaining} answer(s) wait for ${[...waiting].map((key) => SURFACES[key]?.assistant ?? key).join(", ")}, which can't be asked now.`
              : status === "failed"
              ? `${remaining} answer(s) failed after ${MAX_TRIES} tries.`
              : `Out of time; ${remaining} answer(s) left.`;

  await store.saveCheck({
    ...run,
    status,
    notes: reason,
    finishedAt: status === "running" ? null : now().toISOString(),
  });
  return { status, reason, asked, parsed, failed, spentUsd: spent + spendOf(finalRecords).unrecorded - spendOf(startRecords).unrecorded, remaining };
}
