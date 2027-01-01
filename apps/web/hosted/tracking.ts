import { randomBytes } from "node:crypto";
import {
  allowance,
  appendLog,
  brandsFromWorkspace,
  DASHBOARD_DAYS,
  dashboardHtml,
  DEFAULT_EXTRACT_MODEL,
  extractionUsd,
  extractRoute,
  FileCheckStore,
  loadView,
  loadWorkspace,
  loggedSpend,
  monthStart,
  reparse,
  reparseJobs,
  modeOf,
  nameWithModel,
  surfaceOf,
  loadPlan,
  type CheckRecords,
  type CheckRun,
  type Dashboard,
  type Fetcher,
  type Mode,
  type ReparseJob,
} from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { sendLogged, siteLink, type Sender } from "./lib/email.ts";
import { limitsFor, REPORT_PERIODS, trialState, type Limits } from "./plans.ts";
import { cachedReport, reportIndex } from "./report-cache.ts";
import { siteFetch } from "./site-fetch.ts";
import { hasWorkspace, workspaceDir, type PlanKey } from "./workspaces.ts";
import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   Tracking and the report on hosted: the kit's own report,
   drawn on the server for the period, assistant and topic chosen; the
   numbers the portal shows elsewhere, taken from it; the summary
   emailed after a check; read-only links to one report; and reading
   older answers again once.

   - Everything shown is the kit's: its report (dashboardHtml) and its
     report data (the Dashboard, kept between views in report-cache.ts),
     drawn with commands: false, so a client never sees a command they
     have no terminal for.
   - A choice from an address is checked against what the workspace
     has (the assistants a check asked, the topics in questions.yaml,
     and the ways of asking, countries and languages the kit's
     own report has for the period) and the plan's longest period;
     anything else is the default.
   - The summary goes to the brand's client admins after a finished
     check, once per check; alerts at most once a day for someone who
     turned the summary off. Each person turns theirs off for each brand.
   - A shared link shows one report, read-only, for 30 days at most,
     and ends at once when withdrawn. The page finds the brand from the
     link's row, never from the address.
   --------------------------------------------------------------- */

const DAY_MS = 86_400_000;
const CHECK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
export const SHARE_DAYS = 30;

/* ---------- Requests to cited pages ---------- */

/**
 * How a run reads the pages answers cite (and pages for research and a
 * site's colours): the rules for clients' sites. https on the usual port,
 * public addresses only, no redirect followed, 5 MB and 30 seconds at
 * most. A refusal is worded as the kit's own fetch words it ("The site
 * answered 403"), so the kit keeps it for a month instead of asking daily.
 */
export const citedPageFetch: Fetcher = async (url) => {
  const response = await siteFetch(url, { headers: { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" } });
  if (response.status >= 400) throw new Error(`The site answered ${response.status}`);
  const type = response.headers.get("content-type");
  if (type && !/html|xml|text/i.test(type)) throw new Error(`Not a web page (${type})`);
  return { url, html: await response.text() };
};

/* ---------- What the report can be drawn for ---------- */

export type ReportChoice = {
  days: number;
  assistant: string | null;
  topic: string | null;
  /** The way of asking the figures count; null: the kit's own choice (the app's when it was asked). An assistant chosen decides it. */
  mode: Mode | null;
  /** Two letters, and a language code: only questions asked from there, or in it. */
  country: string | null;
  language: string | null;
};

/** The usual report: every assistant, topic, country and language. */
export const usualChoice = (days: number): ReportChoice => ({ days, assistant: null, topic: null, mode: null, country: null, language: null });

/** What an address, a form or a stored link asks for, none of it checked yet. */
export type AskedChoice = { days?: unknown; assistant?: unknown; topic?: unknown; mode?: unknown; country?: unknown; language?: unknown };

/** The filters' names, in addresses and forms. */
export const CHOICE_NAMES = ["days", "assistant", "topic", "mode", "country", "language"] as const;

export type ChoiceMenu = {
  /** The periods the plan offers, shortest first. */
  periods: number[];
  days: number;
  /** The assistants the check asked. */
  assistants: { key: string; name: string; mode: Mode }[];
  /** The topics questions.yaml gives. */
  topics: string[];
  /** The ways of asking in the period, the one the usual report counts first. */
  modes: Mode[];
  /** The countries asked from and the languages asked in, where there's more than one (chosenReport). */
  countries: { key: string; name: string }[];
  languages: { key: string; name: string }[];
};

/** The periods a plan offers: every one up to its longest. */
export function periodsFor(reportDays: number) {
  const periods = REPORT_PERIODS.filter((days) => days <= reportDays) as number[];
  return periods.length ? periods : [REPORT_PERIODS[0]];
}

/** The usual period: 28 days, or the plan's longest if that's shorter. */
export const defaultDays = (periods: number[]) => periods.filter((days) => days <= 28).at(-1) ?? periods[0];

/** The assistants a check asked, by the name the report uses; two ways of asking the same assistant are told apart by model. */
export function assistantNames(keys: string[]) {
  const named = keys.map((key) => ({ key, name: surfaceOf(key)?.assistant ?? key }));
  const count = new Map<string, number>();
  for (const item of named) count.set(item.name, (count.get(item.name) ?? 0) + 1);
  return named
    .map((item) => ((count.get(item.name) ?? 0) > 1 && surfaceOf(item.key) ? { key: item.key, name: nameWithModel(surfaceOf(item.key)!) } : item))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** What the workspace and the plan offer. The ways of asking, countries and languages come from the report: see chosenReport. */
export function choiceMenu(dir: string, run: CheckRun, reportDays: number): ChoiceMenu {
  const periods = periodsFor(reportDays);
  const keys = [...new Set(run.plan.map((item) => item.surface))];
  const topics = new Map<string, string>();
  for (const question of loadWorkspace(dir).questions) {
    const topic = question.topic?.trim();
    if (topic && !topics.has(topic.toLowerCase())) topics.set(topic.toLowerCase(), topic);
  }
  return {
    periods,
    days: defaultDays(periods),
    assistants: assistantNames(keys).map((item) => ({ ...item, mode: modeOf(item.key) })),
    topics: [...topics.values()].sort((a, b) => a.localeCompare(b)),
    modes: [],
    countries: [],
    languages: [],
  };
}

const one = (value: unknown) => (typeof value === "string" ? value : Array.isArray(value) && typeof value[0] === "string" ? value[0] : null);

/** The choice an address (or a stored link) asks for, each part kept only if the menu has it. */
export function readChoice(asked: AskedChoice, menu: ChoiceMenu): ReportChoice {
  const days = Number(one(asked.days) ?? (typeof asked.days === "number" ? asked.days : NaN));
  const assistant = one(asked.assistant);
  const topic = one(asked.topic);
  const known = assistant && menu.assistants.some((item) => item.key === assistant) ? assistant : null;
  const among = (value: unknown, items: { key: string }[]) => items.find((item) => item.key.toLowerCase() === one(value)?.toLowerCase())?.key ?? null;
  return {
    days: menu.periods.includes(days) ? days : menu.days,
    assistant: known,
    topic: (topic && menu.topics.find((item) => item.toLowerCase() === topic.toLowerCase())) || null,
    mode: known ? null : (menu.modes.find((mode) => mode === one(asked.mode)) ?? null),
    country: among(asked.country, menu.countries),
    language: among(asked.language, menu.languages),
  };
}

/**
 * The report for a check as asked, with what it can be drawn for. The
 * ways of asking, the countries and the languages offered are those of
 * the kit's own report for the period before any other filter, so a
 * filter never offers something the report wouldn't have. `menu: false`
 * (a shared link) reads those only when the link asks for one.
 */
export async function chosenReport(dir: string, run: CheckRun, reportDays: number, asked: AskedChoice, now = new Date(), options: { menu?: boolean } = {}) {
  const menu = choiceMenu(dir, run, reportDays);
  let choice = readChoice(asked, menu);
  const read = new Map<string, Awaited<ReturnType<typeof cachedReport>>>();
  const reportFor = async (wanted: ReportChoice) => {
    const key = JSON.stringify(wanted);
    if (!read.has(key)) read.set(key, await cachedReport(dir, run.id, wanted, now));
    return read.get(key)!;
  };
  if (options.menu !== false || one(asked.mode) || one(asked.country) || one(asked.language)) {
    const usual = await reportFor(usualChoice(choice.days));
    if (usual) {
      menu.modes = usual.dashboard.modes.map((row) => row.mode);
      choice = readChoice(asked, menu);
      // Each way of asking has its own countries: Google's answers, say, are asked from a place the others aren't.
      const mode = choice.assistant ? modeOf(choice.assistant) : choice.mode;
      const own = mode && mode !== usual.dashboard.mode && menu.modes.includes(mode) ? await reportFor({ ...usualChoice(choice.days), mode }) : usual;
      const offered = (rows: Dashboard["countries"]) => rows.filter((row) => row.key).map(({ key, name }) => ({ key, name }));
      menu.countries = offered(own?.dashboard.countries ?? []);
      menu.languages = offered(own?.dashboard.languages ?? []);
      choice = readChoice(asked, menu);
    }
  }
  return { menu, choice, report: await reportFor(choice) };
}

/** The check a report opens on: the newest with counted answers, else the newest. */
export async function defaultCheck(store: FileCheckStore, ids?: string[]) {
  const points = (await reportIndex(store.workspace)).trend;
  return points.at(-1)?.id ?? (ids ?? (await store.listChecks())).at(-1) ?? null;
}

/**
 * The kit's report for a check, as chosen, with no commands; null when
 * the check has no counted answers. Its data is kept between views
 * (report-cache.ts); the HTML is the kit's drawing of it.
 */
export async function drawReport(dir: string, checkId: string, choice: ReportChoice, now = new Date()): Promise<{ dashboard: Dashboard; html: string } | null> {
  if (!CHECK_ID.test(checkId)) return null;
  const report = await cachedReport(dir, checkId, choice, now);
  if (!report || !report.answers) return null;
  return { dashboard: report.dashboard, html: dashboardHtml(report.dashboard, null) };
}

/* ---------- The numbers shown elsewhere ---------- */

/** The report's lead figure for its period: what the home, the brand list and the all-brands view show. */
export type PeriodFigures = {
  check: string;
  days: number;
  start: string;
  end: string;
  /** Answers counted, and those that named the brand. */
  answers: number;
  named: number;
  /** As the report shows it: 34%. */
  value: string;
  /** The period before, on the same questions and assistants, as shown. */
  before: string | null;
  /** The change in points, and the margin it must pass to be more than the usual variation. */
  moved: { change: number; margin: number; clear: boolean } | null;
  /** New since the previous check (the kit's alerts). */
  alerts: number;
};

export function periodFigures(d: Dashboard): PeriodFigures | null {
  const figure = d.figures.find((item) => item.key === "visibility");
  if (!figure?.tally) return null;
  return {
    check: d.check.id,
    days: d.period.days,
    start: d.period.start,
    end: d.period.end,
    answers: figure.tally.of,
    named: figure.tally.n,
    value: figure.value,
    before: figure.before,
    moved: figure.moved ? { change: figure.moved.change, margin: figure.moved.margin, clear: figure.moved.clear } : null,
    alerts: d.alerts.length,
  };
}

/** The report for the usual period to the newest check with counted answers (kept between views), or null. */
export async function latestReport(dir: string, now = new Date()): Promise<Dashboard | null> {
  const id = (await reportIndex(dir)).trend.at(-1)?.id;
  if (!id) return null;
  // The usual period, every assistant, every topic: the same report the Report tab opens on, so it's kept once for both.
  const report = await cachedReport(dir, id, usualChoice(DASHBOARD_DAYS), now);
  return report?.dashboard ?? null;
}

/** The figures for the usual period to the newest check with counted answers. */
export async function latestPeriod(dir: string, now = new Date()): Promise<PeriodFigures | null> {
  const dashboard = await latestReport(dir, now);
  return dashboard ? periodFigures(dashboard) : null;
}

/** The lead figure at each check on the report's line (at most the last twelve), as rates. */
export function trendOf(d: Dashboard) {
  const figure = d.figures.find((item) => item.key === "visibility");
  if (!figure) return [];
  return d.series.days
    .map((day, index) => ({ day, rate: figure.trend[index] ?? null }))
    .filter((point): point is { day: string; rate: number } => typeof point.rate === "number")
    .slice(-12);
}

/** The three brands named most besides the brand itself, over the period. */
export function rivalsOf(d: Dashboard) {
  return d.brands
    .filter((brand) => !brand.you && brand.visibility.of > 0 && brand.visibility.n > 0)
    .sort((a, b) => b.visibility.n / b.visibility.of - a.visibility.n / a.visibility.of)
    .slice(0, 3)
    .map((brand) => ({ name: brand.name, rate: brand.visibility.n / brand.visibility.of }));
}

/* ---------- Emails after a check ---------- */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'" };
/** The kit's HTML sentence as plain text (the email escapes it again). */
export const plainText = (html: string) =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, name: string) => ENTITIES[name])
    .replace(/\s+/g, " ")
    .trim();

const dayWords = (day: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

type Recipient = { userId: string; email: string; summary: boolean; alerts: boolean; drafts: boolean; weekly: boolean };

/** The brand's client admins, with each one's choice (no row: all on). Read with the server's connection. */
export async function recipients(sql: Sql, organizationId: string): Promise<Recipient[]> {
  const rows = await withRetry(() => sql`
    select m.user_id, u.email, coalesce(e.summary, true) as summary, coalesce(e.alerts, true) as alerts, coalesce(e.drafts, true) as drafts,
           coalesce(e.weekly, true) as weekly
    from organization_members m
    join auth.users u on u.id = m.user_id
    left join report_emails e on e.organization_id = m.organization_id and e.user_id = m.user_id
    where m.organization_id = ${organizationId} and m.role = 'client_admin' and u.email is not null
    order by u.email`);
  return rows.map((row) => ({
    userId: row.user_id as string,
    email: row.email as string,
    summary: Boolean(row.summary),
    alerts: Boolean(row.alerts),
    drafts: Boolean(row.drafts),
    weekly: Boolean(row.weekly),
  }));
}

/* ---------- A draft ready for review ---------- */

export type DraftEmails = { sent: number; pieces: string[]; skipped: string | null };

/**
 * After a run: the drafts it wrote, or revised to answer comments, that
 * now wait for review, in one email to each of the brand's client admins
 * who takes them (up to three named, with a button to the first, or to
 * everything waiting). Once per run: the same drafts the same day are
 * never emailed twice. Client brands only.
 */
export async function sendDraftEmails(
  sql: Sql,
  organizationId: string,
  steps: { job: string; piece?: string; outcome: string }[],
  options: { now?: Date; send?: Sender } = {},
): Promise<DraftEmails> {
  const now = options.now ?? new Date();
  const written = [...new Set(steps.filter((step) => (step.job === "draft" || step.job === "improve" || step.job === "revise") && step.outcome === "done" && step.piece).map((step) => step.piece!))];
  if (!written.length) return { sent: 0, pieces: [], skipped: "no new draft" };
  if (!hasWorkspace(organizationId)) return { sent: 0, pieces: [], skipped: "no workspace" };
  const plan = loadPlan(workspaceDir(organizationId));
  const ready = written
    .map((id) => plan?.pieces.find((piece) => piece.id === id))
    .filter((piece): piece is NonNullable<typeof piece> => piece?.status === "review");
  if (!ready.length) return { sent: 0, pieces: [], skipped: "none waiting for review" };
  const [org] = await withRetry(() => sql`select name, slug, kind from organizations where id = ${organizationId}`);
  if (!org || org.kind !== "client") return { sent: 0, pieces: [], skipped: "not a client's brand" };
  const people = (await recipients(sql, organizationId)).filter((person) => person.drafts);
  if (!people.length) return { sent: 0, pieces: ready.map((piece) => piece.id), skipped: "no client admin takes them" };
  const revisedOnly = ready.every((piece) => steps.some((step) => step.job === "revise" && step.piece === piece.id && step.outcome === "done"));
  const one = ready.length === 1;
  // All of them changes to pages the site has: said as that, since those pages are live.
  const improves = ready.every((piece) => piece.kind === "refresh");
  const mixed = !improves && ready.some((piece) => piece.kind === "refresh");
  const what = improves ? "improvement" : "draft";
  const newOne = improves ? "an improvement to a page" : "a new draft";
  const named = ready.slice(0, 3).map((piece) => `“${piece.title}”`);
  const more = ready.length - named.length;
  const link = siteLink(one ? `/portal/${org.slug}/content/${ready[0].id}` : `/portal/${org.slug}/content?tab=review`);
  const day = now.toISOString().slice(0, 10);
  const which = ready.map((piece) => piece.id).sort().join(",");
  let sent = 0;
  for (const person of people) {
    const result = await sendLogged(
      sql,
      {
        kind: "draft_ready",
        dedupeKey: `draft_ready:${organizationId}:${day}:${which}:${person.email.toLowerCase()}`.slice(0, 480),
        organizationId,
        email: {
          to: person.email,
          subject: one ? `${org.name}: ${revisedOnly ? `your revised ${what}` : newOne} is ready for you` : `${org.name}: ${ready.length} ${what}s are ready for you`,
          heading: one ? (revisedOnly ? `Your revised ${what} is ready` : `${newOne[0].toUpperCase()}${newOne.slice(1)} is ready for you`) : `${ready.length} ${what}s are ready for you`,
          paragraphs: [
            one
              ? `${named[0]} ${revisedOnly ? "answers your comments and" : ""} passed our editor's check.`.replace(/\s+/g, " ")
              : `${named.join(", ")}${more ? ` and ${more} more` : ""} passed our editor's check.`,
            improves
              ? "See the page as it is beside the page as it would be, and why. Then approve it, ask for changes or skip it: the page on your site stays as it is until you approve."
              : `Read it, then approve it or ask for changes. Nothing goes to your site until you approve it, and then only as a draft${mixed ? " (or, for a page you already have, as a change to it)" : ""}.`,
          ],
          button: { label: one ? (improves ? "See the change" : "Read the draft") : improves ? "See the changes" : "Read the drafts", url: link },
          footer: `You get this as an admin of ${org.name} on ${instance.name}. Choose your emails in Settings → Notifications: ${siteLink(`/portal/${org.slug}/settings/notifications`)}`,
        },
      },
      options.send,
    );
    if (result.status === "sent") sent++;
  }
  return { sent, pieces: ready.map((piece) => piece.id), skipped: null };
}

/* ---------- The trial's two notes ---------- */

export type TrialNotes = { sent: number; note: "written" | "ending" | null; skipped: string | null };

const TRIAL_NOTE_DAYS = 3;
const noteDay = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

/**
 * The free trial's notes, to the brand's client admins, each once: when
 * its last article is written, and three days before its days are up
 * (if its articles aren't all written by then). After every run, and
 * from the daily job for trials that didn't run. Client brands only;
 * these aren't a choice in Settings → Notifications, as they're about
 * the account.
 */
export async function sendTrialNotes(sql: Sql, organizationId: string, options: { now?: Date; send?: Sender } = {}): Promise<TrialNotes> {
  const now = options.now ?? new Date();
  const [row] = await withRetry(() => sql`
    select o.name, o.slug, o.kind, w.plan, w.trial_started_at, w.trial_written_before
    from organizations o join workspaces w on w.organization_id = o.id
    where o.id = ${organizationId}`);
  if (!row || row.kind !== "client" || row.plan !== "trial" || !row.trial_started_at) return { sent: 0, note: null, skipped: "not on a started trial" };
  if (!hasWorkspace(organizationId)) return { sent: 0, note: null, skipped: "no workspace" };
  const state = trialState(workspaceDir(organizationId), new Date(row.trial_started_at), now, row.trial_written_before ?? 0);
  const note: TrialNotes["note"] =
    state.written >= state.articles ? "written" : !state.over && state.endsAt && state.endsAt.getTime() - now.getTime() <= TRIAL_NOTE_DAYS * 86_400_000 ? "ending" : null;
  if (!note) return { sent: 0, note: null, skipped: "nothing to say yet" };
  const people = await recipients(sql, organizationId);
  if (!people.length) return { sent: 0, note, skipped: "no client admin" };
  const plans = siteLink(`/portal/${row.slug}/settings/billing`);
  const email =
    note === "written"
      ? {
          subject: `${row.name}: your trial's ${state.articles} articles are written`,
          heading: `Your ${state.articles} articles are written`,
          paragraphs: [
            `Your free trial has written its ${state.articles} articles for ${row.name}. Read them, approve the ones you like, and they go to your site as drafts.`,
            "To keep new articles coming and your buyer questions checked, choose a plan. Everything the trial made stays here either way, and nothing is charged unless you choose one.",
          ],
          button: { label: "Choose a plan", url: plans },
        }
      : {
          subject: `${row.name}: your free trial ends in ${TRIAL_NOTE_DAYS} days`,
          heading: `Your free trial ends ${noteDay.format(state.endsAt!)}`,
          paragraphs: [
            `So far it has written ${state.written} of its ${state.articles} articles for ${row.name}.`,
            "Choose a plan to carry on: your questions, checks and drafts carry over as they are. Nothing is charged unless you choose one, and everything the trial made stays here either way.",
          ],
          button: { label: "Choose a plan", url: plans },
        };
  let sent = 0;
  for (const person of people) {
    const result = await sendLogged(
      sql,
      {
        kind: "trial_note",
        dedupeKey: `trial_note:${note}:${organizationId}:${person.email.toLowerCase()}`.slice(0, 480),
        organizationId,
        email: { to: person.email, ...email, footer: `You get this as an admin of ${row.name} on ${instance.name}'s free trial.` },
      },
      options.send,
    );
    if (result.status === "sent") sent++;
  }
  return { sent, note, skipped: null };
}

/** The summary as paragraphs: the headline, the figures, what's new, and three things to do. */
export function summaryParagraphs(d: Dashboard) {
  const figures = d.figures
    .filter((figure) => figure.value && figure.number !== null)
    .map((figure) => `${figure.label}: ${figure.value}${figure.before ? ` (before: ${figure.before})` : ""}`);
  return {
    headline: plainText(d.headline),
    figures: figures.join(" · "),
    alerts: d.alerts.map((alert) => `${alert.title}. ${alert.detail}${alert.causes.length ? ` Alongside it: ${alert.causes.join("; ")}.` : ""}`),
    todo: d.todo.slice(0, 3).map((item, index) => `${index + 1}. ${item.title}. ${item.evidence}`),
  };
}

export type CheckEmails = { summaries: number; alerts: number; skipped: string | null };

/**
 * The emails after a finished check: the summary to each client admin who
 * hasn't turned it off (once per check), else the alerts alone, when
 * there are any (once a day at most).
 */
export async function sendCheckEmails(
  sql: Sql,
  organizationId: string,
  checkId: string,
  options: { now?: Date; send?: Sender; days?: number } = {},
): Promise<CheckEmails> {
  const now = options.now ?? new Date();
  if (!hasWorkspace(organizationId)) return { summaries: 0, alerts: 0, skipped: "no workspace" };
  const [org] = await withRetry(() => sql`select name, slug, kind from organizations where id = ${organizationId}`);
  if (!org || org.kind !== "client") return { summaries: 0, alerts: 0, skipped: "not a client's brand" };
  const people = await recipients(sql, organizationId);
  if (!people.length) return { summaries: 0, alerts: 0, skipped: "no client admin" };
  const store = new FileCheckStore(workspaceDir(organizationId));
  const view = await loadView(store, checkId, now, { commands: false, ...(options.days ? { days: options.days } : {}) });
  if (!view || !view.report.totals.answers) return { summaries: 0, alerts: 0, skipped: "no counted answers" };
  const d = view.dashboard;
  const text = summaryParagraphs(d);
  const report = siteLink(`/portal/${org.slug}/visibility?check=${encodeURIComponent(checkId)}`);
  const footer = `You get this as an admin of ${org.name} on ${instance.name}. Choose your emails in Settings → Notifications: ${siteLink(`/portal/${org.slug}/settings/notifications`)}`;
  const day = now.toISOString().slice(0, 10);
  const out: CheckEmails = { summaries: 0, alerts: 0, skipped: null };
  for (const person of people) {
    if (person.summary) {
      const sent = await sendLogged(
        sql,
        {
          kind: "report_summary",
          dedupeKey: `report_summary:${organizationId}:${checkId}:${person.email.toLowerCase()}`,
          organizationId,
          email: {
            to: person.email,
            subject: `${org.name}: what AI said, ${d.period.days} days to ${dayWords(d.period.end)}`,
            heading: `What AI said about ${org.name}`,
            paragraphs: [
              text.headline,
              text.figures,
              ...(text.alerts.length ? [`New since the check before: ${text.alerts.join(" ")}`] : []),
              ...(text.todo.length ? ["What to do next:", ...text.todo] : []),
            ].filter(Boolean),
            button: { label: "Open Visibility", url: report },
            footer,
          },
        },
        options.send,
      );
      if (sent.status === "sent") out.summaries++;
    } else if (person.alerts && d.alerts.length) {
      const sent = await sendLogged(
        sql,
        {
          kind: "report_alerts",
          dedupeKey: `report_alerts:${organizationId}:${day}:${person.email.toLowerCase()}`,
          organizationId,
          email: {
            to: person.email,
            subject: `${org.name}: ${d.alerts.length === 1 ? d.alerts[0].title : `${d.alerts.length} things changed in what AI says`}`,
            heading: `Something changed in what AI says about ${org.name}`,
            paragraphs: text.alerts,
            button: { label: "Open Visibility", url: report },
            footer,
          },
        },
        options.send,
      );
      if (sent.status === "sent") out.alerts++;
    }
  }
  return out;
}

/* ---------- Each person's choice of emails ---------- */

/** A person's emails for a brand: the summary and the alerts after a check, a new draft ready for them, and their week. */
export type EmailChoice = { summary: boolean; alerts: boolean; drafts: boolean; weekly: boolean };

/** The signed-in person's choice for the brand (asked as them: they read only their own row). */
export async function emailChoice(sql: Sql, organizationId: string): Promise<EmailChoice> {
  const [row] = await sql`select summary, alerts, drafts, weekly from report_emails where organization_id = ${organizationId} and user_id = (select auth.uid())`;
  return { summary: row ? Boolean(row.summary) : true, alerts: row ? Boolean(row.alerts) : true, drafts: row ? Boolean(row.drafts) : true, weekly: row ? Boolean(row.weekly) : true };
}

/** Whether the signed-in person is one of the brand's client admins (asked as them: they read their own memberships). */
export async function isClientAdmin(sql: Sql, organizationId: string) {
  const [row] = await sql`select 1 from organization_members where organization_id = ${organizationId} and user_id = (select auth.uid()) and role = 'client_admin'`;
  return Boolean(row);
}

/** Saves a person's choice (the server writes, after the action checked who they are). */
export async function saveEmailChoice(sql: Sql, organizationId: string, userId: string, choice: EmailChoice, now = new Date()) {
  await withRetry(() => sql`
    insert into report_emails (organization_id, user_id, summary, alerts, drafts, weekly, updated_at)
    values (${organizationId}, ${userId}, ${choice.summary}, ${choice.alerts}, ${choice.drafts}, ${choice.weekly}, ${now})
    on conflict (organization_id, user_id) do update
      set summary = excluded.summary, alerts = excluded.alerts, drafts = excluded.drafts, weekly = excluded.weekly, updated_at = excluded.updated_at`);
}

/* ---------- Shared links ---------- */

export type SharedLink = { token: string; checkId: string; choice: ReportChoice; createdAt: Date; expiresAt: Date; withdrawnAt: Date | null };

export const shareUrl = (token: string) => siteLink(`/share/${token}`);

/** The brand's shared links, newest first (asked as the user: client admins and managers only). */
export async function listShares(sql: Sql, organizationId: string, limit = 10): Promise<SharedLink[]> {
  const rows = await sql`
    select token, check_id, view, created_at, expires_at, withdrawn_at from shared_reports
    where organization_id = ${organizationId} order by created_at desc limit ${limit}`;
  return rows.map((row) => ({
    token: row.token as string,
    checkId: row.check_id as string,
    // An older link has no way of asking, country or language: the usual ones.
    choice: { ...usualChoice(DASHBOARD_DAYS), ...(row.view as Partial<ReportChoice>) },
    createdAt: new Date(row.created_at),
    expiresAt: new Date(row.expires_at),
    withdrawnAt: row.withdrawn_at ? new Date(row.withdrawn_at) : null,
  }));
}

export class ShareRefused extends Error {}

/** A link to one report (a check, as chosen): made by the server after the action's check. */
export async function createShare(
  sql: Sql,
  organizationId: string,
  checkId: string,
  asked: AskedChoice,
  limits: Pick<Limits, "reportDays">,
  userId: string,
  now = new Date(),
) {
  if (!hasWorkspace(organizationId) || !CHECK_ID.test(checkId)) throw new ShareRefused("There's no such check.");
  const dir = workspaceDir(organizationId);
  const store = new FileCheckStore(dir);
  if (!(await store.listChecks()).includes(checkId)) throw new ShareRefused("There's no such check.");
  const run = await store.loadCheck(checkId);
  if (!run) throw new ShareRefused("There's no such check.");
  const { choice, report } = await chosenReport(dir, run, limits.reportDays, asked, now, { menu: false });
  if (!report?.answers) throw new ShareRefused("This check has no counted answers yet, so there's nothing to share.");
  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(now.getTime() + SHARE_DAYS * DAY_MS);
  await withRetry(() => sql`
    insert into shared_reports (token, organization_id, check_id, view, created_by, created_at, expires_at)
    values (${token}, ${organizationId}, ${checkId}, ${sql.json(choice as never)}, ${userId}, ${now}, ${expiresAt})`);
  return { token, url: shareUrl(token), expiresAt, choice };
}

/** Ends a link at once. Only the brand's own links: another brand's token changes nothing. */
export async function withdrawShare(sql: Sql, organizationId: string, token: string, userId: string, now = new Date()) {
  if (!TOKEN.test(token)) return false;
  const rows = await withRetry(() => sql`
    update shared_reports set withdrawn_at = ${now}, withdrawn_by = ${userId}
    where token = ${token} and organization_id = ${organizationId} and withdrawn_at is null
    returning token`);
  return rows.length > 0;
}

export type SharedPage = { status: "ok"; html: string; name: string } | { status: "gone" } | null;

/**
 * The page behind a link: the report it was made for, drawn now (so a
 * plan's shorter period still applies), or "gone" once withdrawn or past
 * its 30 days. Null when there's no such link. Read with the server's
 * connection: the token alone decides, through this row.
 */
export async function loadShared(sql: Sql, token: string, now = new Date()): Promise<SharedPage> {
  if (!TOKEN.test(token)) return null;
  const [link] = await withRetry(() => sql`
    select s.organization_id, s.check_id, s.view, s.expires_at, s.withdrawn_at, o.name, w.plan
    from shared_reports s join organizations o on o.id = s.organization_id left join workspaces w on w.organization_id = s.organization_id
    where s.token = ${token}`);
  if (!link) return null;
  if (link.withdrawn_at || new Date(link.expires_at).getTime() <= now.getTime()) return { status: "gone" };
  if (!hasWorkspace(link.organization_id)) return { status: "gone" };
  const dir = workspaceDir(link.organization_id);
  const store = new FileCheckStore(dir);
  if (!(await store.listChecks()).includes(link.check_id)) return { status: "gone" };
  const run = await store.loadCheck(link.check_id);
  if (!run) return { status: "gone" };
  const limits = await limitsFor(sql, link.organization_id, (link.plan as PlanKey | null) ?? "free_check", now);
  const { report } = await chosenReport(dir, run, limits.reportDays, (link.view as AskedChoice) ?? {}, now, { menu: false });
  return report?.answers ? { status: "ok", html: dashboardHtml(report.dashboard, null), name: link.name as string } : { status: "gone" };
}

/* ---------- Reading older answers again, once ---------- */

const EMPTY: CheckRecords = { calls: [], answers: [], extractions: [], failures: [], damaged: 0 };

export type Reread = { outcome: "done" | "nothing" | "skipped" | "partly"; detail: string; spentUsd: number };

/** Whether the kit has a price for a reading model (a check read by one it doesn't know is read again with the kit's default). */
function priced(model: string) {
  try {
    extractionUsd(model, "worst");
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads a brand's older answers again with the kit's reading (tone and
 * the points made), once per brand, within the month's cap
 * and what is left of this run's. A run that stops at a cap carries on
 * in the next; when every answer has the reading, it is marked done.
 */
export async function rereadOnce(
  sql: Sql,
  organizationId: string,
  dir: string,
  caps: Limits["caps"],
  options: { now?: Date; spentUsd?: number; log?: (line: string) => void; extract?: Parameters<typeof reparse>[2]["extract"] } = {},
): Promise<Reread> {
  const now = options.now ?? new Date();
  const [row] = await withRetry(() => sql`select reread_at from workspaces where organization_id = ${organizationId}`);
  if (!row || row.reread_at) return { outcome: "skipped", detail: "already read again", spentUsd: 0 };
  const store = new FileCheckStore(dir);
  const jobs: ReparseJob[] = [];
  const all: CheckRecords[] = [];
  const models = new Set<string>();
  for (const id of await store.listChecks()) {
    const records = await store.records(id);
    all.push(records);
    const run = await store.loadCheck(id);
    if (!run || run.status === "running") continue;
    const found = reparseJobs(run, records);
    if (found.length) models.add(run.extractModel || DEFAULT_EXTRACT_MODEL);
    jobs.push(...found);
  }
  // Each check is read again with its own model, as the kit does; if any has no price on file, all are read with the kit's default.
  const readWith = [...models].every(priced) ? undefined : DEFAULT_EXTRACT_MODEL;
  const used = readWith ? [readWith] : [...models];
  if (!jobs.length) {
    await withRetry(() => sql`update workspaces set reread_at = ${now} where organization_id = ${organizationId}`);
    return { outcome: "nothing", detail: "every answer has the reading already", spentUsd: 0 };
  }
  if (!options.extract && !used.every((name) => extractRoute(name))) return { outcome: "skipped", detail: "no key for the reading", spentUsd: 0 };
  const left = Math.max(0, caps.perRunUsd - (options.spentUsd ?? 0));
  const budget = allowance({ caps: { perRunUsd: left, perMonthUsd: caps.perMonthUsd }, check: EMPTY, all, now, otherMonthUsd: loggedSpend(dir, monthStart(now)) });
  if (budget.usd < Math.max(0, ...used.map((name) => extractionUsd(name, "worst")))) return { outcome: "skipped", detail: `waits for budget (${jobs.length} answers to read)`, spentUsd: 0 };
  const result = await reparse(store, jobs, { budgetUsd: budget.usd, brands: brandsFromWorkspace(loadWorkspace(dir)), log: options.log, ...(readWith ? { model: readWith } : {}), ...(options.extract ? { extract: options.extract } : {}), now: () => now });
  appendLog(dir, { command: "reparse", checks: "all", read: result.read, failed: result.failed, spentUsd: Number(result.spentUsd.toFixed(4)) }, now);
  if (!result.left && !result.failed) {
    await withRetry(() => sql`update workspaces set reread_at = ${now} where organization_id = ${organizationId}`);
    return { outcome: "done", detail: `${result.read} answers read again`, spentUsd: result.spentUsd };
  }
  return { outcome: "partly", detail: `${result.read} read, ${result.left + result.failed} left for the next run`, spentUsd: result.spentUsd };
}
