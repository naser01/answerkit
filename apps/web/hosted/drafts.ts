import fs from "node:fs";
import path from "node:path";
import {
  apiWriter,
  articleAddressFor,
  BADNESS,
  changePiece,
  commentPiece,
  draftDocx,
  EFFORT_WORDS,
  latestAudit,
  listVersions,
  loadFixes,
  loadImages,
  loadPlan,
  loadPublish,
  outgoingImages,
  parseDraft,
  parseSettings,
  PieceError,
  PlanChangeError,
  pieceDir,
  readComments,
  revisePiece,
  useEnvFile,
  versionDiff,
  wordCount,
  FILES,
  handSteps,
  heldImprovement,
  improvementInfo,
  pageBefore,
  editPiece,
  evidenceLines,
  loadWorkspace,
  makePlan,
  matchKey,
  setPieceStatus,
  skipPiece,
  takeBackSkip,
  type AuditResult,
  type Diagnosis,
  type FixRecord,
  type ImprovementKind,
  type OrderedItem,
  type PageHistory,
  type Piece,
  type PieceStatus,
  type Revision,
  type Scorecard,
  type Target,
  type Writer,
} from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { loadEnv } from "./lib/env.ts";
import { isLocal } from "./local/mode.ts";
import { hostedSettingsYaml, limitsFor, PLANS, readPreferences, TRIAL_LIMITS, trialState, type ContentPreferences, type Limits, type PaidPlan as PaidPlanKey, type TrialState } from "./plans.ts";
import { readFirstAudit, type FirstAuditState } from "./progress.ts";
import { saveSummary, type WorkspaceSummary } from "./reports.ts";
import {
  latestReport,
  periodFigures,
  rivalsOf,
  trendOf,
  type ChoiceMenu,
  type PeriodFigures,
  type ReportChoice,
} from "./tracking.ts";
import { seenAsClient } from "./view-as.ts";
import {
  hasWorkspace,
  insideWorkspace,
  keyFilesIn,
  withWorkspaceLock,
  workspaceDir,
  WorkspaceAccessError,
  type PlanKey,
} from "./workspaces.ts";
import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   The screens over a brand's workspace: its content plan, each draft
   with its versions, scorecard and comments, the weekly report and the
   site audit; and what clients and staff can do there: comment on a
   draft, have it revised, approve it, dismiss a piece or bring it back.

   Reading works like the dashboard (portal-data.ts): the database,
   asked as the signed-in user, decides whether the brand exists for
   them; only then is its workspace read, from the id it returned.

   Changing goes through the kit's own functions (commentPiece,
   revisePiece, changePiece), holding the workspace's lock, so the files
   end up exactly as `answerkit comment`, `revise` and `plan <piece>
   --status` would leave them. The database says who may do each
   (can_review_drafts, can_approve_drafts, can_plan_content) and keeps
   who did it (workspace_events), since the files don't.
   --------------------------------------------------------------- */

/** A piece's id in the plan: its folder under content/. */
export const PIECE_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const SELF_SERVE: PlanKey[] = ["starter", "growth", "pro", "trial"];

/** A user-facing reason an action was refused (said as it is). */
export class DraftRefused extends Error {}

export type DraftRights = {
  /** Comment on drafts and have them revised. */
  review: boolean;
  approve: boolean;
  /** Dismiss pieces and bring them back. */
  plan: boolean;
  /** Agency staff (sees the detailed dashboard and staff tools). */
  staff: boolean;
  /** Choose, change and cancel the plan (the brand's client admins, and the owner). */
  billing: boolean;
  /** Invite, change and remove the brand's people (the brand's client admins, and the owner). */
  members: boolean;
};

export type ScreenOrg = {
  id: string;
  slug: string;
  name: string;
  kind: "agency" | "client" | "prospect";
  website: string | null;
  plan: PlanKey | null;
  /** A self-serve plan (Starter, Growth, Pro): the client works in the plan and drafts themselves. */
  selfServe: boolean;
  /** Handed over to Managed from this plan (it keeps writing as on it), or null. */
  managedFrom: PaidPlanKey | null;
  /** The writing model works for it: a self-serve plan, or a brand handed over from one. */
  writes: boolean;
  paused: boolean;
  /** Who paused it: staff, or billing (a cancelled or unpaid plan). */
  pausedBy: "staff" | "billing" | null;
  /** What is working on the workspace right now ("scheduled run", "revise <piece>" ...), if anything. */
  busy: string | null;
  /** Drafts waiting for review. */
  waiting: number;
  /** The client's own choices for their content (Settings → Content). */
  preferences: ContentPreferences;
};

export type Found = {
  org: ScreenOrg;
  rights: DraftRights;
  dir: string;
  summary: WorkspaceSummary | null;
  lastRunAt: Date | null;
  /** The welcome steps are done (workspaces.setup_done_at). */
  setupDone: boolean;
  /** The site's first audit, while a new sign-up fills in the welcome steps. */
  firstAudit: FirstAuditState | null;
  /** A staff member seeing the brand as its client admins do: their rights, read-only. */
  asClient: boolean;
};

/** A brand's trial row, found by its address (row level security applies), so it can be asked for in the same flight as screenOrg. */
export type TrialRow = { setup_done_at: Date | null; trial_started_at: Date | null; trial_written_before: number | null };

export async function trialRowFor(sql: Sql, slug: string): Promise<TrialRow | undefined> {
  const [row] = await sql`
    select w.setup_done_at, w.trial_started_at, w.trial_written_before
    from workspaces w join organizations o on o.id = w.organization_id
    where o.slug = ${slug}`;
  return row as TrialRow | undefined;
}

/** The brand and what this user may do there (asked as them), or null if they can't read it. */
export async function screenOrg(sql: Sql, slug: string): Promise<Found | null> {
  const [row] = await sql`
    select o.id, o.slug, o.name, o.kind, o.website, w.plan, w.status, w.paused_by, w.summary, w.last_run_at, w.managed_from, w.preferences, w.setup_done_at, w.first_audit,
           public.can_review_drafts(o.id) as review,
           public.can_manage_billing(o.id) as billing,
           public.can_approve_drafts(o.id) as approve,
           public.can_plan_content(o.id) as plan_content,
           public.can_manage_members(o.id) as members,
           public.agency_role() as agency_role,
           public.workspace_busy(o.id) as busy
    from organizations o left join workspaces w on w.organization_id = o.id
    where o.slug = ${slug}`;
  if (!row) return null;
  const plan = (row.plan as PlanKey | null) ?? null;
  const dir = workspaceDir(row.id);
  const selfServe = Boolean(plan && SELF_SERVE.includes(plan));
  // "See it as the client does": a staff member's own choice, for this brand only. Drawn with a client admin's
  // controls, but never more than the person's own rights where a right decides what is read (plan, billing,
  // members); review and approve only decide which controls are drawn, and draftOrg refuses every change in this view.
  const asClient = Boolean(row.agency_role) && seenAsClient(row.slug);
  let waiting = 0;
  if (hasWorkspace(row.id)) {
    noLinks(dir, "plan.json");
    waiting = loadPlan(dir)?.pieces.filter((piece) => piece.status === "review").length ?? 0;
  }
  return {
    org: {
      id: row.id,
      slug: row.slug,
      name: row.name,
      kind: row.kind,
      website: row.website,
      plan,
      selfServe: Boolean(plan && SELF_SERVE.includes(plan)),
      managedFrom: plan === "managed" ? ((row.managed_from as PaidPlanKey | null) ?? null) : null,
      writes: Boolean(plan && SELF_SERVE.includes(plan)) || (plan === "managed" && Boolean(row.managed_from)) || plan === "local",
      paused: row.status === "paused",
      pausedBy: row.status === "paused" ? ((row.paused_by as "staff" | "billing" | null) ?? "staff") : null,
      busy: (row.busy as string | null) ?? null,
      waiting,
      preferences: readPreferences(row.preferences),
    },
    // On the person's own computer there is nothing to pay for and nobody to invite.
    rights: plan === "local"
      ? { review: Boolean(row.review), approve: Boolean(row.approve), plan: Boolean(row.plan_content), staff: false, billing: false, members: false }
      : asClient
      ? { review: true, approve: true, plan: Boolean(row.plan_content), staff: false, billing: selfServe && Boolean(row.billing), members: Boolean(row.members) }
      : { review: Boolean(row.review), approve: Boolean(row.approve), plan: Boolean(row.plan_content), staff: Boolean(row.agency_role), billing: Boolean(row.billing), members: Boolean(row.members) },
    dir,
    summary: (row.summary as WorkspaceSummary | null) ?? null,
    lastRunAt: row.last_run_at ? new Date(row.last_run_at) : null,
    setupDone: Boolean(row.setup_done_at),
    firstAudit: readFirstAudit(row.first_audit),
    asClient,
  };
}

/** Refuses a path in the workspace that is, or passes through, a link; then the kit's own readers may open it. */
export function noLinks(dir: string, relative: string) {
  const target = insideWorkspace(dir, relative);
  const walk = (file: string) => {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(file);
    } catch {
      return;
    }
    if (stat.isSymbolicLink()) throw new WorkspaceAccessError("Not a workspace file");
    if (stat.isDirectory()) for (const name of fs.readdirSync(file)) walk(path.join(file, name));
  };
  walk(target);
  return target;
}

function readText(dir: string, relative: string) {
  try {
    return fs.readFileSync(insideWorkspace(dir, relative), "utf8");
  } catch (error) {
    if (error instanceof WorkspaceAccessError) throw error;
    return null;
  }
}

/* ---------- The plan ---------- */

export type PlanItem = {
  id: string;
  title: string;
  kind: Piece["kind"];
  format: string;
  status: PieceStatus;
  date: string | null;
  pinned: boolean;
  reason: string;
  questions: string[];
  hasDraft: boolean;
  passes: boolean | null;
  openComments: number;
  updatedAt: string;
  /** A topic the client added themselves ("Your idea"). */
  own: boolean;
  /** Waiting for review with nothing in the way: it can be approved as it stands (approve several). */
  ready: boolean;
  /** Why it was skipped, as the owner said it. */
  skipped: string | null;
};

export function planItems(dir: string): PlanItem[] {
  noLinks(dir, "plan.json");
  noLinks(dir, "content");
  const plan = loadPlan(dir);
  if (!plan) return [];
  return plan.pieces.map((piece) => {
    const scorecard = readJson<Scorecard>(dir, `content/${piece.id}/scorecard.json`);
    const openComments = PIECE_ID.test(piece.id) ? readComments(dir, piece.id).filter((comment) => comment.open).length : 0;
    return {
      id: piece.id,
      title: piece.title,
      kind: piece.kind,
      format: piece.format,
      status: piece.status,
      date: piece.date,
      pinned: piece.pinned,
      reason: piece.reason,
      questions: piece.targetQuestions.map((question) => question.text),
      hasDraft: fs.existsSync(path.join(pieceDir(dir, piece.id), "draft.md")),
      passes: scorecard ? scorecard.passes : null,
      openComments,
      updatedAt: piece.updatedAt,
      own: piece.source === "owner",
      ready: piece.status === "review" && approvalBlocks(piece, scorecard, openComments).length === 0,
      skipped: piece.status === "dismissed" ? (piece.skipped?.why ?? null) : null,
    };
  });
}

export function readJson<T>(dir: string, relative: string): T | null {
  const text = readText(dir, relative);
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export type PlanScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  items: PlanItem[];
  pace: { perWeek: number; days: string[]; improvementsPerWeek?: number } | null;
  updatedAt: string | null;
  basedOn: string | null;
  /** Writing waits for facts about the brand (a page that compares can't present it yet). */
  needsFacts: boolean;
};

export async function loadPlanScreen(sql: Sql, slug: string): Promise<PlanScreen | null> {
  const found = await screenOrg(sql, slug);
  if (!found) return null;
  const { org, rights, dir } = found;
  if (!hasWorkspace(org.id)) return { org, rights, items: [], pace: null, updatedAt: null, basedOn: null, needsFacts: false };
  const plan = loadPlan(dir);
  const items = planItems(dir);
  return {
    org,
    rights,
    items,
    pace: plan?.pace ?? null,
    updatedAt: plan?.updatedAt ?? null,
    basedOn: plan?.basedOn.check ?? null,
    needsFacts: items.some((item) => item.status === "writing" && item.hasDraft && waitsForFacts(dir, item.id)),
  };
}

/* ---------- One piece: its draft, versions, scorecard and comments ---------- */

export type CommentView = {
  at: string | null;
  version: number | null;
  text: string;
  open: boolean;
  /** For a comment answered by a revision: the version that answered it, and what changed. */
  answer: { version: number; change: string } | null;
};

export type WorkspaceEvent = { action: string; at: Date; who: "you" | "agency" | "client" | "run"; detail: Record<string, unknown> };

/** A change to a page the site has: the page as it was, what was found wrong with it, what changed and why. */
export type ImprovementView = {
  kind: ImprovementKind | null;
  /** Why it's a small change or a rewrite. */
  why: string;
  page: string;
  /** Which round of work on the page this is. */
  round: number;
  /** The page as it was. */
  before: { title: string; description: string; body: string; words: number } | null;
  diagnosis: Diagnosis | null;
  changes: string[];
  /** What to do on a site that can't be given the change. */
  steps: string[];
  /** The piece that put it back as it was, and for a put-back, the improvement it undoes. */
  putBackBy: string | null;
  restores: string | null;
};

export type PieceScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  piece: PlanItem & { targetQuestions: string[]; page: string | null };
  /** The figures it rests on, each a short line. */
  evidence: string[];
  /** What was done to its page so far and what came of it, as the latest plan has it. */
  history: PageHistory | null;
  improvement: ImprovementView | null;
  /** An existing page the run hasn't improved yet: whether the pace improves any, and why this one waits. */
  improves: { onPace: boolean; waits: string | null } | null;
  /** The draft as it is now, or the version asked for. */
  draft: { title: string; description: string; slug: string; body: string; words: number; metaError: string | null; version: number | null } | null;
  scorecard: Scorecard | null;
  /** Each version; `byPerson` when someone changed it by hand. */
  versions: { n: number; at: string; words: number; passes: boolean; byPerson: boolean }[];
  /** The latest version is a person's own change: theirs to see and change again even while it doesn't pass yet. */
  byPerson: boolean;
  /** With hands-off approval on and nothing in the way: the day it's approved if no one comments. */
  handsOffOn: string | null;
  /** What the latest revision changed (or the version shown, against the one before). */
  diff: { from: number; to: number; patch: string; added: number; removed: number } | null;
  comments: CommentView[];
  research: string | null;
  images: { kind: string; alt: string; src: string; width: number; height: number }[];
  events: WorkspaceEvent[];
  /** Why the browser can't revise this brand's drafts (managed brands: the strategist does), or null. */
  reviseBlocked: string | null;
  /** Why it can't be approved yet, in plain words (empty when it can). */
  approvalBlocked: string[];
  /** It fails only for want of facts about the brand: the owner can unblock it by adding them. */
  needsFacts: boolean;
  /**
   * Where the approved draft has gone (publish.json), the websites it can
   * be sent to (for those who may send), and whether it's live: found by
   * the daily run or given by hand, or what it's waiting for.
   */
  site: { sent: SentTo[]; connected: string[]; api: ApiPiece | null } & LiveState;
};

/** When the brand's site reads its articles through the content API: where this one should appear (null: no article address set). */
export type ApiPiece = { url: string | null };

export type SentTo = {
  target: Target;
  at: string;
  link: string | null;
  what: string;
  /** For an improvement: waiting on the site, live there, or the text with its steps (the site couldn't be given it). */
  way: "waiting" | "live" | "document" | null;
  /** Why it came as a document. */
  reason: string | null;
  steps: string[];
  notes: string[];
};

export type LiveState = {
  live: { url: string; date: string; rechecks: { weeks: number; due: string; done: boolean }[]; unreadable: string | null } | null;
  /** Why the daily run hasn't recorded it as live yet, when it has looked. */
  waiting: { outcome: "waiting" | "unknown" | "not-found"; note: string; at: string } | null;
};

/** The kit's words about a live page, for the portal (where the site address is the brand's, set in Setup). */
export function liveWords(note: string) {
  const text = note
    .replace(/, the site in profile\.yaml/g, ", your brand's website")
    .replace(/^profile\.yaml has no site address, so no page can be checked as the site's own$/, "Your brand has no website address yet (Setup)")
    .replace(/\. Give the address it's live at$/, ". If it's live, give its address below");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?)]$/.test(text) ? "" : "."}`;
}

export function liveState(dir: string, pieceId: string): LiveState {
  const record = loadPublish(dir, pieceId);
  const check = record?.liveCheck;
  if (record?.live && /^https?:\/\//.test(record.live.url)) {
    return {
      live: {
        url: record.live.url,
        date: record.live.date,
        rechecks: record.rechecks.map((recheck) => ({ weeks: recheck.weeks, due: recheck.due, done: Boolean(recheck.check) })),
        unreadable: check?.outcome === "unreadable" ? liveWords(check.note) : null,
      },
      waiting: null,
    };
  }
  return { live: null, waiting: check && check.outcome !== "unreadable" ? { outcome: check.outcome, note: liveWords(check.note), at: check.at } : null };
}

/** The address to open for where a piece went: the WordPress draft's editor, or the pull request (a merge request on GitLab). */
export function sentLink(target: Target, result: Record<string, unknown>): string | null {
  if (target === "wordpress") return typeof result.editUrl === "string" && /^https?:\/\//.test(result.editUrl) ? result.editUrl : null;
  if (target === "repo") {
    const url = (result.pullRequest as { url?: string } | null)?.url ?? (result.compareUrl as string | null) ?? null;
    return url && /^https:\/\/(github\.com|gitlab\.com|bitbucket\.org)\//.test(url) ? url : null;
  }
  return null;
}

const texts = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

function sentTo(dir: string, pieceId: string): SentTo[] {
  const record = loadPublish(dir, pieceId);
  if (!record) return [];
  return (Object.entries(record.targets) as [Target, Record<string, unknown> & { at: string }][]).map(([target, result]) => ({
    target,
    at: result.at,
    link: sentLink(target, result),
    way: result.way === "waiting" || result.way === "live" || result.way === "document" ? result.way : null,
    reason: typeof result.reason === "string" ? result.reason : null,
    steps: texts(result.steps),
    notes: texts(result.notes),
    what:
      result.way === "document"
        ? "the new text with steps"
        : target === "wordpress" && result.way
          ? result.way === "live" ? "a change now live in WordPress" : "a change waiting on the post in WordPress"
          : target === "webflow" && result.way
            ? result.way === "live" ? "a change now live in Webflow" : "a change waiting on the item in Webflow"
            : target === "wordpress"
        ? "a draft post in WordPress"
        : target === "webflow"
          ? `a draft item in Webflow${typeof result.collection === "string" ? ` (${result.collection})` : ""}`
          : target === "repo"
            ? (result.pullRequest as { url?: string } | null)?.url
              ? "a pull request on GitHub"
              : `the branch ${String(result.branch ?? "")} on GitHub`
            : "a Word document",
  }));
}

/** "2026-12-04 10:30, on v2: Shorter intro → v3: Cut the intro to two sentences" */
export function parseComment(text: string, open: boolean): CommentView {
  const head = text.match(/^(\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?)?(?:, on v(\d+))?:\s*([\s\S]*)$/);
  let body = head ? head[3] : text;
  let answer: CommentView["answer"] = null;
  const answered = body.match(/^([\s\S]*?)\s+→ v(\d+): ([\s\S]*)$/);
  if (!open && answered) {
    body = answered[1];
    answer = { version: Number(answered[2]), change: answered[3] };
  }
  return { at: head?.[1] ?? null, version: head?.[2] ? Number(head[2]) : null, text: body, open, answer };
}

/** Why the draft can't be approved as it stands (what the kit's publish step would refuse). */
export function approvalBlocks(piece: Piece, scorecard: Scorecard | null, openComments: number) {
  const reasons: string[] = [];
  if (piece.status !== "review") reasons.push(piece.status === "approved" ? "it's already approved" : `it isn't waiting for review (it's ${statusWords(piece.status)})`);
  if (!scorecard) reasons.push("the editor hasn't checked it yet");
  else {
    if (!scorecard.passes) reasons.push("it doesn't pass the editor yet");
    if (scorecard.toConfirm) reasons.push(`${scorecard.toConfirm} sentence${scorecard.toConfirm === 1 ? " is" : "s are"} marked [to confirm]: say in a comment what's true, then revise it`);
    if (scorecard.humanReview) reasons.push("it's a translation a person must review first");
  }
  if (openComments) reasons.push(`${openComments} comment${openComments === 1 ? " is" : "s are"} still open: revise it first`);
  return reasons;
}

const DAY_MS = 86_400_000;

/** A comment's time, as comments.md writes it (UTC, to the minute, or a day). */
function commentTime(at: string | null) {
  if (!at) return NaN;
  return Date.parse(at.length > 10 ? `${at.replace(" ", "T")}:00Z` : `${at}T00:00:00Z`);
}

/**
 * When anyone last touched a draft: its status changed, a version was
 * kept (written, revised or edited by hand), a comment was written, or a
 * person did anything else to it (`people`: the times of their actions
 * in the history, such as a comment ticked by hand). Hands-off approval
 * counts its days from here.
 */
export function lastTouched(dir: string, piece: Piece, people: number[] = []) {
  const times = [Date.parse(piece.updatedAt), ...people];
  const latest = listVersions(dir, piece.id).at(-1);
  if (latest) times.push(Date.parse(latest.at));
  for (const comment of readComments(dir, piece.id)) {
    const parsed = parseComment(comment.text, comment.open);
    times.push(commentTime(parsed.at));
  }
  return Math.max(...times.filter(Number.isFinite), 0);
}

/** The day (YYYY-MM-DD) hands-off approval would approve the draft, if nothing changes before. */
export function handsOffDay(dir: string, piece: Piece, days: number, people: number[] = []) {
  return new Date(lastTouched(dir, piece, people) + days * DAY_MS).toISOString().slice(0, 10);
}

export function statusWords(status: PieceStatus) {
  return { planned: "planned", researched: "researched", writing: "being written", review: "waiting for review", approved: "approved", published: "published", dismissed: "dismissed" }[status];
}

export async function loadPieceScreen(sql: Sql, slug: string, pieceId: string, version?: number | null): Promise<PieceScreen | null> {
  if (!PIECE_ID.test(pieceId)) return null;
  // One flight: the brand, the piece's history, the site's connections and its content API, each found by the brand's
  // address and each under row level security (only those who may send see connections; only those who plan see the API).
  const [found, events, connections, apiRows] = await Promise.all([
    screenOrg(sql, slug),
    sql`
      select e.action, e.created_at, e.by_agency, e.actor = (select auth.uid()) as mine, e.actor is not null as actor_set, e.detail
      from workspace_events e join organizations o on o.id = e.organization_id
      where o.slug = ${slug} and e.piece = ${pieceId}
      order by e.created_at desc limit 50`,
    sql`select c.kind from website_connections c join organizations o on o.id = c.organization_id where o.slug = ${slug} order by c.kind`,
    sql`select a.article_address from content_api a join organizations o on o.id = a.organization_id where o.slug = ${slug}`,
  ]);
  if (!found || !hasWorkspace(found.org.id)) return null;
  const { org, rights, dir } = found;
  const plan = loadPlan(dir);
  const piece = plan?.pieces.find((item) => item.id === pieceId);
  if (!piece) return null;
  noLinks(dir, `content/${pieceId}`);
  const item = planItems(dir).find((entry) => entry.id === pieceId)!;
  const folder = `content/${pieceId}`;

  const versions = listVersions(dir, pieceId);
  const wanted = version ? versions.find((entry) => entry.n === version) : undefined;
  const text = wanted ? readText(dir, `${folder}/${wanted.file}`) : readText(dir, `${folder}/draft.md`);
  let draft: PieceScreen["draft"] = null;
  if (text !== null) {
    const parsed = parseDraft(text);
    draft = {
      title: String(parsed.meta.title ?? ""),
      description: String(parsed.meta.description ?? ""),
      slug: String(parsed.meta.slug ?? ""),
      body: parsed.body,
      words: wordCount(parsed.body),
      metaError: parsed.metaError,
      version: wanted?.n ?? null,
    };
  }
  const shownTo = wanted?.n ?? versions.at(-1)?.n;
  const diffed = shownTo && shownTo > 1 ? versionDiff(dir, pieceId, shownTo - 1, shownTo) : null;
  const scorecard = readJson<Scorecard>(dir, `${folder}/scorecard.json`);
  const info = piece.kind === "refresh" ? improvementInfo(dir, pieceId) : null;
  const was = info?.writtenAt ? parseDraft(pageBefore(dir, pieceId)) : null;
  const comments = readComments(dir, pieceId).map((comment) => parseComment(comment.text, comment.open));
  const images = loadImages(dir, pieceId).flatMap((image) => {
    if (!/^[a-z0-9-]+\.svg$/.test(image.file)) return [];
    const svg = readText(dir, `${folder}/images/${image.file}`);
    return svg ? [{ kind: image.kind, alt: image.alt, src: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, width: image.width, height: image.height }] : [];
  });
  // Self-serve plans (and brands handed over from one) revise through the writing model; other managed brands' drafts are the strategist's.
  const writerModel = org.plan === "local" ? loadWorkspace(dir).settings.schedule.writerModel : org.writes ? (org.plan === "trial" ? TRIAL_LIMITS : PLANS[(org.managedFrom ?? org.plan) as keyof typeof PLANS]).writerModel : "none";

  return {
    org,
    rights,
    piece: { ...item, targetQuestions: piece.targetQuestions.map((question) => question.text), page: piece.page },
    evidence: evidenceLines(piece),
    history: plan?.pages?.find((page) => page.changes.some((change) => change.piece === pieceId) || (piece.page && page.pages.includes(matchKey(piece.page)))) ?? null,
    improvement: info?.writtenAt
      ? {
          kind: info.kind,
          why: info.why,
          page: info.page,
          round: info.round,
          before: was && was.body.trim() ? { title: String(was.meta.title ?? ""), description: String(was.meta.description ?? ""), body: was.body, words: wordCount(was.body) } : null,
          diagnosis: info.diagnosis,
          changes: info.changes,
          steps: handSteps(info),
          putBackBy: plan?.pieces.find((item) => item.fingerprint === `back:${pieceId}` && item.status !== "dismissed")?.id ?? null,
          restores: info.restores ?? null,
        }
      : null,
    improves: piece.kind === "refresh" && !draft ? { onPace: (plan?.pace.improvementsPerWeek ?? 0) > 0, waits: heldImprovement(dir, pieceId)?.reason ?? null } : null,
    draft,
    scorecard,
    versions: versions.map((entry) => ({ n: entry.n, at: entry.at, words: entry.words, passes: entry.passes, byPerson: entry.by === "person" })),
    byPerson: versions.at(-1)?.by === "person",
    handsOffOn:
      org.preferences.handsOffDays && !approvalBlocks(piece, scorecard, item.openComments).length
        ? handsOffDay(dir, piece, org.preferences.handsOffDays, events.filter((row) => row.actor_set).map((row) => new Date(row.created_at).getTime()))
        : null,
    diff: diffed ? { from: diffed.from, to: diffed.to, patch: diffed.patch, added: diffed.stats.added, removed: diffed.stats.removed } : null,
    comments,
    research: readText(dir, `${folder}/research.md`),
    images,
    events: events.map((row) => ({ action: row.action, at: new Date(row.created_at), who: row.mine ? "you" : row.detail?.by === "run" && row.by_agency ? "run" : row.by_agency ? "agency" : "client", detail: row.detail ?? {} })),
    reviseBlocked: writerModel === "none" ? noWriter(org.plan) : org.plan === "local" ? keylessWriter() : null,
    approvalBlocked: approvalBlocks(piece, scorecard, item.openComments),
    needsFacts: Boolean(scorecard?.checks.some((check) => check.id === "brand" && check.status === "fail")),
    site: {
      sent: sentTo(dir, pieceId),
      // Row-level security: only those who may send see the brand's connections at all.
      connected: connections.map((row) => row.kind as string),
      // The same: only those who may plan the brand's content see whether its site reads the content API.
      api: ((row) =>
        row ? { url: info ? info.page : row.article_address && piece.kind === "new_page" ? articleAddressFor(row.article_address, String(parseDraft(readText(dir, `${folder}/draft.md`) ?? "").meta.slug || pieceId), pieceId) : null } : null)(!info || info.source ? apiRows[0] : undefined),
      ...liveState(dir, pieceId),
    },
  };
}

/**
 * A piece's draft as a Word document, made the way the kit's document
 * target makes it (its cover and charts in it, as PNG copies made now),
 * for anyone who can read the brand (nothing is written). Null when the
 * brand or draft isn't theirs to read.
 */
export async function wordDocument(sql: Sql, slug: string, pieceId: string, now = new Date()) {
  if (!PIECE_ID.test(pieceId)) return null;
  const found = await screenOrg(sql, slug);
  if (!found || !hasWorkspace(found.org.id)) return null;
  const piece = loadPlan(found.dir)?.pieces.find((item) => item.id === pieceId);
  if (!piece) return null;
  noLinks(found.dir, `content/${pieceId}`);
  const text = readText(found.dir, `content/${pieceId}/draft.md`);
  if (text === null) return null;
  const draft = parseDraft(text);
  const slugPart = String(draft.meta.slug || pieceId).split("/").filter(Boolean).pop() || pieceId;
  const name = `${slugPart.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "draft"}.docx`;
  // The images answerkit.yaml lets go (as when sending); one that can't be drawn is left out.
  const settingsText = readText(found.dir, FILES.settings);
  const choice = (settingsText !== null ? parseSettings(settingsText).value?.images : null) ?? { covers: "svg" as const, charts: true };
  const { images } = await outgoingImages(found.dir, pieceId, choice);
  const pictures = images.flatMap((image) =>
    image.png ? [{ kind: image.kind, alt: image.alt, png: image.png.png, width: image.png.width, height: image.png.height, ...(image.table !== undefined ? { table: image.table } : {}) }] : [],
  );
  return { name, data: draftDocx({ ...draft.meta, title: draft.meta.title ?? piece.title }, draft.body, { piece: pieceId, now, images: pictures }) };
}

/* ---------- The report ---------- */

/** The address of the report page for a check and a choice (the defaults left out). */
export function reportHref(basePath: string, checkId: string | null, choice: Partial<ReportChoice>, menu: ChoiceMenu | null) {
  const params = new URLSearchParams();
  if (checkId) params.set("check", checkId);
  if (choice.days && menu && choice.days !== menu.days) params.set("days", String(choice.days));
  if (choice.assistant) params.set("assistant", choice.assistant);
  if (choice.topic) params.set("topic", choice.topic);
  const query = params.toString();
  return `${basePath}/report${query ? `?${query}` : ""}`;
}

/* ---------- The site audit and its fixes ---------- */

/** One item of the kit's fix list, in its order of what is at stake, with how far its fix has got. */
export type OrderedFix = {
  id: string;
  title: string;
  /** How bad it is (unfindable, hidden, weakened or polish), and in the kit's words with what fixing it takes. */
  level: OrderedItem["badness"];
  badness: string;
  effort: string;
  /** A rewrite of the page's text: it goes to the content plan as a refresh, not the fix list. */
  rewrite: boolean;
  /** The kit isn't sure: worth checking by eye first. */
  checkFirst: boolean;
  stake: string;
  why: string;
  fix: string;
  confirm: string;
  /** For a fix made once in a template: the pages it covers, such as /blog/. */
  template: string | null;
  pages: { url: string; detail: string | null }[];
  pageCount: number;
  /** From the fix list: to do, sent, done or dismissed (for several pages, the least far along); null when it isn't on it. */
  status: FixRecord["status"] | null;
};

/** The kit's fix list in its order. */
export type AuditOrderView = { explanation: string; items: OrderedFix[] };

/** What changed on the site since the crawl before, most serious first. */
export type AuditChanges = {
  since: string;
  robotsChanged: boolean;
  groups: { kind: string; count: number; items: { url: string; detail: string }[] }[];
  /** Pages whose content changed (counted, not listed). */
  changed: number;
};

/** The fix-list ids an ordered item's fixes carry (as the kit's fixQueue makes them). */
export function fixIds(item: Pick<OrderedItem, "scope" | "pages" | "finding" | "id">) {
  if (item.scope === "site" || !item.pages.length) return [item.finding];
  if (item.scope === "template") return [item.id];
  return item.pages.slice(0, 20).map((page) => `${item.finding}:${page.url}`);
}

const STATUS_ORDER: FixRecord["status"][] = ["open", "sent", "done", "dismissed"];

export function orderedFixes(result: AuditResult, fixes: FixRecord[]): AuditOrderView | null {
  if (!result.order) return null;
  const byId = new Map(fixes.map((fix) => [fix.id, fix.status]));
  return {
    explanation: result.order.explanation,
    items: result.order.items.map((item) => {
      const statuses = fixIds(item).flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
      const status = statuses.length ? STATUS_ORDER.find((candidate) => statuses.includes(candidate)) ?? null : null;
      return {
        id: item.id,
        title: item.title,
        level: item.badness,
        badness: BADNESS[item.badness]?.words ?? item.badness,
        effort: EFFORT_WORDS[item.effort] ?? item.effort,
        rewrite: item.effort === "rewrite",
        checkFirst: item.sure < 1,
        stake: item.stake.text,
        why: item.why,
        fix: item.fix,
        confirm: item.confirm,
        template: item.scope === "template" && item.template ? item.template.replace("*", "") : null,
        pages: item.pages.slice(0, 25).map((page) => ({ url: page.url, detail: page.detail ?? null })),
        pageCount: item.pages.length,
        status,
      };
    }),
  };
}

export function auditChanges(result: AuditResult): AuditChanges | null {
  const changes = result.changes;
  if (!changes) return null;
  const kinds = ["hidden", "broken", "gone", "redirected", "back", "new"];
  return {
    since: changes.since,
    robotsChanged: changes.robotsChanged,
    groups: kinds
      .map((kind) => {
        const items = changes.changes.filter((change) => change.kind === kind);
        return { kind, count: items.length, items: items.slice(0, 15).map((change) => ({ url: change.url, detail: change.detail })) };
      })
      .filter((group) => group.count > 0),
    changed: changes.counts.changed ?? 0,
  };
}

/* ---------- Home: the same screen for everyone ---------- */

/** One line of what happened: from the workspace's history and the last run's steps. */
export type FeedItem = { at: string; text: string; piece: string | null; to: "report" | "audit" | "site" | null };

export type HomeScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  waiting: PlanItem[];
  writing: PlanItem[];
  next: PlanItem[];
  approved: number;
  published: number;
  summary: WorkspaceSummary | null;
  /** The report's lead figure for the usual period to the latest check (saved with every run and action). */
  period: PeriodFigures | null;
  trend: { day: string; rate: number }[];
  rivals: { name: string; rate: number }[];
  lastRunAt: Date | null;
  audit: { day: string; score: number; open: number } | null;
  /** On the free trial: whether setup is done, and where the trial stands. */
  trial: { setupDone: boolean; state: TrialState } | null;
  /** The last eight days, newest first. */
  feed: FeedItem[];
  /** The fix made in the last few days, to do on the site. */
  fix: { title: string; url: string | null } | null;
  /** Writing waits for facts about the brand: a page that compares can't present it yet. */
  needsFacts: boolean;
  /** A website or the content API is connected (known to those who plan the brand's content; true for others, who can't act on it). */
  connected: boolean;
  /** Articles the agency tracks for the brand (managed brands). */
  articles: { id: string; title: string; url: string }[];
  /** For staff: the month's spending. */
  staff: { monthSpendUsd: number } | null;
  /** The next article's day, when one is planned. */
  nextArticle: string | null;
  /** People with access to the brand, for those who manage them (0 for anyone else). */
  members: number;
  /** Set up, and the first run not finished yet: what the live list on Home follows. */
  firstRun: { audit: { state: "running" | "done" | "failed"; pages: number; score: number | null } | null; audited: boolean; questions: number; assistant: string } | null;
};

type HomeRow = TrialRow & {
  last_run: { day?: string; steps?: { job: string; piece?: string; outcome: string; detail: string }[] } | null;
  connections: number;
  api: number;
  members: number;
};

const FEED_DAYS = 8;
const WHO = { you: "You", agency: instance.name, client: "Your team", run: "The daily run" } as const;

/** Whether a piece's latest check failed only for want of facts about the brand (the kit's "brand" check). */
function waitsForFacts(dir: string, pieceId: string) {
  const scorecard = readJson<Scorecard>(dir, `content/${pieceId}/scorecard.json`);
  return Boolean(scorecard?.checks.some((check) => check.id === "brand" && check.status === "fail"));
}

/** A plan date (YYYY-MM-DD) in the feed's words: "Tue 5 Jan". */
function feedDay(date: string) {
  const day = new Date(`${date}T12:00:00Z`);
  return Number.isNaN(day.getTime()) ? date : day.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

/** An answer about a brand, in the feed's words. */
function trackWords(who: string, detail: Record<string, unknown> | null) {
  const brand = typeof detail?.brand === "string" ? detail.brand : "a brand";
  const alias = typeof detail?.alias === "string" ? `“${detail.alias}”` : "a spelling";
  switch (detail?.decision) {
    case "track":
      return `${who} started tracking ${brand}`;
    case "not":
      return `${who} set ${brand} aside: not a competitor`;
    case "alias":
      return `${who} said ${alias} is ${brand}`;
    case "not_alias":
      return `${who} said ${alias} isn't ${brand}`;
    default:
      return `${who} took back an answer about ${brand}`;
  }
}

/** An answer about a question, in the feed's words. */
function questionWords(who: string, detail: Record<string, unknown> | null) {
  const text = typeof detail?.text === "string" ? `“${detail.text.length > 80 ? `${detail.text.slice(0, 78)}…` : detail.text}”` : "a question";
  switch (detail?.decision) {
    case "add":
      return `${who} added a question: ${text}`;
    case "not":
      return `${who} turned down a proposed question`;
    case "pause":
      return `${who} paused ${text}`;
    case "keep":
      return `${who} kept asking ${text}`;
    default:
      return `${who} took back an answer about ${text}`;
  }
}

function feedOf(events: { action: string; piece: string | null; created_at: Date; by_agency: boolean; mine: boolean; detail: Record<string, unknown> | null }[], run: HomeRow["last_run"], runAt: Date | null, titles: Map<string, string>): FeedItem[] {
  const title = (piece: string | null | undefined) => (piece ? `“${titles.get(piece) ?? piece}”` : "a draft");
  /** An improvement by the page's own name: its title says "Improve “…”". */
  const pageName = (piece: string | null | undefined) => `“${(titles.get(piece ?? "") ?? "a page").replace(/^Improve “(.*)”$/, "$1")}”`;
  const items: FeedItem[] = [];
  for (const event of events) {
    const who = event.mine ? WHO.you : event.detail?.by === "run" && event.by_agency ? WHO.run : event.by_agency ? WHO.agency : WHO.client;
    const at = new Date(event.created_at).toISOString();
    const text =
      event.action === "comment" ? `${who} commented on ${title(event.piece)}`
      : event.action === "revise" ? (event.detail?.outcome === "done" ? `${title(event.piece)} was revised${typeof event.detail?.version === "number" ? ` (v${event.detail.version})` : ""}` : null)
      : event.action === "approve" && typeof event.detail?.restores === "string" ? null
      : event.action === "approve" ? (typeof event.detail?.handsOff === "number" ? `${title(event.piece)} was approved for you after ${event.detail.handsOff} days without a comment` : `${who} approved ${title(event.piece)}`)
      : event.action === "edit" ? (event.detail?.changed === false ? null : `${who} changed ${title(event.piece)}${typeof event.detail?.version === "number" ? ` (v${event.detail.version})` : ""}`)
      : event.action === "answer" ? `${who} marked a comment answered on ${title(event.piece)}`
      : event.action === "topic" ? `${who} added a topic: ${title(event.piece)}`
      : event.action === "reschedule" ? (typeof event.detail?.insteadOf === "string" ? `${who} chose ${title(event.piece)} for the week, in place of ${title(event.detail.insteadOf)}` : event.detail?.next ? `${who} asked for ${title(event.piece)} next` : event.detail?.unpinned || typeof event.detail?.date !== "string" ? `${who} let ${title(event.piece)} take its own day` : `${who} moved ${title(event.piece)} to ${feedDay(event.detail.date)}`)
      : event.action === "preferences" ? (event.detail && "handsOffDays" in event.detail ? `${who} changed hands-off approval` : event.detail && "improvementsLive" in event.detail ? `${who} changed how improvements reach your site` : typeof event.detail?.leaveAlone === "string" ? `${who} asked for a page to be left alone` : typeof event.detail?.allow === "string" ? `${who} allowed changes to a page again` : `${who} changed the writing pace`)
      : event.action === "dismiss" ? `${who} skipped ${title(event.piece)}${typeof event.detail?.why === "string" ? `: ${event.detail.why}` : ""}`
      : event.action === "restore" && typeof event.detail?.putBack === "string" ? `${who} put a page back as it was before ${title(event.piece)}`
      : event.action === "restore" ? `${who} brought back ${title(event.piece)}`
      : event.action === "publish" && typeof event.detail?.way === "string" ? `${title(event.piece)} ${event.detail.way === "live" ? "went live on your site" : event.detail.way === "waiting" ? "is waiting on your site for you to publish" : "is ready to put on your site by hand"}`
      : event.action === "publish" ? `${title(event.piece)} was sent to your site as a draft`
      : event.action === "live" ? `${title(event.piece)} went live`
      : event.action === "connect" ? "Your website was connected"
      : event.action === "disconnect" ? "A website connection was removed"
      : event.action === "kit_connect" ? "Your Answerkit workspace arrived"
      : event.action === "track" ? trackWords(who, event.detail)
      : event.action === "question" ? questionWords(who, event.detail)
      : event.action === "statement" ? (event.detail?.decision === "confirm" ? `${who} confirmed a wrong statement` : event.detail?.decision === "right" ? `${who} marked a proposed statement right` : `${who} took back an answer about a statement`)
      : event.action === "site" ? (typeof event.detail?.added === "string" ? `${who} added ${event.detail.added} to your plan` : null)
      : event.action === "kind" ? `${who} ${event.detail?.kind === null ? "took back the kind given to" : "corrected the kind of"} ${typeof event.detail?.address === "string" ? event.detail.address : "a source"}`
      : null;
    const visibility = event.action === "track" || event.action === "question" || event.action === "statement" || event.action === "kind";
    if (text) items.push({ at, text, piece: event.piece, to: event.action === "connect" || event.action === "disconnect" ? "site" : visibility ? "report" : null });
  }
  if (run?.steps && runAt) {
    const at = runAt.toISOString();
    for (const step of run.steps) {
      if (step.outcome !== "done") continue;
      const text =
        step.job === "draft" ? `Wrote ${title(step.piece)}: it's waiting for you`
        : step.job === "improve" ? `Improved ${pageName(step.piece)}: it's waiting for you`
        : step.job === "check" ? "Asked AI assistants your buyers' questions"
        : step.job === "audit" ? "Audited your site"
        : step.job === "fix" ? "Made today's fix for your site"
        : step.job === "topics" ? "Found new topics to write about"
        : step.job === "llms" ? "Updated your llms.txt"
        : step.job === "brief" ? (/change/.test(step.detail) ? "Read your site again: it says something new about you" : null)
        : step.job === "revise" ? `Revised ${title(step.piece)} to answer your comments`
        : null;
      if (text) items.push({ at, text, piece: step.job === "draft" || step.job === "improve" || step.job === "revise" ? (step.piece ?? null) : null, to: step.job === "check" ? "report" : step.job === "audit" || step.job === "fix" ? "audit" : null });
    }
  }
  return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
}

export async function loadHomeScreen(sql: Sql, slug: string): Promise<HomeScreen | null> {
  // One flight: the brand, its workspace row with what the home counts, the last days' history and the tracked articles,
  // each found by the brand's address under row level security.
  const [found, [row], events, articleRows] = await Promise.all([
    screenOrg(sql, slug),
    sql`
      select w.setup_done_at, w.trial_started_at, w.trial_written_before, w.last_run,
             (select count(*)::int from website_connections c where c.organization_id = o.id) as connections,
             (select count(*)::int from content_api a where a.organization_id = o.id) as api,
             (select count(*)::int from public.brand_members(o.id)) as members
      from organizations o left join workspaces w on w.organization_id = o.id
      where o.slug = ${slug}`,
    sql`
      select e.action, e.piece, e.created_at, e.by_agency, e.actor = (select auth.uid()) as mine, e.detail
      from workspace_events e join organizations o on o.id = e.organization_id
      where o.slug = ${slug} and e.created_at > now() - make_interval(days => ${FEED_DAYS})
      order by e.created_at desc limit 30`,
    sql`
      select a.id, a.title, a.url from articles a join organizations o on o.id = a.organization_id
      where o.slug = ${slug} and a.status = 'published'
      order by a.published_on desc nulls last limit 6`,
  ]);
  if (!found) return null;
  const { org, rights, dir, summary, lastRunAt } = found;
  const home = row as HomeRow | undefined;
  const ready = hasWorkspace(org.id);
  const items = ready ? planItems(dir) : [];
  const latest = ready ? (noLinks(dir, "audit"), noLinks(dir, "fixes"), latestAudit(dir)) : null;
  const fixes = ready ? loadFixes(dir).fixes : [];
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = items
    .filter((item) => (item.status === "planned" || item.status === "researched") && item.kind === "new_page")
    .sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
  const trial =
    org.plan === "trial" && ready
      ? { setupDone: Boolean(home?.setup_done_at), state: trialState(dir, home?.trial_started_at ? new Date(home.trial_started_at) : null, new Date(), home?.trial_written_before ?? 0) }
      : null;
  const writing = items.filter((item) => item.status === "writing");
  const needsFacts =
    Boolean(home?.last_run?.steps?.some((step) => step.job === "draft" && step.outcome === "skipped" && /for facts/.test(step.detail))) ||
    (ready && writing.some((item) => item.hasDraft && waitsForFacts(dir, item.id)));
  const recent = fixes
    .filter((fix) => fix.status === "sent" && fix.sentAt && Date.now() - Date.parse(fix.sentAt) < 4 * 86_400_000)
    .sort((a, b) => (b.sentAt ?? "").localeCompare(a.sentAt ?? ""))[0];
  // Older summaries lack the trend: drawn from the kept report once, until the next run saves it.
  const report = summary?.trend === undefined && ready ? (noLinks(dir, "checks"), await latestReport(dir)) : null;
  return {
    org,
    rights,
    waiting: items.filter((item) => item.status === "review"),
    writing,
    next: upcoming.slice(0, 3),
    approved: items.filter((item) => item.status === "approved").length,
    published: items.filter((item) => item.status === "published").length,
    summary,
    // Saved after every run and action (saveSummary); drawn now only for an older summary.
    period: summary?.period !== undefined ? summary.period : report ? periodFigures(report) : null,
    trend: summary?.trend ?? (report ? trendOf(report) : []),
    rivals: summary?.rivals ?? (report ? rivalsOf(report) : []),
    lastRunAt,
    audit: latest ? { day: latest.name.replace(/\.json$/, ""), score: latest.result.score, open: fixes.filter((fix) => fix.status === "open" || fix.status === "sent").length } : null,
    trial,
    feed: feedOf(events as never, home?.last_run ?? null, lastRunAt, new Map(items.map((item) => [item.id, item.title]))),
    fix: recent ? { title: recent.title, url: recent.url } : null,
    needsFacts,
    connected: !rights.plan || (home?.connections ?? 0) + (home?.api ?? 0) > 0,
    articles: articleRows.map((article) => ({ id: article.id as string, title: (article.title as string | null) ?? article.url, url: article.url as string })),
    staff: rights.staff ? { monthSpendUsd: summary?.monthSpendUsd ?? 0 } : null,
    nextArticle: upcoming.find((item) => item.date && item.date >= today)?.date ?? upcoming[0]?.date ?? null,
    members: home?.members ?? 0,
    firstRun:
      ready && org.writes && org.plan !== "local" && found.setupDone && !lastRunAt
        ? {
            audit: found.firstAudit ? { state: found.firstAudit.state, pages: found.firstAudit.pages, score: found.firstAudit.score ?? null } : null,
            audited: Boolean(latest),
            questions: Math.min(loadWorkspace(dir).questions.filter((question) => !question.paused).length, org.plan === "trial" ? TRIAL_LIMITS.questions : Infinity),
            assistant: org.plan === "trial" ? "ChatGPT and Google" : "AI assistants",
          }
        : null,
  };
}

/* ---------------------------------------------------------------
   Changes. Each is called by the server only after the database, asked
   as the signed-in user, allowed it (lib/server/draft-actions.ts), with
   the organization id the database returned.
   --------------------------------------------------------------- */

export type Actor = { userId: string; byAgency: boolean };

/** Works on the workspace holding its lock; refuses one that holds a key file. */
export async function onWorkspace<T>(sql: Sql, organizationId: string, holder: string, work: (dir: string) => Promise<T> | T, waitMs = 5_000) {
  if (!hasWorkspace(organizationId)) throw new DraftRefused("This brand has no workspace yet.");
  const dir = workspaceDir(organizationId);
  return withWorkspaceLock(sql, organizationId, holder, async () => {
    const keys = keyFilesIn(dir);
    if (keys.length) throw new WorkspaceAccessError(`The workspace holds files that look like keys (${keys.join(", ")}).`);
    return work(dir);
  }, { waitMs });
}

export function planPiece(dir: string, pieceId: string) {
  if (!PIECE_ID.test(pieceId)) throw new DraftRefused("There's no such piece.");
  noLinks(dir, `content/${pieceId}`);
  const piece = loadPlan(dir)?.pieces.find((item) => item.id === pieceId);
  if (!piece) throw new DraftRefused("There's no such piece in the plan.");
  return piece;
}

/** The daily run, in the history: no person, this server's service (its events say `by: "run"`). */
export const RUN_ACTOR = { userId: null, byAgency: true } as const;

/** Who did what, kept in the database (the workspace's files don't say who). */
export async function record(sql: Sql, organizationId: string, actor: Actor | typeof RUN_ACTOR, action: string, piece: string | null, detail: Record<string, unknown>) {
  await withRetry(() => sql`
    insert into workspace_events (organization_id, actor, by_agency, action, piece, detail)
    values (${organizationId}, ${actor.userId}, ${actor.byAgency}, ${action}, ${piece}, ${sql.json(detail as never)})`);
}

/** The kit's refusals (a piece that can't change, a plan change that can't be made), said to the person as they are. */
export const kitError = (error: unknown) => {
  if (error instanceof PieceError || error instanceof PlanChangeError) return new DraftRefused(error.message);
  return error;
};

/** `answerkit comment <piece> "..."`, from the browser. */
export async function commentOnPiece(sql: Sql, organizationId: string, pieceId: string, text: string, actor: Actor, now = new Date()) {
  const words = text.replace(/\s+/g, " ").trim();
  if (words.length < 2) throw new DraftRefused("Write what should change.");
  if (words.length > 2000) throw new DraftRefused("Keep a comment under 2,000 characters; split it into two if you need to.");
  const line = await onWorkspace(sql, organizationId, `comment ${pieceId}`, (dir) => {
    const piece = planPiece(dir, pieceId);
    if (piece.status !== "review" && piece.status !== "writing") throw new DraftRefused(`Only a draft being written or waiting for review takes comments (this one is ${statusWords(piece.status)}).`);
    try {
      return commentPiece(dir, pieceId, words, now).line;
    } catch (error) {
      throw kitError(error);
    }
  });
  await record(sql, organizationId, actor, "comment", pieceId, { text: words });
  return line;
}

/**
 * Why no writing model answers comments: on a server, a managed brand's
 * strategist does; on the person's own computer their settings say none.
 */
function noWriter(plan: PlanKey | null) {
  return plan === "local"
    ? "No writing model is set (writer_model under schedule: in answerkit.yaml). Your coding agent can answer your comments: ask it to revise this draft."
    : "Drafts for this brand are revised by your strategist, who answers your comments.";
}

/** On the person's own computer: the writing model needs a key of theirs. Null when there is one. */
function keylessWriter() {
  loadEnv();
  return process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY ? null : "The writing model needs an OpenAI or OpenRouter key: add one in Settings → Providers. Or ask your coding agent to revise this draft from your comments.";
}

/**
 * The plan's limits must be in answerkit.yaml before the kit spends
 * anything (a run writes them each morning). Leaves the file alone when
 * it already says what the plan allows, so the workspace stays as the
 * kit left it; otherwise writes the plan's settings, as a run would.
 * On the person's own computer the file is theirs, and never written.
 */
function settingsForPlan(dir: string, limits: Limits) {
  if (isLocal()) return;
  const file = path.join(dir, FILES.settings);
  const current = fs.existsSync(file) ? parseSettings(fs.readFileSync(file, "utf8")).value : null;
  const matches =
    current &&
    current.caps.perRunUsd <= limits.caps.perRunUsd &&
    current.caps.perMonthUsd <= limits.caps.perMonthUsd &&
    current.schedule.writerModel === limits.writerModel;
  if (!matches) fs.writeFileSync(file, hostedSettingsYaml(limits, { trackToday: null }));
}

/**
 * Why the writing model can't work for this brand now (it costs us): a
 * paused workspace, or a trial that's over. Null when it can.
 */
function writingStopped(dir: string, row: { plan: string; status: string; paused_by: string | null; trial_started_at: Date | string | null; trial_written_before?: number | null }) {
  if (row.status === "paused") {
    return row.paused_by === "billing"
      ? "Work is paused because the plan ended or a payment didn't go through. Choose a plan on the Billing page to continue."
      : `Work on this brand is paused by ${instance.name} for now.`;
  }
  if (row.plan === "trial") {
    const trial = trialState(dir, row.trial_started_at ? new Date(row.trial_started_at) : null, new Date(), row.trial_written_before ?? 0);
    if (trial.over) return `The free trial is over (${trial.why}). Choose a plan to keep revising drafts.`;
  }
  return null;
}

/** Why a revision can't start now (checked before it's run in the background), or null. */
export async function reviseRefusal(sql: Sql, organizationId: string, pieceId: string) {
  const [row] = await withRetry(() => sql`
    select w.plan, w.status, w.paused_by, w.trial_started_at, w.trial_written_before,
           (select holder from workspace_locks l where l.organization_id = w.organization_id and l.locked_until > now()) as busy
    from workspaces w where w.organization_id = ${organizationId}`);
  if (!row || !hasWorkspace(organizationId)) return "This brand has no workspace yet.";
  if ((await limitsFor(sql, organizationId, row.plan as PlanKey)).writerModel === "none") return noWriter(row.plan as PlanKey);
  const keyless = row.plan === "local" ? keylessWriter() : null;
  if (keyless) return keyless;
  const stopped = writingStopped(workspaceDir(organizationId), row as never);
  if (stopped) return stopped;
  if (row.busy) return String(row.busy).startsWith(`revise ${pieceId}`) ? "It's being revised now. Reload in a minute." : "Your workspace is busy (a scheduled run or another change). Try again in a few minutes.";
  const dir = workspaceDir(organizationId);
  const piece = planPiece(dir, pieceId);
  if (piece.status !== "review" && piece.status !== "writing") return `Only a draft being written or waiting for review is revised (this one is ${statusWords(piece.status)}).`;
  if (!fs.existsSync(path.join(pieceDir(dir, pieceId), "draft.md"))) return "There's no draft to revise yet.";
  if (!readComments(dir, pieceId).some((comment) => comment.open)) return "There are no open comments to answer. Add one first.";
  return null;
}

export type ReviseOptions = { now?: Date; writer?: Writer | null; waitMs?: number };

/** `answerkit revise <piece>`, from the browser: the writing model answers the open comments, within the plan's caps. */
export async function revisePieceNow(sql: Sql, organizationId: string, pieceId: string, actor: Actor, options: ReviseOptions = {}): Promise<Revision> {
  const now = options.now ?? new Date();
  const [row] = await withRetry(() => sql`select plan, status, paused_by, trial_started_at, trial_written_before from workspaces where organization_id = ${organizationId}`);
  if (!row) throw new DraftRefused("This brand has no workspace yet.");
  const limits = await limitsFor(sql, organizationId, row.plan as PlanKey);
  if (limits.writerModel === "none") throw new DraftRefused(noWriter(row.plan as PlanKey));
  const stopped = hasWorkspace(organizationId) ? writingStopped(workspaceDir(organizationId), row as never) : null;
  if (stopped) throw new DraftRefused(stopped);
  const result = await onWorkspace(sql, organizationId, `revise ${pieceId}`, async (dir) => {
    planPiece(dir, pieceId);
    settingsForPlan(dir, limits);
    let writer = options.writer;
    if (writer === undefined) {
      loadEnv(); // the server's keys, into this process's environment
      useEnvFile(null); // and never a workspace's .env (in local mode loadEnv has just read it)
      writer = apiWriter(limits.writerModel);
    }
    try {
      return await revisePiece(dir, pieceId, { writer, model: limits.writerModel, now });
    } catch (error) {
      throw kitError(error);
    }
  }, options.waitMs);
  await record(sql, organizationId, actor, "revise", pieceId, {
    outcome: result.outcome,
    detail: result.detail,
    version: result.version,
    answered: result.answered,
    passes: result.passes,
    spentUsd: Number(result.spentUsd.toFixed(6)),
  });
  if (result.spentUsd > 0) await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return result;
}

/** `answerkit plan <piece> --status approved`, from the browser, once nothing stands in the way. */
export async function approvePiece(sql: Sql, organizationId: string, pieceId: string, actor: Actor, now = new Date()) {
  let recorded: Promise<void> | null = null;
  const piece = await onWorkspace(sql, organizationId, `approve ${pieceId}`, (dir) => {
    const current = planPiece(dir, pieceId);
    const scorecard = readJson<Scorecard>(dir, `content/${pieceId}/scorecard.json`);
    const open = readComments(dir, pieceId).filter((comment) => comment.open).length;
    const blocks = approvalBlocks(current, scorecard, open);
    if (blocks.length) throw new DraftRefused(`It can't be approved yet: ${blocks.join("; ")}.`);
    let changed: Piece;
    try {
      changed = changePiece(dir, pieceId, { status: "approved" }, now);
    } catch (error) {
      throw kitError(error);
    }
    // Who approved it is written while the lock is given back, not after: one round trip fewer.
    recorded = record(sql, organizationId, actor, "approve", pieceId, {});
    recorded.catch(() => {});
    return changed;
  });
  await Promise.all([recorded, saveSummary(sql, organizationId, workspaceDir(organizationId), now)]);
  return piece;
}

/**
 * A changed kit applied to a workspace: each draft waiting for
 * review is checked again by the current editor (one that no longer
 * passes goes back to being written, and the next run revises or waits
 * as the kit decides), and the plan is refreshed, so its titles and
 * order follow the kit. No AI, no network: the editor runs offline.
 */
export async function refreshWorkspace(sql: Sql, organizationId: string, now = new Date()) {
  const result = await onWorkspace(
    sql,
    organizationId,
    "refresh",
    async (dir) => {
      const brand = loadWorkspace(dir).profile.name;
      const rechecked: { piece: string; passes: boolean; failed: string[] }[] = [];
      for (const piece of loadPlan(dir)?.pieces.filter((item) => item.status === "review" && fs.existsSync(path.join(pieceDir(dir, item.id), "draft.md"))) ?? []) {
        const edited = await editPiece(dir, piece.id, { offline: true, now });
        if (!edited.scorecard.passes) setPieceStatus(dir, piece.id, "writing", now, brand);
        rechecked.push({ piece: piece.id, passes: edited.scorecard.passes, failed: edited.scorecard.checks.filter((check) => check.status === "fail").map((check) => check.id) });
      }
      const made = await makePlan(dir, { now });
      return { rechecked, pieces: made.plan.pieces.length };
    },
    60_000,
  );
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return result;
}

const DISMISSABLE: PieceStatus[] = ["planned", "researched", "writing", "review"];

/**
 * `answerkit plan <piece> --skip "<why>"`: the piece is dropped from the
 * plan (its files stay), and the reason is kept with the owner's other
 * answers, so the next plan and topic pick know it.
 */
export async function dismissPiece(sql: Sql, organizationId: string, pieceId: string, why: string, actor: Actor, now = new Date()) {
  let from: PieceStatus = "planned";
  const piece = await onWorkspace(sql, organizationId, `dismiss ${pieceId}`, (dir) => {
    const current = planPiece(dir, pieceId);
    if (!DISMISSABLE.includes(current.status)) throw new DraftRefused(`A piece that's ${statusWords(current.status)} can't be skipped.`);
    from = current.status;
    try {
      return skipPiece(dir, pieceId, why, now);
    } catch (error) {
      throw kitError(error);
    }
  });
  await record(sql, organizationId, actor, "dismiss", pieceId, { from, why: piece.skipped?.why ?? why });
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return piece;
}

/**
 * Brings a skipped piece back, and takes back the skip: to review if its draft passes the
 * editor, to writing if it has a draft that doesn't yet, else to planned
 * (`answerkit plan <piece> --status ...`).
 */
export async function restorePiece(sql: Sql, organizationId: string, pieceId: string, actor: Actor, now = new Date()) {
  let to: PieceStatus = "planned";
  await onWorkspace(sql, organizationId, `restore ${pieceId}`, (dir) => {
    const current = planPiece(dir, pieceId);
    if (current.status !== "dismissed") throw new DraftRefused("Only a skipped piece can be brought back.");
    const hasDraft = fs.existsSync(path.join(pieceDir(dir, pieceId), "draft.md"));
    const scorecard = readJson<Scorecard>(dir, `content/${pieceId}/scorecard.json`);
    to = hasDraft ? (scorecard?.passes ? "review" : "writing") : "planned";
    try {
      const back = changePiece(dir, pieceId, { status: to }, now);
      // Wanted again: its topic may be proposed again too.
      takeBackSkip(dir, current);
      return back;
    } catch (error) {
      throw kitError(error);
    }
  });
  await record(sql, organizationId, actor, "restore", pieceId, { to });
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
}
