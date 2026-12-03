import { appendLog } from "../workspace/files.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { loadPlan } from "./plan.ts";
import { learnedPages } from "./research.ts";
import { fallbackSeeds, loadTopics, quoteTopics, researchTopics, saveTopics, SEED_INSTRUCTIONS, seedMaterial, type Topic } from "./topics.ts";

/**
 * One round of keyword research for the plan: seeds (given, kept from
 * before, proposed by the writing model, or taken from the buyer
 * questions), ideas from DataForSEO, the ones that repeat nothing already
 * planned or published, each checked against today's results, stored in
 * keywords/topics.json for the plan to pick up. Logged as "keywords"
 * spending, which counts against the monthly cap.
 */

export type FindTopicsOptions = {
  /** Seed terms to use (and keep) instead of the stored ones. */
  seeds?: string[];
  /** How many new topics to add. Default: two weeks at the plan's pace. */
  wanted?: number;
  login: string;
  password: string;
  propose?: ((input: string, instructions: string) => Promise<{ seeds: string[]; costUsd: number }>) | null;
  fetcher?: typeof fetch;
  now?: Date;
};

/** Texts the new topics mustn't repeat: the buyer questions, every piece in the plan, every page learned from the site, every topic found before. */
export function existingTopics(workspace: string) {
  const plan = loadPlan(workspace);
  const stored = loadTopics(workspace);
  return [
    ...loadWorkspace(workspace).questions.map((question) => question.text),
    ...(plan?.pieces ?? []).filter((piece) => piece.status !== "dismissed").flatMap((piece) => [piece.title, ...piece.targetQuestions.map((question) => question.text)]),
    ...learnedPages(workspace).map((page) => page.title).filter(Boolean),
    ...stored.topics.map((topic) => topic.keyword),
  ];
}

export async function findTopics(workspace: string, options: FindTopicsOptions) {
  const loaded = loadWorkspace(workspace);
  const stored = loadTopics(workspace);
  const now = options.now ?? new Date();
  let spent = 0;

  let seeds = options.seeds?.length ? options.seeds : stored.seeds;
  let seedsFrom = options.seeds?.length ? "given" : stored.seeds.length ? "kept from before" : "";
  if (!seeds.length && options.propose) {
    const facts = loaded.facts.filter((fact) => fact.status === "sourced" && /sell|offer|what we|product|service/i.test(fact.section)).map((fact) => fact.text);
    const proposed = await options.propose(seedMaterial(loaded.profile, facts, loaded.questions.map((question) => question.text)), SEED_INSTRUCTIONS);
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
  const result = await researchTopics({
    seeds,
    location: loaded.settings.keywords.location,
    language: loaded.settings.keywords.language ?? loaded.profile.languages[0]?.split("-")[0] ?? "en",
    existing: existingTopics(workspace),
    ownDomains: loaded.profile.domains,
    wanted,
    maxDifficulty: loaded.settings.keywords.maxDifficulty,
    minVolume: loaded.settings.keywords.minVolume,
    login: options.login,
    password: options.password,
    fetcher: options.fetcher,
    now,
  });
  spent += result.costUsd;
  const topics: Topic[] = [...stored.topics, ...result.topics];
  saveTopics(workspace, { format: 1, seeds, topics, rejected: [...stored.rejected, ...result.rejected].slice(-500) });
  appendLog(workspace, { command: "keywords", kind: "topics", seeds: seeds.length, added: result.topics.length, spentUsd: Number(spent.toFixed(6)) }, now);
  return { seeds, seedsFrom, added: result.topics, rejected: result.rejected, spentUsd: spent, wanted };
}

/** The most one round can cost: the seed proposal, 200 ideas, and live results for each topic wanted. */
export const topicsQuote = (wanted: number) => 0.005 + quoteTopics(200, wanted);
