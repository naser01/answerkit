import { loadEnv } from "../env.ts";
import { cleanUrl, dedupeCitations, type AskResult } from "./types.ts";

/**
 * Google's own AI answers, through DataForSEO (the owner's account):
 *
 *   google-ai-overview  the AI Overview at the top of Google's results,
 *                       when Google shows one for the search
 *                       (serp/google/organic/live/advanced with
 *                       load_async_ai_overview)
 *   google-ai-mode      Google's AI Mode answer
 *                       (serp/google/ai_mode/live/advanced)
 *
 * Each answer comes back as text with its references, like the other
 * assistants'. When Google shows no AI Overview, the answer says so and
 * names nobody: that's what a person searching would have seen.
 */

const API = "https://api.dataforseo.com/v3";

/** The text of an AI Overview answer when Google showed none for the search. */
export const NO_AI_OVERVIEW = "Google showed no AI Overview for this search.";

/** DataForSEO's list prices per question (late 2026): results with the AI Overview loaded, and AI Mode. Live calls. */
export const GOOGLE_AI_PRICES = { "google-ai-overview": 0.004, "google-ai-mode": 0.004 } as const;

/** Where Google is asked from: a location by its name or, over it, by Google's code for it. */
export type GoogleLocale = { location: string; language: string; code?: number };

type Item = Record<string, unknown>;

/** Every reference (url, title) anywhere inside an item and its elements. */
function references(item: unknown, out: { url: string; title: string | null }[] = []) {
  if (Array.isArray(item)) {
    for (const entry of item) references(entry, out);
  } else if (item && typeof item === "object") {
    const record = item as Item;
    if (typeof record.url === "string" && /^https?:\/\//.test(record.url) && (String(record.type ?? "").includes("reference") || "source" in record)) {
      out.push({ url: cleanUrl(record.url), title: typeof record.title === "string" ? record.title : null });
    }
    for (const value of Object.values(record)) if (value && typeof value === "object") references(value, out);
  }
  return out;
}

/** The answer's text: its Markdown when given, otherwise its elements' titles and text. */
function answerText(item: Item) {
  if (typeof item.markdown === "string" && item.markdown.trim()) return item.markdown.trim();
  const parts: string[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") {
      const record = value as Item;
      if (String(record.type ?? "").includes("reference")) return;
      if (typeof record.markdown === "string" && record.markdown.trim()) {
        parts.push(record.markdown.trim());
        return;
      }
      if (typeof record.title === "string" && record.title.trim()) parts.push(record.title.trim());
      if (typeof record.text === "string" && record.text.trim()) parts.push(record.text.trim());
      for (const [key, child] of Object.entries(record)) if (key !== "references" && child && typeof child === "object") walk(child);
    }
  };
  walk(item.items ?? item);
  return parts.join("\n\n").trim();
}

export async function askGoogle(
  kind: "google-ai-overview" | "google-ai-mode",
  question: string,
  options: { locale?: GoogleLocale; login?: string; password?: string; fetcher?: typeof fetch } = {},
): Promise<AskResult> {
  loadEnv();
  const login = options.login ?? process.env.DATAFORSEO_LOGIN;
  const password = options.password ?? process.env.DATAFORSEO_PASSWORD;
  if (!login || !password) throw new Error("Google's AI answers need DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in .env.");
  const locale = options.locale ?? { location: "United States", language: "en" };
  const started = Date.now();
  const endpoint = kind === "google-ai-mode" ? "serp/google/ai_mode/live/advanced" : "serp/google/organic/live/advanced";
  const task: Item = { keyword: question.slice(0, 700), ...(locale.code ? { location_code: locale.code } : { location_name: locale.location }), language_code: locale.language, device: "desktop" };
  if (kind === "google-ai-overview") Object.assign(task, { load_async_ai_overview: true, depth: 10 });
  const response = await (options.fetcher ?? fetch)(`${API}/${endpoint}`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${login}:${password}`).toString("base64")}`, "Content-Type": "application/json" },
    body: JSON.stringify([task]),
    signal: AbortSignal.timeout(180_000),
  });
  let body: { status_code?: number; status_message?: string; cost?: number; tasks?: { status_code?: number; status_message?: string; cost?: number; result?: { items?: Item[] | null; location_code?: number }[] | null }[] } = {};
  try {
    body = (await response.json()) as typeof body;
  } catch {}
  if (response.status === 401 || body.status_code === 40100) throw new Error("DataForSEO refused the login (check DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD).");
  if (response.status === 402 || body.status_code === 40200 || body.status_code === 40210) throw new Error("DataForSEO: not enough money in the account.");
  const result = body.tasks?.[0];
  if (!response.ok || body.status_code !== 20000 || !result || result.status_code !== 20000) throw new Error(`DataForSEO: ${result?.status_message ?? body.status_message ?? `HTTP ${response.status}`}`);
  const items = result.result?.[0]?.items ?? [];
  const from = result.result?.[0]?.location_code;
  const answer = items.find((item) => item.type === "ai_overview") ?? null;
  const text = answer ? answerText(answer) : "";
  const citations = answer ? dedupeCitations(references(answer)) : [];
  const shown = Boolean(answer && text);
  if (kind === "google-ai-mode" && !shown) throw new Error("DataForSEO: Google AI Mode gave no answer for this question.");
  return {
    model: kind,
    text: shown ? text : NO_AI_OVERVIEW,
    citations,
    usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 },
    searchCalls: 1,
    costUsd: result.cost ?? body.cost ?? GOOGLE_AI_PRICES[kind],
    costSource: result.cost !== undefined || body.cost !== undefined ? "provider" : "estimate",
    latencyMs: Date.now() - started,
    ...(locale.code && from && from !== locale.code ? { marketIgnored: true as const } : {}),
    raw: { endpoint, location: locale.location, language: locale.language, aiOverview: shown, items: items.length },
  };
}
