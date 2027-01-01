import path from "node:path";
import {
  addTopic,
  allowPage,
  appendLog,
  buildReport,
  buildResearch,
  changePiece,
  FileCheckStore,
  sitePages,
  loadPlan,
  leavePage,
  loadWorkspace,
  makePlan,
  NOT_NOW_DAYS,
  paceText,
  PieceError,
  putBack,
  PIECE_STATUSES,
  PLAN_MARKDOWN,
  PlanChangeError,
  PlanFileError,
  planMarkdown,
  rank,
  savePlan,
  setPace,
  skipPiece,
  swapPiece,
  takeBackSkip,
  weekPlan,
  writeNext,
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

export type PlanOptions = { dir?: string; status?: string; date?: string; json?: boolean; add?: string; pace?: string; days?: string; improvements?: string; next?: boolean; "put-back"?: boolean; week?: boolean; skip?: string; swap?: boolean; leave?: string; allow?: string };

/** The owner's own changes: a topic, the pace, or a piece written next. */
function steer(workspace: string, change: () => void) {
  planOrError(workspace);
  try {
    change();
  } catch (error) {
    if (error instanceof PlanChangeError || error instanceof PieceError) throw new CliError(error.message, 2);
    throw error;
  }
  return 0;
}

const STATE = { live: "live", site: "on your site, waiting to be published", approved: "approved, not sent yet", review: "waiting for you", unwritten: "not written" } as const;

/** This week, and what became of the one before. */
function week(workspace: string, json: boolean, style: Style) {
  const current = planOrError(workspace);
  if (!current) throw new CliError("There's no plan yet. Make one first: npx answerkit plan");
  const { from, to, items, last } = weekPlan(workspace, current);
  if (json) {
    console.log(JSON.stringify({ from, to, items, last }, null, 2));
    return 0;
  }
  console.log(`${style.highlight(`This week, ${from} to ${to}`)}: ${items.length ? `${items.length} piece${items.length === 1 ? "" : "s"}` : "nothing planned"}.`);
  for (const { piece, why, evidence } of items) {
    console.log("");
    console.log(`  ${piece.date ?? "no day"}  ${KIND[piece.kind]}, ${piece.status}: ${piece.title}  ${style.dim(piece.id)}`);
    console.log(`              ${why}.`);
    for (const line of evidence) console.log(style.dim(`              ${line}`));
  }
  if (last.items.length) console.log(`\nLast week:`);
  for (const { piece, state, url } of last.items) console.log(`  ${piece.title}: ${STATE[state]}${url ? `, ${url}` : ""}`);
  return 0;
}

export async function plan(id: string | undefined, options: PlanOptions, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const pieceChange = options.status !== undefined || options.date !== undefined || options.next;

  // These go on their own: each is one answer of the owner's.
  const alone = (["week", "skip", "swap", "leave", "allow"] as const).filter((name) => options[name] !== undefined);
  if (alone.length) {
    const [what] = alone;
    if (alone.length > 1 || pieceChange || options.add !== undefined || options.pace !== undefined || options.days !== undefined || options.improvements !== undefined || options["put-back"]) throw new CliError(`--${what} goes on its own.`, 2);
    const ofPiece = what === "skip" || what === "swap";
    if (ofPiece && !id) throw new CliError(`--${what} takes a piece: npx answerkit plan <piece> --${what}${what === "skip" ? ' "not our customer"' : ""}`, 2);
    if (!ofPiece && id) throw new CliError(`--${what} doesn't take a piece.`, 2);
    if (what === "week") return week(workspace, Boolean(options.json), style);
    return steer(workspace, () => {
      if (what === "skip") {
        const piece = skipPiece(workspace, id!, options.skip!);
        console.log(`${style.highlight("Skipped")} ${piece.id}: ${piece.skipped!.why}. ${piece.skipped!.why === "not now" ? `It may come back after ${NOT_NOW_DAYS / 7} weeks.` : "It won't come back."} To bring it back: npx answerkit plan ${piece.id} --status planned`);
      } else if (what === "swap") {
        const swapped = swapPiece(workspace, id!);
        console.log(`${style.highlight(swapped.in.id)} takes its place, ${swapped.in.date}: "${swapped.in.title}". ${swapped.out.id} waits${swapped.out.date ? ` until ${swapped.out.date}` : ""}.`);
      } else if (what === "leave") {
        const { added, gone } = leavePage(workspace, options.leave!);
        console.log(added ? `${style.highlight("Left alone")}: no change to ${options.leave} is proposed (tracking.yaml).${gone.length ? ` Taken off the plan: ${gone.join(", ")}.` : ""}` : `${options.leave} is left alone already.`);
      } else {
        if (!allowPage(workspace, options.allow!)) throw new PlanChangeError(`${options.allow} isn't a page left alone.`);
        console.log(`${options.allow} may be proposed again, from the next time the plan is made.`);
      }
    });
  }

  // A topic of the owner's own.
  if (options.add !== undefined) {
    if (id || pieceChange || options.pace !== undefined || options.days !== undefined || options.improvements !== undefined || options["put-back"]) throw new CliError('--add takes a topic on its own: npx answerkit plan --add "how to choose a bookkeeper"', 2);
    return steer(workspace, () => {
      const { piece, added } = addTopic(workspace, options.add!);
      if (!added) console.log(`Already in the plan: ${style.highlight(piece.id)} ("${piece.title}", ${piece.status}${piece.date ? `, ${piece.date}` : ""}).`);
      else console.log(`${style.highlight("Added")} ${piece.id}: "${piece.title}" (${piece.format}), ${piece.date ? `to be written ${piece.date}` : "not scheduled: the pace writes on no day"}. Plan refreshes keep it until you dismiss it.`);
    });
  }

  // How many pieces a week, and on which days.
  if (options.pace !== undefined || options.days !== undefined || options.improvements !== undefined) {
    if (id || pieceChange || options["put-back"]) throw new CliError("--pace and --days change the whole plan: npx answerkit plan --pace 3 --days monday,thursday", 2);
    const perWeek = options.pace === undefined ? undefined : Number(options.pace);
    if (perWeek !== undefined && (!Number.isInteger(perWeek) || perWeek < 0)) throw new CliError("--pace should be a whole number of pieces a week, such as 3.", 2);
    const improvementsPerWeek = options.improvements === undefined ? undefined : Number(options.improvements);
    if (improvementsPerWeek !== undefined && (!Number.isInteger(improvementsPerWeek) || improvementsPerWeek < 0)) throw new CliError("--improvements should be a whole number of pages a week, such as 1.", 2);
    return steer(workspace, () => {
      const { pace } = setPace(workspace, { perWeek, days: options.days?.split(/[\s,]+/), improvementsPerWeek });
      console.log(`${style.highlight("Pace")}: ${paceText(pace)}. Written in answerkit.yaml, and the plan is re-dated.`);
      // The runs write on schedule: write: days; a piece dated another day waits for the next of those.
      const runs = loadWorkspace(workspace).settings.schedule.write;
      const missed = pace.perWeek > 0 ? pace.days.filter((day) => !runs.includes(day)) : [];
      if (missed.length) console.log(style.dim(`  The daily run writes on ${runs.join(", ") || "no day"} (schedule: write:), so a piece dated ${missed.join(" or ")} is written at the next of those. Change write: too to match.`));
    });
  }

  // The page as it was before an improvement.
  if (options["put-back"]) {
    if (!id) throw new CliError("--put-back takes the improvement to undo: npx answerkit plan <piece> --put-back", 2);
    if (pieceChange) throw new CliError("--put-back goes on its own.", 2);
    return steer(workspace, () => {
      const back = putBack(workspace, id);
      console.log(`${style.highlight("Ready")}: ${back.id} puts the page back as it was. The daily run sends it, or: npx answerkit publish ${back.id} --to <target>`);
    });
  }

  // A piece written on the next writing day.
  if (id && options.next) {
    if (options.status !== undefined || options.date !== undefined) throw new CliError("--next fixes the date itself: leave out --status and --date.", 2);
    return steer(workspace, () => {
      const piece = writeNext(workspace, id);
      console.log(`${style.highlight(piece.id)}: written ${piece.date} (fixed), the next writing day.`);
    });
  }
  if (options.next) throw new CliError("--next takes a piece: npx answerkit plan <piece> --next", 2);

  // Changing one piece.
  if (id) {
    if (!options.status && options.date === undefined) throw new CliError("Say what to change: --status <status>, --date <YYYY-MM-DD|none>, --next, --swap or --skip with a reason.", 2);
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
    if (!loadPlan(workspace)) throw new CliError("There's no plan yet. Make one first: npx answerkit plan");
    if (!loadPlan(workspace)!.pieces.some((piece) => piece.id === id)) throw new CliError(`There's no piece called ${id} in the plan. The piece names are in ${PLAN_MARKDOWN}.`, 2);
    // Brought back: what was said when it was skipped no longer holds.
    const before = loadPlan(workspace)!.pieces.find((item) => item.id === id)!;
    if (before.skipped && options.status && options.status !== "dismissed") takeBackSkip(workspace, before);
    const piece = changePiece(workspace, id, { status: options.status as PieceStatus | undefined, date });
    console.log(`${style.highlight(piece.id)}: ${piece.status}${piece.date ? `, ${piece.date}${piece.pinned ? " (fixed)" : ""}` : ", not scheduled"}`);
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
    if (run) report = buildReport(run, await store.light(run.id));
  }
  const pages = sitePages(workspace);
  if (!pages.length) console.log(style.dim("Your site hasn't been read (npx answerkit audit or learn), so research packs can't check for pages you already have."));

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
