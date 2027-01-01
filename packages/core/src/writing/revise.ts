import fs from "node:fs";
import { matchKey } from "../audit/order.ts";
import path from "node:path";
import { planMarkdown, updatePiece } from "../planning/make.ts";
import { loadPlan, savePlan, type Piece, type PieceStatus } from "../planning/plan.ts";
import { keywords, matches, sitePages, type OwnPage } from "../planning/research.ts";
import { FileCheckStore } from "../tracking/file-store.ts";
import { monthStart } from "../tracking/run.ts";
import { briefOf, type BriefPart } from "../brief/record.ts";
import { spendOf } from "../tracking/store.ts";
import { loggedSpend } from "../unattended/spending.ts";
import { appendLog, FILES } from "../workspace/files.ts";
import { loadWorkspace, type Workspace } from "../workspace/load.ts";
import { reviseWithApi, writingWorstCase, type Writer, type WritingMaterial } from "./api-writer.ts";
import { editPiece, PieceError } from "./edit.ts";
import type { LinkStatus } from "./editor.ts";
import { formatId, loadFormats } from "./formats.ts";
import { improvementInfo, reviseImprovement } from "./improve.ts";
import { addComment, COMMENTS_FILE, DRAFT_FILE, pieceDir, readComments, type Comment } from "./pieces.ts";

/* ---------------------------------------------------------------
   The owner's side of a draft: comments, revisions that answer them,
   and decisions (approve, dismiss). The commands (`comment`, `revise`,
   `plan <piece> --status`) and anything else that works on a workspace
   for its owner, such as a hosted service's screens, call these, so the
   workspace ends up the same whichever was used.
   --------------------------------------------------------------- */

/** What a comment asks, without the date and version it was written on ("2026-12-04 10:30, on v2: "). */
export function commentText(comment: Pick<Comment, "text">) {
  return comment.text.replace(/^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?(?:, on v\d+)?:\s*/, "");
}

/** The open comments on a piece, as the writer is given them. */
export function openComments(workspace: string, id: string) {
  return readComments(workspace, id).filter((comment) => comment.open).map(commentText);
}

function planPiece(workspace: string, id: string) {
  const piece = loadPlan(workspace)?.pieces.find((item) => item.id === id) ?? null;
  if (!piece) throw new PieceError(`There's no piece called ${id} in the plan.`);
  return piece;
}

/** Adds an owner's comment on a piece and logs it (`answerkit comment`). */
export function commentPiece(workspace: string, id: string, text: string, now = new Date()) {
  planPiece(workspace, id);
  const words = text.replace(/\s+/g, " ").trim();
  if (!words) throw new PieceError("The comment is empty.");
  const added = addComment(workspace, id, words, now);
  appendLog(workspace, { command: "comment", piece: id }, now);
  return added;
}

/** Changes a piece's status or date in the plan and logs it (`answerkit plan <piece> --status ...`). */
export function changePiece(workspace: string, id: string, change: { status?: PieceStatus; date?: string | null }, now = new Date()) {
  const result = updatePiece(workspace, id, change, now);
  if (!result) throw new PieceError("There's no plan yet.");
  if (!result.piece) throw new PieceError(`There's no piece called ${id} in the plan.`);
  appendLog(workspace, { command: "plan", piece: id, status: result.piece.status, date: result.piece.date }, now);
  return result.piece;
}

/** Sets a piece's status without re-dating the rest of the plan, as runs do while writing. */
export function setPieceStatus(workspace: string, id: string, status: PieceStatus, now: Date, brand: string) {
  const plan = loadPlan(workspace);
  if (!plan) return;
  const updated = { ...plan, updatedAt: now.toISOString(), pieces: plan.pieces.map((item) => (item.id === id ? { ...item, status, updatedAt: now.toISOString() } : item)) };
  savePlan(workspace, updated, planMarkdown(updated, brand, now));
}

/** The most of the site's own pages the writer is told about. */
const OWN_PAGES = 40;

/** The site's pages a piece could link to: all of them on a small site, those nearest its topic on a large one. */
function nearestPages(pages: OwnPage[], piece: Piece) {
  if (pages.length <= OWN_PAGES) return pages;
  const terms = keywords([piece.title, ...piece.targetQuestions.map((question) => question.text)].join(" "));
  const near = (page: OwnPage) => matches(terms, `${page.title} ${page.headings.join(" ")}`).length + (page.kind === "pricing" || page.kind === "offer" ? 1 : 0);
  return pages.map((page, index) => ({ page, index, score: near(page) })).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, OWN_PAGES).map((item) => item.page);
}

/** The page a piece goes with comes first among those it links to, known to the site's crawl or not. */
function withPartner(pages: { url: string; title: string }[], piece: Piece) {
  const partner = (piece.evidence as { around?: { page: string; title: string } }).around;
  return partner ? [{ url: partner.page, title: `${partner.title} (this page goes with it: link to it)` }, ...pages.filter((page) => matchKey(page.url) !== matchKey(partner.page))] : pages;
}

/** The brief's lines on what is sold, who buys and why, for the writer. A guess nobody has confirmed is left out. */
function briefForWriter(workspace: string, loaded: Workspace) {
  const { offers, customers, whyUs, notFor } = loaded.profile;
  if (!offers && !customers && !whyUs && !notFor) return [];
  const lines = briefOf(workspace, loaded).lines.filter((line) => line.from !== "guess");
  const part = (title: string, name: BriefPart) => {
    const own = lines.filter((line) => line.part === name);
    return own.length ? [`${title}:`, ...own.map((line) => `- ${line.text}`)] : [];
  };
  return [...part("WHAT IT SELLS (true, and may be said)", "offers"), ...part("WHO BUYS", "customers"), ...part("WHY THEY CHOOSE IT (true, and may be said)", "why"), ...part("WHO IT ISN'T FOR", "not_for")];
}

/** What the API writer is given for a piece: its research pack, the fact base, the voice and the site's own pages. */
export function writingMaterial(workspace: string, loaded: Workspace): (piece: Piece) => WritingMaterial {
  const { formats } = loadFormats(workspace);
  const pages = sitePages(workspace);
  const read = (file: string) => {
    try {
      return fs.readFileSync(path.join(workspace, file), "utf8");
    } catch {
      return "";
    }
  };
  const brief = briefForWriter(workspace, loaded);
  return (piece) => ({
    piece,
    profile: loaded.profile,
    format: formats.get(formatId(piece.format) ?? "") ?? formats.get("answer-page") ?? null,
    language: loaded.profile.languages[0] ?? "en",
    research: read(path.join("content", piece.id, "research.md")),
    facts: read(FILES.facts),
    voice: read(FILES.voice),
    ...(brief.length ? { brief } : {}),
    ownPages: withPartner(nearestPages(pages, piece).map((page) => ({ url: page.url, title: page.title })), piece),
  });
}

/** Logs what one writing call spent: it counts against the caps with the checks. */
export function logWriting(workspace: string, piece: string, model: string, spentUsd: number, kind: string, now: Date) {
  appendLog(workspace, { command: "write", piece, kind, model, spentUsd: Number(spentUsd.toFixed(6)) }, now);
}

export type Polishing = {
  workspace: string;
  writer: Writer | null;
  /** The most one writing call can cost. */
  worst: number;
  /** What may still be spent. */
  cap: () => number;
  material: (piece: Piece) => WritingMaterial;
  now: Date;
  checkLink?: (url: string) => Promise<LinkStatus>;
};

/**
 * Runs the editor on a piece's draft; if it fails, or there are comments
 * to answer, asks the writer to revise it, up to twice. Comments answered
 * are ticked, with what changed and in which version.
 */
export async function polishDraft(context: Polishing, piece: Piece, comments: string[]) {
  const { workspace, writer, now } = context;
  const edit = () => editPiece(workspace, piece.id, { offline: !context.checkLink, checkLink: context.checkLink, now });
  let edited = await edit();
  let spent = 0;
  for (let round = 0; round < 2 && writer && (!edited.scorecard.passes || comments.length); round++) {
    if (context.worst > context.cap()) break;
    const draftFile = path.join(pieceDir(workspace, piece.id), DRAFT_FILE);
    const asked = { ...context.material(piece), draft: fs.readFileSync(draftFile, "utf8"), findings: edited.scorecard.checks, comments };
    const improves = improvementInfo(workspace, piece.id);
    const revised = improves ? await reviseImprovement(writer, workspace, improves, asked) : await reviseWithApi(writer, asked);
    spent += revised.costUsd;
    logWriting(workspace, piece.id, revised.model, revised.costUsd, "revise", now);
    fs.writeFileSync(draftFile, revised.draft);
    if (comments.length) {
      // Tick the comments it answered, with what changed and in which version.
      const file = path.join(pieceDir(workspace, piece.id), COMMENTS_FILE);
      let text = fs.readFileSync(file, "utf8");
      const open = readComments(workspace, piece.id).filter((comment) => comment.open);
      const nextVersion = edited.version.n + 1;
      open.forEach((comment, index) => {
        const change = revised.changes[index] ?? "revised";
        const lines = text.split("\n");
        lines[comment.line - 1] = lines[comment.line - 1].replace("- [ ]", "- [x]").replace(/\s*$/, ` → v${nextVersion}: ${change}`);
        text = lines.join("\n");
      });
      fs.writeFileSync(file, text);
      comments = [];
    }
    edited = await edit();
  }
  return { edited, spent };
}

export type Revision = {
  outcome: "done" | "stopped" | "skipped";
  detail: string;
  /** The draft's version after the revision. */
  version: number | null;
  passes: boolean | null;
  /** Comments answered. */
  answered: number;
  spentUsd: number;
};

/**
 * `answerkit revise <piece>`: revises a draft through the API to answer
 * the owner's open comments (and whatever the editor still finds), within
 * the caps in answerkit.yaml, as a scheduled run does on writing days.
 * The draft then waits for the owner again, or, if it doesn't pass the
 * editor yet, for another revision.
 */
export async function revisePiece(
  workspace: string,
  id: string,
  options: { writer: Writer | null; model: string; now?: Date; checkLink?: (url: string) => Promise<LinkStatus> },
): Promise<Revision> {
  const now = options.now ?? new Date();
  const piece = planPiece(workspace, id);
  if (!fs.existsSync(path.join(pieceDir(workspace, id), DRAFT_FILE))) throw new PieceError(`There's no draft for ${id} yet.`);
  if (piece.status !== "review" && piece.status !== "writing") throw new PieceError(`${id} is ${piece.status}; only a draft being written or waiting for review is revised.`);
  const comments = openComments(workspace, id);
  const skip = (detail: string): Revision => ({ outcome: "skipped", detail, version: null, passes: null, answered: 0, spentUsd: 0 });
  if (!comments.length) return skip("there are no open comments to answer");
  if (!options.writer) return skip("there's no writer: no OpenAI or OpenRouter key, or writer_model is none");

  const loaded = loadWorkspace(workspace);
  const since = monthStart(now);
  const store = new FileCheckStore(workspace);
  let checksThisMonth = 0;
  for (const check of await store.listChecks()) checksThisMonth += spendOf(await store.light(check), since).total;
  const loggedBefore = loggedSpend(workspace, since);
  const cap = () => {
    const thisRun = loggedSpend(workspace, since) - loggedBefore;
    return Math.max(0, Math.min(loaded.settings.caps.perRunUsd - thisRun, loaded.settings.caps.perMonthUsd - checksThisMonth - loggedSpend(workspace, since)));
  };
  const worst = writingWorstCase(options.model);
  if (worst > cap()) {
    const stopped: Revision = { outcome: "stopped", detail: "revising it could go over the spending cap", version: null, passes: null, answered: 0, spentUsd: 0 };
    appendLog(workspace, { command: "revise", piece: id, outcome: stopped.outcome, answered: 0, spentUsd: 0 }, now);
    return stopped;
  }

  const brand = loaded.profile.name || "your business";
  const { edited, spent } = await polishDraft(
    { workspace, writer: options.writer, worst, cap, material: writingMaterial(workspace, loaded), now, checkLink: options.checkLink },
    piece,
    comments,
  );
  const passes = edited.scorecard.passes;
  setPieceStatus(workspace, id, passes ? "review" : "writing", now, brand);
  const result: Revision = {
    outcome: passes ? "done" : "stopped",
    detail: `v${edited.version.n} answers ${comments.length} comment(s)${passes ? "" : ", but doesn't pass the editor yet"}`,
    version: edited.version.n,
    passes,
    answered: comments.length,
    spentUsd: spent,
  };
  appendLog(workspace, { command: "revise", piece: id, outcome: result.outcome, version: result.version, answered: result.answered, passes, spentUsd: Number(spent.toFixed(6)) }, now);
  return result;
}
