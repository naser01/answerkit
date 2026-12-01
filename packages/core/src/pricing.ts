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
  "perplexity/sonar": { input: 1, cachedInput: 1, output: 1, perSearch: 0.005 },
  "perplexity/sonar-pro": { input: 3, cachedInput: 3, output: 15, perSearch: 0.005 },
  "google/gemini-3.8-flash": { input: 0.83, cachedInput: 0.83, output: 4.13, perSearch: 0.014 },
  "anthropic/claude-sonnet-5.5": { input: 2, cachedInput: 2, output: 10, perSearch: 0.01 },
  "anthropic/claude-haiku-5.5": { input: 0.1, cachedInput: 0.1, output: 0.5, perSearch: 0.01 },
  "x-ai/grok-4.7": { input: 2, cachedInput: 2, output: 6, perSearch: 0.005 },
};

export type TokenUsage = { inputTokens: number; cachedTokens: number; outputTokens: number };

function priceFor(model: string): ModelPrice {
  // Providers may report a dated snapshot ("gpt-5.6-luna-2026-...").
  const key = Object.keys(MODEL_PRICES)
    .sort((a, b) => b.length - a.length)
    .find((name) => model === name || model.startsWith(`${name}-`));
  if (!key) throw new Error(`No price on file for model ${model}`);
  return MODEL_PRICES[key];
}

export function costUsd(model: string, usage: TokenUsage, searchCalls = 0): number {
  const price = priceFor(model);
  const uncached = Math.max(0, usage.inputTokens - usage.cachedTokens);
  return (
    (uncached * price.input + usage.cachedTokens * price.cachedInput + usage.outputTokens * price.output) / 1e6 +
    searchCalls * price.perSearch
  );
}

/** A deliberately high guess used to stop a run before it can overspend. */
export function worstCaseUsd(model: string, searches: boolean): number {
  return costUsd(
    model,
    { inputTokens: searches ? 60_000 : 2_000, cachedTokens: 0, outputTokens: 5_000 },
    searches ? 5 : 0,
  );
}
