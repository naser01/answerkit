import { loadPublish } from "../publishing/publish.ts";
import { localDay } from "../tracking/run.ts";
import { rank, weekOf, type Piece, type Plan } from "./plan.ts";
import { answersLine } from "./results.ts";

/* ---------------------------------------------------------------
   The week on one list: the new pages and improvements of this week, why
   each is in it and on what figures, which could be swapped for the next
   in line; and what became of the week before's. A screen, the weekly
   email and the command all draw this, so they can't disagree.
   --------------------------------------------------------------- */

const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const RULE_WORDS: Record<NonNullable<Piece["rule"]>, string> = {
  recheck: "Its re-check showed no rise",
  "new-angle": "One improvement didn't lift it, so it takes another angle",
  "page-beside": "One improvement didn't lift the page, so this goes beside it",
  around: "A page on this moved up, so this builds on it",
  "lost-citations": "AI stopped citing it",
  "near-first-page": "Just off Google's first page",
  "rarely-clicked": "Seen in Google and rarely clicked",
  "losing-clicks": "It's losing clicks from Google",
};
const SOURCE_WORDS: Record<Piece["source"], string> = {
  "ai-gap": "AI rarely names you for it",
  "ai-source": "AI relies on this site",
  "ai-search": "AI assistants search for it",
  search: "From your Google searches",
  fact: "The page states an old fact",
  keyword: "People search for it",
  audit: "The site audit found it weak",
  results: "From how your pages did",
  owner: "You asked for it",
};
/** Why a piece is in the plan, in a few words: the rule that proposed it, or where it came from. */
export const whyWords = (piece: Pick<Piece, "rule" | "source">) => (piece.rule ? RULE_WORDS[piece.rule] : undefined) ?? SOURCE_WORDS[piece.source] ?? "";

const number = (value: number) => value.toLocaleString("en-US");

/** The figures a piece rests on, each a short line. */
export function evidenceLines(piece: Pick<Piece, "evidence" | "page">): string[] {
  const e = piece.evidence as {
    named?: unknown; total?: unknown; runAt?: unknown; competitors?: { name: string; answers: number }[]; pages?: { url: string; answers: number }[];
    result?: Parameters<typeof answersLine>[0] & { since: string }; cited?: { before: { named: number; answers: number }; now: { named: number; answers: number } };
    range?: unknown; clicks?: unknown; impressions?: unknown; position?: unknown; before?: unknown; earlier?: unknown; evidence?: unknown; query?: unknown; times?: unknown; after?: unknown; marker?: unknown; around?: { page: string; title: string };
  };
  const out: string[] = [];
  if (e.result) out.push(`Changed ${e.result.since}; ${answersLine(e.result)}`);
  if (typeof e.named === "number" && typeof e.total === "number") out.push(`Named in ${e.named} of ${e.total} answers${typeof e.runAt === "string" && e.runAt ? ` in the check of ${e.runAt.slice(0, 10)}` : ""}`);
  if (e.competitors?.length) out.push(`AI named instead: ${e.competitors.slice(0, 3).map((item) => `${item.name} (${item.answers})`).join(", ")}`);
  if (e.cited) out.push(`Cited in ${e.cited.before.named} of ${e.cited.before.answers} answers in the 28 days before, ${e.cited.now.named} of ${e.cited.now.answers} in the last 28`);
  if (typeof e.impressions === "number" && typeof e.range === "string") {
    out.push(`Google, ${e.range}: shown ${number(e.impressions)} times, clicked ${number(Number(e.clicks ?? 0))}${typeof e.position === "number" ? `, at position ${e.position.toFixed(1)}` : ""}`);
    if (typeof e.before === "number") out.push(`Clicks in each 28 days: ${[e.earlier, e.before, e.clicks].filter((value): value is number => typeof value === "number").map(number).join(" → ")}`);
  }
  if (typeof e.times === "number" && typeof e.query === "string") out.push(`AI searched “${e.query}” in ${e.times} answers`);
  if (typeof e.evidence === "string" && e.evidence) out.push(`${e.evidence[0].toUpperCase()}${e.evidence.slice(1)}`);
  if (typeof e.marker === "string") out.push(`The page still says ${e.marker}`);
  if (e.around) out.push(`Links to ${e.around.page}`);
  if (piece.page) out.push(`Changes ${piece.page}`);
  return out;
}

const notStarted = (piece: Piece) => piece.status === "planned" || piece.status === "researched";
const isWriting = (piece: Piece) => piece.kind !== "placement";
/** A piece's lane: improvements have days of their own when the pace says how many a week. */
const laneOf = (piece: Piece, plan: Plan) => (piece.kind === "refresh" && plan.pace.improvementsPerWeek !== undefined ? "improving" : "writing");

/** The piece that would take this one's place this week: the best of its kind not already in it. Null when nothing is waiting. */
export function nextInLine(plan: Plan, piece: Piece, now = new Date()): Piece | null {
  const monday = weekOf(localDay(now));
  const sunday = addDays(monday, 6);
  return rank(plan.pieces.filter((item) => item.id !== piece.id && isWriting(item) && notStarted(item) && !item.pinned && laneOf(item, plan) === laneOf(piece, plan) && (!item.date || item.date > sunday) && item.swappedOut !== monday))[0] ?? null;
}

export type WeekItem = { piece: Piece; why: string; evidence: string[]; /** What a swap would bring in. */ next: { id: string; title: string } | null };
export type WeekOutcome = {
  piece: Piece;
  /** live: on the site. site: sent, and waiting there to be published. approved: not sent yet. review: waiting for the owner. unwritten: not written in the end. */
  state: "live" | "site" | "approved" | "review" | "unwritten";
  url: string | null;
};
export type Week = { from: string; to: string; items: WeekItem[]; last: { from: string; to: string; items: WeekOutcome[] } };

/** This week's pieces, in the order they come, and how the week before's ended. */
export function weekPlan(workspace: string, plan: Plan, now = new Date()): Week {
  const from = weekOf(localDay(now));
  const to = addDays(from, 6);
  const lastFrom = addDays(from, -7);
  const pieces = plan.pieces.filter(isWriting);
  const items = pieces
    // The week's own, whatever waits for the owner, and what came due before and isn't written yet.
    .filter((piece) => piece.status !== "dismissed" && piece.status !== "published" && (piece.status === "review" || (piece.date && (piece.date >= from ? piece.date <= to : notStarted(piece) || piece.status === "writing"))))
    .sort((a, b) => Number(b.status === "review") - Number(a.status === "review") || (a.date ?? "").localeCompare(b.date ?? "") || b.score - a.score)
    .map((piece): WeekItem => {
      const next = notStarted(piece) ? nextInLine(plan, piece, now) : null;
      return { piece, why: whyWords(piece), evidence: evidenceLines(piece), next: next && { id: next.id, title: next.title } };
    });
  const last = pieces.flatMap((piece): WeekOutcome[] => {
    const record = loadPublish(workspace, piece.id);
    const within = (day: string | null | undefined) => Boolean(day) && day! >= lastFrom && day! < from;
    const sent = Object.values(record?.targets ?? {}).map((target) => String(target?.at ?? "").slice(0, 10));
    if (piece.status === "dismissed" || !(within(piece.date) || within(record?.live?.date) || sent.some(within) || (piece.status === "approved" && within(piece.updatedAt.slice(0, 10))))) return [];
    const onSite = Object.entries(record?.targets ?? {}).some(([name, target]) => name !== "document" && target?.way !== "document");
    const state = record?.live ? "live" : onSite ? "site" : piece.status === "approved" ? "approved" : piece.status === "review" ? "review" : "unwritten";
    return [{ piece, state, url: record?.live?.url ?? null }];
  });
  const order: WeekOutcome["state"][] = ["live", "site", "approved", "review", "unwritten"];
  return { from, to, items, last: { from: lastFrom, to: addDays(from, -1), items: last.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || (a.piece.date ?? "").localeCompare(b.piece.date ?? "")) } };
}
