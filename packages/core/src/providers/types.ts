/**
 * How a surface gets live web results:
 *   none     model memory only
 *   tool     OpenAI Responses API web_search tool
 *   plugin   OpenRouter web plugin (native search where the provider has it)
 *   builtin  the model always searches (Perplexity Sonar)
 */
export type WebMode = "none" | "tool" | "plugin" | "builtin";

export type Citation = { url: string; domain: string; title: string | null };

export type Usage = {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  reasoningTokens: number;
};

/**
 * Where a question is asked from: a country (ISO 3166 two letters), and a
 * region and city if wanted. Passed to each assistant whose access takes
 * one (ChatGPT's web search; Claude's and Grok's native search and
 * Perplexity's, through OpenRouter). Gemini's takes none.
 */
export type Market = { country: string; region: string | null; city: string | null; language: string | null };

/**
 * What became of the country a question was to be asked from: the assistant
 * took it, was sent it (or has a location of its own) but answered from
 * elsewhere, or has no such setting.
 */
export type MarketUse = "taken" | "ignored" | "none";

export type AskParams = { model: string; question: string; web: WebMode; market?: Market | null };

/** The approximate location assistants' search tools take, from a market. */
export function userLocation(market: Market) {
  return { type: "approximate" as const, country: market.country, ...(market.region ? { region: market.region } : {}), ...(market.city ? { city: market.city } : {}) };
}

export type AskResult = {
  /** Model id the provider reports back (may include a dated snapshot). */
  model: string;
  text: string;
  citations: Citation[];
  usage: Usage;
  searchCalls: number;
  costUsd: number;
  /** "provider" when the provider reported the charge, "estimate" when computed from list prices. */
  costSource: "provider" | "estimate";
  latencyMs: number;
  /** The provider was sent a market and its reply shows it wasn't used. */
  marketIgnored?: true;
  /** Trimmed provider response kept for audit. */
  raw: Record<string, unknown>;
};

export function domainOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return url;
  }
}

/** Drops tracking parameters some providers append to cited links. */
export function cleanUrl(url: string) {
  try {
    const parsed = new URL(url);
    for (const key of [...parsed.searchParams.keys()]) {
      if (key.startsWith("utm_")) parsed.searchParams.delete(key);
    }
    return parsed.toString().replace(/\?$/, "");
  } catch {
    return url;
  }
}

export function dedupeCitations(urls: { url: string; title?: string | null }[]): Citation[] {
  const seen = new Set<string>();
  const out: Citation[] = [];
  for (const item of urls) {
    if (!item.url || !/^https?:\/\//i.test(item.url)) continue;
    const url = cleanUrl(item.url);
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ url, domain: domainOf(url), title: item.title ?? null });
  }
  return out;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
