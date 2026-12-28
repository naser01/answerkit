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

export type AskParams = { model: string; question: string; web: WebMode; market?: Market | null; ceiling?: PriceCeiling };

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

/**
 * How an assistant is asked. Each is a different thing to measure, so the
 * reports never add one to another:
 * - app: read from the product people use (Google's AI answers, the ChatGPT
 *   and Gemini apps);
 * - search: the maker's API, with web search on;
 * - memory: the API without search, from what the model remembers.
 */
export type Mode = "app" | "search" | "memory";

/**
 * One way to ask a question. The report shows `assistant`; the fine print
 * shows `label`. An API's answers can differ from what a person sees in
 * the app, so an assistant asked through its API is named so.
 */
export type Surface = {
  key: string;
  assistant: string;
  label: string;
  /** The provider's id (providers/index.ts). */
  provider: string;
  model: string;
  web: WebMode;
};

/** The most a model named in the settings may charge, in USD per million tokens read and written. */
export type PriceCeiling = { input: number; output: number };

/** Where Google is asked from: a location by its name or, over it, by Google's code for it. */
export type GoogleLocale = { location: string; language: string; code?: number };

/** Where a question is to be asked from: its own market, else the check's. */
export type AskFrom = { locale?: GoogleLocale; market?: Market | null; own?: Market | null; language?: string | null };

/** Where an assistant is really asked from, and what becomes of the market. */
export type AskedFrom = { market: Market | null; locale?: GoogleLocale; use: MarketUse | null };

/** What a free call says about a provider's key or login. */
export type AccessResult = {
  status: "ok" | "rejected" | "limited" | "unreachable" | "error";
  detail: string;
  /** Model ids the key can use, where the provider lists them. */
  models?: string[];
  /** Spendable balance in USD, when known. */
  balance?: number | null;
  /** Google: the service account's email address. */
  account?: string;
};

/** One question for a provider's queue. `ref` is the paid call's own id: the queue hands it back, so a posting cut off half way is found again. */
export type QueueAsk = { ref: string; question: string; locale?: GoogleLocale; market: Market | null };
/** What became of a question that was posted: the queue's number for it and what it charged, or why it was refused (and not charged). */
export type Posted = { ref: string; task: string; costUsd?: number } | { ref: string; error: string };
/** A question whose answer is still to come. `task` is null when it isn't known whether the posting arrived. */
export type Waiting = {
  ref: string;
  task: string | null;
  question: string;
  locale?: GoogleLocale;
  /** What it was charged, when the queue said. */
  costUsd?: number;
  /** Ask for this one by its number even when the queue doesn't list it as ready. */
  look: boolean;
};
export type Collected = { ref: string; task: string } & ({ answer: AskResult } | { error: string });

/**
 * A provider's cheaper way in: questions are posted, and their answers
 * collected some minutes later, perhaps by another run.
 */
export type AnswerQueue = {
  takes(surface: Surface): boolean;
  /** The most questions one posting holds. */
  batch: number;
  typicalUsd(surface: Surface): number;
  worstUsd(surface: Surface): number;
  /**
   * Posts them, once: nothing here is tried again after it may have
   * arrived. Throws NotSent when it surely didn't; any other error, or a
   * question missing from the reply, means nobody knows.
   */
  post(surface: Surface, asks: QueueAsk[]): Promise<Posted[]>;
  /** The answers that are ready (free). The questions it says nothing of are still waiting. */
  collect(surface: Surface, waiting: Waiting[]): Promise<Collected[]>;
  /** A question still waiting this long after it was posted is never going to be answered. */
  neverMs: number;
};

/** The posting surely didn't arrive, or was refused whole: nothing was charged. */
export class NotSent extends Error {}

/**
 * Everything the kit needs to know about a place answers come from. One
 * file holds one provider: its assistants, its keys, how to ask, what it
 * costs, whether it takes a country and how it counts. The settings, the
 * quotes, the checks, the reports and doctor read it from here.
 */
export type Provider = {
  id: string;
  label: string;
  /** The environment variables it needs, all of them; the first names it. */
  keys: string[];
  /** Where a person gets them. */
  createAt: string;
  /** "key" or "login", as doctor says it. */
  access: "key" | "login";
  /** Doctor mentions it when no chosen assistant needs it. */
  suggested?: boolean;
  /** Below this balance (USD) its assistants are left out of a run. */
  minBalance?: number;
  topUp?: string;
  surfaces: Surface[];
  /** An assistant that isn't listed, from its key (a model named in the settings). */
  surfaceFor?(key: string): Surface | undefined;
  mode(surface: Surface): Mode;
  takesMarket(surface: Surface): boolean;
  /** Only for a provider with a location of its own; the others are sent the market as it is. */
  askedFrom?(surface: Surface, from: AskFrom): AskedFrom;
  ask(surface: Surface, question: string, options: { locale?: GoogleLocale; market: Market | null; ceiling?: PriceCeiling }): Promise<AskResult>;
  /** What one answer usually costs, and the most the spending caps hold for it. */
  typicalUsd(surface: Surface, ceiling?: PriceCeiling): number;
  worstUsd(surface: Surface, ceiling?: PriceCeiling): number;
  /** For a provider that also answers later, for less. */
  queue?: AnswerQueue;
  /** Tests the key or login without spending anything. */
  check(): Promise<AccessResult>;
  /** The balance alone, before a run, for a provider with `minBalance`. */
  balance?(): Promise<number | null>;
};
