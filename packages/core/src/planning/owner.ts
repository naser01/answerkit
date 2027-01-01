import fs from "node:fs";
import path from "node:path";
import { localDay } from "../tracking/run.ts";
import { appendLog, FILES } from "../workspace/files.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { setSettingText, SettingsTextError } from "../workspace/settings-text.ts";
import { changePiece } from "../writing/revise.ts";
import { paceOf, planMarkdown } from "./make.ts";
import { brandSpelling, formatFor, loadPlan, PLAN_FORMAT, savePlan, schedule, uniqueId, weekOf, WEEKDAYS, type Pace, type Piece, type Plan } from "./plan.ts";
import { sameTopicAs } from "./topics.ts";
import { LEFT_ALONE } from "./results.ts";
import { nextInLine } from "./week.ts";
import { matchKey } from "../audit/order.ts";
import { leavePageAlone, rejectTopic, SKIP_REASONS, takeBack, takeBackTopics } from "../tracking/decisions.ts";
import { isOwnDomain } from "../tracking/report.ts";

/* ---------------------------------------------------------------
   The owner steering the plan: a topic of their own, a piece written
   next, and the pace. The commands (`plan --add`, `plan <piece> --next`,
   `plan --pace`) and anything else that works on a workspace for its
   owner, such as a hosted service's screens, call these, so the
   workspace ends up the same whichever was used.
   --------------------------------------------------------------- */

/** A change to the plan that can't be made, said as it is. */
export class PlanChangeError extends Error {}

/** The score of a topic the owner added: above anything the evidence ranks, so it's written first. */
export const OWNER_SCORE = 100;

const brandOf = (workspace: string) => loadWorkspace(workspace).profile.name || "your business";

/** The first writing day after today, as YYYY-MM-DD; null when the pace writes on no day. */
export function nextWritingDay(pace: Pace, now = new Date()) {
  const days = pace.days.filter((day) => WEEKDAYS.includes(day));
  if (!days.length || pace.perWeek <= 0) return null;
  const cursor = new Date(now);
  cursor.setHours(12, 0, 0, 0);
  for (let step = 0; step < 7; step++) {
    cursor.setDate(cursor.getDate() + 1);
    if (days.includes(WEEKDAYS[cursor.getDay()])) return localDay(cursor);
  }
  return null;
}

/**
 * `answerkit plan --add "<topic>"`: a topic of the owner's own, as a new
 * page. It ranks above the evidence's, so it's placed on the next writing
 * day with room, and plan refreshes keep it until the owner dismisses it.
 * One that repeats a piece already in the plan isn't added twice: that
 * piece is returned instead.
 */
export function addTopic(workspace: string, topic: string, now = new Date()): { piece: Piece; added: boolean } {
  const words = topic.replace(/\s+/g, " ").trim();
  if (words.length < 3 || !/\p{L}/u.test(words)) throw new PlanChangeError("Say what the piece should be about, in a few words.");
  if (words.length > 200) throw new PlanChangeError("Keep a topic under 200 characters: it becomes the piece's title.");
  const loaded = loadWorkspace(workspace);
  const stamp = now.toISOString();
  const plan: Plan = loadPlan(workspace) ?? { format: PLAN_FORMAT, updatedAt: stamp, basedOn: { check: null }, pace: paceOf(loaded.settings), facts: [], pieces: [] };
  const open = plan.pieces.filter((piece) => piece.status !== "dismissed" && piece.status !== "published");
  const same = open.find((piece) => sameTopicAs(words, [piece.title, ...piece.targetQuestions.map((question) => question.text)]));
  if (same) return { piece: same, added: false };

  const names = [loaded.profile.name, ...loaded.profile.aliases, ...loaded.competitors.flatMap((competitor) => [competitor.name, ...competitor.aliases])];
  const title = brandSpelling(words.charAt(0).toUpperCase() + words.slice(1), names);
  const piece: Piece = {
    id: uniqueId(title, new Set(plan.pieces.map((item) => item.id))),
    fingerprint: `owner:${words.toLowerCase()}`,
    kind: "new_page",
    source: "owner",
    title,
    targetQuestions: [{ id: null, text: title }],
    format: formatFor(null, words),
    reason: `Added by the owner on ${localDay(now)}: a topic the business wants written.`,
    score: OWNER_SCORE,
    intent: null,
    page: null,
    evidence: { addedAt: stamp },
    status: "planned",
    date: null,
    pinned: false,
    addedAt: stamp,
    updatedAt: stamp,
    research: null,
  };
  const updated: Plan = { ...plan, updatedAt: stamp, pieces: schedule([...plan.pieces, piece], plan.pace, now) };
  savePlan(workspace, updated, planMarkdown(updated, brandOf(workspace), now));
  // Asking for it takes back an earlier "skip".
  takeBackTopics(workspace, (topic) => sameTopicAs(topic, [words]) !== null);
  appendLog(workspace, { command: "plan", added: piece.id, by: "owner" }, now);
  return { piece: updated.pieces.find((item) => item.id === piece.id)!, added: true };
}

/**
 * `answerkit plan <piece> --next`: a planned page pinned to the next
 * writing day, so the next run writes it (ahead of other pieces due that
 * day). Logged as `plan <piece> --date` is.
 */
export function writeNext(workspace: string, id: string, now = new Date()) {
  const plan = loadPlan(workspace);
  const piece = plan?.pieces.find((item) => item.id === id);
  if (!plan || !piece) throw new PlanChangeError(`There's no piece called ${id} in the plan.`);
  if (piece.kind === "placement") throw new PlanChangeError(`${id} is a placement brief: it isn't written.`);
  if (piece.kind === "refresh" && !plan.pace.improvementsPerWeek) {
    throw new PlanChangeError(
      plan.pace.improvementsPerWeek === undefined
        ? `${id} changes an existing page: the runs don't write it, so it has no writing day. To have them improve pages: content: improvements_per_week in answerkit.yaml.`
        : `${id} changes an existing page, and the pace improves none (content: improvements_per_week is 0): set that first.`,
    );
  }
  if (piece.status !== "planned" && piece.status !== "researched") throw new PlanChangeError(`${id} is ${piece.status}: only a piece not started yet can be written next.`);
  const day = nextWritingDay(piece.kind === "refresh" ? { ...plan.pace, perWeek: plan.pace.improvementsPerWeek! } : plan.pace, now);
  if (!day) throw new PlanChangeError("The pace writes on no day (content: per_week is 0, or no days): set one first.");
  return changePiece(workspace, id, { date: day }, now);
}

const openOne = (workspace: string, id: string) => {
  const plan = loadPlan(workspace);
  const piece = plan?.pieces.find((item) => item.id === id);
  if (!plan || !piece) throw new PlanChangeError(`There's no piece called ${id} in the plan.`);
  return { plan, piece };
};
const keep = (workspace: string, plan: Plan, pieces: Piece[], now: Date) => {
  const updated: Plan = { ...plan, updatedAt: now.toISOString(), pieces: schedule(pieces, plan.pace, now) };
  savePlan(workspace, updated, planMarkdown(updated, brandOf(workspace), now));
  return updated;
};
/** What a piece is about, as a topic to remember. */
const topicOf = (piece: Piece) => piece.targetQuestions[0]?.text ?? piece.title;
/** Reasons that say the subject itself is wrong for the business, not just this change to a page. */
const OFF_SUBJECT = /customer|offer/i;

/**
 * `answerkit plan <piece> --skip "<why>"`: the piece is taken off the plan
 * and the reason kept with the owner's other answers (tracking.yaml), so
 * nothing on the same topic is proposed in other words, and the next topic
 * pick is told why. "Not now" holds eight weeks.
 */
export function skipPiece(workspace: string, id: string, why: string, now = new Date()) {
  const { piece } = openOne(workspace, id);
  const given = why.replace(/\s+/g, " ").trim();
  if (!given) throw new PlanChangeError(`Say why, in a few words: ${SKIP_REASONS.join(", ")}, or your own.`);
  if (given.length > 200) throw new PlanChangeError("Keep the reason under 200 characters.");
  if (piece.status === "dismissed") throw new PlanChangeError(`${id} is off the plan already.`);
  if (piece.status === "published" || piece.status === "approved") throw new PlanChangeError(`${id} is ${piece.status}: only a piece not approved yet can be skipped.`);
  const reason = SKIP_REASONS.find((item) => item === given.toLowerCase().replace(/[.!]+$/, "").replace(/’/g, "'")) ?? given;
  const skipped = { why: reason, on: localDay(now) };
  if (piece.kind === "new_page" || (piece.kind === "refresh" && OFF_SUBJECT.test(reason) && piece.targetQuestions.length)) rejectTopic(workspace, { topic: topicOf(piece), ...skipped });
  changePiece(workspace, id, { status: "dismissed" }, now);
  const { plan } = openOne(workspace, id);
  return keep(workspace, plan, plan.pieces.map((item) => (item.id === id ? { ...item, skipped } : item)), now).pieces.find((item) => item.id === id)!;
}

/** Takes back a skip, when a piece is brought back: its topic may be proposed again. */
export function takeBackSkip(workspace: string, piece: Piece) {
  return takeBackTopics(workspace, (topic) => topic === topicOf(piece) || sameTopicAs(topic, [topicOf(piece), piece.title]) !== null);
}

/**
 * `answerkit plan <piece> --swap`: the next in line takes this piece's
 * place this week, and this one waits for a later week.
 */
export function swapPiece(workspace: string, id: string, now = new Date()) {
  const { plan, piece } = openOne(workspace, id);
  if (piece.status !== "planned" && piece.status !== "researched") throw new PlanChangeError(`${id} is ${piece.status}: only a piece not started yet can be swapped.`);
  const next = nextInLine(plan, piece, now);
  if (!next) throw new PlanChangeError("Nothing else is waiting to take its place.");
  const today = localDay(now);
  // One that was due already gives its place to the next writing day.
  const date = piece.date && piece.date > today ? piece.date : nextWritingDay(piece.kind === "refresh" && plan.pace.improvementsPerWeek ? { ...plan.pace, perWeek: plan.pace.improvementsPerWeek } : plan.pace, now);
  if (!date) throw new PlanChangeError("The pace writes on no day (content: per_week is 0, or no days): set one first.");
  const stamp = now.toISOString();
  const updated = keep(workspace, plan, plan.pieces.map((item) => (item.id === id ? { ...item, pinned: false, date: null, swappedOut: weekOf(today), updatedAt: stamp } : item.id === next.id ? { ...item, pinned: true, date, updatedAt: stamp } : item)), now);
  appendLog(workspace, { command: "plan", piece: id, swappedFor: next.id, date }, now);
  const one = (wanted: string) => updated.pieces.find((item) => item.id === wanted)!;
  return { out: one(id), in: one(next.id) };
}

/**
 * `answerkit plan --leave <page>`: a page of the site the plan never
 * proposes to change. Changes to it not written yet come off the plan;
 * one already written stays for the owner to decide.
 */
export function leavePage(workspace: string, url: string, now = new Date()) {
  if (!/^https?:\/\/[^\s/]+/i.test(url.trim())) throw new PlanChangeError(`"${url}" isn't a page's web address.`);
  const loaded = loadWorkspace(workspace);
  const host = new URL(url.trim()).hostname.toLowerCase().replace(/^www\./, "");
  if (loaded.profile.domains.length && !isOwnDomain(host, loaded.profile.domains)) throw new PlanChangeError(`${url} isn't a page of your site (${loaded.profile.domains.join(", ")}).`);
  const added = leavePageAlone(workspace, url);
  const key = matchKey(url.trim());
  const plan = loadPlan(workspace);
  const off = (piece: Piece) => piece.kind === "refresh" && (piece.status === "planned" || piece.status === "researched") && Boolean(piece.page) && matchKey(piece.page!) === key;
  const gone = plan?.pieces.filter(off) ?? [];
  if (plan) {
    const pages = plan.pages?.map((page) => (page.pages.includes(key) ? { ...page, state: "left-alone" as const, next: LEFT_ALONE } : page));
    keep(workspace, { ...plan, ...(pages ? { pages } : {}) }, plan.pieces.filter((piece) => !off(piece)), now);
  }
  if (added) appendLog(workspace, { command: "plan", leave: url.trim() }, now);
  return { added, gone: gone.map((piece) => piece.id) };
}

/** `answerkit plan --allow <page>`: the page may be proposed again, from the next time the plan is made. */
export function allowPage(workspace: string, url: string, now = new Date()) {
  if (!takeBack(workspace, "leave_alone", url)) return false;
  const plan = loadPlan(workspace);
  const key = matchKey(url.trim());
  if (plan?.pages?.some((page) => page.pages.includes(key))) {
    keep(workspace, { ...plan, pages: plan.pages.map((page) => (page.pages.includes(key) ? { ...page, state: "waiting" as const, next: "You allowed changes to it again: the next plan looks at it." } : page)) }, plan.pieces, now);
  }
  appendLog(workspace, { command: "plan", allow: url.trim() }, now);
  return true;
}

/**
 * `answerkit plan --pace <n> --days <days>`: how many pieces of writing a
 * week, and on which days. Written into answerkit.yaml (content: per_week,
 * days) with the rest of the file as it was, and the plan re-dated at the
 * new pace.
 */
export function setPace(workspace: string, change: { perWeek?: number; days?: string[]; improvementsPerWeek?: number }, now = new Date()) {
  if (change.perWeek === undefined && change.days === undefined && change.improvementsPerWeek === undefined) throw new PlanChangeError("Say what to change: how many a week, or which days.");
  const improvements = change.improvementsPerWeek;
  if (improvements !== undefined && (!Number.isInteger(improvements) || improvements < 0 || improvements > 21)) throw new PlanChangeError("Improvements a week should be a whole number from 0 to 21.");
  if (change.perWeek !== undefined && (!Number.isInteger(change.perWeek) || change.perWeek < 0 || change.perWeek > 21)) throw new PlanChangeError("Pieces a week should be a whole number from 0 to 21.");
  let days: string[] | undefined;
  if (change.days !== undefined) {
    const given = change.days.map((day) => day.trim().toLowerCase()).filter(Boolean);
    const wrong = given.find((day) => !WEEKDAYS.includes(day));
    if (wrong) throw new PlanChangeError(`"${wrong}" isn't a day of the week: write days in full, such as monday.`);
    if (!given.length) throw new PlanChangeError("Choose at least one writing day.");
    // Monday first, as a week is read.
    const order = [...WEEKDAYS.slice(1), WEEKDAYS[0]];
    days = order.filter((day) => given.includes(day));
  }
  const file = path.join(workspace, FILES.settings);
  const before = fs.readFileSync(file, "utf8");
  let text = before;
  try {
    if (change.perWeek !== undefined) text = setSettingText(text, "content", "per_week", change.perWeek);
    if (days) text = setSettingText(text, "content", "days", days);
    if (improvements !== undefined) text = setSettingText(text, "content", "improvements_per_week", improvements);
  } catch (error) {
    if (error instanceof SettingsTextError) throw new PlanChangeError(error.message);
    throw error;
  }
  fs.writeFileSync(file, text);
  const pace = paceOf(loadWorkspace(workspace).settings);
  if ((improvements !== undefined && pace.improvementsPerWeek !== improvements) || (change.perWeek !== undefined && pace.perWeek !== change.perWeek) || (days && pace.days.join() !== days.join())) {
    fs.writeFileSync(file, before);
    throw new PlanChangeError("Couldn't change the pace in answerkit.yaml on its own: set content: per_week and days there by hand.");
  }
  const plan = loadPlan(workspace);
  if (plan) {
    const updated: Plan = { ...plan, updatedAt: now.toISOString(), pace, pieces: schedule(plan.pieces, pace, now) };
    savePlan(workspace, updated, planMarkdown(updated, brandOf(workspace), now));
  }
  appendLog(workspace, { command: "plan", pace }, now);
  return { pace, plan: loadPlan(workspace) };
}
