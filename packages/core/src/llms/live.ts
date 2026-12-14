import type { AuditFinding } from "../audit/checks.ts";
import { priceNumber } from "../audit/checks.ts";
import type { CrawledPage, CrawlResult } from "../audit/crawl.ts";
import type { AuditFetcher } from "../audit/http.ts";
import { matchKey } from "../audit/order.ts";
import { noindexOf, pricesIn } from "../audit/page.ts";
import { listablePages } from "./build.ts";
import type { AgentFiles } from "./doors.ts";
import { LLMS_MAKER_SETTINGS, llmsLinks, llmsMaker, parseLlms } from "./format.ts";
import { WORDPRESS_PLUGIN } from "./wordpress.ts";

/* ---------------------------------------------------------------
   The live llms.txt, checked against the crawl and facts.md: is there
   one, does it keep the format's rules, do its links answer, does it
   still point at the pages that matter, and do its prices agree with
   the fact base. A missing file is a suggestion, not a fault.
   --------------------------------------------------------------- */

/**
 * Kinds of page a buyer's question lands on: the file should point at the
 * best of each. Not the home page (the file's title and summary stand for
 * it) nor about and contact pages.
 */
const KEY_KINDS = ["pricing", "offer", "compare", "faq", "proof", "audience"];
const PER_KIND = 3;
const ABSENT_LIMIT = 10;
const FETCH_LIMIT = 20;

const hostOf = (url: string) => {
  try {
    return new URL(url).host.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

export type LiveLlmsOptions = {
  /** For links the crawl didn't read (at most 20 are fetched). */
  fetch?: AuditFetcher;
  /** Prices in facts.md (factPrices()). */
  factPrices?: string[];
  /** Addresses of pieces the kit published: the file should list them once they're live. */
  published?: string[];
  /** How much each page matters (Search Console's visits), to pick the pages the file should list. */
  importance?: (url: string) => number;
};

/** A file an SEO plugin makes (Yoast SEO, Rank Math) is changed in its settings, or handed to the plugin that makes it from live content. */
function makerFix(maker: string | null) {
  if (!maker) return "";
  const where = LLMS_MAKER_SETTINGS[maker];
  return ` ${maker} makes this file, so it's changed ${where ? `in ${where}` : `in ${maker}'s settings`}; or turn ${maker}'s llms.txt off and use the ${WORDPRESS_PLUGIN.name} plugin, which makes it from the site's live content with the kit's part (npx answerkit llms --send).`;
}

/** The findings on the live llms.txt: missing, malformed, dead links, out of date, prices that disagree with facts.md. */
export async function liveLlmsFindings(files: Pick<AgentFiles, "llms">, crawl: CrawlResult, options: LiveLlmsOptions = {}): Promise<AuditFinding[]> {
  const findings: AuditFinding[] = [];
  const { llms } = files;
  if (!llms.text) {
    const servesPage = llms.status === 200;
    findings.push({
      id: "llms-missing",
      severity: "low",
      scope: "site",
      title: servesPage ? "/llms.txt answers with a page, not an llms.txt." : "The site has no llms.txt.",
      why: "An llms.txt is a short map of the site in Markdown at /llms.txt: what the business is, its key pages and facts, and anything agents can connect to. Agents and developer tools look for it; few assistants read it yet, so it doesn't count towards the score. The crawler report shows who fetches it once it's there.",
      fix: "`npx answerkit llms` writes one from the crawl and facts.md, and keeps it current. Serve it as plain text at /llms.txt.",
      pages: [],
    });
    return findings;
  }

  const parsed = parseLlms(llms.text);
  const byPlugin = makerFix(llmsMaker(llms.text));
  const problems = parsed.issues.filter((issue) => issue.level === "problem");
  if (problems.length) {
    findings.push({
      id: "llms-format",
      severity: "low",
      scope: "site",
      title: "The site's llms.txt breaks the format's rules.",
      why: "Tools that read llms.txt expect a title line (# Name), then a summary, then sections of links. A file that breaks the rules may be read wrongly or not at all.",
      fix: `Correct it: ${problems.map((issue) => issue.message).join(" ")} \`npx answerkit llms\` writes one that keeps the rules.${byPlugin}`,
      pages: [],
    });
  }

  // Its links on the site itself, against what the crawl found there (the rest fetched).
  const site = crawl.pages.find((page) => page.depth === 0)?.finalUrl ?? crawl.site;
  const host = hostOf(site);
  const links = [...new Map(llmsLinks(parsed, llms.url).flatMap((link) => (link.absolute && hostOf(link.absolute) === host ? [[matchKey(link.absolute), link.absolute] as const] : []))).values()];
  const byKey = new Map<string, CrawledPage>();
  for (const page of crawl.pages) {
    byKey.set(matchKey(page.url), page);
    if (!byKey.has(matchKey(page.finalUrl))) byKey.set(matchKey(page.finalUrl), page);
  }
  const answers = new Map<string, { status: number; finalUrl: string; error?: string; page?: CrawledPage }>();
  const unknown: string[] = [];
  for (const url of links) {
    const page = byKey.get(matchKey(url));
    if (page) answers.set(url, { status: page.status, finalUrl: page.finalUrl, error: page.error, page });
    else unknown.push(url);
  }
  if (options.fetch) {
    const queue = unknown.slice(0, FETCH_LIMIT);
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let url = queue.shift(); url; url = queue.shift()) {
        const answer = await options.fetch!(url).catch((error: unknown) => ({ status: 0, finalUrl: url, error: error instanceof Error ? error.message : String(error) }));
        answers.set(url, { status: answer.status, finalUrl: answer.finalUrl || url, error: "error" in answer ? answer.error : undefined });
      }
    });
    await Promise.all(workers);
  }

  const dead: { url: string; detail: string }[] = [];
  const stale: { url: string; detail: string }[] = [];
  for (const url of links) {
    const answer = answers.get(url);
    if (!answer) continue;
    if (answer.status === 0 || answer.status >= 400) {
      dead.push({ url, detail: answer.status ? `answers ${answer.status}` : `no answer${answer.error ? ` (${answer.error.slice(0, 80)})` : ""}` });
      continue;
    }
    if (matchKey(answer.finalUrl) !== matchKey(url)) {
      stale.push({ url, detail: `moved to ${answer.finalUrl}` });
      continue;
    }
    const facts = answer.page?.facts;
    if (facts && noindexOf(facts, answer.page?.xRobotsTag)) stale.push({ url, detail: "the page is marked noindex" });
    else if (facts?.canonicals[0] && matchKey(facts.canonicals[0]) !== matchKey(answer.finalUrl)) stale.push({ url, detail: `the page names ${facts.canonicals[0]} as its own address` });
  }
  if (dead.length) {
    findings.push({
      id: "llms-dead-links",
      severity: "medium",
      scope: "pages",
      title: "Links in the site's llms.txt that don't answer.",
      why: "An assistant or agent that follows the file to these pages finds nothing, and may conclude the page (or what it offered) is gone.",
      fix: `Point each link at the page's current address, or take it out. \`npx answerkit llms\` rebuilds the file from the latest crawl.${byPlugin}`,
      pages: dead,
    });
  }

  // The pages that matter most: the best of each kind a buyer lands on, and the pieces the kit published.
  const listed = new Set(links.map(matchKey));
  const importance = options.importance ?? (() => 0);
  const linksIn = new Map(Object.entries(crawl.linkedFrom ?? {}).map(([target, from]) => [matchKey(target), from.length]));
  const listable = listablePages(crawl);
  const score = (url: string) => importance(url) * 100 + (linksIn.get(matchKey(url)) ?? 0);
  const key: { url: string; detail: string }[] = [];
  for (const kind of KEY_KINDS) {
    const best = listable.filter((item) => item.kind === kind).sort((a, b) => score(b.page.finalUrl) - score(a.page.finalUrl)).slice(0, PER_KIND);
    for (const item of best) key.push({ url: item.page.finalUrl, detail: `a key page (${kind === "offer" ? "what's sold" : kind === "faq" ? "questions and answers" : kind === "compare" ? "a comparison" : kind === "audience" ? "who it's for" : kind}), not listed` });
  }
  const livePublished = new Set(listable.map((item) => matchKey(item.page.finalUrl)));
  for (const url of options.published ?? []) if (livePublished.has(matchKey(url))) key.push({ url, detail: "published with Answerkit, not listed" });
  const seen = new Set<string>();
  const absent = key.filter((item) => {
    const id = matchKey(item.url);
    if (listed.has(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const outdated = stale.length;
  stale.push(...absent.slice(0, ABSENT_LIMIT));
  if (stale.length) {
    findings.push({
      id: "llms-stale",
      severity: "low",
      scope: "pages",
      title: outdated && absent.length ? "The site's llms.txt is out of date, and leaves out pages buyers land on." : outdated ? "The site's llms.txt points at addresses that moved or are hidden." : "The site's llms.txt leaves out pages buyers land on.",
      why: `${outdated ? "It points at addresses that moved or aren't meant to be indexed. " : ""}${absent.length ? "It leaves out pages a buyer's question lands on (prices, what's sold, comparisons, questions and answers, results, who it's for), so whatever reads the file doesn't know they're there. " : ""}A file kept for developers alone can say so in its summary; then these can be left out on purpose.`,
      fix: `List the pages as they are now. \`npx answerkit llms\` rebuilds the file from the latest crawl, and the daily run keeps it current.${byPlugin}`,
      pages: stale,
    });
  }

  // Prices the file states that facts.md doesn't.
  const onFile = new Set((options.factPrices ?? []).map(priceNumber).filter(Boolean));
  if (onFile.size) {
    const stated = pricesIn([parsed.summary ?? "", parsed.notes, ...parsed.sections.flatMap((section) => [section.summary ?? "", ...section.links.map((link) => link.note)])].join("\n"));
    const differing = stated.filter((price) => priceNumber(price) && !onFile.has(priceNumber(price)));
    if (differing.length) {
      findings.push({
        id: "llms-disagrees",
        severity: "medium",
        scope: "site",
        title: "The site's llms.txt states prices that aren't in facts.md.",
        why: "Assistants and agents that read the file repeat what it says. If it quotes an old price, buyers are told the wrong one, and the file disagrees with the site and the drafts.",
        fix: `Find which is right. Correct the file, or correct facts.md (with its source). \`npx answerkit llms\` states only what facts.md and the pages say.${byPlugin}`,
        pages: [{ url: llms.url, detail: `the file says ${differing.slice(0, 4).join(", ")}; facts.md says ${(options.factPrices ?? []).slice(0, 4).join(", ")}` }],
      });
    }
  }
  return findings;
}
