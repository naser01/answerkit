import { SURFACES } from "../surfaces.ts";
import type { AnalyticsData } from "../addons/analytics.ts";
import type { BingData } from "../addons/bing.ts";
import type { CrawlerReport } from "../addons/crawlers.ts";
import type { FixRecord } from "../fixes/fixes.ts";
import type { FixWatch } from "../fixes/watch.ts";
import type { Plan } from "../planning/plan.ts";
import type { PublishRecord } from "../publishing/publish.ts";
import { chartEscape, OTHER_COLOR, RIVAL_COLORS } from "./charts.ts";
import { matchBrand, nameKey, textNames, type TrackedBrand } from "./mentions.ts";
import { countedRows, isOwnDomain, rateChange } from "./report.ts";
import type { SearchConsoleData } from "./search-console.ts";
import type { Statement } from "./statements.ts";
import { spendOf, type AnswerRecord, type CheckQuestion, type CheckRecords, type CheckRun, type ExtractionRecord } from "./store.ts";

/* ---------------------------------------------------------------
   The dashboard: what the report shows for a period, worked out from
   every check in it. Pure: fed the same checks and files, it gives the
   same numbers.

   - A report covers the days up to its check (28 by default): every
     check started in that window is pooled.
   - Changes are against the same number of days before, like for like:
     only questions and assistants asked in both periods.
   - The headline and figures count questions that don't name you;
     questions that do (branded) are shown apart.
   --------------------------------------------------------------- */

export const DASHBOARD_DAYS = 28;
const DAY_MS = 86_400_000;

/** A count out of a total: `n` of `of`. */
export type Tally = { n: number; of: number };
/** A change, in points (or places), and the margin it must pass to be more than the usual variation. */
export type Moved = { change: number; margin: number; clear: boolean };

export type Figure = {
  key: "visibility" | "share" | "position" | "cited" | "recommended" | "sentiment";
  label: string;
  /** As shown: 34%, 2.1. */
  value: string;
  /** The number behind it (a rate from 0 to 1, or a place), null when there's none. */
  number: number | null;
  tally: Tally | null;
  detail: string;
  /** The period before, on the same questions and assistants. */
  before: string | null;
  beforeNumber: number | null;
  /** This period on the same questions and assistants, when that differs from the figure. */
  nowLike: string | null;
  moved: (Moved & { unit: "points" | "places" }) | null;
  lowerIsBetter?: boolean;
  /** One value per check on the trend line. */
  trend: (number | null)[];
};

export type TodoItem = {
  group: "readable" | "own-pages" | "elsewhere" | "wrong";
  title: string;
  evidence: string;
  how: string;
  /** What does it: a command. */
  command: string | null;
  /** Answers at stake. */
  stake: number;
};

export type BrandRow = {
  name: string;
  /** Other names it goes by (marked in the answers too). */
  aliases: string[];
  you: boolean;
  color: string;
  visibility: Tally;
  before: Tally | null;
  moved: Moved | null;
  share: number;
  shareBefore: number | null;
  /** Average place among the brands an answer names, over the answers that rank it. */
  position: number | null;
  ranked: number;
  first: Tally;
  recommended: Tally;
  cited: Tally;
  /** Filled from stage A20. */
  sentiment: { score: number; favourable: number; judged: number } | null;
};

export type Untracked = { name: string; recommended: number; named: number; questions: number };

export type AssistantCard = {
  key: string;
  assistant: string;
  label: string;
  you: Tally;
  before: Tally | null;
  moved: Moved | null;
  cited: Tally;
  brands: { name: string; color: string; you: boolean; rate: number }[];
};

export type Cell = { n: number; of: number; top: string | null };

export type AnswerView = {
  surface: string;
  assistant: string;
  model: string;
  check: string;
  day: string;
  attempt: number;
  named: boolean;
  position: number | null;
  brands: { name: string; recommended: boolean; you: boolean; tracked: boolean }[];
  text: string;
  cited: { url: string; title: string | null; own: boolean }[];
  searches: string[];
  read: number;
  readOwn: number;
};

export type QuestionView = {
  /** An anchor in the page. */
  id: string;
  text: string;
  intent: string | null;
  branded: boolean;
  you: Tally;
  before: Tally | null;
  byAssistant: Cell[];
  top: { name: string; n: number; you: boolean }[];
  piece: { id: string; title: string; status: string } | null;
  /** The latest check in the period that asked it, whose answers are shown. */
  latest: string;
  answers: AnswerView[];
};

export type SiteRow = {
  domain: string;
  /** Filled from stage A20. */
  kind: string | null;
  own: boolean;
  answers: number;
  /** Of those answers, how many name you. */
  named: number;
  questions: number;
  assistants: string[];
  recommends: { name: string; n: number }[];
};

export type PageRow = {
  url: string;
  title: string | null;
  own: boolean;
  answers: number;
  named: number;
  questions: number;
  /** Filled from stage A20: the page's kind, the brands it names, and the move. */
  kind: string | null;
  names: string[] | null;
  move: string | null;
};

export type SearchQuery = { query: string; times: number; questions: string[]; /** Filled from stage A20. */ state: string | null };

export type DashboardStatement = { assistant: string; question: string; says: string; fact: string; kind: string; day: string };

export type Dashboard = {
  generatedAt: string;
  check: { id: string; status: string };
  brand: { name: string; domains: string[] };
  filter: { assistant: string | null; intent: string | null };
  period: {
    days: number;
    start: string;
    end: string;
    checks: { id: string; day: string; answers: number }[];
    before: { start: string; end: string; checks: number; answers: number } | null;
    /** Questions and assistants asked in both periods, and the answers on them. */
    like: { pairs: number; now: number; before: number } | null;
  };
  totals: {
    /** Answers counted in the figures (questions that don't name you). */
    answers: number;
    questions: number;
    assistants: string[];
    /** Every answer in the period, branded or not. */
    all: number;
    branded: { questions: number; answers: number; named: number; counted: boolean };
  };
  /** HTML: the facts in one or two sentences, your rate marked. */
  headline: string;
  figures: Figure[];
  todo: TodoItem[];
  series: {
    days: string[];
    lines: { name: string; color: string; you: boolean; values: (number | null)[] }[];
    events: { day: string; kind: "page" | "fix" | "model"; label: string }[];
  };
  brands: BrandRow[];
  untracked: Untracked[];
  assistants: AssistantCard[];
  grid: { keys: string[]; assistants: string[]; rows: { id: string; text: string; branded: boolean; cells: Cell[]; all: Cell }[]; totals: Cell[]; all: Cell };
  questions: QuestionView[];
  sources: {
    /** Filled from stage A20: whose pages are cited. */
    kinds: { kind: string; share: number; own?: boolean }[] | null;
    cited: number;
    sites: SiteRow[];
    pages: PageRow[];
    own: { url: string; cited: number; read: number; questions: number }[];
    citedNotNamed: { question: string; n: number }[];
    namedNotCited: { question: string; n: number }[];
  };
  searches: { total: number; answersWith: number; answersFrom: string[]; rows: SearchQuery[] };
  /** Null until a check in the period has been reviewed. */
  statements: DashboardStatement[] | null;
  data: {
    google: { start: string; end: string; clicks: number; clicksBefore: number | null; impressions: number; impressionsBefore: number | null; position: number; pages: { page: string; clicks: number; before: number | null }[] } | null;
    visits: { start: string; end: string; total: number; ai: number; aiBefore: number | null; by: { name: string; n: number }[] } | null;
    bing: { start: string; end: string; clicks: number; clicksBefore: number | null; impressions: number; impressionsBefore: number | null; queries: { query: string; clicks: number }[] } | null;
    crawlers: { from: string | null; to: string | null; total: number; verified: number; by: { name: string; n: number; verified: number }[] } | null;
  };
  done: {
    pages: { piece: string; title: string; live: string; url: string | null; questions: number; before: Tally | null; rechecks: { weeks: number; due: string; result: Tally | null }[]; verdict: string }[];
    fixes: { title: string; done: string; where: string; before: number | null; after: number | null; verdict: string }[];
  };
  cost: { total: number; answers: number; extraction: number; unrecorded: number; perAnswer: number };
  method: { measures: { name: string; text: string }[]; notes: string[] };
  damaged: number;
};

export type DashboardCheck = { run: CheckRun; records: CheckRecords; statements: Statement[] | null };

export type DashboardInput = {
  /** The check the report is for: the end of the period. */
  id: string;
  /** Every check, oldest first; those after `id` are left out. */
  checks: DashboardCheck[];
  days?: number;
  /** Only this assistant (a surface key) or this intent. */
  assistant?: string | null;
  intent?: string | null;
  now: Date;
  plan?: Plan | null;
  fixes?: FixRecord[];
  /** An audit has been run (the fix list has one). */
  audited?: boolean;
  /** The fix list has been made from an audit (fixes/fixes.json names one). */
  fixesMade?: boolean;
  watches?: FixWatch[];
  published?: PublishRecord[];
  search?: { now: SearchConsoleData; before: SearchConsoleData | null } | null;
  analytics?: { now: AnalyticsData; before: AnalyticsData | null } | null;
  bing?: { now: BingData; before: BingData | null } | null;
  crawlers?: CrawlerReport | null;
};

/* ---------- Small helpers ---------- */

const questionKey = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
const brandKey = (brand: Pick<TrackedBrand, "name">) => `brand:${nameKey(brand.name)}`;
const ratio = (tally: Tally) => (tally.of ? tally.n / tally.of : 0);
const pct = (value: number) => `${Math.round(value * 100)}%`;
const tallyText = (tally: Tally) => (tally.of ? pct(tally.n / tally.of) : "–");
const plural = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString("en")} ${count === 1 ? word : many}`;
const list = (items: string[]) => new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(items);
const pad = (value: number) => String(value).padStart(2, "0");
/** The local calendar day, as check ids are named. */
const localDay = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const dayOf = (iso: string) => localDay(new Date(iso));
/** 1 Dec 2026 */
export function longDay(day: string) {
  const date = new Date(`${day.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  return `${date.getUTCDate()} ${date.toLocaleString("en", { month: "short", timeZone: "UTC" })} ${date.getUTCFullYear()}`;
}
const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

function tallyMove(now: Tally, before: Tally): Moved {
  const { change, margin, clear } = rateChange({ named: now.n, answers: now.of }, { named: before.n, answers: before.of });
  return { change, margin, clear };
}

/** A change in average place, with a margin from the two samples' spread (about 95%). */
function placeMove(now: number[], before: number[]): Moved | null {
  const a = mean(now);
  const b = mean(before);
  if (a === null || b === null) return null;
  const variance = (values: number[], average: number) => (values.length > 1 ? values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1) : 0);
  const margin = 1.96 * Math.sqrt(variance(now, a) / now.length + variance(before, b) / before.length);
  return { change: a - b, margin, clear: now.length > 1 && before.length > 1 && Math.abs(a - b) > margin };
}

/* ---------- Each answer, read once ---------- */

type Named = { key: string; name: string; brand: TrackedBrand | null; self: boolean; recommended: boolean; rank: number | null };

type Fact = {
  run: CheckRun;
  at: number;
  day: string;
  qkey: string;
  question: CheckQuestion;
  branded: boolean;
  surface: string;
  assistant: string;
  answer: AnswerRecord;
  extraction: ExtractionRecord;
  names: Named[];
  byKey: Map<string, Named>;
  named: boolean;
  cites: { url: string; domain: string; title: string | null }[];
  searches: string[];
  read: string[];
};

function searchesOf(answer: AnswerRecord) {
  const raw = answer.raw?.searches;
  const queries: string[] = [];
  const read: string[] = [];
  if (!Array.isArray(raw)) return { queries, read };
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as { queries?: unknown; sources?: unknown };
    if (Array.isArray(entry.queries)) for (const query of entry.queries) if (typeof query === "string" && query.trim()) queries.push(query.trim());
    if (Array.isArray(entry.sources)) for (const source of entry.sources) if (typeof source === "string" && /^https?:\/\//i.test(source)) read.push(source);
  }
  return { queries, read: [...new Set(read)] };
}

const domainOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

function readFact(run: CheckRun, row: ReturnType<typeof countedRows>[number], tracked: TrackedBrand[], self: TrackedBrand | undefined): Fact {
  const { answer, extraction, question } = row;
  const names = new Map<string, Named>();
  for (const mention of extraction.mentions ?? []) {
    const brand = matchBrand(mention.key, tracked) ?? (mention.brand ? tracked.find((item) => nameKey(item.name) === nameKey(mention.brand!)) : undefined);
    const key = brand ? brandKey(brand) : mention.key;
    const seen = names.get(key);
    if (seen) {
      seen.recommended ||= Boolean(mention.recommended);
      continue;
    }
    names.set(key, { key, name: brand?.name ?? mention.name, brand: brand ?? null, self: brand?.role === "self", recommended: Boolean(mention.recommended), rank: names.size + 1 });
  }
  // You: as the check found you (the model's list, or plain text search), or in the list by a newer alias.
  const selfKey = self ? brandKey(self) : null;
  const named = Boolean(extraction.named) || (selfKey !== null && names.has(selfKey));
  if (selfKey && self) {
    if (!named) names.delete(selfKey);
    else if (!names.has(selfKey)) names.set(selfKey, { key: selfKey, name: self.name, brand: self, self: true, recommended: false, rank: null });
  }
  // Competitors named in the text but missed by the model's list: counted, without a place.
  for (const brand of tracked) {
    if (brand.role === "self" || names.has(brandKey(brand))) continue;
    if (textNames(answer.text ?? "", brand)) names.set(brandKey(brand), { key: brandKey(brand), name: brand.name, brand, self: false, recommended: false, rank: null });
  }
  const seenUrls = new Set<string>();
  const cites: Fact["cites"] = [];
  for (const citation of answer.citations ?? []) {
    if (!citation?.url || seenUrls.has(citation.url)) continue;
    seenUrls.add(citation.url);
    cites.push({ url: citation.url, domain: (citation.domain || domainOf(citation.url)).toLowerCase(), title: citation.title ?? null });
  }
  const { queries, read } = searchesOf(answer);
  return {
    run,
    at: Date.parse(run.createdAt),
    day: dayOf(run.createdAt),
    qkey: questionKey(question.text),
    question,
    branded: Boolean(self && textNames(question.text, self)),
    surface: answer.surface,
    assistant: SURFACES[answer.surface]?.assistant ?? answer.surface,
    answer,
    extraction,
    names: [...names.values()],
    byKey: names,
    named,
    cites,
    searches: queries,
    read,
  };
}

/* ---------- The measures, over a set of answers ---------- */

type Measures = {
  answers: number;
  named: Tally;
  share: Tally;
  ranks: number[];
  first: Tally;
  recommended: Tally;
  cited: Tally;
};

function measure(facts: Fact[], brand: TrackedBrand, tracked: TrackedBrand[]): Measures {
  const key = brandKey(brand);
  const trackedKeys = new Set(tracked.map(brandKey));
  let named = 0;
  let mentions = 0;
  let first = 0;
  let recommended = 0;
  let cited = 0;
  const ranks: number[] = [];
  for (const fact of facts) {
    const entry = fact.byKey.get(key);
    for (const name of fact.names) if (trackedKeys.has(name.key)) mentions += 1;
    if (entry) {
      named += 1;
      if (entry.rank !== null) ranks.push(entry.rank);
      if (entry.rank === 1) first += 1;
      if (entry.recommended) recommended += 1;
    }
    if (brand.domains.length && fact.cites.some((cite) => isOwnDomain(cite.domain, brand.domains))) cited += 1;
  }
  const of = facts.length;
  return { answers: of, named: { n: named, of }, share: { n: named, of: mentions }, ranks, first: { n: first, of }, recommended: { n: recommended, of }, cited: { n: cited, of } };
}

/**
 * Each assistant's name in the report. Two of the same name (ChatGPT on two
 * models) are told apart by the model: "ChatGPT (gpt-5.6-terra)".
 */
function assistantNamesOf(keys: Iterable<string>) {
  const list = [...new Set(keys)];
  const plain = (key: string) => SURFACES[key]?.assistant ?? key;
  return new Map(list.map((key) => [key, list.filter((other) => plain(other) === plain(key)).length > 1 && SURFACES[key] ? `${plain(key)} (${SURFACES[key].model})` : plain(key)]));
}

/** Every counted answer up to the end check, read once and filtered; the period's and the period before's. */
function collect(input: DashboardInput) {
  const days = Math.max(1, Math.round(input.days ?? DASHBOARD_DAYS));
  const endIndex = input.checks.findIndex((check) => check.run.id === input.id);
  if (endIndex < 0) throw new Error(`No check "${input.id}".`);
  const endRun = input.checks[endIndex].run;
  const endAt = Date.parse(endRun.createdAt);
  const tracked = endRun.brands.filter((brand) => brand.name);
  const self = tracked.find((brand) => brand.role === "self");
  const filter = { assistant: input.assistant || null, intent: input.intent || null };
  const checks = input.checks.slice(0, endIndex + 1).filter((check) => Date.parse(check.run.createdAt) <= endAt);
  const facts: Fact[] = [];
  for (const check of checks) {
    for (const row of countedRows(check.run, check.records)) {
      const fact = readFact(check.run, row, tracked, self);
      if (filter.assistant && fact.surface !== filter.assistant) continue;
      if (filter.intent && (fact.question.intent ?? "") !== filter.intent) continue;
      facts.push(fact);
    }
  }
  const names = assistantNamesOf(facts.map((fact) => fact.surface));
  for (const fact of facts) fact.assistant = names.get(fact.surface) ?? fact.assistant;
  const startAt = endAt - days * DAY_MS;
  const period = facts.filter((fact) => fact.at > startAt && fact.at <= endAt);
  const previous = facts.filter((fact) => fact.at > startAt - days * DAY_MS && fact.at <= startAt);
  return { days, endRun, endAt, tracked, self, filter, checks, facts, startAt, period, previous };
}

/** One row per answer in the period, for a spreadsheet. */
export type AnswerRow = {
  check: string;
  day: string;
  question: string;
  intent: string | null;
  branded: boolean;
  assistant: string;
  surface: string;
  model: string;
  attempt: number;
  named: boolean;
  position: number | null;
  brands: string[];
  recommended: string[];
  cited: string[];
  searches: string[];
  text: string;
};

export function answerRows(input: DashboardInput): AnswerRow[] {
  const { period, self } = collect(input);
  const selfKey = self ? brandKey(self) : "";
  return period.map((fact) => ({
    check: fact.run.id,
    day: fact.day,
    question: fact.question.text,
    intent: fact.question.intent,
    branded: fact.branded,
    assistant: fact.assistant,
    surface: fact.surface,
    model: fact.answer.model,
    attempt: fact.answer.attempt,
    named: fact.named,
    position: fact.byKey.get(selfKey)?.rank ?? null,
    brands: fact.names.map((name) => name.name),
    recommended: fact.names.filter((name) => name.recommended).map((name) => name.name),
    cited: fact.cites.map((cite) => cite.url),
    searches: fact.searches,
    text: fact.answer.text ?? "",
  }));
}

/* ---------- The dashboard ---------- */

export function buildDashboard(input: DashboardInput): Dashboard {
  const { days, endRun, endAt, tracked, self, filter, checks, facts, startAt, period, previous } = collect(input);
  const assistantName = assistantNamesOf(facts.map((fact) => fact.surface));
  const nameOf = (key: string) => assistantName.get(key) ?? SURFACES[key]?.assistant ?? key;
  const rivals = tracked.filter((brand) => brand.role === "competitor");
  const brandName = self?.name || "Your brand";
  const ownDomains = self?.domains ?? [];
  const colorOf = new Map<string, string>(rivals.map((brand, index) => [brandKey(brand), RIVAL_COLORS[index] ?? OTHER_COLOR]));
  // Branded questions are counted apart, unless every question is branded.
  const everyBranded = period.length > 0 && period.every((fact) => fact.branded);
  const counts = (fact: Fact) => everyBranded || !fact.branded;
  const now = period.filter(counts);
  const before = previous.filter(counts);

  // Like for like: question and assistant pairs asked in both periods.
  const pair = (fact: Fact) => `${fact.qkey}|${fact.surface}`;
  const nowPairs = new Set(now.map(pair));
  const beforePairs = new Set(before.map(pair));
  const likeNow = now.filter((fact) => beforePairs.has(pair(fact)));
  const likeBefore = before.filter((fact) => nowPairs.has(pair(fact)));
  const comparable = likeBefore.length > 0;

  const surfaceOrder = Object.keys(SURFACES);
  const bySurface = (a: string, b: string) => {
    const ia = surfaceOrder.indexOf(a);
    const ib = surfaceOrder.indexOf(b);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || (a < b ? -1 : a > b ? 1 : 0);
  };
  const surfaces = [...new Set(now.map((fact) => fact.surface))].sort(bySurface);
  const assistantNames = [...new Set(surfaces.map((key) => SURFACES[key]?.assistant ?? key))];
  const periodChecks = checks.filter((check) => {
    const at = Date.parse(check.run.createdAt);
    return at > startAt && at <= endAt;
  });
  // The checks counted as the period's: one with no answer (stopped before any, or all
  // filtered out) still counts in what the period cost, not in how many checks it pools.
  const answered = (check: DashboardCheck) => facts.some((fact) => fact.run.id === check.run.id);
  const pooledChecks = periodChecks.filter(answered);
  const beforeChecks = checks.filter((check) => {
    const at = Date.parse(check.run.createdAt);
    return at > startAt - days * DAY_MS && at <= startAt && answered(check);
  });

  /* Figures */
  const youNow = self ? measure(now, self, tracked) : null;
  const youLikeNow = self ? measure(likeNow, self, tracked) : null;
  const youLikeBefore = self && comparable ? measure(likeBefore, self, tracked) : null;
  const differs = likeNow.length !== now.length;
  const trendChecks = checks.filter((check) => facts.some((fact) => fact.run.id === check.run.id)).slice(-52);
  const perCheck = trendChecks.map((check) => {
    const own = facts.filter((fact) => fact.run.id === check.run.id);
    const anyUnbranded = own.some((fact) => !fact.branded);
    return { check, facts: own.filter((fact) => !anyUnbranded || !fact.branded) };
  });
  const youTrend = perCheck.map(({ facts: own }) => (self && own.length ? measure(own, self, tracked) : null));

  const rateFigure = (key: "visibility" | "share" | "cited" | "recommended", label: string, pick: (m: Measures) => Tally, detail: (t: Tally) => string): Figure => {
    const tally = youNow ? pick(youNow) : { n: 0, of: 0 };
    const likeTally = youLikeNow ? pick(youLikeNow) : null;
    const beforeTally = youLikeBefore ? pick(youLikeBefore) : null;
    return {
      key,
      label,
      value: tallyText(tally),
      number: tally.of ? ratio(tally) : null,
      tally,
      detail: detail(tally),
      before: beforeTally ? tallyText(beforeTally) : null,
      beforeNumber: beforeTally && beforeTally.of ? ratio(beforeTally) : null,
      nowLike: beforeTally && differs && likeTally ? tallyText(likeTally) : null,
      moved: beforeTally && likeTally && beforeTally.of && likeTally.of ? { ...tallyMove(likeTally, beforeTally), unit: "points" } : null,
      trend: youTrend.map((m) => (m && pick(m).of ? ratio(pick(m)) : null)),
    };
  };
  const position = youNow ? mean(youNow.ranks) : null;
  const positionMove = youLikeNow && youLikeBefore ? placeMove(youLikeNow.ranks, youLikeBefore.ranks) : null;
  const figures: Figure[] = [
    rateFigure("visibility", "Visibility", (m) => m.named, (t) => `named in ${t.n} of ${plural(t.of, "answer")}`),
    rateFigure("share", "Share of voice", (m) => m.share, (t) => `${t.n} of ${t.of} tracked brands' mentions`),
    {
      key: "position",
      label: "Position",
      value: position === null ? "–" : position.toFixed(1),
      number: position,
      tally: null,
      detail: youNow?.ranks.length ? `average place when named (${plural(youNow.ranks.length, "answer")})` : "not ranked in any answer",
      before: youLikeBefore && youLikeBefore.ranks.length ? mean(youLikeBefore.ranks)!.toFixed(1) : null,
      beforeNumber: youLikeBefore ? mean(youLikeBefore.ranks) : null,
      nowLike: youLikeNow && youLikeBefore?.ranks.length && differs && youLikeNow.ranks.length ? mean(youLikeNow.ranks)!.toFixed(1) : null,
      moved: positionMove ? { ...positionMove, unit: "places" } : null,
      lowerIsBetter: true,
      trend: youTrend.map((m) => (m ? mean(m.ranks) : null)),
    },
    rateFigure("cited", "Your site cited", (m) => m.cited, (t) => `in ${t.n} of ${plural(t.of, "answer")}`),
    rateFigure("recommended", "Recommended", (m) => m.recommended, (t) => `in ${t.n} of ${plural(t.of, "answer")}`),
  ];

  /* Brands */
  const brands: BrandRow[] = tracked
    .filter((brand) => brand.role === "self" || brand.role === "competitor")
    .map((brand) => {
      const m = measure(now, brand, tracked);
      const likeM = comparable ? measure(likeNow, brand, tracked) : null;
      const beforeM = comparable ? measure(likeBefore, brand, tracked) : null;
      return {
        name: brand.name,
        aliases: brand.aliases ?? [],
        you: brand.role === "self",
        color: brand.role === "self" ? "#c8ff3d" : (colorOf.get(brandKey(brand)) ?? OTHER_COLOR),
        visibility: m.named,
        before: beforeM ? beforeM.named : null,
        moved: likeM && beforeM && likeM.answers && beforeM.answers ? tallyMove(likeM.named, beforeM.named) : null,
        share: ratio(m.share),
        shareBefore: beforeM && beforeM.share.of ? ratio(beforeM.share) : null,
        position: mean(m.ranks),
        ranked: m.ranks.length,
        first: m.first,
        recommended: m.recommended,
        cited: m.cited,
        sentiment: null,
      };
    })
    .sort((a, b) => b.visibility.n - a.visibility.n || Number(b.you) - Number(a.you) || (a.name < b.name ? -1 : 1));

  /* Brands named that aren't tracked */
  const untrackedMap = new Map<string, Untracked & { qs: Set<string> }>();
  for (const fact of now) {
    for (const name of fact.names) {
      if (name.brand) continue;
      const entry = untrackedMap.get(name.key) ?? { name: name.name, recommended: 0, named: 0, questions: 0, qs: new Set<string>() };
      entry.named += 1;
      if (name.recommended) entry.recommended += 1;
      entry.qs.add(fact.qkey);
      untrackedMap.set(name.key, entry);
    }
  }
  const untracked = [...untrackedMap.values()]
    .filter((entry) => entry.recommended >= 2)
    .map(({ qs, ...entry }) => ({ ...entry, questions: qs.size }))
    .sort((a, b) => b.recommended - a.recommended || b.named - a.named || (a.name < b.name ? -1 : 1))
    .slice(0, 10);

  /* Who's named most, in a set of answers */
  const topNames = (set: Fact[], limit: number, withYou = true) => {
    const counts = new Map<string, { name: string; n: number; you: boolean; tracked: boolean; key: string }>();
    for (const fact of set) {
      for (const name of fact.names) {
        if (!withYou && name.self) continue;
        const entry = counts.get(name.key) ?? { name: name.name, n: 0, you: name.self, tracked: Boolean(name.brand), key: name.key };
        entry.n += 1;
        counts.set(name.key, entry);
      }
    }
    return [...counts.values()].sort((a, b) => b.n - a.n || Number(b.you) - Number(a.you) || (a.name < b.name ? -1 : 1)).slice(0, limit);
  };
  const colorFor = (entry: { key: string; you: boolean }) => (entry.you ? "#c8ff3d" : (colorOf.get(entry.key) ?? OTHER_COLOR));

  /* By assistant */
  const assistants: AssistantCard[] = surfaces.map((key) => {
    const set = now.filter((fact) => fact.surface === key);
    const likeSet = likeNow.filter((fact) => fact.surface === key);
    const beforeSet = likeBefore.filter((fact) => fact.surface === key);
    const you = { n: set.filter((fact) => fact.named).length, of: set.length };
    const likeYou = { n: likeSet.filter((fact) => fact.named).length, of: likeSet.length };
    const beforeYou = beforeSet.length ? { n: beforeSet.filter((fact) => fact.named).length, of: beforeSet.length } : null;
    const top = topNames(set, 5, false);
    const rows = [{ name: brandName, color: "#c8ff3d", you: true, rate: ratio(you) }, ...top.slice(0, 4).map((entry) => ({ name: entry.name, color: colorFor(entry), you: false, rate: entry.n / Math.max(1, set.length) }))];
    return {
      key,
      assistant: nameOf(key),
      label: SURFACES[key]?.label ?? key,
      you,
      before: beforeYou,
      moved: beforeYou && likeYou.of ? tallyMove(likeYou, beforeYou) : null,
      cited: { n: set.filter((fact) => fact.cites.some((cite) => isOwnDomain(cite.domain, ownDomains))).length, of: set.length },
      brands: rows.sort((a, b) => b.rate - a.rate || Number(b.you) - Number(a.you)),
    };
  });

  /* Questions, in the end check's order, then any asked only earlier in the period */
  const questionOrder = new Map(endRun.questions.map((question, index) => [questionKey(question.text), index]));
  const qkeys = [...new Set(period.map((fact) => fact.qkey))].sort((a, b) => (questionOrder.get(a) ?? 1e6) - (questionOrder.get(b) ?? 1e6) || (a < b ? -1 : 1));
  const cell = (set: Fact[]): Cell => ({ n: set.filter((fact) => fact.named).length, of: set.length, top: topNames(set, 1, false)[0]?.name ?? null });
  const pieces = (input.plan?.pieces ?? []).filter((piece) => piece.status !== "dismissed");
  const pieceFor = (fact: Fact) => {
    const matches = pieces.filter((piece) => piece.targetQuestions.some((target) => (target.id && target.id === fact.question.id) || questionKey(target.text) === fact.qkey));
    const live = matches.find((piece) => piece.status !== "published") ?? matches[0];
    return live ? { id: live.id, title: live.title, status: live.status } : null;
  };
  const anchor = (index: number) => `question-${index + 1}`;
  const questions: QuestionView[] = qkeys.map((qkey, index) => {
    const set = period.filter((fact) => fact.qkey === qkey);
    const latestAt = Math.max(...set.map((fact) => fact.at));
    const latest = set.filter((fact) => fact.at === latestAt);
    const sample = latest[0];
    const likeSet = likeNow.filter((fact) => fact.qkey === qkey);
    const beforeSet = likeBefore.filter((fact) => fact.qkey === qkey);
    return {
      id: anchor(index),
      text: sample.question.text,
      intent: sample.question.intent,
      branded: sample.branded,
      you: { n: set.filter((fact) => fact.named).length, of: set.length },
      before: beforeSet.length && likeSet.length ? { n: beforeSet.filter((fact) => fact.named).length, of: beforeSet.length } : null,
      byAssistant: surfaces.map((key) => cell(set.filter((fact) => fact.surface === key))),
      top: topNames(set, 5).map(({ name, n, you }) => ({ name, n, you })),
      piece: pieceFor(sample),
      latest: sample.day,
      answers: latest
        .sort((a, b) => bySurface(a.surface, b.surface) || a.answer.attempt - b.answer.attempt)
        .map((fact) => ({
          surface: fact.surface,
          assistant: fact.assistant,
          model: fact.answer.model,
          check: fact.run.id,
          day: fact.day,
          attempt: fact.answer.attempt,
          named: fact.named,
          position: fact.byKey.get(self ? brandKey(self) : "")?.rank ?? null,
          brands: fact.names.map((name) => ({ name: name.name, recommended: name.recommended, you: name.self, tracked: Boolean(name.brand) })),
          text: fact.answer.text ?? "",
          cited: fact.cites.map((cite) => ({ url: cite.url, title: cite.title, own: isOwnDomain(cite.domain, ownDomains) })),
          searches: fact.searches,
          read: fact.read.length,
          readOwn: fact.read.filter((url) => isOwnDomain(domainOf(url), ownDomains)).length,
        })),
    };
  });

  /* Grid: questions against assistants */
  const gridRows = questions.map((question, index) => {
    const set = period.filter((fact) => fact.qkey === qkeys[index]);
    return { id: question.id, text: question.text, branded: question.branded && !everyBranded, cells: question.byAssistant, all: cell(set) };
  });
  const grid = {
    keys: surfaces,
    assistants: surfaces.map(nameOf),
    rows: [...gridRows.filter((row) => !row.branded), ...gridRows.filter((row) => row.branded)],
    totals: surfaces.map((key) => cell(now.filter((fact) => fact.surface === key))),
    all: cell(now),
  };

  /* Sources: every answer in the period, branded or not */
  const siteMap = new Map<string, { answers: Set<Fact>; named: number; questions: Set<string>; assistants: Set<string>; recommends: Map<string, { name: string; n: number }> }>();
  const pageMap = new Map<string, { title: string | null; answers: number; named: number; questions: Set<string> }>();
  const ownMap = new Map<string, { cited: number; read: number; questions: Set<string> }>();
  const citedNotNamed = new Map<string, number>();
  const namedNotCited = new Map<string, number>();
  let citing = 0;
  for (const fact of period) {
    if (fact.cites.length) citing += 1;
    const ownCited = fact.cites.some((cite) => isOwnDomain(cite.domain, ownDomains));
    if (ownCited && !fact.named) citedNotNamed.set(fact.question.text, (citedNotNamed.get(fact.question.text) ?? 0) + 1);
    if (!ownCited && fact.named) namedNotCited.set(fact.question.text, (namedNotCited.get(fact.question.text) ?? 0) + 1);
    for (const domain of new Set(fact.cites.map((cite) => cite.domain).filter(Boolean))) {
      const entry = siteMap.get(domain) ?? { answers: new Set<Fact>(), named: 0, questions: new Set<string>(), assistants: new Set<string>(), recommends: new Map() };
      entry.answers.add(fact);
      if (fact.named) entry.named += 1;
      entry.questions.add(fact.qkey);
      entry.assistants.add(fact.assistant);
      for (const name of fact.names) {
        if (!name.recommended) continue;
        const item = entry.recommends.get(name.key) ?? { name: name.name, n: 0 };
        item.n += 1;
        entry.recommends.set(name.key, item);
      }
      siteMap.set(domain, entry);
    }
    for (const cite of fact.cites) {
      const entry = pageMap.get(cite.url) ?? { title: null, answers: 0, named: 0, questions: new Set<string>() };
      entry.title ??= cite.title;
      entry.answers += 1;
      if (fact.named) entry.named += 1;
      entry.questions.add(fact.qkey);
      pageMap.set(cite.url, entry);
      if (isOwnDomain(cite.domain, ownDomains)) {
        const own = ownMap.get(cite.url) ?? { cited: 0, read: 0, questions: new Set<string>() };
        own.cited += 1;
        own.questions.add(fact.qkey);
        ownMap.set(cite.url, own);
      }
    }
    for (const url of fact.read) {
      if (!isOwnDomain(domainOf(url), ownDomains)) continue;
      const own = ownMap.get(url) ?? { cited: 0, read: 0, questions: new Set<string>() };
      own.read += 1;
      own.questions.add(fact.qkey);
      ownMap.set(url, own);
    }
  }
  const sites: SiteRow[] = [...siteMap.entries()]
    .map(([domain, entry]) => ({
      domain,
      kind: null,
      own: isOwnDomain(domain, ownDomains),
      answers: entry.answers.size,
      named: entry.named,
      questions: entry.questions.size,
      assistants: [...entry.assistants],
      recommends: [...entry.recommends.values()].sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1)).slice(0, 3),
    }))
    .sort((a, b) => b.answers - a.answers || (a.domain < b.domain ? -1 : 1))
    .slice(0, 25);
  const pages: PageRow[] = [...pageMap.entries()]
    .map(([url, entry]) => ({ url, title: entry.title, own: isOwnDomain(domainOf(url), ownDomains), answers: entry.answers, named: entry.named, questions: entry.questions.size, kind: null, names: null, move: null }))
    .sort((a, b) => b.answers - a.answers || (a.url < b.url ? -1 : 1))
    .slice(0, 25);
  const byCount = (map: Map<string, number>) => [...map.entries()].map(([question, n]) => ({ question, n })).sort((a, b) => b.n - a.n || (a.question < b.question ? -1 : 1));

  /* Searches the assistants ran */
  const queryMap = new Map<string, { query: string; times: number; questions: Set<string> }>();
  let answersWith = 0;
  const searchers = new Set<string>();
  for (const fact of period) {
    if (!fact.searches.length) continue;
    answersWith += 1;
    searchers.add(fact.assistant);
    for (const query of fact.searches) {
      const key = query.toLowerCase().replace(/\s+/g, " ");
      const entry = queryMap.get(key) ?? { query, times: 0, questions: new Set<string>() };
      entry.times += 1;
      entry.questions.add(fact.question.text);
      queryMap.set(key, entry);
    }
  }
  const searchRows = [...queryMap.values()]
    .map((entry) => ({ query: entry.query, times: entry.times, questions: [...entry.questions].slice(0, 3), state: null }))
    .sort((a, b) => b.times - a.times || (a.query < b.query ? -1 : 1));

  /* Wrong statements, from every reviewed check in the period */
  const reviewed = periodChecks.filter((check) => check.statements !== null);
  const statements = reviewed.length
    ? reviewed.flatMap((check) =>
        (check.statements ?? [])
          .filter((statement) => !filter.assistant || statement.answer.startsWith(`${filter.assistant}/`))
          .map((statement) => ({ assistant: statement.assistant, question: statement.question, says: statement.says, fact: statement.fact, kind: statement.kind, day: dayOf(check.run.createdAt) })),
      )
    : null;

  /* Over time */
  const lines = [
    ...(self ? [{ name: self.name, color: "#c8ff3d", you: true, values: youTrend.map((m) => (m && m.answers ? ratio(m.named) : null)) }] : []),
    ...rivals.slice(0, RIVAL_COLORS.length).map((brand) => ({
      name: brand.name,
      color: colorOf.get(brandKey(brand))!,
      you: false,
      values: perCheck.map(({ facts: own }) => (own.length ? ratio(measure(own, brand, tracked).named) : null)),
    })),
  ];
  const firstDay = perCheck.length ? dayOf(perCheck[0].check.run.createdAt) : dayOf(endRun.createdAt);
  const lastDay = dayOf(endRun.createdAt);
  const titleOf = (piece: string) => input.plan?.pieces.find((item) => item.id === piece)?.title ?? piece;
  const events: Dashboard["series"]["events"] = [
    ...(input.published ?? []).filter((record) => record.live?.date).map((record) => ({ day: record.live!.date.slice(0, 10), kind: "page" as const, label: `Page went live: ${titleOf(record.piece)} (${longDay(record.live!.date)})` })),
    ...(input.fixes ?? []).filter((fix) => fix.status === "done" && fix.doneAt).map((fix) => ({ day: fix.doneAt!.slice(0, 10), kind: "fix" as const, label: `Fix made: ${fix.title} (${longDay(fix.doneAt!)})` })),
  ]
    .filter((event) => event.day >= firstDay && event.day <= lastDay)
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));

  /* Done: pages that went live, fixes and their search data */
  const sumTally = (items: { named: number | null; total: number | null }[]) => {
    const known = items.filter((item) => item.total);
    return known.length ? { n: known.reduce((sum, item) => sum + (item.named ?? 0), 0), of: known.reduce((sum, item) => sum + (item.total ?? 0), 0) } : null;
  };
  const donePages = (input.published ?? [])
    .filter((record) => record.live)
    .map((record) => {
      const beforeTally = sumTally(record.baseline);
      const rechecks = record.rechecks.map((recheck) => ({ weeks: recheck.weeks, due: recheck.due, result: recheck.results ? sumTally(recheck.results) : null }));
      const latest = [...rechecks].reverse().find((recheck) => recheck.result);
      const next = rechecks.find((recheck) => !recheck.result);
      const verdict = latest?.result
        ? `${latest.weeks} weeks on: named in ${latest.result.n} of ${latest.result.of}${beforeTally ? `, from ${beforeTally.n} of ${beforeTally.of}` : ""}.`
        : next
          ? `Waiting for the ${next.weeks}-week re-check (${longDay(next.due)}).`
          : "No re-check scheduled.";
      return { piece: record.piece, title: titleOf(record.piece), live: record.live!.date.slice(0, 10), url: record.live!.url || null, questions: record.baseline.length, before: beforeTally, rechecks, verdict };
    })
    .sort((a, b) => (a.live < b.live ? 1 : -1));
  const doneFixes = (input.watches ?? []).map((watch) => ({
    title: watch.title,
    done: watch.doneAt.slice(0, 10),
    where: watch.scope === "site" ? "the whole site" : watch.where,
    before: watch.before?.clicks ?? null,
    after: watch.after?.clicks ?? null,
    verdict:
      watch.state === "no search data"
        ? "No Google Search data to compare (turn on the add-on)."
        : watch.state === "watching"
          ? `Watching: the 28 days after are in on ${longDay(watch.readyOn)}.`
          : watch.change
            ? `${watch.change.clicks >= 0 ? "+" : "−"}${Math.abs(watch.change.clicks)} clicks, ${watch.change.clear ? "more than the usual variation" : "within the usual variation"}.`
            : "Done.",
  }));

  /* Search data from the add-ons */
  const search = input.search ?? null;
  const google = search
    ? {
        start: search.now.range.start,
        end: search.now.range.end,
        clicks: search.now.totals.clicks,
        clicksBefore: search.before?.totals.clicks ?? null,
        impressions: search.now.totals.impressions,
        impressionsBefore: search.before?.totals.impressions ?? null,
        position: search.now.totals.position,
        pages: search.now.pages.slice(0, 6).map((page) => ({ page: page.key, clicks: page.clicks, before: search.before?.pages.find((item) => item.key === page.key)?.clicks ?? null })),
      }
    : null;
  const analytics = input.analytics ?? null;
  const visits = analytics
    ? {
        start: analytics.now.range.start,
        end: analytics.now.range.end,
        total: analytics.now.totals.sessions,
        ai: analytics.now.totals.aiSessions,
        aiBefore: analytics.before?.totals.aiSessions ?? null,
        by: Object.entries(analytics.now.totals.aiSources)
          .map(([name, n]) => ({ name, n }))
          .sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1)),
      }
    : null;
  const bingData = input.bing ?? null;
  const bing = bingData
    ? {
        start: bingData.now.range.start,
        end: bingData.now.range.end,
        clicks: bingData.now.totals.clicks,
        clicksBefore: bingData.before?.totals.clicks ?? null,
        impressions: bingData.now.totals.impressions,
        impressionsBefore: bingData.before?.totals.impressions ?? null,
        queries: bingData.now.queries.slice(0, 6).map((row) => ({ query: row.key, clicks: row.clicks })),
      }
    : null;
  const crawlerReport = input.crawlers ?? null;
  const crawlers = crawlerReport
    ? {
        from: crawlerReport.from,
        to: crawlerReport.to,
        total: crawlerReport.crawlerRequests,
        verified: crawlerReport.crawlers.reduce((sum, row) => sum + row.verified, 0),
        by: crawlerReport.crawlers
          .map((row) => ({ name: row.name, n: row.requests, verified: row.verified }))
          .sort((a, b) => b.n - a.n)
          .slice(0, 8),
      }
    : null;

  /* Cost of the checks in the period */
  const spend = periodChecks.reduce(
    (sum, check) => {
      const one = spendOf(check.records);
      return { total: sum.total + one.total, answers: sum.answers + one.answers, extraction: sum.extraction + one.extraction, unrecorded: sum.unrecorded + one.unrecorded };
    },
    { total: 0, answers: 0, extraction: 0, unrecorded: 0 },
  );
  const allAnswers = periodChecks.reduce((sum, check) => sum + countedRows(check.run, check.records).length, 0);

  /* The headline */
  const you = figures[0];
  const unbrandedQuestions = new Set(now.map((fact) => fact.qkey)).size;
  const brandedSet = period.filter((fact) => fact.branded);
  const brandedQuestions = new Set(brandedSet.map((fact) => fact.qkey)).size;
  const esc = chartEscape;
  let headline: string;
  if (!now.length) {
    headline = esc(`No answers were counted in the ${days} days to ${longDay(lastDay)}${filter.assistant || filter.intent ? " for this filter" : ""}.`);
  } else {
    headline =
      `${esc(brandName)} was named in <span class="hl">${esc(you.value)}</span> of the ${esc(plural(now.length, "answer"))} ${esc(list(assistantNames))} gave to ${esc(plural(unbrandedQuestions, "buyer question"))} in the ${days} days to ${esc(longDay(lastDay))}.`;
    const moved = you.moved;
    if (moved && you.before !== null) {
      const amount = Math.abs(Math.round(moved.change));
      headline += moved.clear
        ? esc(` ${moved.change > 0 ? "Up" : "Down"} ${amount} ${amount === 1 ? "point" : "points"} on the ${days} days before (${you.before}${you.nowLike ? `, against ${you.nowLike} now on the same questions and assistants` : ""}), more than the usual variation.`)
        : esc(` The ${days} days before: ${you.before}${you.nowLike ? ` (${you.nowLike} now on the same questions and assistants)` : ""}, a change within the usual variation.`);
    }
    const ahead = brands.filter((brand) => !brand.you && brand.visibility.n > 0).slice(0, 3);
    if (ahead.length) headline += esc(` Named most instead: ${list(ahead.map((brand) => `${brand.name} (${tallyText(brand.visibility)})`))}.`);
    else if (untracked.length) headline += esc(` Recommended most instead: ${list(untracked.slice(0, 3).map((item) => `${item.name} (${item.recommended})`))}.`);
    if (brandedQuestions && !everyBranded) headline += esc(` ${plural(brandedQuestions, "question")} naming you ${brandedQuestions === 1 ? "is" : "are"} counted apart.`);
  }

  /* What to do next */
  const todo = todoList({ now, period, self, ownDomains, rivals, pieces: input.plan?.pieces ?? [], fixes: input.fixes ?? [], fixesMade: Boolean(input.fixesMade), audited: Boolean(input.audited), statements, untracked });

  /* How the numbers are made */
  const method = {
    measures: [
      { name: "Visibility", text: "The share of answers that name the brand, anywhere in the answer." },
      { name: "Share of voice", text: "The brand's mentions out of all tracked brands' mentions (you and competitors.yaml), each brand counted once per answer." },
      { name: "Position", text: "Where the brand comes among the brands an answer names, each counted once; averaged over the answers that list it. Lower is better." },
      { name: "First place", text: "The share of answers that name the brand before any other brand." },
      { name: "Recommended", text: "The share of answers that present the brand as one the reader could choose, as a model judges it." },
      { name: "Site cited", text: "The share of answers that cite a page on the brand's own site (its domains in profile.yaml or competitors.yaml)." },
      { name: "Read", text: "A page ChatGPT opened while searching, whether or not the answer cites it. Other assistants don't say." },
    ],
    notes: [
      `The period is the ${days} days to the check started ${longDay(lastDay)}: ${plural(pooledChecks.length, "check")}, pooled. Each check asks every question on every assistant, so the period's numbers are the answers added up.`,
      comparable
        ? `Changes are against the ${days} days before (${plural(beforeChecks.length, "check")}), like for like: only the ${plural(new Set(likeNow.map(pair)).size, "question and assistant pair")} asked in both periods.`
        : `There's no check in the ${days} days before, so there's no change to show yet.`,
      everyBranded
        ? "Every question names you, so all of them are counted."
        : brandedQuestions
          ? `Questions that name you (${brandedQuestions}) are counted apart: an assistant asked about you by name almost always names you.`
          : "No question names you, so every answer is counted.",
      "Answers vary from one ask to the next. A change smaller than its margin (about 95%) is within the usual variation between two samples this size.",
      "Answers come from the assistants' APIs; what a person sees in each app can differ. Brands are found by a model and checked against your brand list, then by plain text search.",
      ...(filter.assistant || filter.intent ? [`Only ${[filter.assistant ? `answers from ${SURFACES[filter.assistant]?.assistant ?? filter.assistant}` : "", filter.intent ? `questions with the intent "${filter.intent}"` : ""].filter(Boolean).join(" and ")}.`] : []),
    ],
  };

  return {
    generatedAt: input.now.toISOString(),
    check: { id: endRun.id, status: endRun.status },
    brand: { name: brandName, domains: ownDomains },
    filter,
    period: {
      days,
      start: localDay(new Date(startAt + 1)),
      end: lastDay,
      checks: pooledChecks.map((check) => ({ id: check.run.id, day: dayOf(check.run.createdAt), answers: facts.filter((fact) => fact.run.id === check.run.id && counts(fact)).length })),
      before: beforeChecks.length ? { start: localDay(new Date(startAt - days * DAY_MS + 1)), end: localDay(new Date(startAt)), checks: beforeChecks.length, answers: before.length } : null,
      like: comparable ? { pairs: new Set(likeNow.map(pair)).size, now: likeNow.length, before: likeBefore.length } : null,
    },
    totals: {
      answers: now.length,
      questions: unbrandedQuestions,
      assistants: assistantNames,
      all: period.length,
      branded: { questions: brandedQuestions, answers: brandedSet.length, named: brandedSet.filter((fact) => fact.named).length, counted: everyBranded },
    },
    headline,
    figures,
    todo,
    series: { days: perCheck.map(({ check }) => dayOf(check.run.createdAt)), lines, events },
    brands,
    untracked,
    assistants,
    grid,
    questions,
    sources: {
      kinds: null,
      cited: citing,
      sites,
      pages,
      own: [...ownMap.entries()].map(([url, entry]) => ({ url, cited: entry.cited, read: entry.read, questions: entry.questions.size })).sort((a, b) => b.cited - a.cited || b.read - a.read || (a.url < b.url ? -1 : 1)),
      citedNotNamed: byCount(citedNotNamed),
      namedNotCited: byCount(namedNotCited),
    },
    searches: { total: searchRows.reduce((sum, row) => sum + row.times, 0), answersWith, answersFrom: [...searchers], rows: searchRows },
    statements,
    data: { google, visits, bing, crawlers },
    done: { pages: donePages, fixes: doneFixes },
    cost: { ...spend, perAnswer: allAnswers ? spend.total / allAnswers : 0 },
    method,
    damaged: periodChecks.reduce((sum, check) => sum + check.records.damaged, 0),
  };
}

/* ---------- What to do next ---------- */

const NEXT_STEP: Record<string, { how: string; command: (id: string) => string | null }> = {
  planned: { how: "Gather the sources it will rest on.", command: (id) => `npx answerkit research ${id}` },
  researched: { how: "Start the draft from its research.", command: (id) => `npx answerkit draft ${id}` },
  writing: { how: "Finish the draft and run the editor over it.", command: (id) => `npx answerkit edit ${id}` },
  review: { how: "Read it and approve it, or comment.", command: (id) => `npx answerkit diff ${id}` },
  approved: { how: "Send it to the site as a draft.", command: (id) => `npx answerkit publish ${id}` },
};

function todoList(params: {
  now: Fact[];
  period: Fact[];
  self: TrackedBrand | undefined;
  ownDomains: string[];
  rivals: TrackedBrand[];
  /** Every piece in the plan, dismissed ones too (a dismissed placement isn't suggested again). */
  pieces: NonNullable<Plan["pieces"]>;
  fixes: FixRecord[];
  /** The fix list has been made from an audit. */
  fixesMade: boolean;
  audited: boolean;
  statements: DashboardStatement[] | null;
  untracked: Untracked[];
}): TodoItem[] {
  const { now, period, ownDomains, rivals, fixes, fixesMade, audited, statements } = params;
  const pieces = params.pieces.filter((piece) => piece.status !== "dismissed");
  const items: TodoItem[] = [];
  const unnamed = now.filter((fact) => !fact.named);

  // The site, readable by AI: the first open fix, or the audit that finds them.
  const open = fixes.filter((fix) => fix.status === "open");
  if (open.length) {
    const fix = open[0];
    items.push({
      group: "readable",
      title: fix.title,
      evidence: `${fix.why}${open.length > 1 ? ` The first of ${open.length} open fixes from the audit.` : ""}`,
      how: fix.how,
      command: "npx answerkit fixes",
      stake: unnamed.length,
    });
  } else if (audited && !fixesMade) {
    items.push({
      group: "readable",
      title: "Go through the audit's fixes, most urgent first",
      evidence: `The audit has run, and its findings aren't a fix list yet. If assistants can't fetch or read your pages, no page of yours can be cited; ${plural(unnamed.length, "answer")} in the period didn't name you.`,
      how: "The fix list takes the audit's findings in order of what is at stake, one a day.",
      command: "npx answerkit fixes",
      stake: unnamed.length,
    });
  } else if (!audited) {
    items.push({
      group: "readable",
      title: "Check that AI crawlers can read your site",
      evidence: `No audit yet. If assistants can't fetch or read your pages, no page of yours can be cited; ${plural(unnamed.length, "answer")} in the period didn't name you.`,
      how: "The audit crawls the site and lists what to fix, most urgent first.",
      command: "npx answerkit audit",
      stake: unnamed.length,
    });
  }

  // Your own pages: planned pieces aimed at questions where you're missing, then gaps with no piece.
  const unnamedOn = (target: { id: string | null; text: string }) =>
    period.filter((fact) => ((target.id && fact.question.id === target.id) || fact.qkey === questionKey(target.text)) && !fact.named);
  // Furthest along first among equals: it's the nearest to done.
  const stage = (status: string) => Object.keys(NEXT_STEP).indexOf(status);
  const ranked = pieces
    .filter((piece) => NEXT_STEP[piece.status])
    .map((piece) => {
      const missed = new Set(piece.targetQuestions.flatMap(unnamedOn));
      const rivalsNamed = [...new Set([...missed].flatMap((fact) => fact.names.filter((name) => !name.self).map((name) => name.name)))].slice(0, 3);
      return { piece, missed: missed.size, rivalsNamed };
    })
    .filter((item) => item.missed > 0)
    .sort((a, b) => b.missed - a.missed || stage(b.piece.status) - stage(a.piece.status) || (a.piece.id < b.piece.id ? -1 : 1));
  const active = ranked.filter((item) => item.piece.kind !== "placement");
  const placements = ranked.filter((item) => item.piece.kind === "placement");
  for (const { piece, missed, rivalsNamed } of [...active.slice(0, 3), ...placements.slice(0, 2)]) {
    const step = NEXT_STEP[piece.status];
    items.push({
      group: piece.kind === "placement" ? "elsewhere" : "own-pages",
      title: piece.kind === "placement" ? piece.title : `${piece.kind === "refresh" ? "Refresh" : "Write"}: ${piece.title}`,
      evidence: `${plural(missed, "answer")} to its questions didn't name you${rivalsNamed.length ? `; they named ${list(rivalsNamed)}` : ""}. In the plan, ${piece.status}.`,
      how: step.how,
      command: step.command(piece.id),
      stake: missed,
    });
  }
  if (active.length < 3) {
    const covered = new Set(pieces.flatMap((piece) => piece.targetQuestions.map((target) => questionKey(target.text))));
    const gaps = new Map<string, { text: string; missed: number; rivals: Set<string> }>();
    for (const fact of now) {
      if (fact.named || covered.has(fact.qkey)) continue;
      const entry = gaps.get(fact.qkey) ?? { text: fact.question.text, missed: 0, rivals: new Set<string>() };
      entry.missed += 1;
      for (const name of fact.names) if (!name.self) entry.rivals.add(name.name);
      gaps.set(fact.qkey, entry);
    }
    const ranked = [...gaps.values()].sort((a, b) => b.rivals.size - a.rivals.size || b.missed - a.missed || (a.text < b.text ? -1 : 1));
    for (const gap of ranked.slice(0, 3 - active.length)) {
      const named = [...gap.rivals].slice(0, 3);
      items.push({
        group: "own-pages",
        title: `Plan a page for “${gap.text}”`,
        evidence: `${plural(gap.missed, "answer")} didn't name you${named.length ? `; they named ${list(gap.rivals.size > 3 ? [...named, `${gap.rivals.size - 3} more`] : named)}` : ""}. No piece in the plan aims at it.`,
        how: "The plan turns questions like this into pieces, each with the reason and the evidence.",
        command: "npx answerkit plan",
        stake: gap.missed,
      });
    }
  }

  // Elsewhere: sites cited in answers that don't name you, not yours or a competitor's,
  // and not one the plan already has a placement for (or the owner turned down).
  // An agency or a product the answers name, tracked or not, is a competitor too: its
  // own site (siegemedia.com for "Siege Media") won't list you, so it isn't suggested.
  // Platforms and publications (G2, Capterra, Reddit, a magazine) are where to be named.
  const rivalDomains = rivals.flatMap((brand) => brand.domains);
  const planned = params.pieces.flatMap((piece) => (piece.kind === "placement" && piece.fingerprint?.startsWith("site:") ? [piece.fingerprint.slice(5).toLowerCase()] : []));
  const compact = (text: string) => text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const brandWords = [
    ...new Set(
      [
        ...rivals.flatMap((brand) => [brand.name, ...brand.aliases]),
        ...period.flatMap((fact) => (fact.extraction.mentions ?? []).filter((mention) => mention.kind === "agency" || mention.kind === "software").map((mention) => mention.name)),
      ]
        .flatMap((name) => [compact(name), compact(nameKey(name))])
        .filter((word) => word.length >= 3),
    ),
  ];
  // Every label but the last (the TLD): "help.dubsado.com" is Dubsado's. A name of six
  // letters or more may sit inside the label ("beomniscient" for "Omniscient Digital"),
  // and a label of five or more may start the name ("aikit" for "aiKit Quote Studio").
  const brandSite = (domain: string) =>
    domain
      .toLowerCase()
      .split(".")
      .slice(0, -1)
      .map((label) => label.replace(/-/g, ""))
      .some((label) => brandWords.some((word) => label === word || (word.length >= 6 && label.includes(word)) || (label.length >= 5 && word.startsWith(label))));
  const elsewhere = new Map<string, { answers: number; recommends: Map<string, number> }>();
  for (const fact of unnamed) {
    for (const domain of new Set(fact.cites.map((cite) => cite.domain).filter(Boolean))) {
      if (isOwnDomain(domain, ownDomains) || isOwnDomain(domain, rivalDomains) || isOwnDomain(domain, planned) || brandSite(domain)) continue;
      const entry = elsewhere.get(domain) ?? { answers: 0, recommends: new Map() };
      entry.answers += 1;
      for (const name of fact.names) if (name.recommended) entry.recommends.set(name.name, (entry.recommends.get(name.name) ?? 0) + 1);
      elsewhere.set(domain, entry);
    }
  }
  for (const [domain, entry] of [...elsewhere.entries()].sort((a, b) => b[1].answers - a[1].answers || (a[0] < b[0] ? -1 : 1)).slice(0, 3)) {
    if (entry.answers < 2 && items.length >= 3) break;
    const top = [...entry.recommends.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name);
    items.push({
      group: "elsewhere",
      title: `Get named on ${domain}`,
      evidence: `Cited in ${plural(entry.answers, "answer")} that didn't name you${top.length ? `; those answers recommend ${list(top)}` : ""}.`,
      how: "Find the pages there that assistants cite for your questions, and ask to be listed, reviewed or quoted.",
      command: null,
      stake: entry.answers,
    });
  }

  // Wrong statements found in the answers.
  for (const statement of (statements ?? []).slice(0, 3)) {
    items.push({
      group: "wrong",
      title: `Correct: “${statement.says.length > 90 ? `${statement.says.slice(0, 89)}…` : statement.says}”`,
      evidence: `${statement.assistant} said it (${statement.kind}), asked “${statement.question}”. Your fact base: ${statement.fact}`,
      how: "Say the right fact plainly on your own pages, and fix the page it probably came from if it's yours.",
      command: null,
      stake: 1,
    });
  }

  // One of each kind first, the biggest of each; then the rest, by answers at stake.
  const kinds: TodoItem["group"][] = ["readable", "own-pages", "elsewhere", "wrong"];
  const leaders = kinds
    .map((group) => items.filter((item) => item.group === group).sort((a, b) => b.stake - a.stake)[0])
    .filter((item): item is TodoItem => Boolean(item))
    .sort((a, b) => b.stake - a.stake || kinds.indexOf(a.group) - kinds.indexOf(b.group));
  const rest = items.filter((item) => !leaders.includes(item)).sort((a, b) => b.stake - a.stake || kinds.indexOf(a.group) - kinds.indexOf(b.group));
  return [...leaders, ...rest].slice(0, 10);
}
