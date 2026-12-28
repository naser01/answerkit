import { requireEnv } from "../env.ts";
import { checkOpenAIKey } from "../access.ts";
import { costUsd, typicalUsd, worstCaseUsd } from "../pricing.ts";
import { dedupeCitations, sleep, userLocation, type AskParams, type AskResult, type Provider, type Usage } from "./types.ts";

const API = "https://api.openai.com/v1/responses";

type OutputItem = {
  type: string;
  action?: { query?: string; queries?: string[]; sources?: { url?: string }[] };
  content?: {
    type: string;
    text?: string;
    annotations?: { type: string; url?: string; title?: string }[];
  }[];
};

type ResponseJson = {
  model: string;
  status: string;
  error?: { message?: string } | null;
  incomplete_details?: unknown;
  output: OutputItem[];
  usage?: {
    input_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
    output_tokens?: number;
    output_tokens_details?: { reasoning_tokens?: number };
  };
  tool_usage?: { web_search?: { num_requests?: number } };
  tools?: unknown;
  reasoning?: unknown;
};

async function post(body: Record<string, unknown>): Promise<ResponseJson> {
  const key = requireEnv("OPENAI_API_KEY");
  for (let attempt = 1; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(API, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ store: false, ...body }),
        signal: AbortSignal.timeout(180_000),
      });
    } catch (error) {
      // Network failure before an answer: safe to retry.
      if (attempt >= 3) throw error;
      await sleep(2000 * attempt);
      continue;
    }

    if (response.ok) return (await response.json()) as ResponseJson;

    const text = await response.text();
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= 3) throw new Error(`OpenAI ${response.status}: ${text.slice(0, 400)}`);
    await sleep(3000 * attempt);
  }
}

function messageText(json: ResponseJson): string {
  return json.output
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text")
    .map((part) => part.text ?? "")
    .join("\n")
    .trim();
}

function usageOf(json: ResponseJson): Usage {
  return {
    inputTokens: json.usage?.input_tokens ?? 0,
    cachedTokens: json.usage?.input_tokens_details?.cached_tokens ?? 0,
    outputTokens: json.usage?.output_tokens ?? 0,
    reasoningTokens: json.usage?.output_tokens_details?.reasoning_tokens ?? 0,
  };
}

/** The reply lists the tools it ran with: true when its search has another country than the one sent, or none. */
function ignoredMarket(tools: unknown, params: AskParams) {
  if (!params.market || params.web !== "tool" || !Array.isArray(tools)) return false;
  const search = (tools as { type?: string; user_location?: { country?: string | null } | null }[]).find((tool) => tool?.type?.startsWith("web_search"));
  return Boolean(search && "user_location" in search) && search!.user_location?.country?.toUpperCase() !== params.market.country;
}

/** Asks one question the way a person would, optionally with the web search tool. */
export async function ask(params: AskParams): Promise<AskResult> {
  const started = Date.now();
  const json = await post({
    model: params.model,
    input: params.question,
    ...(params.web === "tool"
      ? { tools: [{ type: "web_search", ...(params.market ? { user_location: userLocation(params.market) } : {}) }], include: ["web_search_call.action.sources"] }
      : {}),
  });
  const latencyMs = Date.now() - started;

  if (json.status !== "completed") {
    throw new Error(`Response ${json.status}: ${JSON.stringify(json.error ?? json.incomplete_details).slice(0, 300)}`);
  }

  const citations = dedupeCitations(
    json.output.flatMap((item) =>
      (item.content ?? []).flatMap((part) =>
        (part.annotations ?? [])
          .filter((annotation) => annotation.type === "url_citation" && annotation.url)
          .map((annotation) => ({ url: annotation.url!, title: annotation.title })),
      ),
    ),
  );

  const searches = json.output.filter((item) => item.type === "web_search_call");
  const searchCalls = json.tool_usage?.web_search?.num_requests ?? searches.length;
  const usage = usageOf(json);

  return {
    model: json.model,
    text: messageText(json),
    citations,
    usage,
    searchCalls,
    costUsd: costUsd(json.model, usage, searchCalls),
    costSource: "estimate",
    latencyMs,
    ...(ignoredMarket(json.tools, params) ? { marketIgnored: true as const } : {}),
    raw: {
      provider: "openai",
      settings: { tools: json.tools, reasoning: json.reasoning },
      usage: json.usage,
      toolUsage: json.tool_usage,
      searches: searches.map((item) => ({
        queries: item.action?.queries ?? (item.action?.query ? [item.action.query] : []),
        sources: (item.action?.sources ?? []).map((source) => source.url).filter(Boolean),
      })),
    },
  };
}

/** Calls a model with a strict JSON schema and returns the parsed object. */
export async function structured<T>(params: {
  model: string;
  instructions: string;
  input: string;
  name: string;
  schema: Record<string, unknown>;
}): Promise<{ data: T; costUsd: number }> {
  const json = await post({
    model: params.model,
    instructions: params.instructions,
    input: params.input,
    reasoning: { effort: "low" },
    text: { format: { type: "json_schema", name: params.name, schema: params.schema, strict: true } },
  });
  if (json.status !== "completed") {
    throw new Error(`Structured call ${json.status}: ${JSON.stringify(json.incomplete_details).slice(0, 200)}`);
  }
  return { data: JSON.parse(messageText(json)) as T, costUsd: costUsd(json.model, usageOf(json)) };
}

/** ChatGPT's models through OpenAI's API. */
export const openai: Provider = {
  id: "openai",
  label: "OpenAI",
  keys: ["OPENAI_API_KEY"],
  createAt: "https://platform.openai.com/api-keys",
  access: "key",
  suggested: true,
  surfaces: [
    {
      key: "openai-luna-web",
      assistant: "ChatGPT (API)",
      label: "OpenAI gpt-5.6-luna with web search",
      provider: "openai",
      model: "gpt-5.6-luna",
      web: "tool",
    },
    {
      key: "openai-terra-web",
      assistant: "ChatGPT (API)",
      label: "OpenAI gpt-5.6-terra with web search",
      provider: "openai",
      model: "gpt-5.6-terra",
      web: "tool",
    },
    {
      key: "openai-luna-memory",
      assistant: "ChatGPT (API, no search)",
      label: "OpenAI gpt-5.6-luna without search (model memory)",
      provider: "openai",
      model: "gpt-5.6-luna",
      web: "none",
    },
  ],
  mode: (surface) => (surface.web === "none" ? "memory" : "search"),
  takesMarket: (surface) => surface.web === "tool",
  ask: (surface, question, { market }) => ask({ model: surface.model, question, web: surface.web, market }),
  typicalUsd: (surface) => typicalUsd(surface.model, surface.web !== "none"),
  worstUsd: (surface) => worstCaseUsd(surface.model, surface.web !== "none"),
  check: () => checkOpenAIKey(process.env.OPENAI_API_KEY ?? ""),
};
