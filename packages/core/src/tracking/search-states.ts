import type { SearchConsoleData } from "./search-console.ts";

/**
 * Each search an assistant ran, joined to your site. Four states, the
 * first that holds:
 *   cited  an answer that ran it cites a page of yours;
 *   shown  Google shows you for it (Search Console: position, impressions);
 *   page   you have a page on it (the crawl), but aren't shown;
 *   none   nothing yet.
 * The last two are where a page would help; the content plan takes them
 * as topics, with this as the evidence. No AI: words are compared.
 */
export const SEARCH_STATES = ["cited", "shown", "page", "none"] as const;
export type SearchState = (typeof SEARCH_STATES)[number];

export const SEARCH_STATE_LABELS: Record<SearchState, string> = {
  cited: "your site cited",
  shown: "Google shows you",
  page: "you have a page, not shown",
  none: "nothing yet",
};

const STOP = new Set(
  "a an and are as at be best by can do does for from get good how i in is it its me my new of on or our than that the their there this to top vs was what when where which who why will with you your 2024 2025 2026 2027".split(" "),
);

/** The words that carry a search's meaning: lowercased, no stop words, a plural's "s" dropped. */
export function searchWords(text: string): string[] {
  return [
    ...new Set(
      text
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length >= 2 && !STOP.has(word))
        .map((word) => (word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word)),
    ),
  ];
}

/** How much of `query`'s meaning `other` covers, 0 to 1. */
export function coverage(query: string[], other: Set<string>) {
  if (!query.length) return 0;
  return query.filter((word) => other.has(word)).length / query.length;
}

export type SitePageTitle = { url: string; title: string };

/** A search a page of yours could answer: not after one site ("site:", "official"), a login, a download or a deal. */
export function searchWanted(query: string) {
  return !/\bsite:|\b(official|login|log in|sign in|sign up|download|coupon|promo code|discount code|near me|careers?|jobs?)\b/i.test(query);
}

export type SearchJoin = {
  state: SearchState;
  /** One line on what it rests on. */
  detail: string;
  /** Your page it points to, when there is one. */
  page: string | null;
  position: number | null;
  impressions: number | null;
};

const pathOf = (url: string) => {
  try {
    const parsed = new URL(url);
    return parsed.pathname || "/";
  } catch {
    return url;
  }
};

/**
 * Builds the joiner once per report: Search Console's rows and the
 * crawl's pages are read into word sets once.
 */
export function searchJoiner(params: { console: SearchConsoleData | null; pages: SitePageTitle[]; commands?: boolean }) {
  const consoleRows = (params.console?.queries ?? []).map((row) => ({ row, words: new Set(searchWords(row.key)) }));
  const pairs = params.console?.pairs ?? [];
  const pages = params.pages.map((page) => ({
    page,
    words: new Set(searchWords(`${page.title} ${decodeURIComponent(pathOf(page.url)).replace(/[-_/]+/g, " ")}`)),
  }));

  return function join(query: string, ran: number, citedOwn: number): SearchJoin {
    if (citedOwn > 0) return { state: "cited", detail: ran === 1 ? "cited in the one answer that ran it" : `cited in ${citedOwn} of the ${ran} answers that ran it`, page: null, position: null, impressions: null };
    const words = searchWords(query);
    // Google: the Search Console search closest to this one, both ways (most of each one's words in the other).
    let best: { row: (typeof consoleRows)[number]["row"]; score: number } | null = null;
    for (const { row, words: rowWords } of consoleRows) {
      const score = Math.min(coverage(words, rowWords), coverage([...rowWords], new Set(words)));
      if (score >= 0.6 && row.impressions > 0 && (!best || score > best.score || (score === best.score && row.impressions > best.row.impressions))) best = { row, score };
    }
    if (best) {
      const pair = pairs.filter((item) => item.query === best!.row.key).sort((a, b) => b.impressions - a.impressions)[0];
      const where = pair ? ` for ${pathOf(pair.page)}` : "";
      const exact = best.row.key.toLowerCase() === query.toLowerCase() ? "" : ` (as “${best.row.key}”)`;
      return {
        state: "shown",
        detail: `Google: position ${best.row.position.toFixed(1).replace(/\.0$/, "")}${where}, ${best.row.impressions.toLocaleString("en")} impression${best.row.impressions === 1 ? "" : "s"}${exact}`,
        page: pair?.page ?? null,
        position: best.row.position,
        impressions: best.row.impressions,
      };
    }
    // The crawl: a page of yours whose title and address cover most of the search's words.
    let page: { page: SitePageTitle; score: number } | null = null;
    for (const item of pages) {
      const score = coverage(words, item.words);
      if (score >= 0.6 && (!page || score > page.score)) page = { page: item.page, score };
    }
    if (page) {
      return {
        state: "page",
        detail: `you have ${pathOf(page.page.url)}${params.console ? "; Google doesn't show it for this" : ""}`,
        page: page.page.url,
        position: null,
        impressions: null,
      };
    }
    const unknown = params.commands === false ? "your site's pages aren't known yet" : "your site's pages aren't known yet (npx answerkit audit)";
    return { state: "none", detail: params.pages.length ? "no page of yours on it" : unknown, page: null, position: null, impressions: null };
  };
}
