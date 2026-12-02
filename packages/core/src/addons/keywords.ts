import fs from "node:fs";
import path from "node:path";

/**
 * Optional add-on: keyword data from DataForSEO, with the owner's own
 * account (DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in .env). For each
 * search term: Google's monthly search volume and cost per click (Google
 * Ads data), how hard it is to rank (0 to 100), and optionally today's top
 * ten results. Paid per call, so the command quotes first, keeps to the
 * caps, and logs what each call cost (DataForSEO reports it).
 *
 *   search volume    keywords_data/google_ads/search_volume/live
 *   difficulty       dataforseo_labs/google/bulk_keyword_difficulty/live
 *   live results     serp/google/organic/live/regular, one call per term
 */

export const KEYWORDS_DIR = "keywords";
export const KEYWORDS_FILE = path.join(KEYWORDS_DIR, "keywords.json");
const API = "https://api.dataforseo.com/v3";

/** DataForSEO's list prices in US dollars (late 2026). The quote uses them; what's spent is what DataForSEO reports. */
export const KEYWORD_PRICES = { volumePerCall: 0.075, difficultyPerCall: 0.01, difficultyPerTerm: 0.0001, serpPerTerm: 0.002 };
export const MAX_TERMS = 100;

export type SerpResult = { rank: number; url: string; domain: string; title: string };
export type KeywordRecord = {
  keyword: string;
  location: string;
  language: string;
  volume: number | null;
  cpc: number | null;
  competition: string | null;
  monthly: { month: string; volume: number }[];
  difficulty: number | null;
  serp: SerpResult[] | null;
  fetchedAt: string;
};

export class KeywordError extends Error {}

/** Terms as Google Ads takes them: at most 80 characters and 10 words, no odd symbols. Returns the clean terms and what was refused. */
export function cleanTerms(terms: string[]) {
  const ok: string[] = [];
  const refused: string[] = [];
  for (const raw of terms) {
    const term = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (!term) continue;
    if (term.length > 80 || term.split(" ").length > 10 || /[!@%,*=<>;\\^{}|~`]/.test(term)) refused.push(raw);
    else if (!ok.includes(term)) ok.push(term);
  }
  return { ok, refused };
}

export function quoteKeywords(count: number, serp: boolean) {
  const volume = count ? KEYWORD_PRICES.volumePerCall : 0;
  const difficulty = count ? KEYWORD_PRICES.difficultyPerCall + count * KEYWORD_PRICES.difficultyPerTerm : 0;
  const results = serp ? count * KEYWORD_PRICES.serpPerTerm : 0;
  return { volume, difficulty, serp: results, total: volume + difficulty + results };
}

type Task<T> = { status_code?: number; status_message?: string; cost?: number; result?: T[] | null };
type Body<T> = { status_code?: number; status_message?: string; cost?: number; tasks?: Task<T>[] };

async function post<T>(endpoint: string, body: unknown, auth: { login: string; password: string }, fetcher: typeof fetch): Promise<{ result: T[]; cost: number }> {
  const response = await fetcher(`${API}/${endpoint}`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${auth.login}:${auth.password}`).toString("base64")}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  let data: Body<T> = {};
  try {
    data = JSON.parse(text) as Body<T>;
  } catch {}
  if (response.status === 401 || data.status_code === 40100 || data.status_code === 40101) {
    throw new KeywordError("DataForSEO refused the login. Check DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in .env (the API password from app.dataforseo.com > API Access, not your account password).");
  }
  if (response.status === 402 || data.status_code === 40200 || data.status_code === 40210) {
    throw new KeywordError("DataForSEO says there isn't enough money in the account. Top it up at app.dataforseo.com.");
  }
  if (!response.ok || data.status_code !== 20000) throw new KeywordError(`DataForSEO: ${data.status_message ?? `HTTP ${response.status}`}`);
  const task = data.tasks?.[0];
  if (!task || (task.status_code !== 20000 && task.status_code !== 20100)) throw new KeywordError(`DataForSEO: ${task?.status_message ?? "no result"}`);
  return { result: task.result ?? [], cost: data.cost ?? task.cost ?? 0 };
}

const monthKey = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}`;

export async function fetchKeywords(input: {
  terms: string[];
  location: string;
  language: string;
  serp: boolean;
  login: string;
  password: string;
  fetcher?: typeof fetch;
  now?: Date;
}): Promise<{ records: KeywordRecord[]; costUsd: number }> {
  const fetcher = input.fetcher ?? fetch;
  const auth = { login: input.login, password: input.password };
  const where = { location_name: input.location, language_code: input.language };
  const now = (input.now ?? new Date()).toISOString();
  let costUsd = 0;

  const volume = await post<{ keyword: string; search_volume: number | null; cpc: number | null; competition: string | null; monthly_searches: { year: number; month: number; search_volume: number }[] | null }>(
    "keywords_data/google_ads/search_volume/live",
    [{ keywords: input.terms, ...where }],
    auth,
    fetcher,
  );
  costUsd += volume.cost;
  const difficulty = await post<{ items?: { keyword: string; keyword_difficulty: number | null }[] }>("dataforseo_labs/google/bulk_keyword_difficulty/live", [{ keywords: input.terms, ...where }], auth, fetcher);
  costUsd += difficulty.cost;

  const serps = new Map<string, SerpResult[]>();
  if (input.serp) {
    for (const term of input.terms) {
      const result = await post<{ items?: { type: string; rank_group: number; url: string; domain: string; title: string }[] }>(
        "serp/google/organic/live/regular",
        [{ keyword: term, ...where, depth: 10 }],
        auth,
        fetcher,
      );
      costUsd += result.cost;
      serps.set(
        term,
        (result.result[0]?.items ?? [])
          .filter((item) => item.type === "organic")
          .slice(0, 10)
          .map((item) => ({ rank: item.rank_group, url: item.url, domain: item.domain, title: item.title })),
      );
    }
  }

  const byVolume = new Map(volume.result.map((item) => [item.keyword.toLowerCase(), item]));
  const byDifficulty = new Map((difficulty.result[0]?.items ?? []).map((item) => [item.keyword.toLowerCase(), item.keyword_difficulty]));
  const records = input.terms.map((term) => {
    const found = byVolume.get(term);
    return {
      keyword: term,
      location: input.location,
      language: input.language,
      volume: found?.search_volume ?? null,
      cpc: found?.cpc ?? null,
      competition: found?.competition ?? null,
      monthly: (found?.monthly_searches ?? []).map((item) => ({ month: monthKey(item.year, item.month), volume: item.search_volume })).sort((a, b) => a.month.localeCompare(b.month)),
      difficulty: byDifficulty.get(term) ?? null,
      serp: input.serp ? (serps.get(term) ?? []) : null,
      fetchedAt: now,
    };
  });
  return { records, costUsd };
}

const recordKey = (record: Pick<KeywordRecord, "keyword" | "location" | "language">) => `${record.keyword}|${record.location}|${record.language}`;

export function loadKeywords(workspace: string): KeywordRecord[] {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(workspace, KEYWORDS_FILE), "utf8")) as { keywords?: KeywordRecord[] };
    return Array.isArray(data.keywords) ? data.keywords : [];
  } catch {
    return [];
  }
}

/** Keeps the newest numbers for each term (and its location and language); live results stay until fetched again. */
export function saveKeywords(workspace: string, records: KeywordRecord[]) {
  const all = new Map(loadKeywords(workspace).map((record) => [recordKey(record), record]));
  for (const record of records) {
    const before = all.get(recordKey(record));
    all.set(recordKey(record), { ...record, serp: record.serp ?? before?.serp ?? null });
  }
  const sorted = [...all.values()].sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1) || a.keyword.localeCompare(b.keyword));
  fs.mkdirSync(path.join(workspace, KEYWORDS_DIR), { recursive: true });
  fs.writeFileSync(path.join(workspace, KEYWORDS_FILE), `${JSON.stringify({ format: 1, keywords: sorted }, null, 2)}\n`);
  fs.writeFileSync(path.join(workspace, KEYWORDS_DIR, "keywords.md"), keywordsMarkdown(sorted));
  return sorted;
}

const cell = (value: string | number | null) => (value === null ? "–" : String(value).replace(/\|/g, "\\|"));

export function keywordsMarkdown(records: KeywordRecord[]) {
  const out = ["# Keyword data", "", "Monthly Google searches, cost per click and how hard each term is to rank for (0 to 100), from DataForSEO.", ""];
  out.push("| Term | Searches a month | Cost per click | Difficulty | Where | Fetched |", "|---|---:|---:|---:|---|---|");
  for (const record of records) {
    out.push(`| ${cell(record.keyword)} | ${cell(record.volume)} | ${record.cpc === null ? "–" : `$${record.cpc.toFixed(2)}`} | ${cell(record.difficulty)} | ${cell(`${record.location}, ${record.language}`)} | ${record.fetchedAt.slice(0, 10)} |`);
  }
  for (const record of records.filter((item) => item.serp?.length)) {
    out.push("", `## Top results for "${record.keyword}" (${record.fetchedAt.slice(0, 10)})`, "");
    for (const result of record.serp!) out.push(`${result.rank}. [${result.title.replace(/[[\]]/g, "")}](${result.url}) (${result.domain})`);
  }
  return `${out.join("\n")}\n`;
}

/** Stored terms whose words all appear in a topic, for a piece's research pack. */
export function keywordsForTopic(records: KeywordRecord[], topicWords: Set<string>, wordsOf: (text: string) => string[]) {
  return records.filter((record) => {
    const words = wordsOf(record.keyword);
    return words.length > 0 && words.every((word) => topicWords.has(word));
  });
}
