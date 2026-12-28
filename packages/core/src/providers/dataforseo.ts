import { loadEnv } from "../env.ts";
import { checkDataForSeo } from "../access.ts";
import { countryName, countryOf, googleLocationCode } from "../locations.ts";
import { cleanUrl, dedupeCitations, domainOf, sleep, type AskResult, type GoogleLocale, type Provider } from "./types.ts";

/**
 * AI answers as people see them, through DataForSEO (the owner's account).
 * The ChatGPT and Gemini apps are described at askApp. Google's own:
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

type Reply = { status_code?: number; status_message?: string; cost?: number; tasks?: { status_code?: number; status_message?: string; cost?: number; result?: Item[] | null }[] };
type Access = { login?: string; password?: string; fetcher?: typeof fetch };

const NEVER_SENT = new Set(["UND_ERR_CONNECT_TIMEOUT", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

/** Sends one live task and returns its result, what it cost and how long it took. */
async function live(endpoint: string, task: Item, options: Access, needs: string) {
  loadEnv();
  const login = options.login ?? process.env.DATAFORSEO_LOGIN;
  const password = options.password ?? process.env.DATAFORSEO_PASSWORD;
  if (!login || !password) throw new Error(`${needs} DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in .env.`);
  const started = Date.now();
  let response: Response;
  for (let attempt = 1; ; attempt++) {
    try {
      response = await (options.fetcher ?? fetch)(`${API}/${endpoint}`, {
        method: "POST",
        headers: { Authorization: `Basic ${Buffer.from(`${login}:${password}`).toString("base64")}`, "Content-Type": "application/json" },
        body: JSON.stringify([task]),
        signal: AbortSignal.timeout(180_000),
      });
      break;
    } catch (error) {
      // Only when no connection opened: nothing was sent, so nothing is paid twice.
      if (attempt >= 4 || !NEVER_SENT.has((error as { cause?: { code?: string } }).cause?.code ?? "")) throw error;
      await sleep(500 * attempt);
    }
  }
  let body: Reply = {};
  try {
    body = (await response.json()) as Reply;
  } catch {}
  if (response.status === 401 || body.status_code === 40100) throw new Error("DataForSEO refused the login (check DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD).");
  if (body.status_code === 40104) throw new Error("DataForSEO: the account has to be verified at app.dataforseo.com before it can be used.");
  if (response.status === 402 || body.status_code === 40200 || body.status_code === 40210) throw new Error("DataForSEO: not enough money in the account.");
  const result = body.tasks?.[0];
  if (!response.ok || body.status_code !== 20000 || !result || result.status_code !== 20000) throw new Error(`DataForSEO: ${result?.status_message ?? body.status_message ?? `HTTP ${response.status}`}`);
  return { result: result.result?.[0] ?? {}, cost: result.cost ?? body.cost, latencyMs: Date.now() - started };
}

const NO_TOKENS = { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 };

export async function askGoogle(
  kind: "google-ai-overview" | "google-ai-mode",
  question: string,
  options: { locale?: GoogleLocale } & Access = {},
): Promise<AskResult> {
  const locale = options.locale ?? { location: "United States", language: "en" };
  const endpoint = kind === "google-ai-mode" ? "serp/google/ai_mode/live/advanced" : "serp/google/organic/live/advanced";
  const task: Item = { keyword: question.slice(0, 700), ...(locale.code ? { location_code: locale.code } : { location_name: locale.location }), language_code: locale.language, device: "desktop" };
  if (kind === "google-ai-overview") Object.assign(task, { load_async_ai_overview: true, depth: 10 });
  const { result, cost, latencyMs } = await live(endpoint, task, options, "Google's AI answers need");
  const items = (result.items as Item[] | null | undefined) ?? [];
  const from = result.location_code;
  const answer = items.find((item) => item.type === "ai_overview") ?? null;
  const text = answer ? answerText(answer) : "";
  const citations = answer ? dedupeCitations(references(answer)) : [];
  const shown = Boolean(answer && text);
  if (kind === "google-ai-mode" && !shown) throw new Error("DataForSEO: Google AI Mode gave no answer for this question.");
  return {
    model: kind,
    text: shown ? text : NO_AI_OVERVIEW,
    citations,
    usage: NO_TOKENS,
    searchCalls: 1,
    costUsd: cost ?? GOOGLE_AI_PRICES[kind],
    costSource: cost !== undefined ? "provider" : "estimate",
    latencyMs,
    ...(locale.code && from && from !== locale.code ? { marketIgnored: true as const } : {}),
    raw: { endpoint, location: locale.location, language: locale.language, aiOverview: shown, items: items.length },
  };
}

/** DataForSEO's list price for one answer read from the ChatGPT or Gemini app (December 2026). Live calls. */
export const APP_PRICE = 0.004;
export type ChatApp = "chatgpt-app" | "gemini-app";
const APP_PATH: Record<ChatApp, string> = { "chatgpt-app": "chat_gpt", "gemini-app": "gemini" };

/** DataForSEO decodes %XX and reads + as a space, so both are sent encoded. */
const keyword = (question: string) => question.slice(0, 1800).replace(/%/g, "%25").replace(/\+/g, "%2B");

/** The answer without its pictures: their captions and addresses name brands the answer itself doesn't. */
const withoutImages = (markdown: string) => markdown.replace(/\[?!\[[^\]]*\]\([^)\s]*(?:\s+"[^"]*")?\)(?:\]\([^)\s]*\))?/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

/** A link to words on a page (#:~:text=...) is a link to the page. */
const toPage = (url: string) => url.replace(/#:~:.*$|:~:text=.*$/, "");

/**
 * The answer without the marks of its sources: a link whose words are only
 * its site's address ("[acme.com](https://acme.com/...)") is a citation, kept
 * with the citations, and not the answer naming that site. Other links stay,
 * without tracking.
 */
const withoutSourceMarks = (markdown: string) =>
  markdown.replace(/\[([^\]\n]*)\]\((https?:\/\/[^)\s]*)\)/g, (_link, words: string, url: string) => (words.trim().toLowerCase().replace(/^www\./, "") === domainOf(url) ? "" : `[${words}](${cleanUrl(toPage(url))})`));

const linksIn = (list: unknown) => (Array.isArray(list) ? (list as Item[]).filter((item) => typeof item?.url === "string").map((item) => ({ url: toPage(item.url as string), title: typeof item.title === "string" ? item.title : null })) : []);

/**
 * What a person sees in the ChatGPT or Gemini app, through
 * DataForSEO's LLM Scraper. Fields confirmed against its sandbox on
 * 28 December 2026:
 * - `markdown`: the answer, pictures included;
 * - `sources`: the pages it cites (null when none);
 * - ChatGPT only: `fan_out_queries`, the searches it ran, and
 *   `search_results`, every page they gave it, cited or not. Gemini's
 *   reply has neither, so its answers say nothing of them;
 * - `model`: the app's name for the model that answered.
 */
export async function askApp(app: ChatApp, question: string, options: { locale?: GoogleLocale } & Access = {}): Promise<AskResult> {
  const locale = options.locale ?? { location: "United States", language: "en" };
  const endpoint = `ai_optimization/${APP_PATH[app]}/llm_scraper/live/advanced`;
  const task: Item = { keyword: keyword(question), ...(locale.code ? { location_code: locale.code } : { location_name: locale.location }), language_code: locale.language };
  const { result, cost, latencyMs } = await live(endpoint, task, options, "Answers from the ChatGPT and Gemini apps need");
  const items = (result.items as Item[] | null | undefined) ?? [];
  const text = withoutSourceMarks(withoutImages(typeof result.markdown === "string" ? result.markdown : items.map((item) => (typeof item.markdown === "string" ? item.markdown : "")).join("\n\n"))).trim();
  if (!text) throw new Error(`DataForSEO: ${app === "chatgpt-app" ? "ChatGPT" : "Gemini"} gave no answer for this question.`);
  const queries = Array.isArray(result.fan_out_queries) ? result.fan_out_queries.filter((query): query is string => typeof query === "string") : [];
  const found = dedupeCitations(linksIn(result.search_results)).map((page) => page.url);
  const searched = queries.length > 0 || found.length > 0;
  return {
    model: typeof result.model === "string" && result.model ? result.model : app,
    text,
    citations: dedupeCitations(linksIn(result.sources).concat(items.flatMap((item) => linksIn(item.sources)))),
    usage: NO_TOKENS,
    searchCalls: queries.length || (searched ? 1 : 0),
    costUsd: cost ?? APP_PRICE,
    costSource: cost !== undefined ? "provider" : "estimate",
    latencyMs,
    ...(locale.code && result.location_code && result.location_code !== locale.code ? { marketIgnored: true as const } : {}),
    raw: {
      endpoint,
      location: locale.location,
      language: locale.language,
      askedAt: result.datetime,
      itemTypes: [...new Set(items.map((item) => item.type))],
      ...(searched ? { searches: [{ queries, sources: found }] } : {}),
    },
  };
}

const isApp = (model: string): model is ChatApp => model in APP_PATH;
const priceOf = (model: string) => (isApp(model) ? APP_PRICE : GOOGLE_AI_PRICES[model as keyof typeof GOOGLE_AI_PRICES]);

/** AI answers as people see them: Google's, and the ChatGPT and Gemini apps'. */
export const dataforseo: Provider = {
  id: "dataforseo",
  label: "DataForSEO",
  keys: ["DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"],
  createAt: "app.dataforseo.com > API Access",
  access: "login",
  topUp: "app.dataforseo.com",
  surfaces: [
    {
      key: "chatgpt-app",
      assistant: "ChatGPT",
      label: "The ChatGPT app as people see it (optional: needs a DataForSEO account)",
      provider: "dataforseo",
      model: "chatgpt-app",
      web: "builtin",
    },
    {
      key: "gemini-app",
      assistant: "Gemini",
      label: "The Gemini app as people see it (optional: needs a DataForSEO account)",
      provider: "dataforseo",
      model: "gemini-app",
      web: "builtin",
    },
    {
      key: "google-ai-overview",
      assistant: "Google AI Overviews",
      label: "Google's AI Overview above the search results (optional: needs a DataForSEO account; counts as not named when Google shows none)",
      provider: "dataforseo",
      model: "google-ai-overview",
      web: "builtin",
    },
    {
      key: "google-ai-mode",
      assistant: "Google AI Mode",
      label: "Google AI Mode (optional: needs a DataForSEO account)",
      provider: "dataforseo",
      model: "google-ai-mode",
      web: "builtin",
    },
  ],
  mode: () => "app",
  takesMarket: () => true,
  /**
   * The country of a question that has its own, by Google's location code
   * (a region or city isn't passed on); otherwise the keywords' location,
   * as every check has. The apps also take the check's own market, and of
   * the keywords' location the country, which is all ChatGPT's takes.
   */
  askedFrom(surface, from) {
    const wanted = from.own ?? from.market ?? null;
    if (isApp(surface.model)) {
      const country = wanted?.country ?? countryOf(from.locale?.location ?? "United States");
      const code = country ? googleLocationCode(country) : null;
      const language = (wanted?.language ?? from.language ?? from.locale?.language ?? "en").split("-")[0];
      if (!country || !code) return { market: null, locale: from.locale, use: wanted ? "ignored" : null };
      return { market: wanted ? { country, region: null, city: null, language } : null, locale: { location: countryName(country), language, code }, use: wanted ? "taken" : null };
    }
    const code = from.own ? googleLocationCode(from.own.country) : null;
    if (from.own && code) {
      const language = (from.own.language ?? from.language ?? from.locale?.language ?? "en").split("-")[0];
      return { market: { country: from.own.country, region: null, city: null, language }, locale: { location: countryName(from.own.country), language, code }, use: "taken" };
    }
    return { market: null, locale: from.locale, use: !wanted ? null : countryOf(from.locale?.location ?? "United States") === wanted.country && !from.own ? "taken" : "ignored" };
  },
  ask: (surface, question, { locale }) => (isApp(surface.model) ? askApp(surface.model, question, { locale }) : askGoogle(surface.model as keyof typeof GOOGLE_AI_PRICES, question, { locale })),
  typicalUsd: (surface) => priceOf(surface.model),
  // Priced per question; half again on top for a retry's headroom.
  worstUsd: (surface) => priceOf(surface.model) * 1.5,
  check: () => checkDataForSeo(process.env.DATAFORSEO_LOGIN ?? "", process.env.DATAFORSEO_PASSWORD ?? ""),
};
