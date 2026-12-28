import { loadEnv } from "./env.ts";
import { providerOf, SURFACES, surfaceOf } from "./providers/index.ts";
import type { AskedFrom, AskFrom, AskResult, GoogleLocale, Market, Mode, PriceCeiling, Surface } from "./providers/types.ts";

export { allProviders, providerOf, registerProvider, SURFACES, surfaceOf } from "./providers/index.ts";
export { OPENROUTER_MIN_BALANCE, openRouterKey } from "./providers/openrouter.ts";
export { NotSent } from "./providers/types.ts";
export type { AnswerQueue, AskedFrom, AskFrom, Collected, Mode, Posted, PriceCeiling, Provider, QueueAsk, Surface, Waiting } from "./providers/types.ts";

/** In the order the headline prefers them. */
export const MODES: Mode[] = ["app", "search", "memory"];
export const MODE_LABELS: Record<Mode, string> = { app: "In the app", search: "API with search", memory: "From memory (no search)" };
/** The same inside a sentence. */
export const MODE_WORDS: Record<Mode, string> = { app: "the app", search: "the API with search", memory: "the model's memory" };

export function modeOf(key: string): Mode {
  const surface = surfaceOf(key);
  return surface ? providerOf(surface).mode(surface) : "search";
}

/** Assistants in report order: the kit's own as listed, then models named in the settings, by key. */
export function inReportOrder(a: string, b: string) {
  const order = Object.keys(SURFACES);
  const place = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
  return place(a) - place(b) || (a < b ? -1 : a > b ? 1 : 0);
}

/** An assistant's name with what tells it from another of the same name: "ChatGPT (API, gpt-5.6-terra)". */
export function nameWithModel(surface: Surface) {
  return surface.assistant.endsWith(")") ? `${surface.assistant.slice(0, -1)}, ${surface.model})` : `${surface.assistant} (${surface.model})`;
}

/** The one mode a report's headline counts: the app's when it was asked, else the API with search, else memory. */
export function headlineMode(keys: Iterable<string>): Mode {
  const asked = new Set([...keys].map(modeOf));
  return MODES.find((mode) => asked.has(mode)) ?? "search";
}

/** Default assistants for a free check (and a new workspace), in report order. */
export const FREE_CHECK_SURFACES = ["openai-luna-web", "or-perplexity-sonar", "or-gemini-web", "or-claude-web"];

export function getSurface(key: string): Surface {
  const surface = surfaceOf(key);
  if (!surface) throw new Error(`Unknown surface ${key}`);
  return surface;
}

/** The environment variable holding the API key a surface needs. */
export function keyNameFor(surface: Surface) {
  return providerOf(surface).keys[0];
}

/** True when the API key this surface needs is configured. */
export function isAvailable(surface: Surface) {
  loadEnv();
  return providerOf(surface).keys.every((name) => Boolean(process.env[name]));
}

/**
 * Drops surfaces that can't run right now: no API key, or a provider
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
  for (const provider of new Set(surfaces.map(providerOf))) {
    if (!provider.balance || provider.minBalance === undefined) continue;
    const balance = await provider.balance();
    if (balance === null || balance >= provider.minBalance) continue;
    surfaces = surfaces.filter((surface) => {
      if (surface.provider !== provider.id) return true;
      skipped.push({ key: surface.key, reason: `${provider.label} balance is $${balance.toFixed(4)}` });
      return false;
    });
  }
  return { surfaces, skipped };
}

/** Where an assistant is really asked from, and what it does with the market. */
export function askedFrom(surface: Surface, from: AskFrom): AskedFrom {
  const provider = providerOf(surface);
  if (provider.askedFrom) return provider.askedFrom(surface, from);
  const wanted = from.own ?? from.market ?? null;
  const market = wanted && provider.takesMarket(surface) ? wanted : null;
  return { market, locale: from.locale, use: !wanted ? null : market ? "taken" : "none" };
}

/** True when this assistant's access takes a market as it is. Google's AI answers have a location of their own instead. */
export function marketTaken(surface: Surface) {
  const provider = providerOf(surface);
  return !provider.askedFrom && provider.takesMarket(surface);
}

export function askOn(surface: Surface, question: string, locale?: GoogleLocale, market?: Market | null, ceiling?: PriceCeiling): Promise<AskResult> {
  const provider = providerOf(surface);
  return provider.ask(surface, question, { locale, market: market && provider.takesMarket(surface) ? market : null, ceiling });
}

/** The queue this assistant's questions can wait in, for less. */
export function queueOf(surface: Surface) {
  const queue = providerOf(surface).queue;
  return queue?.takes(surface) ? queue : null;
}

/** The most the spending caps hold for one answer. */
export const worstCaseFor = (surface: Surface, ceiling?: PriceCeiling) => providerOf(surface).worstUsd(surface, ceiling);

/** What one answer usually costs, before any has been asked. */
export const typicalFor = (surface: Surface, ceiling?: PriceCeiling) => providerOf(surface).typicalUsd(surface, ceiling);
