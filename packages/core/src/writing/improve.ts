import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { matchKey } from "../audit/order.ts";
import { planMarkdown } from "../planning/make.ts";
import { CONTENT_DIR, loadPlan, roundOf, savePlan, uniqueId, type Piece, type Plan } from "../planning/plan.ts";
import { buildResearch, keywords, overlappingPages, packPages, packUnwritten, writePackNotes, type OwnPage } from "../planning/research.ts";
import { costUsd } from "../pricing.ts";
import { articleInPage, articleOf } from "../publishing/live.ts";
import { fetchPage } from "../safe-fetch.ts";
import type { Fetcher } from "../site.ts";
import type { Report } from "../tracking/report.ts";
import { appendLog } from "../workspace/files.ts";
import { loadWorkspace, type Workspace } from "../workspace/load.ts";
import { improveWithApi, type Analyst, type Writer, type WritingMaterial } from "./api-writer.ts";
import { parseDraft, plain, wordCount, type DraftMeta } from "./draft.ts";
import { PieceError } from "./edit.ts";
import { BRAND_FACTS_NEEDED, sourcedFacts, type EditorCheck, type LinkStatus } from "./editor.ts";
import { formatId, loadFormats, type Format } from "./formats.ts";
import { pageText } from "./page-markdown.ts";
import { DRAFT_FILE, livePieces, pieceDir, refreshInfo, saveVersion } from "./pieces.ts";
import { logWriting, polishDraft, setPieceStatus } from "./revise.ts";

/* ---------------------------------------------------------------
   Improving a page that's live, without an agent. The run reads the
   page as it is (the piece's own last version, when the kit wrote it
   and the site still shows it; else the page itself), says what's wrong
   with it against the pages AI cites, the facts and the format's guide
   (the diagnosis), then changes it:

     title    a page shown often and clicked rarely, or one with nothing
              wrong in its text: a new title and description, and
              nothing else
     summary  a page whose only lack is a summary at the top: one is added
     rewrite  everything else
     back     the version before, put back (putBack)

   The new page is a draft like any other, through the same editor, and
   waits for the owner. Beside its draft:

     content/<piece>/before.md          the page as it was, in the same form
     content/<piece>/improvement.json   what kind, why, the diagnosis, what changed
   --------------------------------------------------------------- */

export const IMPROVEMENT_FILE = "improvement.json";
export const BEFORE_FILE = "before.md";

export type ImprovementKind = "title" | "summary" | "rewrite" | "back";
export type Diagnosis = {
  at: string;
  model: string;
  /** What the pages AI cites (or that rank) have that this one doesn't. */
  missing: string[];
  /** What the page says that the facts no longer do. */
  outdated: string[];
  /** What it lacks from its format's guide. */
  lacks: string[];
  /** Whether it opens with the answer in two or three sentences. */
  summary: boolean;
};
export type Improvement = {
  format: 1;
  /** The live page it changes. */
  page: string;
  round: number;
  /** Null until it's decided (the diagnosis comes first). */
  kind: ImprovementKind | null;
  /** Why it's that kind, in words. */
  why: string;
  /** Where the text came from: the kit's own piece, or the page itself. */
  from: "piece" | "page";
  source: string | null;
  readAt: string;
  /** The page's text when it was read, to know a diagnosis still fits it. */
  hash: string;
  /** What the live page shows: how its file is found in a repository. */
  seen: { title: string; h1: string };
  /** What the page holds that a new text can't carry (a form, a video). */
  lost: string[];
  diagnosis: Diagnosis | null;
  /** What changed and why, for the owner. */
  changes: string[];
  /** When it was first written. */
  writtenAt?: string;
  /** For "back": the improvement it undoes. */
  restores?: string;
};

const infoFile = (workspace: string, id: string) => path.join(pieceDir(workspace, id), IMPROVEMENT_FILE);

/** An improvement's record; null for an article, and for a change an agent makes from the page's source (refresh.json). */
export function improvementInfo(workspace: string, id: string): Improvement | null {
  try {
    return JSON.parse(fs.readFileSync(infoFile(workspace, id), "utf8")) as Improvement;
  } catch {
    return null;
  }
}

function saveInfo(workspace: string, id: string, info: Improvement) {
  fs.mkdirSync(pieceDir(workspace, id), { recursive: true });
  fs.writeFileSync(infoFile(workspace, id), `${JSON.stringify(info, null, 2)}\n`);
}

/** The page as it was before this improvement, as a draft. */
export function pageBefore(workspace: string, id: string) {
  try {
    return fs.readFileSync(path.join(pieceDir(workspace, id), BEFORE_FILE), "utf8");
  } catch {
    return "";
  }
}

const list = (items: unknown, most: number) => (Array.isArray(items) ? items : []).map((item) => String(item).replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, most);

/* ---------- The page as a draft ---------- */

type Header = Pick<DraftMeta, "title" | "description" | "slug" | "language" | "format" | "images" | "schema">;

/** An improvement's draft: the page's own address, language and format kept whatever the writer returned. */
function asDraft(piece: Pick<Piece, "id" | "targetQuestions">, header: Header, body: string) {
  const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? String(header.title ?? "");
  let schema: string | null = null;
  if (header.schema) {
    try {
      const value = (typeof header.schema === "string" ? JSON.parse(header.schema) : header.schema) as Record<string, unknown>;
      if (value && typeof value === "object" && typeof value.headline === "string") value.headline = heading;
      schema = JSON.stringify(value);
    } catch {
      schema = null;
    }
  }
  const text = (value: unknown) => JSON.stringify(String(value ?? "").replace(/\s+/g, " ").trim());
  const images = (header.images ?? []).filter((image) => image?.alt);
  return [
    "---",
    `piece: ${piece.id}`,
    `title: ${text(header.title)}`,
    `description: ${text(header.description)}`,
    `slug: ${text(header.slug)}`,
    `language: ${String(header.language ?? "en")}`,
    ...(header.format ? [`format: ${header.format}`] : []),
    ...(piece.targetQuestions.length ? ["target_questions:", ...piece.targetQuestions.map((question) => `  - ${text(question.text)}`)] : []),
    ...(images.length ? ["images:", ...images.flatMap((image) => [`  - description: ${text(image.description)}`, `    alt: ${text(image.alt)}`])] : []),
    ...(schema ? ["schema: |", `  ${schema}`] : []),
    "---",
    "",
    body.trim(),
    "",
  ].join("\n");
}

const LANGUAGE = (given: string | null | undefined, known: string[]) => {
  const code = (given ?? "").toLowerCase();
  return known.find((item) => item.toLowerCase() === code) ?? known.find((item) => item.toLowerCase().split("-")[0] === code.split("-")[0]) ?? known[0] ?? (code || "en");
};

/** What the editor reads of an improvement: the whole page for a rewrite, else only the words that are new. */
export function changedText(info: Improvement, draft: string) {
  if (info.kind === "rewrite" || info.kind === "back") return draft;
  const { meta, body } = parseDraft(draft);
  const header = draft.match(/^---\n[\s\S]*?\n---\n/)?.[0] ?? "";
  const heading = body.match(/^#\s+.+$/m)?.[0] ?? `# ${meta.title ?? ""}`;
  const sentence = (text: unknown) => String(text ?? "").trim().replace(/([^.!?؟])$/, "$1.");
  const first = () => {
    // A summary sits right under the main heading.
    const blocks = parseDraft(draft).blocks;
    return blocks[blocks.findIndex((block) => block.kind === "heading" && block.level === 1) + 1]?.lines.join("\n") ?? "";
  };
  return `${header}\n${heading}\n\n${info.kind === "title" ? `${sentence(meta.title)}\n\n${sentence(meta.description)}` : first()}\n`;
}

/** What a changed fact used to say, which the page must no longer say. */
export function staleMarkers(piece: Piece | null): string[] {
  const marker = piece?.source === "fact" ? (piece.evidence as { marker?: unknown }).marker : null;
  return typeof marker === "string" && marker ? [marker] : [];
}

/* ---------- Reading the page ---------- */

/** The page an improvement is about: the one the plan names, or the site's page nearest the search it's for. */
export function pageFor(piece: Piece, pages: OwnPage[]): string | null {
  if (piece.page) return piece.page;
  const terms = keywords(piece.targetQuestions.map((question) => question.text).join(" "));
  const nearest = overlappingPages(terms, pages, 1)[0];
  return nearest && nearest.score >= 0.35 ? nearest.page.url : null;
}

/**
 * The page as it is now, as a draft. The kit's own last version when the
 * live page still shows it (its tables, its structured data and its
 * images' places are exact there); the page's own HTML when it doesn't,
 * so a change the owner made on the site is never undone.
 */
async function readPage(workspace: string, piece: Piece, url: string, languages: string[], fetcher: Fetcher, now: Date) {
  const mine = livePieces(workspace).find((live) => live.piece !== piece.id && matchKey(live.url) === matchKey(url) && fs.existsSync(path.join(pieceDir(workspace, live.piece), DRAFT_FILE)));
  const { html, url: at } = await fetcher(url);
  const page = pageText(html, at);
  const slug = decodeURI(new URL(at).pathname);
  const fits = mine && articleInPage(html, articleOf(workspace, mine.piece)).readable;
  let draft: string;
  if (fits) {
    const { meta, body } = parseDraft(fs.readFileSync(path.join(pieceDir(workspace, mine.piece), DRAFT_FILE), "utf8"));
    draft = asDraft(piece, { ...meta, slug, language: meta.language ?? LANGUAGE(page.language, languages) }, body);
  } else {
    draft = asDraft(piece, { title: page.title || page.heading, description: page.description, slug, language: LANGUAGE(page.language, languages) }, page.markdown);
  }
  const info: Improvement = {
    format: 1,
    page: url,
    round: roundOf(piece),
    kind: null,
    why: "",
    from: fits ? "piece" : "page",
    source: fits ? mine.piece : null,
    readAt: now.toISOString(),
    hash: createHash("sha256").update(draft).digest("hex").slice(0, 16),
    seen: { title: page.title, h1: page.heading },
    lost: fits ? [] : page.lost,
    diagnosis: null,
    changes: [],
  };
  return { draft, info };
}

/** The other format a page takes when an improvement in its own didn't lift it. */
const angleOf = (piece: Pick<Piece, "evidence">) => {
  const { angle } = piece.evidence as { angle?: unknown };
  return typeof angle === "string" && angle ? angle : null;
};

/** The format an improvement is read against: the piece's own, else the one its question or its name suggests. */
function formatOf(formats: Map<string, Format>, piece: Piece, before: string): Format | null {
  const angle = angleOf(piece);
  if (angle) return formats.get(formatId(angle) ?? "") ?? null;
  const { meta } = parseDraft(before);
  return formats.get(formatId(meta.format ?? null) ?? "") ?? formats.get(formatId(piece.format) ?? "") ?? null;
}

/* ---------- The diagnosis, and a research pack's unwritten parts ---------- */

export type Analysis = {
  cited: { url: string; note: string }[];
  outline: string[];
  missing: string[];
  outdated: string[];
  lacks: string[];
  summary: boolean;
};

const clip = (text: string, most: number) => (text.length > most ? `${text.slice(0, most).replace(/\s+\S*$/, "")} …` : text);

/**
 * What an editor would say before the writing starts, in one small call on
 * the research pack: what each cited page covers and misses, and the
 * outline; for an improvement, also what the page is missing, what's out
 * of date and what its format asks for. Written into the pack, so the
 * writer (or an agent) finds it there.
 */
export async function analysePack(
  workspace: string,
  analyst: Analyst,
  input: { piece: Piece; facts: string; format: Format | null; before?: string },
): Promise<{ analysis: Analysis; costUsd: number; model: string }> {
  const file = path.join(pieceDir(workspace, input.piece.id), "research.md");
  const pack = fs.readFileSync(file, "utf8");
  const pages = packPages(workspace, pack).filter((page) => !input.piece.page || matchKey(page.url) !== matchKey(input.piece.page));
  const answer = await analyst({
    improves: input.before !== undefined,
    input: [
      `QUESTION: ${input.piece.targetQuestions.map((question) => question.text).join(" / ") || input.piece.title}`,
      `WHY THIS PAGE: ${input.piece.reason}`,
      "",
      `FORMAT GUIDE: ${clip(input.format?.guide ?? "One question, answered fully, the answer first.", 3000)}`,
      "",
      "FACTS:",
      clip(input.facts.trim() || "(none)", 8000),
      ...(input.before === undefined ? [] : ["", "OUR PAGE NOW:", clip(input.before, 24_000)]),
      "",
      "RESEARCH PACK:",
      clip(pack, input.before === undefined ? 20_000 : 8000),
      ...pages.slice(0, 4).flatMap((page) => ["", `CITED PAGE ${page.url}:`, clip(page.text, 5000)]),
    ].join("\n"),
  });
  const given = answer.analysis;
  const analysis: Analysis = {
    cited: (Array.isArray(given.cited) ? given.cited : []).filter((item) => item?.url && item.note).slice(0, 6),
    outline: list(given.outline, 12),
    missing: list(given.missing, 6),
    outdated: list(given.outdated, 6),
    lacks: list(given.lacks, 6),
    summary: given.summary === true,
  };
  const found = [...analysis.missing, ...analysis.lacks];
  const notes = [...analysis.cited, ...(input.piece.page && input.before !== undefined ? [{ url: input.piece.page, note: found.length ? `misses ${found.map((item) => item.replace(/\.$/, "")).join("; ")}` : "covers what the cited pages do" }] : [])];
  fs.writeFileSync(file, writePackNotes(pack, notes, analysis.outline.map((item) => `- ${item}`).join("\n")));
  return { analysis, costUsd: answer.costUsd, model: answer.model };
}

/** Fills what a new page's research pack leaves for a reader, when it's still empty. Returns what it cost. */
export async function fillResearch(workspace: string, analyst: Analyst, piece: Piece, facts: string, format: Format | null, now: Date) {
  const file = path.join(pieceDir(workspace, piece.id), "research.md");
  if (!fs.existsSync(file) || !packUnwritten(fs.readFileSync(file, "utf8"))) return 0;
  const made = await analysePack(workspace, analyst, { piece, facts, format });
  logWriting(workspace, piece.id, made.model, made.costUsd, "research", now);
  return made.costUsd;
}

/** A page shown to many and clicked by few on the first page of results: its title and description are what's wrong. */
export function clickedRarely(piece: Piece) {
  const { impressions, clicks, position } = piece.evidence as { impressions?: unknown; clicks?: unknown; position?: unknown };
  return typeof impressions === "number" && typeof clicks === "number" && typeof position === "number" && impressions >= 200 && clicks / impressions < 0.01 && position < 8;
}

/** The reader sometimes lists a late answer among what the format lacks, which a summary at the top settles. */
const OPENING = /\b(?:first|opening)\s+(?:(?:one|two|three|few|couple|or|of|to|\d)\s+)*(?:sentences?|paragraphs?|lines?)\b|\banswer[- ]first\b|\banswer (?:is|does|comes|appears)\b.{0,30}\b(?:not|late|after)\b.{0,30}\b(?:first|opening|top)\b/i;

/** What kind of change a page needs, and why, in words. */
export function kindOf(piece: Piece, diagnosis: Diagnosis | null): { kind: ImprovementKind; why: string } {
  if (clickedRarely(piece)) {
    const { impressions, clicks } = piece.evidence as { impressions: number; clicks: number };
    return { kind: "title", why: `It was shown ${impressions.toLocaleString("en-US")} times in Google and clicked ${clicks.toLocaleString("en-US")} time${clicks === 1 ? "" : "s"}: people see it and don't choose it, so its title and description change and the page stays as it is.` };
  }
  const angle = angleOf(piece);
  if (angle) return { kind: "rewrite", why: `An earlier improvement didn't lift it, so the page is reworked in another form: ${angle}.` };
  const sound = diagnosis && piece.source !== "fact" && !diagnosis.missing.length && !diagnosis.outdated.length && !diagnosis.lacks.some((item) => !(OPENING.test(item) && !diagnosis.summary));
  if (sound && diagnosis.summary) {
    return { kind: "title", why: "It opens with the answer and covers what it should, so its text stays as it is: only its title and description change." };
  }
  if (sound) {
    return { kind: "summary", why: "It covers what it should, but doesn't open with the answer: a summary goes at the top and the rest stays as it is." };
  }
  return { kind: "rewrite", why: "What it's missing runs through the page, so the page is rewritten, keeping what works." };
}

/* ---------- Writing it ---------- */

const SMALL = { inputTokens: 12_000, cachedTokens: 0, outputTokens: 2_000 };
/** The most one small change can cost. */
export const smallWorstCase = (model: string) => costUsd(model.replace(/^openai\//, ""), SMALL);
/** A page longer than this can't be rewritten whole in one go. */
export const MOST_WORDS = 5000;
/** Fewer words than this in a page's HTML, and there's no text to improve (it's made in the visitor's browser, or isn't an article). */
const LEAST_WORDS = 60;

/** The new draft, from what the writer returned: the page's address and language kept, and for a small change everything else too. */
function composed(piece: Pick<Piece, "id" | "targetQuestions" | "evidence">, kind: ImprovementKind, before: string, returned: string) {
  const old = parseDraft(before);
  const made = parseDraft(returned);
  const title = typeof made.meta.title === "string" && made.meta.title.trim() ? made.meta.title : old.meta.title;
  const description = typeof made.meta.description === "string" && made.meta.description.trim() ? made.meta.description : old.meta.description;
  if (kind === "title") return asDraft(piece, { ...old.meta, title, description }, old.body);
  if (kind === "summary") {
    const words = made.body.replace(/^#{1,6}\s+.*$/gm, "").trim().split(/\n{2,}/).slice(0, 2).join(" ").replace(/\s+/g, " ");
    const body = old.body.trim();
    return asDraft(piece, old.meta, words ? (/^#\s/.test(body) ? body.replace(/^(#\s.*)\n*/, (_, heading: string) => `${heading}\n\n${words}\n\n`) : `${words}\n\n${body}`) : body);
  }
  const heading = old.body.match(/^#\s+.+$/m)?.[0];
  const body = made.body.trim();
  const angle = formatId(angleOf(piece));
  return asDraft(piece, { ...old.meta, title, description, ...(angle ? { format: angle } : {}) }, /^#\s/m.test(body) || !heading ? body : `${heading}\n\n${body}`);
}

/** Revises an improvement as it was written: a small one stays small. Used by polishDraft. */
export async function reviseImprovement(writer: Writer, workspace: string, info: Improvement, input: WritingMaterial & { draft: string; findings: EditorCheck[]; comments: string[] }) {
  const before = pageBefore(workspace, input.piece.id);
  const kind = info.kind ?? "rewrite";
  const made = await improveWithApi(writer, { ...input, kind: kind === "back" ? "rewrite" : kind, before, diagnosis: info.diagnosis, revise: { draft: changedText(info, input.draft), findings: input.findings, comments: input.comments } });
  // The owner's list of changes keeps up with what they asked for.
  if (input.comments.length) saveInfo(workspace, input.piece.id, { ...info, changes: [...info.changes, ...list(made.changes, input.comments.length).map((change) => `After your comment: ${change}`)] });
  return { ...made, draft: composed(input.piece, kind, before, made.draft) };
}

export type WriteImprovement = {
  workspace: string;
  loaded: Workspace;
  writer: Writer;
  /** The small model that diagnoses; null goes straight to the writing. */
  analyst: Analyst | null;
  model: string;
  /** Full rewrites still allowed (a service's plan may hold them to a share of its improvements). */
  rewritesLeft: number;
  report: Report | null;
  pages: OwnPage[];
  material: (piece: Piece) => WritingMaterial;
  worst: number;
  cap: () => number;
  fetcher?: Fetcher;
  checkLink?: (url: string) => Promise<LinkStatus>;
  now: Date;
};
export type WrittenImprovement = {
  /** written: a draft was made (`passes`: it goes to review). waits: not today, and why; the next due one may be written instead. */
  outcome: "written" | "waits" | "stopped";
  detail: string;
  kind: ImprovementKind | null;
  passes: boolean;
  spentUsd: number;
};

/** One due improvement: the page read, diagnosed, changed and put through the editor. */
export async function writeImprovement(context: WriteImprovement, given: Piece): Promise<WrittenImprovement> {
  const { workspace, loaded, writer, now } = context;
  let spent = 0;
  const waits = (detail: string, kind: ImprovementKind | null = null): WrittenImprovement => ({ outcome: "waits", detail, kind, passes: false, spentUsd: spent });
  const stopped = (detail: string): WrittenImprovement => ({ outcome: "stopped", detail, kind: null, passes: false, spentUsd: spent });
  const url = pageFor(given, context.pages);
  if (!url) return waits("no page of the site answers this search yet, so there's none to improve: it needs a page of its own");
  if (given.page !== url) setPiecePage(workspace, given.id, url, now, loaded.profile.name);
  const piece = { ...given, page: url };
  const fetcher = context.fetcher ?? fetchPage;

  let read: Awaited<ReturnType<typeof readPage>>;
  try {
    read = await readPage(workspace, piece, url, loaded.profile.languages, fetcher, now);
  } catch (error) {
    return waits(`${url} couldn't be read (${(error as Error).message})`);
  }
  const { draft: before } = read;
  const words = wordCount(plain(parseDraft(before).body));
  if (words < LEAST_WORDS) return waits(`${url} has ${words} words in its HTML: its text is added in the visitor's browser, or it isn't an article`);
  const earlier = improvementInfo(workspace, piece.id);
  const info: Improvement = { ...read.info, diagnosis: earlier?.hash === read.info.hash ? earlier.diagnosis : null };
  const { formats } = loadFormats(workspace);
  const format = formatOf(formats, piece, before);
  if (format?.compares && loaded.profile.name && sourcedFacts(loaded.facts) < BRAND_FACTS_NEEDED) {
    return waits(`a page that compares waits for facts about ${loaded.profile.name}: it needs ${BRAND_FACTS_NEEDED}, each with its source`);
  }
  const dir = pieceDir(workspace, piece.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, BEFORE_FILE), before);
  saveInfo(workspace, piece.id, info);

  // The pages it's measured against, then the diagnosis.
  if (!fs.existsSync(path.join(dir, "research.md"))) {
    await buildResearch({ workspace, piece, brand: { name: loaded.profile.name, aliases: loaded.profile.aliases }, report: context.report, facts: loaded.facts, pages: context.pages, fetcher, now });
  }
  const material = { ...context.material(piece), format };
  if (context.analyst && !info.diagnosis) {
    if (smallWorstCase(context.model) > context.cap()) return stopped("reading what it needs could go over the spending cap");
    const made = await analysePack(workspace, context.analyst, { piece, facts: material.facts, format, before });
    logWriting(workspace, piece.id, made.model, made.costUsd, "diagnosis", now);
    spent += made.costUsd;
    const { missing, outdated, lacks, summary } = made.analysis;
    info.diagnosis = { at: now.toISOString(), model: made.model, missing, outdated, lacks, summary };
  }
  Object.assign(info, kindOf(piece, info.diagnosis));
  saveInfo(workspace, piece.id, info);
  const kind = info.kind!;

  if (kind === "rewrite") {
    if (words > MOST_WORDS) return waits(`${url} has ${words.toLocaleString("en-US")} words, more than can be rewritten in one go (${MOST_WORDS.toLocaleString("en-US")})`, kind);
    if (context.rewritesLeft <= 0) return waits("it needs a full rewrite, and this month's are written: it waits for the next month, and smaller improvements go first", kind);
  }
  if ((kind === "rewrite" ? context.worst : smallWorstCase(context.model)) > context.cap()) return stopped("writing it could go over the spending cap");
  const research = fs.readFileSync(path.join(dir, "research.md"), "utf8");
  const written = await improveWithApi(writer, { ...material, research, kind: kind as Exclude<ImprovementKind, "back">, before, diagnosis: info.diagnosis });
  logWriting(workspace, piece.id, written.model, written.costUsd, kind === "rewrite" ? "improve" : `improve ${kind}`, now);
  spent += written.costUsd;
  info.changes = list(written.changes, 6);
  info.writtenAt = now.toISOString();
  saveInfo(workspace, piece.id, info);
  fs.writeFileSync(path.join(dir, DRAFT_FILE), composed(piece, kind, before, written.draft));
  const { edited, spent: polished } = await polishDraft({ workspace, writer, worst: context.worst, cap: context.cap, material: (item) => ({ ...context.material(item), format }), now, checkLink: context.checkLink }, piece, []);
  spent += polished;
  const passes = edited.scorecard.passes;
  const what = kind === "title" ? "a new title and description" : kind === "summary" ? "a summary at the top" : "a rewrite";
  return {
    outcome: "written",
    detail: passes ? `${what} for ${url}: v${edited.version.n} passes the editor; waiting for the owner` : `${what} for ${url}: v${edited.version.n} doesn't pass the editor yet (${edited.scorecard.counts.fail} failed)`,
    kind,
    passes,
    spentUsd: spent,
  };
}

/** Keeps the page an improvement turned out to be about in the plan. */
function setPiecePage(workspace: string, id: string, page: string, now: Date, brand: string) {
  const plan = loadPlan(workspace);
  if (!plan) return;
  const updated = { ...plan, pieces: plan.pieces.map((item) => (item.id === id ? { ...item, page } : item)) };
  savePlan(workspace, updated, planMarkdown(updated, brand || "your business", now));
}

/* ---------- Refreshes due, for the run ---------- */

/** One that couldn't be written is tried again after this, so it doesn't take the place of those that can. */
const HOLD_DAYS = 7;
const HOLD_FILE = "waits.json";

/** Keeps why an improvement couldn't be written, and when. */
export function holdImprovement(workspace: string, id: string, reason: string, now: Date) {
  fs.mkdirSync(pieceDir(workspace, id), { recursive: true });
  fs.writeFileSync(path.join(pieceDir(workspace, id), HOLD_FILE), `${JSON.stringify({ at: now.toISOString(), reason }, null, 2)}\n`);
}

/** Why an improvement waits, while it does; null when it may be tried (again). */
export function heldImprovement(workspace: string, id: string, now = new Date()): { at: string; reason: string } | null {
  try {
    const held = JSON.parse(fs.readFileSync(path.join(pieceDir(workspace, id), HOLD_FILE), "utf8")) as { at: string; reason: string };
    return now.getTime() - Date.parse(held.at) < HOLD_DAYS * 86_400_000 ? held : null;
  } catch {
    return null;
  }
}

/** Whether the run may write this refresh: not one an agent has started from the page's source, nor a page with a change already on its way. */
export function improvable(workspace: string, piece: Piece, plan: Plan, now = new Date()) {
  // One the owner asked for next is tried whatever happened before.
  if (!piece.pinned && heldImprovement(workspace, piece.id, now)) return false;
  if (piece.kind !== "refresh" || fs.existsSync(path.join(pieceDir(workspace, piece.id), DRAFT_FILE)) || refreshInfo(workspace, piece.id)) return false;
  const busy = piece.page && plan.pieces.some((other) => other.id !== piece.id && other.kind === "refresh" && other.page && ["review", "approved"].includes(other.status) && matchKey(other.page) === matchKey(piece.page!));
  return !busy;
}

/* ---------- The version before, put back ---------- */

/**
 * Puts a page back as it was before an improvement: an improvement of its
 * own, already approved (the owner just asked for it), sent the way the
 * other one was. Where the site's own text was kept when the improvement
 * was sent, that exact text goes back.
 */
export function putBack(workspace: string, id: string, now = new Date()): Piece {
  const plan = loadPlan(workspace);
  const piece = plan?.pieces.find((item) => item.id === id);
  const info = improvementInfo(workspace, id);
  const before = pageBefore(workspace, id);
  if (!plan || !piece) throw new PieceError(`There's no piece called ${id} in the plan.`);
  if (!info || !before) throw new PieceError(`${id} isn't an improvement the kit wrote, so it has no version before it.`);
  if (piece.status !== "published") throw new PieceError(`${id} isn't live: the page is still as it was.`);
  const fingerprint = `back:${id}`;
  if (plan.pieces.some((item) => item.fingerprint === fingerprint && item.status !== "dismissed")) throw new PieceError("The version before is already on its way back.");
  const later = plan.pieces.find((item) => item.id !== id && item.kind === "refresh" && item.status === "published" && item.updatedAt > piece.updatedAt && improvementInfo(workspace, item.id)?.page === info.page);
  if (later) throw new PieceError(`The page was changed again after this, by ${later.id}: put that one back first.`);
  const stamp = now.toISOString();
  const title = `Put back: ${piece.title}`;
  const back: Piece = {
    ...piece,
    id: uniqueId(title, new Set(plan.pieces.map((item) => item.id))),
    fingerprint,
    source: "owner",
    title,
    reason: `The owner asked for the page as it was before “${piece.title}”.`,
    evidence: { restores: id },
    status: "approved",
    date: null,
    pinned: false,
    addedAt: stamp,
    updatedAt: stamp,
    research: null,
  };
  const dir = pieceDir(workspace, back.id);
  fs.mkdirSync(dir, { recursive: true });
  const draft = before.replace(/^piece: .*$/m, `piece: ${back.id}`);
  fs.writeFileSync(path.join(dir, DRAFT_FILE), draft);
  fs.writeFileSync(path.join(dir, BEFORE_FILE), fs.readFileSync(path.join(pieceDir(workspace, id), DRAFT_FILE), "utf8"));
  // Its pictures as they were, for a page the kit made.
  const pictures = info.from === "piece" && info.source ? path.join(pieceDir(workspace, info.source), "images") : null;
  if (pictures && fs.existsSync(pictures)) fs.cpSync(pictures, path.join(dir, "images"), { recursive: true });
  saveInfo(workspace, back.id, {
    ...info,
    kind: "back",
    why: "The version before, put back as it was.",
    diagnosis: null,
    changes: ["The page goes back to what it said before."],
    readAt: stamp,
    writtenAt: stamp,
    restores: id,
  });
  saveVersion(workspace, back.id, draft, { words: wordCount(plain(parseDraft(draft).body)), passes: true }, now);
  const updated: Plan = { ...plan, updatedAt: stamp, pieces: [...plan.pieces, back] };
  savePlan(workspace, updated, planMarkdown(updated, loadWorkspace(workspace).profile.name || "your business", now));
  appendLog(workspace, { command: "improve", piece: id, back: back.id }, now);
  return back;
}

/** The improvements first written since a moment, by kind, whatever became of them: each cost its writing. */
export function improvementsWritten(workspace: string, since: Date) {
  const counts: Record<ImprovementKind, number> = { title: 0, summary: 0, rewrite: 0, back: 0 };
  let names: string[] = [];
  try {
    names = fs.readdirSync(path.join(workspace, CONTENT_DIR));
  } catch {
    return counts;
  }
  for (const name of names) {
    const info = improvementInfo(workspace, name);
    if (info?.kind && info.writtenAt && Date.parse(info.writtenAt) >= since.getTime()) counts[info.kind]++;
  }
  return counts;
}
