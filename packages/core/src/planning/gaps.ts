import type { AuditResult } from "../audit/audit.ts";
import { matchKey } from "../audit/order.ts";
import type { GapRow, SearchQuery } from "../tracking/dashboard.ts";
import { placeable } from "../tracking/kinds.ts";
import { searchWanted } from "../tracking/search-states.ts";
import { nameKey } from "../tracking/mentions.ts";
import type { Report } from "../tracking/report.ts";
import { TOP_ROWS, type SearchConsoleData, type SearchPeriod } from "../tracking/search-console.ts";

/* ---------------------------------------------------------------
   Gaps: where the business is missing from AI answers, turned into a
   ranked queue. Every gap keeps its evidence (who AI named instead,
   which pages it relied on, from which check), so the owner can see
   why it's on the list.

   Two kinds, ported from the Growth Avenue engine (suggestions.ts) and
   kept in step with it, so the portal and the kit rank the same check
   the same way:
   - new_article: a tracked question where AI rarely names the brand
   - get_listed:  a third-party site AI keeps using as a source
   --------------------------------------------------------------- */

export type GapEvidence = {
  runId: string;
  runAt: string;
  brand: string;
  named?: number;
  total?: number;
  intent?: string | null;
  assistants?: { name: string; named: number; total: number }[];
  competitors: { name: string; answers: number }[];
  pages: { url: string; title: string | null; domain: string; answers: number }[];
  questions?: { id: string; text: string }[];
  excerpts?: { assistant: string; text: string }[];
};

export type Gap = {
  kind: "new_article" | "get_listed";
  fingerprint: string;
  questionId: string | null;
  title: string;
  rationale: string;
  score: number;
  evidence: GapEvidence;
};

/** A question counts as a gap below this share of answers naming the brand. */
export const GAP_THRESHOLD = 0.5;
const BUYING_INTENTS = /recommend|comparison|alternatives|pricing|evaluation/i;

/** Sources nobody can be "featured on": documentation, encyclopedias, AI vendors, government. */
const NOT_PLACEABLE =
  /(^|\.)(google\.com|blog\.google|bing\.com|duckduckgo\.com|yahoo\.com|wikipedia\.org|openai\.com|anthropic\.com|microsoft\.com|apple\.com|github\.com|w3\.org|schema\.org)$|\.gov(\.[a-z]{2})?$/;

/**
 * True when a site belongs to one of the brands AI recommended (their own
 * blog or service page), matched loosely: beomniscient.com → Omniscient
 * Digital, gofishdigital.com → Go Fish Digital. Short names are ignored to
 * avoid false matches.
 */
export function isBrandSite(domain: string, brandKeys: Iterable<string>) {
  // Domains have no spaces ("siegemedia"), brand keys may ("siege media"): compare letters and digits only.
  const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const label = squash(nameKey(domain.split(".").slice(0, -1).join(".")));
  if (!label) return false;
  for (const raw of brandKeys) {
    const key = squash(raw);
    if (key.length >= 5 && (label.includes(key) || (label.length >= 5 && key.includes(label)))) return true;
  }
  return false;
}

const isOwn = (domain: string, own: string[]) => own.some((site) => domain === site || domain.endsWith(`.${site}`));
const top = <T>(map: Map<string, T & { answers: number }>, count: number) => [...map.values()].sort((a, b) => b.answers - a.answers).slice(0, count);

export function plainExcerpt(text: string, length = 600) {
  const plain = text
    .replace(/\(\[[^\]]*\]\([^)]*\)\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_#`>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > length ? `${plain.slice(0, length)}…` : plain;
}

/** Works out the gaps in one report. Pure, so it can be tested without a database. */
export function gapsFromReport(report: Report): Gap[] {
  const runId = report.check.id;
  const brand = report.brand.name;
  const own = report.brand.domains;
  const runAt = new Date(report.check.finishedAt ?? report.check.createdAt).toISOString();
  const gaps: Gap[] = [];

  // Names AI recommended anywhere in the check: their own sites are not placement targets.
  const recommendedKeys = new Set(report.questions.flatMap((question) => question.answers.flatMap((answer) => answer.recommended.map(nameKey))));
  const isCompetitorSite = (domain: string) => isBrandSite(domain, recommendedKeys);

  const sitePages = new Map<string, Map<string, { url: string; title: string | null; domain: string; answers: number }>>();
  const siteAnswers = new Map<string, number>();
  const siteQuestions = new Map<string, Map<string, { id: string; text: string }>>();

  for (const question of report.questions) {
    const competitors = new Map<string, { name: string; answers: number }>();
    const pages = new Map<string, { url: string; title: string | null; domain: string; answers: number }>();
    const assistants = new Map<string, { name: string; named: number; total: number }>();

    for (const answer of question.answers) {
      for (const name of new Set(answer.recommended)) {
        const key = nameKey(name);
        if (key === nameKey(brand)) continue;
        const entry = competitors.get(key) ?? { name, answers: 0 };
        entry.answers += 1;
        competitors.set(key, entry);
      }
      const seenUrls = new Set<string>();
      const seenDomains = new Set<string>();
      for (const citation of answer.citations) {
        if (isOwn(citation.domain, own)) continue;
        if (!seenUrls.has(citation.url)) {
          seenUrls.add(citation.url);
          const page = pages.get(citation.url) ?? { url: citation.url, title: citation.title, domain: citation.domain, answers: 0 };
          page.answers += 1;
          pages.set(citation.url, page);

          const byDomain = sitePages.get(citation.domain) ?? new Map();
          const sitePage = byDomain.get(citation.url) ?? { ...page, answers: 0 };
          sitePage.answers += 1;
          byDomain.set(citation.url, sitePage);
          sitePages.set(citation.domain, byDomain);
        }
        if (!seenDomains.has(citation.domain)) {
          seenDomains.add(citation.domain);
          siteAnswers.set(citation.domain, (siteAnswers.get(citation.domain) ?? 0) + 1);
          const questions = siteQuestions.get(citation.domain) ?? new Map();
          questions.set(question.id, { id: question.id, text: question.text });
          siteQuestions.set(citation.domain, questions);
        }
      }
      const tally = assistants.get(answer.assistant) ?? { name: answer.assistant, named: 0, total: 0 };
      tally.total += 1;
      if (answer.named) tally.named += 1;
      assistants.set(answer.assistant, tally);
    }

    const rate = question.total ? question.named / question.total : 1;
    if (!question.total || rate >= GAP_THRESHOLD) continue;

    const rivals = top(competitors, 6);
    const sources = top(pages, 6);
    // How big the gap is, whether AI recommends providers here at all (room to be named),
    // buying intent, and how much third-party material there is to beat or get onto.
    const recommending = question.answers.filter((answer) => answer.recommended.length > 0).length / question.total;
    const sourceDomains = new Set([...pages.values()].map((page) => page.domain)).size;
    const score =
      (1 - rate) * 45 +
      recommending * 20 +
      (BUYING_INTENTS.test(question.intent ?? "") ? 15 : 5) +
      Math.min(10, sourceDomains * 2) +
      Math.min(10, competitors.size * 1.5);
    const rivalText = rivals.length ? ` It recommended ${rivals.slice(0, 3).map((rival) => rival.name).join(", ")} instead` : "";
    const sourceText = sources.length ? `${rivals.length ? "," : " It"} drawing on ${[...new Set(sources.map((page) => page.domain))].slice(0, 3).join(", ")}` : "";

    gaps.push({
      kind: "new_article",
      fingerprint: `question:${question.id}`,
      questionId: question.id,
      title: question.text,
      rationale: `AI named ${brand} in ${question.named} of ${question.total} answers to this question.${rivalText}${sourceText}.`,
      score: Math.round(score * 100) / 100,
      evidence: {
        runId,
        runAt,
        brand,
        named: question.named,
        total: question.total,
        intent: question.intent,
        assistants: [...assistants.values()],
        competitors: rivals,
        pages: sources,
        excerpts: question.answers.slice(0, 2).map((answer) => ({ assistant: answer.assistant, text: plainExcerpt(answer.text) })),
      },
    });
  }

  // Third-party sites AI used on several of the brand's questions.
  const sites = [...siteAnswers.entries()]
    .filter(([domain, answers]) => !isOwn(domain, own) && !isCompetitorSite(domain) && !NOT_PLACEABLE.test(domain) && answers >= 3 && (siteQuestions.get(domain)?.size ?? 0) >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  for (const [domain, answers] of sites) {
    const questions = [...(siteQuestions.get(domain)?.values() ?? [])];
    const pages = top(sitePages.get(domain) ?? new Map(), 6);
    gaps.push({
      kind: "get_listed",
      fingerprint: `site:${domain}`,
      questionId: null,
      title: `Get featured on ${domain}`,
      rationale: `AI used ${domain} as a source in ${answers} answers across ${questions.length} of your questions. Being featured on the pages it reads gives assistants a reason to name ${brand}.`,
      score: Math.min(100, answers * 6 + questions.length * 4),
      evidence: { runId, runAt, brand, competitors: [], pages, questions },
    });
  }

  return gaps.sort((a, b) => b.score - a.score);
}

/* ---------------------------------------------------------------
   The kit's other sources of work.
   --------------------------------------------------------------- */

export type SearchOpportunity = {
  fingerprint: string;
  kind: "near_first_page" | "rarely_clicked" | "slipping_page";
  title: string;
  rationale: string;
  score: number;
  query?: string;
  page?: string;
  evidence: { range: string; clicks: number; impressions: number; position?: number; before?: number; earlier?: number };
};

/* ---------------------------------------------------------------
   Pages the site audit says need rewriting: too little on them, an
   opening that isn't the answer, headings that don't ask the buyer's
   questions, no sources, a comparison with no table, an old article,
   prices missing or not those in facts.md. The audit lists them in its
   order; they come here as refreshes (never to the fix list), the pages
   with the most at stake first, one piece per page.
   --------------------------------------------------------------- */

export type AuditRefresh = { url: string; findings: { id: string; title: string; detail: string | null }[]; score: number; audit: string };

/** What each rewrite asks for, in a few words, for the piece's title. */
const REWRITE_WORDS: Record<string, string> = {
  "thin-pages": "too little on it to answer anything",
  "opening-preamble": "it opens with a preamble, not the answer",
  "headings-not-questions": "its headings don't ask the buyer's questions",
  "no-sources": "no links to its sources",
  "compare-no-table": "a comparison with no table",
  "article-old": "last dated over two years ago",
  "price-differs": "its prices aren't those in facts.md",
  "missing-price": "it shows no price",
};
/** At most this many pages a plan takes from one audit, so rewrites don't crowd out new pages. */
export const AUDIT_REFRESHES = 8;

export function auditRefreshes(audit: Pick<AuditResult, "order" | "startedAt"> | null): AuditRefresh[] {
  const items = (audit?.order?.items ?? []).filter((item) => item.effort === "rewrite");
  const pages = new Map<string, AuditRefresh>();
  items.forEach((item, rank) => {
    for (const page of item.pages) {
      const key = matchKey(page.url);
      const entry = pages.get(key) ?? { url: page.url, findings: [], score: 0, audit: (audit?.startedAt ?? "").slice(0, 10) };
      if (!entry.findings.some((finding) => finding.id === item.finding)) entry.findings.push({ id: item.finding, title: item.title, detail: page.detail ?? null });
      // Wrong prices on the site are what assistants repeat: first. The rest by their place in the audit's order.
      entry.score = Math.max(entry.score, item.finding === "price-differs" ? 85 : Math.max(30, 65 - rank * 4));
      pages.set(key, entry);
    }
  });
  return [...pages.values()].sort((a, b) => b.score - a.score).slice(0, AUDIT_REFRESHES);
}

/** The words a refresh's title uses for what the audit found. */
export const rewriteWords = (id: string) => REWRITE_WORDS[id] ?? id;

/** Shown this often or more with fewer than RARELY of those clicked, on the first page: its title and description are what's wrong. */
const SHOWN_OFTEN = 200;
const RARELY = 0.01;
/** Fewer clicks lost than this could be a quiet week. */
const CLICKS_LOST = 10;

/**
 * The 28 days before, and the 28 before those, to compare a check's
 * Search Console pages with. They come with the check; for one from before
 * they did, the checks on file that end about 28 days earlier stand in.
 * Never a period that overlaps the one it's compared with: with daily
 * checks the last check's 28 days are 27 of the same days.
 */
export function searchPeriods(now: SearchConsoleData | null, stored: SearchPeriod[] = []): [SearchPeriod | null, SearchPeriod | null] {
  if (!now) return [null, null];
  const preceding = (period: SearchPeriod, given?: SearchPeriod) => {
    if (given) return given;
    const start = Date.parse(period.range.start);
    const days = (item: SearchPeriod) => (start - Date.parse(item.range.end)) / 86_400_000;
    return stored.filter((item) => days(item) >= 1 && days(item) <= 15).sort((a, b) => days(a) - days(b))[0] ?? null;
  };
  const before = preceding(now, now.earlier?.[0]);
  return [before, before ? preceding(before, now.earlier?.[1]) : null];
}

/**
 * Google Search, from the check's Search Console data: searches just off
 * the first page (positions 8 to 20 with real impressions), pages shown
 * often and clicked rarely, and pages losing clicks: a sharp fall on the 28
 * days before, or a smaller one in two periods running.
 */
export function searchOpportunities(now: SearchConsoleData | null, before: SearchPeriod | null, earlier: SearchPeriod | null = null): SearchOpportunity[] {
  if (!now) return [];
  const range = `${now.range.start} to ${now.range.end}`;
  const out: SearchOpportunity[] = [];
  for (const row of now.queries) {
    if (row.position < 8 || row.position > 20 || row.impressions < 50) continue;
    // The page Google shows for it, when the check's data says which.
    const shown = (now.pairs ?? []).filter((pair) => pair.query === row.key).sort((a, b) => b.impressions - a.impressions)[0];
    out.push({
      fingerprint: `query:${row.key.toLowerCase()}`,
      kind: "near_first_page",
      title: `Lift "${row.key}" onto Google's first page`,
      rationale: `Shown ${row.impressions} times in Google at an average position of ${row.position.toFixed(1)} (${range}); a few places higher puts it on the first page.`,
      score: Math.round(Math.min(80, 35 + row.impressions / 40 + (row.position <= 12 ? 10 : 0))),
      query: row.key,
      ...(shown ? { page: shown.page } : {}),
      evidence: { range, clicks: row.clicks, impressions: row.impressions, position: row.position },
    });
  }
  for (const row of now.pages) {
    if (row.impressions <= SHOWN_OFTEN || row.clicks / row.impressions >= RARELY || row.position >= 8) continue;
    out.push({
      fingerprint: `title:${row.key}`,
      kind: "rarely_clicked",
      title: `Give ${row.key} a better title: people see it and don't click`,
      rationale: `Shown ${row.impressions.toLocaleString("en-US")} times in Google and clicked ${row.clicks.toLocaleString("en-US")} time${row.clicks === 1 ? "" : "s"} (${range}), at an average position of ${row.position.toFixed(1)}: its title and description don't win the click.`,
      score: Math.round(Math.min(75, 40 + row.impressions / 100)),
      page: row.key,
      evidence: { range, clicks: row.clicks, impressions: row.impressions, position: row.position },
    });
  }
  // A page missing from a full list had at most as many clicks as the last one on it.
  const clicksIn = (period: SearchPeriod, url: string) => period.pages.find((item) => item.key === url)?.clicks ?? (period.pages.length >= TOP_ROWS ? Math.min(...period.pages.map((item) => item.clicks)) : 0);
  for (const row of before?.pages ?? []) {
    const clicks = clicksIn(now, row.key);
    const first = earlier?.pages.find((item) => item.key === row.key)?.clicks ?? null;
    const sharp = row.clicks >= CLICKS_LOST && row.clicks - clicks >= CLICKS_LOST && clicks <= row.clicks * 0.7;
    // Two falls running, each of a tenth or more: too steady to be chance, though neither is sharp.
    const steady = first !== null && first - clicks >= CLICKS_LOST && row.clicks <= first * 0.9 && clicks <= row.clicks * 0.9;
    if (!sharp && !steady) continue;
    const from = first !== null && steady ? first : row.clicks;
    out.push({
      fingerprint: `page:${row.key}`,
      kind: "slipping_page",
      title: `Refresh ${row.key}: it is losing Google clicks`,
      rationale: `${first !== null && steady ? `${first} clicks in the 28 days to ${earlier!.range.end}, ${row.clicks}` : `${row.clicks} clicks`} in the 28 days to ${before!.range.end}, ${clicks} in the 28 days to ${now.range.end}.`,
      score: Math.round(Math.min(85, 40 + (from - clicks))),
      page: row.key,
      evidence: { range, clicks, impressions: now.pages.find((item) => item.key === row.key)?.impressions ?? 0, before: row.clicks, ...(first !== null && steady ? { earlier: first } : {}) },
    });
  }
  return out;
}

/** Distinctive bits of a fact worth looking for on pages: amounts, numbers with units, years. */
export function factMarkers(text: string): string[] {
  const markers = new Set<string>();
  for (const match of text.matchAll(/([$€£¥₹]\s?\d[\d,.]*|\d[\d,.]*\s?(%|[$€£]|usd|eur|gbp|aed|sar|k\b|m\b|per cent|percent|customers|clients|users|countries|languages|years|hours|days|minutes))/gi)) {
    markers.add(match[0].trim().toLowerCase());
  }
  for (const match of text.matchAll(/\b(19|20)\d{2}\b/g)) markers.add(match[0]);
  return [...markers];
}

export type ChangedFact = { before: string; after: string | null; markers: string[] };

/**
 * Facts that changed since the last plan: lines that are gone or reworded,
 * paired with the closest new line in the same section. Only facts with
 * something checkable on a page (an amount, a number, a year) count.
 */
export function changedFacts(previous: { section: string; text: string }[], current: { section: string; text: string }[]): ChangedFact[] {
  const now = new Set(current.map((fact) => fact.text));
  const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const out: ChangedFact[] = [];
  for (const old of previous) {
    if (now.has(old.text)) continue;
    const markers = factMarkers(old.text);
    if (!markers.length) continue;
    const oldWords = words(old.text);
    let best: { text: string; overlap: number } | null = null;
    for (const fact of current.filter((item) => item.section === old.section)) {
      const factWords = words(fact.text);
      const overlap = [...oldWords].filter((word) => factWords.has(word)).length / Math.max(1, oldWords.size);
      if (!best || overlap > best.overlap) best = { text: fact.text, overlap };
    }
    const after = best && best.overlap >= 0.4 ? best.text : null;
    // Markers the new wording still uses aren't stale.
    const stale = after ? markers.filter((marker) => !after.toLowerCase().includes(marker)) : markers;
    if (stale.length) out.push({ before: old.text, after, markers: stale });
  }
  return out;
}

/* ---------------------------------------------------------------
   From reading the whole answer (A20): the cited pages, as read, that
   name competitors and not you become placement briefs, one per site;
   the searches assistants ran where you have nothing (or a page Google
   doesn't show for it) become pages to write or improve.
   --------------------------------------------------------------- */

const MOVE_TITLE: Record<string, (domain: string) => string> = {
  "Get listed": (domain) => `Get listed on ${domain}`,
  "Pitch the writer": (domain) => `Pitch the writer at ${domain}`,
  "Answer in the thread": (domain) => `Answer in the thread on ${domain}`,
  "Correct the entry": (domain) => `Correct the entry on ${domain}`,
};

const andList = (items: string[]) => new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(items);
const bare = (domain: string) => domain.toLowerCase().replace(/^www\./, "");

/** The gaps where getting named is a move (not a competitor's own page, documentation or one app's store page), one placement per site. */
export function placementsFromGaps(rows: GapRow[], context: { runId: string; runAt: string; brand: string }): Gap[] {
  const bySite = new Map<string, GapRow[]>();
  for (const row of rows) {
    if (!placeable(row.site, row.kind, row.url)) continue;
    bySite.set(bare(row.domain), [...(bySite.get(bare(row.domain)) ?? []), row]);
  }
  return [...bySite.entries()].map(([domain, pages]) => {
    const lead = [...pages].sort((a, b) => b.score - a.score || b.answers - a.answers)[0];
    const names = [...new Set(pages.flatMap((page) => page.names))];
    const questions = [...new Map(pages.flatMap((page) => page.asked).map((question) => [question.id, question])).values()];
    const answers = pages.reduce((sum, page) => sum + page.answers, 0);
    const score = pages.reduce((sum, page) => sum + page.score, 0);
    const where = pages.length === 1 ? `${lead.url} is` : `${pages.length} pages on ${domain} are`;
    return {
      kind: "get_listed" as const,
      fingerprint: `site:${domain}`,
      questionId: null,
      title: (MOVE_TITLE[lead.short] ?? ((site: string) => `Get featured on ${site}`))(domain),
      rationale: `${where} cited in ${answers} answer${answers === 1 ? "" : "s"} to ${questions.length} of your questions and name${pages.length === 1 ? "s" : ""} ${andList(names)}, not ${context.brand} (gap score ${score}). The move: ${lead.move}.`,
      score: Math.min(100, answers * 6 + questions.length * 4 + score * 3),
      evidence: {
        runId: context.runId,
        runAt: context.runAt,
        brand: context.brand,
        competitors: names.map((name) => ({ name, answers: pages.filter((page) => page.names.includes(name)).reduce((sum, page) => sum + page.answers, 0) })),
        pages: pages.map((page) => ({ url: page.url, title: page.title, domain: page.domain, answers: page.answers })),
        questions,
      },
    };
  });
}

/** The report's placement gaps with A20's read pages: one per site, the page-level reading winning where both name a site. */
export function withPlacements(gaps: Gap[], placements: Gap[]): Gap[] {
  const key = (gap: Gap) => (gap.kind === "get_listed" ? `site:${bare(gap.fingerprint.slice(5))}` : gap.fingerprint);
  const out = [...gaps];
  for (const placement of placements) {
    const at = out.findIndex((gap) => key(gap) === key(placement));
    if (at < 0) out.push(placement);
    else out[at] = { ...placement, fingerprint: out[at].fingerprint, score: Math.max(out[at].score, placement.score) };
  }
  return out;
}

/** A search assistants ran where the site has nothing, or a page Google doesn't show for it: for the content plan. */
export type AssistantSearch = { query: string; times: number; questions: string[]; state: "page" | "none"; detail: string; page: string | null };

/**
 * The searches worth a page: run in two answers or more, a few words long,
 * not after a login or a deal, and not for the brand's own name (that is
 * the site's job already). Most searched first, five at most.
 */
export function searchesForPlan(rows: SearchQuery[], brandWords: string[]): AssistantSearch[] {
  const words = brandWords.map((word) => word.toLowerCase()).filter((word) => word.length >= 3);
  return rows
    .filter((row) => (row.state === "page" || row.state === "none") && row.times >= 2)
    .filter((row) => {
      const text = row.query.toLowerCase();
      const count = text.split(/\s+/).filter(Boolean).length;
      return count >= 2 && count <= 10 && searchWanted(text) && !words.some((word) => text.includes(word));
    })
    .sort((a, b) => b.times - a.times || (a.query < b.query ? -1 : 1))
    .slice(0, 5)
    .map((row) => ({ query: row.query, times: row.times, questions: row.questions, state: row.state as "page" | "none", detail: row.detail ?? "", page: row.page ?? null }));
}
