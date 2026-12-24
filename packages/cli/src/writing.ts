import fs from "node:fs";
import path from "node:path";
import {
  answerComment,
  apiWriter,
  appendLog,
  commentPiece,
  editPiece,
  FILES,
  formatId,
  loadFormats,
  loadPlan,
  loadWorkspace,
  PieceError,
  pieceDir,
  PLAN_MARKDOWN,
  PlanFileError,
  prepareRefresh,
  refreshDiff,
  refreshInfo,
  revisePiece,
  saveEdit,
  startDraft,
  useEnvFile,
  versionDiff,
  type Scorecard,
} from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

const shown = (target: string) => path.relative(process.cwd(), target) || ".";

function findPiece(workspace: string, id: string | undefined, command: string) {
  if (!id) throw new CliError(`Name the piece: npx answerkit ${command} <piece> (the names are in ${PLAN_MARKDOWN}).`, 2);
  let plan;
  try {
    plan = loadPlan(workspace);
  } catch (error) {
    if (error instanceof PlanFileError) throw new CliError(error.message);
    throw error;
  }
  const piece = plan?.pieces.find((item) => item.id === id) ?? null;
  if (!piece && !fs.existsSync(pieceDir(workspace, id))) {
    throw new CliError(plan ? `There's no piece called ${id} in the plan (the names are in ${PLAN_MARKDOWN}).` : "There's no plan yet. Make one first: npx answerkit plan", 2);
  }
  return piece;
}

export function draft(id: string | undefined, options: { dir?: string }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const piece = findPiece(workspace, id, "draft");
  if (!piece) throw new CliError(`${id} isn't in the plan; drafts start from a planned piece.`, 2);
  if (piece.kind === "placement") throw new CliError(`${id} is a placement: write its brief in the research pack instead (the answerkit-plan skill explains how).`, 2);
  if (piece.kind === "refresh") throw new CliError(`${id} changes an existing page: start from its source file with npx answerkit refresh ${id} --file <path>`, 2);
  const loaded = loadWorkspace(workspace);
  const { formats } = loadFormats(workspace);
  const format = formats.get(formatId(piece.format) ?? "") ?? formats.get("answer-page") ?? null;
  const started = startDraft(workspace, piece, format, loaded.profile.languages[0] ?? "en");
  appendLog(workspace, { command: "draft", piece: piece.id, created: started.created });
  console.log(started.created ? `${style.highlight("Started")} ${shown(started.file)}` : `${shown(started.file)} already exists; it was left as it is.`);
  console.log(`  Format: ${format?.name ?? "answer page"} (${format ? `${format.words[0]} to ${format.words[1]} words; guide: ${shown(format.file)}` : "no guide"})`);
  const research = path.join(pieceDir(workspace, piece.id), "research.md");
  console.log(`  Research: ${fs.existsSync(research) ? shown(research) : `none yet (npx answerkit research ${piece.id})`}`);
  console.log("Write it with the answerkit-write skill, then check it: npx answerkit edit " + piece.id);
  return 0;
}

const MARK = { pass: "ok  ", warn: "warn", fail: "FAIL" } as const;

export function printScorecard(scorecard: Scorecard, style: Style) {
  for (const check of scorecard.checks) {
    const label = check.status === "fail" ? style.bold(MARK.fail) : check.status === "warn" ? MARK.warn : style.dim(MARK.pass);
    console.log(`  ${label}  ${check.title}`);
    for (const detail of check.details.slice(0, 12)) console.log(`          ${detail.line ? `line ${detail.line}: ` : ""}${detail.text}`);
    if (check.details.length > 12) console.log(`          and ${check.details.length - 12} more (in scorecard.json)`);
  }
}

export type EditOptions = { dir?: string; offline?: boolean; json?: boolean; byHand?: boolean; from?: string; answers?: string };

/** Comment numbers, as `--answers 1,3` gives them. */
function commentNumbers(value: string | undefined) {
  if (value === undefined) return [];
  const numbers = value.split(/[\s,]+/).filter(Boolean).map(Number);
  if (!numbers.length || numbers.some((n) => !Number.isInteger(n) || n < 1)) throw new CliError("--answers takes comment numbers, as listed in comments.md from 1, such as 1,3.", 2);
  return numbers;
}

export async function edit(id: string | undefined, options: EditOptions, style: Style) {
  const workspace = workspaceFrom(options.dir);
  findPiece(workspace, id, "edit");
  const byHand = Boolean(options.byHand || options.from !== undefined);
  if (options.answers !== undefined && !byHand) throw new CliError("--answers goes with --by-hand: the comments your change answers.", 2);
  let result;
  try {
    if (byHand) {
      let text: string | undefined;
      if (options.from !== undefined) {
        try {
          text = fs.readFileSync(options.from, "utf8");
        } catch {
          throw new CliError(`Couldn't read ${options.from}.`, 2);
        }
      }
      const saved = await saveEdit(workspace, id!, text === undefined ? {} : { text }, { answers: commentNumbers(options.answers), offline: options.offline });
      result = { ...saved, newVersion: saved.changed, diff: saved.changed ? versionDiff(workspace, id!) : null };
    } else {
      result = await editPiece(workspace, id!, { offline: options.offline });
    }
  } catch (error) {
    if (error instanceof PieceError) throw new CliError(error.message, 2);
    throw error;
  }
  // saveEdit logs its own line, with who changed it.
  if (!byHand) appendLog(workspace, { command: "edit", piece: id, version: result.version.n, passes: result.scorecard.passes, fail: result.scorecard.counts.fail, warn: result.scorecard.counts.warn });
  if (options.json) {
    console.log(JSON.stringify({ piece: id, version: result.version.n, ...result.scorecard }, null, 2));
    return result.scorecard.passes ? 0 : 1;
  }
  const { scorecard } = result;
  console.log(
    `${scorecard.passes ? style.highlight("Passes the editor") : style.bold("Doesn't pass yet")}: ${shown(result.file)}, version ${result.version.n}, ${scorecard.words} words; ` +
      `${scorecard.counts.fail} failed, ${scorecard.counts.warn} to look at, ${scorecard.counts.pass} fine.`,
  );
  if (result.diff) console.log(style.dim(`  Since v${result.version.n - 1}: ${result.diff.stats.added} line(s) added, ${result.diff.stats.removed} removed (npx answerkit diff ${id})`));
  else if (!result.newVersion) console.log(style.dim(`  Unchanged since v${result.version.n}.`));
  if ("status" in result) {
    console.log(`  Kept as your change. ${result.status === "review" ? "It waits for review." : "It stays being written until it passes."}${result.answered ? ` ${result.answered} comment(s) ticked as answered.` : ""}`);
  }
  console.log("");
  printScorecard(scorecard, style);
  if (scorecard.toConfirm) console.log(`\n${scorecard.toConfirm} sentence(s) marked [to confirm]: the owner must settle them before it's published.`);
  if (scorecard.humanReview) console.log("A translation: a person who reads the language must review it before it's published.");
  return scorecard.passes ? 0 : 1;
}

export function diff(id: string | undefined, options: { dir?: string; from?: string; to?: string }) {
  const workspace = workspaceFrom(options.dir);
  findPiece(workspace, id, "diff");
  const number = (value: string | undefined, name: string) => {
    if (value === undefined) return undefined;
    const parsed = Number(value.replace(/^v/i, ""));
    if (!Number.isInteger(parsed) || parsed < 1) throw new CliError(`--${name} should be a version number, such as 2.`, 2);
    return parsed;
  };
  const result = versionDiff(workspace, id!, number(options.from, "from"), number(options.to, "to"));
  if (!result) throw new CliError(`${id} needs two versions to compare. Each run of npx answerkit edit keeps one.`, 2);
  if (!result.patch) console.log(`v${result.from} and v${result.to} are the same.`);
  else process.stdout.write(result.patch);
  return 0;
}

export function comment(id: string | undefined, words: string[], options: { dir?: string; done?: string }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  findPiece(workspace, id, "comment");
  // Ticking one by hand.
  if (options.done !== undefined) {
    const n = Number(options.done);
    if (!Number.isInteger(n) || n < 1) throw new CliError("--done takes a comment's number, as listed in comments.md from 1.", 2);
    try {
      const answered = answerComment(workspace, id!, n, words.join(" ").trim() || undefined);
      console.log(`${style.highlight("Ticked")} comment ${n}, answered in v${answered.version}.`);
    } catch (error) {
      if (error instanceof PieceError) throw new CliError(error.message, 2);
      throw error;
    }
    return 0;
  }
  const text = words.join(" ").trim();
  if (!text) throw new CliError(`Write the comment after the piece: npx answerkit comment ${id} "Shorten the opening"`, 2);
  const added = commentPiece(workspace, id!, text);
  console.log(`${style.highlight("Added")} to ${shown(added.file)}. The draft is revised to answer it (the answerkit-write skill explains how).`);
  return 0;
}

/** Revises a draft through the API to answer the owner's open comments, within the caps. */
export async function revise(id: string | undefined, options: { dir?: string }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  findPiece(workspace, id, "revise");
  useEnvFile(path.join(workspace, FILES.env));
  const model = loadWorkspace(workspace).settings.schedule.writerModel;
  if (model === "none") throw new CliError("writer_model is none in answerkit.yaml, so your agent revises drafts (the answerkit-write skill explains how).", 2);
  const writer = apiWriter(model);
  if (!writer) throw new CliError("Revising through the API needs an OpenAI or OpenRouter key in .env. Or let your agent revise it (the answerkit-write skill explains how).");
  let result;
  try {
    result = await revisePiece(workspace, id!, { writer, model });
  } catch (error) {
    if (error instanceof PieceError) throw new CliError(error.message, 2);
    throw error;
  }
  if (result.outcome === "skipped") {
    console.log(`Nothing to revise: ${result.detail}. Add a comment with: npx answerkit comment ${id} "..."`);
    return 0;
  }
  if (result.version === null) {
    console.log(`Not revised: ${result.detail}. The caps are in answerkit.yaml.`);
    return 1;
  }
  console.log(`${style.highlight(`v${result.version}`)} answers ${result.answered} comment(s) ($${result.spentUsd.toFixed(4)}); each comment is ticked with what changed.`);
  console.log(
    result.passes
      ? `It passes the editor. When the owner approves it: npx answerkit plan ${id} --status approved`
      : `It doesn't pass the editor yet: see ${shown(path.join(pieceDir(workspace, id!), "scorecard.json"))}.`,
  );
  return result.passes ? 0 : 1;
}

export function refresh(id: string | undefined, options: { dir?: string; file?: string }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  findPiece(workspace, id, "refresh");
  if (options.file) {
    if (!fs.existsSync(options.file) || !fs.statSync(options.file).isFile()) throw new CliError(`There's no file at ${options.file}.`, 2);
    if (refreshInfo(workspace, id!)) throw new CliError(`${id} already has a change in progress; finish it, or delete ${shown(path.join(pieceDir(workspace, id!), "refresh.json"))} to start again.`, 2);
    const info = prepareRefresh(workspace, id!, options.file);
    appendLog(workspace, { command: "refresh", piece: id, prepared: info.path ?? info.source });
    const page = path.join(pieceDir(workspace, id!), `page.${info.extension}`);
    console.log(`${style.highlight("Ready")}: edit ${shown(page)} (a copy of ${info.path ?? info.source}).`);
    console.log(info.repo ? `It is in the repository at ${info.repo}; the patch will apply there.` : "It isn't in a git repository, so the change will be a diff to read, not a patch to apply.");
    console.log(`Then check it (npx answerkit edit ${id}) and make the patch (npx answerkit refresh ${id}).`);
    return 0;
  }
  const result = refreshDiff(workspace, id!);
  if (!result) throw new CliError(`Start the change from the page's source first: npx answerkit refresh ${id} --file <path>`, 2);
  appendLog(workspace, { command: "refresh", piece: id, added: result.stats.added, removed: result.stats.removed, applies: result.applies });
  if (!result.patch) {
    console.log("The page hasn't changed yet; nothing to patch.");
    return 0;
  }
  console.log(`${shown(result.file)}: ${result.stats.added} line(s) added, ${result.stats.removed} removed.`);
  if (result.sourceChanged) console.log(style.bold("The source file changed since the change was started; the patch may not apply."));
  if (result.applies === true) console.log(style.highlight("It applies cleanly") + ` (git apply --check). Apply it in the repository: git apply ${result.file}`);
  else if (result.applies === false) console.log(style.bold(`It doesn't apply: ${result.problem}`));
  return result.applies === false ? 1 : 0;
}
