import { NO_AI_OVERVIEW } from "../providers/dataforseo.ts";
import { headlineMode, modeOf, MODE_LABELS, MODE_WORDS, MODES, inReportOrder, nameWithModel, surfaceOf, type Mode } from "../surfaces.ts";
import type { AnalyticsData } from "../addons/analytics.ts";
import type { BingData } from "../addons/bing.ts";
import type { CrawlerReport } from "../addons/crawlers.ts";
import type { FixRecord } from "../fixes/fixes.ts";
import type { FixWatch } from "../fixes/watch.ts";
import type { Plan } from "../planning/plan.ts";
import type { PublishRecord } from "../publishing/publish.ts";
import type { Fact as BaseFact } from "../workspace/formats.ts";
import type { Market, MarketUse } from "../providers/types.ts";
import { countryName, countryOf, languageName, placeName } from "../locations.ts";
import { placeKey, questionKey, seriesKey } from "../workspace/question-id.ts";
import { chartEscape, OTHER_COLOR, RIVAL_COLORS } from "./charts.ts";
import type { CitedPageRecord } from "./cited-pages.ts";
import { claimsOf, indexFacts, type ProposedStatement } from "./claims.ts";
import { NO_DECISIONS, type TrackingDecisions } from "./decisions.ts";
import { addressKey, hostOf, kindReader, moveFor, placeable, SITE_KIND_LABELS, type SourcePageKind, type SiteKind } from "./kinds.ts";
import { matchBrand, nameKey, textNames, type Point, type Tone, type TrackedBrand } from "./mentions.ts";
import { answerNames, brandsInText, textIs } from "./light.ts";
import { searchJoiner, searchWanted, type SearchState, type SitePageTitle } from "./search-states.ts";
import { BLOCKS, widen, type Unit } from "./margins.ts";
import { countedRows, isOwnDomain, mentionIdentity, rateChange } from "./report.ts";
import { jobStates } from "./run.ts";
import type { SearchConsoleData } from "./search-console.ts";
import type { Statement } from "./statements.ts";
import { suggestQuestions, type QuestionCandidate } from "./suggest.ts";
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
   - Only one way of asking is counted (the app, the API with search, or
     memory); the others stand beside it. An app's answer and an API's
     are never added up.
   --------------------------------------------------------------- */

export const DASHBOARD_DAYS = 28;
const DAY_MS = 86_400_000;
/** A question is proposed for pausing on the eight weeks to the check, its answers spanning seven of them. */
const PAUSE_DAYS = 56;
const PAUSE_SPAN_DAYS = 49;
const MAX_ALERTS = 8;

/** A count out of a total: `n` of `of`. */
export type Tally = { n: number; of: number };
/** A change, in points (or places), and the margin it must pass to be more than the usual variation. */
export type Moved = { change: number; margin: number; clear: boolean };

export type FigureKey = "visibility" | "share" | "position" | "first" | "cited" | "recommended" | "sentiment";
export type MoreFigureKey = "tracked-position" | "sentiment-score" | "equal-weight" | "consistency";

export type Figure<Key extends string = FigureKey> = {
  key: Key;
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

/** One way of asking (the app, the API with search, memory), beside the one the headline counts. */
export type ModeRow = {
  mode: Mode;
  label: string;
  /** The one the headline and every added-up figure count. */
  headline: boolean;
  assistants: string[];
  visibility: Tally;
  cited: Tally;
  before: Tally | null;
  moved: Moved | null;
};

/** The answers of one country, or one language, on their own. */
export type SplitRow = {
  /** A two-letter country or a language code; empty when none was set. */
  key: string;
  name: string;
  questions: number;
  visibility: Tally;
  cited: Tally;
  before: Tally | null;
  moved: Moved | null;
  /** Of its answers, those from assistants that didn't take the country (they have no such setting, or ignored it). */
  notTaken: number;
};

/** A question asked in other words, or from another place, over its life: each on its own, never compared. */
export type QuestionHistory = {
  /** Oldest first; the last is how it's asked now. */
  wordings: { text: string; place: string | null; first: string; last: string; checks: number; you: Tally }[];
  changes: { day: string; what: "wording" | "country" | "both"; from: string; to: string }[];
};

/** Google's AI Overviews: a search may show none, so naming you is counted both ways. */
export type Overviews = {
  /** Searches that showed one, of all. */
  shown: Tally;
  /** Overviews that name you, of those shown. */
  namedWhenShown: Tally;
  /** Overviews that name you, of all the searches. */
  named: Tally;
};

/** How complete the period's answers are, for one assistant: every question, filters aside. */
export type HealthRow = {
  key: string;
  assistant: string;
  mode: Mode;
  /** Answers the period's checks planned; collected is answered and read. */
  expected: number;
  collected: number;
  failed: number;
  waiting: number;
  /** The day of its newest answer. */
  newest: string | null;
};

/**
 * What a thing to do is about, so a screen can take the owner to it: a fix,
 * the audit, a piece of the plan, a question no piece aims at, a cited page,
 * a site, a search the assistants ran, or a wrong statement (confirmed, or
 * proposed by rules).
 */
export type TodoTarget =
  | { kind: "fix"; id: string }
  | { kind: "audit" }
  | { kind: "piece"; id: string }
  | { kind: "question"; text: string }
  | { kind: "page"; url: string; piece: string | null }
  | { kind: "site"; domain: string }
  | { kind: "search"; query: string; page: string | null }
  | { kind: "statement"; says: string; confirmed: boolean };

export type TodoItem = {
  group: "readable" | "own-pages" | "elsewhere" | "wrong";
  title: string;
  evidence: string;
  how: string;
  /** What does it: a command. */
  command: string | null;
  /** Answers at stake. */
  stake: number;
  target: TodoTarget;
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
  /** Average place among the tracked brands alone, over the same answers. */
  trackedPosition: number | null;
  /** Each question on each assistant counting once, however often it was asked: 0 to 1. */
  equalWeight: number | null;
  first: Tally;
  recommended: Tally;
  cited: Tally;
  /** Of the answers that judge the brand (favourable, unfavourable or mixed), the favourable share, 0 to 100. Null when no answer was read for tone. */
  sentiment: { score: number; favourable: number; judged: number } | null;
  /** Favourable 100, neutral or mixed 50, unfavourable 0, averaged over the answers that name the brand and were read for tone. */
  sentimentScore: { score: number; answers: number } | null;
};

/** A brand the answers recommend that isn't tracked: proposed for competitors.yaml, with spellings that look like it. */
export type Untracked = { name: string; recommended: number; named: number; questions: number; aliases?: string[]; line?: string };

/** What the answers say about a brand, by point, with the words they rest on. */
export type SaidPoint = { point: string; theme: string; tone: string; n: number; quotes: { quote: string; assistant: string; question: string }[] };
export type Said = { brand: string; you: boolean; favourable: number; judged: number; points: SaidPoint[] };

/** A page cited for your questions that names competitors and not you. */
export type GapRow = {
  url: string;
  title: string | null;
  domain: string;
  site: SiteKind;
  kind: SourcePageKind;
  /** Answers in the period that cite it, and the questions they answer. */
  answers: number;
  questions: number;
  questionTexts: string[];
  /** Those questions, with their ids (for the plan's placement briefs). */
  asked: { id: string; text: string }[];
  /** The tracked competitors the page names. */
  names: string[];
  /** Peec's gap score: the competitor mentions in the answers citing it that don't name you, added up. */
  score: number;
  /** Answers citing it that don't name you. */
  missed: number;
  move: string;
  short: string;
};

export type AssistantCard = {
  key: string;
  /** How it's asked; cards are never added up across ways. */
  mode: Mode;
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
  /** Where it was to be asked from, in words, and whether the assistant took it; null when no country was set. */
  place: string | null;
  marketUse: MarketUse | null;
};

export type QuestionView = {
  /** An anchor in the page. */
  id: string;
  /** The question's own id, the same through a rewording. */
  question: string;
  /** Where it's asked from, in words; null when no country is set. */
  place: string | null;
  country: string | null;
  language: string | null;
  /** The question is asked differently now: these are the answers to an earlier wording (or place). */
  earlier: boolean;
  /** Null unless it was reworded or moved. */
  history: QuestionHistory | null;
  text: string;
  intent: string | null;
  topic: string | null;
  tags: string[];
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
  /** The kind of site (kinds.ts), by rules and the owner's corrections. */
  kind: SiteKind | null;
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
  /** The kind of its site and of the page; the tracked brands it names (null until it is read); what to do when it names competitors and not you. */
  site?: SiteKind | null;
  kind: SourcePageKind | null;
  names: string[] | null;
  move: string | null;
  /** The page was read and names no tracked brand: null. Refused: it wouldn't be read. */
  status?: "read" | "refused" | "failed" | null;
};

/** A search an assistant ran, joined to your site (search-states.ts). */
export type SearchQuery = { query: string; times: number; questions: string[]; state: SearchState | null; detail: string | null; page?: string | null };

export type DashboardStatement = { assistant: string; question: string; says: string; fact: string; kind: string; day: string };

/** A page cited for a question, and in how many of its answers. */
export type CitedFor = { url: string; title: string | null; own: boolean; answers: number };

/** An assistant that answered with another model id in the period than in the one before. */
export type ModelChange = { assistant: string; before: string[]; now: string[] };

/** A question whose rate moved past its margin, like for like, with what changed in its answers. */
export type MovedQuestion = {
  /** Its anchor among the questions. */
  id: string;
  text: string;
  /** Where it's asked from, when the question has a country of its own. */
  place?: string;
  now: Tally;
  before: Tally;
  /** In points; the margin it passed. */
  change: number;
  margin: number;
  newlyCited: CitedFor[];
  noLongerCited: CitedFor[];
  newlyRecommended: string[];
  noLongerRecommended: string[];
  /** Your pages aimed at it that went live from the start of the period before. */
  live: { title: string; day: string; url: string | null }[];
  models: ModelChange[];
  /** False when none of the above shows: the cause isn't visible in the answers. */
  visible: boolean;
};

/** Something to know at once, new since the previous check (the same alert isn't raised twice in a row). */
export type Alert = {
  kind: "visibility" | "competitor" | "cited" | "source" | "statement";
  /** What makes it the same alert from one check to the next. */
  key: string;
  title: string;
  detail: string;
  /** What changed alongside it that may explain it (a model change, pages newly cited); empty when nothing shows. */
  causes: string[];
};

/** A question proposed for pausing: eight weeks of answers that never name you, or always do, on every assistant. */
export type PauseCandidate = {
  /** The question's id. */
  question: string;
  text: string;
  state: "never" | "always";
  answers: number;
  checks: number;
  since: string;
  assistants: string[];
  /** About what asking it costs a check, from what the period's answers cost. */
  perCheckUsd: number;
  evidence: string;
};

export type Dashboard = {
  generatedAt: string;
  /** Whether the report names the kit's commands (false for a service's clients). */
  commands: boolean;
  check: { id: string; status: string };
  brand: { name: string; domains: string[] };
  filter: { assistant: string | null; intent: string | null; topic: string | null; tag: string | null; country: string | null; language: string | null };
  /** The way of asking every added-up figure counts. */
  mode: Mode;
  /** Each way of asking in the period, the headline's first. */
  modes: ModeRow[];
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
  /** The same as text, in runs: the one marked is your rate. */
  headlineParts: { text: string; mark?: true }[];
  figures: Figure[];
  /** More measures of the same answers: place among tracked brands, sentiment score, equal-weight visibility, consistency. */
  moreFigures: Figure<MoreFigureKey>[];
  /** Null when Google's AI Overviews weren't asked. */
  overviews: Overviews | null;
  health: HealthRow[];
  todo: TodoItem[];
  series: {
    days: string[];
    lines: { name: string; color: string; you: boolean; values: (number | null)[] }[];
    events: { day: string; kind: "page" | "fix" | "model"; label: string }[];
  };
  brands: BrandRow[];
  untracked: Untracked[];
  /** Spellings that look like a tracked brand, proposed as its aliases. */
  aliases: { brand: string; alias: string; answers: number }[];
  /** What the answers say about you and each competitor, from the answers read for tone. */
  said: Said[];
  /** Answers in the period, and how many were read for tone and points (reading 2 on: `answerkit reparse` reads older ones again). */
  reading: { answers: number; toned: number };
  /** Answers with a tracked brand's name in the text that couldn't be told to be the brand: yours, and your competitors'. Not counted anywhere. */
  possible: { you: number; rivals: number };
  /** Topics, as questions.yaml gives them: questions and your rate in each. */
  topics: { name: string; questions: number; you: Tally }[];
  /** Each country asked from, and each language, on its own. Empty when there's only one. */
  countries: SplitRow[];
  languages: SplitRow[];
  assistants: AssistantCard[];
  grid: { keys: string[]; assistants: string[]; rows: { id: string; text: string; /** Where it's asked from, or that it's an earlier wording; empty when neither. */ note: string; branded: boolean; topic: string | null; cells: Cell[]; all: Cell }[]; totals: Cell[]; all: Cell };
  questions: QuestionView[];
  sources: {
    /** Whose pages are cited: each kind of site's share of all citations. */
    kinds: { kind: SiteKind; share: number; own?: boolean }[] | null;
    /** Pages that name competitors and not you, by gap score. */
    gaps: GapRow[];
    /** The cited pages read for names (`answerkit gaps`): read, refused, failed, and cited most but not read yet. Null when none was read. */
    read: { read: number; refused: number; failed: number; unread: number } | null;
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
  /** New since the previous check: a clear fall, a competitor's clear rise, a wrong statement... Empty with alerts off. */
  alerts: Alert[];
  /** Questions whose rate changed past its margin, with what changed in their answers. Empty with no period before. */
  moved: MovedQuestion[];
  /** Questions worth adding (each with its evidence) and worth pausing: proposals only, nothing is changed. */
  suggest: { add: QuestionCandidate[]; pause: PauseCandidate[] };
  /** Wrong statements proposed by rules (claims.ts), to confirm into statements.yaml or turn down. Null when no answer was read for points. */
  proposed: ProposedStatement[] | null;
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
  /** Only questions with this topic or this tag (questions.yaml). */
  topic?: string | null;
  tag?: string | null;
  /** Only questions asked from this country (two letters) or in this language (a code). */
  country?: string | null;
  language?: string | null;
  /** The way of asking to count (default: the app's when the period has it, else the API with search, else memory). */
  mode?: Mode | null;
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
  /** The cited pages read (`answerkit gaps`), by address. */
  cited?: Map<string, CitedPageRecord> | null;
  /** Your site's pages, from the latest crawl: for the searches' states. */
  sitePages?: SitePageTitle[] | null;
  /** tracking.yaml: kinds corrected, competitors and statements turned down. */
  decisions?: TrackingDecisions;
  /** facts.md and profile text, for proposed wrong statements. */
  factBase?: BaseFact[];
  profileText?: string;
  /** The brands as the workspace has them now (yours and your competitors): counted in every check in the period. Default: the check's own. */
  brands?: TrackedBrand[];
  /** questions.yaml as it is now: past checks gain topics and tags by the question's id or text; proposals leave out what's there. */
  questionTags?: { id?: string; market?: Market; text: string; topic?: string | null; tags?: string[]; intent?: string | null; paused?: boolean }[];
  /** False: no alerts (answerkit.yaml's `alerts: false`). */
  alerts?: boolean;
  /**
   * False: the report names none of the kit's commands (npx answerkit ...),
   * for a service that runs the kit for people who never type them.
   */
  commands?: boolean;
};

/* ---------- Small helpers ---------- */

/** A plan's target question is this one: by its id, or by its words when it has no country of its own. */
const isTarget = (target: { id: string | null; text: string }, question: Pick<CheckQuestion, "id" | "text" | "market">) =>
  (target.id && target.id === question.id) || (!question.market && questionKey(target.text) === questionKey(question.text));

/** The tones that judge a brand: neutral and unknown ones don't count toward sentiment. */
const JUDGED = new Set(["favourable", "unfavourable", "mixed"]);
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
const squashName = (text: string) => nameKey(text).replace(/ /g, "");

function editDistance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const kept = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = kept;
    }
  }
  return row[b.length];
}

/**
 * Two spellings that look like one brand: the same letters ("Honey Book",
 * "HoneyBook"), one with a short word added ("Acme", "Acme App"), or one
 * letter apart in a long name. Short names (under five letters) only match exactly.
 */
export function looksAlike(a: string, b: string) {
  const x = squashName(a);
  const y = squashName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 5 && long.startsWith(short) && long.length - short.length <= 4) return true;
  return short.length >= 7 && Math.abs(x.length - y.length) <= 1 && editDistance(x, y) <= 1;
}

/** Rows grouped by topic, in the order each topic first comes; rows with none last. The order within a topic is kept. */
function groupByTopic<T extends { topic: string | null }>(rows: T[]): T[] {
  const order = [...new Set(rows.map((row) => row.topic).filter((topic): topic is string => Boolean(topic)))];
  if (!order.length) return rows;
  return [...order.flatMap((topic) => rows.filter((row) => row.topic === topic)), ...rows.filter((row) => !row.topic)];
}

/** A name as YAML text: bare when that reads back the same, quoted otherwise. */
const yamlText = (text: string) => (/^[A-Za-z0-9][A-Za-z0-9 .&'()-]*$/.test(text) && !/^(yes|no|true|false|null|on|off)$/i.test(text) ? text : JSON.stringify(text));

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

type Named = { key: string; name: string; brand: TrackedBrand | null; self: boolean; recommended: boolean; rank: number | null; tone: Tone | null; points: Point[] };

type Fact = {
  run: CheckRun;
  at: number;
  day: string;
  /** Its series: these words, asked from this place. */
  qkey: string;
  /** qkey on this assistant, from where it was really asked: only the same pair is ever compared. */
  pair: string;
  place: Market | null;
  country: string | null;
  language: string | null;
  marketUse: MarketUse | null;
  question: CheckQuestion;
  branded: boolean;
  surface: string;
  mode: Mode;
  assistant: string;
  answer: AnswerRecord;
  extraction: ExtractionRecord;
  names: Named[];
  byKey: Map<string, Named>;
  named: boolean;
  cites: { url: string; domain: string; title: string | null }[];
  searches: string[];
  read: string[];
  /** The reading's version: 2 on has tone and points; 3 on has every name checked. */
  reading: number;
  /** Tracked brands whose name is in the text but couldn't be told to be them: not counted. */
  possible: TrackedBrand[];
  topic: string | null;
  tags: string[];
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

function readFact(run: CheckRun, row: ReturnType<typeof countedRows>[number], tracked: TrackedBrand[], self: TrackedBrand | undefined, tags?: { topic?: string | null; tags?: string[] }): Fact {
  const { answer, extraction, question } = row;
  const names = new Map<string, Named>();
  for (const mention of extraction.mentions ?? []) {
    if (mention.not?.why === "no information") continue;
    if (mention.not) {
      const other = mentionIdentity(mention);
      if (!names.has(other.key)) names.set(other.key, { ...other, brand: null, self: false, recommended: Boolean(mention.recommended), rank: names.size + 1, tone: null, points: [] });
      continue;
    }
    const brand = matchBrand(mention.key, tracked) ?? (mention.brand ? tracked.find((item) => nameKey(item.name) === nameKey(mention.brand!)) : undefined);
    const key = brand ? brandKey(brand) : mention.key;
    const seen = names.get(key);
    if (seen) {
      seen.recommended ||= Boolean(mention.recommended);
      continue;
    }
    names.set(key, { key, name: brand?.name ?? mention.name, brand: brand ?? null, self: brand?.role === "self", recommended: Boolean(mention.recommended), rank: names.size + 1, tone: brand ? (mention.tone ?? null) : null, points: brand ? (mention.points ?? []) : [] });
  }
  // You: as the check found you (the model's list, or plain text search), or in the list by a newer alias.
  const selfKey = self ? brandKey(self) : null;
  const named = Boolean(extraction.named) || (selfKey !== null && names.has(selfKey));
  if (selfKey && self) {
    if (!named) names.delete(selfKey);
    else if (!names.has(selfKey)) names.set(selfKey, { key: selfKey, name: self.name, brand: self, self: true, recommended: false, rank: null, tone: null, points: [] });
  }
  // Competitors named in the text but missed by the model's list: counted, without a place. From reading 3 on,
  // only when the check said so; a name nobody could tell, or never checked (tracked since), is only possible.
  const how = new Map((extraction.found ?? []).map((item) => [nameKey(item.brand), item.how]));
  const missed = tracked.filter((brand) => !names.has(brandKey(brand)));
  const unchecked = extraction.found ? new Set(brandsInText(answer, missed.filter((brand) => !how.has(nameKey(brand.name)))).map((brand) => brand.name)) : null;
  const possible = unchecked ? missed.filter((brand) => how.get(nameKey(brand.name)) === "unsure" || unchecked.has(brand.name)) : [];
  for (const brand of missed) {
    if (brand.role === "self" || (extraction.found && how.get(nameKey(brand.name)) !== "checked")) continue;
    if (extraction.found || answerNames(answer, brand)) names.set(brandKey(brand), { key: brandKey(brand), name: brand.name, brand, self: false, recommended: false, rank: null, tone: null, points: [] });
  }
  const seenUrls = new Set<string>();
  const cites: Fact["cites"] = [];
  for (const citation of answer.citations ?? []) {
    if (!citation?.url || seenUrls.has(citation.url)) continue;
    seenUrls.add(citation.url);
    cites.push({ url: citation.url, domain: (citation.domain || domainOf(citation.url)).toLowerCase(), title: citation.title ?? null });
  }
  const { queries, read } = searchesOf(answer);
  const place = question.market ?? run.market ?? null;
  const qkey = seriesKey(question, run.market);
  // Google's AI answers are asked from the keywords' location, unless the question has a country of its own;
  // the ChatGPT and Gemini apps only when the check has no market either.
  const google = surfaceOf(answer.surface)?.provider === "dataforseo" && !question.market && (answer.surface.startsWith("google-") || !run.market) ? (run.locale ?? { location: "United States", language: "en" }) : null;
  return {
    run,
    at: Date.parse(run.createdAt),
    day: dayOf(run.createdAt),
    qkey,
    pair: `${qkey}|${answer.surface}${google ? `|${google.location}|${google.language}`.toLowerCase() : ""}`,
    place,
    country: google ? countryOf(google.location) : (place?.country ?? null),
    language: question.language ?? question.market?.language ?? run.locale?.language ?? null,
    marketUse: answer.marketUse ?? (place ? (answer.market ? "taken" : "none") : null),
    question,
    branded: Boolean(self && textNames(question.text, self)),
    surface: answer.surface,
    mode: modeOf(answer.surface),
    assistant: surfaceOf(answer.surface)?.assistant ?? answer.surface,
    answer,
    extraction,
    names: [...names.values()],
    byKey: names,
    named,
    cites,
    searches: queries,
    read,
    reading: extraction.reading ?? 1,
    possible,
    topic: tags?.topic ?? question.topic ?? null,
    tags: tags?.tags ?? question.tags ?? [],
  };
}

/* ---------- The measures, over a set of answers ---------- */

type Measures = {
  /** Answers read for tone, the answers among them that judge the brand, and the favourable ones. */
  toned: number;
  judged: number;
  favourable: number;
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
  let toned = 0;
  let judged = 0;
  let favourable = 0;
  const ranks: number[] = [];
  for (const fact of facts) {
    const entry = fact.byKey.get(key);
    if (fact.reading >= 2) toned += 1;
    if (entry?.tone && JUDGED.has(entry.tone)) {
      judged += 1;
      if (entry.tone === "favourable") favourable += 1;
    }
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
  return { toned, judged, favourable, answers: of, named: { n: named, of }, share: { n: named, of: mentions }, ranks, first: { n: first, of }, recommended: { n: recommended, of }, cited: { n: cited, of } };
}

/** What one answer adds to a measure: `x` over `w`. */
type Count = (fact: Fact) => { x: number; w: number };

const TONE_SCORES: Record<string, number> = { favourable: 1, neutral: 0.5, mixed: 0.5, unfavourable: 0 };

/** Each measure of a brand, answer by answer (the sums are measure()'s). */
function countsFor(brand: TrackedBrand, tracked: TrackedBrand[]) {
  const key = brandKey(brand);
  const trackedKeys = new Set(tracked.map(brandKey));
  const share = (test: (fact: Fact) => boolean): Count => (fact) => ({ x: test(fact) ? 1 : 0, w: 1 });
  const rank = (fact: Fact) => fact.byKey.get(key)?.rank ?? null;
  return {
    visibility: share((fact) => fact.byKey.has(key)),
    share: (fact) => ({ x: fact.byKey.has(key) ? 1 : 0, w: fact.names.filter((name) => trackedKeys.has(name.key)).length }),
    first: share((fact) => rank(fact) === 1),
    recommended: share((fact) => Boolean(fact.byKey.get(key)?.recommended)),
    cited: share((fact) => Boolean(brand.domains.length) && fact.cites.some((cite) => isOwnDomain(cite.domain, brand.domains))),
    position: (fact) => ({ x: rank(fact) ?? 0, w: rank(fact) === null ? 0 : 1 }),
    trackedPosition: (fact) => {
      const own = rank(fact);
      return own === null ? { x: 0, w: 0 } : { x: 1 + fact.names.filter((name) => trackedKeys.has(name.key) && name.rank !== null && name.rank < own).length, w: 1 };
    },
    sentiment: (fact) => {
      const tone = fact.byKey.get(key)?.tone;
      return tone && JUDGED.has(tone) ? { x: tone === "favourable" ? 1 : 0, w: 1 } : { x: 0, w: 0 };
    },
    sentimentScore: (fact) => {
      const score = TONE_SCORES[fact.byKey.get(key)?.tone ?? ""];
      return score === undefined ? { x: 0, w: 0 } : { x: score, w: 1 };
    },
  } satisfies Record<string, Count>;
}

const namesYou: Count = (fact) => ({ x: fact.named ? 1 : 0, w: 1 });
const citesAny = (test: (cite: Fact["cites"][number]) => boolean): Count => (fact) => ({ x: fact.cites.some(test) ? 1 : 0, w: 1 });
const totalOf = (units: { x: number; w: number }[]): Tally => units.reduce((sum, unit) => ({ n: sum.n + unit.x, of: sum.of + unit.w }), { n: 0, of: 0 });

function average(facts: Fact[], count: Count) {
  const total = totalOf(facts.map(count));
  return total.of > 0 ? total.n / total.of : null;
}

function scoreOf(facts: Fact[], count: Count) {
  const total = totalOf(facts.map(count));
  return total.of ? { score: Math.round((100 * total.n) / total.of), answers: total.of } : null;
}

/** Answers by question and assistant. */
function groupPairs(facts: Fact[]) {
  const map = new Map<string, Fact[]>();
  for (const fact of facts) {
    const key = fact.pair;
    const own = map.get(key);
    if (own) own.push(fact);
    else map.set(key, [fact]);
  }
  return map;
}

/** The same count with each question and assistant weighing one, however many answers it has in `facts`. */
function equalCount(facts: Fact[], count: Count): Count {
  const pairs = groupPairs(facts);
  return (fact) => {
    const size = pairs.get(fact.pair)?.length ?? 1;
    const { x, w } = count(fact);
    return { x: x / size, w: w / size };
  };
}

/** The variance of the equal-weight rate of naming you, each pair's answers taken as independent (smoothed as in rateChange). */
function equalVariance(facts: Fact[]) {
  const pairs = [...groupPairs(facts).values()];
  return pairs.reduce((sum, own) => {
    const rate = (own.filter((fact) => fact.named).length + 1) / (own.length + 2);
    return sum + (rate * (1 - rate)) / own.length;
  }, 0) / Math.max(1, pairs.length) ** 2;
}

/**
 * Each assistant's name in the report. Two of the same name (ChatGPT on two
 * models) are told apart by the model: "ChatGPT (API, gpt-5.6-terra)".
 */
function assistantNamesOf(keys: Iterable<string>) {
  const list = [...new Set(keys)];
  const plain = (key: string) => surfaceOf(key)?.assistant ?? key;
  return new Map(list.map((key) => [key, list.filter((other) => plain(other) === plain(key)).length > 1 && surfaceOf(key) ? nameWithModel(surfaceOf(key)!) : plain(key)]));
}

/** Every counted answer up to the end check, read once and filtered; the period's and the period before's. */
function collect(input: DashboardInput) {
  const days = Math.max(1, Math.round(input.days ?? DASHBOARD_DAYS));
  const endIndex = input.checks.findIndex((check) => check.run.id === input.id);
  if (endIndex < 0) throw new Error(`No check "${input.id}".`);
  const endRun = input.checks[endIndex].run;
  const endAt = Date.parse(endRun.createdAt);
  const tracked = (input.brands?.some((brand) => brand.role === "self" && brand.name) ? input.brands : endRun.brands).filter((brand) => brand.name);
  const self = tracked.find((brand) => brand.role === "self");
  const filter = { assistant: input.assistant || null, intent: input.intent || null, topic: input.topic || null, tag: input.tag || null, country: input.country?.toUpperCase() || null, language: input.language?.toLowerCase() || null };
  const tagsById = new Map((input.questionTags ?? []).flatMap((question) => (question.id ? [[question.id, question] as const] : [])));
  const tagsByText = new Map((input.questionTags ?? []).map((question) => [questionKey(question.text), question]));
  const checks = input.checks.slice(0, endIndex + 1).filter((check) => Date.parse(check.run.createdAt) <= endAt);
  const facts: Fact[] = [];
  for (const check of checks) {
    for (const row of countedRows(check.run, check.records)) {
      const fact = readFact(check.run, row, tracked, self, tagsById.get(row.question.id) ?? tagsByText.get(questionKey(row.question.text)));
      if (filter.assistant && fact.surface !== filter.assistant) continue;
      if (filter.intent && (fact.question.intent ?? "") !== filter.intent) continue;
      if (filter.topic && (fact.topic ?? "").toLowerCase() !== filter.topic.toLowerCase()) continue;
      if (filter.tag && !fact.tags.some((tag) => tag.toLowerCase() === filter.tag!.toLowerCase())) continue;
      if (filter.country && fact.country !== filter.country) continue;
      if (filter.language && fact.language !== filter.language && fact.language?.split("-")[0] !== filter.language) continue;
      facts.push(fact);
    }
  }
  const names = assistantNamesOf(facts.map((fact) => fact.surface));
  for (const fact of facts) fact.assistant = names.get(fact.surface) ?? fact.assistant;
  const startAt = endAt - days * DAY_MS;
  const all = facts.filter((fact) => fact.at > startAt && fact.at <= endAt);
  const allBefore = facts.filter((fact) => fact.at > startAt - days * DAY_MS && fact.at <= startAt);
  // One way of asking is counted; an assistant asked for by name brings its own.
  const mode = (!filter.assistant && input.mode) || headlineMode((all.length ? all : facts).map((fact) => fact.surface));
  return { days, endRun, endAt, tracked, self, filter, checks, everyFact: facts, startAt, all, allBefore, mode };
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
  topic: string | null;
  tags: string[];
  /** How the answer speaks of you, when it was read for tone. */
  tone: string | null;
  /** How the assistant was asked: app, search or memory. */
  mode: Mode;
  /** The question's id, the same through a rewording. */
  questionId: string;
  language: string | null;
  /** The country it was to be asked from, and whether the assistant took it, ignored it or has no such setting. */
  country: string | null;
  marketUse: MarketUse | null;
};

export function answerRows(input: DashboardInput): AnswerRow[] {
  const { all: period, self } = collect(input);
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
    get text() {
      return fact.answer.text ?? "";
    },
    topic: fact.topic,
    tags: fact.tags,
    tone: fact.byKey.get(selfKey)?.tone ?? null,
    mode: fact.mode,
    questionId: fact.question.id,
    language: fact.language,
    country: fact.country,
    marketUse: fact.marketUse,
  }));
}

/* ---------- The dashboard ---------- */

export function buildDashboard(input: DashboardInput): Dashboard {
  return build(input, true);
}

/** `compare`: leave out the alerts the previous check raised too (that check's own dashboard is built for it). */
function build(input: DashboardInput, compare: boolean): Dashboard {
  const { days, endRun, endAt, tracked, self, filter, checks, everyFact, startAt, all, allBefore, mode } = collect(input);
  // `all` and `everyFact` have every way of asking, for what stands on its own (an assistant's line, one answer).
  // `period`, `previous` and `facts` have the counted one, for whatever adds answers up.
  const inMode = (fact: Fact) => fact.mode === mode;
  const facts = everyFact.filter(inMode);
  const period = all.filter(inMode);
  const previous = allBefore.filter(inMode);
  const assistantName = assistantNamesOf(everyFact.map((fact) => fact.surface));
  const nameOf = (key: string) => assistantName.get(key) ?? surfaceOf(key)?.assistant ?? key;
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
  const pair = (fact: Fact) => fact.pair;
  const nowPairs = new Set(now.map(pair));
  const beforePairs = new Set(before.map(pair));
  const likeNow = now.filter((fact) => beforePairs.has(pair(fact)));
  const likeBefore = before.filter((fact) => nowPairs.has(pair(fact)));
  const comparable = likeBefore.length > 0;
  // The same for every way of asking, for the lines each assistant has to itself.
  const allNow = all.filter(counts);
  const allPrevious = allBefore.filter(counts);
  const allNowPairs = new Set(allNow.map(pair));
  const allBeforePairs = new Set(allPrevious.map(pair));
  const allLikeNow = allNow.filter((fact) => allBeforePairs.has(pair(fact)));
  const allLikeBefore = allPrevious.filter((fact) => allNowPairs.has(pair(fact)));

  // Changes, with their margins worked out across questions (margins.ts).
  const quarter = (fact: Fact) => {
    const end = fact.at > startAt ? endAt : startAt;
    return Math.min(BLOCKS - 1, Math.max(0, Math.floor((end - fact.at) / ((days * DAY_MS) / BLOCKS))));
  };
  const unitsOf = (set: Fact[], count: Count): Unit[] => set.map((fact) => ({ q: fact.qkey, block: quarter(fact), ...count(fact) }));
  const rateMove = (nowSet: Fact[], beforeSet: Fact[], count: Count): Moved => {
    const [a, b] = [unitsOf(nowSet, count), unitsOf(beforeSet, count)];
    return widen(tallyMove(totalOf(a), totalOf(b)), a, b, 100);
  };
  const placesMove = (nowSet: Fact[], beforeSet: Fact[], count: Count): Moved | null => {
    const [a, b] = [unitsOf(nowSet, count).filter((unit) => unit.w), unitsOf(beforeSet, count).filter((unit) => unit.w)];
    const plain = placeMove(a.map((unit) => unit.x), b.map((unit) => unit.x));
    return plain && widen(plain, a, b, 1);
  };

  const bySurface = inReportOrder;
  const surfaces = [...new Set(allNow.map((fact) => fact.surface))].sort(bySurface);
  const assistantNames = [...new Set(surfaces.filter((key) => modeOf(key) === mode).map((key) => surfaceOf(key)?.assistant ?? key))];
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
  const youCount = self ? countsFor(self, tracked) : null;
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

  const rateFigure = (key: "visibility" | "share" | "first" | "cited" | "recommended", label: string, pick: (m: Measures) => Tally, detail: (t: Tally) => string): Figure => {
    const count = youCount?.[key];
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
      moved: count && beforeTally && likeTally && beforeTally.of && likeTally.of ? { ...rateMove(likeNow, likeBefore, count), unit: "points" } : null,
      trend: youTrend.map((m) => (m && pick(m).of ? ratio(pick(m)) : null)),
    };
  };
  const position = youNow ? mean(youNow.ranks) : null;
  const positionMove = youLikeNow && youLikeBefore && youCount ? placesMove(likeNow, likeBefore, youCount.position) : null;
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
    rateFigure("first", "First place", (m) => m.first, (t) => `named first in ${t.n} of ${plural(t.of, "answer")}`),
    rateFigure("cited", "Your site cited", (m) => m.cited, (t) => `in ${t.n} of ${plural(t.of, "answer")}`),
    rateFigure("recommended", "Recommended", (m) => m.recommended, (t) => `in ${t.n} of ${plural(t.of, "answer")}`),
  ];
  // Sentiment: of the answers read for tone that judge you at all, the favourable share (0 to 100).
  if (youNow && youNow.toned > 0) {
    const toneTally = (m: Measures): Tally => ({ n: m.favourable, of: m.judged });
    const score = (tally: Tally) => String(Math.round((100 * tally.n) / tally.of));
    const tally = toneTally(youNow);
    const likeTally = youLikeNow && youLikeNow.judged ? toneTally(youLikeNow) : null;
    const beforeTally = youLikeBefore && youLikeBefore.judged ? toneTally(youLikeBefore) : null;
    const partly = youNow.toned < youNow.answers ? ` (${youNow.toned} of ${youNow.answers} answers read for tone)` : "";
    figures.push({
      key: "sentiment",
      label: "Sentiment",
      value: tally.of ? score(tally) : "–",
      number: tally.of ? ratio(tally) : null,
      tally,
      detail: tally.of ? `favourable in ${tally.n} of ${plural(tally.of, "answer")} that judge you${partly}` : `no answer judges you${partly}`,
      before: beforeTally ? score(beforeTally) : null,
      beforeNumber: beforeTally ? ratio(beforeTally) : null,
      nowLike: beforeTally && likeTally && differs ? score(likeTally) : null,
      moved: youCount && beforeTally && likeTally ? { ...rateMove(likeNow, likeBefore, youCount.sentiment), unit: "points" } : null,
      trend: youTrend.map((m) => (m && m.judged ? m.favourable / m.judged : null)),
    });
  }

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
        moved: likeM && beforeM && likeM.answers && beforeM.answers ? rateMove(likeNow, likeBefore, countsFor(brand, tracked).visibility) : null,
        share: ratio(m.share),
        shareBefore: beforeM && beforeM.share.of ? ratio(beforeM.share) : null,
        position: mean(m.ranks),
        ranked: m.ranks.length,
        trackedPosition: average(now, countsFor(brand, tracked).trackedPosition),
        equalWeight: average(now, equalCount(now, countsFor(brand, tracked).visibility)),
        first: m.first,
        recommended: m.recommended,
        cited: m.cited,
        sentiment: m.toned && m.judged ? { score: Math.round((100 * m.favourable) / m.judged), favourable: m.favourable, judged: m.judged } : null,
        sentimentScore: scoreOf(now, countsFor(brand, tracked).sentimentScore),
      };
    })
    .sort((a, b) => b.visibility.n - a.visibility.n || Number(b.you) - Number(a.you) || (a.name < b.name ? -1 : 1));

  /* Brands named that aren't tracked */
  const untrackedMap = new Map<string, Untracked & { qs: Set<string> }>();
  for (const fact of now) {
    for (const name of fact.names) {
      // Tracked, or only sharing a tracked brand's name.
      if (name.brand || name.key.startsWith("other:")) continue;
      const entry = untrackedMap.get(name.key) ?? { name: name.name, recommended: 0, named: 0, questions: 0, qs: new Set<string>() };
      entry.named += 1;
      if (name.recommended) entry.recommended += 1;
      entry.qs.add(fact.question.id);
      untrackedMap.set(name.key, entry);
    }
  }
  const decisions = input.decisions ?? NO_DECISIONS;
  const turnedDown = new Set(decisions.notCompetitors.map(nameKey));
  const notAlias = new Set(decisions.notAliases.map(([a, b]) => [nameKey(a), nameKey(b)].sort().join("=")));
  const pairKey = (a: string, b: string) => [nameKey(a), nameKey(b)].sort().join("=");
  // Spellings that look like one brand ("Acme" and "Acme App", "Honeybook" and "Honey Book") are proposed together.
  const merged: (Untracked & { qs: Set<string> })[] = [];
  for (const entry of [...untrackedMap.values()].sort((a, b) => b.recommended - a.recommended || b.named - a.named || (a.name < b.name ? -1 : 1))) {
    const home = merged.find((other) => looksAlike(other.name, entry.name) && !notAlias.has(pairKey(other.name, entry.name)));
    if (home) {
      home.aliases = [...(home.aliases ?? []), entry.name];
      home.recommended += entry.recommended;
      home.named += entry.named;
      for (const q of entry.qs) home.qs.add(q);
    } else merged.push({ ...entry, aliases: [], qs: new Set(entry.qs) });
  }
  const untracked = merged
    .filter((entry) => entry.recommended >= 2 && !turnedDown.has(nameKey(entry.name)) && !(entry.aliases ?? []).some((alias) => turnedDown.has(nameKey(alias))))
    .map(({ qs, ...entry }) => ({
      ...entry,
      questions: qs.size,
      line: `- name: ${yamlText(entry.name)}${entry.aliases?.length ? `\n  aliases: [${entry.aliases.map(yamlText).join(", ")}]` : ""}`,
    }))
    .sort((a, b) => b.recommended - a.recommended || b.named - a.named || (a.name < b.name ? -1 : 1))
    .slice(0, 10);
  // A name in the answers that looks like a tracked brand's but isn't one of its spellings yet.
  const aliasMap = new Map<string, { brand: string; alias: string; answers: number }>();
  for (const fact of period) {
    for (const mention of fact.extraction.mentions ?? []) {
      if (matchBrand(mention.key, tracked)) continue;
      const brand = tracked.find((item) => item.name === mention.takenFor) ?? tracked.find((item) => [item.name, ...item.aliases].some((name) => looksAlike(name, mention.name)));
      if (!brand || notAlias.has(pairKey(brand.name, mention.name))) continue;
      // Its own web address isn't another spelling.
      if (brand.domains.includes(mention.name.toLowerCase().replace(/^www\./, ""))) continue;
      const entry = aliasMap.get(mention.key) ?? { brand: brand.name, alias: mention.name, answers: 0 };
      entry.answers += 1;
      aliasMap.set(mention.key, entry);
    }
  }
  const aliases = [...aliasMap.values()].sort((a, b) => b.answers - a.answers || (a.alias < b.alias ? -1 : 1)).slice(0, 10);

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
    const set = allNow.filter((fact) => fact.surface === key);
    const likeSet = allLikeNow.filter((fact) => fact.surface === key);
    const beforeSet = allLikeBefore.filter((fact) => fact.surface === key);
    const you = { n: set.filter((fact) => fact.named).length, of: set.length };
    const beforeYou = beforeSet.length ? { n: beforeSet.filter((fact) => fact.named).length, of: beforeSet.length } : null;
    const top = topNames(set, 5, false);
    const rows = [{ name: brandName, color: "#c8ff3d", you: true, rate: ratio(you) }, ...top.slice(0, 4).map((entry) => ({ name: entry.name, color: colorFor(entry), you: false, rate: entry.n / Math.max(1, set.length) }))];
    return {
      key,
      mode: modeOf(key),
      assistant: nameOf(key),
      label: surfaceOf(key)?.label ?? key,
      you,
      before: beforeYou,
      moved: beforeYou && likeSet.length ? rateMove(likeSet, beforeSet, namesYou) : null,
      cited: { n: set.filter((fact) => fact.cites.some((cite) => isOwnDomain(cite.domain, ownDomains))).length, of: set.length },
      brands: rows.sort((a, b) => b.rate - a.rate || Number(b.you) - Number(a.you)),
    };
  });

  /* Questions, in the end check's order, then any asked only earlier in the period */
  const questionOrder = new Map(endRun.questions.map((question, index) => [seriesKey(question, endRun.market), index]));
  // Every wording and place each question was asked in, oldest first; an earlier one comes right after how it's asked now.
  const seriesOf = new Map<string, string[]>();
  for (const fact of everyFact) {
    const own = (seriesOf.get(fact.question.id) ?? []).filter((key) => key !== fact.qkey);
    seriesOf.set(fact.question.id, [...own, fact.qkey]);
  }
  const isEarlier = (fact: Fact) => seriesOf.get(fact.question.id)!.at(-1) !== fact.qkey;
  for (const question of endRun.questions) {
    const index = questionOrder.get(seriesKey(question, endRun.market))!;
    for (const key of seriesOf.get(question.id) ?? []) if (!questionOrder.has(key)) questionOrder.set(key, index + 0.5);
  }
  const qkeys = [...new Set(all.map((fact) => fact.qkey))].sort((a, b) => (questionOrder.get(a) ?? 1e6) - (questionOrder.get(b) ?? 1e6) || (a < b ? -1 : 1));
  const cell = (set: Fact[]): Cell => ({ n: set.filter((fact) => fact.named).length, of: set.length, top: topNames(set, 1, false)[0]?.name ?? null });
  const pieces = (input.plan?.pieces ?? []).filter((piece) => piece.status !== "dismissed");
  const pieceFor = (fact: Fact) => {
    const matches = pieces.filter((piece) => piece.targetQuestions.some((target) => isTarget(target, fact.question)));
    const live = matches.find((piece) => piece.status !== "published") ?? matches[0];
    return live ? { id: live.id, title: live.title, status: live.status } : null;
  };
  const anchor = (index: number) => `question-${index + 1}`;
  const placeText = (market: Market | null) => (market ? placeName(market) : null);
  const historyOf = (id: string): QuestionHistory | null => {
    const keys = seriesOf.get(id) ?? [];
    if (keys.length < 2) return null;
    const own = facts.filter((fact) => fact.question.id === id);
    // Runs of checks asked the same way, in order: words gone back to are a change too, and one series.
    const runs: Fact[] = [];
    for (const fact of everyFact.filter((item) => item.question.id === id)) if (runs.at(-1)?.qkey !== fact.qkey) runs.push(fact);
    const say = (fact: Fact, place: boolean) => (place ? (placeText(fact.place) ?? "no country set") : fact.question.text);
    return {
      wordings: keys.map((key) => {
        const every = everyFact.filter((fact) => fact.qkey === key && fact.question.id === id);
        const set = own.filter((fact) => fact.qkey === key && counts(fact));
        return { text: every.at(-1)!.question.text, place: placeText(every[0].place), first: every[0].day, last: every.at(-1)!.day, checks: new Set(every.map((fact) => fact.run.id)).size, you: { n: set.filter((fact) => fact.named).length, of: set.length } };
      }),
      changes: runs.slice(1).map((fact, index) => {
        const was = runs[index];
        const words = questionKey(was.question.text) !== questionKey(fact.question.text);
        const place = placeKey(was.place) !== placeKey(fact.place);
        const both = (item: Fact) => `${say(item, false)} (${say(item, true)})`;
        return { day: fact.day, what: words && place ? "both" : words ? "wording" : "country", from: words && place ? both(was) : say(was, place), to: words && place ? both(fact) : say(fact, place) };
      }),
    };
  };
  const questions: QuestionView[] = qkeys.map((qkey, index) => {
    const every = all.filter((fact) => fact.qkey === qkey);
    const set = every.filter(inMode);
    const latestAt = Math.max(...every.map((fact) => fact.at));
    const latest = every.filter((fact) => fact.at === latestAt);
    const sample = latest[0];
    const likeSet = likeNow.filter((fact) => fact.qkey === qkey);
    const beforeSet = likeBefore.filter((fact) => fact.qkey === qkey);
    return {
      id: anchor(index),
      question: sample.question.id,
      place: placeText(sample.place),
      country: sample.place?.country ?? null,
      language: sample.language,
      earlier: isEarlier(sample),
      history: isEarlier(sample) ? null : historyOf(sample.question.id),
      text: sample.question.text,
      intent: sample.question.intent,
      topic: sample.topic,
      tags: sample.tags,
      branded: sample.branded,
      you: { n: set.filter((fact) => fact.named).length, of: set.length },
      before: beforeSet.length && likeSet.length ? { n: beforeSet.filter((fact) => fact.named).length, of: beforeSet.length } : null,
      byAssistant: surfaces.map((key) => cell(every.filter((fact) => fact.surface === key))),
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
          get text() {
            return fact.answer.text ?? "";
          },
          cited: fact.cites.map((cite) => ({ url: cite.url, title: cite.title, own: isOwnDomain(cite.domain, ownDomains) })),
          searches: fact.searches,
          read: fact.read.length,
          readOwn: fact.read.filter((url) => isOwnDomain(domainOf(url), ownDomains)).length,
          place: placeText(fact.place),
          marketUse: fact.marketUse,
        })),
    };
  });

  /* Grid: questions against assistants */
  const gridRows = questions.map((question, index) => {
    const set = period.filter((fact) => fact.qkey === qkeys[index]);
    const note = [question.place ?? "", question.earlier ? "asked differently since" : ""].filter(Boolean).join(", ");
    return { id: question.id, text: question.text, note, branded: question.branded && !everyBranded, topic: question.topic, cells: question.byAssistant, all: cell(set) };
  });
  const grid = {
    keys: surfaces,
    assistants: surfaces.map(nameOf),
    // Grouped by topic where questions.yaml gives them (in the order topics first come), branded questions last.
    rows: [...groupByTopic(gridRows.filter((row) => !row.branded)), ...gridRows.filter((row) => row.branded)],
    totals: surfaces.map((key) => cell(allNow.filter((fact) => fact.surface === key))),
    all: cell(now),
  };

  /* Sources: every answer in the period, branded or not */
  const siteMap = new Map<string, { url: string; answers: Set<Fact>; named: number; questions: Set<string>; assistants: Set<string>; recommends: Map<string, { name: string; n: number }> }>();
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
      const entry = siteMap.get(domain) ?? { url: fact.cites.find((cite) => cite.domain === domain)!.url, answers: new Set<Fact>(), named: 0, questions: new Set<string>(), assistants: new Set<string>(), recommends: new Map() };
      entry.answers.add(fact);
      if (fact.named) entry.named += 1;
      entry.questions.add(fact.question.id);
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
      entry.questions.add(fact.question.id);
      pageMap.set(cite.url, entry);
      if (isOwnDomain(cite.domain, ownDomains)) {
        const own = ownMap.get(cite.url) ?? { cited: 0, read: 0, questions: new Set<string>() };
        own.cited += 1;
        own.questions.add(fact.question.id);
        ownMap.set(cite.url, own);
      }
    }
    for (const url of fact.read) {
      if (!isOwnDomain(domainOf(url), ownDomains)) continue;
      const own = ownMap.get(url) ?? { cited: 0, read: 0, questions: new Set<string>() };
      own.read += 1;
      own.questions.add(fact.question.id);
      ownMap.set(url, own);
    }
  }
  // Kinds, by rules: the brand files, the kit's list of known sites, the address and the title; the owner's corrections first.
  const companies = [...new Set(period.flatMap((fact) => (fact.extraction.mentions ?? []).filter((mention) => (mention.kind === "agency" || mention.kind === "software") && !mention.brand).map((mention) => mention.name)))];
  const kinds = kindReader({ own: ownDomains, competitors: rivals, companies, corrections: decisions.corrections });
  const sites: SiteRow[] = [...siteMap.entries()]
    .map(([domain, entry]) => ({
      domain,
      kind: kinds.site(entry.url),
      own: isOwnDomain(domain, ownDomains),
      answers: entry.answers.size,
      named: entry.named,
      questions: entry.questions.size,
      assistants: [...entry.assistants],
      recommends: [...entry.recommends.values()].sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1)).slice(0, 3),
    }))
    .sort((a, b) => b.answers - a.answers || (a.domain < b.domain ? -1 : 1))
    .slice(0, 25);
  // What each cited page names, where it was read (`answerkit gaps`): yours and your competitors' names, by plain text search.
  const cited = input.cited ?? null;
  const pageNames = (url: string) => {
    const page = cited?.get(url);
    if (!page || page.status !== "read") return null;
    return tracked.filter((brand) => brand.name && textNames(page.text, brand));
  };
  const gapOf = (url: string, title: string | null) => {
    const names = pageNames(url);
    if (!names || names.some((brand) => brand.role === "self") || !names.some((brand) => brand.role === "competitor")) return null;
    const site = kinds.site(url);
    if (site === "yours") return null;
    return { names: names.map((brand) => brand.name), site, kind: kinds.page(url, title) };
  };
  const pages: PageRow[] = [...pageMap.entries()]
    .map(([url, entry]) => {
      const names = pageNames(url);
      const gap = gapOf(url, entry.title);
      return {
        url,
        title: entry.title,
        own: isOwnDomain(domainOf(url), ownDomains),
        answers: entry.answers,
        named: entry.named,
        questions: entry.questions.size,
        site: kinds.site(url),
        kind: kinds.page(url, entry.title),
        names: names ? names.map((brand) => brand.name) : null,
        move: gap ? moveFor(gap.site, gap.kind).short : null,
        status: cited?.get(url)?.status ?? null,
      };
    })
    .sort((a, b) => b.answers - a.answers || (a.url < b.url ? -1 : 1))
    .slice(0, 25);
  // Whose pages are cited: each kind of site's share of every citation in the period.
  const kindCounts = new Map<SiteKind, number>();
  let citations = 0;
  for (const fact of period) {
    for (const cite of fact.cites) {
      const kind = kinds.site(cite.url);
      kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1);
      citations += 1;
    }
  }
  const siteKinds = citations
    ? [...kindCounts.entries()].map(([kind, n]) => ({ kind, share: n / citations, ...(kind === "yours" ? { own: true } : {}) })).sort((a, b) => b.share - a.share || (a.kind < b.kind ? -1 : 1))
    : null;
  // Gaps: pages that name competitors and not you, by Peec's gap score: for each answer citing the
  // page that doesn't name you, the tracked competitors it names, added up.
  const rivalKeys = new Set(rivals.map(brandKey));
  const gaps: GapRow[] = [...pageMap.entries()]
    .flatMap(([url, entry]) => {
      const gap = gapOf(url, entry.title);
      if (!gap) return [];
      const citing = period.filter((fact) => fact.cites.some((cite) => cite.url === url));
      const score = citing.filter((fact) => !fact.named).reduce((sum, fact) => sum + fact.names.filter((name) => rivalKeys.has(name.key)).length, 0);
      const move = moveFor(gap.site, gap.kind);
      return [{ url, title: entry.title, domain: hostOf(url), site: gap.site, kind: gap.kind, answers: entry.answers, questions: entry.questions.size, questionTexts: [...new Set(citing.map((fact) => fact.question.text))].slice(0, 3), asked: [...new Map(citing.map((fact) => [fact.question.id, { id: fact.question.id, text: fact.question.text }])).values()], names: gap.names, score, missed: citing.filter((fact) => !fact.named).length, move: move.move, short: move.short }];
    })
    .sort((a, b) => b.score - a.score || b.questions - a.questions || b.answers - a.answers || (a.url < b.url ? -1 : 1))
    .slice(0, 25);
  // The cited pages read so far, and the ones cited most that aren't yet.
  const readStatus = (() => {
    if (!cited || !cited.size) return null;
    const external = [...pageMap.entries()].filter(([url]) => !isOwnDomain(domainOf(url), ownDomains)).sort((a, b) => b[1].answers - a[1].answers);
    const counts = { read: 0, refused: 0, failed: 0, unread: 0 };
    for (const [url] of external) {
      const page = cited.get(url);
      if (page) counts[page.status] += 1;
      else if (counts.read + counts.refused + counts.failed + counts.unread < 50) counts.unread += 1;
    }
    return counts;
  })();
  const byCount = (map: Map<string, number>) => [...map.entries()].map(([question, n]) => ({ question, n })).sort((a, b) => b.n - a.n || (a.question < b.question ? -1 : 1));

  /* Searches the assistants ran */
  const queryMap = new Map<string, { query: string; times: number; questions: Set<string>; answers: Set<Fact> }>();
  let answersWith = 0;
  const searchers = new Set<string>();
  const searchMode = [mode, ...MODES].find((one) => all.some((fact) => fact.mode === one && fact.searches.length)) ?? mode;
  for (const fact of all) {
    if (fact.mode !== searchMode || !fact.searches.length) continue;
    answersWith += 1;
    searchers.add(fact.assistant);
    for (const query of fact.searches) {
      const key = query.toLowerCase().replace(/\s+/g, " ");
      const entry = queryMap.get(key) ?? { query, times: 0, questions: new Set<string>(), answers: new Set<Fact>() };
      entry.times += 1;
      entry.questions.add(fact.question.text);
      entry.answers.add(fact);
      queryMap.set(key, entry);
    }
  }
  const joinSearch = searchJoiner({ console: input.search?.now ?? null, pages: input.sitePages ?? [], commands: input.commands !== false });
  const searchRows: SearchQuery[] = [...queryMap.values()]
    .map((entry) => {
      const citedOwn = [...entry.answers].filter((fact) => fact.cites.some((cite) => isOwnDomain(cite.domain, ownDomains))).length;
      const joined = joinSearch(entry.query, entry.answers.size, citedOwn);
      return { query: entry.query, times: entry.times, questions: [...entry.questions].slice(0, 3), state: joined.state, detail: joined.detail, page: joined.page };
    })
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

  /* Wrong statements proposed by rules: points made about you that facts.md doesn't have, or has differently */
  const toned = period.filter((fact) => fact.reading >= 2);
  const tonedAll = all.filter((fact) => fact.reading >= 2);
  const realFacts = (input.factBase ?? []).filter((fact) => fact.status !== "never-claim");
  let proposed: ProposedStatement[] | null = null;
  if (self && tonedAll.length && realFacts.length) {
    const index = indexFacts(input.factBase ?? [], input.profileText ?? "");
    const rejected = new Set(decisions.notWrong.map((text) => text.replace(/\s+/g, " ").trim().toLowerCase()));
    const confirmed = new Set(periodChecks.flatMap((check) => (check.statements ?? []).map((statement) => `${statement.answer}|${statement.says.replace(/\s+/g, " ").trim().toLowerCase()}`)));
    const seen = new Set<string>();
    proposed = [];
    for (const fact of tonedAll) {
      const points = fact.byKey.get(brandKey(self))?.points ?? [];
      if (!points.length) continue;
      const found = claimsOf(
        { check: fact.run.id, answer: fact.answer.job, assistant: fact.assistant, question: fact.question.text, day: fact.day, get text() { return fact.answer.text ?? ""; }, points, pages: fact.cites.map((cite) => cited?.get(cite.url) ?? null) },
        self,
        index,
        rejected,
      );
      for (const item of found) {
        const key = `${item.value.kind}:${item.value.key}`;
        if (seen.has(key) || confirmed.has(`${item.answer}|${item.says.toLowerCase()}`)) continue;
        seen.add(key);
        proposed.push(item);
      }
    }
    proposed.sort((a, b) => Number(b.kind === "wrong") - Number(a.kind === "wrong") || (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
  }

  /* What the answers say about each brand, from the answers read for tone */
  const said: Said[] = [];
  if (now.some((fact) => fact.reading >= 2)) {
    for (const brand of [...(self ? [self] : []), ...rivals]) {
      const key = brandKey(brand);
      const points = new Map<string, SaidPoint>();
      let favourable = 0;
      let judged = 0;
      for (const fact of now) {
        const entry = fact.byKey.get(key);
        if (!entry) continue;
        if (entry.tone && JUDGED.has(entry.tone)) {
          judged += 1;
          if (entry.tone === "favourable") favourable += 1;
        }
        for (const point of entry.points) {
          const text = point.point.trim();
          if (!text) continue;
          const pointKey = `${point.tone}|${text.toLowerCase()}`;
          const item = points.get(pointKey) ?? { point: text, theme: point.theme, tone: point.tone, n: 0, quotes: [] };
          item.n += 1;
          if (item.quotes.length < 3 && point.quote) item.quotes.push({ quote: point.quote, assistant: fact.assistant, question: fact.question.text });
          points.set(pointKey, item);
        }
      }
      if (!judged && !points.size) continue;
      said.push({
        brand: brand.name,
        you: brand.role === "self",
        favourable,
        judged,
        points: [...points.values()].sort((a, b) => b.n - a.n || (a.tone === "unfavourable" ? -1 : 0) - (b.tone === "unfavourable" ? -1 : 0) || (a.point < b.point ? -1 : 1)).slice(0, 8),
      });
    }
  }

  /* Topics, as questions.yaml gives them */
  const topicMap = new Map<string, { questions: Set<string>; named: number; of: number }>();
  for (const fact of now) {
    if (!fact.topic) continue;
    const entry = topicMap.get(fact.topic) ?? { questions: new Set<string>(), named: 0, of: 0 };
    entry.questions.add(fact.question.id);
    entry.of += 1;
    if (fact.named) entry.named += 1;
    topicMap.set(fact.topic, entry);
  }
  const topics = [...topicMap.entries()].map(([name, entry]) => ({ name, questions: entry.questions.size, you: { n: entry.named, of: entry.of } })).sort((a, b) => b.you.of - a.you.of || (a.name < b.name ? -1 : 1));

  /* Each country and each language, on its own */
  const splitBy = (keyOf: (fact: Fact) => string | null, name: (key: string) => string): SplitRow[] => {
    const keys = [...new Set(now.map((fact) => keyOf(fact) ?? ""))];
    if (keys.length < 2) return [];
    return keys
      .map((key) => {
        const own = (set: Fact[]) => set.filter((fact) => (keyOf(fact) ?? "") === key);
        const [set, likeSet, beforeSet] = [own(now), own(likeNow), own(likeBefore)];
        return {
          key,
          name: key ? name(key) : "Not set",
          questions: new Set(set.map((fact) => fact.question.id)).size,
          visibility: { n: set.filter((fact) => fact.named).length, of: set.length },
          cited: { n: set.filter((fact) => fact.cites.some((cite) => isOwnDomain(cite.domain, ownDomains))).length, of: set.length },
          before: beforeSet.length ? { n: beforeSet.filter((fact) => fact.named).length, of: beforeSet.length } : null,
          moved: beforeSet.length ? rateMove(likeSet, beforeSet, namesYou) : null,
          notTaken: set.filter((fact) => fact.marketUse === "none" || fact.marketUse === "ignored").length,
        };
      })
      .sort((a, b) => b.visibility.of - a.visibility.of || (a.name < b.name ? -1 : 1));
  };
  const countries = splitBy((fact) => fact.country, countryName);
  const languages = splitBy((fact) => fact.language, languageName);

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
    .filter((event) => event.day >= firstDay && event.day <= lastDay);
  // An assistant answering with a new model id: marked on the first check that has it, so a jump that day isn't read as the site's doing.
  const modelsOf = (set: Fact[], surface: string) => [...new Set(set.filter((fact) => fact.surface === surface).map((fact) => fact.answer.model).filter(Boolean))].sort();
  const lastModels = new Map<string, string[]>();
  for (const { check, facts: own } of perCheck) {
    const day = dayOf(check.run.createdAt);
    for (const surface of [...new Set(own.map((fact) => fact.surface))].sort(bySurface)) {
      const models = modelsOf(own, surface);
      const earlier = lastModels.get(surface);
      if (earlier && models.length && models.join("|") !== earlier.join("|")) events.push({ day, kind: "model", label: `The model behind ${nameOf(surface)} changed: ${earlier.join(", ")} → ${models.join(", ")} (${longDay(day)})` });
      if (models.length) lastModels.set(surface, models);
    }
  }
  events.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  /** Assistants whose model ids differ between two sets of answers. */
  const modelChanges = (now: Fact[], before: Fact[]): ModelChange[] =>
    [...new Set(now.map((fact) => fact.surface))]
      .sort(bySurface)
      .map((surface) => ({ assistant: nameOf(surface), before: modelsOf(before, surface), now: modelsOf(now, surface) }))
      .filter((change) => change.before.length && change.now.length && change.before.join("|") !== change.now.join("|"));
  const modelText = (change: ModelChange) => `the model behind ${change.assistant} changed (${change.before.join(", ")} → ${change.now.join(", ")})`;

  /* Done: pages that went live, fixes and their search data */
  const sumTally = (items: { named: number | null; total: number | null }[]) => {
    const known = items.filter((item) => item.total);
    return known.length ? { n: known.reduce((sum, item) => sum + (item.named ?? 0), 0), of: known.reduce((sum, item) => sum + (item.total ?? 0), 0) } : null;
  };
  const donePages = (input.published ?? [])
    .filter((record) => record.live)
    .map((record) => {
      const rechecks = record.rechecks.map((recheck) => ({ weeks: recheck.weeks, due: recheck.due, result: recheck.results ? sumTally(recheck.results) : null }));
      const latest = [...rechecks].reverse().find((recheck) => recheck.result);
      // A question reworded since is in neither number.
      const reworded = record.rechecks.filter((recheck) => recheck.changed?.length);
      const left = new Set(record.rechecks.find((recheck) => recheck.weeks === latest?.weeks)?.changed ?? []);
      const beforeTally = sumTally(record.baseline.filter((item) => !left.has(item.question)));
      const next = rechecks.find((recheck) => !recheck.result);
      const verdict = latest?.result
        ? `${latest.weeks} weeks on: named in ${latest.result.n} of ${latest.result.of}${beforeTally ? `, from ${beforeTally.n} of ${beforeTally.of}` : ""}.`
        : reworded.length
          ? "Its questions were reworded, or moved to another country, since it went live: nothing to compare."
        : next
          ? `Waiting for the ${next.weeks}-week re-check (${longDay(next.due)}).`
          : record.supersededBy
            ? "Improved since: the newer version's re-checks count."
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

  /* What moved: each question whose rate changed past its margin, like for like, and what changed in its answers */
  const pageKey = (url: string) => addressKey(url.replace(/([?&])utm_[^&#]*&?/gi, "$1").replace(/[?&]+$/, ""));
  const citedIn = (set: Fact[]) => {
    const map = new Map<string, CitedFor>();
    for (const fact of set) {
      for (const cite of fact.cites) {
        const key = pageKey(cite.url);
        const entry = map.get(key) ?? { url: cite.url, title: cite.title, own: isOwnDomain(cite.domain, ownDomains), answers: 0 };
        entry.title ??= cite.title;
        entry.answers += 1;
        map.set(key, entry);
      }
    }
    return map;
  };
  const recommendedIn = (set: Fact[]) => {
    const map = new Map<string, { name: string; n: number }>();
    for (const fact of set) {
      for (const name of fact.names) {
        if (!name.recommended || name.self) continue;
        const entry = map.get(name.key) ?? { name: name.name, n: 0 };
        entry.n += 1;
        map.set(name.key, entry);
      }
    }
    return map;
  };
  const byAnswers = (a: CitedFor, b: CitedFor) => b.answers - a.answers || (a.url < b.url ? -1 : 1);
  const onlyIn = <T>(a: Map<string, T>, b: Map<string, unknown>) => [...a.entries()].filter(([key]) => !b.has(key)).map(([, value]) => value);
  const namesOnlyIn = (a: Map<string, { name: string; n: number }>, b: Map<string, unknown>) =>
    onlyIn(a, b)
      .sort((x, y) => y.n - x.n || (x.name < y.name ? -1 : 1))
      .slice(0, 3)
      .map((entry) => entry.name);
  const piecesById = new Map((input.plan?.pieces ?? []).map((piece) => [piece.id, piece]));
  const wentLive = (input.published ?? []).filter((record) => {
    if (!record.live?.date) return false;
    const at = Date.parse(record.live.date);
    return at > startAt - days * DAY_MS && at <= endAt;
  });
  const moved: MovedQuestion[] = [];
  if (comparable) {
    qkeys.forEach((qkey, index) => {
      const nowSet = likeNow.filter((fact) => fact.qkey === qkey);
      const beforeSet = likeBefore.filter((fact) => fact.qkey === qkey);
      if (!nowSet.length || !beforeSet.length) return;
      const nowTally = { n: nowSet.filter((fact) => fact.named).length, of: nowSet.length };
      const beforeTally = { n: beforeSet.filter((fact) => fact.named).length, of: beforeSet.length };
      const move = rateMove(nowSet, beforeSet, namesYou);
      if (!move.clear) return;
      const citedNow = citedIn(nowSet);
      const citedBefore = citedIn(beforeSet);
      const recommendedNow = recommendedIn(nowSet);
      const recommendedBefore = recommendedIn(beforeSet);
      const question = nowSet[0].question;
      const item: MovedQuestion = {
        id: anchor(index),
        text: question.text,
        ...(question.market ? { place: placeName(question.market) } : {}),
        now: nowTally,
        before: beforeTally,
        change: move.change,
        margin: move.margin,
        newlyCited: onlyIn(citedNow, citedBefore).sort(byAnswers).slice(0, 3),
        noLongerCited: onlyIn(citedBefore, citedNow).sort(byAnswers).slice(0, 3),
        newlyRecommended: namesOnlyIn(recommendedNow, recommendedBefore),
        noLongerRecommended: namesOnlyIn(recommendedBefore, recommendedNow),
        live: wentLive
          .filter((record) => piecesById.get(record.piece)?.targetQuestions.some((target) => isTarget(target, question)))
          .map((record) => ({ title: titleOf(record.piece), day: record.live!.date.slice(0, 10), url: record.live!.url || null })),
        models: modelChanges(nowSet, beforeSet),
        visible: false,
      };
      item.visible = Boolean(item.newlyCited.length || item.noLongerCited.length || item.newlyRecommended.length || item.noLongerRecommended.length || item.live.length || item.models.length);
      moved.push(item);
    });
    moved.sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || (a.text < b.text ? -1 : 1));
  }

  /* Questions worth pausing: eight weeks of answers that never name you, or always do, on every assistant */
  const onFile = input.questionTags?.length ? input.questionTags : null;
  const pausedNow = (onFile ?? []).filter((question) => question.paused);
  const isPaused = (question: CheckQuestion) => pausedNow.some((item) => item.id === question.id || (placeKey(item.market) === placeKey(question.market) && questionKey(item.text) === questionKey(question.text)));
  const keepAsking = new Set(decisions.keepAsking.map(questionKey));
  const askedNow = endRun.questions.filter((question) => !isPaused(question));
  const windowFacts = everyFact.filter((fact) => fact.at > endAt - PAUSE_DAYS * DAY_MS && fact.at <= endAt);
  const namedAnywhere = windowFacts.some((fact) => fact.named);
  const perAnswerUsd = allAnswers ? spend.total / allAnswers : 0;
  const pause: PauseCandidate[] = [];
  for (const question of askedNow) {
    const qkey = seriesKey(question, endRun.market);
    if (keepAsking.has(questionKey(question.text))) continue;
    const set = windowFacts.filter((fact) => fact.qkey === qkey);
    if (!set.length) continue;
    const first = set.reduce((a, b) => (a.at <= b.at ? a : b));
    const last = set.reduce((a, b) => (a.at >= b.at ? a : b));
    // Seven weeks from the first answer to the last: eight weekly checks (an hour's give for the clocks changing).
    if (last.at - first.at < PAUSE_SPAN_DAYS * DAY_MS - 3_600_000) continue;
    const never = set.every((fact) => !fact.named);
    const always = set.every((fact) => fact.named);
    if (!never && !always) continue;
    // Not while nothing names you anywhere (every question would qualify), nor while a piece in the plan aims at it.
    const piece = pieceFor(first);
    if (never && (!namedAnywhere || (piece && piece.status !== "published"))) continue;
    const checksAsked = new Set(set.map((fact) => fact.run.id)).size;
    const assistants = [...new Set(set.map((fact) => fact.surface))].sort(bySurface).map(nameOf);
    const perCheck = set.filter((fact) => fact.run.id === last.run.id).length;
    pause.push({
      question: question.id,
      text: question.text,
      state: never ? "never" : "always",
      answers: set.length,
      checks: checksAsked,
      since: first.day,
      assistants,
      perCheckUsd: perCheck * perAnswerUsd,
      evidence: `Asked ${question.market ? `from ${placeName(question.market)} ` : ""}in ${plural(checksAsked, "check")} since ${longDay(first.day)} on ${list(assistants)}: ${never ? `none of its ${set.length} answers named you` : `every one of its ${set.length} answers named you`}.`,
    });
  }
  pause.splice(Math.max(1, Math.floor(askedNow.length / 4)));

  /* Questions worth adding */
  const add = suggestQuestions({
    questions: onFile
      ? onFile.map((question) => ({ text: question.text, intent: question.intent ?? null, topic: question.topic ?? null, paused: Boolean(question.paused) }))
      : endRun.questions.map((question) => ({ text: question.text, intent: question.intent, topic: question.topic ?? null })),
    searches: searchRows.map((row) => ({ query: row.query, times: row.times, questions: row.questions })),
    console: input.search?.now ?? null,
    self: self ?? null,
    rivals: brands.filter((brand) => !brand.you).map((brand) => ({ name: brand.name, aliases: brand.aliases, named: brand.visibility.n, answers: brand.visibility.of })),
    brandNames: [...new Set(period.flatMap((fact) => fact.names.map((name) => name.name)))],
    rejected: decisions.notQuestions,
  });

  /* Alerts: what to know at once, on the report's own numbers, past the usual variation */
  const raised: Alert[] = [];
  if (input.alerts !== false) {
    const modelCauses = comparable ? modelChanges(likeNow, likeBefore).map(modelText) : [];
    const visibility = figures[0];
    if (comparable && visibility.moved?.clear && visibility.moved.change < 0 && youLikeNow && youLikeBefore) {
      const fell = moved.filter((item) => item.change < 0).slice(0, 3);
      const amount = Math.abs(Math.round(visibility.moved.change));
      raised.push({
        kind: "visibility",
        key: "visibility",
        title: `Your visibility fell from ${visibility.before} to ${visibility.nowLike ?? visibility.value}`,
        detail:
          `Named in ${youLikeNow.named.n} of ${plural(youLikeNow.named.of, "answer")}, against ${youLikeBefore.named.n} of ${youLikeBefore.named.of} in the ${days} days before, on the same questions and assistants: down ${amount} ${amount === 1 ? "point" : "points"}, more than the usual variation.` +
          (fell.length ? ` It fell most on ${list(fell.map((item) => `“${item.text}” (${item.before.n} of ${item.before.of} to ${item.now.n} of ${item.now.of})`))}.` : ""),
        causes: [
          ...modelCauses,
          ...fell.flatMap((item) => [
            ...(item.newlyCited.length ? [`For “${item.text}”, newly cited: ${item.newlyCited.map((page) => hostOf(page.url)).join(", ")}`] : []),
            ...(item.newlyRecommended.length ? [`For “${item.text}”, newly recommended: ${list(item.newlyRecommended)}`] : []),
          ]),
        ],
      });
    }
    if (comparable) {
      for (const brand of rivals) {
        const nowTally = measure(likeNow, brand, tracked).named;
        const beforeTally = measure(likeBefore, brand, tracked).named;
        if (!nowTally.of || !beforeTally.of) continue;
        const move = rateMove(likeNow, likeBefore, countsFor(brand, tracked).visibility);
        if (!move.clear || move.change <= 0) continue;
        const amount = Math.round(move.change);
        raised.push({
          kind: "competitor",
          key: `competitor:${nameKey(brand.name)}`,
          title: `${brand.name} rose from ${tallyText(beforeTally)} to ${tallyText(nowTally)}`,
          detail: `Named in ${nowTally.n} of ${plural(nowTally.of, "answer")}, against ${beforeTally.n} of ${beforeTally.of} in the ${days} days before, on the same questions and assistants: up ${amount} ${amount === 1 ? "point" : "points"}, more than the usual variation.`,
          causes: modelCauses,
        });
      }
      // Your site, no longer cited for a question where it was.
      const ownCited = (set: Fact[]) => set.filter((fact) => fact.cites.some((cite) => isOwnDomain(cite.domain, ownDomains))).length;
      let cited = 0;
      for (const qkey of qkeys) {
        if (cited >= 3 || !ownDomains.length) break;
        const nowSet = likeNow.filter((fact) => fact.qkey === qkey);
        const beforeSet = likeBefore.filter((fact) => fact.qkey === qkey);
        const nowN = ownCited(nowSet);
        const beforeN = ownCited(beforeSet);
        if (!nowSet.length || !beforeSet.length || nowN > 0 || beforeN === 0) continue;
        if (!rateMove(nowSet, beforeSet, citesAny((cite) => isOwnDomain(cite.domain, ownDomains))).clear) continue;
        const instead = onlyIn(citedIn(nowSet), citedIn(beforeSet)).filter((page) => !page.own).sort(byAnswers).slice(0, 2);
        raised.push({
          kind: "cited",
          key: `cited:${qkey}`,
          title: `Your site is no longer cited for “${nowSet[0].question.text}”`,
          detail: `Cited in ${beforeN} of its ${plural(beforeSet.length, "answer")} in the ${days} days before, and in none of ${nowSet.length} now.${instead.length ? ` Newly cited instead: ${instead.map((page) => hostOf(page.url)).join(", ")}.` : ""}`,
          causes: modelChanges(nowSet, beforeSet).map(modelText),
        });
        cited += 1;
      }
      // A site among the five cited most that no answer cited before, like for like.
      for (const site of sites.slice(0, 5)) {
        if (site.own) continue;
        const citing = (set: Fact[]) => set.filter((fact) => fact.cites.some((cite) => cite.domain === site.domain)).length;
        const nowN = citing(likeNow);
        if (!nowN || citing(likeBefore) > 0) continue;
        if (!rateMove(likeNow, likeBefore, citesAny((cite) => cite.domain === site.domain)).clear) continue;
        const domain = site.domain.replace(/^www\./, "");
        raised.push({
          kind: "source",
          key: `source:${domain}`,
          title: `A new site among the five cited most: ${domain}`,
          detail: `Cited in ${nowN} of ${plural(likeNow.length, "answer")}, and in none of ${likeBefore.length} in the ${days} days before, on the same questions and assistants${site.kind ? ` (${SITE_KIND_LABELS[site.kind].toLowerCase()})` : ""}.${site.recommends.length ? ` The answers citing it recommend ${list(site.recommends.map((item) => item.name))}.` : ""}`,
          causes: modelCauses,
        });
      }
    }
    // Wrong statements in the check's own answers: proposed by rules, or confirmed in its statements.yaml.
    for (const item of proposed ?? []) {
      if (item.kind !== "wrong" || item.check !== endRun.id) continue;
      raised.push({ kind: "statement", key: `statement:${item.value.kind}:${item.value.key}`, title: `A wrong statement about you: “${item.says}”`, detail: `${item.assistant} said it, answering “${item.question}”; ${item.why}. A rule proposed it: confirm or turn it down${input.commands === false ? "" : " with npx answerkit statements"}.`, causes: [] });
    }
    for (const statement of periodChecks.find((check) => check.run.id === endRun.id)?.statements ?? []) {
      if (filter.assistant && !statement.answer.startsWith(`${filter.assistant}/`)) continue;
      raised.push({ kind: "statement", key: `statement:${statement.says.replace(/\s+/g, " ").trim().toLowerCase()}`, title: `A wrong statement about you: “${statement.says}”`, detail: `${statement.assistant} said it, answering “${statement.question}”; facts.md: ${statement.fact}.`, causes: [] });
    }
  }
  // Only what's new: an alert the previous check raised too isn't raised again.
  let alerts = [...new Map(raised.map((alert) => [alert.key, alert])).values()].slice(0, MAX_ALERTS);
  if (alerts.length && compare) {
    const earlier = [...checks].reverse().find((check) => check.run.id !== endRun.id && answered(check));
    if (earlier) {
      const before = new Set(build({ ...input, mode, id: earlier.run.id }, false).alerts.map((alert) => alert.key));
      alerts = alerts.filter((alert) => !before.has(alert.key));
    }
  }

  /* Each way of asking, on its own */
  const modes: ModeRow[] = [mode, ...MODES.filter((one) => one !== mode)]
    .filter((one) => one === mode || allNow.some((fact) => fact.mode === one))
    .map((one) => {
      const own = (set: Fact[]) => set.filter((fact) => fact.mode === one);
      const [set, likeSet, beforeSet] = [own(allNow), own(allLikeNow), own(allLikeBefore)];
      return {
        mode: one,
        label: MODE_LABELS[one],
        headline: one === mode,
        assistants: [...new Set(surfaces.filter((key) => modeOf(key) === one).map(nameOf))],
        visibility: { n: set.filter((fact) => fact.named).length, of: set.length },
        cited: { n: set.filter((fact) => fact.cites.some((cite) => isOwnDomain(cite.domain, ownDomains))).length, of: set.length },
        before: beforeSet.length ? { n: beforeSet.filter((fact) => fact.named).length, of: beforeSet.length } : null,
        moved: beforeSet.length ? rateMove(likeSet, beforeSet, namesYou) : null,
      };
    });

  /* More measures of the same answers */
  const moreFigures: Figure<MoreFigureKey>[] = [];
  if (youCount) {
    const likeText = (value: number | null, beforeValue: number | null, show: (value: number) => string) => (beforeValue !== null && differs && value !== null ? show(value) : null);
    const averageFigure = (key: MoreFigureKey, label: string, countOf: (set: Fact[]) => Count, show: (value: number) => string, detail: string, moved: Figure["moved"], lowerIsBetter = false): Figure<MoreFigureKey> => {
      const value = average(now, countOf(now));
      const beforeValue = comparable ? average(likeBefore, countOf(likeBefore)) : null;
      return {
        key,
        label,
        value: value === null ? "–" : show(value),
        number: value,
        tally: null,
        detail,
        before: beforeValue === null ? null : show(beforeValue),
        beforeNumber: beforeValue,
        nowLike: likeText(average(likeNow, countOf(likeNow)), beforeValue, show),
        moved: beforeValue === null ? null : moved,
        ...(lowerIsBetter ? { lowerIsBetter } : {}),
        trend: perCheck.map(({ facts: own }) => average(own, countOf(own))),
      };
    };
    const ranked = unitsOf(now, youCount.trackedPosition).filter((unit) => unit.w).length;
    const placed = comparable ? placesMove(likeNow, likeBefore, youCount.trackedPosition) : null;
    moreFigures.push(averageFigure("tracked-position", "Position among tracked brands", () => youCount.trackedPosition, (value) => value.toFixed(1), ranked ? `average place among you and your competitors alone (${plural(ranked, "answer")})` : "not ranked in any answer", placed && { ...placed, unit: "places" }, true));
    if (youNow && youNow.toned > 0) {
      const scored = scoreOf(now, youCount.sentimentScore)?.answers ?? 0;
      const has = (set: Fact[]) => average(set, youCount.sentimentScore) !== null;
      moreFigures.push(
        averageFigure("sentiment-score", "Sentiment score", () => youCount.sentimentScore, (value) => String(Math.round(value * 100)), scored ? `out of 100, over the ${plural(scored, "answer")} that name you and were read for tone` : "no answer that names you was read for tone", comparable && has(likeNow) && has(likeBefore) ? { ...rateMove(likeNow, likeBefore, youCount.sentimentScore), unit: "points" } : null),
      );
    }
    const equal = (set: Fact[]) => equalCount(set, youCount.visibility);
    let equalMove: Figure["moved"] = null;
    if (comparable) {
      const [a, b] = [unitsOf(likeNow, equal(likeNow)), unitsOf(likeBefore, equal(likeBefore))];
      const change = (average(likeNow, equal(likeNow))! - average(likeBefore, equal(likeBefore))!) * 100;
      const margin = 196 * Math.sqrt(equalVariance(likeNow) + equalVariance(likeBefore));
      equalMove = { ...widen({ change, margin, clear: Math.abs(change) > margin }, a, b, 100), unit: "points" };
    }
    const pairs = new Set(now.map(pair)).size;
    moreFigures.push(averageFigure("equal-weight", "Equal-weight visibility", equal, pct, `each of the ${plural(pairs, "question and assistant pair")} counting once`, equalMove));
    const agreeing = (set: Fact[]): Tally => {
      const asked = [...groupPairs(set).values()].filter((own) => own.length > 1);
      return { n: asked.filter((own) => own.every((fact) => fact.named === own[0].named)).length, of: asked.length };
    };
    const agree = agreeing(now);
    moreFigures.push({
      key: "consistency",
      label: "Consistency",
      value: tallyText(agree),
      number: agree.of ? ratio(agree) : null,
      tally: agree,
      detail: agree.of ? `${agree.n} of the ${plural(agree.of, "question and assistant pair")} asked more than once got the same answer every time: you named, or not` : "no question was asked twice on one assistant",
      // The more often a question is asked, the less often every answer agrees: two periods aren't compared.
      before: null,
      beforeNumber: null,
      nowLike: null,
      moved: null,
      trend: perCheck.map(({ facts: own }) => (agreeing(own).of ? ratio(agreeing(own)) : null)),
    });
  }

  /* Google's AI Overviews: shown or not, and naming you both ways */
  const overviewFacts = allNow.filter((fact) => fact.surface === "google-ai-overview");
  const shownFacts = overviewFacts.filter((fact) => !textIs(fact.answer, NO_AI_OVERVIEW));
  const namedIn = (set: Fact[]) => set.filter((fact) => fact.named).length;
  const overviews: Overviews | null = overviewFacts.length
    ? { shown: { n: shownFacts.length, of: overviewFacts.length }, namedWhenShown: { n: namedIn(shownFacts), of: shownFacts.length }, named: { n: namedIn(shownFacts), of: overviewFacts.length } }
    : null;

  /* Measurement health: what the period's checks meant to collect, and did */
  const healthMap = new Map<string, HealthRow>();
  for (const check of periodChecks) {
    const states = jobStates(check.run, check.records);
    const planned = new Set(states.map((job) => job.job));
    const failed = new Set(check.records.failures.map((failure) => failure.job));
    const counted = countedRows(check.run, check.records);
    const row = (surface: string) => {
      const entry = healthMap.get(surface) ?? { key: surface, assistant: nameOf(surface), mode: modeOf(surface), expected: 0, collected: 0, failed: 0, waiting: 0, newest: null };
      healthMap.set(surface, entry);
      return entry;
    };
    for (const job of states) {
      const entry = row(job.surface);
      entry.expected += 1;
      if (job.state === "done") entry.collected += 1;
      else if (job.state !== "posted" && failed.has(job.job)) entry.failed += 1;
      else entry.waiting += 1;
    }
    for (const { answer } of counted) {
      const entry = row(answer.surface);
      if (!planned.has(answer.job)) {
        entry.expected += 1;
        entry.collected += 1;
      }
      const day = dayOf(answer.at);
      if (!entry.newest || day > entry.newest) entry.newest = day;
    }
  }
  const health = [...healthMap.values()].filter((row) => !filter.assistant || row.key === filter.assistant).sort((a, b) => bySurface(a.key, b.key));

  /* The headline */
  const you = figures[0];
  const unbrandedQuestions = new Set(now.map((fact) => fact.question.id)).size;
  const brandedSet = period.filter((fact) => fact.branded);
  const brandedQuestions = new Set(brandedSet.map((fact) => fact.question.id)).size;
  const esc = chartEscape;
  const headlineParts: Dashboard["headlineParts"] = [];
  const say = (text: string, mark = false) => headlineParts.push(mark ? { text, mark: true } : { text });
  if (!now.length) {
    say(`No answers were counted in the ${days} days to ${longDay(lastDay)}${Object.values(filter).some(Boolean) ? " for this filter" : ""}.`);
  } else {
    say(`${brandName} was named in `);
    say(you.value, true);
    say(` of the ${plural(now.length, "answer")} ${list(assistantNames)} gave to ${plural(unbrandedQuestions, "buyer question")} in the ${days} days to ${longDay(lastDay)}.`);
    const moved = you.moved;
    if (moved && you.before !== null) {
      const amount = Math.abs(Math.round(moved.change));
      say(
        moved.clear
          ? ` ${moved.change > 0 ? "Up" : "Down"} ${amount} ${amount === 1 ? "point" : "points"} on the ${days} days before (${you.before}${you.nowLike ? `, against ${you.nowLike} now on the same questions and assistants` : ""}), more than the usual variation.`
          : ` The ${days} days before: ${you.before}${you.nowLike ? ` (${you.nowLike} now on the same questions and assistants)` : ""}, a change within the usual variation.`,
      );
    }
    const ahead = brands.filter((brand) => !brand.you && brand.visibility.n > 0).slice(0, 3);
    if (ahead.length) say(` Named most instead: ${list(ahead.map((brand) => `${brand.name} (${tallyText(brand.visibility)})`))}.`);
    else if (untracked.length) say(` Recommended most instead: ${list(untracked.slice(0, 3).map((item) => `${item.name} (${item.recommended})`))}.`);
    const beside = modes.filter((row) => !row.headline && row.visibility.of);
    if (beside.length) say(` Counted apart: ${list(beside.map((row) => `${MODE_WORDS[row.mode]}, ${tallyText(row.visibility)}`))}.`);
    if (brandedQuestions && !everyBranded) say(` ${plural(brandedQuestions, "question")} naming you ${brandedQuestions === 1 ? "is" : "are"} counted apart.`);
  }
  const headline = headlineParts.map((part) => (part.mark ? `<span class="hl">${esc(part.text)}</span>` : esc(part.text))).join("");

  /* What to do next */
  const todo = todoList({ now, period, self, ownDomains, rivals, pieces: input.plan?.pieces ?? [], fixes: input.fixes ?? [], fixesMade: Boolean(input.fixesMade), audited: Boolean(input.audited), statements, untracked, gaps, searches: searchRows, proposed, siteKind: (url) => kinds.site(url), pageKind: (url, title) => kinds.page(url, title), read: Boolean(cited?.size) });

  const possible = {
    you: period.filter((fact) => fact.possible.some((brand) => brand.role === "self")).length,
    rivals: period.reduce((sum, fact) => sum + fact.possible.filter((brand) => brand.role !== "self").length, 0),
  };

  /* How the numbers are made */
  const method = {
    measures: [
      { name: "Visibility", text: "The share of answers that name the brand, anywhere in the answer." },
      { name: "Share of voice", text: "The brand's mentions out of all tracked brands' mentions (you and competitors.yaml), each brand counted once per answer." },
      { name: "Position", text: "Where the brand comes among the brands an answer names, each counted once; averaged over the answers that list it. Lower is better." },
      { name: "First place", text: "The share of answers that name the brand before any other brand." },
      { name: "Recommended", text: "The share of answers that present the brand as one the reader could choose, as a model judges it." },
      { name: "Position among tracked brands", text: "Where the brand comes among you and competitors.yaml alone, over the same answers as Position. Lower is better." },
      { name: "Sentiment", text: "Of the answers that judge the brand (favourable, unfavourable or mixed), the favourable share, 0 to 100." },
      { name: "Sentiment score", text: "Over the answers that name the brand and were read for tone: 100 for favourable, 50 for neutral or mixed, 0 for unfavourable, averaged." },
      { name: "Equal-weight visibility", text: "Visibility with each question on each assistant counting once, for when some were asked more often than others." },
      { name: "Consistency", text: "Of the questions asked more than once on an assistant in the period, the share whose answers all agree on naming you or not. It falls as a question is asked more often, so two periods aren't compared." },
      ...(overviews ? [{ name: "Google's AI Overviews", text: "Google shows one for some searches only. Shown: of all the searches. Named when shown: of the overviews shown. Named over all: of all the searches, those with none counting as not naming you, as Visibility counts them." }] : []),
      { name: "Collected", text: "Answers asked for in the period's checks that were answered and read; failed and waiting ones are in no figure." },
      { name: "Site cited", text: "The share of answers that cite a page on the brand's own site (its domains in profile.yaml or competitors.yaml)." },
      { name: "Read", text: "A page ChatGPT's searches gave it, whether or not the answer cites it. Other assistants don't say." },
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
      `Answers to one question move together, so a margin comes from how differently the questions moved (with one or two questions, from the quarters of each period), and is never narrower than for answers that had nothing to do with each other.`,
      ...(modes.length > 1
        ? [`The figures count one way of asking, ${MODE_WORDS[mode]}; ${list(modes.filter((row) => !row.headline).map((row) => MODE_WORDS[row.mode]))} ${modes.length > 2 ? "are" : "is"} shown beside it and never added to it.`]
        : []),
      `${mode === "app" ? "Answers are read from the product people use, through a data provider." : "Answers come from the assistants' APIs; what a person sees in each app can differ."} Brands are found by a model and checked against your brand list, then by plain text search.`,
      ...(period.some((fact) => fact.reading >= 3)
        ? ["A name the plain text search finds counts only once a second look at its passage says it is the brand, not a common word or another company of that name (answers read by an earlier version counted every match)."]
        : []),
      ...(possible.you + possible.rivals
        ? [`Possible mentions not counted: ${possible.you} of you and ${possible.rivals} of your competitors, where the name is in the text but it couldn't be told whether it means the brand.`]
        : []),
      ...(questions.some((question) => question.history)
        ? [`A question asked in other words, or from another country, starts again: its history shows both with the change marked, and the two are never compared.`]
        : []),
      ...(now.some((fact) => fact.marketUse === "none" || fact.marketUse === "ignored")
        ? [`Asked from a country, ${plural(now.filter((fact) => fact.marketUse === "none" || fact.marketUse === "ignored").length, "answer")} came from assistants that didn't take it: ${list([...new Set(now.filter((fact) => fact.marketUse === "none" || fact.marketUse === "ignored").map((fact) => fact.assistant))])}. Each answer says so.`]
        : []),
      ...(Object.values(filter).some(Boolean)
        ? [
            `Only ${[
              filter.assistant ? `answers from ${surfaceOf(filter.assistant)?.assistant ?? filter.assistant}` : "",
              filter.intent ? `questions with the intent "${filter.intent}"` : "",
              filter.topic ? `questions on the topic "${filter.topic}"` : "",
              filter.tag ? `questions tagged "${filter.tag}"` : "",
              filter.country ? `questions asked from ${countryName(filter.country)}` : "",
              filter.language ? `questions in ${languageName(filter.language)}` : "",
            ]
              .filter(Boolean)
              .join(" and ")}.`,
          ]
        : []),
    ],
  };

  if (input.commands === false) for (const item of todo) item.command = null;

  return {
    generatedAt: input.now.toISOString(),
    commands: input.commands !== false,
    check: { id: endRun.id, status: endRun.status },
    brand: { name: brandName, domains: ownDomains },
    filter,
    mode,
    modes,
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
    headlineParts,
    figures,
    moreFigures,
    overviews,
    health,
    todo,
    series: { days: perCheck.map(({ check }) => dayOf(check.run.createdAt)), lines, events },
    brands,
    untracked,
    aliases,
    said,
    reading: { answers: period.length, toned: toned.length },
    possible,
    topics,
    countries,
    languages,
    assistants,
    grid,
    questions,
    sources: {
      kinds: siteKinds,
      gaps,
      read: readStatus,
      cited: citing,
      sites,
      pages,
      own: [...ownMap.entries()].map(([url, entry]) => ({ url, cited: entry.cited, read: entry.read, questions: entry.questions.size })).sort((a, b) => b.cited - a.cited || b.read - a.read || (a.url < b.url ? -1 : 1)),
      citedNotNamed: byCount(citedNotNamed),
      namedNotCited: byCount(namedNotCited),
    },
    searches: { total: searchRows.reduce((sum, row) => sum + row.times, 0), answersWith, answersFrom: [...searchers], rows: searchRows },
    statements,
    proposed,
    alerts,
    moved,
    suggest: { add, pause },
    data: { google, visits, bing, crawlers },
    done: { pages: donePages, fixes: doneFixes },
    cost: { ...spend, perAnswer: allAnswers ? spend.total / allAnswers : 0 },
    method,
    damaged: periodChecks.reduce((sum, check) => sum + check.records.damaged, 0),
  };
}

/* ---------- What to do next ---------- */

const pathOnly = (url: string) => {
  try {
    return new URL(url).pathname || "/";
  } catch {
    return url;
  }
};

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
  gaps: GapRow[];
  searches: SearchQuery[];
  proposed: ProposedStatement[] | null;
  siteKind: (url: string) => SiteKind;
  pageKind: (url: string, title: string | null) => SourcePageKind;
  /** Cited pages have been read, so gaps are known page by page. */
  read: boolean;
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
      target: { kind: "fix", id: fix.id },
    });
  } else if (audited && !fixesMade) {
    items.push({
      group: "readable",
      title: "Go through the audit's fixes, most urgent first",
      evidence: `The audit has run, and its findings aren't a fix list yet. If assistants can't fetch or read your pages, no page of yours can be cited; ${plural(unnamed.length, "answer")} in the period didn't name you.`,
      how: "The fix list takes the audit's findings in order of what is at stake, one a day.",
      command: "npx answerkit fixes",
      stake: unnamed.length,
      target: { kind: "audit" },
    });
  } else if (!audited) {
    items.push({
      group: "readable",
      title: "Check that AI crawlers can read your site",
      evidence: `No audit yet. If assistants can't fetch or read your pages, no page of yours can be cited; ${plural(unnamed.length, "answer")} in the period didn't name you.`,
      how: "The audit crawls the site and lists what to fix, most urgent first.",
      command: "npx answerkit audit",
      stake: unnamed.length,
      target: { kind: "audit" },
    });
  }

  // Your own pages: planned pieces aimed at questions where you're missing, then gaps with no piece.
  const unnamedOn = (target: { id: string | null; text: string }) =>
    period.filter((fact) => isTarget(target, fact.question) && !fact.named);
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
      target: { kind: "piece", id: piece.id },
    });
  }
  if (active.length < 3) {
    const covered = (fact: Fact) => pieces.some((piece) => piece.targetQuestions.some((target) => isTarget(target, fact.question)));
    // A question reworded in the period is one gap, by its latest words.
    const latest = new Map(now.map((fact) => [fact.question.id, fact.qkey]));
    const gaps = new Map<string, { text: string; place: string | null; missed: number; rivals: Set<string> }>();
    for (const fact of now) {
      if (fact.named || latest.get(fact.question.id) !== fact.qkey || covered(fact)) continue;
      const entry = gaps.get(fact.qkey) ?? { text: fact.question.text, place: fact.question.market ? placeName(fact.question.market) : null, missed: 0, rivals: new Set<string>() };
      entry.missed += 1;
      for (const name of fact.names) if (!name.self) entry.rivals.add(name.name);
      gaps.set(fact.qkey, entry);
    }
    const ranked = [...gaps.values()].sort((a, b) => b.rivals.size - a.rivals.size || b.missed - a.missed || (a.text < b.text ? -1 : 1));
    for (const gap of ranked.slice(0, 3 - active.length)) {
      const named = [...gap.rivals].slice(0, 3);
      items.push({
        group: "own-pages",
        title: `Plan a page for “${gap.text}”${gap.place ? `, asked from ${gap.place}` : ""}`,
        evidence: `${plural(gap.missed, "answer")} didn't name you${named.length ? `; they named ${list(gap.rivals.size > 3 ? [...named, `${gap.rivals.size - 3} more`] : named)}` : ""}. No piece in the plan aims at it.`,
        how: "The plan turns questions like this into pieces, each with the reason and the evidence.",
        command: "npx answerkit plan",
        stake: gap.missed,
        target: { kind: "question", text: gap.text },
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
  // Pages that name competitors and not you (when read): the move that fits each page's kind.
  const placementFor = (domain: string) => pieces.find((piece) => piece.kind === "placement" && piece.fingerprint?.toLowerCase() === `site:${domain}`);
  const gapDomains = new Set<string>();
  const gapTitle: Record<string, (page: string) => string> = {
    "Get listed": (page) => `Get listed on ${page}`,
    "Pitch the writer": (page) => `Pitch the writer of ${page}`,
    "Answer in the thread": (page) => `Answer in the thread on ${page}`,
    "Correct the entry": (page) => `Correct the entry on ${page}`,
    "Write the better page": (page) => `Write a better page than ${page}`,
  };
  // A company's own home, product, pricing or help page (a competitor's, or one the answers name or not) names
  // it and not you as a matter of course: it stays in the gaps table, but isn't a thing to do. Their lists,
  // comparisons and articles are, and so is a directory's product page.
  const ownPage = (gap: GapRow) => !placeable(gap.site, gap.kind, gap.url) && ["home", "product", "pricing", "documentation"].includes(gap.kind);
  for (const gap of params.gaps.filter((item) => !ownPage(item)).slice(0, 8)) {
    if (gapDomains.size >= 3) break;
    const domain = gap.domain;
    if (gapDomains.has(domain) || isOwnDomain(domain, planned.filter((site) => !placementFor(site)))) continue;
    gapDomains.add(domain);
    const elsewhere = placeable(gap.site, gap.kind, gap.url);
    const piece = placementFor(domain);
    const step = piece && NEXT_STEP[piece.status];
    const page = gap.title ? `${domain}: “${gap.title.length > 70 ? `${gap.title.slice(0, 69)}…` : gap.title}”` : gap.url;
    items.push({
      group: elsewhere ? "elsewhere" : "own-pages",
      title: (gapTitle[gap.short] ?? ((text: string) => `${gap.short} on ${text}`))(page),
      evidence: `Cited in ${plural(gap.answers, "answer")} to ${plural(gap.questions, "question")}; the page names ${list(gap.names)}, not you. Gap score ${gap.score} (the competitors named in the ${plural(gap.missed, "answer")} citing it that don't name you).`,
      how: `${gap.move.charAt(0).toUpperCase()}${gap.move.slice(1)}.${elsewhere ? "" : " Their page won't name you; yours can answer the same question better."}`,
      command: step ? step.command(piece!.id) : "npx answerkit plan",
      stake: gap.missed,
      target: { kind: "page", url: gap.url, piece: step ? piece!.id : null },
    });
  }

  // Sites cited in answers that don't name you, where a page has the kind you can be named on.
  const elsewhere = new Map<string, { answers: number; recommends: Map<string, number> }>();
  for (const fact of unnamed) {
    for (const domain of new Set(fact.cites.map((cite) => cite.domain).filter(Boolean))) {
      if (isOwnDomain(domain, ownDomains) || isOwnDomain(domain, rivalDomains) || isOwnDomain(domain, planned) || brandSite(domain) || gapDomains.has(domain)) continue;
      if (!fact.cites.some((cite) => cite.domain === domain && placeable(params.siteKind(cite.url), params.pageKind(cite.url, cite.title), cite.url))) continue;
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
      target: { kind: "site", domain },
    });
  }

  // Searches assistants ran where you have nothing, or a page Google doesn't show.
  let searchItems = 0;
  for (const search of params.searches) {
    if (searchItems >= 2) break;
    if ((search.state !== "none" && search.state !== "page") || search.times < 2 || !searchWanted(search.query)) continue;
    searchItems += 1;
    const asked = search.questions[0];
    items.push({
      group: "own-pages",
      title: search.state === "page" && search.page ? `Make ${pathOnly(search.page)} answer “${search.query}”` : `Write a page for “${search.query}”`,
      evidence: `Assistants searched it ${plural(search.times, "time")}${asked ? `, answering “${asked}”` : ""}; ${search.detail ?? "nothing of yours is found for it"}.`,
      how: search.state === "page" ? "Say it in the page's title and opening, and answer it plainly." : "A page that answers it plainly gives assistants something of yours to find.",
      command: "npx answerkit plan",
      stake: search.times,
      target: { kind: "search", query: search.query, page: search.state === "page" ? (search.page ?? null) : null },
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
      target: { kind: "statement", says: statement.says, confirmed: true },
    });
  }

  // Wrong statements proposed by rules: to confirm or turn down.
  for (const item of (params.proposed ?? []).slice(0, Math.max(0, 3 - (statements ?? []).length))) {
    items.push({
      group: "wrong",
      title: `Check: “${item.says.length > 90 ? `${item.says.slice(0, 89)}…` : item.says}”`,
      evidence: `${item.assistant} said it, asked “${item.question}”. ${item.why.charAt(0).toUpperCase()}${item.why.slice(1)}.${item.source ? ` It probably comes from ${item.source}.` : ""}`,
      how: item.kind === "wrong" ? "If it's wrong, confirm it, then say the right fact plainly on your own pages." : "If it's wrong, confirm it; if it's right, add it to facts.md or turn it down.",
      command: "npx answerkit statements",
      stake: 1,
      target: { kind: "statement", says: item.says, confirmed: false },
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
