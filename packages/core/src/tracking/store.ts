import type { Citation, Market, MarketUse, PriceCeiling, Usage } from "../providers/types.ts";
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
export type CallRecord = { call: string; job: string; stage: Stage; at: string; maxUsd: number };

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

export type FailureRecord = { call: string; job: string; stage: Stage; at: string; error: string };

export type CheckRecords = {
  calls: CallRecord[];
  answers: AnswerRecord[];
  extractions: ExtractionRecord[];
  failures: FailureRecord[];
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
  /**
   * Claims the check for this process, so two runs can't work on it at
   * once. Returns the release function, or throws CheckBusy.
   */
  lock(id: string): Promise<() => Promise<void>>;
}

export class CheckBusy extends Error {}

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
  for (const record of records.failures) settled.add(record.call);
  let unrecorded = 0;
  for (const call of records.calls) {
    if (!settled.has(call.call) && inRange(call.at)) unrecorded += call.maxUsd;
  }
  return { answers, extraction, unrecorded, total: answers + extraction + unrecorded };
}
