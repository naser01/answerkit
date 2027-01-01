import fs from "node:fs";
import { matchKey } from "../audit/order.ts";
import { allPublished, recheckStatus, resultOf, type PublishRecord } from "../publishing/publish.ts";
import { modeOf } from "../surfaces.ts";
import { NOT_NOW_DAYS, skipHolds, type SkippedTopic } from "../tracking/decisions.ts";
import { CHECK_FILES, FileCheckStore } from "../tracking/file-store.ts";
import { countedRows, isOwnDomain, questionsChange, rateChange, reportMode, seriesOf, type Rate, type Report } from "../tracking/report.ts";
import type { SearchConsoleData, SearchPeriod } from "../tracking/search-console.ts";
import { localDay } from "../tracking/run.ts";
import { improvementInfo, type ImprovementKind } from "../writing/improve.ts";
import { nameKey } from "../tracking/mentions.ts";
import { GAP_THRESHOLD } from "./gaps.ts";
import type { PieceCandidate, Piece, PlanRule } from "./plan.ts";

/* ---------------------------------------------------------------
   Results decide what's improved. Every page the plan has worked on has
   a history: what went live on it and when, its questions before and at
   the re-check that judges it, and its Google clicks around it. Plain
   rules read that history:

     no clear change, or a fall, at four weeks   an improvement
     the same again after an improvement         a different angle: another
                                                 format, or a page beside it
     three rounds without a clear rise           stop, and say so
     it moved up                                 leave it; one or two pages
                                                 around it that link to it
     AI stopped citing it                        an improvement

   and what holds every other reason to change a page: it changed less
   than four weeks ago, a change to it is already on its way, the owner
   left it alone or just said no. The searches' own rules are in gaps.ts.
   --------------------------------------------------------------- */

/** A page isn't changed again sooner than this after it went live: its re-checks need the time. */
export const WAIT_DAYS = 28;
/** The re-check that judges a change: the first is too early to call. */
export const JUDGED_AT = 4;
/** Rounds of work on a page without a clear rise, then it's left as it is. */
export const MOST_ROUNDS = 3;
/** A page that moved up is left alone this long after the change that did it. */
const SETTLED_DAYS = 84;
/** Pages proposed around one that moved up. */
const MOST_AROUND = 2;

const DAY = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

export type ClickWindow = { start: string; end: string; clicks: number; impressions: number };
/** One thing that went live on a page: the page itself, or a change to it. */
export type PageChange = {
  piece: string;
  title: string;
  /** "new": the page was written; otherwise how it was changed ("change" when an agent did, from the page's source). */
  kind: "new" | "change" | ImprovementKind;
  url: string;
  date: string;
  /** What changed and why, as the owner was told. */
  changes: string[];
  /** Its questions before it and at the last re-check that compared them. Null: no check asked them, or not yet. */
  answers: { weeks: number; before: Rate; after: Rate; change: number; clear: boolean } | null;
  /** When the next re-check is due, if one is left. */
  recheck: string | null;
  /** Google clicks in the 28 days before it and the first 28 after, where Search Console says. */
  clicks: { before: ClickWindow; after: ClickWindow | null } | null;
};

/** What was done to a page, in a few words. */
export const CHANGE_WORDS: Record<PageChange["kind"], string> = { new: "the page went live", change: "the page was changed", title: "a new title and description", summary: "a summary at the top", rewrite: "the page was rewritten", back: "put back as it was" };

export type PageState = "waiting" | "up" | "holding" | "no-change" | "down" | "not-measured" | "stopped" | "left-alone";
export type PageHistory = {
  /** Where its latest change is live. */
  url: string;
  title: string;
  /** The piece the work on it started with. */
  root: string;
  /** Every address of it: the page, and a page written beside it. */
  pages: string[];
  state: PageState;
  /** What happens next with it and why, in words. */
  next: string;
  /** Changes since the last clear rise. */
  rounds: number;
  /** Oldest first. */
  changes: PageChange[];
};

const share = (rate: Rate) => `${rate.named} of ${rate.answers}`;
/** "named in 2 of 12 answers before it and 3 of 12 at its 4-week re-check". */
export const answersLine = (answers: NonNullable<PageChange["answers"]>) => `named in ${share(answers.before)} answers before it and ${share(answers.after)} at its ${answers.weeks}-week re-check`;

/** A change's questions before and after, at the last re-check that could compare them. */
function measured(record: PublishRecord): PageChange["answers"] {
  for (const recheck of [...record.rechecks].reverse()) {
    if (!recheck.check || !recheck.results) continue;
    const sides = (record.baseline ?? []).flatMap((before) => {
      const after = recheck.changed?.includes(before.question) ? undefined : resultOf(recheck.results, before);
      return before.total && after?.total ? [{ id: before.questionId ?? before.question, before: { named: before.named ?? 0, answers: before.total }, now: { named: after.named, answers: after.total } }] : [];
    });
    if (!sides.length) continue;
    const add = (side: "before" | "now") => sides.reduce((sum, item) => ({ named: sum.named + item[side].named, answers: sum.answers + item[side].answers }), { named: 0, answers: 0 });
    const moved = questionsChange(sides);
    return { weeks: recheck.weeks, before: add("before"), after: add("now"), change: Math.round(moved.change), clear: moved.clear };
  }
  return null;
}

/** The Search Console periods on file, each once. */
function searchPeriodsOnFile(data: SearchConsoleData[]): SearchPeriod[] {
  const seen = new Map<string, SearchPeriod>();
  for (const item of data) for (const period of [{ range: item.range, pages: item.pages }, ...(item.earlier ?? [])]) if (!seen.has(period.range.end)) seen.set(period.range.end, period);
  return [...seen.values()].sort((a, b) => a.range.end.localeCompare(b.range.end));
}

function clicksAround(periods: SearchPeriod[], url: string, date: string): PageChange["clicks"] {
  const key = matchKey(url);
  const window = (period: SearchPeriod | undefined): ClickWindow | null => {
    if (!period) return null;
    const rows = period.pages.filter((row) => matchKey(row.key) === key);
    return rows.length ? { ...period.range, clicks: rows.reduce((sum, row) => sum + row.clicks, 0), impressions: rows.reduce((sum, row) => sum + row.impressions, 0) } : null;
  };
  const before = window(periods.filter((period) => period.range.end < date && daysBetween(period.range.end, date) <= 31).at(-1));
  const after = window(periods.find((period) => period.range.start >= date));
  return before ? { before, after } : null;
}

const rootOf = (piece: Piece) => {
  const { improves } = piece.evidence as { improves?: unknown };
  return typeof improves === "string" ? improves : null;
};

/** The history of every page the plan has put something live on, newest change first. */
export function pageHistories(workspace: string, pieces: Piece[], options: { now: Date; search?: SearchConsoleData[]; leaveAlone?: string[] }): PageHistory[] {
  const today = localDay(options.now);
  const periods = searchPeriodsOnFile(options.search ?? []);
  const alone = new Set((options.leaveAlone ?? []).map(matchKey));
  const live = allPublished(workspace)
    .flatMap((record) => {
      const piece = pieces.find((item) => item.id === record.piece);
      return record.live && piece && piece.kind !== "placement" ? [{ record, piece, url: record.live.url, date: record.live.date }] : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.piece.addedAt.localeCompare(b.piece.addedAt));

  const groups: { root: string; keys: Set<string>; items: typeof live }[] = [];
  for (const item of live) {
    const key = matchKey(item.url);
    const root = rootOf(item.piece);
    const group = groups.find((one) => one.keys.has(key) || (root !== null && one.items.some((other) => other.piece.id === root)));
    if (group) {
      group.items.push(item);
      group.keys.add(key);
    } else groups.push({ root: item.piece.id, keys: new Set([key]), items: [item] });
  }

  return groups
    .map(({ root, keys, items }) => {
      const changes = items.map(({ record, piece, url, date }): PageChange => {
        const info = improvementInfo(workspace, piece.id);
        return {
          piece: piece.id,
          title: piece.title,
          kind: piece.kind === "new_page" ? "new" : (info?.kind ?? "change"),
          url,
          date,
          changes: info?.changes ?? [],
          answers: measured(record),
          recheck: record.rechecks.find((recheck) => !recheck.check)?.due ?? null,
          clicks: clicksAround(periods, url, date),
        };
      });
      const url = changes.at(-1)!.url;
      const history = { url, title: items[0].piece.title, root, pages: [...keys], rounds: 0, changes };
      return { ...history, ...judge(history, [...keys].some((key) => alone.has(key)), today) };
    })
    .sort((a, b) => b.changes.at(-1)!.date.localeCompare(a.changes.at(-1)!.date));
}

const rose = (change: PageChange) => Boolean(change.answers?.clear && change.answers.change > 0 && change.answers.weeks >= JUDGED_AT);

export const LEFT_ALONE = "You said to leave it alone: nothing is proposed for it.";

/** Where a page stands: what its last change did, and what that means for it. */
function judge(history: { changes: PageChange[] }, leftAlone: boolean, today: string): Pick<PageHistory, "state" | "next" | "rounds"> {
  const { changes } = history;
  const last = changes.at(-1)!;
  // Putting a page back isn't a try at making it better.
  const tries = changes.filter((change) => change.kind !== "back");
  const rounds = tries.length - (tries.findLastIndex(rose) + 1);
  const at = (state: PageState, next: string) => ({ state, next, rounds });
  if (leftAlone) return at("left-alone", LEFT_ALONE);
  const judged = last.answers && last.answers.weeks >= JUDGED_AT ? last.answers : null;
  if (judged && rose(last)) return at("up", `It moved up, ${answersLine(judged)}: it's left as it is.`);
  if (!judged && daysBetween(last.date, today) < WAIT_DAYS) return at("waiting", `It changed on ${last.date}: nothing more is proposed for it until ${addDays(last.date, WAIT_DAYS)}, when its four-week re-check is due.`);
  const words = judged ? `${judged.clear ? "named less often" : "no clear change"}: ${answersLine(judged)}` : "";
  if (rounds >= MOST_ROUNDS) return at("stopped", `It didn't work. ${rounds} rounds of work on it and no clear rise${words ? ` (the last: ${words})` : ""}, so we stopped changing it: more of the same is unlikely to help, and the time goes to other pages.`);
  if (judged) {
    if (judged.clear) return at("down", `${words[0].toUpperCase()}${words.slice(1)}. An improvement is proposed.`);
    if (judged.after.named / judged.after.answers >= GAP_THRESHOLD) return at("holding", `No clear change, and already ${answersLine(judged)}: it's left as it is.`);
    return at("no-change", `${words[0].toUpperCase()}${words.slice(1)}. ${rounds > 1 ? "A different angle" : "An improvement"} is proposed.`);
  }
  if (last.recheck && last.recheck <= today) return at("waiting", `Its re-check was due ${last.recheck} and runs with the next check that asks its questions.`);
  return at("not-measured", "No check asks the questions it answers, so what it did can only be seen in its visits.");
}

/* ---------- Citations lost ---------- */

export type LostCitations = { url: string; before: Rate; now: Rate; questions: { id: string; text: string }[]; days: { now: string; before: string } };

/**
 * Pages of the site AI cited in the 28 days before the last 28 and no
 * longer does: counted over the questions whose answers cited the page,
 * asked of the same assistants in both periods, and only when at least
 * half of its citations are gone and the fall is clear of chance.
 */
export async function lostCitations(workspace: string, report: Report | null): Promise<LostCitations[]> {
  if (!report) return [];
  const store = new FileCheckStore(workspace);
  const mode = reportMode(report);
  const own = report.brand.domains;
  const end = Date.parse(report.check.createdAt);
  type Cell = { side: "now" | "before"; ask: string; question: { id: string; text: string }; cited: Map<string, string> };
  const cells: Cell[] = [];
  for (const id of await store.listChecks()) {
    const run = await store.loadCheck(id);
    if (!run) continue;
    const age = (end - Date.parse(run.createdAt)) / DAY;
    if (age < 0 || age >= 2 * WAIT_DAYS) continue;
    for (const { answer, question } of countedRows(run, await store.light(id))) {
      if (modeOf(answer.surface) !== mode) continue;
      const series = seriesOf({ market: run.market ?? undefined }, question);
      const cited = new Map<string, string>();
      for (const citation of answer.citations ?? []) if (isOwnDomain(citation.domain, own)) cited.set(matchKey(citation.url), citation.url);
      cells.push({ side: age < WAIT_DAYS ? "now" : "before", ask: `${series} ${answer.surface}`, question: { id: question.id, text: question.text }, cited });
    }
  }
  const asked = (side: Cell["side"]) => new Set(cells.filter((cell) => cell.side === side).map((cell) => cell.ask));
  const [nowAsked, beforeAsked] = [asked("now"), asked("before")];
  const both = cells.filter((cell) => nowAsked.has(cell.ask) && beforeAsked.has(cell.ask));
  const pages = new Map<string, string>();
  for (const cell of both) if (cell.side === "before") for (const [key, url] of cell.cited) pages.set(key, url);
  const day = (age: number) => new Date(end - age * DAY).toISOString().slice(0, 10);
  const out: LostCitations[] = [];
  for (const [key, url] of pages) {
    const questions = new Map(both.filter((cell) => cell.side === "before" && cell.cited.has(key)).map((cell) => [cell.question.id, cell.question]));
    const rate = (side: Cell["side"]): Rate => {
      const counted = both.filter((cell) => cell.side === side && questions.has(cell.question.id));
      return { named: counted.filter((cell) => cell.cited.has(key)).length, answers: counted.length };
    };
    const [now, before] = [rate("now"), rate("before")];
    if (before.named < 3 || !now.answers || now.named / now.answers > (before.named / before.answers) / 2) continue;
    const moved = rateChange(now, before);
    if (!moved.clear || moved.change >= 0) continue;
    out.push({ url, now, before, questions: [...questions.values()], days: { now: day(0), before: day(WAIT_DAYS) } });
  }
  return out.sort((a, b) => b.before.named - b.now.named - (a.before.named - a.now.named));
}

/* ---------- What the results ask for ---------- */

export type ResultsInput = {
  histories: PageHistory[];
  lost: LostCitations[];
  /** The brand, and who buys from it, for the pages around one that moved up. */
  brand: string;
  audience: string;
  /** Who AI recommends instead, the most first: over the page's questions, then overall. */
  rivals: { questions: string[]; name: string; answers: number }[];
};

/** Another format for the same question, by format: what a page is rewritten as when the first one didn't work. */
const OTHER_FORMAT: [RegExp, string][] = [
  [/best for/i, "Comparison page"],
  [/alternative|comparison/i, '"Best for" guide'],
  [/pricing/i, "Worked example"],
  [/how-to|worked example/i, "Checklist"],
  [/answer page|checklist|landing|glossary/i, "FAQ hub"],
];
export const otherFormat = (format: string) => OTHER_FORMAT.find(([pattern]) => pattern.test(format))?.[1] ?? "Answer page";

const isOpen = (piece: Piece) => piece.status !== "published" && piece.status !== "dismissed";
const plainTitle = (title: string) => title.replace(/^Improve “(.*)”$/, "$1");
/** Who buys, in a few words: the first clause of the profile's audience. */
function buyers(audience: string) {
  const first = audience.split(/[.;:,(\n]| (?:who|that|which|looking|with) /)[0].replace(/\s+/g, " ").trim();
  return first.length >= 3 && first.length <= 70 ? first : null;
}
const inSentence = (text: string) => (/^\p{Lu}\p{Ll}/u.test(text) ? text[0].toLowerCase() + text.slice(1) : text);

/** The pieces the results ask for, each with its rule and its figures. Pure: everything it needs is given. */
export function resultCandidates(input: ResultsInput, old: Piece[]): PieceCandidate[] {
  const out: PieceCandidate[] = [];
  const byId = new Map(old.map((piece) => [piece.id, piece]));
  for (const history of input.histories) {
    const root = byId.get(history.root);
    const last = history.changes.at(-1)!;
    const judged = last.answers;
    if (!root || !judged) continue;
    const base = root.fingerprint.replace(/ \(round \d+\)$/, "");
    const family = old.filter((piece) => piece.id === root.id || rootOf(piece) === root.id || history.changes.some((change) => change.piece === piece.id));
    const from = { before: judged.before, after: judged.after, weeks: judged.weeks, since: last.date };

    if (history.state === "no-change" || history.state === "down") {
      // A round not live yet keeps its number, so the evidence updates it (and one the owner skipped stays skipped); else the next one.
      const number = (piece: Piece) => Number(piece.fingerprint.match(/ \(round (\d+)\)$/)?.[1] ?? 1);
      const latest = family.filter((piece) => piece.fingerprint.startsWith(base)).sort((a, b) => number(b) - number(a))[0] ?? root;
      const round = latest.status === "published" ? number(latest) + 1 : number(latest);
      // The work so far has been tried once as an improvement: the next takes another angle.
      const again = history.changes.filter((change) => change.kind !== "back").slice(-history.rounds).some((change) => change.kind !== "new");
      const ours = history.changes.some((change) => change.kind === "new" && matchKey(change.url) === matchKey(history.url));
      const beside = again && !ours;
      const topic = plainTitle(root.title);
      const current = [...history.changes].reverse().map((change) => byId.get(change.piece)?.format).find((format) => format && !/improvement|refresh|update/i.test(format)) ?? root.format;
      const format = again ? otherFormat(current) : root.format;
      const figures = `${judged.clear ? "Named less often" : "No clear change"}: ${answersLine(judged)}.`;
      const questions = last.kind === "new" || root.targetQuestions.length ? root.targetQuestions : (byId.get(last.piece)?.targetQuestions ?? []);
      out.push({
        fingerprint: `${base} (round ${round})`,
        kind: beside ? "new_page" : "refresh",
        source: "results",
        rule: beside ? "page-beside" : again ? "new-angle" : "recheck",
        title: beside ? `A page beside ${pathOf(history.url)}: ${questions[0]?.text ?? topic}` : again ? `Rework “${topic}” as ${article(format)}` : `Improve “${topic}”`,
        targetQuestions: questions,
        format,
        reason: beside
          ? `${figures} ${pathOf(history.url)} has been improved once already, so this answers the question on a page of its own that links to it.`
          : again
            ? `${figures} It has been improved once already, so this round takes a different angle: ${article(format)}.`
            : `${figures} The page went live on ${last.date}: it gets an improvement, from a fresh look at what it's missing.`,
        // A fall goes before no change; both with the week's stronger gaps.
        score: judged.clear ? 82 : 72,
        intent: root.intent,
        page: beside ? null : history.url,
        evidence: { improves: root.id, round, result: from, ...(again ? { angle: format } : {}), ...(beside ? { around: { piece: root.id, page: history.url, title: topic } } : {}) },
      });
    }

    if (history.state === "up") {
      const around = `around:${root.id}`;
      const subject = plainTitle(root.title);
      const link = { piece: root.id, page: history.url, title: subject };
      const why = `“${subject}” moved up: ${answersLine(judged)}.`;
      const ids = new Set(root.targetQuestions.map((question) => question.id));
      const rival = input.rivals.find((item) => item.questions.some((id) => ids.has(id)) && item.answers >= 2) ?? input.rivals.find((item) => item.answers >= 2);
      const made: PieceCandidate[] = [];
      if (rival && !/comparison|alternative/i.test(root.format)) {
        const title = `${input.brand} vs ${rival.name}: which is better?`;
        made.push({
          fingerprint: `${around}:comparison`, kind: "new_page", source: "results", rule: "around", title, targetQuestions: [{ id: null, text: title }], format: "Comparison page",
          reason: `${why} A comparison that links to it gives its readers the next step: AI recommends ${rival.name} in ${rival.answers} answers.`,
          score: 62, intent: "comparison", page: null, evidence: { around: link, result: from, competitors: [{ name: rival.name, answers: rival.answers }] },
        });
      }
      const who = buyers(input.audience);
      if (who && !/landing/i.test(root.format)) {
        const title = `${input.brand} for ${inSentence(who)}`;
        made.push({
          fingerprint: `${around}:landing`, kind: "new_page", source: "results", rule: "around", title, targetQuestions: [{ id: null, text: `Is ${input.brand} right for ${inSentence(who)}?` }], format: "Landing page",
          reason: `${why} A landing page that links to it turns its readers into buyers.`,
          score: 58, intent: null, page: null, evidence: { around: link, result: from },
        });
      }
      out.push(...made.slice(0, MOST_AROUND));
    }
  }
  for (const page of input.lost) {
    out.push({
      fingerprint: `cited:${page.url}`,
      kind: "refresh",
      source: "results",
      rule: "lost-citations",
      title: `Win back AI's citations of ${pathOf(page.url)}`,
      targetQuestions: page.questions.slice(0, 3),
      format: "Refresh",
      reason: `AI answers cited it in ${share(page.before)} answers in the 28 days to ${page.days.before}, and in ${share(page.now)} in the 28 days to ${page.days.now}, to the same questions.`,
      score: Math.min(84, 60 + 2 * (page.before.named - page.now.named)),
      intent: null,
      page: page.url,
      evidence: { cited: { before: page.before, now: page.now, days: page.days } },
    });
  }
  return out;
}

const article = (format: string) => `${/^(answer|faq|alternatives)/i.test(format) ? "an" : "a"} ${/^FAQ/.test(format) ? format : format[0].toLowerCase() + format.slice(1)}`;
export function pathOf(url: string) {
  try {
    const { pathname } = new URL(url);
    return pathname === "/" ? "your home page" : decodeURI(pathname).replace(/\/$/, "");
  } catch {
    return url;
  }
}

/* ---------- What holds a change back ---------- */

export type Held = { title: string; page: string | null; rule: "left-alone" | "changed-recently" | "on-its-way" | "moved-up" | "stopped" | "skipped" | "put-back"; why: string };
export type HoldInput = { histories: PageHistory[]; leaveAlone: string[]; today: string };

/** Falls, which a rise weeks ago doesn't excuse. */
const FALLS: (PlanRule | undefined)[] = ["losing-clicks", "lost-citations", "recheck", "new-angle", "page-beside"];
/** Something on the page is wrong, not merely weak: it's put right whenever it's found. */
const corrects = (item: PieceCandidate) => item.source === "fact" || ((item.evidence.audit as { findings?: { id: string }[] } | undefined)?.findings ?? []).some((finding) => finding.id === "price-differs");

/** Why a page isn't proposed for a change now; null when it may be. */
export function holdOn(item: PieceCandidate, old: Piece[], input: HoldInput): Held | null {
  const page = item.kind === "refresh" ? item.page : item.rule === "page-beside" ? (item.evidence.around as { page: string }).page : null;
  if (!page) return null;
  const key = matchKey(page);
  const held = (rule: Held["rule"], why: string): Held => ({ title: item.title, page, rule, why });
  if (input.leaveAlone.some((url) => matchKey(url) === key)) return held("left-alone", "You said to leave this page alone.");
  if (corrects(item)) return null;
  const history = input.histories.find((one) => one.pages.includes(key));
  const last = history?.changes.filter((change) => matchKey(change.url) === key).at(-1);
  if (last && daysBetween(last.date, input.today) < WAIT_DAYS) return held("changed-recently", `It changed on ${last.date}: its four-week re-check is due first.`);
  const own = old.find((piece) => piece.fingerprint === item.fingerprint);
  const open = old.find((piece) => piece !== own && piece.kind === "refresh" && piece.page && matchKey(piece.page) === key && isOpen(piece) && (piece.status !== "planned" || piece.pinned));
  if (open) return held("on-its-way", `“${open.title}” is already changing this page.`);
  const back = last?.kind === "back" ? last : null;
  if (back && daysBetween(back.date, input.today) < NOT_NOW_DAYS) return held("put-back", `You put the page back as it was on ${back.date}.`);
  const skipped = old.find((piece) => piece !== own && piece.kind === "refresh" && piece.status === "dismissed" && piece.skipped && piece.page && matchKey(piece.page) === key && daysBetween(piece.skipped.on, input.today) < NOT_NOW_DAYS);
  if (skipped) return held("skipped", `You skipped “${skipped.title}” on ${skipped.skipped!.on}: this page is left for eight weeks.`);
  if (history?.state === "stopped") return held("stopped", history.next);
  if (history?.state === "up" && !FALLS.includes(item.rule) && daysBetween(history.changes.at(-1)!.date, input.today) < SETTLED_DAYS) return held("moved-up", history.next);
  return null;
}

/** The skipped topics that still hold on a day. */
export const heldTopics = (topics: SkippedTopic[], today: string) => topics.filter((topic) => skipHolds(topic, today));

/* ---------- From the workspace ---------- */

/** Search Console data of every check that has it, newest first. */
export async function storedSearch(workspace: string): Promise<SearchConsoleData[]> {
  const store = new FileCheckStore(workspace);
  return [...(await store.listChecks())].reverse().flatMap((id) => {
    try {
      return [JSON.parse(fs.readFileSync(store.file(id, CHECK_FILES.searchConsole), "utf8")) as SearchConsoleData];
    } catch {
      return [];
    }
  });
}

/** Who AI recommends instead of the brand, per question and overall, the most first. */
export function rivalsIn(report: Report | null): ResultsInput["rivals"] {
  if (!report) return [];
  const self = nameKey(report.brand.name);
  const perQuestion = report.questions.flatMap((question) => {
    const counts = new Map<string, { name: string; answers: number }>();
    for (const answer of question.answers) {
      for (const name of new Set(answer.recommended)) {
        if (nameKey(name) === self) continue;
        const entry = counts.get(nameKey(name)) ?? { name, answers: 0 };
        entry.answers++;
        counts.set(nameKey(name), entry);
      }
    }
    return [...counts.values()].map((entry) => ({ questions: [question.id], ...entry }));
  });
  const overall = report.leaderboard.filter((entry) => !entry.isSelf).map((entry) => ({ questions: [] as string[], name: entry.name, answers: entry.answers }));
  return [...perQuestion, ...overall].sort((a, b) => b.answers - a.answers);
}

/** Everything the results rules read, from the workspace's own files. */
export async function readResults(workspace: string, pieces: Piece[], input: { report: Report | null; search: SearchConsoleData[]; leaveAlone: string[]; now: Date }) {
  // Re-checks that came due are filled in first: they're what judges a change.
  if (allPublished(workspace).some((record) => record.live)) {
    try {
      await recheckStatus(workspace, input.now);
    } catch {
      // A record that can't be read leaves its page without a verdict; the plan is made all the same.
    }
  }
  return {
    histories: pageHistories(workspace, pieces, { now: input.now, search: input.search, leaveAlone: input.leaveAlone }),
    lost: await lostCitations(workspace, input.report),
    rivals: rivalsIn(input.report),
  };
}
