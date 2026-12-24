import fs from "node:fs";
import path from "node:path";
import { parseDocument } from "yaml";
import { loadPlan, type PieceStatus } from "../planning/plan.ts";
import { appendLog } from "../workspace/files.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { parseDraft, plain } from "./draft.ts";
import { editPiece, PieceError } from "./edit.ts";
import type { LinkStatus, Scorecard } from "./editor.ts";
import { COMMENTS_FILE, DRAFT_FILE, listVersions, pieceDir, readComments, type Version } from "./pieces.ts";
import { setPieceStatus } from "./revise.ts";

/* ---------------------------------------------------------------
   A person's own changes to a draft: the text changed by hand, kept as a
   version marked as theirs, checked by the editor like any other; and a
   comment ticked by hand when the change answers it. The commands
   (`edit --by-hand`, `comment --done`) and anything else that works on a
   workspace for its owner, such as a hosted service's screens, call
   these, so the workspace ends up the same whichever was used.
   --------------------------------------------------------------- */

/** What a person changed: the whole file, or its title, description and body (the rest of the header kept). */
export type HandEdit = { text?: string; title?: string; description?: string; body?: string };

const HEADER = /^---\n([\s\S]*?)\n---[ \t]*(\n|$)/;
const lf = (text: string) => text.replace(/\r\n?/g, "\n");
const ended = (text: string) => `${text.replace(/\s+$/, "")}\n`;
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The draft with a person's changes. Only the fields that changed are
 * written; the header's other fields, its comments and the file's line
 * endings stay as they were.
 */
export function editedDraft(current: string, change: HandEdit): string {
  const eol = current.includes("\r\n") ? "\r\n" : "\n";
  const back = (text: string) => (eol === "\n" ? text : text.replace(/\n/g, eol));
  if (change.text !== undefined) return back(ended(lf(change.text)));
  const normal = lf(current.replace(/^\uFEFF/, ""));
  const header = normal.match(HEADER);
  let head = header ? header[1] : null;
  let body = header ? normal.slice(header[0].length) : normal;
  const { meta, metaError } = parseDraft(normal);
  const title = change.title === undefined ? undefined : oneLine(change.title);
  const description = change.description === undefined ? undefined : oneLine(change.description);
  const retitled = title !== undefined && title !== String(meta.title ?? "");
  const described = description !== undefined && description !== String(meta.description ?? "");
  if (retitled || described) {
    if (metaError) throw new PieceError(`The draft's header can't be read (${metaError}), so its title can't be changed on its own: change the whole file.`);
    const doc = parseDocument(head ?? "");
    if (retitled) doc.set("title", title);
    if (described) doc.set("description", description);
    head = doc.toString().replace(/\n+$/, "");
  }
  if (change.body !== undefined) body = `\n${ended(lf(change.body).replace(/^\n+/, ""))}`;
  return back(head === null ? body.replace(/^\n/, "") : `---\n${head}\n---\n${body}`);
}

function draftPiece(workspace: string, id: string, doing: string) {
  const piece = loadPlan(workspace)?.pieces.find((item) => item.id === id) ?? null;
  if (!piece) throw new PieceError(`There's no piece called ${id} in the plan.`);
  if (piece.kind !== "new_page") {
    throw new PieceError(piece.kind === "refresh" ? `${id} changes an existing page: change content/${id}/page file, then check it (npx answerkit edit ${id}).` : `${id} is a placement brief, not a draft.`);
  }
  if (piece.status !== "writing" && piece.status !== "review") throw new PieceError(`${id} is ${piece.status}; only a draft being written or waiting for review is ${doing}.`);
  const file = path.join(pieceDir(workspace, id), DRAFT_FILE);
  if (!fs.existsSync(file)) throw new PieceError(`There's no draft for ${id} yet.`);
  return { piece, file };
}

/** The open comments these numbers name (from 1, as they're listed); refused, before anything changes, if one isn't. */
function openComments(workspace: string, id: string, numbers: number[]) {
  const comments = readComments(workspace, id);
  const wanted = [...new Set(numbers)];
  for (const n of wanted) {
    const comment = comments[n - 1];
    if (!Number.isInteger(n) || !comment) throw new PieceError(`${id} has no comment ${n} (it has ${comments.length}).`);
    if (!comment.open) throw new PieceError(`Comment ${n} on ${id} is already answered.`);
  }
  return { comments, wanted };
}

/** Ticks open comments (numbered from 1, as they're listed) with the version that answers them. */
function tick(workspace: string, id: string, numbers: number[], version: number, note: string) {
  const { comments, wanted } = openComments(workspace, id, numbers);
  if (!wanted.length) return 0;
  const file = path.join(pieceDir(workspace, id), COMMENTS_FILE);
  const eol = fs.readFileSync(file, "utf8").includes("\r\n") ? "\r\n" : "\n";
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  for (const n of wanted) {
    const at = comments[n - 1].line - 1;
    lines[at] = lines[at].replace("- [ ]", "- [x]").replace(/\s*$/, ` → v${version}: ${note}`);
  }
  fs.writeFileSync(file, lines.join(eol));
  return wanted.length;
}

export type SavedEdit = {
  /** Whether the draft's text changed (if not, no new version). */
  changed: boolean;
  version: Version;
  scorecard: Scorecard;
  /** review when it passes the editor, writing when it doesn't yet. */
  status: PieceStatus;
  /** Comments the change answers, ticked. */
  answered: number;
  file: string;
};

/**
 * `answerkit edit <piece> --by-hand`: a person's change to a draft. The
 * draft is written, the editor checks it, and a new version is kept and
 * marked as theirs; comments it answers are ticked with that version. It
 * then waits for review if it passes the editor, or stays being written
 * until it does (the scorecard says what's left).
 */
export async function saveEdit(
  workspace: string,
  id: string,
  change: HandEdit,
  options: { answers?: number[]; offline?: boolean; checkLink?: (url: string) => Promise<LinkStatus>; now?: Date } = {},
): Promise<SavedEdit> {
  const now = options.now ?? new Date();
  const { file } = draftPiece(workspace, id, "changed by hand");
  const current = fs.readFileSync(file, "utf8");
  const next = editedDraft(current, change);
  if (!plain(parseDraft(next).body)) throw new PieceError("The draft would have nothing in it.");
  // The comments it answers are checked first: a refusal leaves the draft as it was.
  openComments(workspace, id, options.answers ?? []);
  const changed = next !== current;
  if (changed) fs.writeFileSync(file, next);
  let edited = await editPiece(workspace, id, { offline: options.offline, checkLink: options.checkLink, now, by: changed ? "person" : undefined });
  const answered = tick(workspace, id, options.answers ?? [], edited.version.n, "changed by hand");
  // Checked again without the comments it answered (the same version: the draft didn't change).
  if (answered) edited = await editPiece(workspace, id, { offline: options.offline, checkLink: options.checkLink, now });
  const status: PieceStatus = edited.scorecard.passes ? "review" : "writing";
  setPieceStatus(workspace, id, status, now, loadWorkspace(workspace).profile.name || "your business");
  const { counts } = edited.scorecard;
  appendLog(workspace, { command: "edit", piece: id, by: "person", version: edited.version.n, passes: edited.scorecard.passes, fail: counts.fail, warn: counts.warn, ...(answered ? { answered } : {}) }, now);
  return { changed, version: edited.version, scorecard: edited.scorecard, status, answered, file };
}

/**
 * `answerkit comment <piece> --done <n>`: ticks an open comment by hand
 * (numbered from 1, as they're listed), with what answered it, against
 * the latest version.
 */
export function answerComment(workspace: string, id: string, n: number, note = "answered by hand", now = new Date()) {
  draftPiece(workspace, id, "answered");
  const version = listVersions(workspace, id).at(-1)?.n;
  if (!version) throw new PieceError(`${id} has no version yet: check it first (npx answerkit edit ${id}).`);
  const words = oneLine(note) || "answered by hand";
  tick(workspace, id, [n], version, words.slice(0, 300));
  appendLog(workspace, { command: "comment", piece: id, done: n }, now);
  return { version, comment: readComments(workspace, id)[n - 1] };
}
