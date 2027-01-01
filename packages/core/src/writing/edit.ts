import fs from "node:fs";
import path from "node:path";
import { AUDIT_DIR } from "../audit/audit.ts";
import { loadPlan, savePlan, type Piece } from "../planning/plan.ts";
import { planMarkdown } from "../planning/make.ts";
import { learnedPages } from "../planning/research.ts";
import { matchKey } from "../audit/order.ts";
import { fetchPage } from "../safe-fetch.ts";
import type { VoiceStats } from "../voice.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { VOICE_FILE } from "../workspace/sources.ts";
import { runEditor, type LinkStatus, type Scorecard } from "./editor.ts";
import { changedText, improvementInfo, pageBefore, staleMarkers } from "./improve.ts";
import { formatId, loadFormats } from "./formats.ts";
import { DRAFT_FILE, listVersions, pieceDir, readComments, refreshInfo, saveVersion, SCORECARD_FILE } from "./pieces.ts";

/**
 * `answerkit edit <piece>`: runs the automatic editor on a piece's draft
 * (or, for a change to an existing page, on the changed page), keeps the
 * version, and writes the scorecard beside it.
 */

export class PieceError extends Error {}

function readVoice(workspace: string): VoiceStats | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(workspace, VOICE_FILE), "utf8")) as VoiceStats;
  } catch {
    return null;
  }
}

/** Pages known to exist on the site: the ones `learn` read and the latest audit's working pages. */
function knownPages(workspace: string) {
  const urls = learnedPages(workspace).map((page) => page.url);
  try {
    const dir = path.join(workspace, AUDIT_DIR);
    const latest = fs.readdirSync(dir).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort().at(-1);
    if (latest) {
      const audit = JSON.parse(fs.readFileSync(path.join(dir, latest), "utf8")) as { pages?: { url: string; status: number }[] };
      for (const page of audit.pages ?? []) if (page.status === 200) urls.push(page.url);
    }
  } catch {
    // No audit yet.
  }
  return [...new Set(urls)];
}

/** Checks a link with one request; never throws. */
export async function checkLinkOnline(url: string): Promise<LinkStatus> {
  try {
    await fetchPage(url);
    return { status: 200 };
  } catch (error) {
    const message = (error as Error).message;
    const status = Number(message.match(/answered (\d{3})/)?.[1] ?? 0);
    return { status, error: status ? undefined : ((error as NodeJS.ErrnoException).code ?? message) };
  }
}

export async function editPiece(
  workspace: string,
  id: string,
  options: { offline?: boolean; checkLink?: (url: string) => Promise<LinkStatus>; now?: Date; /** A new version is marked as a person's change. */ by?: "person" } = {},
) {
  const now = options.now ?? new Date();
  const plan = loadPlan(workspace);
  const piece: Piece | null = plan?.pieces.find((item) => item.id === id) ?? null;
  const dir = pieceDir(workspace, id);
  const refresh = refreshInfo(workspace, id);
  // An improvement the run wrote: a draft of a page that's live, read against that page.
  const improves = refresh ? null : improvementInfo(workspace, id);
  const file = refresh ? path.join(dir, `page.${refresh.extension}`) : path.join(dir, DRAFT_FILE);
  if (!fs.existsSync(file)) {
    throw new PieceError(refresh ? `There's no ${path.relative(workspace, file)}.` : `There's no draft for ${id} yet. Start one: npx answerkit draft ${id}`);
  }
  const text = fs.readFileSync(file, "utf8");
  const loaded = loadWorkspace(workspace);
  const { formats } = loadFormats(workspace);
  const otherDrafts = fs.existsSync(path.dirname(dir))
    ? fs
        .readdirSync(path.dirname(dir))
        .filter((name) => name !== id && name !== improves?.source && !(improves && improvementInfo(workspace, name)?.page === improves.page) && fs.existsSync(path.join(path.dirname(dir), name, DRAFT_FILE)))
        .map((name) => ({ id: name, text: fs.readFileSync(path.join(path.dirname(dir), name, DRAFT_FILE), "utf8") }))
    : [];

  const scorecard: Scorecard = await runEditor({
    // A small improvement is read for what it changes: the rest of the page stays as it is.
    text: improves ? changedText(improves, text) : text,
    ...(improves ? { improves: { before: pageBefore(workspace, id), small: improves.kind !== "rewrite", stale: staleMarkers(piece) } } : {}),
    mode: refresh ? "refresh" : "draft",
    piece: piece ? { targetQuestions: piece.targetQuestions, format: formatId(piece.format) } : null,
    profile: loaded.profile,
    facts: loaded.facts,
    formats,
    // A change to an existing page is expected to repeat it.
    ownPages: refresh ? [] : learnedPages(workspace).filter((page) => !improves || matchKey(page.url) !== matchKey(improves.page)).map((page) => ({ url: page.url, text: page.text })),
    otherDrafts,
    knownPages: knownPages(workspace),
    voice: readVoice(workspace),
    openComments: readComments(workspace, id).filter((comment) => comment.open).length,
    checkLink: options.offline ? undefined : (options.checkLink ?? checkLinkOnline),
    now,
  });

  const saved = saveVersion(workspace, id, text, { words: scorecard.words, passes: scorecard.passes, extension: refresh?.extension, by: options.by }, now);
  fs.writeFileSync(path.join(dir, SCORECARD_FILE), `${JSON.stringify({ piece: id, version: saved.version.n, file: path.relative(dir, file).split(path.sep).join("/"), ...scorecard }, null, 2)}\n`);

  // A piece being written is "writing" in the plan.
  if (plan && piece && (piece.status === "planned" || piece.status === "researched")) {
    const updated = { ...plan, updatedAt: now.toISOString(), pieces: plan.pieces.map((item) => (item.id === id ? { ...item, status: "writing" as const, updatedAt: now.toISOString() } : item)) };
    savePlan(workspace, updated, planMarkdown(updated, loaded.profile.name || "your business", now));
  }
  return { scorecard, version: saved.version, newVersion: saved.created, diff: saved.diff, versions: listVersions(workspace, id).length, file };
}
