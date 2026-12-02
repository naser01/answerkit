import path from "node:path";
import {
  appendLog,
  buildReport,
  buildResearch,
  FileCheckStore,
  learnedPages,
  loadPlan,
  loadWorkspace,
  makePlan,
  paceText,
  PIECE_STATUSES,
  PLAN_MARKDOWN,
  PlanFileError,
  planMarkdown,
  rank,
  savePlan,
  updatePiece,
  type PieceStatus,
  type Report,
} from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

const shown = (target: string) => path.relative(process.cwd(), target) || ".";
const KIND = { new_page: "new page", refresh: "change a page", placement: "placement" } as const;

function planOrError(workspace: string) {
  try {
    return loadPlan(workspace);
  } catch (error) {
    if (error instanceof PlanFileError) throw new CliError(error.message);
    throw error;
  }
}

export async function plan(id: string | undefined, options: { dir?: string; status?: string; date?: string; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);

  // Changing one piece.
  if (id) {
    if (!options.status && options.date === undefined) throw new CliError("Say what to change: --status <status> or --date <YYYY-MM-DD|none>.", 2);
    if (options.status && !(PIECE_STATUSES as readonly string[]).includes(options.status)) {
      throw new CliError(`--status should be one of: ${PIECE_STATUSES.join(", ")}.`, 2);
    }
    let date: string | null | undefined;
    if (options.date !== undefined) {
      if (options.date === "none") date = null;
      else if (/^\d{4}-\d{2}-\d{2}$/.test(options.date) && !Number.isNaN(Date.parse(options.date))) date = options.date;
      else throw new CliError("--date should be a date such as 2026-12-14, or none.", 2);
    }
    planOrError(workspace);
    const result = updatePiece(workspace, id, { status: options.status as PieceStatus | undefined, date });
    if (!result) throw new CliError("There's no plan yet. Make one first: npx answerkit plan");
    if (!result.piece) throw new CliError(`There's no piece called ${id} in the plan. The piece names are in ${PLAN_MARKDOWN}.`, 2);
    appendLog(workspace, { command: "plan", piece: id, status: result.piece.status, date: result.piece.date });
    console.log(`${style.highlight(result.piece.id)}: ${result.piece.status}${result.piece.date ? `, ${result.piece.date}${result.piece.pinned ? " (fixed)" : ""}` : ", not scheduled"}`);
    return 0;
  }

  if (options.status || options.date !== undefined) throw new CliError("--status and --date change one piece: npx answerkit plan <piece> --status dismissed", 2);
  planOrError(workspace);
  const result = await makePlan(workspace);
  appendLog(workspace, { command: "plan", check: result.plan.basedOn.check, added: result.added.length, withdrawn: result.withdrawn.length, pieces: result.plan.pieces.length });
  if (options.json) {
    console.log(JSON.stringify(result.plan, null, 2));
    return 0;
  }
  if (!result.report) console.log(style.dim("No check with parsed answers yet, so the plan can't use AI answers. Run: npx answerkit check"));
  const open = result.plan.pieces.filter((piece) => piece.status !== "published" && piece.status !== "dismissed");
  console.log(
    `${style.highlight(`${open.length} piece${open.length === 1 ? "" : "s"} in the plan`)}${result.plan.basedOn.check ? ` (from check ${result.plan.basedOn.check})` : ""}: ` +
      `${result.added.length} new, ${result.updated.length} updated, ${result.withdrawn.length} withdrawn, ${result.kept.length} kept as you left them.`,
  );
  console.log(style.dim(`Pace: ${paceText(result.plan.pace)}.`));
  const next = open.filter((piece) => piece.date).sort((a, b) => a.date!.localeCompare(b.date!)).slice(0, 6);
  if (next.length) console.log("");
  for (const piece of next) console.log(`  ${piece.date}  ${KIND[piece.kind].padEnd(13)} ${piece.title.length > 70 ? `${piece.title.slice(0, 69)}…` : piece.title}  ${style.dim(piece.id)}`);
  for (const piece of result.withdrawn) console.log(style.dim(`  withdrawn: ${piece.title} (the latest evidence no longer supports it)`));
  console.log("");
  console.log(`The plan: ${shown(path.join(workspace, PLAN_MARKDOWN))}. Next: gather research packs with npx answerkit research --next 2`);
  return 0;
}

export async function research(ids: string[], options: { dir?: string; next?: string; all?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const current = planOrError(workspace);
  if (!current) throw new CliError("There's no plan yet. Make one first: npx answerkit plan");
  const loaded = loadWorkspace(workspace);
  const open = rank(current.pieces.filter((piece) => piece.status !== "published" && piece.status !== "dismissed"));

  let chosen = ids.length ? ids.map((id) => current.pieces.find((piece) => piece.id === id) ?? id) : [];
  const unknown = chosen.filter((item) => typeof item === "string");
  if (unknown.length) throw new CliError(`Not in the plan: ${unknown.join(", ")}. The piece names are in ${PLAN_MARKDOWN}.`, 2);
  if (!ids.length) {
    const count = options.next === undefined ? 1 : Number(options.next);
    if (!options.all && (!Number.isInteger(count) || count < 1 || count > 50)) throw new CliError("--next should be a whole number from 1 to 50.", 2);
    const byDate = [...open].sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || b.score - a.score);
    chosen = options.all ? byDate : byDate.filter((piece) => !piece.research).slice(0, count);
  }
  const pieces = chosen.filter((item) => typeof item !== "string");
  if (!pieces.length) {
    console.log("Every scheduled piece already has a research pack. Name one to gather it again: npx answerkit research <piece>");
    return 0;
  }

  // The check the plan was made from, for what AI answered.
  let report: Report | null = null;
  if (current.basedOn.check) {
    const store = new FileCheckStore(workspace);
    const run = await store.loadCheck(current.basedOn.check).catch(() => null);
    if (run) report = buildReport(run, await store.records(run.id));
  }
  const pages = learnedPages(workspace);
  if (!pages.length) console.log(style.dim("Your site hasn't been read (npx answerkit learn), so research packs can't check for pages you already have."));

  const now = new Date();
  let updated = current;
  for (const piece of pieces) {
    process.stdout.write(`  ${piece.id} ... `);
    const made = await buildResearch({ workspace, piece, brand: { name: loaded.profile.name || "your business", aliases: loaded.profile.aliases }, report, facts: loaded.facts, pages, now });
    updated = {
      ...updated,
      pieces: updated.pieces.map((item) => (item.id === piece.id ? { ...item, research: made.file, status: item.status === "planned" ? "researched" : item.status, updatedAt: now.toISOString() } : item)),
    };
    console.log(`${made.unreadable ? `${made.cited - made.unreadable} of ${made.cited}` : made.cited} cited page${made.cited === 1 ? "" : "s"} read → ${made.file}`);
  }
  updated = { ...updated, updatedAt: now.toISOString() };
  savePlan(workspace, updated, planMarkdown(updated, loaded.profile.name || "your business", now));
  appendLog(workspace, { command: "research", pieces: pieces.map((piece) => piece.id) });
  console.log("");
  console.log(`${style.highlight(`${pieces.length} research pack${pieces.length === 1 ? "" : "s"} gathered.`)} Next: summarise the cited pages and write each outline (the answerkit-plan skill explains how).`);
  return 0;
}
