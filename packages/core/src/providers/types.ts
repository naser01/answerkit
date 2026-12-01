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

export type AskParams = { model: string; question: string; web: WebMode };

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
