import { fetchKeywords, KeywordError, quoteKeywords } from "../addons/keywords.ts";
import { costUsd } from "../pricing.ts";
import type { SearchConsoleData } from "../tracking/search-console.ts";
import type { Report } from "../tracking/report.ts";
import { appendLog } from "../workspace/files.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { latestEvidence } from "./make.ts";
import { loadTracking, skipHolds } from "../tracking/decisions.ts";
import { localDay } from "../tracking/run.ts";
import { loadPlan } from "./plan.ts";
import { sitePages } from "./research.ts";
import { suggestionsFor } from "./suggest.ts";
import {
  fallbackSeeds,
  loadTopics,
  PICK_INSTRUCTIONS,
  rulePick,
  ruleIntent,
  sameTopicAs,
  saveTopics,
  SEED_INSTRUCTIONS,
  seedMaterial,
  topicShaped,
  type Candidate,
  type Topic,
  type TopicPicker,
} from "./topics.ts";

/**
 * One round of topic finding for the plan, with nothing but what the owner
 * already has: seed terms (given, kept from before, proposed by the writing
 * model, or taken from the buyer questions), Google's suggestions for them,
 * the searches Search Console says the site was shown for, and the
 * competitors AI recommends. The writing model picks what this business's
 * buyers would search (about a cent); without a key, simple rules do. A
 * DataForSEO login, if there is one, adds search volumes, difficulty and
 * today's top results. Stored in keywords/topics.json for the plan to pick
 * up, and logged as "keywords" spending, which counts against the monthly cap.
 */

export type FindTopicsOptions = {
  /** Seed terms to use (and keep) instead of the stored ones. */
  seeds?: string[];
  /** How many new topics to add. Default: two weeks at the plan's pace. */
  wanted?: number;
  /** The writing model's seed proposal (null without a key). */
  propose?: ((input: string, instructions: string) => Promise<{ seeds: string[]; costUsd: number }>) | null;
  /** The writing model's pick (null without a key: simple rules pick). */
  pick?: TopicPicker | null;
  /** Optional: a DataForSEO login adds search volumes, difficulty and today's top results. */
  dataforseo?: { login: string; password: string } | null;
  fetcher?: typeof fetch;
  now?: Date;
  /** For tests: no pause between suggestion requests. */
  suggestDelayMs?: number;
};

/** Texts the new topics mustn't repeat: the topics the owner skipped, the buyer questions, every piece in the plan, every page learned from the site, every topic found before. */
export function existingTopics(workspace: string, now = new Date()) {
  const plan = loadPlan(workspace);
  const stored = loadTopics(workspace);
  return [
    ...turnedDown(workspace, now).map((skip) => skip.topic),
    ...loadWorkspace(workspace).questions.map((question) => question.text),
    ...(plan?.pieces ?? []).filter((piece) => piece.status !== "dismissed").flatMap((piece) => [piece.title, ...piece.targetQuestions.map((question) => question.text)]),
    ...sitePages(workspace).map((page) => page.title).filter(Boolean),
    ...stored.topics.map((topic) => topic.keyword),
  ];
}

/** The topics the owner skipped that still hold, newest last. */
const turnedDown = (workspace: string, now: Date) => loadTracking(workspace).value.notTopics.filter((skip) => skipHolds(skip, localDay(now)));

const clean = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Searches the site was shown for that a page could do better on: not the
 * brand's own name, not ones already near the top, not the ones the plan
 * already lifts (positions 8 to 20 with 50 or more impressions). If one of
 * the site's pages shows on the first two pages for it, the topic is a
 * refresh of that page.
 */
export function searchConsoleCandidates(data: SearchConsoleData | null, brandWords: string[]): Candidate[] {
  if (!data) return [];
  const out: Candidate[] = [];
  for (const row of data.queries) {
    const keyword = clean(row.key);
    if (row.impressions < 10 || row.position < 4) continue;
    if (row.position >= 8 && row.position <= 20 && row.impressions >= 50) continue;
    if (brandWords.some((word) => word && keyword.includes(word))) continue;
    const best = (data.pairs ?? []).filter((pair) => clean(pair.query) === keyword).sort((a, b) => a.position - b.position)[0];
    const own = best && best.position <= 20 ? { url: best.page, rank: Math.round(best.position) } : null;
    out.push({
      keyword,
      sources: ["search-console"],
      evidence: `shown ${row.impressions} times in Google search (${data.range.start} to ${data.range.end}), at position ${Math.round(row.position)}${own ? ` with ${own.url}` : ""}`,
      impressions: row.impressions,
      own,
      intent: null,
    });
  }
  return out;
}

/** The brands AI recommends instead (from the latest check, then competitors.md): "X alternatives" and "<brand> vs X". */
export function competitorCandidates(report: Report | null, listed: string[], brand: string, most = 3): Candidate[] {
  const rivals: { name: string; why: string }[] = [];
  for (const entry of (report?.leaderboard ?? []).filter((item) => !item.isSelf && item.answers > 0).sort((a, b) => b.answers - a.answers)) {
    rivals.push({ name: entry.name, why: `AI assistants recommended ${entry.name} in ${entry.answers} of ${report!.totals.answers} answers` });
  }
  for (const name of listed) {
    if (!rivals.some((rival) => clean(rival.name) === clean(name))) rivals.push({ name, why: `${name} is in your competitors list` });
  }
  const own = clean(brand);
  return rivals.slice(0, most).flatMap(({ name, why }) => {
    const rival = clean(name);
    const pair: Candidate[] = [{ keyword: `${rival} alternatives`, sources: ["competitor"], evidence: why, impressions: null, own: null, intent: "commercial" }];
    if (own) pair.push({ keyword: `${own} vs ${rival}`, sources: ["competitor"], evidence: why, impressions: null, own: null, intent: "commercial" });
    return pair;
  });
}

/** The most the writing model's part of a round can cost: proposing seeds, and picking from up to 80 candidates. */
export function topicsModelWorstCase(model: string) {
  const bare = model.replace(/^openai\//, "");
  const usage = (input: number, output: number) => ({ inputTokens: input, cachedTokens: 0, outputTokens: output });
  try {
    return costUsd(bare, usage(2_000, 1_000)) + costUsd(bare, usage(6_000, 4_000));
  } catch {
    return 0.1;
  }
}

/**
 * The most one round can cost. Google's suggestions and Search Console are
 * free; the writing model's part is pennies (nothing without a key, when
 * rules pick); DataForSEO's data only if it's connected.
 */
export const topicsQuote = (wanted: number, options: { model: string | null; dataforseo: boolean }) =>
  (options.model ? topicsModelWorstCase(options.model) : 0) + (options.dataforseo ? quoteKeywords(wanted, true).total : 0);

export async function findTopics(workspace: string, options: FindTopicsOptions = {}) {
  const loaded = loadWorkspace(workspace);
  const stored = loadTopics(workspace);
  const now = options.now ?? new Date();
  const location = loaded.settings.keywords.location;
  const language = loaded.settings.keywords.language ?? loaded.profile.languages[0]?.split("-")[0] ?? "en";
  let spent = 0;

  let seeds = options.seeds?.length ? options.seeds.map(clean) : stored.seeds;
  let seedsFrom = options.seeds?.length ? "given" : stored.seeds.length ? "kept from before" : "";
  if (!seeds.length && options.propose) {
    const facts = loaded.facts.filter((fact) => fact.status === "sourced" && /sell|offer|what we|product|service/i.test(fact.section)).map((fact) => fact.text);
    const proposed = await options.propose(seedMaterial(loaded.profile, facts, loaded.questions.map((question) => question.text), turnedDown(workspace, now)), SEED_INSTRUCTIONS);
    spent += proposed.costUsd;
    seeds = proposed.seeds;
    seedsFrom = "proposed from the profile and facts";
  }
  if (!seeds.length) {
    seeds = fallbackSeeds(loaded.questions.map((question) => question.text));
    seedsFrom = "taken from the buyer questions";
  }
  if (!seeds.length) throw new Error("No seed terms: add buyer questions, or give seeds (npx answerkit topics --seeds \"term, term\").");

  const pace = loaded.settings.content.perWeek;
  const wanted = Math.max(1, options.wanted ?? pace * 2);

  // Short topics found before lead further in: their suggestions are the next layer down.
  const deeper = stored.topics
    .filter((topic) => topic.sources.includes("suggest") && topic.keyword.split(" ").length <= 4 && !seeds.includes(topic.keyword))
    .slice(-5)
    .map((topic) => topic.keyword);
  const suggestions = await suggestionsFor([...seeds, ...deeper], { workspace, language, location, fetcher: options.fetcher, now, delayMs: options.suggestDelayMs });

  const { report, searchNow } = await latestEvidence(workspace);
  const brand = loaded.profile.name;
  const brandWords = [clean(brand), ...loaded.profile.domains.map((domain) => domain.split(".")[0].toLowerCase())].filter((word) => word.length >= 3);

  // Every candidate once, strongest source first; repeats of what's planned, published or found before are set aside.
  const candidates: Candidate[] = [];
  const rejected: { keyword: string; why: string }[] = [];
  const taken = existingTopics(workspace, now);
  const seedSet = new Set([...seeds, ...deeper]);
  const add = (candidate: Candidate) => {
    const keyword = clean(candidate.keyword);
    if (!topicShaped(keyword) || seedSet.has(keyword)) return;
    const twin = candidates.find((item) => item.keyword === keyword || sameTopicAs(keyword, [item.keyword]));
    if (twin) {
      // A second source is more evidence; the same source again (another seed's suggestion) adds nothing.
      if (candidate.sources.some((source) => !twin.sources.includes(source))) {
        twin.sources.push(...candidate.sources.filter((source) => !twin.sources.includes(source)));
        twin.evidence = `${twin.evidence}; ${candidate.evidence}`;
      }
      return;
    }
    const repeat = sameTopicAs(keyword, taken);
    if (repeat) {
      if (!rejected.some((item) => item.keyword === keyword)) rejected.push({ keyword, why: `the same topic as "${repeat}"` });
      return;
    }
    candidates.push({ ...candidate, keyword, sources: [...candidate.sources] });
  };
  const consoleCandidates = searchConsoleCandidates(searchNow, brandWords);
  const competitor = competitorCandidates(report, loaded.competitors.map((item) => item.name), brand);
  consoleCandidates.forEach(add);
  competitor.forEach(add);
  for (const phrase of suggestions.phrases) add({ keyword: phrase.text, sources: ["suggest"], evidence: `Google suggests it for "${phrase.seed}"`, impressions: null, own: null, intent: null });

  // The pick: the writing model if there's a key, simple rules otherwise.
  let chosen: Candidate[];
  let pickedBy: "model" | "rules" = "rules";
  if (options.pick && candidates.length) {
    const offered = candidates.slice(0, 80);
    const facts = loaded.facts.filter((fact) => fact.status === "sourced").map((fact) => fact.text);
    const answer = await options.pick(seedMaterial(loaded.profile, facts, loaded.questions.map((question) => question.text), turnedDown(workspace, now)), offered.map(({ keyword, evidence }) => ({ keyword, evidence })), wanted);
    spent += answer.costUsd;
    pickedBy = "model";
    chosen = [];
    for (const pick of answer.picked) {
      const match = offered.find((item) => item.keyword === clean(pick.keyword));
      if (match && !chosen.includes(match) && chosen.length < wanted) chosen.push({ ...match, intent: match.intent ?? (pick.intent || null) });
    }
    // The model's own ideas fill what the evidence couldn't, marked as having none.
    for (const idea of answer.proposed) {
      if (chosen.length >= wanted) break;
      const keyword = clean(idea.keyword);
      if (!topicShaped(keyword) || sameTopicAs(keyword, [...taken, ...candidates.map((item) => item.keyword)])) continue;
      chosen.push({ keyword, sources: ["model"], evidence: "proposed by the writing model, no search evidence", impressions: null, own: null, intent: idea.intent || ruleIntent(keyword) });
    }
  } else {
    chosen = rulePick(candidates, wanted);
  }

  // Optional: volumes, difficulty and today's top results from DataForSEO, for those who have an account.
  const foundAt = now.toISOString();
  let topics: Topic[] = chosen.map((candidate) => ({
    keyword: candidate.keyword,
    sources: candidate.sources,
    evidence: candidate.evidence,
    impressions: candidate.impressions,
    volume: null,
    difficulty: null,
    cpc: null,
    intent: candidate.intent ?? ruleIntent(candidate.keyword),
    serp: [],
    own: candidate.own,
    location,
    language,
    foundAt,
  }));
  let dataforseoProblem: string | null = null;
  if (options.dataforseo && topics.length) {
    try {
      const data = await fetchKeywords({ terms: topics.map((topic) => topic.keyword), location, language, serp: true, ...options.dataforseo, fetcher: options.fetcher, now });
      spent += data.costUsd;
      const { maxDifficulty, minVolume } = loaded.settings.keywords;
      topics = topics.flatMap((topic) => {
        const record = data.records.find((item) => item.keyword === topic.keyword);
        if (!record) return [topic];
        const why =
          record.volume !== null && record.volume < minVolume
            ? `fewer than ${minVolume} searches a month`
            : record.difficulty !== null && record.difficulty > maxDifficulty
              ? `difficulty ${record.difficulty}, over ${maxDifficulty}`
              : null;
        if (why) {
          rejected.push({ keyword: topic.keyword, why });
          return [];
        }
        const serp = record.serp ?? [];
        const mine = serp.find((item) => loaded.profile.domains.some((domain) => item.domain === domain || item.domain.endsWith(`.${domain}`)));
        return [
          {
            ...topic,
            volume: record.volume,
            difficulty: record.difficulty,
            cpc: record.cpc,
            serp,
            own: topic.own ?? (mine ? { url: mine.url, rank: mine.rank } : null),
            evidence: record.volume === null ? topic.evidence : `${topic.evidence}; ${record.volume} searches a month`,
          },
        ];
      });
    } catch (error) {
      if (!(error instanceof KeywordError)) throw error;
      dataforseoProblem = error.message;
    }
  }

  saveTopics(workspace, { format: 1, seeds, topics: [...stored.topics, ...topics], rejected: [...stored.rejected, ...rejected].slice(-500) });
  appendLog(
    workspace,
    { command: "keywords", kind: "topics", seeds: seeds.length, added: topics.length, pickedBy, suggestions: suggestions.requests, spentUsd: Number(spent.toFixed(6)) },
    now,
  );
  return {
    seeds,
    seedsFrom,
    added: topics,
    rejected,
    spentUsd: spent,
    wanted,
    pickedBy,
    found: { suggestions: suggestions.phrases.length, searchConsole: consoleCandidates.length, competitors: competitor.length, candidates: candidates.length },
    suggestionsBlocked: suggestions.blocked,
    dataforseoProblem,
  };
}
