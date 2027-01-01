import fs from "node:fs";
import path from "node:path";
import { localDay } from "../tracking/run.ts";
import { slugify } from "../workspace/sources.ts";
import { matchKey } from "../audit/order.ts";
import { rewriteWords, type AssistantSearch, type AuditRefresh, type ChangedFact, type Gap, type SearchOpportunity } from "./gaps.ts";
import { sameTopicAs, topicScore, type Topic } from "./topics.ts";
import { heldTopics, holdOn, resultCandidates, type Held, type PageHistory, type ResultsInput } from "./results.ts";
import { skipHolds, type SkippedTopic } from "../tracking/decisions.ts";

/* ---------------------------------------------------------------
   The content plan: one queue of pieces, ranked, each with its reason
   and evidence, and a calendar at the pace the owner sets. Kept in
   plan.json (the command's record) and plan.md (for people).

   Refreshing the plan never undoes the owner's decisions: a piece
   that has been started, pinned to a date or dismissed stays as it is;
   only untouched pieces are updated, re-dated or withdrawn when the
   evidence no longer supports them.
   --------------------------------------------------------------- */

export const PLAN_FILE = "plan.json";
export const PLAN_MARKDOWN = "plan.md";
export const CONTENT_DIR = "content";
export const PLAN_FORMAT = 1;

export type PieceKind = "new_page" | "refresh" | "placement";
export const PIECE_STATUSES = ["planned", "researched", "writing", "review", "approved", "published", "dismissed"] as const;
export type PieceStatus = (typeof PIECE_STATUSES)[number];
/** Where a piece came from; "owner": a topic the owner added (`answerkit plan --add`), kept until they drop it. */
export type PieceSource = "ai-gap" | "ai-source" | "ai-search" | "search" | "fact" | "keyword" | "audit" | "results" | "owner";
/** The rule that proposed a piece from what was measured: how pages did at their re-checks, AI's citations, the searches. */
export type PlanRule = "recheck" | "new-angle" | "page-beside" | "around" | "lost-citations" | "near-first-page" | "rarely-clicked" | "losing-clicks";

export type Piece = {
  /** A short name, also the folder under content/. */
  id: string;
  /** What the piece answers to, so a refresh finds it again: question:<id>, site:<domain>, query:<text>, page:<url>, fact:<text>. */
  fingerprint: string;
  kind: PieceKind;
  source: PieceSource;
  title: string;
  targetQuestions: { id: string | null; text: string }[];
  format: string;
  reason: string;
  score: number;
  intent: string | null;
  /** An existing page to change, for refreshes. */
  page: string | null;
  evidence: Record<string, unknown>;
  status: PieceStatus;
  date: string | null;
  /** The owner fixed the date: the calendar leaves it alone. */
  pinned: boolean;
  addedAt: string;
  updatedAt: string;
  /** content/<id>/research.md once the research pack is made. */
  research: string | null;
  /** The rule that proposed it, for a piece the results asked for. */
  rule?: PlanRule;
  /** Why the owner skipped it, and when. */
  skipped?: { why: string; on: string };
  /** The Monday of a week the owner swapped it out of: not offered again that week. */
  swappedOut?: string;
};

/** `improvementsPerWeek`: pages improved a week, in a lane of their own; missing, they share the articles' days (as before there was such a setting). */
export type Pace = { perWeek: number; days: string[]; improvementsPerWeek?: number };
export const DEFAULT_PACE: Pace = { perWeek: 2, days: ["monday", "thursday"] };
export const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export type Plan = {
  format: number;
  updatedAt: string;
  basedOn: { check: string | null };
  pace: Pace;
  /** The fact base when the plan was last made, to notice facts that change. */
  facts: { section: string; text: string }[];
  pieces: Piece[];
  /** What was done to each page and what came of it, as the plan last read it (results.ts). */
  pages?: PageHistory[];
  /** Changes the evidence asks for that are held, and why. */
  held?: Held[];
};

/* ---------- Formats ---------- */

const FORMATS: [RegExp, string][] = [
  [/alternative/i, "Alternatives page"],
  [/comparison|compare|versus|\bvs\b/i, "Comparison page"],
  [/pricing|price|cost/i, "Pricing explainer"],
  [/recommend|best|evaluation/i, '"Best for" guide'],
  [/problem|how/i, "How-to guide"],
];

/** The format that usually answers a question of this intent best. */
export function formatFor(intent: string | null, question: string): string {
  for (const [pattern, format] of FORMATS) if (pattern.test(intent ?? "")) return format;
  for (const [pattern, format] of FORMATS) if (pattern.test(question)) return format;
  return "Answer page";
}

/* ---------- Building the queue ---------- */

export type PlanInputs = {
  gaps: Gap[];
  search: SearchOpportunity[];
  facts: { change: ChangedFact; pages: { url: string; marker: string }[] }[];
  /** From keyword research (keywords/topics.json): topics people search for, checked against live results. */
  topics?: Topic[];
  /** Pages the latest site audit says need rewriting (auditRefreshes). */
  audit?: AuditRefresh[];
  /** Searches assistants ran where the site has nothing, or a page Google doesn't show for it (searchesForPlan). */
  searches?: AssistantSearch[];
  /** Brand names as their owners write them (the business's, its competitors', and their other spellings), for titles. */
  names?: string[];
  /** Where each published piece is live, and since when: a question still open after that is improved there (see `nextRound`). */
  live?: { piece: string; url: string; date: string }[];
  /** How the pages worked on did, and what AI stopped citing (results.ts). Left out, the results propose and hold nothing. */
  results?: ResultsInput;
  /** Pages the owner said to leave alone. */
  leaveAlone?: string[];
  /** Topics the owner skipped: nothing on the same topic is proposed while they hold. */
  notTopics?: SkippedTopic[];
  /** Titles and questions a page proposed from the results mustn't repeat. */
  covered?: string[];
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, (character) => `\\${character}`);

/**
 * A title with each brand written the way its owner writes it: topics and
 * searches come in lower case, so "savvycal vs cal.com" becomes "SavvyCal
 * vs Cal.com". Only the letters' case changes; longer names go first, so
 * "Acuity Scheduling" wins over "Acuity", and of two spellings of one name
 * (an alias "savvycal" and the name "SavvyCal") the first given wins.
 */
export function brandSpelling(text: string, names: string[] = []) {
  // Spellings that differ only in case are one name: the first given wins (the brand's own name comes before its aliases).
  const seen = new Set<string>();
  const known: string[] = [];
  for (const name of names.map((item) => item.trim())) {
    if (name.length < 2 || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    known.push(name);
  }
  known.sort((a, b) => b.length - a.length);
  let out = text;
  for (const name of known) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, "giu"), name);
  }
  return out;
}

export type PieceCandidate = Omit<Piece, "id" | "status" | "date" | "pinned" | "addedAt" | "updatedAt" | "research" | "skipped" | "swappedOut">;
const SEARCH_RULES: Record<SearchOpportunity["kind"], PlanRule> = { near_first_page: "near-first-page", rarely_clicked: "rarely-clicked", slipping_page: "losing-clicks" };

export function candidates(inputs: PlanInputs): PieceCandidate[] {
  const out: PieceCandidate[] = [];
  const titled = (text: string) => brandSpelling(text, inputs.names);
  for (const gap of inputs.gaps) {
    if (gap.kind === "new_article") {
      out.push({
        fingerprint: gap.fingerprint,
        kind: "new_page",
        source: "ai-gap",
        title: gap.title,
        targetQuestions: [{ id: gap.questionId, text: gap.title }],
        format: formatFor(gap.evidence.intent ?? null, gap.title),
        reason: gap.rationale,
        score: gap.score,
        intent: gap.evidence.intent ?? null,
        page: null,
        evidence: gap.evidence,
      });
    } else {
      out.push({
        fingerprint: gap.fingerprint,
        kind: "placement",
        source: "ai-source",
        title: gap.title,
        targetQuestions: (gap.evidence.questions ?? []).map((question) => ({ id: question.id, text: question.text })),
        format: "Placement brief",
        reason: gap.rationale,
        score: gap.score,
        intent: null,
        page: null,
        evidence: gap.evidence,
      });
    }
  }
  for (const item of inputs.search) {
    out.push({
      fingerprint: item.fingerprint,
      kind: "refresh",
      source: "search",
      rule: SEARCH_RULES[item.kind],
      title: item.title,
      targetQuestions: item.query ? [{ id: null, text: item.query }] : [],
      format: item.kind === "near_first_page" ? "Page improvement" : item.kind === "rarely_clicked" ? "New title and description" : "Refresh",
      reason: item.rationale,
      score: item.score,
      intent: null,
      page: item.page ?? null,
      evidence: item.evidence,
    });
  }
  for (const topic of inputs.topics ?? []) {
    const title = titled(topic.keyword.charAt(0).toUpperCase() + topic.keyword.slice(1));
    // Evidence in words (Google suggests it, shown N times in Search Console, ...); numbers only where a source gave them.
    const why = `${topic.evidence}${topic.difficulty === null || topic.difficulty === undefined ? "" : `; difficulty ${topic.difficulty} of 100`}`;
    const ranks = topic.own ? (topic.own.rank ? `ranks #${topic.own.rank}` : "already shows for it") : "";
    out.push({
      fingerprint: `keyword:${topic.keyword}`,
      // The site already ranks for it: improve that page rather than write a second one.
      kind: topic.own ? "refresh" : "new_page",
      source: "keyword",
      title: topic.own ? `Improve ${topic.own.url} for "${topic.keyword}"` : title,
      targetQuestions: [{ id: null, text: topic.keyword }],
      format: topic.own ? "Page improvement" : formatFor(topic.intent, topic.keyword),
      reason: topic.own
        ? `A search topic: "${topic.keyword}" (${why}), and the site's page ${ranks}: improve it instead of adding a second page on the topic.`
        : `A search topic: "${topic.keyword}" (${why}), and the site has no page on it.${topic.serp.length ? ` Top results today: ${topic.serp.slice(0, 3).map((result) => result.domain).join(", ")}.` : ""}`,
      score: topicScore(topic),
      intent: topic.intent,
      page: topic.own?.url ?? null,
      evidence: {
        keyword: topic.keyword,
        sources: topic.sources,
        evidence: topic.evidence,
        impressions: topic.impressions,
        volume: topic.volume,
        difficulty: topic.difficulty,
        intent: topic.intent,
        cpc: topic.cpc,
        serp: topic.serp.slice(0, 5),
        checkedAt: topic.foundAt,
      },
    });
  }
  // Searches the assistants ran to answer your questions: a page to write, or yours made to answer it.
  for (const item of inputs.searches ?? []) {
    const asked = item.questions[0] ? `, answering “${item.questions[0]}”` : "";
    let where = item.page ?? "";
    try {
      where = item.page ? new URL(item.page).pathname : "";
    } catch {}
    out.push({
      fingerprint: `ai-search:${item.query.toLowerCase().replace(/\s+/g, " ").trim()}`,
      kind: item.state === "page" && item.page ? "refresh" : "new_page",
      source: "ai-search",
      title: titled(item.state === "page" && item.page ? `Make ${where} answer “${item.query}”` : item.query.charAt(0).toUpperCase() + item.query.slice(1)),
      targetQuestions: [{ id: null, text: item.query }],
      format: item.state === "page" && item.page ? "Page improvement" : formatFor(null, item.query),
      reason: `AI assistants searched “${item.query}” in ${item.times} answers${asked}; ${item.detail}.`,
      score: Math.min(58, 40 + 6 * (item.times - 1)),
      intent: null,
      page: item.state === "page" ? item.page : null,
      evidence: { query: item.query, times: item.times, questions: item.questions, state: item.state, detail: item.detail },
    });
  }
  // A page the audit says needs rewriting: one refresh, joined to one the search data asks for on the same page.
  for (const item of inputs.audit ?? []) {
    const found = item.findings.map((finding) => `${finding.title.replace(/\.$/, "")}${finding.detail ? ` (${finding.detail})` : ""}`).join("; ");
    const reason = `The site audit of ${item.audit} found: ${found}.`;
    const same = out.find((candidate) => candidate.kind === "refresh" && candidate.page && matchKey(candidate.page) === matchKey(item.url));
    if (same) {
      same.reason = `${same.reason} ${reason}`;
      same.score = Math.max(same.score, item.score);
      same.evidence = { ...same.evidence, audit: { date: item.audit, findings: item.findings } };
      continue;
    }
    let where = item.url;
    try {
      where = new URL(item.url).pathname;
    } catch {}
    out.push({
      fingerprint: `page:${item.url}`,
      kind: "refresh",
      source: "audit",
      title: `Refresh ${where}: ${item.findings.map((finding) => rewriteWords(finding.id)).join("; ")}`,
      targetQuestions: [],
      format: "Refresh",
      reason,
      score: item.score,
      intent: null,
      page: item.url,
      evidence: { audit: { date: item.audit, findings: item.findings } },
    });
  }
  for (const { change, pages } of inputs.facts) {
    for (const page of pages) {
      out.push({
        fingerprint: `fact:${page.url}:${change.before}`,
        kind: "refresh",
        source: "fact",
        title: `Update ${page.url}: it still says ${page.marker}`,
        targetQuestions: [],
        format: "Fact update",
        reason: change.after
          ? `The fact base changed from "${change.before}" to "${change.after}", but this page still says ${page.marker}.`
          : `"${change.before}" is no longer in the fact base, but this page still says ${page.marker}.`,
        // Wrong facts on your own pages are what assistants repeat: fix them first.
        score: 90,
        intent: null,
        page: page.url,
        evidence: { before: change.before, after: change.after, marker: page.marker },
      });
    }
  }
  return out;
}

/** A piece's id from its title: a short name not yet taken (added to `taken`). */
export function uniqueId(title: string, taken: Set<string>) {
  const base = slugify(title, "piece").slice(0, 60).replace(/-+$/, "");
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/* ---------- Rounds: the same page again ---------- */

/** A page isn't changed again sooner than this after it went live: its first re-checks need the time. */
export const ROUND_DAYS = 28;
const ROUND = / \(round (\d+)\)$/;
/** Which round of work on its question or page a piece is: 1 for the first. */
export const roundOf = (piece: Pick<Piece, "fingerprint">) => Number(piece.fingerprint.match(ROUND)?.[1] ?? 1);

/**
 * What the evidence asks for, when a published piece already answered it:
 * an improvement of that page, as a piece of its own (the next round),
 * once the page has been live for ROUND_DAYS. While a round is open, the
 * evidence keeps updating that round.
 */
export function nextRound<T extends PieceCandidate>(item: T, old: Piece[], live: NonNullable<PlanInputs["live"]>, today: string): PieceCandidate {
  const rounds = old.filter((piece) => piece.fingerprint.replace(ROUND, "") === item.fingerprint).sort((a, b) => roundOf(b) - roundOf(a));
  const last = rounds[0];
  // A researched topic stays on file once it's written: it isn't a sign that its page needs more work.
  if (!last || item.kind === "placement" || item.source === "keyword") return item;
  const home = rounds.flatMap((piece) => live.filter((entry) => entry.piece === piece.id))[0];
  const open = last.status !== "published";
  if (open && roundOf(last) === 1) return item;
  if (!home || (!open && Date.parse(today) - Date.parse(home.date) < ROUND_DAYS * 86_400_000)) return item;
  const round = open ? roundOf(last) : roundOf(last) + 1;
  const first = rounds.at(-1)!;
  return {
    ...item,
    fingerprint: `${item.fingerprint} (round ${round})`,
    kind: "refresh",
    title: `Improve “${first.title.replace(/^Improve “(.*)”$/, "$1")}”`,
    targetQuestions: item.targetQuestions.length ? item.targetQuestions : first.targetQuestions,
    format: first.format,
    reason: `${item.reason} The page for it has been live since ${home.date}: improve that page instead of writing another.`,
    page: home.url,
    evidence: { ...item.evidence, improves: first.id, round },
  };
}

const STARTED: PieceStatus[] = ["researched", "writing", "review", "approved", "published", "dismissed"];
/** A piece the evidence doesn't decide: started, pinned to a date, or one the owner added. */
const keeps = (piece: Piece) => STARTED.includes(piece.status) || piece.pinned || piece.source === "owner";

/**
 * What the evidence asks for, less what's held: pages left alone, topics
 * skipped, and (with the results) pages changed too recently, being changed
 * already, or worked on long enough. One change a page: the best reason.
 */
function proposals(inputs: PlanInputs, old: Piece[], improves: boolean, today: string): { found: PieceCandidate[]; held: Held[] } {
  const held: Held[] = [];
  const results = improves ? inputs.results : undefined;
  // With a pace for improvements, a question a published page didn't settle comes back as work on that page.
  let found = improves ? candidates(inputs).map((item) => nextRound(item, old, inputs.live ?? [], today)) : candidates(inputs);
  if (results) {
    const asked = resultCandidates(results, old);
    // The re-check says more than the gap alone, for the same round of the same page.
    found = [...found.filter((item) => !asked.some((other) => other.fingerprint === item.fingerprint)), ...asked];
  }
  const leaveAlone = inputs.leaveAlone ?? [];
  const on = (item: PieceCandidate) => (item.kind === "refresh" && item.page ? matchKey(item.page) : null);
  if (results || leaveAlone.length) {
    const histories = results?.histories ?? [];
    found = found.filter((item) => {
      // Without the results, only the owner's word holds a page.
      const why = holdOn(item, results ? old : [], { histories, leaveAlone, today });
      if (why) held.push(why);
      return !why;
    });
  }
  if (results) {
    // The change already in the plan stays the one for its page, unless a stronger reason turns up.
    const planned = new Set(old.filter((piece) => piece.status === "planned").map((piece) => piece.fingerprint));
    const weight = (item: PieceCandidate) => item.score + (planned.has(item.fingerprint) ? 5 : 0);
    const best = new Map<string, PieceCandidate>();
    for (const item of found) {
      const page = on(item);
      if (page && item.source !== "fact" && (!best.has(page) || weight(item) > weight(best.get(page)!))) best.set(page, item);
    }
    found = found.filter((item) => !on(item) || item.source === "fact" || best.get(on(item)!) === item);
  }
  // A skipped topic doesn't come back in other words.
  const skipped = heldTopics(inputs.notTopics ?? [], today).map((topic) => topic.topic);
  if (skipped.length) {
    found = found.filter((item) => {
      if (item.kind !== "new_page" || old.some((piece) => piece.fingerprint === item.fingerprint && piece.status !== "planned")) return true;
      const same = [item.targetQuestions[0]?.text, item.title].map((text) => (text ? sameTopicAs(text, skipped) : null)).find(Boolean);
      if (same) held.push({ title: item.title, page: null, rule: "skipped", why: `You skipped “${same}”.` });
      return !same;
    });
  }
  return { found, held };
}

export type Refresh = { plan: Plan; added: Piece[]; updated: Piece[]; withdrawn: Piece[]; kept: Piece[] };

/**
 * Brings the plan up to date with the latest evidence: adds new pieces,
 * updates untouched ones, withdraws untouched ones the evidence no longer
 * supports, and re-dates the calendar.
 */
export function refreshPlan(
  previous: Plan | null,
  inputs: PlanInputs,
  options: { pace: Pace; check: string | null; facts: { section: string; text: string }[]; now?: Date },
): Refresh {
  const now = options.now ?? new Date();
  const stamp = now.toISOString();
  const today = localDay(now);
  // "Not now" has run out: the piece may be planned again.
  const old = (previous?.pieces ?? []).map((piece) => {
    if (piece.status !== "dismissed" || !piece.skipped || skipHolds(piece.skipped, today)) return piece;
    const { skipped: _, ...rest } = piece;
    return { ...rest, status: "planned" as const, date: null };
  });
  const taken = new Set(old.map((piece) => piece.id));
  const { found, held } = proposals(inputs, old, options.pace.improvementsPerWeek !== undefined, today);
  const fingerprints = new Set(found.map((item) => item.fingerprint));

  const added: Piece[] = [];
  const updated: Piece[] = [];
  const kept: Piece[] = [];
  const pieces: Piece[] = [];
  for (const piece of old) {
    const fresh = found.find((item) => item.fingerprint === piece.fingerprint);
    if (keeps(piece)) {
      kept.push(piece);
      pieces.push(piece);
    } else if (fresh) {
      const next = { ...piece, ...fresh, updatedAt: stamp };
      updated.push(next);
      pieces.push(next);
    }
  }
  const withdrawn = old.filter((piece) => !keeps(piece) && !fingerprints.has(piece.fingerprint));
  for (const item of found) {
    if (old.some((piece) => piece.fingerprint === item.fingerprint)) continue;
    // Never two pages on one topic: a keyword topic that repeats a piece already in the plan is left out.
    const around = item.rule === "around";
    if (around && sameTopicAs(item.title, inputs.covered ?? [])) continue;
    if ((item.source === "keyword" || item.source === "ai-search" || around) && roundOf(item) === 1 && sameTopicAs(around ? item.title : (item.targetQuestions[0]?.text ?? item.title), pieces.filter((piece) => piece.status !== "dismissed").flatMap((piece) => [piece.title, ...piece.targetQuestions.map((question) => question.text)]))) continue;
    const piece: Piece = { id: uniqueId(item.title, taken), ...item, status: "planned", date: null, pinned: false, addedAt: stamp, updatedAt: stamp, research: null };
    added.push(piece);
    pieces.push(piece);
  }

  const plan: Plan = {
    format: PLAN_FORMAT,
    updatedAt: stamp,
    basedOn: { check: options.check },
    pace: options.pace,
    facts: options.facts,
    pieces: schedule(pieces, options.pace, now),
    ...(inputs.results?.histories.length ? { pages: inputs.results.histories } : {}),
    ...(held.length ? { held } : {}),
  };
  return { plan, added, updated, withdrawn, kept };
}

/* ---------- The calendar ---------- */

const KIND_ORDER: Record<PieceKind, number> = { new_page: 0, refresh: 1, placement: 2 };
/** Pieces per day at most, so a week's work isn't all on one day. */
export const dayShare = (perWeek: number, days: string[]) => Math.max(1, Math.ceil(perWeek / Math.max(1, days.length)));

/** The Monday of a date's week, as YYYY-MM-DD. */
export function weekOf(day: string) {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return localDay(date);
}

export function rank(pieces: Piece[]) {
  return [...pieces].sort((a, b) => b.score - a.score || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.id.localeCompare(b.id));
}

/**
 * Dates every open piece. Pieces in progress, approved or pinned keep
 * their dates and use up their week's room; the rest are placed by rank on
 * the owner's writing days from tomorrow, at most `perWeek` pieces of
 * writing a week. Improvements of existing pages have days of their own
 * when the pace says how many a week (`improvementsPerWeek`), so one never
 * takes an article's. Placement briefs are outreach, not writing: one a
 * week, on the week's first writing day.
 */
export function schedule(pieces: Piece[], pace: Pace, now = new Date()): Piece[] {
  const days = pace.days.filter((day) => WEEKDAYS.includes(day));
  const open = (piece: Piece) => piece.status !== "published" && piece.status !== "dismissed";
  const fixed = (piece: Piece) => piece.pinned || piece.status === "writing" || piece.status === "review" || piece.status === "approved";
  const own = pace.improvementsPerWeek !== undefined;
  const improves = (piece: Piece) => own && piece.kind === "refresh";
  const lanes = { writing: new Map<string, number>(), improving: new Map<string, number>() };
  const byDay = { writing: new Map<string, number>(), improving: new Map<string, number>() };
  const outreach = new Map<string, number>();
  const add = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const piece of pieces) {
    if (!open(piece) || !fixed(piece) || !piece.date) continue;
    if (piece.kind === "placement") add(outreach, weekOf(piece.date));
    else {
      add(lanes[improves(piece) ? "improving" : "writing"], weekOf(piece.date));
      add(byDay[improves(piece) ? "improving" : "writing"], piece.date);
    }
  }

  const slots = function* () {
    const cursor = new Date(now);
    cursor.setHours(12, 0, 0, 0);
    for (let step = 0; step < 3660; step++) {
      cursor.setDate(cursor.getDate() + 1);
      if (days.includes(WEEKDAYS[cursor.getDay()])) yield localDay(cursor);
    }
  };

  const dated = new Map<string, string | null>();
  const toPlace = rank(pieces.filter((piece) => open(piece) && !fixed(piece)));
  const outreachQueue = toPlace.filter((piece) => piece.kind === "placement");
  const place = (lane: "writing" | "improving", ranked: Piece[], perWeek: number) => {
    if (perWeek <= 0) return;
    const queue = [...ranked];
    for (const day of slots()) {
      if (!queue.length) break;
      const week = weekOf(day);
      // One the owner swapped out waits for a later week.
      const next = () => queue.findIndex((piece) => piece.swappedOut !== week);
      while (next() >= 0 && (lanes[lane].get(week) ?? 0) < perWeek && (byDay[lane].get(day) ?? 0) < dayShare(perWeek, pace.days)) {
        dated.set(queue.splice(next(), 1)[0].id, day);
        add(lanes[lane], week);
        add(byDay[lane], day);
      }
    }
  };
  if (days.length) place("improving", toPlace.filter(improves), pace.improvementsPerWeek ?? 0);
  if (days.length && pace.perWeek > 0) {
    place("writing", toPlace.filter((piece) => piece.kind !== "placement" && !improves(piece)), pace.perWeek);
    let next = 0;
    for (const day of slots()) {
      if (next >= outreachQueue.length) break;
      const week = weekOf(day);
      if ((outreach.get(week) ?? 0) >= 1) continue;
      dated.set(outreachQueue[next++].id, day);
      outreach.set(week, 1);
    }
  }
  return pieces.map((piece) => (dated.has(piece.id) ? { ...piece, date: dated.get(piece.id)! } : !open(piece) || fixed(piece) ? piece : { ...piece, date: null }));
}

/* ---------- Files ---------- */

export class PlanFileError extends Error {}

export function loadPlan(workspace: string): Plan | null {
  const file = path.join(workspace, PLAN_FILE);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let plan: Plan;
  try {
    plan = JSON.parse(text) as Plan;
  } catch {
    throw new PlanFileError(`${PLAN_FILE} isn't valid JSON. It is written by Answerkit; restore it from git, or delete it and run \`npx answerkit plan\` again.`);
  }
  if (plan.format !== PLAN_FORMAT || !Array.isArray(plan.pieces)) {
    throw new PlanFileError(`${PLAN_FILE} isn't a plan this version of Answerkit reads (format ${plan.format}).`);
  }
  return plan;
}

export function savePlan(workspace: string, plan: Plan, markdown: string) {
  const file = path.join(workspace, PLAN_FILE);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(plan, null, 2)}\n`);
  fs.renameSync(temp, file);
  fs.writeFileSync(path.join(workspace, PLAN_MARKDOWN), markdown);
}
