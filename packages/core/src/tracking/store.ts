import type { Citation, GoogleLocale, Market, MarketUse, PriceCeiling, Usage } from "../providers/types.ts";
import type { BrandRole, Found, MentionKind, Point, Tone, TrackedBrand } from "./mentions.ts";

/**
 * What an AI visibility check stores, and the interface it is stored
 * through. The kit keeps checks as plain files (FileCheckStore); the
 * hosted portal can keep the same records in its database. The run queue,
 * the budget guard and the report maths only ever talk to a CheckStore.
 *
 * Every record is added, never changed, so a check that is cut off at any
 * point can be resumed from what was stored: a job with an answer is never
 * asked again, and a paid call that was started but never recorded is
 * counted at the most it could have cost.
 */

export const CHECK_FORMAT = 1;

export type CheckStatus = "planned" | "running" | "stopped" | "done" | "failed";

/** `id` stays through a rewording; `text` is the wording this check asked. `market` only when the question has its own. */
export type CheckQuestion = { id: string; text: string; intent: string | null; language: string | null; topic?: string | null; tags?: string[]; market?: Market };

/** Ask each listed question `attempts` times on one assistant (surface). */
export type PlanItem = {
  surface: string;
  attempts: number;
  questions: string[];
  /** The most a model named in the settings may charge (price_ceilings: in answerkit.yaml). */
  ceiling?: PriceCeiling;
};

export type CheckRun = {
  format: number;
  /** The folder name: the date the check started, such as 2026-12-01. */
  id: string;
  label: string;
  createdAt: string;
  finishedAt: string | null;
  status: CheckStatus;
  notes: string | null;
  /** The model that finds brands in answers. */
  extractModel: string;
  /** Your brand first, then competitors, as they were when the check started. */
  brands: TrackedBrand[];
  /** In report order. */
  questions: CheckQuestion[];
  plan: PlanItem[];
  /** Where and in which language Google's AI answers are asked from (keywords: in answerkit.yaml). */
  locale?: { location: string; language: string };
  /** Where the questions are asked from (market: in answerkit.yaml), for the assistants whose access takes one. */
  market?: Market | null;
};

/** A job is one question asked once on one assistant: `<surface>/<question id>/<attempt>`. */
export function jobKey(surface: string, questionId: string, attempt: number) {
  return `${surface}/${questionId}/${attempt}`;
}

export type Stage = "answer" | "extract";

/** Written just before a paid call, with the most it could cost. */
export type CallRecord = {
  call: string;
  job: string;
  stage: Stage;
  at: string;
  maxUsd: number;
  /** It posts the question to a provider's queue: the answer comes later, maybe to another run. */
  queued?: true;
};

/** Written when a queue has taken a question: its number there, which is all a later run needs to collect the answer. */
export type PostedRecord = {
  /** The paid call that posted it (CallRecord). */
  call: string;
  job: string;
  at: string;
  task: string;
  /** What posting it was charged, when the queue said. */
  costUsd?: number;
  /** Where it was asked from, as the answer will say. */
  locale?: GoogleLocale;
  market?: Market;
  marketUse?: MarketUse;
};

export type AnswerRecord = {
  call: string;
  job: string;
  question: string;
  surface: string;
  attempt: number;
  at: string;
  /** The model id the provider reported (may include a dated snapshot). */
  model: string;
  text: string;
  citations: Citation[];
  usage: Usage;
  searchCalls: number;
  costUsd: number;
  costSource: "provider" | "estimate";
  latencyMs: number;
  raw?: Record<string, unknown>;
  /** The market the assistant was given, when its access takes one. */
  market?: Market;
  /** What became of the country it was to be asked from; left out when none was set (and in checks before this was kept). */
  marketUse?: MarketUse;
};

export type MentionRecord = {
  /** As written in the answer. */
  name: string;
  /** nameKey(name): spellings of the same name share it. */
  key: string;
  kind: MentionKind | null;
  recommended: boolean;
  /** The tracked brand it matched, if any. */
  brand: string | null;
  role: BrandRole | null;
  snippet: string;
  /** For a tracked brand, how the answer speaks of it (reading 2 on); null when not judged or not tracked. */
  tone?: Tone | null;
  points?: Point[];
  /** It has this tracked brand's name but doesn't count for it: another of the same name, or one the answer knows nothing about (reading 3 on). */
  not?: { brand: string; why: "same name" | "no information" };
  /** The tracked brand the reading took it for, though the name isn't one of its spellings: proposed as one (reading 3 on). */
  takenFor?: string;
};

export type ExtractionRecord = {
  call: string;
  job: string;
  at: string;
  model: string;
  costUsd: number;
  /** The reading's version (READING in mentions.ts); 1 when left out. A later reading of the same answer replaces an earlier one. */
  reading?: number;
  /** Your brand is named in the answer: in the model's list or, failing that, by its name in the text (checked, from reading 3 on). */
  named: boolean;
  /** Where your brand comes in the answer's list of brands, from 1. */
  position: number | null;
  mentions: MentionRecord[];
  /** How each tracked brand in the answer was found (reading 3 on); only "listed" and "checked" count as named. */
  found?: Found[];
  /** The call that checked names found in the text; its cost is in costUsd. */
  checkCall?: string;
  /** That check couldn't be made, so those names are "unsure"; `answerkit reparse` offers the answer again. */
  unchecked?: true;
};

export type FailureRecord = {
  call: string;
  job: string;
  stage: Stage;
  at: string;
  error: string;
  /** It was, or may have been, charged all the same: it stays counted at the most it could have cost. */
  charged?: true;
  /** The answer never came and isn't asked for again: a failure, never an answer that names nobody. */
  final?: true;
};

export type CheckRecords = {
  calls: CallRecord[];
  answers: AnswerRecord[];
  extractions: ExtractionRecord[];
  failures: FailureRecord[];
  /** Questions a queue took; missing where nothing was ever queued. */
  posted?: PostedRecord[];
  /** Lines that couldn't be read (a write cut off by a crash). */
  damaged: number;
};

export interface CheckStore {
  /** Check ids, oldest first. */
  listChecks(): Promise<string[]>;
  loadCheck(id: string): Promise<CheckRun | null>;
  /** Creates or replaces the check's run record. */
  saveCheck(run: CheckRun): Promise<void>;
  records(id: string): Promise<CheckRecords>;
  addCall(id: string, record: CallRecord): Promise<void>;
  addAnswer(id: string, record: AnswerRecord): Promise<void>;
  addExtraction(id: string, record: ExtractionRecord): Promise<void>;
  addFailure(id: string, record: FailureRecord): Promise<void>;
  /** Without it, nothing is queued: every question is asked and answered at once. */
  addPosted?(id: string, record: PostedRecord): Promise<void>;
  /**
   * The same records, for reading: an answer's text comes from the store
   * only when it's looked at, and calls that were settled are left out.
   * `brands` are the ones whose names will be looked for in the answers.
   */
  light?(id: string, brands?: { name: string; aliases: string[]; domains?: string[] }[]): Promise<CheckRecords>;
  /**
   * Claims the check for this process, so two runs can't work on it at
   * once. Returns the release function, or throws CheckBusy.
   */
  lock(id: string): Promise<() => Promise<void>>;
}

/** A check's records for reading (CheckStore.light), or whole from a store that has no such thing. */
export const lightRecords: (store: Pick<CheckStore, "light" | "records">, id: string, brands?: { name: string; aliases: string[]; domains?: string[] }[]) => Promise<CheckRecords> = (store, id, brands) =>
  store.light ? store.light(id, brands) : store.records(id);

export class CheckBusy extends Error {}

/** A question posted to a queue whose answer hasn't come: the call that posted it, and what's known of it since. */
export type Outstanding = { call: CallRecord; posted: PostedRecord | null };

/** Every question still out in a queue, by job: posted (or about to be, when the run was cut off), with no answer and no failure. */
export function outstanding(records: CheckRecords): Map<string, Outstanding> {
  const out = new Map<string, Outstanding>();
  if (!records.calls.some((call) => call.queued)) return out;
  const settled = new Set([...records.answers, ...records.failures].map((record) => record.call));
  const answered = new Set(records.answers.map((answer) => answer.job));
  const posted = new Map((records.posted ?? []).map((record) => [record.call, record]));
  for (const call of records.calls) {
    if (call.queued && !settled.has(call.call) && !answered.has(call.job)) out.set(call.job, { call, posted: posted.get(call.call) ?? null });
  }
  return out;
}

/**
 * Whether some of the check's answers are still to come from a queue. Until
 * they're in it has a part of its assistants only, so it's nobody's latest
 * check: not in the trend, a plan, a before and after or a proof.
 */
export function stillWaiting(run: Pick<CheckRun, "status">, records: CheckRecords) {
  return run.status !== "done" && outstanding(records).size > 0;
}

/**
 * The first answer stored for each job (later duplicates are ignored), and
 * the newest reading of it: `answerkit reparse` adds a reading, never
 * changes one, and the newest is the one counted.
 */
export function recordsByJob(records: CheckRecords) {
  const answers = new Map<string, AnswerRecord>();
  for (const answer of records.answers) if (!answers.has(answer.job)) answers.set(answer.job, answer);
  const extractions = new Map<string, ExtractionRecord>();
  for (const extraction of records.extractions) {
    if (answers.has(extraction.job)) extractions.set(extraction.job, extraction);
  }
  return { answers, extractions };
}

export type Spend = { answers: number; extraction: number; unrecorded: number; total: number };

/**
 * What a check has cost: answers and extraction as the providers reported
 * (or as list prices give), plus calls that were started but never
 * recorded, at the most each could have cost. `since` limits it to
 * records from that time on (for the monthly cap).
 */
export function spendOf(records: CheckRecords, since?: Date): Spend {
  const from = since ? since.getTime() : -Infinity;
  const inRange = (at: string) => Date.parse(at) >= from;
  const settled = new Set<string>();
  let answers = 0;
  let extraction = 0;
  for (const record of records.answers) {
    settled.add(record.call);
    if (inRange(record.at)) answers += record.costUsd;
  }
  for (const record of records.extractions) {
    settled.add(record.call);
    if (record.checkCall) settled.add(record.checkCall);
    if (inRange(record.at)) extraction += record.costUsd;
  }
  for (const record of records.failures) if (!record.charged) settled.add(record.call);
  let unrecorded = 0;
  for (const call of records.calls) {
    if (!settled.has(call.call) && inRange(call.at)) unrecorded += call.maxUsd;
  }
  return { answers, extraction, unrecorded, total: answers + extraction + unrecorded };
}
