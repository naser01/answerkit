import { requireEnv } from "../env.ts";
import { checkOpenRouterKey } from "../access.ts";
import { costUsd, MAX_OUTPUT_TOKENS, typicalUsd, worstCaseUsd } from "../pricing.ts";
import { dedupeCitations, sleep, userLocation, type AskParams, type AskResult, type PriceCeiling, type Provider, type Surface, type Usage } from "./types.ts";

/**
 * OpenRouter: one key for Gemini, Claude, Perplexity, Grok and others,
 * through the OpenAI-compatible chat completions endpoint.
 *
 * Checked against OpenRouter's documentation (openrouter.ai/docs/llms-full.txt,
 * 2026-11-30):
 * - Web search: the "web" plugin. Anthropic, Google, OpenAI, Perplexity and
 *   xAI models use their provider's own search; others fall back to Exa.
 *   Perplexity Sonar models always search, so they get no plugin.
 * - Citations from every provider are normalised to
 *   message.annotations[].url_citation { url, title, content, ... }.
 * - usage.cost (USD) is returned on every response; no flag needed.
 * - Search counts: usage.server_tool_use_details.web_search_requests.
 * - Errors during generation can arrive inside a 200 response, at the top
 *   level or on the choice next to partial text.
 * - 429/503 may carry Retry-After. A 402 is only worth retrying when
 *   error.metadata.limit_source is "openrouter_in_flight_budget".
 */
const API = "https://openrouter.ai/api/v1";

/** Below this balance (USD) OpenRouter's assistants are left out of a run. */
export const OPENROUTER_MIN_BALANCE = 0.05;

type Annotation = {
  type?: string;
  url?: string;
  title?: string;
  url_citation?: { url?: string; title?: string };
};

type ErrorBody = { code?: number | string; message?: string; metadata?: { limit_source?: string } };

export type ChatResponse = {
  id?: string;
  model?: string;
  provider?: string;
  error?: ErrorBody;
  citations?: string[];
  choices?: {
    finish_reason?: string | null;
    error?: ErrorBody;
    message?: {
      content?: string | { type?: string; text?: string }[] | null;
      annotations?: Annotation[];
    };
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
    cost?: number;
    cost_details?: Record<string, unknown>;
    server_tool_use_details?: { web_search_requests?: number; tool_calls_executed?: number };
  };
};

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504, 524, 529]);
const MAX_WAIT_MS = 60_000;

function retryAfterMs(response: Response, fallback: number) {
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_WAIT_MS) : fallback;
}

function noCredits(message: string) {
  return Object.assign(new Error(`OpenRouter: not enough credits (402). ${message}`), { code: "NO_CREDITS" });
}

async function post(body: Record<string, unknown>): Promise<ChatResponse> {
  const key = requireEnv("OPENROUTER_API_KEY");
  for (let attempt = 1; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(`${API}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180_000),
      });
    } catch (error) {
      // No response at all (network or timeout): safe to try again.
      if (attempt >= 3) throw error;
      await sleep(2000 * attempt);
      continue;
    }

    const text = await response.text();
    if (response.ok) return JSON.parse(text) as ChatResponse;

    let error: ErrorBody | undefined;
    try {
      error = (JSON.parse(text) as { error?: ErrorBody }).error;
    } catch {
      // Not JSON; keep the raw text for the message.
    }
    const detail = error?.message ?? text.slice(0, 300);

    if (response.status === 402) {
      // Not billed. Only an in-flight spending limit clears by waiting.
      const waitable = error?.metadata?.limit_source === "openrouter_in_flight_budget" && response.headers.get("retry-after");
      if (!waitable || attempt >= 3) throw noCredits(detail);
      await sleep(retryAfterMs(response, 5000));
      continue;
    }
    if (!RETRYABLE.has(response.status) || attempt >= 3) {
      throw new Error(`OpenRouter ${response.status}: ${detail}`);
    }
    await sleep(retryAfterMs(response, 3000 * attempt));
  }
}

function contentText(content: string | { type?: string; text?: string }[] | null | undefined) {
  if (!content) return "";
  if (typeof content === "string") return content.trim();
  return content
    .map((part) => part.text ?? "")
    .join("")
    .trim();
}

/** Turns a raw OpenRouter response into the engine's answer shape. Exported for tests. */
export function parseResponse(json: ChatResponse, params: AskParams, latencyMs: number): AskResult {
  if (json.error) throw new Error(`OpenRouter error ${json.error.code ?? ""}: ${json.error.message ?? ""}`.trim());
  const choice = json.choices?.[0];
  // A failure mid-answer arrives as a 200 with an error on the choice; partial text is not an answer.
  if (choice?.error || choice?.finish_reason === "error") {
    throw new Error(`OpenRouter: answer failed (${choice.error?.message ?? "error"})`);
  }
  if (!choice?.message) throw new Error(`OpenRouter: no answer (${choice?.finish_reason ?? "empty"})`);
  const text = contentText(choice.message.content);
  if (!text) throw new Error("OpenRouter: empty answer");

  const fromAnnotations = (choice.message.annotations ?? [])
    .filter((annotation) => (annotation.type ?? "url_citation") === "url_citation")
    .map((annotation) => ({
      url: annotation.url_citation?.url ?? annotation.url ?? "",
      title: annotation.url_citation?.title ?? annotation.title ?? null,
    }));
  // Older Perplexity responses also carried a plain list of source links.
  const fromList = (json.citations ?? []).map((url) => ({ url, title: null }));
  const citations = dedupeCitations([...fromAnnotations, ...fromList]);

  const usage: Usage = {
    inputTokens: json.usage?.prompt_tokens ?? 0,
    cachedTokens: json.usage?.prompt_tokens_details?.cached_tokens ?? 0,
    outputTokens: json.usage?.completion_tokens ?? 0,
    reasoningTokens: json.usage?.completion_tokens_details?.reasoning_tokens ?? 0,
  };
  const reportedSearches = json.usage?.server_tool_use_details?.web_search_requests;
  const searchCalls = reportedSearches ?? (params.web === "none" ? 0 : 1);
  const reported = typeof json.usage?.cost === "number" ? json.usage.cost : null;

  return {
    model: json.model ?? params.model,
    text,
    citations,
    usage,
    searchCalls,
    costUsd: reported ?? costUsd(params.model, usage, searchCalls, params.ceiling),
    costSource: reported === null ? "estimate" : "provider",
    latencyMs,
    raw: {
      provider: "openrouter",
      generationId: json.id,
      upstream: json.provider,
      usage: json.usage,
      finishReason: choice.finish_reason,
    },
  };
}

/** True when the route's search takes a location: Claude, Grok and Perplexity do; Gemini doesn't. */
export function takesMarket(params: Pick<AskParams, "model" | "web">) {
  if (params.web === "none") return false;
  return /^(anthropic|x-ai|perplexity)\//.test(params.model);
}

export async function ask(params: AskParams): Promise<AskResult> {
  const started = Date.now();
  const json = await post({
    model: params.model,
    messages: [{ role: "user", content: params.question }],
    // A model named in the settings: only from hosts at or under its ceiling, and never longer than the caps hold for.
    ...(params.ceiling ? { provider: { max_price: { prompt: params.ceiling.input, completion: params.ceiling.output } }, max_tokens: MAX_OUTPUT_TOKENS } : {}),
    // The market: the web plugin passes a location on to native search that takes one (Claude, Grok);
    // Perplexity takes it as web_search_options. Gemini's search takes none.
    ...(params.web === "plugin" ? { plugins: [{ id: "web", max_results: 5, ...(params.market && takesMarket(params) ? { user_location: userLocation(params.market) } : {}) }] } : {}),
    ...(params.web === "builtin" && params.market && takesMarket(params) ? { web_search_options: { user_location: userLocation(params.market) } } : {}),
  });
  return parseResponse(json, params, Date.now() - started);
}

/** Reads a structured (JSON schema) reply. Exported for tests. */
export function parseStructured<T>(json: ChatResponse, model: string): { data: T; costUsd: number } {
  if (json.error) throw new Error(`OpenRouter error ${json.error.code ?? ""}: ${json.error.message ?? ""}`.trim());
  const choice = json.choices?.[0];
  if (choice?.error || choice?.finish_reason === "error") {
    throw new Error(`OpenRouter: structured call failed (${choice.error?.message ?? "error"})`);
  }
  if (choice?.finish_reason === "length") throw new Error("OpenRouter: structured reply was cut off (length)");
  const text = contentText(choice?.message?.content);
  if (!text) throw new Error(`OpenRouter: empty structured reply (${choice?.finish_reason ?? "no choice"})`);
  const usage: Usage = {
    inputTokens: json.usage?.prompt_tokens ?? 0,
    cachedTokens: json.usage?.prompt_tokens_details?.cached_tokens ?? 0,
    outputTokens: json.usage?.completion_tokens ?? 0,
    reasoningTokens: 0,
  };
  const reported = typeof json.usage?.cost === "number" ? json.usage.cost : null;
  return { data: JSON.parse(text) as T, costUsd: reported ?? costUsd(model, usage) };
}

/**
 * Calls a model with a strict JSON schema through OpenRouter's
 * `response_format` and returns the parsed object.
 */
export async function structured<T>(params: {
  model: string;
  instructions: string;
  input: string;
  name: string;
  schema: Record<string, unknown>;
}): Promise<{ data: T; costUsd: number }> {
  const json = await post({
    model: params.model,
    messages: [
      { role: "system", content: params.instructions },
      { role: "user", content: params.input },
    ],
    reasoning: { effort: "low" },
    response_format: { type: "json_schema", json_schema: { name: params.name, strict: true, schema: params.schema } },
  });
  return parseStructured<T>(json, params.model);
}

/**
 * Spendable OpenRouter balance in USD: the lower of the account's credit
 * and the key's own remaining limit. Free to call. Null if unknown.
 */
export async function openRouterBalance(): Promise<number | null> {
  const key = requireEnv("OPENROUTER_API_KEY");
  const get = async (path: string) => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetch(`${API}/${path}`, {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) return null;
        return ((await response.json()) as { data?: Record<string, number | null> }).data ?? null;
      } catch {
        await sleep(1500 * attempt);
      }
    }
    return null;
  };
  const [credits, keyInfo] = await Promise.all([get("credits"), get("key")]);
  const amounts: number[] = [];
  if (credits && typeof credits.total_credits === "number" && typeof credits.total_usage === "number") {
    amounts.push(credits.total_credits - credits.total_usage);
  }
  if (keyInfo && typeof keyInfo.limit_remaining === "number") amounts.push(keyInfo.limit_remaining);
  return amounts.length ? Math.min(...amounts) : null;
}

/** An assistant's key for a model named in the settings: openrouter.<maker>.<model>, or openrouter-memory. without search. */
const NAMED = /^openrouter(-memory)?\.([a-z0-9-]+)\.([a-z0-9][a-z0-9._-]*)$/;
const MODEL = /^([a-z0-9-]+)\/([a-z0-9][a-z0-9.-]*(?::[a-z0-9.-]+)?)$/;

/**
 * A model as the settings name it, `openrouter:<maker>/<model>` (add
 * `@memory` to ask it without search), as an assistant's key. Keys are
 * part of stored files' names for an answer, so they hold no "/" or ":".
 * Null when it isn't written that way.
 */
export function openRouterKey(named: string): { key: string; model: string } | null {
  const [, model, memory] = named.match(/^openrouter:(.+?)(@memory)?$/) ?? [];
  const parts = model?.toLowerCase().match(MODEL);
  if (!parts) return null;
  return { key: `openrouter${memory ? "-memory" : ""}.${parts[1]}.${parts[2].replace(":", "__")}`, model: parts[0] };
}

function namedModel(key: string): Surface | undefined {
  const parts = key.match(NAMED);
  if (!parts) return undefined;
  const model = `${parts[2]}/${parts[3].replace("__", ":")}`;
  const web = parts[1] ? "none" : parts[2] === "perplexity" ? "builtin" : "plugin";
  return {
    key,
    assistant: `${model} (API${web === "none" ? ", no search" : ""})`,
    label: `${model} via OpenRouter ${web === "none" ? "without search (model memory)" : "with web search"}`,
    provider: "openrouter",
    model,
    web,
  };
}

/** Claude, Gemini, Perplexity, Grok and any other model OpenRouter has, with one key. */
export const openrouter: Provider = {
  id: "openrouter",
  label: "OpenRouter",
  keys: ["OPENROUTER_API_KEY"],
  createAt: "https://openrouter.ai/settings/keys",
  access: "key",
  suggested: true,
  minBalance: OPENROUTER_MIN_BALANCE,
  topUp: "https://openrouter.ai/settings/credits",
  surfaces: [
    {
      key: "or-perplexity-sonar",
      assistant: "Perplexity (API)",
      label: "Perplexity Sonar via OpenRouter (searches on its own)",
      provider: "openrouter",
      model: "perplexity/sonar",
      web: "builtin",
    },
    {
      key: "or-gemini-web",
      assistant: "Gemini (API)",
      label: "Google's Gemini (gemini-3.8-flash) answering from Google Search, via OpenRouter",
      provider: "openrouter",
      model: "google/gemini-3.8-flash",
      web: "plugin",
    },
    {
      key: "or-claude-web",
      assistant: "Claude (API)",
      label: "Anthropic claude-sonnet-5.5 via OpenRouter with web search",
      provider: "openrouter",
      model: "anthropic/claude-sonnet-5.5",
      web: "plugin",
    },
    {
      key: "or-grok-web",
      assistant: "Grok (API)",
      label: "xAI grok-4.7 via OpenRouter with web search",
      provider: "openrouter",
      model: "x-ai/grok-4.7",
      web: "plugin",
    },
  ],
  surfaceFor: namedModel,
  mode: (surface) => (surface.web === "none" ? "memory" : "search"),
  takesMarket: (surface) => takesMarket(surface),
  ask: (surface, question, { market, ceiling }) => ask({ model: surface.model, question, web: surface.web, market, ceiling: ceilingFor(surface, ceiling) }),
  typicalUsd: (surface, ceiling) => typicalUsd(surface.model, surface.web !== "none", ceilingFor(surface, ceiling)),
  worstUsd: (surface, ceiling) => worstCaseUsd(surface.model, surface.web !== "none", ceilingFor(surface, ceiling)),
  check: () => checkOpenRouterKey(process.env.OPENROUTER_API_KEY ?? ""),
  balance: () => openRouterBalance(),
};

/** The ceiling a named model must have; the kit's own assistants have list prices and need none. */
function ceilingFor(surface: Surface, ceiling?: PriceCeiling) {
  if (!namedModel(surface.key)) return undefined;
  if (!ceiling) throw new Error(`${surface.model} has no price ceiling: set one under \`price_ceilings:\` in answerkit.yaml.`);
  return ceiling;
}
