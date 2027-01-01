import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CONTENT_DIR, type Piece } from "../planning/plan.ts";
import { unifiedDiff } from "./diff.ts";
import type { Format } from "./formats.ts";

/**
 * A piece's working files, beside its research pack:
 *
 *   content/<piece>/
 *     research.md        the research pack (answerkit research)
 *     draft.md           the draft (written by the agent)
 *     scorecard.json     the automatic editor's last verdict
 *     versions/v1.md ... every version the editor saw, kept
 *     versions.json      when each was made, its size and verdict
 *     comments.md        the owner's comments, and how each was answered
 *     refresh.json       for a change to an existing page: where its source is
 *     original.<ext>     that source as it was
 *     page.<ext>         the changed page (edited by the agent)
 *     refresh.diff       the change, as a patch for the site's repository
 */

export const DRAFT_FILE = "draft.md";
export const SCORECARD_FILE = "scorecard.json";
export const COMMENTS_FILE = "comments.md";

export const pieceDir = (workspace: string, id: string) => path.join(workspace, CONTENT_DIR, id);
const hash = (text: string) => createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);

const yamlString = (value: string) => JSON.stringify(value);

/** A new draft.md: the header filled in from the plan, the format's guide as a reminder, ready to write. */
export function draftSkeleton(piece: Piece, format: Format | null, language: string) {
  const questions = piece.targetQuestions.map((question) => question.text);
  return [
    "---",
    `piece: ${piece.id}`,
    `title: ""`,
    `description: ""`,
    `slug: ""`,
    `language: ${language}`,
    `format: ${format?.id ?? "answer-page"}`,
    "target_questions:",
    ...(questions.length ? questions.map((question) => `  - ${yamlString(question)}`) : ['  - ""']),
    "images:",
    '  - description: ""',
    '    alt: ""',
    "schema: |",
    "  {}",
    "---",
    "",
    `# ${questions[0] ?? piece.title}`,
    "",
    `Write the direct answer here, in two or three sentences. Use ${CONTENT_DIR}/${piece.id}/research.md, facts.md and voice.md; mark anything unverified [to confirm].`,
    "",
  ].join("\n");
}

export function startDraft(workspace: string, piece: Piece, format: Format | null, language: string) {
  const file = path.join(pieceDir(workspace, piece.id), DRAFT_FILE);
  if (fs.existsSync(file)) return { file, created: false };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, draftSkeleton(piece, format, language), { flag: "wx" });
  return { file, created: true };
}

/* ---------- Versions ---------- */

export type Version = {
  n: number;
  at: string;
  hash: string;
  words: number;
  passes: boolean;
  file: string;
  /** "person": someone changed the draft by hand (`answerkit edit --by-hand`); left out when the writer or the agent did. */
  by?: "person";
};

export function listVersions(workspace: string, id: string): Version[] {
  try {
    return JSON.parse(fs.readFileSync(path.join(pieceDir(workspace, id), "versions.json"), "utf8")) as Version[];
  } catch {
    return [];
  }
}

/**
 * Keeps a copy of the draft if it changed since the last version, and
 * returns what changed. Versions are never overwritten.
 */
export function saveVersion(workspace: string, id: string, text: string, info: { words: number; passes: boolean; extension?: string; by?: "person" }, now = new Date()) {
  const dir = pieceDir(workspace, id);
  const versions = listVersions(workspace, id);
  const last = versions.at(-1);
  if (last && last.hash === hash(text)) return { version: last, created: false, diff: null as ReturnType<typeof unifiedDiff> | null };
  const n = (last?.n ?? 0) + 1;
  const file = `versions/v${n}.${info.extension ?? "md"}`;
  fs.mkdirSync(path.join(dir, "versions"), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text, { flag: "wx" });
  const version: Version = { n, at: now.toISOString(), hash: hash(text), words: info.words, passes: info.passes, file, ...(info.by ? { by: info.by } : {}) };
  fs.writeFileSync(path.join(dir, "versions.json"), `${JSON.stringify([...versions, version], null, 2)}\n`);
  const diff = last ? unifiedDiff(fs.readFileSync(path.join(dir, last.file), "utf8"), text, { from: `v${last.n}`, to: `v${n}` }) : null;
  return { version, created: true, diff };
}

export function versionDiff(workspace: string, id: string, from?: number, to?: number) {
  const versions = listVersions(workspace, id);
  if (versions.length < 1) return null;
  const end = versions.find((version) => version.n === (to ?? versions.at(-1)!.n));
  const start = versions.find((version) => version.n === (from ?? (end ? end.n - 1 : 0)));
  if (!start || !end) return null;
  const dir = pieceDir(workspace, id);
  return { from: start.n, to: end.n, ...unifiedDiff(fs.readFileSync(path.join(dir, start.file), "utf8"), fs.readFileSync(path.join(dir, end.file), "utf8"), { from: `v${start.n}`, to: `v${end.n}` }) };
}

/** Where each published piece is live, and since when (from content/<piece>/publish.json). */
export function livePieces(workspace: string): { piece: string; url: string; date: string }[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(path.join(workspace, CONTENT_DIR));
  } catch {
    return [];
  }
  return names
    .flatMap((piece) => {
      try {
        const { live } = JSON.parse(fs.readFileSync(path.join(pieceDir(workspace, piece), "publish.json"), "utf8")) as { live?: { url: string; date: string } | null };
        return live?.url ? [{ piece, url: live.url, date: live.date }] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

/* ---------- Comments ---------- */

export type Comment = { line: number; open: boolean; text: string };

export function readComments(workspace: string, id: string): Comment[] {
  let text: string;
  try {
    text = fs.readFileSync(path.join(pieceDir(workspace, id), COMMENTS_FILE), "utf8");
  } catch {
    return [];
  }
  return text.split(/\r?\n/).flatMap((line, index) => {
    const match = line.match(/^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/);
    return match ? [{ line: index + 1, open: match[1] === " ", text: match[2] }] : [];
  });
}

/** Adds an owner's comment, in plain words, against the latest version. */
export function addComment(workspace: string, id: string, comment: string, now = new Date()) {
  const file = path.join(pieceDir(workspace, id), COMMENTS_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, `# Comments on ${id}\n\nEach comment is answered by revising the draft; then tick it and say what changed and in which version.\n\n`);
  }
  const version = listVersions(workspace, id).at(-1)?.n;
  const line = `- [ ] ${now.toISOString().slice(0, 16).replace("T", " ")}${version ? `, on v${version}` : ""}: ${comment.replace(/\s+/g, " ").trim()}`;
  fs.appendFileSync(file, `${line}\n`);
  return { file, line };
}

/* ---------- Changing an existing page ---------- */

export type RefreshInfo = { source: string; repo: string | null; path: string | null; extension: string; hash: string; preparedAt: string };

/** A path with links and short names resolved (macOS /var → /private/var, Windows RUNNER~1 → runneradmin), as git reports paths. */
function realPath(target: string) {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return path.resolve(target);
  }
}

function gitRoot(file: string): string | null {
  const result = spawnSync("git", ["-C", path.dirname(file), "rev-parse", "--show-toplevel"], { encoding: "utf8", windowsHide: true });
  return result.status === 0 ? realPath(result.stdout.trim()) : null;
}

/**
 * Starts a change to an existing page from its source file in the site's
 * repository: keeps the original, and a copy (page.<ext>) for the agent to
 * edit. The patch is made from the two.
 */
export function prepareRefresh(workspace: string, id: string, sourceFile: string, now = new Date()): RefreshInfo {
  const source = realPath(sourceFile);
  const text = fs.readFileSync(source, "utf8");
  const repo = gitRoot(source);
  const extension = path.extname(source).slice(1) || "txt";
  const dir = pieceDir(workspace, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `original.${extension}`), text);
  fs.writeFileSync(path.join(dir, `page.${extension}`), text);
  const info: RefreshInfo = {
    source,
    repo,
    path: repo ? path.relative(repo, source).split(path.sep).join("/") : null,
    extension,
    hash: hash(text),
    preparedAt: now.toISOString(),
  };
  fs.writeFileSync(path.join(dir, "refresh.json"), `${JSON.stringify(info, null, 2)}\n`);
  return info;
}

export function refreshInfo(workspace: string, id: string): RefreshInfo | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(pieceDir(workspace, id), "refresh.json"), "utf8")) as RefreshInfo;
  } catch {
    return null;
  }
}

export type RefreshResult = {
  file: string;
  patch: string;
  stats: { added: number; removed: number };
  /** null when there's no repository to check against. */
  applies: boolean | null;
  problem: string | null;
  /** The source changed since the change was started: the patch may not apply. */
  sourceChanged: boolean;
};

/** Writes refresh.diff (original → page), and checks it applies to the repository with `git apply --check`. */
export function refreshDiff(workspace: string, id: string): RefreshResult | null {
  const info = refreshInfo(workspace, id);
  if (!info) return null;
  const dir = pieceDir(workspace, id);
  const original = fs.readFileSync(path.join(dir, `original.${info.extension}`), "utf8");
  const page = fs.readFileSync(path.join(dir, `page.${info.extension}`), "utf8");
  const { patch, stats } = unifiedDiff(original, page, info.path ? { path: info.path } : { from: path.basename(info.source), to: path.basename(info.source) });
  const file = path.join(dir, "refresh.diff");
  fs.writeFileSync(file, patch);
  let sourceChanged = false;
  try {
    sourceChanged = hash(fs.readFileSync(info.source, "utf8")) !== info.hash;
  } catch {
    sourceChanged = true;
  }
  let applies: boolean | null = null;
  let problem: string | null = null;
  if (info.repo && patch) {
    const check = spawnSync("git", ["-C", info.repo, "apply", "--check", "--whitespace=nowarn", file], { encoding: "utf8", windowsHide: true });
    applies = check.status === 0;
    if (!applies) problem = (check.stderr || check.stdout).trim().split("\n")[0] ?? "git apply --check failed";
  }
  return { file, patch, stats, applies, problem, sourceChanged };
}
