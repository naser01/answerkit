import {
  addAlias,
  addCompetitor,
  addQuestion,
  clearKind,
  confirmStatement,
  dashboardCsv,
  dashboardHtml,
  FileCheckStore,
  keepAsking,
  loadAnswerRows,
  measureRows,
  loadTracking,
  loadWorkspace,
  pauseQuestion,
  ProposalError,
  questionId,
  questionIdOf,
  rejectAlias,
  removeCompetitor,
  resumeQuestion,
  rewordQuestion,
  rejectCompetitor,
  rejectQuestion,
  rejectStatement,
  setKind,
  STATEMENT_KINDS,
  takeBack,
  type Dashboard,
  type DecisionList,
  type Figure,
  type FigureKey,
  type MeasureRow,
  type MoreFigureKey,
  type Moved,
  type QuestionCandidate,
  type TrackingDecisions,
} from "@answerkit/core";
import type { Sql } from "./lib/db.ts";
import { allowanceOf, askedElsewhere, checkCompetitorRoom, checkPlaces, checkQuestionRoom } from "./allowance.ts";
import { DraftRefused, noLinks, onWorkspace, record, screenOrg, type Actor, type DraftRights, type ScreenOrg } from "./drafts.ts";
import { limitsFor } from "./plans.ts";
import { saveSummary } from "./reports.ts";
import { cachedReport, clearReports, loadRun, reportIndex } from "./report-cache.ts";
import { choiceMenu, CHOICE_NAMES, chosenReport, emailChoice, isClientAdmin, listShares, readChoice, shareUrl, type AskedChoice, type ChoiceMenu, type EmailChoice, type ReportChoice, type SharedLink } from "./tracking.ts";
import { hasWorkspace, workspaceDir } from "./workspaces.ts";

/* ---------------------------------------------------------------
   Visibility, natively: what AI says about the brand, as
   the portal's own screens instead of the kit's report in a frame, and
   every proposal the report makes answerable in place.

   - Reading: the kit's report data (its Dashboard) for a check, period,
     assistant and topic, kept between views (report-cache.ts); each tab
     draws only its slice of it. The figures are the kit's, word for
     word: summaryOf() is what the Summary shows, and test:visibility
     compares it with the kit's own report.
   - Changing: the kit's own writers (proposals.ts and decisions.ts),
     holding the workspace's lock, so the files end up exactly as
     `answerkit competitors --add`, `questions --pause`, `statements
     --add`, `kind` and the rest would leave them. The database says who
     may (can_plan_content, asked in lib/server/visibility-actions.ts)
     and keeps who did it (workspace_events: track, question, statement,
     kind). After each, the kept reports are forgotten and the Home's
     summary saved again.
   --------------------------------------------------------------- */

const CHECK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export type VisibilityAsked = AskedChoice & { check?: unknown };

const ASKED_NAMES = ["check", ...CHOICE_NAMES] as const;

/** The check and filters an address asks for, as one string (a page's reads are remembered by it), the rest of the address left out. */
export function filtersAsked(query: Record<string, string | string[] | undefined>) {
  const params = new URLSearchParams();
  for (const name of ASKED_NAMES) {
    const value = query[name];
    if (typeof value === "string" && value) params.set(name, value.slice(0, 120));
  }
  return params.toString();
}

/** That string, or a whole address's query, read back: nothing in it is checked yet (loadVisibility does). */
export function askedFrom(query: string): VisibilityAsked {
  const params = new URLSearchParams(query);
  return Object.fromEntries(ASKED_NAMES.map((name) => [name, params.get(name)?.slice(0, 120) || null]));
}

export type VisibilityScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  /** Every check, newest first. */
  checks: { id: string; at: string; status: string }[];
  selected: string | null;
  /** The check the screens open on when none is asked: the newest with counted answers. */
  latest: string | null;
  /** What the report can be drawn for, and what it is drawn for. */
  menu: ChoiceMenu | null;
  choice: ReportChoice | null;
  /** The parts of the address that asked for something the brand doesn't have, and were left out. */
  ignored: (typeof ASKED_NAMES)[number][];
  /** The day it's read on, for how old the newest answers are. */
  today: string;
  /** The kit's report data; null before the first check with counted answers. */
  dashboard: Dashboard | null;
  /** The owner's answers so far (tracking.yaml). */
  decisions: TrackingDecisions;
  /** Questions asked a check (not paused), and how many the plan asks. */
  questions: { active: number; limit: number | null };
  /** The brand's shared links, when asked for (client admins and managers only), newest first. */
  shares: (SharedLink & { url: string; live: boolean })[] | null;
};

const one = (value: unknown) => (typeof value === "string" ? value : Array.isArray(value) && typeof value[0] === "string" ? value[0] : null);

const NO_DECISIONS: TrackingDecisions = { corrections: { sites: {}, pages: {} }, notCompetitors: [], notAliases: [], notWrong: [], notQuestions: [], keepAsking: [], notTopics: [], leaveAlone: [] };

/**
 * The brand's visibility for a check as chosen (the newest with counted
 * answers when none is asked), read as the signed-in user: the database
 * decides whether the brand exists for them, then the workspace is read
 * by the id it returned. Two flights: the brand, then its plan's limits
 * (and its links, when the share panel is open).
 */
export async function loadVisibility(sql: Sql, slug: string, asked: VisibilityAsked = {}, options: { shares?: boolean; now?: Date } = {}): Promise<VisibilityScreen | null> {
  const now = options.now ?? new Date();
  const found = await screenOrg(sql, slug);
  if (!found) return null;
  const { org, rights, dir } = found;
  const [limits, elsewhere, links] = await Promise.all([
    org.plan ? limitsFor(sql, org.id, org.plan, now) : null,
    askedElsewhere(sql, org.id),
    options.shares && rights.plan ? listShares(sql, org.id) : null,
  ]);
  const shares = links?.map((share) => ({ ...share, url: shareUrl(share.token), live: !share.withdrawnAt && share.expiresAt.getTime() > now.getTime() })) ?? null;
  // On a plan with several sites, what the others leave.
  const limit = limits && Number.isFinite(limits.questions) ? Math.max(0, limits.questions - elsewhere) : null;
  const empty: VisibilityScreen = {
    org,
    rights,
    checks: [],
    selected: null,
    latest: null,
    menu: null,
    choice: null,
    ignored: [],
    today: now.toISOString().slice(0, 10),
    dashboard: null,
    decisions: NO_DECISIONS,
    questions: { active: 0, limit },
    shares,
  };
  if (!hasWorkspace(org.id)) return empty;
  for (const file of ["checks", "questions.yaml", "tracking.yaml"]) noLinks(dir, file);
  const decisions = loadTracking(dir).value;
  const active = loadWorkspace(dir).questions.filter((question) => !question.paused).length;
  // The checks and their trend are kept until a check changes (report-cache.ts).
  const index = await reportIndex(dir);
  const checks = [...index.checks].reverse();
  const wantedId = one(asked.check);
  const wanted = wantedId && CHECK_ID.test(wantedId) ? checks.find((check) => check.id === wantedId) : null;
  const fallback = index.trend.at(-1)?.id ?? index.checks.at(-1)?.id ?? null;
  const base = { ...empty, decisions, latest: fallback, questions: { active, limit } };
  const selected = wanted ?? checks.find((check) => check.id === fallback) ?? checks[0] ?? null;
  if (!selected) return { ...base, checks };
  const run = await loadRun(dir, selected.id);
  if (!run) return { ...base, checks };
  const { menu, choice, report } = await chosenReport(dir, run, limits?.reportDays ?? 28, asked, now);
  const ignored: VisibilityScreen["ignored"] = [];
  if (wantedId && !wanted) ignored.push("check");
  if (one(asked.days) && String(choice.days) !== one(asked.days)) ignored.push("days");
  if (one(asked.assistant) && !choice.assistant) ignored.push("assistant");
  if (one(asked.topic) && !choice.topic) ignored.push("topic");
  // An assistant chosen decides the way of asking, so one asked for beside it isn't left out: it's already answered.
  if (one(asked.mode) && !choice.mode && !choice.assistant) ignored.push("mode");
  if (one(asked.country) && !choice.country) ignored.push("country");
  if (one(asked.language) && !choice.language) ignored.push("language");
  return { ...base, checks, selected: selected.id, menu, choice, ignored, dashboard: report && report.answers ? report.dashboard : null };
}

/* ---------- The Summary's figures, as the kit words them ---------- */

/** A change as the kit's report words it: "▲ 6 points", "+2 points" within the usual variation. */
export function moveWords(moved: Moved & { unit?: string }, lowerIsBetter = false) {
  const places = moved.unit === "places";
  const better = lowerIsBetter ? moved.change < 0 : moved.change > 0;
  const size = Math.abs(moved.change);
  const amount = places ? size.toFixed(1) : String(Math.round(size));
  const unit = places ? (amount === "1.0" ? "place" : "places") : Math.round(size) === 1 ? "point" : "points";
  if (!moved.clear) {
    const margin = Number.isFinite(moved.margin) ? ` (±${places ? moved.margin.toFixed(1) : Math.round(moved.margin)})` : "";
    return { tone: "flat" as const, arrow: "", text: `${moved.change >= 0 ? "+" : "−"}${amount} ${unit}`, note: `within the usual variation${margin}` };
  }
  return { tone: better ? ("up" as const) : ("down" as const), arrow: moved.change > 0 ? "▲" : "▼", text: `${amount} ${unit}`, note: "more than the usual variation" };
}

/** Which of the kit's definitions (its method's measures) explains each figure. */
const MEASURE: Record<FigureKey, string> = {
  visibility: "Visibility",
  share: "Share of voice",
  position: "Position",
  first: "First place",
  cited: "Site cited",
  recommended: "Recommended",
  sentiment: "Sentiment",
};

export type Tile = {
  key: FigureKey | MoreFigureKey;
  label: string;
  value: string;
  detail: string;
  /** The change, worded as the kit's report words it, or null with no period before. */
  change: { tone: "up" | "down" | "flat"; arrow: string; text: string; note: string } | null;
  /** "from 28%; " as the kit says it, when there's a period before. */
  from: string;
  definition: string;
  trend: (number | null)[];
  lowerIsBetter: boolean;
};

export function tileOf(d: Pick<Dashboard, "method">, figure: Figure<FigureKey | MoreFigureKey>): Tile {
  // The kit names the later figures as it defines them.
  const measure = figure.key in MEASURE ? MEASURE[figure.key as FigureKey] : figure.label;
  return {
    key: figure.key,
    label: figure.label,
    value: figure.value,
    detail: figure.detail,
    change: figure.moved ? moveWords(figure.moved, figure.lowerIsBetter) : null,
    from: figure.before === null ? "" : `from ${figure.before}${figure.nowLike ? ` (${figure.nowLike} now on the same questions and assistants)` : ""}; `,
    definition: d.method.measures.find((item) => item.name === measure)?.text ?? figure.detail,
    trend: figure.trend,
    lowerIsBetter: Boolean(figure.lowerIsBetter),
  };
}

/** One row of the kit's measures (its report, its Markdown and its CSV draw the same rows), with its change as the report words it. */
export type MeasureLine = { name: string; mode: string; value: string; detail: string; before: string | null; change: { text: string; note: string; tone: "up" | "down" | "flat"; arrow: string } | null };

function measureLines(d: Dashboard, group: MeasureRow["group"]): MeasureLine[] {
  return measureRows(d)
    .filter((row) => row.group === group)
    .map((row) => ({
      name: row.name,
      mode: row.mode,
      value: row.value,
      detail: row.detail,
      before: row.before,
      change: row.change === null ? null : moveWords({ change: row.change, margin: row.margin ?? Infinity, clear: Boolean(row.clear), unit: row.unit ?? "points" }),
    }));
}

/** The kit's definition of a measure. */
const definitionOf = (d: Dashboard, name: string) => d.method.measures.find((item) => item.name === name)?.text ?? "";

/**
 * What the Summary shows, as data: the headline, the figures, what's new,
 * the three things to do first and the questions that moved; and
 * the other figures, each way of asking, each country and language,
 * Google's AI Overviews and how complete the answers are. A pure
 * function of the kit's report data, so a test can hold it against the
 * kit's own report for the same choice.
 */
export function summaryOf(d: Dashboard) {
  return {
    headline: d.headlineParts.map((part) => part.text).join(""),
    marked: d.headlineParts.filter((part) => part.mark).map((part) => part.text),
    tiles: d.figures.map((figure) => tileOf(d, figure)),
    more: d.moreFigures.map((figure) => tileOf(d, figure)),
    /** Beside one another, never added up; empty when there's one. */
    ways: d.modes.length > 1 ? measureLines(d, "ways") : [],
    countries: measureLines(d, "countries"),
    languages: measureLines(d, "languages"),
    /** Google's AI Overviews: shown, naming you when shown, and over every search. */
    overviews: d.overviews ? { rows: measureLines(d, "overviews"), definition: definitionOf(d, "Google's AI Overviews") } : null,
    health: { rows: d.health, definition: definitionOf(d, "Collected") },
    /** The kit's sentence on names it couldn't tell to be a tracked brand; null when there are none. */
    possible: d.possible.you + d.possible.rivals ? (d.method.notes.find((note) => note.startsWith("Possible mentions not counted")) ?? null) : null,
    alerts: d.alerts.map((alert) => ({ title: alert.title, detail: alert.detail, causes: alert.causes })),
    todo: d.todo.slice(0, 3).map((item) => ({ title: item.title, evidence: item.evidence, target: item.target })),
    moved: d.moved.map((item) => ({ text: item.text, change: moveWords({ change: item.change, margin: item.margin, clear: true }) })),
    assistants: d.assistants.map((card) => ({ label: card.label, you: card.you.of ? card.you.n / card.you.of : null })),
  };
}

/** A question's address in the portal: the kit's id for its words, the same in every check. */
export const questionAddress = (text: string) => questionId(text);

/**
 * A question's address among others: its words', unless they're asked in
 * more than one place (a plan can cover several countries), when each
 * goes by its own id.
 */
export const questionAddressIn = (question: { text: string; question: string; earlier?: boolean }, all: { text: string }[]) => {
  const address = questionAddress(question.text);
  return !question.earlier && all.filter((item) => questionAddress(item.text) === address).length > 1 ? question.question : address;
};

/**
 * The question at an address: by its words, else by its id, so an address
 * made before a question was reworded still opens it.
 */
export const questionAt = <T extends { text: string; question: string; earlier: boolean }>(questions: T[], address: string): T | null =>
  questions.find((item) => questionAddress(item.text) === address && item.question === address) ??
  questions.find((item) => questionAddress(item.text) === address) ??
  questions.find((item) => item.question === address && !item.earlier) ?? questions.find((item) => item.question === address) ?? null;

/* ---------- The printable report and the CSV files ---------- */

/** The kit's own report for the check as chosen, as a page of its own (its contents bar works there). */
export async function loadVisibilityPrint(sql: Sql, slug: string, asked: VisibilityAsked, now = new Date()) {
  const screen = await loadVisibility(sql, slug, asked, { now });
  if (!screen) return null;
  return { name: screen.org.name, html: screen.dashboard ? dashboardHtml(screen.dashboard, null) : null };
}

export const CSV_FILES = ["answers", "brands", "questions", "sources", "searches"] as const;
export type CsvFile = (typeof CSV_FILES)[number];

/** One of the kit's five CSV files (`answerkit export`) for the check as chosen. */
export async function loadVisibilityCsv(sql: Sql, slug: string, asked: VisibilityAsked, file: CsvFile, now = new Date()) {
  const screen = await loadVisibility(sql, slug, asked, { now });
  if (!screen) return null;
  const d = screen.dashboard;
  if (!d || !screen.selected || !screen.choice) return { name: screen.org.name, csv: null, filename: null };
  const rows =
    file === "answers"
      ? await loadAnswerRows(new FileCheckStore(workspaceDir(screen.org.id)), screen.selected, screen.choice)
      : [];
  return { name: screen.org.name, csv: dashboardCsv(d, rows)[file], filename: `${screen.org.slug}-${file}-${screen.selected}.csv` };
}

/* ---------- Settings → Notifications ---------- */

export type NotificationsScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  /** This person's emails for the brand, when they're one of its client admins (only they get them). */
  emails: EmailChoice | null;
};

/** The signed-in person's emails after a check and when a draft is ready (asked as them: their own membership and row). */
export async function loadNotifications(sql: Sql, slug: string): Promise<NotificationsScreen | null> {
  const found = await screenOrg(sql, slug);
  if (!found) return null;
  const [admin, emails] = await Promise.all([isClientAdmin(sql, found.org.id), emailChoice(sql, found.org.id)]);
  return { org: found.org, rights: found.rights, emails: admin ? emails : null };
}

/* ---------------------------------------------------------------
   Taking up what the report proposes. Each is called by the server
   only after the database, asked as the signed-in user, allowed it,
   with the organization id the database returned.
   --------------------------------------------------------------- */

/** The kit's refusals, said to the person as they are. */
function answerError(error: unknown) {
  if (error instanceof ProposalError) return new DraftRefused(error.message);
  if (error instanceof Error && (/^tracking\.yaml /.test(error.message) || /^"[^"]*" isn't a /.test(error.message))) return new DraftRefused(error.message);
  return error;
}

const clean = (text: string) => text.replace(/\s+/g, " ").trim();

function within(text: string, min: number, max: number, what: string) {
  const value = clean(text);
  if (value.length < min) throw new DraftRefused(`Give the ${what}.`);
  if (value.length > max) throw new DraftRefused(`Keep the ${what} under ${max} characters.`);
  return value;
}

/** Works on the workspace under its lock, the files it touches refused if they are links; then the kept reports are forgotten. */
async function answering<T>(sql: Sql, organizationId: string, holder: string, files: string[], work: (dir: string) => Promise<T> | T) {
  return onWorkspace(sql, organizationId, holder, async (dir) => {
    for (const file of files) noLinks(dir, file);
    try {
      return await work(dir);
    } catch (error) {
      throw answerError(error);
    } finally {
      clearReports(dir);
    }
  });
}

/** Who did it, and the Home's summary saved again (the figures may have changed). */
async function after(sql: Sql, organizationId: string, actor: Actor, action: "track" | "question" | "statement" | "kind", detail: Record<string, unknown>, now: Date) {
  await record(sql, organizationId, actor, action, null, detail);
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
}

const BRAND_FILES = ["profile.yaml", "competitors.yaml", "tracking.yaml"];

/** `answerkit competitors --add`: tracks a brand the answers name, with the spellings proposed for it. */
export async function trackCompetitor(sql: Sql, organizationId: string, name: string, aliases: string[], actor: Actor, now = new Date()) {
  const brand = within(name, 2, 80, "brand's name");
  const spellings = aliases.map(clean).filter((alias) => alias.length >= 2 && alias.length <= 80).slice(0, 8);
  const { limits } = await allowanceOf(sql, organizationId, now);
  const added = await answering(sql, organizationId, `track ${brand}`, BRAND_FILES, (dir) => {
    checkCompetitorRoom(limits, loadWorkspace(dir).competitors.length);
    return addCompetitor(dir, brand, { aliases: spellings });
  });
  await after(sql, organizationId, actor, "track", { brand: added.name, decision: "track", aliases: added.aliases }, now);
  return added;
}

/** `answerkit competitors --reject`: a brand the answers name that the brand doesn't compete with. */
export async function notCompetitor(sql: Sql, organizationId: string, name: string, actor: Actor, now = new Date()) {
  const brand = within(name, 2, 80, "brand's name");
  const changed = await answering(sql, organizationId, `not ${brand}`, ["tracking.yaml"], (dir) => rejectCompetitor(dir, brand));
  if (changed) await after(sql, organizationId, actor, "track", { brand, decision: "not" }, now);
  return changed;
}

/** `answerkit competitors --alias`: a spelling that is the same brand. */
export async function sameBrand(sql: Sql, organizationId: string, brandName: string, aliasName: string, actor: Actor, now = new Date()) {
  const brand = within(brandName, 2, 80, "brand's name");
  const alias = within(aliasName, 2, 80, "spelling");
  const result = await answering(sql, organizationId, `alias ${brand}`, BRAND_FILES, (dir) => addAlias(dir, brand, alias));
  if (result.added) await after(sql, organizationId, actor, "track", { brand, alias, decision: "alias" }, now);
  return result;
}

/** `answerkit competitors --reject "A = B"`: two spellings that aren't one brand. */
export async function differentBrands(sql: Sql, organizationId: string, brandName: string, aliasName: string, actor: Actor, now = new Date()) {
  const brand = within(brandName, 2, 80, "brand's name");
  const alias = within(aliasName, 2, 80, "spelling");
  if (brand.includes("=") || alias.includes("=")) throw new DraftRefused("A brand's name can't hold “=”.");
  const changed = await answering(sql, organizationId, `not alias ${brand}`, ["tracking.yaml"], (dir) => rejectAlias(dir, brand, alias));
  if (changed) await after(sql, organizationId, actor, "track", { brand, alias, decision: "not_alias" }, now);
  return changed;
}

const COUNTRY = /^[A-Z]{2}$/;
const LANGUAGE = /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/;
const FROM = new Set<QuestionCandidate["from"]>(["searches", "console", "competitor", "gap"]);

/**
 * `answerkit questions --add`: the next check asks it. Refused when the
 * plan's questions are all asked already, on this site and its others
 * (pause one first), or when it would be asked in one more country or
 * language than the plan covers.
 */
export async function addTrackedQuestion(
  sql: Sql,
  organizationId: string,
  question: { text: string; intent?: string | null; topic?: string | null; from?: string | null; country?: string | null; language?: string | null },
  actor: Actor,
  now = new Date(),
) {
  const text = within(question.text, 8, 300, "question");
  const topic = question.topic ? within(question.topic, 1, 80, "topic") : null;
  const from = question.from && FROM.has(question.from as QuestionCandidate["from"]) ? (question.from as QuestionCandidate["from"]) : null;
  const country = question.country ? clean(question.country).toUpperCase() : null;
  const language = question.language ? clean(question.language).toLowerCase() : null;
  if (country && !COUNTRY.test(country)) throw new DraftRefused("Pick the country from the list.");
  if (language && !LANGUAGE.test(language)) throw new DraftRefused("Pick the language from the list.");
  const allowance = await allowanceOf(sql, organizationId, now);
  const added = await answering(sql, organizationId, "question", ["questions.yaml"], (dir) => {
    const questions = loadWorkspace(dir).questions;
    checkQuestionRoom(allowance, questions.filter((item) => !item.paused).length);
    checkPlaces(allowance.limits, questions, { country, language });
    return addQuestion(dir, { text, intent: question.intent ?? null, topic, from, country, language });
  });
  await after(sql, organizationId, actor, "question", { text: added.text, decision: "add", ...(from ? { from } : {}), ...(country ? { country } : {}), ...(language ? { language } : {}) }, now);
  return added;
}

/** `answerkit questions --reject`: a proposed question the brand doesn't want (its text, or "intent: pricing" for a gap). */
export async function notAQuestion(sql: Sql, organizationId: string, proposed: string, actor: Actor, now = new Date()) {
  const key = within(proposed, 2, 300, "question");
  const changed = await answering(sql, organizationId, "not question", ["tracking.yaml"], (dir) => rejectQuestion(dir, key));
  if (changed) await after(sql, organizationId, actor, "question", { text: key, decision: "not" }, now);
  return changed;
}

/** `answerkit questions --pause`: new checks leave it out; its past answers stay counted. */
/** A question's words, when a form named it by its id: what the history says happened to. Read under the lock. */
const wordsOf = (dir: string, named: string) => loadWorkspace(dir).questions.find((item) => questionIdOf(item) === named)?.text ?? named;

export async function pauseTrackedQuestion(sql: Sql, organizationId: string, text: string, actor: Actor, now = new Date()) {
  const question = within(text, 2, 300, "question");
  let words = question;
  const changed = await answering(sql, organizationId, "pause question", ["questions.yaml"], (dir) => {
    words = wordsOf(dir, question);
    return pauseQuestion(dir, question);
  });
  if (changed) await after(sql, organizationId, actor, "question", { text: words, decision: "pause" }, now);
  return changed;
}

/** `answerkit questions --keep`: a question proposed for pausing that stays asked. */
export async function keepQuestion(sql: Sql, organizationId: string, text: string, actor: Actor, now = new Date()) {
  const question = within(text, 2, 300, "question");
  const changed = await answering(sql, organizationId, "keep question", ["tracking.yaml"], (dir) => keepAsking(dir, question));
  if (changed) await after(sql, organizationId, actor, "question", { text: question, decision: "keep" }, now);
  return changed;
}

/* ---------- The owner's own changes, from Settings → Brand ---------- */

/**
 * A paused question asked again. Refused when the plan's questions are
 * all asked already, as adding one is: a check asks only the first ones
 * not paused.
 */
export async function resumeTrackedQuestion(sql: Sql, organizationId: string, text: string, actor: Actor, now = new Date()) {
  const question = within(text, 2, 300, "question");
  const allowance = await allowanceOf(sql, organizationId, now);
  const changed = await answering(sql, organizationId, "resume question", ["questions.yaml"], (dir) => {
    const questions = loadWorkspace(dir).questions;
    // By its id (the same words may be asked in two countries), or its words.
    const paused = questions.find((item) => item.paused && questionIdOf(item) === question) ?? questions.find((item) => item.paused && questionId(item.text) === questionId(question));
    if (paused) {
      checkQuestionRoom(allowance, questions.filter((item) => !item.paused).length);
      checkPlaces(allowance.limits, questions, { country: paused.market?.country ?? null, language: paused.language ?? null });
    }
    return resumeQuestion(dir, question);
  });
  if (changed) await after(sql, organizationId, actor, "question", { text: question, decision: "resume" }, now);
  return changed;
}

/** A question worded differently: it keeps its id, history, intent and topic; its rate starts again, since two wordings are never compared. */
export async function rewordTrackedQuestion(sql: Sql, organizationId: string, text: string, wording: string, actor: Actor, now = new Date()) {
  const question = within(text, 2, 300, "question");
  const next = within(wording, 8, 300, "question");
  let words = question;
  const changed = await answering(sql, organizationId, "reword question", ["questions.yaml"], (dir) => {
    words = wordsOf(dir, question);
    return rewordQuestion(dir, question, next);
  });
  if (changed) await after(sql, organizationId, actor, "question", { text: words, decision: "reword", to: next }, now);
  return changed;
}

/** A brand the owner adds to the competitors by hand, with its other spellings. */
export async function addOwnCompetitor(sql: Sql, organizationId: string, name: string, aliases: string[], actor: Actor, now = new Date()) {
  const brand = within(name, 2, 80, "brand's name");
  const spellings = aliases.map(clean).filter((alias) => alias.length >= 2 && alias.length <= 80).slice(0, 8);
  const { limits } = await allowanceOf(sql, organizationId, now);
  const added = await answering(sql, organizationId, `track ${brand}`, BRAND_FILES, (dir) => {
    checkCompetitorRoom(limits, loadWorkspace(dir).competitors.length);
    return addCompetitor(dir, brand, { aliases: spellings, source: "added by the owner" });
  });
  await after(sql, organizationId, actor, "track", { brand: added.name, decision: "track", aliases: added.aliases, by: "hand" }, now);
  return added;
}

/** A competitor no longer tracked: out of competitors.yaml. Past checks keep their answers. */
export async function removeTrackedCompetitor(sql: Sql, organizationId: string, name: string, actor: Actor, now = new Date()) {
  const brand = within(name, 2, 80, "brand's name");
  await answering(sql, organizationId, `remove ${brand}`, ["competitors.yaml"], (dir) => removeCompetitor(dir, brand));
  await after(sql, organizationId, actor, "track", { brand, decision: "remove" }, now);
  return true;
}

/**
 * Each question's result in the latest check's default view (the
 * period the plan allows, every assistant), by its address: named in n
 * of `of` answers. Read from the kept report (report-cache.ts).
 */
/** One question in one wording: a reworded question's result starts again, and the same words in two countries are two. */
export const resultKey = (id: string, text: string) => `${id} ${questionId(text)}`;

export async function questionResults(dir: string, reportDays: number, now = new Date()): Promise<Map<string, { n: number; of: number }>> {
  const index = await reportIndex(dir);
  const latest = index.trend.at(-1)?.id ?? index.checks.at(-1)?.id ?? null;
  const run = latest ? await loadRun(dir, latest) : null;
  if (!latest || !run) return new Map();
  const report = await cachedReport(dir, latest, readChoice({}, choiceMenu(dir, run, reportDays)), now);
  return new Map((report?.dashboard?.questions ?? []).map((question) => [resultKey(question.question, question.text), question.you]));
}

const ANSWER_ID = /^[A-Za-z0-9._-]{1,80}\/[A-Za-z0-9._-]{1,80}\/\d{1,3}$/;

/**
 * `answerkit statements --add`: a wrong statement proposed by rules,
 * confirmed into its check's statements.yaml with the fact it contradicts.
 */
export async function confirmWrongStatement(
  sql: Sql,
  organizationId: string,
  item: { check: string; answer: string; says: string; fact: string | null; why: string; kind: string },
  actor: Actor,
  now = new Date(),
) {
  if (!CHECK_ID.test(item.check) || !ANSWER_ID.test(item.answer)) throw new DraftRefused("There's no such answer.");
  // The kinds a rule proposes (the kit's STATEMENT_KINDS has "outdated" too, which only the owner writes).
  const kind = item.kind === "wrong" || item.kind === "unsupported" ? item.kind : null;
  if (!kind || !(STATEMENT_KINDS as readonly string[]).includes(kind)) throw new DraftRefused("That isn't a kind of wrong statement.");
  const says = within(item.says, 2, 600, "statement");
  const why = within(item.why, 2, 600, "reason");
  const fact = item.fact ? within(item.fact, 2, 600, "fact") : null;
  const changed = await answering(sql, organizationId, "confirm statement", [`checks/${item.check}`], (dir) =>
    confirmStatement(dir, { check: item.check, answer: item.answer, says, fact, why, kind }),
  );
  if (changed) await after(sql, organizationId, actor, "statement", { says, decision: "confirm", check: item.check }, now);
  return changed;
}

/** `answerkit statements --reject`: a proposed wrong statement that is right. */
export async function statementIsRight(sql: Sql, organizationId: string, says: string, actor: Actor, now = new Date()) {
  const statement = within(says, 2, 600, "statement");
  const changed = await answering(sql, organizationId, "right statement", ["tracking.yaml"], (dir) => rejectStatement(dir, statement));
  if (changed) await after(sql, organizationId, actor, "statement", { says: statement, decision: "right" }, now);
  return changed;
}

/** `answerkit kind <address> <kind>`: the kind of a site (a domain) or a page (an address), where the kit read it wrong. */
export async function correctKind(sql: Sql, organizationId: string, address: string, kind: string, actor: Actor, now = new Date()) {
  const where = within(address, 3, 500, "address");
  const set = await answering(sql, organizationId, "kind", ["tracking.yaml"], (dir) => setKind(dir, where, kind));
  await after(sql, organizationId, actor, "kind", { address: set.key, part: set.part, kind: set.kind }, now);
  return set;
}

/** The lists of answers that can be taken back, and the kind corrections. */
export const ANSWER_LISTS = ["not_competitors", "not_aliases", "not_wrong", "not_questions", "keep_asking", "kinds"] as const;
export type AnswerList = (typeof ANSWER_LISTS)[number];

const LIST_ACTION: Record<AnswerList, "track" | "question" | "statement" | "kind"> = {
  not_competitors: "track",
  not_aliases: "track",
  not_wrong: "statement",
  not_questions: "question",
  keep_asking: "question",
  kinds: "kind",
};

/**
 * Takes an answer back (`answerkit competitors --undo`, `questions
 * --undo`, `statements --undo`, `kind <address> --clear`): removes it
 * from tracking.yaml, so what it turned down can be proposed again, or
 * the kit's own reading of a kind holds again.
 */
export async function takeBackAnswer(sql: Sql, organizationId: string, list: AnswerList, item: string, actor: Actor, now = new Date()) {
  if (!ANSWER_LISTS.includes(list)) throw new DraftRefused("There's no such answer.");
  const value = within(item, 2, 600, "answer");
  const changed = await answering(sql, organizationId, "take back", ["tracking.yaml"], (dir) => (list === "kinds" ? clearKind(dir, value) : takeBack(dir, list as DecisionList, value)));
  if (changed) {
    const action = LIST_ACTION[list];
    const detail =
      action === "track" ? { brand: value, decision: "undo", list }
      : action === "question" ? { text: value, decision: "undo", list }
      : action === "statement" ? { says: value, decision: "undo" }
      : { address: value, kind: null };
    await after(sql, organizationId, actor, action, detail, now);
  }
  return changed;
}
