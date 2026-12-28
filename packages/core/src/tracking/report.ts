import { headlineMode, modeOf, inReportOrder, surfaceOf, type Mode } from "../surfaces.ts";
import { widen, type Unit } from "./margins.ts";
import type { Market } from "../providers/types.ts";
import { seriesKey } from "../workspace/question-id.ts";
import { nameKey } from "./mentions.ts";
import { lightRecords, recordsByJob, stillWaiting, type CheckRecords, type CheckRun, type CheckStore, type MentionRecord } from "./store.ts";

/* ---------------------------------------------------------------
   The report maths: everything the report shows, computed from one
   check. Counts only answers that were asked and parsed, and only one way
   of asking (the app, the API with search, or memory): never two added up.

   Ported from the Growth Avenue portal's report-data.ts and kept in
   step with it: fed the same answers, both give the same numbers, in
   the same order.
   --------------------------------------------------------------- */

export type ReportAnswer = {
  surfaceKey: string;
  assistant: string;
  attempt: number;
  named: boolean;
  position: number | null;
  recommended: string[];
  citations: { url: string; domain: string; title: string | null }[];
  text: string;
};

export type Report = {
  check: { id: string; label: string; createdAt: string; finishedAt: string | null; status: string };
  brand: { name: string; domains: string[] };
  /** Only when the check asked in more than one way: the one counted here. `assistants` lists them all. */
  mode?: Mode;
  /** Where the check asked from, when a country was set. */
  market?: Market;
  assistants: {
    key: string;
    assistant: string;
    label: string;
    answers: number;
    named: number;
    avgPosition: number | null;
    ownSiteCited: number;
  }[];
  totals: { answers: number; named: number; questions: number; samples: number };
  leaderboard: { name: string; answers: number; share: number; avgPosition: number; isSelf: boolean }[];
  sites: { domain: string; answers: number; isOwn: boolean }[];
  /** `market`: the question's own country, when it has one. */
  questions: { id: string; text: string; intent: string | null; market?: Market; named: number; total: number; answers: ReportAnswer[] }[];
};

type AssistantStats = Report["assistants"][number] & { positions: number[] };
type BoardEntry = { name: string; answers: number; positions: number[]; isSelf: boolean };
type QuestionEntry = Report["questions"][number];

/** A report question's series: its words and the place asked from. Two numbers are compared only when it's the same. */
export const seriesOf = (report: Pick<Report, "market">, question: Pick<QuestionEntry, "text" | "market">) => seriesKey(question, report.market);

export const isOwnDomain = (domain: string, own: string[]) => own.some((site) => domain === site || domain.endsWith(`.${site}`));

/**
 * Who a mention counts for. A mention that matched a tracked brand (yours
 * or a competitor's, by its name or any alias) counts for that brand,
 * under the brand's own name, so "Acme" and "Acme Analytics" are one line.
 * Other names are grouped by their spelling key; a company that only shares
 * a tracked brand's name has a line of its own that says so.
 */
export function mentionIdentity(mention: Pick<MentionRecord, "name" | "key" | "brand" | "not">) {
  if (mention.not) return { key: `other:${mention.key}`, name: `${mention.name} (another of that name)` };
  return mention.brand ? { key: `brand:${nameKey(mention.brand)}`, name: mention.brand } : { key: mention.key, name: mention.name };
}

/** The brands an answer recommends, in order, each once, by the name they count under. */
export function recommendedNames(mentions: Pick<MentionRecord, "name" | "key" | "brand" | "not" | "recommended">[]) {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const mention of mentions) {
    if (!mention.recommended) continue;
    const identity = mentionIdentity(mention);
    if (seen.has(identity.key)) continue;
    seen.add(identity.key);
    names.push(identity.name);
  }
  return names;
}

/** Code-point order, the same on every machine. */
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The counted rows of a check (asked and parsed), in report order: question, then assistant key, then attempt. */
export function countedRows(run: CheckRun, records: CheckRecords) {
  const { answers, extractions } = recordsByJob(records);
  const questionIndex = new Map(run.questions.map((question, index) => [question.id, index]));
  const rows = [];
  for (const [job, answer] of answers) {
    const extraction = extractions.get(job);
    const index = questionIndex.get(answer.question);
    if (!extraction || index === undefined) continue;
    rows.push({ answer, extraction, question: run.questions[index], index });
  }
  return rows.sort(
    (a, b) => a.index - b.index || byText(a.answer.surface, b.answer.surface) || a.answer.attempt - b.answer.attempt,
  );
}

/** The way of asking a report counts. */
export const reportMode = (report: Pick<Report, "mode" | "assistants">): Mode => report.mode ?? headlineMode(report.assistants.map((item) => item.key));

/**
 * `mode`: count this way of asking instead of the headline's, as when
 * comparing with a report that counts it. `without`: leave these questions out.
 */
export function buildReport(run: CheckRun, records: CheckRecords, options: { mode?: Mode; without?: ReadonlySet<string> } = {}): Report {
  const all = countedRows(run, records).filter((row) => !options.without?.has(row.question.id));
  const mode = options.mode ?? headlineMode(all.map((row) => row.answer.surface));
  const rows = all.filter((row) => modeOf(row.answer.surface) === mode);
  const brand = run.brands.find((item) => item.role === "self");
  const ownDomains: string[] = brand?.domains ?? [];

  const assistantStats = new Map<string, AssistantStats>();
  // Leaderboard: recommended brands, counted once per answer
  const board = new Map<string, BoardEntry>();
  // Sites cited, counted once per answer
  const sites = new Map<string, number>();
  const questions = new Map<string, QuestionEntry>();

  for (const row of all) {
    const surfaceKey = row.answer.surface;
    const surface = surfaceOf(surfaceKey);
    const answerMentions: MentionRecord[] = row.extraction.mentions ?? [];
    const answerCitations = (row.answer.citations ?? []).map((citation) => ({
      url: citation.url,
      domain: citation.domain,
      title: citation.title ?? null,
    }));
    const named = Boolean(row.extraction.named);
    const position = row.extraction.position ?? null;

    const stats: AssistantStats = assistantStats.get(surfaceKey) ?? {
      key: surfaceKey,
      assistant: surface?.assistant ?? surfaceKey,
      label: surface?.label ?? surfaceKey,
      answers: 0,
      named: 0,
      avgPosition: null,
      ownSiteCited: 0,
      positions: [],
    };
    stats.answers += 1;
    if (named) stats.named += 1;
    if (position) stats.positions.push(position);
    if (answerCitations.some((citation) => isOwnDomain(citation.domain, ownDomains))) stats.ownSiteCited += 1;
    assistantStats.set(surfaceKey, stats);
    // Each assistant has its line above; what follows adds answers up.
    if (modeOf(surfaceKey) !== mode) continue;

    const seen = new Set<string>();
    let recommendedRank = 0;
    for (const mention of answerMentions) {
      if (!mention.recommended) continue;
      recommendedRank += 1;
      const identity = mentionIdentity(mention);
      if (seen.has(identity.key)) continue;
      seen.add(identity.key);
      const entry: BoardEntry = board.get(identity.key) ?? {
        name: identity.name,
        answers: 0,
        positions: [],
        isSelf: mention.role === "self",
      };
      entry.answers += 1;
      entry.positions.push(recommendedRank);
      if (mention.role === "self") entry.isSelf = true;
      board.set(identity.key, entry);
    }
    // Named in the text but missed by extraction (or named without being recommended):
    // still count the answer for the brand, on the brand's own line.
    if (named && brand && ![...seen].some((key) => board.get(key)?.isSelf)) {
      const key = `brand:${nameKey(brand.name)}`;
      const entry: BoardEntry = board.get(key) ?? { name: brand.name, answers: 0, positions: [], isSelf: true };
      entry.answers += 1;
      entry.isSelf = true;
      board.set(key, entry);
    }

    for (const domain of new Set(answerCitations.map((citation) => citation.domain))) {
      sites.set(domain, (sites.get(domain) ?? 0) + 1);
    }

    const question: QuestionEntry = questions.get(row.question.id) ?? {
      id: row.question.id,
      text: row.question.text,
      intent: row.question.intent,
      ...(row.question.market ? { market: row.question.market } : {}),
      named: 0,
      total: 0,
      answers: [],
    };
    question.total += 1;
    if (named) question.named += 1;
    question.answers.push({
      surfaceKey,
      assistant: surface?.assistant ?? surfaceKey,
      attempt: row.answer.attempt,
      named,
      position,
      recommended: recommendedNames(answerMentions),
      citations: answerCitations,
      get text() {
        return row.answer.text ?? "";
      },
    });
    questions.set(row.question.id, question);
  }

  const assistants = [...assistantStats.values()]
    .sort((a, b) => inReportOrder(a.key, b.key))
    .map(({ positions, ...stats }) => ({
      ...stats,
      avgPosition: positions.length ? positions.reduce((sum, value) => sum + value, 0) / positions.length : null,
    }));

  const total = rows.length;
  const leaderboard = [...board.values()]
    .map((entry) => ({
      name: entry.name,
      answers: entry.answers,
      share: total ? entry.answers / total : 0,
      avgPosition: entry.positions.length ? entry.positions.reduce((sum, value) => sum + value, 0) / entry.positions.length : 0,
      isSelf: entry.isSelf,
    }))
    .sort((a, b) => b.answers - a.answers || a.avgPosition - b.avgPosition);

  const maxAttempt = rows.reduce((max, row) => Math.max(max, row.answer.attempt), 1);

  return {
    check: { id: run.id, label: run.label, createdAt: run.createdAt, finishedAt: run.finishedAt, status: run.status },
    brand: { name: brand?.name || "Your brand", domains: ownDomains },
    ...(rows.length < all.length ? { mode } : {}),
    ...(run.market ? { market: run.market } : {}),
    assistants,
    totals: {
      answers: total,
      named: rows.filter((row) => row.extraction.named).length,
      questions: questions.size,
      samples: maxAttempt,
    },
    leaderboard,
    sites: [...sites.entries()]
      .map(([domain, answers]) => ({ domain, answers, isOwn: isOwnDomain(domain, ownDomains) }))
      .sort((a, b) => b.answers - a.answers),
    questions: [...questions.values()],
  };
}

export async function loadReport(store: CheckStore, id: string): Promise<Report | null> {
  const run = await store.loadCheck(id);
  return run ? buildReport(run, await lightRecords(store, id)) : null;
}

/** One check on the trend line: how often you were named, overall and per assistant. */
export type TrendPoint = {
  id: string;
  label: string;
  at: string;
  answers: number;
  named: number;
  /** By assistant name, as on the portal's trend lines. */
  assistants: Record<string, { answers: number; named: number }>;
};

/** A check's point on the trend line, or null when it has no counted answers. */
export function trendPoint(run: CheckRun, records: CheckRecords, options: { mode?: Mode } = {}): TrendPoint | null {
  const rows = countedRows(run, records);
  const mode = options.mode ?? headlineMode(rows.map((row) => row.answer.surface));
  if (!rows.some((row) => modeOf(row.answer.surface) === mode)) return null;
  const point: TrendPoint = { id: run.id, label: run.label, at: run.finishedAt ?? run.createdAt, answers: 0, named: 0, assistants: {} };
  for (const row of rows) {
    const named = Boolean(row.extraction.named);
    if (modeOf(row.answer.surface) === mode) {
      point.answers += 1;
      if (named) point.named += 1;
    }
    const assistant = surfaceOf(row.answer.surface)?.assistant ?? row.answer.surface;
    const entry = point.assistants[assistant] ?? { answers: 0, named: 0 };
    entry.answers += 1;
    if (named) entry.named += 1;
    point.assistants[assistant] = entry;
  }
  return point;
}

/** Every check with counted answers and none still to come from a queue, oldest first; all of them counting the latest one's way of asking. */
export async function loadTrend(store: CheckStore): Promise<TrendPoint[]> {
  const points: TrendPoint[] = [];
  let mode: Mode | undefined;
  for (const id of [...(await store.listChecks())].reverse()) {
    const run = await store.loadCheck(id);
    if (!run) continue;
    const records = await lightRecords(store, id);
    if (stillWaiting(run, records)) continue;
    const point = trendPoint(run, records, { mode });
    if (!point) continue;
    mode ??= headlineMode(countedRows(run, records).map((row) => row.answer.surface));
    points.push(point);
  }
  return points.reverse();
}

/* ---------------------------------------------------------------
   Against the last check.
   --------------------------------------------------------------- */

export type Rate = { named: number; answers: number };

/**
 * The change in a rate, in percentage points, and the margin a change
 * must pass to be more than the usual difference between two samples
 * this size (about 95%; answers vary between runs). It takes the answers
 * as independent: with several questions, or one asked over weeks, use
 * margins.ts, which widens it.
 */
export function rateChange(now: Rate, before: Rate) {
  const p1 = now.answers ? now.named / now.answers : 0;
  const p0 = before.answers ? before.named / before.answers : 0;
  const change = (p1 - p0) * 100;
  // A little smoothing so 0 of 10 against 0 of 10 still has a margin.
  const smooth = (rate: Rate) => (rate.named + 1) / (rate.answers + 2);
  const variance = (rate: Rate) => (smooth(rate) * (1 - smooth(rate))) / Math.max(1, rate.answers);
  const margin = 196 * Math.sqrt(variance(now) + variance(before));
  return { change, margin, clear: now.answers > 0 && before.answers > 0 && Math.abs(change) > margin };
}

export type Comparison = {
  previous: { id: string; label: string; createdAt: string; answers: number; named: number };
  overall: { now: Rate; before: Rate } & ReturnType<typeof rateChange>;
  assistants: ({ key: string; assistant: string; now: Rate; before: Rate | null } & Partial<ReturnType<typeof rateChange>>)[];
  questions: { id: string; text: string; now: Rate; before: Rate | null }[];
  leaderboard: { name: string; isSelf: boolean; now: number; before: number | null; shareNow: number; shareBefore: number | null }[];
  sites: { added: string[]; dropped: string[] };
  ownSiteCited: { now: number; before: number };
  /** Questions reworded, or moved to another country, between the two checks: in neither side of the comparison. */
  changed?: { id: string; text: string; before: string }[];
};

export type CheckToCompare = { run: CheckRun; records: CheckRecords };

/**
 * What moved since the previous check, like for like: a question asked in
 * other words or from another country than before is left out of both
 * sides. Null when nothing is left to compare.
 */
export function compareChecks(current: CheckToCompare, previous: CheckToCompare, options: { mode?: Mode } = {}): Comparison | null {
  const [now, before] = [buildReport(current.run, current.records, options), buildReport(previous.run, previous.records, options)];
  const changed = now.questions.flatMap((question) => {
    const then = before.questions.find((item) => item.id === question.id);
    return then && seriesOf(before, then) !== seriesOf(now, question) ? [{ id: question.id, text: question.text, before: then.text }] : [];
  });
  if (!changed.length) return compareReports(now, before);
  const mode = options.mode ?? reportMode(now);
  const without = new Set(changed.map((question) => question.id));
  const [likeNow, likeBefore] = [buildReport(current.run, current.records, { mode, without }), buildReport(previous.run, previous.records, { mode, without })];
  return likeNow.totals.answers && likeBefore.totals.answers ? { ...compareReports(likeNow, likeBefore), changed } : null;
}

/** The change in a rate made of several questions, its margin worked out across them. */
export function questionsChange(questions: { id: string; now: Rate | null; before: Rate | null }[]) {
  const add = (side: "now" | "before") => questions.reduce((sum, item) => ({ named: sum.named + (item[side]?.named ?? 0), answers: sum.answers + (item[side]?.answers ?? 0) }), { named: 0, answers: 0 });
  const units = (side: "now" | "before"): Unit[] => questions.flatMap((item) => (item[side]?.answers ? [{ q: item.id, block: 0, x: item[side].named, w: item[side].answers }] : []));
  return widen(rateChange(add("now"), add("before")), units("now"), units("before"), 100);
}

/** What moved between two reports. Both should count the same way of asking (reportMode); compareChecks also keeps two wordings, and two countries, apart. */
export function compareReports(current: Report, previous: Report): Comparison {
  const rate = (named: number, answers: number): Rate => ({ named, answers });
  const overallNow = rate(current.totals.named, current.totals.answers);
  const overallBefore = rate(previous.totals.named, previous.totals.answers);

  // Each question's own numbers in both checks, for the margins.
  const paired = (count: (question: QuestionEntry) => Rate) => {
    const sides = new Map<string, { id: string; now: Rate | null; before: Rate | null }>();
    for (const question of current.questions) sides.set(seriesOf(current, question), { id: seriesOf(current, question), now: count(question), before: null });
    for (const question of previous.questions) {
      const series = seriesOf(previous, question);
      sides.set(series, { ...(sides.get(series) ?? { id: series, now: null }), before: count(question) });
    }
    return questionsChange([...sides.values()]);
  };
  const onAssistant = (key: string) => (question: QuestionEntry): Rate => {
    const own = question.answers.filter((answer) => answer.surfaceKey === key);
    return rate(own.filter((answer) => answer.named).length, own.length);
  };

  const assistants = current.assistants.map((assistant) => {
    const before = previous.assistants.find((item) => item.key === assistant.key);
    const now = rate(assistant.named, assistant.answers);
    const then = before ? rate(before.named, before.answers) : null;
    return { key: assistant.key, assistant: assistant.assistant, now, before: then, ...(then ? (modeOf(assistant.key) === reportMode(current) ? paired(onAssistant(assistant.key)) : rateChange(now, then)) : {}) };
  });

  const questions = current.questions.map((question) => {
    const before = previous.questions.find((item) => item.id === question.id && seriesOf(previous, item) === seriesOf(current, question));
    return { id: question.id, text: question.text, now: rate(question.named, question.total), before: before ? rate(before.named, before.total) : null };
  });

  const key = (name: string) => name.toLowerCase();
  const top = current.leaderboard.slice(0, 10);
  const dropped = previous.leaderboard.slice(0, 10).filter((entry) => !top.some((item) => key(item.name) === key(entry.name)));
  const leaderboard = [...top, ...dropped].map((entry) => {
    const now = current.leaderboard.find((item) => key(item.name) === key(entry.name));
    const before = previous.leaderboard.find((item) => key(item.name) === key(entry.name));
    return {
      name: entry.name,
      isSelf: entry.isSelf,
      now: now?.answers ?? 0,
      before: before ? before.answers : null,
      shareNow: now?.share ?? 0,
      shareBefore: before ? before.share : null,
    };
  });

  const topSites = (report: Report) => report.sites.slice(0, 15).map((site) => site.domain);
  const sitesNow = topSites(current);
  const sitesBefore = topSites(previous);
  const own = (report: Report) => report.assistants.reduce((sum, assistant) => sum + assistant.ownSiteCited, 0);

  return {
    previous: {
      id: previous.check.id,
      label: previous.check.label,
      createdAt: previous.check.createdAt,
      answers: previous.totals.answers,
      named: previous.totals.named,
    },
    overall: { now: overallNow, before: overallBefore, ...paired((question) => rate(question.named, question.total)) },
    assistants,
    questions,
    leaderboard,
    sites: {
      added: sitesNow.filter((domain) => !sitesBefore.includes(domain)),
      dropped: sitesBefore.filter((domain) => !sitesNow.includes(domain)),
    },
    ownSiteCited: { now: own(current), before: own(previous) },
  };
}
