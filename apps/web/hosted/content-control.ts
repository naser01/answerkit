import {
  addTopic,
  allowPage,
  answerComment,
  changePiece,
  checkLinkOnline,
  leavePage,
  listVersions,
  loadPlan,
  loadWorkspace,
  putBack,
  readComments,
  saveEdit,
  setPace,
  swapPiece,
  writeNext,
  type LinkStatus,
  type Piece,
  type SavedEdit,
  type Scorecard,
} from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import {
  approvalBlocks,
  DraftRefused,
  kitError,
  lastTouched,
  onWorkspace,
  planPiece,
  readJson,
  record,
  RUN_ACTOR,
  screenOrg,
  statusWords,
  type Actor,
  type DraftRights,
  type ScreenOrg,
} from "./drafts.ts";
import { contentPace, HANDS_OFF_DAYS, improvementPace, limitsFor, readPreferences, WEEK_ORDER, type ContentPreferences, type Limits } from "./plans.ts";
import { saveSummary } from "./reports.ts";
import { hasWorkspace, workspaceDir, type PlanKey } from "./workspaces.ts";
import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   Control of the content: what a client does to their own
   content beyond reading, commenting and approving.

   - A draft changed by hand: the kit's saveEdit, so the workspace holds
     exactly what `answerkit edit <piece> --by-hand` leaves; the version
     is marked as a person's and the editor's check runs on it.
   - A comment ticked by hand (`answerkit comment <piece> --done <n>`).
   - A topic of their own (`answerkit plan --add`), a piece written next
     (`plan <piece> --next`), a piece moved to a day or given back to the
     plan (`plan <piece> --date`), or swapped for the next in line
     (`plan <piece> --swap`); a page left alone (`plan --leave`).
   - Several drafts approved at once, each passing the same checks.
   - Their preferences (workspaces.preferences): the pace, written into
     answerkit.yaml by the kit's setPace now and by every run after
     (never above the plan's), and hands-off approval, which the daily
     job applies before its run (approveHandsOff).

   Each is called by the server only after the database, asked as the
   signed-in user, allowed it (lib/server/draft-actions.ts), with the
   organization id the database returned; each holds the workspace's
   lock and is recorded with who did it.
   --------------------------------------------------------------- */

const DAY_MS = 86_400_000;

/** The brand's plan, limits and preferences, and whether the writing model works for it. */
async function writingRow(sql: Sql, organizationId: string) {
  const [row] = await withRetry(() => sql`select plan, status, managed_from, preferences from workspaces where organization_id = ${organizationId}`);
  if (!row) throw new DraftRefused("This brand has no workspace yet.");
  const plan = row.plan as PlanKey;
  const writes = plan === "trial" || plan === "starter" || plan === "growth" || plan === "pro" || plan === "local" || (plan === "managed" && Boolean(row.managed_from));
  const limits = await limitsFor(sql, organizationId, plan);
  return { plan, writes, limits, preferences: readPreferences(row.preferences) };
}

/* ---------- A draft changed by hand ---------- */

/** How many of a hand-edited draft's links are checked online, and for how long each, so a save never hangs. */
export const LINK_CHECKS = { most: 25, timeoutMs: 8_000 };

/**
 * Checks a draft's links the way the kit does (its own fetch refuses
 * private addresses and odd ports), at most LINK_CHECKS.most of them,
 * each given LINK_CHECKS.timeoutMs; the ones found in the text are
 * checked side by side first, so the editor's pass is quick.
 */
export function boundedLinkCheck(check: (url: string) => Promise<LinkStatus> = checkLinkOnline) {
  const results = new Map<string, Promise<LinkStatus>>();
  const one = (url: string) => {
    const known = results.get(url);
    if (known) return known;
    const result: Promise<LinkStatus> =
      results.size >= LINK_CHECKS.most
        ? Promise.resolve({ status: 0, error: "not checked: too many links" })
        : Promise.race([
            check(url).catch((error: unknown) => ({ status: 0, error: error instanceof Error ? error.message : "failed" })),
            new Promise<LinkStatus>((resolve) => setTimeout(() => resolve({ status: 0, error: "took too long" }), LINK_CHECKS.timeoutMs).unref()),
          ]);
    results.set(url, result);
    return result;
  };
  return {
    check: one,
    /** Starts checking the links written in Markdown, side by side. */
    prefetch(body: string, site: string | null) {
      for (const match of body.matchAll(/\]\(\s*([^)\s]+)/g)) {
        const url = match[1];
        try {
          if (/^https?:\/\//i.test(url)) void one(url);
          else if (url.startsWith("/") && site) void one(new URL(url, site).toString());
        } catch {
          // Not a link the editor would check.
        }
      }
    },
  };
}

export type HandEditInput = { title: string; description: string; body: string; answers: number[] };

/** The limits of a hand edit, said as they are. */
export function checkHandEdit(input: HandEditInput) {
  const title = input.title.replace(/\s+/g, " ").trim();
  const description = input.description.replace(/\s+/g, " ").trim();
  if (!title) throw new DraftRefused("The article needs a title.");
  if (title.length > 200) throw new DraftRefused("Keep the title under 200 characters.");
  if (description.length > 400) throw new DraftRefused("Keep the description under 400 characters.");
  if (!input.body.trim()) throw new DraftRefused("The article would have nothing in it.");
  if (input.body.length > 120_000) throw new DraftRefused("The article is too long to save here (over 120,000 characters).");
  if (input.answers.some((n) => !Number.isInteger(n) || n < 1 || n > 500)) throw new DraftRefused("Those aren't comments on this draft.");
  return { title, description, body: input.body.replace(/\r\n?/g, "\n"), answers: [...new Set(input.answers)] };
}

/**
 * Whether this person may change the draft by hand now: one waiting for
 * review, or one being written whose latest version is a person's own
 * (they're fixing what the editor found); staff, any draft in progress.
 */
export function handEditable(piece: Pick<Piece, "kind" | "status">, byPerson: boolean, staff: boolean) {
  if (piece.kind !== "new_page") return false;
  return piece.status === "review" || (piece.status === "writing" && (byPerson || staff));
}

/** `answerkit edit <piece> --by-hand`, from the browser: a person's version, checked by the editor. */
export async function saveDraftEdit(
  sql: Sql,
  organizationId: string,
  pieceId: string,
  input: HandEditInput,
  actor: Actor,
  options: { now?: Date; staff?: boolean; checkLink?: (url: string) => Promise<LinkStatus>; waitMs?: number } = {},
): Promise<SavedEdit> {
  const now = options.now ?? new Date();
  const change = checkHandEdit(input);
  const links = boundedLinkCheck(options.checkLink);
  // The links are checked before the lock is taken, side by side; the editor then reads the answers.
  if (hasWorkspace(organizationId)) links.prefetch(change.body, loadWorkspace(workspaceDir(organizationId)).profile.site || null);
  const saved = await onWorkspace(
    sql,
    organizationId,
    `edit ${pieceId}`,
    async (dir) => {
      const piece = planPiece(dir, pieceId);
      const versions = listVersions(dir, pieceId);
      if (!handEditable(piece, versions.at(-1)?.by === "person", Boolean(options.staff))) {
        throw new DraftRefused(
          piece.kind !== "new_page"
            ? "Only a new article is changed here."
            : piece.status === "writing"
              ? "It's still being written: it can be changed once it comes to you for review."
              : `Only a draft waiting for review is changed here (this one is ${statusWords(piece.status)}).`,
        );
      }
      try {
        return await saveEdit(dir, pieceId, { title: change.title, description: change.description, body: change.body }, { answers: change.answers, checkLink: links.check, now });
      } catch (error) {
        throw kitError(error);
      }
    },
    options.waitMs ?? 20_000,
  );
  await record(sql, organizationId, actor, "edit", pieceId, {
    version: saved.version.n,
    changed: saved.changed,
    passes: saved.scorecard.passes,
    status: saved.status,
    ...(saved.answered ? { answered: saved.answered } : {}),
  });
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return saved;
}

/** `answerkit comment <piece> --done <n>`, from the browser: a comment settled without a change. */
export async function answerCommentByHand(sql: Sql, organizationId: string, pieceId: string, n: number, note: string, actor: Actor, now = new Date()) {
  if (!Number.isInteger(n) || n < 1) throw new DraftRefused("That isn't a comment on this draft.");
  const words = note.replace(/\s+/g, " ").trim().slice(0, 300);
  const answered = await onWorkspace(sql, organizationId, `answer ${pieceId}`, (dir) => {
    planPiece(dir, pieceId);
    try {
      return answerComment(dir, pieceId, n, words || "settled without a change", now);
    } catch (error) {
      throw kitError(error);
    }
  });
  await record(sql, organizationId, actor, "answer", pieceId, { comment: n, version: answered.version, ...(words ? { note: words } : {}) });
  return answered;
}

/* ---------- The plan ---------- */

/** `answerkit plan --add "<topic>"`, from the browser: a topic of the client's own, written first. */
export async function addTopicToPlan(sql: Sql, organizationId: string, topic: string, actor: Actor, now = new Date()) {
  const { writes } = await writingRow(sql, organizationId);
  if (!writes) throw new DraftRefused(`Your ${instance.name} team writes for this brand: send them the idea, and they'll brief it.`);
  const result = await onWorkspace(sql, organizationId, "topic", (dir) => {
    try {
      return addTopic(dir, topic, now);
    } catch (error) {
      throw kitError(error);
    }
  });
  if (result.added) {
    await record(sql, organizationId, actor, "topic", result.piece.id, { topic: result.piece.title, date: result.piece.date });
    await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  }
  return result;
}

/** `answerkit plan <piece> --next`, from the browser: written on the next writing day. */
export async function writeNextPiece(sql: Sql, organizationId: string, pieceId: string, actor: Actor, now = new Date()) {
  const piece = await onWorkspace(sql, organizationId, `next ${pieceId}`, (dir) => {
    planPiece(dir, pieceId);
    try {
      return writeNext(dir, pieceId, now);
    } catch (error) {
      throw kitError(error);
    }
  });
  await record(sql, organizationId, actor, "reschedule", pieceId, { date: piece.date, next: true });
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return piece;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MOVABLE = new Set(["planned", "researched"]);

/**
 * `answerkit plan <piece> --date <day>` (or `none`), from the browser: a
 * piece not written yet moved to a day from tomorrow, within a year, or
 * given back to the plan to date.
 */
export async function movePiece(sql: Sql, organizationId: string, pieceId: string, date: string | null, actor: Actor, now = new Date()) {
  if (date !== null) {
    const at = Date.parse(`${date}T12:00:00Z`);
    const today = now.toISOString().slice(0, 10);
    if (!DAY.test(date) || !Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== date) throw new DraftRefused("Choose a day.");
    if (date <= today) throw new DraftRefused("Choose a day from tomorrow: today's writing may already be done.");
    if (at - now.getTime() > 366 * DAY_MS) throw new DraftRefused("Choose a day within the next year.");
  }
  const piece = await onWorkspace(sql, organizationId, `move ${pieceId}`, (dir) => {
    const current = planPiece(dir, pieceId);
    if (!MOVABLE.has(current.status)) throw new DraftRefused(`Only a piece not started yet can be moved (this one is ${statusWords(current.status)}).`);
    if (date === null && !current.pinned) throw new DraftRefused("Its day is already the plan's to choose.");
    try {
      return changePiece(dir, pieceId, { date }, now);
    } catch (error) {
      throw kitError(error);
    }
  });
  await record(sql, organizationId, actor, "reschedule", pieceId, date === null ? { date: piece.date, unpinned: true } : { date });
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return piece;
}

/** `answerkit plan <piece> --swap`, from the browser: the next in line takes its place this week. */
export async function swapInPlan(sql: Sql, organizationId: string, pieceId: string, actor: Actor, now = new Date()) {
  const swapped = await onWorkspace(sql, organizationId, `swap ${pieceId}`, (dir) => {
    planPiece(dir, pieceId);
    try {
      return swapPiece(dir, pieceId, now);
    } catch (error) {
      throw kitError(error);
    }
  });
  await record(sql, organizationId, actor, "reschedule", swapped.in.id, { insteadOf: pieceId, date: swapped.in.date });
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return swapped;
}

/** `answerkit plan --leave <page>`, from the browser: a page of the brand's own site that the plan never changes. */
export async function leavePageAlone(sql: Sql, organizationId: string, url: string, actor: Actor, now = new Date()) {
  const left = await onWorkspace(sql, organizationId, "leave a page", (dir) => {
    try {
      return leavePage(dir, url, now);
    } catch (error) {
      throw kitError(error);
    }
  });
  if (left.added) {
    await record(sql, organizationId, actor, "preferences", null, { leaveAlone: url, gone: left.gone });
    await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  }
  return left;
}

/** `answerkit plan --allow <page>`, from the browser: the plan may propose changes to it again. */
export async function allowPageAgain(sql: Sql, organizationId: string, url: string, actor: Actor, now = new Date()) {
  const allowed = await onWorkspace(sql, organizationId, "allow a page", (dir) => allowPage(dir, url, now));
  if (!allowed) throw new DraftRefused("That page isn't one you asked to be left alone.");
  await record(sql, organizationId, actor, "preferences", null, { allow: url });
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
}

/**
 * `answerkit plan <piece> --put-back`, from the browser: the page as it
 * was before an improvement, as a change of its own, approved and ready
 * to go to the site the way the improvement did.
 */
export async function putBackPage(sql: Sql, organizationId: string, pieceId: string, actor: Actor, now = new Date()) {
  const piece = await onWorkspace(sql, organizationId, `put back ${pieceId}`, (dir) => {
    planPiece(dir, pieceId);
    try {
      return putBack(dir, pieceId, now);
    } catch (error) {
      throw kitError(error);
    }
  });
  await record(sql, organizationId, actor, "restore", pieceId, { putBack: piece.id });
  await record(sql, organizationId, actor, "approve", piece.id, { restores: pieceId });
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return piece;
}

/* ---------- Approving several ---------- */

export type SeveralApproved = { approved: string[]; refused: { piece: string; reason: string }[] };

/** Approve several drafts at once (To review): under one lock, each through the same checks as one approved alone. */
export async function approvePieces(sql: Sql, organizationId: string, pieceIds: string[], actor: Actor, now = new Date()): Promise<SeveralApproved> {
  const wanted = [...new Set(pieceIds)];
  if (!wanted.length) throw new DraftRefused("Choose the drafts to approve.");
  if (wanted.length > 50) throw new DraftRefused("Approve up to 50 drafts at a time.");
  const result = await onWorkspace(sql, organizationId, "approve several", (dir) => {
    const done: SeveralApproved = { approved: [], refused: [] };
    for (const id of wanted) {
      let current: Piece;
      try {
        current = planPiece(dir, id);
      } catch (error) {
        done.refused.push({ piece: id, reason: error instanceof Error ? error.message : "not found" });
        continue;
      }
      const scorecard = readJson<Scorecard>(dir, `content/${id}/scorecard.json`);
      const open = readComments(dir, id).filter((comment) => comment.open).length;
      const blocks = approvalBlocks(current, scorecard, open);
      if (blocks.length) {
        done.refused.push({ piece: id, reason: blocks.join("; ") });
        continue;
      }
      changePiece(dir, id, { status: "approved" }, now);
      done.approved.push(id);
    }
    return done;
  });
  for (const id of result.approved) await record(sql, organizationId, actor, "approve", id, { several: true });
  if (result.approved.length) await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return result;
}

/* ---------- Preferences (Settings → Content) ---------- */

async function savePreferences(sql: Sql, organizationId: string, change: Partial<ContentPreferences>) {
  await withRetry(() => sql`
    update workspaces set preferences = preferences || ${sql.json(change as never)}, updated_at = now()
    where organization_id = ${organizationId}`);
}

/**
 * Articles a week (up to the plan's) and the days they're written. Kept
 * in workspaces.preferences; written into the workspace's answerkit.yaml
 * by the kit's setPace now, which re-dates the plan at once, and by every
 * run after (hostedSettingsYaml). A pace above the plan's is refused.
 */
export async function savePace(sql: Sql, organizationId: string, input: { perWeek: number; days: string[]; improvementsPerWeek?: number }, actor: Actor, now = new Date()) {
  const { writes, limits } = await writingRow(sql, organizationId);
  if (!writes || limits.perWeek <= 0) throw new DraftRefused(`Your ${instance.name} team sets the pace for this brand.`);
  const perWeek = checkPerWeek(input.perWeek, limits);
  const days = WEEK_ORDER.filter((day) => input.days.includes(day));
  if (input.days.some((day) => !WEEK_ORDER.includes(day))) throw new DraftRefused("Choose days of the week.");
  if (perWeek > 0 && !days.length) throw new DraftRefused("Choose at least one day to write on.");
  const outside = days.filter((day) => !limits.writeDays.includes(day));
  if (outside.length) throw new DraftRefused(`Your plan doesn't write on ${outside.join(", ")}.`);
  const improvements = input.improvementsPerWeek;
  const mostImprovements = improvementPace(limits);
  if (improvements !== undefined && (!Number.isInteger(improvements) || improvements < 0)) throw new DraftRefused("Choose how many pages to improve a week.");
  if (improvements !== undefined && improvements > mostImprovements) throw new DraftRefused(`Your plan improves up to ${mostImprovements} pages a week; choose ${mostImprovements} or fewer.`);
  const preference: Partial<ContentPreferences> = { perWeek, days: days.length ? days : null, ...(improvements === undefined ? {} : { improvementsPerWeek: improvements }) };
  const pace = contentPace(limits, { ...readPreferences({}), ...preference });
  if (hasWorkspace(organizationId)) {
    await onWorkspace(sql, organizationId, "pace", (dir) => {
      try {
        return setPace(dir, { perWeek: pace.perWeek, days: pace.days, ...(improvements === undefined ? {} : { improvementsPerWeek: pace.improvementsPerWeek }) }, now);
      } catch (error) {
        throw kitError(error);
      }
    });
  }
  await savePreferences(sql, organizationId, preference);
  await record(sql, organizationId, actor, "preferences", null, { perWeek, days, ...(improvements === undefined ? {} : { improvementsPerWeek: improvements }) });
  if (hasWorkspace(organizationId)) await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return pace;
}

function checkPerWeek(value: number, limits: Limits) {
  if (!Number.isInteger(value) || value < 0) throw new DraftRefused("Choose how many articles a week.");
  if (value > limits.perWeek) throw new DraftRefused(`Your plan writes up to ${limits.perWeek} articles a week; choose ${limits.perWeek} or fewer.`);
  return value;
}

/** Hands-off approval: off, or after 3, 5 or 7 days without a comment (off unless chosen). */
export async function saveHandsOff(sql: Sql, organizationId: string, days: number | null, actor: Actor) {
  const { writes } = await writingRow(sql, organizationId);
  if (!writes) throw new DraftRefused(`Drafts for this brand come from your ${instance.name} team, who send each for your decision.`);
  if (days !== null && !(HANDS_OFF_DAYS as readonly number[]).includes(days)) throw new DraftRefused("Choose off, or 3, 5 or 7 days.");
  await savePreferences(sql, organizationId, { handsOffDays: days as ContentPreferences["handsOffDays"] });
  await record(sql, organizationId, actor, "preferences", null, { handsOffDays: days });
}

/** Whether an approved improvement goes live on the site at once, or waits there to be published (as it does unless chosen). */
export async function saveImprovementsLive(sql: Sql, organizationId: string, live: boolean, actor: Actor) {
  const { writes } = await writingRow(sql, organizationId);
  if (!writes) throw new DraftRefused(`Your ${instance.name} team publishes the changes to this brand's pages with you.`);
  await savePreferences(sql, organizationId, { improvementsLive: live });
  await record(sql, organizationId, actor, "preferences", null, { improvementsLive: live });
}

export type ContentSettingsScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  /** What the plan allows (null: the brand's this server team writes for it). */
  limit: { perWeek: number; writeDays: string[]; improvementsPerWeek: number } | null;
  /** The pace runs write at now: the plan's, lowered by the preferences. */
  pace: { perWeek: number; days: string[]; improvementsPerWeek: number } | null;
};

/** Settings → Content, read as the signed-in person (null when they can't read the brand). */
export async function loadContentSettings(sql: Sql, slug: string): Promise<ContentSettingsScreen | null> {
  const found = await screenOrg(sql, slug);
  if (!found) return null;
  const { org, rights } = found;
  if (!org.writes || !org.plan) return { org, rights, limit: null, pace: null };
  const limits = await limitsFor(sql, org.id, org.plan);
  if (limits.perWeek <= 0) return { org, rights, limit: null, pace: null };
  return { org, rights, limit: { perWeek: limits.perWeek, writeDays: WEEK_ORDER.filter((day) => limits.writeDays.includes(day)), improvementsPerWeek: improvementPace(limits) }, pace: contentPace(limits, org.preferences) };
}

/* ---------- Hands-off approval, in the daily job ---------- */

export type HandsOff = { piece: string; days: number; version: number | null };

/**
 * Before the day's run (holding the workspace's lock, as the runner
 * does): each draft waiting for review that nobody has touched for the
 * chosen days, and that passes every check an approval needs (no open
 * comment among them), is approved and recorded as the run's, so the
 * same run sends it to the site as a draft. Nothing when hands-off is off.
 * With improvements going live on approval, they always wait for a person:
 * no page changes on the site without one.
 */
export async function approveHandsOff(sql: Sql, organizationId: string, dir: string, preferences: ContentPreferences, now = new Date()): Promise<HandsOff[]> {
  const days = preferences.handsOffDays;
  if (!days) return [];
  const waiting = (loadPlan(dir)?.pieces ?? []).filter((piece) => piece.status === "review" && !(preferences.improvementsLive && piece.kind === "refresh"));
  if (!waiting.length) return [];
  // People's own actions on each piece (a comment ticked by hand writes no date in the file): the latest counts as a touch.
  const rows = await withRetry(() => sql`
    select piece, max(created_at) as at from workspace_events
    where organization_id = ${organizationId} and actor is not null and piece is not null
    group by piece`);
  const touchedBy = new Map(rows.map((row) => [row.piece as string, new Date(row.at).getTime()]));
  const approved: HandsOff[] = [];
  for (const piece of waiting) {
    const people = touchedBy.has(piece.id) ? [touchedBy.get(piece.id)!] : [];
    if (now.getTime() - lastTouched(dir, piece, people) < days * DAY_MS) continue;
    const scorecard = readJson<Scorecard>(dir, `content/${piece.id}/scorecard.json`);
    const open = readComments(dir, piece.id).filter((comment) => comment.open).length;
    if (approvalBlocks(piece, scorecard, open).length) continue;
    changePiece(dir, piece.id, { status: "approved" }, now);
    const version = listVersions(dir, piece.id).at(-1)?.n ?? null;
    approved.push({ piece: piece.id, days, version });
  }
  for (const item of approved) await record(sql, organizationId, RUN_ACTOR, "approve", item.piece, { by: "run", handsOff: item.days, version: item.version });
  return approved;
}
