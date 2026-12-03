import fs from "node:fs";
import path from "node:path";

/**
 * Google's search suggestions: the phrases Google offers as you type,
 * which come from what people search. Free and keyless, through the same
 * address browsers use for their search box. It isn't an official API, so
 * it's treated as best-effort: requests are few and spaced out, answers
 * are kept for a week, and if Google stops answering the round carries on
 * without them.
 */

export const SUGGEST_URL = "https://suggestqueries.google.com/complete/search";
const USER_AGENT = "answerkit (+https://github.com/naser01/answerkit)";
const CACHE_FILE = path.join("cache", "suggestions.json");
const CACHE_DAYS = 7;

/** Lead-ins that turn a term into the searches people make around it. English only; other languages use the term as it is. */
const PREFIXES: Record<string, string[]> = { en: ["how to", "best", "what is"] };
const SUFFIXES: Record<string, string[]> = { en: ["vs", "alternatives", "cost", "for", "tools"] };

/** Google's two-letter country codes for the locations people usually give; unknown ones leave the country out. */
const COUNTRIES: Record<string, string> = {
  "united states": "us", usa: "us", "united kingdom": "gb", uk: "gb", ireland: "ie", canada: "ca", australia: "au", "new zealand": "nz",
  germany: "de", austria: "at", switzerland: "ch", france: "fr", belgium: "be", netherlands: "nl", spain: "es", portugal: "pt", italy: "it",
  sweden: "se", norway: "no", denmark: "dk", finland: "fi", poland: "pl", india: "in", singapore: "sg", "united arab emirates": "ae",
  "saudi arabia": "sa", egypt: "eg", "south africa": "za", brazil: "br", mexico: "mx", argentina: "ar", japan: "jp", "south korea": "kr",
};
export const countryCode = (location: string) => COUNTRIES[location.trim().toLowerCase()] ?? null;

/** The searches to ask Google about for one seed term. */
export function suggestionQueries(seed: string, language: string) {
  const term = seed.trim().toLowerCase();
  const lang = language.split("-")[0];
  return [term, ...(PREFIXES[lang] ?? []).map((prefix) => `${prefix} ${term}`), ...(SUFFIXES[lang] ?? []).map((suffix) => `${term} ${suffix}`)];
}

type Cache = Record<string, { at: string; list: string[] }>;

export type SuggestOptions = {
  workspace: string;
  language: string;
  location: string;
  fetcher?: typeof fetch;
  now?: Date;
  /** At most this many requests to Google in one round. */
  maxRequests?: number;
  /** A pause between requests, so the kit asks no faster than a person typing. */
  delayMs?: number;
};

/**
 * Suggestions for each seed and its lead-ins. Returns each phrase with the
 * seed it came from, how many requests went to Google, and whether Google
 * stopped answering (then the rest of the round goes without).
 */
export async function suggestionsFor(seeds: string[], options: SuggestOptions) {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? new Date();
  const lang = options.language.split("-")[0];
  const country = countryCode(options.location);
  const file = path.join(options.workspace, CACHE_FILE);
  let cache: Cache = {};
  try {
    cache = JSON.parse(fs.readFileSync(file, "utf8")) as Cache;
  } catch {}
  const fresh = (entry: Cache[string] | undefined) => entry && now.getTime() - Date.parse(entry.at) < CACHE_DAYS * 86_400_000;

  const phrases: { text: string; seed: string }[] = [];
  let requests = 0;
  let blocked = false;
  for (const seed of seeds) {
    for (const query of suggestionQueries(seed, lang)) {
      const key = `${lang}|${country ?? ""}|${query}`;
      let list = fresh(cache[key]) ? cache[key].list : null;
      if (!list && !blocked && requests < (options.maxRequests ?? 60)) {
        if (requests && options.delayMs !== 0) await new Promise((resolve) => setTimeout(resolve, options.delayMs ?? 250));
        requests++;
        try {
          const url = `${SUGGEST_URL}?client=firefox&ie=utf8&oe=utf8&hl=${encodeURIComponent(lang)}${country ? `&gl=${country}` : ""}&q=${encodeURIComponent(query)}`;
          const response = await fetcher(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const body = (await response.json()) as unknown;
          if (!Array.isArray(body) || !Array.isArray(body[1])) throw new Error("not suggestions");
          list = (body[1] as unknown[]).filter((item): item is string => typeof item === "string");
          cache[key] = { at: now.toISOString(), list };
        } catch {
          blocked = true;
          list = null;
        }
      }
      for (const text of list ?? []) phrases.push({ text: text.trim().toLowerCase(), seed });
    }
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cache));
  } catch {}
  return { phrases, requests, blocked };
}
