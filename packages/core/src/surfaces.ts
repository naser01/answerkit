import { loadEnv } from "./env.ts";
import { ask as askOpenAI } from "./providers/openai.ts";
import { ask as askOpenRouter, openRouterBalance, takesMarket } from "./providers/openrouter.ts";
import type { AskResult, Market, MarketUse, WebMode } from "./providers/types.ts";
import { countryName, countryOf, googleLocationCode } from "./locations.ts";
import { askGoogle, GOOGLE_AI_PRICES, type GoogleLocale } from "./providers/dataforseo.ts";
import { typicalUsd, worstCaseUsd } from "./pricing.ts";

/**
 * Every way we can ask a question. The report shows `assistant`; the
 * fine print shows `label`. API answers can differ from what a person
 * sees in each consumer app, and the report says so.
 */
export type Surface = {
  key: string;
  assistant: string;
  label: string;
  provider: "openai" | "openrouter" | "dataforseo";
  model: string;
  web: WebMode;
};

export const SURFACES: Record<string, Surface> = {
  "openai-luna-web": {
    key: "openai-luna-web",
    assistant: "ChatGPT",
    label: "OpenAI gpt-5.6-luna with web search",
    provider: "openai",
    model: "gpt-5.6-luna",
    web: "tool",
  },
  "openai-terra-web": {
    key: "openai-terra-web",
    assistant: "ChatGPT",
    label: "OpenAI gpt-5.6-terra with web search",
    provider: "openai",
    model: "gpt-5.6-terra",
    web: "tool",
  },
  "openai-luna-memory": {
    key: "openai-luna-memory",
    assistant: "ChatGPT (no search)",
    label: "OpenAI gpt-5.6-luna without search (model memory)",
    provider: "openai",
    model: "gpt-5.6-luna",
    web: "none",
  },
  "or-perplexity-sonar": {
    key: "or-perplexity-sonar",
    assistant: "Perplexity",
    label: "Perplexity Sonar via OpenRouter (searches on its own)",
    provider: "openrouter",
    model: "perplexity/sonar",
    web: "builtin",
  },
  "or-gemini-web": {
    key: "or-gemini-web",
    assistant: "Gemini",
    label: "Google's Gemini (gemini-3.8-flash) answering from Google Search, via OpenRouter",
    provider: "openrouter",
    model: "google/gemini-3.8-flash",
    web: "plugin",
  },
  "or-claude-web": {
    key: "or-claude-web",
    assistant: "Claude",
    label: "Anthropic claude-sonnet-5.5 via OpenRouter with web search",
    provider: "openrouter",
    model: "anthropic/claude-sonnet-5.5",
    web: "plugin",
  },
  "google-ai-overview": {
    key: "google-ai-overview",
    assistant: "Google AI Overviews",
    label: "Google's AI Overview above the search results (optional: needs a DataForSEO account; counts as not named when Google shows none)",
    provider: "dataforseo",
    model: "google-ai-overview",
    web: "builtin",
  },
  "google-ai-mode": {
    key: "google-ai-mode",
    assistant: "Google AI Mode",
    label: "Google AI Mode (optional: needs a DataForSEO account)",
    provider: "dataforseo",
    model: "google-ai-mode",
    web: "builtin",
  },
  "or-grok-web": {
    key: "or-grok-web",
    assistant: "Grok",
    label: "xAI grok-4.7 via OpenRouter with web search",
    provider: "openrouter",
    model: "x-ai/grok-4.7",
    web: "plugin",
  },
};

/**
 * How an assistant is asked. Each is a different thing to measure, so the
 * reports never add one to another:
 * - app: read from the product people use (Google's AI answers);
 * - search: the maker's API, with web search on;
 * - memory: the API without search, from what the model remembers.
 */
export type Mode = "app" | "search" | "memory";
/** In the order the headline prefers them. */
export const MODES: Mode[] = ["app", "search", "memory"];
export const MODE_LABELS: Record<Mode, string> = { app: "In the app", search: "API with search", memory: "From memory (no search)" };
/** The same inside a sentence. */
export const MODE_WORDS: Record<Mode, string> = { app: "the app", search: "the API with search", memory: "the model's memory" };

export function modeOf(key: string): Mode {
  const surface = SURFACES[key];
  if (surface?.provider === "dataforseo") return "app";
  return surface?.web === "none" ? "memory" : "search";
}

/** The one mode a report's headline counts: the app's when it was asked, else the API with search, else memory. */
export function headlineMode(keys: Iterable<string>): Mode {
  const asked = new Set([...keys].map(modeOf));
  return MODES.find((mode) => asked.has(mode)) ?? "search";
}

/** Default assistants for a free check (and a new workspace), in report order. */
export const FREE_CHECK_SURFACES = ["openai-luna-web", "or-perplexity-sonar", "or-gemini-web", "or-claude-web"];

export function getSurface(key: string): Surface {
  const surface = SURFACES[key];
  if (!surface) throw new Error(`Unknown surface ${key}`);
  return surface;
}

/** The environment variable holding the API key a surface needs. */
export function keyNameFor(surface: Surface) {
  return surface.provider === "openai" ? "OPENAI_API_KEY" : surface.provider === "dataforseo" ? "DATAFORSEO_LOGIN" : "OPENROUTER_API_KEY";
}

/** True when the API key this surface needs is configured. */
export function isAvailable(surface: Surface) {
  loadEnv();
  return Boolean(process.env[keyNameFor(surface)]) && (surface.provider !== "dataforseo" || Boolean(process.env.DATAFORSEO_PASSWORD));
}

/** Below this balance (USD) OpenRouter surfaces are left out of a run. */
export const OPENROUTER_MIN_BALANCE = 0.05;

/**
 * Drops surfaces that can't run right now: no API key, or OpenRouter
 * without credit. Returns what was dropped and why, for the operator.
 */
export async function runnableSurfaces(keys: string[]) {
  const wanted = keys.map(getSurface);
  const skipped: { key: string; reason: string }[] = [];
  let surfaces = wanted.filter((surface) => {
    if (isAvailable(surface)) return true;
    skipped.push({ key: surface.key, reason: `no ${keyNameFor(surface)}` });
    return false;
  });
  if (surfaces.some((surface) => surface.provider === "openrouter")) {
    const balance = await openRouterBalance();
    if (balance !== null && balance < OPENROUTER_MIN_BALANCE) {
      surfaces = surfaces.filter((surface) => {
        if (surface.provider !== "openrouter") return true;
        skipped.push({ key: surface.key, reason: `OpenRouter balance is $${balance.toFixed(4)}` });
        return false;
      });
    }
  }
  return { surfaces, skipped };
}

/** True when this assistant's access takes a market (a location to search from). Google's AI answers take the keywords' locale instead. */
export function marketTaken(surface: Surface) {
  if (surface.provider === "openai") return surface.web === "tool";
  if (surface.provider === "openrouter") return takesMarket(surface);
  return false;
}

/** Where a question is to be asked from: its own market, else the check's. */
export type AskFrom = { locale?: GoogleLocale; market?: Market | null; own?: Market | null; language?: string | null };

/**
 * Where an assistant is really asked from, and what it does with the
 * market. Google's AI answers take the country of a question that has its
 * own (Google's own location code; a region or city isn't passed on);
 * otherwise they keep the keywords' location, as every check has.
 */
export function askedFrom(surface: Surface, from: AskFrom): { market: Market | null; locale?: GoogleLocale; use: MarketUse | null } {
  const wanted = from.own ?? from.market ?? null;
  if (surface.provider !== "dataforseo") {
    const market = wanted && marketTaken(surface) ? wanted : null;
    return { market, locale: from.locale, use: !wanted ? null : market ? "taken" : "none" };
  }
  const code = from.own ? googleLocationCode(from.own.country) : null;
  if (from.own && code) {
    const language = (from.own.language ?? from.language ?? from.locale?.language ?? "en").split("-")[0];
    return { market: { country: from.own.country, region: null, city: null, language }, locale: { location: countryName(from.own.country), language, code }, use: "taken" };
  }
  return { market: null, locale: from.locale, use: !wanted ? null : countryOf(from.locale?.location ?? "United States") === wanted.country && !from.own ? "taken" : "ignored" };
}

export function askOn(surface: Surface, question: string, locale?: GoogleLocale, market?: Market | null): Promise<AskResult> {
  if (surface.provider === "dataforseo") return askGoogle(surface.model as keyof typeof GOOGLE_AI_PRICES, question, { locale });
  const params = { model: surface.model, question, web: surface.web, market: market && marketTaken(surface) ? market : null };
  return surface.provider === "openai" ? askOpenAI(params) : askOpenRouter(params);
}

export function worstCaseFor(surface: Surface) {
  // Google's AI answers are priced per question; half again on top for a retry's headroom.
  if (surface.provider === "dataforseo") return GOOGLE_AI_PRICES[surface.model as keyof typeof GOOGLE_AI_PRICES] * 1.5;
  return worstCaseUsd(surface.model, surface.web !== "none");
}

export function typicalFor(surface: Surface) {
  if (surface.provider === "dataforseo") return GOOGLE_AI_PRICES[surface.model as keyof typeof GOOGLE_AI_PRICES];
  return typicalUsd(surface.model, surface.web !== "none");
}
