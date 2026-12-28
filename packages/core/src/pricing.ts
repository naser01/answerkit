/**
 * List prices in USD per 1M tokens, plus the per-search fee, checked
 * 2026-11-29 (OpenAI pricing page; OpenRouter /api/v1/models).
 *
 * OpenRouter reports the actual charge with each answer, so these are
 * only used for OpenAI estimates and for budget guards.
 */
export const PRICES_CHECKED = "2026-11-29";

type ModelPrice = { input: number; cachedInput: number; output: number; perSearch: number };

const MODEL_PRICES: Record<string, ModelPrice> = {
  // OpenAI, direct
  "gpt-5.6-luna": { input: 0.2, cachedInput: 0.02, output: 1.2, perSearch: 0.01 },
  "gpt-5.6-terra": { input: 2, cachedInput: 0.2, output: 12, perSearch: 0.01 },
  "gpt-5.6-sol": { input: 4, cachedInput: 0.4, output: 20, perSearch: 0.01 },
  "gpt-5.5": { input: 5, cachedInput: 0.5, output: 30, perSearch: 0.01 },
  "gpt-5.4-mini": { input: 0.75, cachedInput: 0.075, output: 4.5, perSearch: 0.01 },
  "gpt-5.4-nano": { input: 0.2, cachedInput: 0.02, output: 1.25, perSearch: 0.01 },
  // Through OpenRouter
  "openai/gpt-5.6-luna": { input: 0.2, cachedInput: 0.02, output: 1.2, perSearch: 0.01 },
  "openai/gpt-5.6-terra": { input: 2, cachedInput: 0.2, output: 12, perSearch: 0.01 },
  "perplexity/sonar": { input: 1, cachedInput: 1, output: 1, perSearch: 0.005 },
  "perplexity/sonar-pro": { input: 3, cachedInput: 3, output: 15, perSearch: 0.005 },
  "google/gemini-3.8-flash": { input: 0.83, cachedInput: 0.83, output: 4.13, perSearch: 0.014 },
  "anthropic/claude-sonnet-5.5": { input: 2, cachedInput: 2, output: 10, perSearch: 0.01 },
  "anthropic/claude-haiku-5.5": { input: 0.1, cachedInput: 0.1, output: 0.5, perSearch: 0.01 },
  "x-ai/grok-4.7": { input: 2, cachedInput: 2, output: 6, perSearch: 0.005 },
};

/** The highest search fee above: what a model without a list price is held at. */
const HIGHEST_SEARCH_FEE = 0.014;

/** The longest answer a model named in the settings may write; the caps hold for all of it. */
export const MAX_OUTPUT_TOKENS = 16_000;

/** The most a model may charge, in USD per million tokens, for one the kit has no list price for. */
type Ceiling = { input: number; output: number };

export type TokenUsage = { inputTokens: number; cachedTokens: number; outputTokens: number };

function priceFor(model: string): ModelPrice {
  // Providers may report a dated snapshot ("gpt-5.6-luna-2026-...").
  const key = Object.keys(MODEL_PRICES)
    .sort((a, b) => b.length - a.length)
    .find((name) => model === name || model.startsWith(`${name}-`));
  if (!key) throw new Error(`No price on file for model ${model}`);
  return MODEL_PRICES[key];
}

export function costUsd(model: string, usage: TokenUsage, searchCalls = 0, ceiling?: Ceiling): number {
  const price = ceiling ? { input: ceiling.input, cachedInput: ceiling.input, output: ceiling.output, perSearch: HIGHEST_SEARCH_FEE } : priceFor(model);
  const uncached = Math.max(0, usage.inputTokens - usage.cachedTokens);
  return (
    (uncached * price.input + usage.cachedTokens * price.cachedInput + usage.outputTokens * price.output) / 1e6 +
    searchCalls * price.perSearch
  );
}

/**
 * A deliberately high guess used to stop a run before it can overspend:
 * the spending caps count every call at this until its real cost is
 * known. Answers from search averaged 24,000 tokens read and two searches
 * in November 2026, and the largest seen was under 60% of this.
 */
export function worstCaseUsd(model: string, searches: boolean, ceiling?: Ceiling): number {
  return costUsd(
    model,
    { inputTokens: searches ? 100_000 : 4_000, cachedTokens: 0, outputTokens: ceiling ? MAX_OUTPUT_TOKENS : 6_000 },
    searches ? 8 : 0,
    ceiling,
  );
}

/**
 * What one answer usually costs, for quotes before anything has been
 * asked: about 24,000 tokens read and 1,800 written with two searches
 * (an answer from search), or 300 read and 1,000 written without.
 * Measured on gpt-5.6-luna answers in November 2026; later quotes use
 * what the workspace's own checks actually cost.
 */
export function typicalUsd(model: string, searches: boolean, ceiling?: Ceiling): number {
  return costUsd(
    model,
    { inputTokens: searches ? 24_000 : 300, cachedTokens: 0, outputTokens: searches ? 1_800 : 1_000 },
    searches ? 2 : 0,
    ceiling,
  );
}

/**
 * Finding the brands in one answer: at most and usually (question, answer
 * and the listed brands). At most covers both calls it can take: the
 * reading, and the check of names it found only in the text.
 */
export function extractionUsd(model: string, kind: "worst" | "typical"): number {
  return kind === "worst"
    ? costUsd(model, { inputTokens: 9_000, cachedTokens: 0, outputTokens: 5_000 }) + checkingUsd(model)
    : costUsd(model, { inputTokens: 2_300, cachedTokens: 0, outputTokens: 650 });
}

/** The most that checking one answer's candidates could cost: up to three short passages a brand. */
export function checkingUsd(model: string): number {
  return costUsd(model, { inputTokens: 5_000, cachedTokens: 0, outputTokens: 1_000 });
}
