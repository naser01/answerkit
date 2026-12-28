import { randomBytes } from "node:crypto";
import { checkingUsd, extractionUsd } from "../pricing.ts";
import type { AskResult, Market } from "../providers/types.ts";
import { NO_AI_OVERVIEW } from "../providers/dataforseo.ts";
import type { GoogleLocale, PriceCeiling } from "../providers/types.ts";
import { askedFrom, askOn, getSurface, NotSent, queueOf, surfaceOf, typicalFor, worstCaseFor, type AskedFrom, type Surface } from "../surfaces.ts";
import type { Workspace } from "../workspace/load.ts";
import { questionIdOf, seriesKey } from "../workspace/question-id.ts";

export { questionId } from "../workspace/question-id.ts";
import {
  checkMentions,
  DEFAULT_EXTRACT_MODEL,
  extractMentions,
  findCandidates,
  matchBrand,
  nameKey,
  READING,
  TONES,
  type BrandToFind,
  type Checker,
  type Found,
  type Mention,
  type TrackedBrand,
} from "./mentions.ts";
import { nameMatches } from "./names.ts";
import {
  CHECK_FORMAT,
  jobKey,
  outstanding,
  recordsByJob,
  spendOf,
  type CheckQuestion,
  type CallRecord,
  type CheckRecords,
  type CheckRun,
  type CheckStore,
  type ExtractionRecord,
  type MentionRecord,
  type Outstanding,
  type PlanItem,
  type PostedRecord,
  type Stage,
} from "./store.ts";

/* ---------------------------------------------------------------
   Planning and running a check.

   A check asks each buyer question several times on each chosen
   assistant and stores every answer, then finds the brands each answer
   names. The queue is worked from what the store already holds, so a
   check can be cut off at any moment (a crash, Ctrl-C, the cap) and
   resumed without asking anything twice.

   An assistant whose provider has a queue can be asked through it, for
   less: its questions are posted first, the others asked meanwhile, and
   the answers collected as they come, by this run or a later one.

   Rewritten from the Growth Avenue engine's run queue for the
   CheckStore interface.
   --------------------------------------------------------------- */

/** Within this many days, `check` adds to the latest check instead of starting a new one. */
export const REUSE_DAYS = 7;
/** A posting nobody confirmed, not listed as ready this long after it, never arrived. */
const LOST_MS = 3600_000;
/** How often a waiting run looks for answers. */
const POLL_MS = 30_000;
/** Tries per job in one run of the queue (each provider call also retries on its own). */
const MAX_TRIES = 3;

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
    { name: profile.name, aliases: profile.aliases, domains, role: "self", ...(profile.summary ? { about: profile.summary } : {}) },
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
    id: questionIdOf(question),
    text: question.text,
    intent: question.intent,
    language: question.language,
    ...(question.topic ? { topic: question.topic } : {}),
    ...(question.tags?.length ? { tags: question.tags } : {}),
    ...(question.market ? { market: question.market } : {}),
  }));
  const surfaces = options.surfaces ?? workspace.settings.assistants;
  const attempts = options.answers ?? workspace.settings.answersPerQuestion;
  const plan: PlanItem[] = surfaces.map((surface) => {
    const ceiling = workspace.settings.priceCeilings?.[surface];
    return { surface, attempts, questions: questions.map((question) => question.id), ...(ceiling ? { ceiling } : {}) };
  });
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
 * are refreshed for answers not yet parsed. A check asks a question in one
 * wording, from one country: one changed since is asked as it is now only
 * if this check has no answer to it yet (`records`); otherwise the next
 * new check asks it (changedSince lists those).
 */
export function mergeRun(run: CheckRun, add: { questions: CheckQuestion[]; plan: PlanItem[]; brands: TrackedBrand[] }, records?: Pick<CheckRecords, "answers">): CheckRun {
  const questions = [...run.questions];
  for (const question of add.questions) {
    const known = questions.findIndex((item) => item.id === question.id);
    if (known < 0) questions.push(question);
    else if (records && !records.answers.some((answer) => answer.question === question.id)) questions[known] = question;
  }
  const plan = run.plan.map((item) => ({ ...item, questions: [...item.questions] }));
  for (const item of add.plan) {
    const existing = plan.find((known) => known.surface === item.surface);
    if (!existing) {
      plan.push({ ...item, questions: [...item.questions] });
      continue;
    }
    existing.attempts = Math.max(existing.attempts, item.attempts);
    if (item.ceiling) existing.ceiling = item.ceiling;
    for (const id of item.questions) if (!existing.questions.includes(id)) existing.questions.push(id);
  }
  return { ...run, questions, plan, brands: add.brands };
}

/** Questions this check asked in other words, or from another country, than they have now. */
export const changedSince = (run: Pick<CheckRun, "questions">, planned: { questions: CheckQuestion[] }) =>
  planned.questions.filter((question) => run.questions.some((known) => known.id === question.id && seriesKey(known) !== seriesKey(question)));

export type Job = { job: string; question: CheckQuestion; surface: string; attempt: number; ceiling?: PriceCeiling };
/**
 * todo: to ask. posted: in a provider's queue, its answer still to come.
 * parse: answered, its brands still to be found. done: both. failed: the
 * answer never came and isn't asked for again.
 */
export type JobState = Job & { state: "todo" | "posted" | "parse" | "done" | "failed" };
/** Nothing is left to do for it. */
export const settledJob = (job: Pick<JobState, "state">) => job.state === "done" || job.state === "failed";

/** Every job in the plan, attempt by attempt (so a check cut short covers every question once first). */
export function jobsOf(run: CheckRun): Job[] {
  const byId = new Map(run.questions.map((question) => [question.id, question]));
  const maxAttempts = Math.max(0, ...run.plan.map((item) => item.attempts));
  const jobs: Job[] = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    for (const question of run.questions) {
      for (const item of run.plan) {
        if (attempt > item.attempts || !item.questions.includes(question.id) || !byId.has(question.id)) continue;
        jobs.push({ job: jobKey(item.surface, question.id, attempt), question, surface: item.surface, attempt, ...(item.ceiling ? { ceiling: item.ceiling } : {}) });
      }
    }
  }
  return jobs;
}

/** Where each job stands. */
export function jobStates(run: CheckRun, records: CheckRecords): JobState[] {
  const { answers, extractions } = recordsByJob(records);
  const waiting = outstanding(records);
  const never = new Set(records.failures.filter((failure) => failure.final).map((failure) => failure.job));
  return jobsOf(run).map((job) => ({
    ...job,
    state: answers.has(job.job) ? (extractions.has(job.job) ? "done" : "parse") : waiting.has(job.job) ? "posted" : never.has(job.job) ? "failed" : "todo",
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
  /** Questions already posted and paid for, whose answers are still to be collected; missing when there are none. */
  toCollect?: number;
  /** About what the remaining work usually costs. */
  typicalUsd: number;
  /** The most it could cost, by the deliberately high per-call guesses the cap uses. */
  maxUsd: number;
  perAssistant: { surface: string; assistant: string; toAsk: number; typicalUsd: number; maxUsd: number; measured: boolean; queued?: true }[];
};

/**
 * Prices the work a check has left, from list prices or, better, what
 * earlier answers cost. `queued`: assistants with a queue are asked
 * through it, at its price.
 */
export function quoteJobs(states: JobState[], extractModel: string, history: CostHistory = new Map(), options: { queued?: boolean } = {}): Quote {
  const extractTypical = history.extractUsd ?? extractionUsd(extractModel, "typical");
  const extractMax = extractionUsd(extractModel, "worst");
  const perAssistant = new Map<string, Quote["perAssistant"][number]>();
  let typicalUsd = 0;
  let maxUsd = 0;
  let toAsk = 0;
  let toParse = 0;
  let toCollect = 0;
  for (const job of states) {
    if (settledJob(job)) continue;
    if (job.state === "parse" || job.state === "posted") {
      if (job.state === "parse") toParse += 1;
      else toCollect += 1;
      typicalUsd += extractTypical;
      maxUsd += extractMax;
      continue;
    }
    toAsk += 1;
    const surface = getSurface(job.surface);
    const queue = options.queued ? queueOf(surface) : null;
    // A queue's price is a flat one, and earlier answers may have been asked at once, for more.
    const measured = queue ? undefined : history.get(job.surface);
    const typical = (queue ? queue.typicalUsd(surface) : measured?.answers ? measured.totalUsd / measured.answers : typicalFor(surface, job.ceiling)) + extractTypical;
    const most = (queue ? queue.worstUsd(surface) : worstCaseFor(surface, job.ceiling)) + extractMax;
    typicalUsd += typical;
    maxUsd += most;
    const entry = perAssistant.get(job.surface) ?? {
      surface: job.surface,
      assistant: surface.assistant,
      toAsk: 0,
      typicalUsd: 0,
      maxUsd: 0,
      measured: Boolean(measured?.answers),
      ...(queue ? { queued: true as const } : {}),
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
    ...(toCollect ? { toCollect } : {}),
    typicalUsd,
    maxUsd,
    perAssistant: [...perAssistant.values()],
  };
}

/** The most the cheapest thing left to do could cost: with less than this to spend, there's no point in starting. */
export function leastUsd(states: JobState[], extractModel: string, options: { queued?: boolean } = {}) {
  const reading = extractionUsd(extractModel, "worst");
  return Math.min(
    ...states.filter((job) => !settledJob(job)).map((job) => {
      if (job.state !== "todo") return reading;
      const surface = getSurface(job.surface);
      const queue = options.queued ? queueOf(surface) : null;
      return (queue ? queue.worstUsd(surface) : worstCaseFor(surface, job.ceiling)) + reading;
    }),
  );
}

/** The checks with questions still out in a queue, oldest first: what a run collects before anything else. */
export async function checksToCollect(store: CheckStore): Promise<{ run: CheckRun; states: JobState[] }[]> {
  const found: { run: CheckRun; states: JobState[] }[] = [];
  for (const id of await store.listChecks()) {
    const run = await store.loadCheck(id);
    if (!run || run.status === "done") continue;
    const states = jobStates(run, await store.records(id));
    if (states.some((job) => job.state === "posted")) found.push({ run, states });
  }
  return found;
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
  /** The month's ceiling on answers, when one is set: how many were asked, those still in a queue included. */
  answers?: { cap: number; used: number; left: number };
};

/** Answers asked since a date: those stored, and paid calls for one that aren't settled (a queue's, or a run cut off). */
export function answersSince(records: CheckRecords, since: Date) {
  const settled = new Set([...records.answers, ...records.failures.filter((failure) => !failure.charged)].map((record) => record.call));
  const from = since.getTime();
  return records.answers.filter((answer) => Date.parse(answer.at) >= from).length + records.calls.filter((call) => call.stage === "answer" && !settled.has(call.call) && Date.parse(call.at) >= from).length;
}

/** How much a run may spend: the lower of what is left of the per-check cap and of the month's cap. */
export function allowance(params: {
  caps: { perRunUsd: number; perMonthUsd: number; answersPerMonth?: number };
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
  const cap = params.caps.answersPerMonth;
  const used = cap === undefined ? 0 : params.all.reduce((sum, records) => sum + answersSince(records, since), 0);
  return {
    usd: Math.min(leftCheck, leftMonth),
    check: { capUsd: params.caps.perRunUsd, spentUsd: checkSpent },
    month: { capUsd: params.caps.perMonthUsd, spentUsd: monthSpent },
    limit: leftCheck <= leftMonth ? "check" : "month",
    ...(cap === undefined ? {} : { answers: { cap, used, left: Math.max(0, cap - used) } }),
  };
}

/** The tracked brand a mention names: by one of its names, or by its own web address. */
function brandOf(mention: Pick<Mention, "name">, brands: TrackedBrand[]) {
  const address = mention.name.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
  return matchBrand(nameKey(mention.name), brands) ?? brands.find((brand) => brand.domains.some((domain) => domain.toLowerCase() === address));
}

/**
 * Whether the answer's text bears a listed tracked brand out: "no" when
 * the text doesn't have its name at all (the reading took it from the
 * question), "inside" when it's only there within a longer name the
 * reading also lists ("Mercury" in "Mercury Insurance").
 */
function inText(mention: Mention, brand: TrackedBrand, mentions: Mention[], text: string): "yes" | "inside" | "no" {
  const names = [mention.name, brand.name, ...brand.aliases, ...brand.domains];
  if (!nameMatches(text, names).length) return "no";
  const longer = mentions.filter((other) => other !== mention && other.name.length > mention.name.length && !brandOf(other, [brand]) && nameMatches(other.name, [mention.name]).length);
  if (!longer.length) return "yes";
  const rest = longer.reduce((left, other) => left.replaceAll(other.name, " "), text);
  return nameMatches(rest, names).length ? "yes" : "inside";
}

/** The mentions a reading found, matched to the tracked brands, and how each tracked brand was found. */
export function matchMentions(listed: Mention[], brands: TrackedBrand[], text: string) {
  const mentions = listed.filter((mention) => {
    const brand = brandOf(mention, brands);
    return !brand || inText(mention, brand, listed, text) === "yes";
  });
  let position: number | null = null;
  let place = 0;
  const found = new Map<string, Found["how"]>();
  const records: MentionRecord[] = mentions.map((mention) => {
    const match = brandOf(mention, brands);
    // The name is a tracked brand's, but the answer means another of that name, or knows nothing about it.
    const why = !match ? null : mention.no_information ? ("no information" as const) : mention.tracked?.trim().toLowerCase() === "none" ? ("same name" as const) : null;
    const brand = why ? undefined : match;
    if (!mention.no_information) place += 1;
    if (brand?.role === "self" && position === null) position = place;
    if (brand) found.set(brand.name, "listed");
    else if (match && !found.has(match.name)) found.set(match.name, "rejected");
    const record: MentionRecord = {
      name: mention.name,
      key: nameKey(mention.name),
      kind: mention.kind ?? null,
      recommended: Boolean(mention.recommended) && !mention.no_information,
      brand: brand?.name ?? null,
      role: brand?.role ?? null,
      snippet: String(mention.snippet ?? "").slice(0, 280),
    };
    if (match && why) record.not = { brand: match.name, why };
    // Not counted for the brand: a spelling is added to it only when the owner says so.
    const takenFor = !match && mention.tracked ? brands.find((item) => item.name && item.name === mention.tracked) : undefined;
    if (takenFor && !mention.no_information) record.takenFor = takenFor.name;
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
  return { mentions: records, position, found: [...found].map(([brand, how]): Found => ({ brand, how })) };
}

/**
 * What an answer's extraction record says, from its reading: the mentions
 * matched, and each name found only in the text checked in one more call.
 * That call is written down before it's paid for, like every other. If it
 * fails, or there's no checker, those names stay unsure: not counted, and
 * the reading that was paid for is kept.
 */
export async function countMentions(
  store: Pick<CheckStore, "addCall" | "addFailure">,
  params: { id: string; job: string; question: string; text: string; model: string; brands: TrackedBrand[]; reading: { mentions: Mention[]; costUsd: number }; check: Checker | null; now: () => Date },
): Promise<Pick<ExtractionRecord, "reading" | "costUsd" | "named" | "position" | "mentions" | "found" | "checkCall" | "unchecked">> {
  const { id, job, brands, check, now } = params;
  const { mentions, position, found } = matchMentions(params.reading.mentions, brands, params.text);
  const candidates = findCandidates(params.text, brands.filter((brand) => !found.some((item) => item.brand === brand.name)));
  let costUsd = params.reading.costUsd;
  let checkCall: string | undefined;
  let verdicts: Awaited<ReturnType<Checker>>["verdicts"] | null = null;
  if (candidates.length && check) {
    checkCall = callId();
    await store.addCall(id, { call: checkCall, job, stage: "extract", at: now().toISOString(), maxUsd: checkingUsd(params.model) });
    try {
      const result = await check({ model: params.model, question: params.question, candidates });
      verdicts = result.verdicts;
      costUsd += result.costUsd;
    } catch (error) {
      await store.addFailure(id, { call: checkCall, job, stage: "extract", at: now().toISOString(), error: errorText(error).slice(0, 1000) });
    }
  }
  for (const { brand } of candidates) {
    const verdict = verdicts?.find((item) => item.brand === brand.name)?.verdict;
    found.push({ brand: brand.name, how: verdict === "named" ? "checked" : verdict === "not" ? "rejected" : "unsure" });
  }
  const self = brands.filter((brand) => brand.role === "self" && brand.name);
  return {
    costUsd,
    reading: READING,
    named: self.some((brand) => found.some((item) => item.brand === brand.name && (item.how === "listed" || item.how === "checked"))),
    position,
    mentions,
    found,
    ...(checkCall ? { checkCall } : {}),
    ...(candidates.length && !verdicts ? { unchecked: true as const } : {}),
  };
}

/** `from`: where this assistant is to be asked from (askedFrom). */
export type Asker = (surface: Surface, question: string, from?: { market: Market | null; locale?: GoogleLocale; ceiling?: PriceCeiling }) => Promise<AskResult>;
export type Extractor = (params: { model: string; question: string; answer: string; brands: BrandToFind[] }) => Promise<{ mentions: Mention[]; costUsd: number; model?: string }>;

export type ProcessOptions = {
  /** USD this run may spend (see allowance()). Jobs that could cross it are not started. */
  budgetUsd: number;
  /** Only ask these assistants (surface keys); the others' jobs wait for a later run. */
  only?: string[];
  concurrency?: number;
  /** How many more answers may be asked (allowance().answers.left); no limit when left out. */
  answersLeft?: number;
  /**
   * Asks the assistants whose provider has a queue through it. The run then
   * waits up to `waitMs` for the answers (default: none), looking every
   * `pollMs`; what hasn't come by then, a later run collects. Left out,
   * nothing is posted; answers posted before are still collected.
   */
  queue?: { waitMs?: number; pollMs?: number };
  /**
   * Only finishes what was already asked: collects what was posted, finds
   * the brands in it, and asks nothing new. What can't be collected any
   * more is a failure for good: asking it today would file today's answer
   * under another day.
   */
  settle?: boolean;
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
  /** How names found only in the text are checked (default: the real provider; with an `extract` of your own and no `check`, they stay unsure). */
  check?: Checker;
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
  /** Of those remaining, questions posted to a queue whose answers a later run collects; missing when there are none. */
  posted?: number;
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
  const ask: Asker = options.ask ?? ((surface, question, from) => askOn(surface, question, from?.locale, from?.market, from?.ceiling));
  // An AI Overview Google didn't show names nobody: no need to pay to read it.
  const extract = options.extract ?? ((params) => (params.answer === NO_AI_OVERVIEW ? Promise.resolve({ mentions: [], costUsd: 0, model: "none" }) : extractMentions(params)));
  const check = options.check ?? (options.extract ? null : checkMentions);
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
  type Work = JobState & { tries: number };
  const queueFor = (job: Job) => {
    const surface = surfaceOf(job.surface);
    return surface && store.addPosted ? queueOf(surface) : null;
  };
  const toAsk = options.settle ? [] : states.filter((job) => job.state === "todo" && allowed(job)).map((job): Work => ({ ...job, tries: 0 }));
  const posting = (job: Job) => Boolean(options.queue && !options.ask && queueFor(job));
  const queue: Work[] = [...states.filter((job) => job.state === "parse").map((job) => ({ ...job, tries: 0 })), ...toAsk.filter((job) => !posting(job))];
  // Asked through a provider's queue: to post, and posted but not answered (by this run or one before).
  const toPost = toAsk.filter(posting);
  type Out = Outstanding & { job: Work; held: number; earlier: boolean; looked: boolean };
  const out = new Map<string, Out>();
  const startWaiting = outstanding(startRecords);
  for (const job of states) {
    const known = job.state === "posted" && startWaiting.get(job.job);
    if (known) out.set(known.call.call, { ...known, job: { ...job, tries: 1 }, held: extractMax, earlier: true, looked: false });
  }
  const waiting = new Set(states.filter((job) => !settledJob(job) && job.state !== "posted" && !allowed(job)).map((job) => job.surface));
  let finished = states.filter((job) => job.state === "done").length;
  options.onProgress?.(finished, states.length);

  let spent = 0;
  // Answers collected for calls an earlier run made: their most is in the caps' sums already, and is given back once the real cost is known.
  let credit = 0;
  let reserved = [...out.values()].reduce((sum, item) => sum + item.held, 0);
  // Something didn't fit the budget, but may once what's out in a queue has settled.
  let blocked = false;
  let answersLeft = options.answersLeft ?? Infinity;
  let answersStop = false;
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
  // Not asked, for the ceiling on answers.
  const dropped: Work[] = [];

  const estimate = (job: JobState) => (job.state === "todo" ? worstCaseFor(getSurface(job.surface), job.ceiling) : 0) + extractMax;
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

  const fits = (held: number) => spent - credit + reserved + held <= options.budgetUsd;

  /** Posts what fits the budget, a batch an assistant at a time. Each question's paid call is written down first. */
  async function post() {
    while (toPost.length && !stopping()) {
      const first = toPost.find((job) => !outOfCredit.has(surfaceOf(job.surface)!.provider));
      if (!first) return;
      const surface = getSurface(first.surface);
      const provider = queueFor(first)!;
      const most = provider.worstUsd(surface);
      const batch: { job: Work; call: string; from: AskedFrom; at: string }[] = [];
      for (const job of toPost.filter((item) => item.surface === first.surface).slice(0, provider.batch)) {
        if (answersLeft < 1) {
          answersStop = true;
          break;
        }
        if (!fits(most + extractMax)) {
          blocked = true;
          break;
        }
        reserved += most + extractMax;
        answersLeft -= 1;
        job.tries += 1;
        toPost.splice(toPost.indexOf(job), 1);
        batch.push({ job, call: callId(), from: askedFrom(surface, { locale: run.locale, market: run.market, own: job.question.market, language: job.question.language }), at: now().toISOString() });
      }
      if (!batch.length) return;
      for (const { job, call, at } of batch) {
        const record: CallRecord = { call, job: job.job, stage: "answer", at, maxUsd: most, queued: true };
        await store.addCall(id, record);
        out.set(call, { call: record, posted: null, job: { ...job, state: "posted" }, held: most + extractMax, earlier: false, looked: false });
      }
      const refused = async (call: string, error: string, stay = false) => {
        const item = out.get(call)!;
        await store.addFailure(id, { call, job: item.job.job, stage: "answer", at: now().toISOString(), error: error.slice(0, 1000) });
        out.delete(call);
        reserved -= item.held;
        answersLeft += 1;
        if (stay || item.job.tries < MAX_TRIES) toPost.push({ ...item.job, state: "todo" });
        else giveUp(item.job, error);
      };
      try {
        const results = await provider.post(surface, batch.map(({ job, call, from }) => ({ ref: call, question: job.question.text, locale: from.locale, market: from.market })));
        let taken = 0;
        for (const result of results) {
          const item = batch.find(({ call }) => call === result.ref);
          if (!item) continue;
          if ("error" in result) await refused(item.call, result.error);
          else {
            out.get(item.call)!.posted = await keep(item.call, item.job.job, item.at, result.task, item.from, result.costUsd);
            taken += 1;
          }
        }
        log(`posted  ${surface.assistant}: ${taken} question${taken === 1 ? "" : "s"}, answers to follow`);
      } catch (error) {
        const message = errorText(error);
        if (error instanceof NotSent) {
          const credits = (error as { code?: string }).code === "NO_CREDITS";
          log(`${credits ? "STOPPED" : "retry  "} ${surface.assistant}: ${message.slice(0, 160)}`);
          if (credits) outOfCredit.add(surface.provider);
          for (const { call } of batch) await refused(call, message, credits);
        } else {
          // It may have arrived: nothing is posted again until the queue has had time to answer.
          log(`unsure  ${surface.assistant}: ${batch.length} posted, no confirmation (${message.slice(0, 120)}); looked for before any is posted again`);
        }
      }
    }
  }

  /** Writes down the queue's number for a question. */
  async function keep(call: string, job: string, at: string, task: string, from: AskedFrom, costUsd?: number): Promise<PostedRecord> {
    const record: PostedRecord = { call, job, at, task, ...(costUsd === undefined ? {} : { costUsd }), ...(from.locale ? { locale: from.locale } : {}), ...(from.market ? { market: from.market } : {}), ...(from.use ? { marketUse: from.use } : {}) };
    await store.addPosted!(id, record);
    return record;
  }

  function giveUp(job: Work, message: string) {
    failed += 1;
    exhausted.add(job.job);
    log(`FAILED  ${surfaceOf(job.surface)?.assistant ?? job.surface} #${job.attempt} "${job.question.text.slice(0, 48)}": ${message.slice(0, 200)}`);
  }

  /** Stores the answers that are ready, for their brands to be found; what will never be answered becomes a failure. */
  async function collect() {
    const bySurface = new Map<string, Out[]>();
    for (const item of out.values()) bySurface.set(item.job.surface, [...(bySurface.get(item.job.surface) ?? []), item]);
    for (const [key, items] of bySurface) {
      const surface = surfaceOf(key);
      const provider = queueFor(items[0].job);
      if (!surface || !provider || (options.only && !options.only.includes(key))) continue;
      const age = (item: Out) => now().getTime() - Date.parse(item.call.at);
      const fromOf = (item: Out): AskedFrom =>
        item.posted ? { market: item.posted.market ?? null, locale: item.posted.locale, use: item.posted.marketUse ?? null } : askedFrom(surface, { locale: run.locale, market: run.market, own: item.job.question.market, language: item.job.question.language });
      // Asked for by number when it isn't sure to be listed: posted by another run (which may have been cut off while collecting), or long ago.
      const look = (item: Out) => (item.earlier && !item.looked) || age(item) > LOST_MS;
      let results;
      try {
        results = await provider.collect(surface, items.map((item) => ({ ref: item.call.call, task: item.posted?.task ?? null, question: item.job.question.text, locale: fromOf(item).locale, ...(item.posted?.costUsd === undefined ? {} : { costUsd: item.posted.costUsd }), look: look(item) })));
      } catch (error) {
        log(`waiting ${surface.assistant}: ${errorText(error).slice(0, 160)}`);
        continue;
      }
      const settle = (item: Out) => {
        out.delete(item.call.call);
        reserved -= item.held;
        if (item.earlier) credit += item.call.maxUsd;
      };
      const failure = async (item: Out, error: string, final: boolean) => {
        const last = final || Boolean(options.settle);
        await store.addFailure(id, { call: item.call.call, job: item.job.job, stage: "answer", at: now().toISOString(), error: error.slice(0, 1000), charged: true, ...(last ? { final: true as const } : {}) });
        out.delete(item.call.call);
        // It stays counted at its most: the reading that won't happen is all that's freed.
        reserved -= item.held;
        if (!item.earlier) credit -= item.call.maxUsd;
        if (!last && item.job.tries < MAX_TRIES && allowed(item.job)) (posting(item.job) ? toPost : queue).push({ ...item.job, state: "todo" });
        else giveUp(item.job, error);
      };
      for (const result of results) {
        const item = out.get(result.ref);
        if (!item) continue;
        const from = fromOf(item);
        item.posted ??= await keep(item.call.call, item.job.job, item.call.at, result.task, from);
        if ("error" in result) {
          await failure(item, result.error, false);
          continue;
        }
        const { answer } = result;
        const use = from.use === "taken" && answer.marketIgnored ? "ignored" : from.use;
        await store.addAnswer(id, {
          call: item.call.call,
          job: item.job.job,
          question: item.job.question.id,
          surface: key,
          attempt: item.job.attempt,
          // When it was asked: the day, and the month, it belongs to.
          at: item.call.at,
          model: answer.model,
          text: answer.text,
          citations: answer.citations,
          usage: answer.usage,
          searchCalls: answer.searchCalls,
          costUsd: answer.costUsd,
          costSource: answer.costSource,
          latencyMs: answer.latencyMs,
          raw: answer.raw,
          ...(from.market && use !== "ignored" ? { market: from.market } : {}),
          ...(use ? { marketUse: use } : {}),
        });
        settle(item);
        spent += answer.costUsd;
        asked += 1;
        answerText.set(item.job.job, answer.text);
        queue.unshift({ ...item.job, state: "parse", tries: 0 });
        log(`came in ${surface.assistant} #${item.job.attempt} "${item.job.question.text.slice(0, 48)}" $${answer.costUsd.toFixed(4)}, ${answer.citations.length} page(s) cited`);
      }
      for (const item of items) {
        if (!out.has(item.call.call)) continue;
        item.looked = true;
        if (!item.posted && age(item) > LOST_MS) await failure(item, "The queue never listed it: it isn't known whether it was posted.", false);
        else if (item.posted && age(item) > provider.neverMs) await failure(item, `No answer came within ${Math.round(provider.neverMs / 3600_000)} hours.`, true);
      }
    }
  }

  /** Waits, unless the run is told to stop. */
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      options.signal?.addEventListener("abort", done);
    });

  async function parse(job: JobState, text: string) {
    const extraction = await call(job, "extract", extractMax - checkingUsd(extractModel), async (callRef) => {
      const result = await extract({ model: extractModel, question: job.question.text, answer: text, brands: run.brands });
      const counted = await countMentions(store, { id, job: job.job, question: job.question.text, text, model: extractModel, brands: run.brands, reading: result, check, now });
      await store.addExtraction(id, {
        call: callRef,
        job: job.job,
        at: now().toISOString(),
        model: result.model ?? extractModel,
        ...counted,
      });
      return counted;
    });
    spent += extraction.costUsd;
    parsed += 1;
    return extraction;
  }

  async function worker() {
    for (;;) {
      if (stopping()) return;
      const index = queue.findIndex((job) => !outOfCredit.has(surfaceOf(job.surface)?.provider ?? ""));
      if (index === -1) return;
      const job = queue.splice(index, 1)[0];
      const surface = surfaceOf(job.surface);
      if (!surface) {
        exhausted.add(job.job);
        failed += 1;
        log(`FAILED  ${job.job}: unknown assistant ${job.surface}`);
        continue;
      }
      // Hold back the most this job could cost; release each part as its real cost is known.
      let held = estimate(job);
      if (job.state === "todo" && answersLeft < 1) {
        // What was already asked is still read.
        answersStop = true;
        dropped.push(job, ...queue.filter((item) => item.state === "todo"));
        queue.splice(0, queue.length, ...queue.filter((item) => item.state !== "todo"));
        continue;
      }
      if (!fits(held)) {
        queue.unshift(job);
        // Calls in progress are held at their most; once they settle at their
        // real cost there may be room after all. Only stop when there isn't.
        if (inFlight > 0) {
          await nextRelease();
          continue;
        }
        // So may what's still out in a provider's queue.
        if (out.size) blocked = true;
        else budgetStop = true;
        return;
      }
      if (job.state === "todo") answersLeft -= 1;
      reserved += held;
      inFlight += 1;
      job.tries += 1;
      const tag = `${surface.assistant} #${job.attempt} "${job.question.text.slice(0, 48)}${job.question.text.length > 48 ? "…" : ""}"`;
      try {
        let text = answerText.get(job.job);
        if (job.state === "todo") {
          const result = await call(job, "answer", worstCaseFor(surface, job.ceiling), async (callRef) => {
            const from = askedFrom(surface, { locale: run.locale, market: run.market, own: job.question.market, language: job.question.language });
            const answer = await ask(surface, job.question.text, job.ceiling ? { ...from, ceiling: job.ceiling } : from);
            const use = from.use === "taken" && answer.marketIgnored ? "ignored" : from.use;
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
              ...(from.market && use !== "ignored" ? { market: from.market } : {}),
              ...(use ? { marketUse: use } : {}),
            });
            return answer;
          });
          spent += result.costUsd;
          const askPart = worstCaseFor(surface, job.ceiling);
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
        if (stage === "answer") answersLeft += 1;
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

  const work = () => Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 4) }, worker));
  // What an earlier run posted comes first, then this run's questions; the assistants without a queue are asked while those wait.
  if (out.size) await collect();
  await post();
  await work();
  const waitUntil = Date.now() + (options.queue?.waitMs ?? 0);
  if (out.size && Date.now() < waitUntil) log(`waiting ${out.size} answer(s) to come from the queue, usually within a quarter of an hour`);
  while (out.size && !stopping() && Date.now() < waitUntil) {
    await pause(Math.max(0, Math.min(options.queue?.pollMs ?? POLL_MS, waitUntil - Date.now())));
    if (stopping()) break;
    const before = out.size;
    await collect();
    await post();
    await work();
    if (out.size && out.size !== before) log(`waiting ${out.size} answer(s) still to come`);
  }
  if (!out.size && !stopping()) {
    // Nothing is held for the queue any more: what still doesn't fit, doesn't.
    await post();
    await work();
  }
  if (blocked && (toPost.length || queue.length)) budgetStop = true;

  const finalRecords = await store.records(id);
  const finalStates = jobStates(run, finalRecords);
  const left = finalStates.filter((job) => !settledJob(job));
  const never = finalStates.filter((job) => job.state === "failed").length;
  const remaining = left.length;
  const posted = left.filter((job) => job.state === "posted").length;
  const interrupted = Boolean(options.signal?.aborted);
  const status: ProcessResult["status"] =
    remaining === 0
      ? "done"
      : posted === remaining
        ? "running"
      : options.settle && left.every((job) => job.state === "todo" || job.state === "posted")
        ? posted ? "running" : "stopped"
      : budgetStop || answersStop || outOfCredit.size || extractionOut || interrupted || left.some((job) => waiting.has(job.surface) && job.state === "todo")
        ? "stopped"
        : left.every((job) => exhausted.has(job.job))
          ? "failed"
          : "running";
  const reason =
    status === "done"
      ? null
      : posted === remaining
        ? `${posted} answer(s) are still to come from the queue; the next run collects them.`
      : options.settle && !budgetStop && !extractionOut
        ? `${remaining - posted} answer(s) were never asked${posted ? `; ${posted} are still to come from the queue` : ""}.`
      : interrupted
        ? `Interrupted; ${remaining} answer(s) left.`
        : outOfCredit.size || extractionOut
          ? `${[...outOfCredit, ...(extractionOut ? ["Finding brands"] : [])].join(", ")} has no credit left; ${remaining} answer(s) left.`
          : answersStop
            ? `Stopped at this month's ceiling on answers (answers_per_month); ${remaining} answer(s) left.`
          : budgetStop
            ? `Stopped before going over the spending cap; ${remaining} answer(s) left.`
            : status === "stopped"
              ? `${remaining} answer(s) wait for ${[...waiting].map((key) => surfaceOf(key)?.assistant ?? key).join(", ")}, which can't be asked now.`
              : status === "failed"
              ? `${remaining} answer(s) failed after ${MAX_TRIES} tries.`
              : `Out of time; ${remaining} answer(s) left.`;

  await store.saveCheck({
    ...run,
    status,
    notes: reason ?? (never ? `${never} answer(s) never came, and are left out.` : null),
    finishedAt: status === "running" ? null : now().toISOString(),
  });
  return { status, reason, asked, parsed, failed, spentUsd: Math.max(0, spent + spendOf(finalRecords).unrecorded - spendOf(startRecords).unrecorded), remaining, ...(posted ? { posted } : {}) };
}
