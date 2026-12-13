import type { PageKind } from "../site.ts";
import type { AuditFinding, PageStatus } from "./checks.ts";
import { pageKey, type CrawlResult } from "./crawl.ts";
import type { SearchAudit } from "./search.ts";

/**
 * The fix list in order of what is at stake: each finding becomes one
 * item per cause (the whole site; a template, when pages sharing one
 * address pattern all have the fault; or the pages left), scored by
 *
 *   what is at stake × how bad it is × how sure the check is
 *
 * What is at stake comes from Search Console when there is some: the
 * page's visits from Google in the last 28 days plus 3% of the times it
 * was shown (what a usual click rate would bring), and the times AI
 * answers cited it. A page's place in the site (its kind, depth and the
 * links to it) counts too, turned into visits at the site's own rate, so
 * a key page that has no visits because of the fault isn't put last.
 * With no search data the order comes from the site's shape alone, and
 * the report says so. A gain is never promised: only what is at stake.
 */

export type Badness = "unfindable" | "hidden" | "weakened" | "polish";
export type Effort = "pull request" | "site editor" | "developer" | "rewrite";
export const BADNESS: Record<Badness, { weight: number; words: string }> = {
  unfindable: { weight: 100, words: "can't be found" },
  hidden: { weight: 30, words: "content hidden" },
  weakened: { weight: 8, words: "weakened" },
  polish: { weight: 1, words: "polish" },
};
export const EFFORT_WORDS: Record<Effort, string> = {
  "pull request": "a file the kit can change in a pull request",
  "site editor": "text or a setting in the site's editor",
  developer: "a developer's job",
  rewrite: "a rewrite of the page's text: it goes to the content plan as a refresh",
};

/**
 * siteShare: for a site-wide finding, the share of the whole site's stake it touches.
 * pageShare: for a fault in an address that points at the page (a sitemap
 * entry, a link through a redirect) rather than in the page, the share of
 * the page's stake it touches; the page itself is still found.
 */
type Rule = { badness: Badness; effort: Effort; sure?: number; confirm?: string; siteShare?: number; pageShare?: number };
const AGAIN = "Run `npx answerkit audit` again: the item leaves this list once it's fixed, and the audit after says so under what changed.";
const INSPECT = "In Search Console, inspect the address (URL Inspection) and ask Google to index it; it should say the page is on Google within days.";

/** Each check: how bad it is, who can fix it, how sure the check is (1 unless said), how to confirm it's fixed, and the share of the stake it really touches. */
export const RULES: Record<string, Rule> = {
  "robots-error": { badness: "unfindable", effort: "developer", siteShare: 1, confirm: "Open /robots.txt in a browser: it shows plain text (or a 404), not an error." },
  "robots-missing": { badness: "weakened", effort: "pull request", siteShare: 0.05 },
  "robots-html": { badness: "weakened", effort: "developer", siteShare: 0.05 },
  "sitemap-missing": { badness: "weakened", effort: "pull request", siteShare: 0.1, confirm: "Open /sitemap.xml: it lists your pages. Submit it in Search Console's Sitemaps report." },
  "sitemap-broken": { badness: "weakened", effort: "developer", siteShare: 0.1 },
  "sitemap-undeclared": { badness: "polish", effort: "pull request", siteShare: 0.02 },
  "blocked-search-engines": { badness: "unfindable", effort: "pull request", siteShare: 1, confirm: "Search Console's robots.txt report shows Googlebot allowed; the next audit's crawlers' table says so too." },
  "blocked-ai-search": { badness: "unfindable", effort: "pull request", siteShare: 0.5, confirm: AGAIN },
  "blocked-ai-user": { badness: "hidden", effort: "pull request", siteShare: 0.3 },
  "firewall-ai": { badness: "unfindable", effort: "developer", sure: 0.8, siteShare: 0.5, confirm: "The next audit's crawlers' table says each crawler got the page." },
  "http-not-redirected": { badness: "weakened", effort: "developer", siteShare: 0.1 },
  "broken-pages": { badness: "unfindable", effort: "site editor" },
  "server-errors": { badness: "unfindable", effort: "developer", confirm: "Open each address: it shows the page, and the host's error log is quiet for it." },
  "soft-404-pages": { badness: "unfindable", effort: "site editor", sure: 0.7 },
  "soft-404-site": { badness: "weakened", effort: "developer", siteShare: 0.1, confirm: "Open a made-up address on the site: the browser's developer tools (Network) show status 404, and the page says it isn't there." },
  "slow-pages": { badness: "weakened", effort: "developer", sure: 0.7, confirm: "Open the page with the browser's developer tools (Network): the page itself arrives in under a second." },
  "heavy-pages": { badness: "polish", effort: "developer" },
  "robots-blocks-resources": { badness: "hidden", effort: "pull request", siteShare: 0.2, confirm: "Search Console's URL Inspection (Test live URL) shows the page drawn as visitors see it, with no blocked resources." },
  "broken-links-out": { badness: "polish", effort: "site editor", pageShare: 0.2 },
  "deep-key-pages": { badness: "weakened", effort: "site editor" },
  "description-duplicate": { badness: "polish", effort: "site editor" },
  "description-long": { badness: "polish", effort: "site editor" },
  "h1-multiple": { badness: "polish", effort: "site editor", sure: 0.5 },
  "images-no-alt": { badness: "polish", effort: "site editor" },
  "share-image-missing": { badness: "polish", effort: "site editor" },
  "published-hidden": { badness: "unfindable", effort: "site editor", confirm: "Open the address: it shows the piece, and the next audit no longer lists it." },
  "published-unlinked": { badness: "hidden", effort: "site editor" },
  "agent-door-unlinked": { badness: "hidden", effort: "developer", confirm: "Run `npx answerkit audit` again: the report's \"Files for AI and agents\" no longer says nothing points to it." },
  "llms-missing": { badness: "polish", effort: "pull request", siteShare: 0.02, confirm: "Open /llms.txt in a browser: it shows the file as plain text, starting with # and the business's name." },
  "llms-format": { badness: "polish", effort: "pull request", siteShare: 0.02, confirm: AGAIN },
  "llms-dead-links": { badness: "weakened", effort: "pull request", pageShare: 0.1, confirm: AGAIN },
  "llms-stale": { badness: "polish", effort: "pull request", pageShare: 0.05, confirm: AGAIN },
  "llms-disagrees": { badness: "weakened", effort: "pull request", siteShare: 0.05, confirm: AGAIN },
  "agent-door-unlisted": { badness: "hidden", effort: "developer", siteShare: 0.02, confirm: "Run `npx answerkit audit` again: the report's \"Files for AI and agents\" lists it with its address." },
  "slow-for-visitors": { badness: "weakened", effort: "developer", confirm: "PageSpeed Insights' field data (the top of its report) shows the address passing. It covers 28 days of visits, so give it a month." },
  "near-copies": { badness: "weakened", effort: "site editor", sure: 0.8 },
  "article-undated": { badness: "polish", effort: "site editor" },
  "article-old": { badness: "polish", effort: "rewrite", sure: 0.6 },
  "article-no-author": { badness: "polish", effort: "site editor", sure: 0.8 },
  "opening-preamble": { badness: "polish", effort: "rewrite", sure: 0.6 },
  "headings-not-questions": { badness: "polish", effort: "rewrite", sure: 0.5 },
  "compare-no-table": { badness: "weakened", effort: "rewrite", sure: 0.7 },
  "no-sources": { badness: "polish", effort: "rewrite", sure: 0.6 },
  "unlinked-mentions": { badness: "polish", effort: "site editor", sure: 0.6 },
  "price-differs": { badness: "weakened", effort: "rewrite", sure: 0.7, confirm: "Open the pricing page beside facts.md: they state the same prices, and the next audit no longer lists this." },
  "competing-pages": { badness: "weakened", effort: "site editor", sure: 0.6, confirm: "Search Console's Performance report, filtered to each search, shows one of your pages taking most of its showings within a few weeks." },
  "breadcrumbs-missing": { badness: "polish", effort: "developer" },
  "faq-markup-missing": { badness: "polish", effort: "developer", sure: 0.8 },
  "structured-data-recommended": { badness: "polish", effort: "developer" },
  "redirect-chains": { badness: "weakened", effort: "developer", pageShare: 0.3 },
  "links-to-redirects": { badness: "polish", effort: "site editor", pageShare: 0.1 },
  "noindex-key-pages": { badness: "unfindable", effort: "site editor", confirm: INSPECT },
  "noindex-in-sitemap": { badness: "unfindable", effort: "site editor", sure: 0.8, confirm: INSPECT },
  "canonical-other-site": { badness: "unfindable", effort: "developer", confirm: INSPECT },
  "canonical-multiple": { badness: "hidden", effort: "developer" },
  "canonical-broken": { badness: "hidden", effort: "developer" },
  "canonical-in-sitemap": { badness: "polish", effort: "pull request", pageShare: 0.1 },
  "title-missing": { badness: "weakened", effort: "site editor" },
  "title-duplicate": { badness: "weakened", effort: "site editor" },
  "title-long": { badness: "polish", effort: "site editor" },
  "description-missing": { badness: "weakened", effort: "site editor", sure: 0.9 },
  "h1-missing": { badness: "weakened", effort: "site editor" },
  "needs-javascript": { badness: "hidden", effort: "developer", sure: 0.8 },
  "thin-pages": { badness: "weakened", effort: "rewrite", sure: 0.6 },
  "missing-price": { badness: "weakened", effort: "rewrite", sure: 0.6 },
  "orphan-pages": { badness: "hidden", effort: "site editor", sure: 0.7 },
  "not-in-sitemap": { badness: "polish", effort: "pull request", sure: 0.8, pageShare: 0.2 },
  "sitemap-bad-urls": { badness: "weakened", effort: "pull request", pageShare: 0.1 },
  "lang-missing": { badness: "polish", effort: "developer", siteShare: 0.05 },
  hreflang: { badness: "weakened", effort: "developer" },
  "structured-data-invalid": { badness: "weakened", effort: "developer" },
  "structured-data-mismatch": { badness: "weakened", effort: "developer" },
  "structured-data-incomplete": { badness: "polish", effort: "developer" },
  "structured-data-none": { badness: "polish", effort: "pull request", sure: 0.8, siteShare: 0.1 },
  "not-indexed": { badness: "unfindable", effort: "site editor", confirm: INSPECT },
  "google-chose-other-canonical": { badness: "hidden", effort: "developer", sure: 0.8 },
  "losing-clicks": { badness: "weakened", effort: "site editor", sure: 0.7, confirm: "Search Console's Performance report, filtered to the page, shows clicks recovering over the next weeks." },
  "shown-not-clicked": { badness: "polish", effort: "site editor", sure: 0.7, siteShare: 0.05, confirm: "Search Console's Performance report shows a higher click rate for those searches in a month." },
};
const BY_SEVERITY: Record<string, Badness> = { critical: "unfindable", high: "hidden", medium: "weakened", low: "polish" };
const ruleFor = (finding: AuditFinding): Rule => RULES[finding.id] ?? { badness: BY_SEVERITY[finding.severity] ?? "weakened", effort: "developer" };

/** A page's weight by its kind, before depth and links. */
const KIND_POINTS: Record<PageKind, number> = { home: 100, pricing: 60, offer: 50, compare: 40, about: 30, proof: 30, faq: 25, audience: 25, contact: 15, blog: 10, other: 10 };
/** A template: at least this many pages sharing an address pattern, and most of the crawled pages that share it. */
const TEMPLATE_PAGES = 5;
const TEMPLATE_SHARE = 0.6;
const SHOWN_RATE = 0.03;

export type PageSearch = { clicks: number; impressions: number };

/** One form for matching addresses across the crawl and Search Console: host without www, path without its trailing slash. */
export function matchKey(url: string) {
  try {
    const parsed = new URL(pageKey(url));
    return `${parsed.host.toLowerCase().replace(/^www\./, "")}${parsed.pathname.replace(/\/+$/, "") || "/"}${parsed.search}`;
  } catch {
    return url;
  }
}

/** The address pattern a page shares with others like it: "/blog/*" for /blog/anything. Null for top-level pages. */
export function templateOf(url: string) {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    return parts.length >= 2 ? `/${parts[0]}/*` : null;
  } catch {
    return null;
  }
}

export type OrderedItem = {
  id: string;
  finding: string;
  scope: "site" | "template" | "pages";
  /** For a template: its address pattern, such as /blog/*. */
  template: string | null;
  title: string;
  why: string;
  fix: string;
  confirm: string;
  badness: Badness;
  effort: Effort;
  sure: number;
  pages: { url: string; detail?: string }[];
  stake: {
    pages: number;
    clicks: number | null;
    impressions: number | null;
    cited: number | null;
    /** The stake, in visits a month (or the site's shape points, with no search data). */
    points: number;
    /** In words, with the numbers: "these 3 pages were shown 4,200 times ...". */
    text: string;
  };
  score: number;
};

export type AuditOrder = {
  basis: "search" | "site";
  /** How the list is ordered, in a sentence or two. */
  explanation: string;
  items: OrderedItem[];
};

export type OrderInputs = {
  findings: AuditFinding[];
  pages: PageStatus[];
  crawl: Pick<CrawlResult, "pages" | "linkedFrom" | "site">;
  search: SearchAudit | null;
  /** Times the latest AI visibility check's answers cited each page (by matchKey). */
  cited?: Map<string, number> | null;
};

const number = (value: number) => Math.round(value).toLocaleString("en-US");
const plural = (count: number, one: string, many = `${one}s`) => `${number(count)} ${count === 1 ? one : many}`;

export function orderFindings(inputs: OrderInputs): AuditOrder {
  const { findings, crawl, search } = inputs;
  const kindOf = new Map(inputs.pages.map((page) => [page.url, page.kind]));
  const crawled = new Map(crawl.pages.map((page) => [page.url, page]));
  const searchByPage = new Map<string, PageSearch>();
  for (const row of search?.pages ?? []) searchByPage.set(matchKey(row.url), { clicks: row.clicks, impressions: row.impressions });
  const cited = inputs.cited ?? new Map<string, number>();
  const hasSearch = Boolean(search && search.pages.length);

  // The site's shape: kind, depth and links in.
  const shapeOf = (url: string) => {
    const page = crawled.get(url);
    const kind = kindOf.get(url) ?? (page?.depth === 0 ? "home" : "other");
    const depth = page?.depth ?? 3;
    const links = (crawl.linkedFrom[page?.finalUrl ?? url] ?? crawl.linkedFrom[url] ?? []).filter((source) => source !== url).length;
    return KIND_POINTS[kind] * (depth <= 1 ? 1 : depth === 2 ? 0.8 : 0.6) + Math.min(links, 20);
  };
  const searchOf = (url: string) => searchByPage.get(matchKey(url)) ?? searchByPage.get(matchKey(crawled.get(url)?.finalUrl ?? url)) ?? null;
  const citedOf = (url: string) => cited.get(matchKey(url)) ?? 0;

  // Visits a month that one shape point is worth on this site (search data only).
  const htmlPages = inputs.pages.filter((page) => page.status === 200 && page.words !== null);
  let rate = 0;
  if (hasSearch) {
    let visits = 0;
    let shape = 0;
    for (const page of htmlPages) {
      const data = searchOf(page.url);
      if (!data) continue;
      visits += data.clicks + data.impressions * SHOWN_RATE;
      shape += shapeOf(page.url);
    }
    rate = shape ? visits / shape : 0;
  }
  const stakeOf = (url: string) => {
    const data = searchOf(url);
    const fromSearch = data ? data.clicks + data.impressions * SHOWN_RATE : 0;
    const fromAi = citedOf(url) * 2;
    return hasSearch ? Math.max(fromSearch, shapeOf(url) * rate) + fromAi : shapeOf(url) + fromAi * 5;
  };
  const allStake = htmlPages.reduce((sum, page) => sum + stakeOf(page.url), 0);

  const describe = (urls: string[], whole: boolean) => {
    let clicks = 0;
    let impressions = 0;
    let shown = 0;
    let citations = 0;
    for (const url of urls) {
      const data = searchOf(url);
      if (data) {
        clicks += data.clicks;
        impressions += data.impressions;
        if (data.impressions) shown++;
      }
      citations += citedOf(url);
    }
    const kinds = urls.map((url) => kindOf.get(url) ?? "other");
    const named = (["home", "pricing", "offer", "compare", "about"] as PageKind[]).filter((kind) => kinds.includes(kind)).map((kind) => (kind === "offer" ? "service" : kind));
    const one = !whole && urls.length === 1;
    const subject = whole
      ? `The site's ${plural(urls.length, "page")}`
      : one
        ? named.length
          ? `The ${named[0]} page`
          : "This page"
        : `These ${number(urls.length)} pages${named.length ? ` (with the ${named.join(", ")} ${named.length === 1 ? "page" : "pages"})` : ""}`;
    const parts: string[] = [];
    if (hasSearch) {
      parts.push(impressions ? `${one ? "was" : "were"} shown ${plural(impressions, "time")} in Google Search and visited ${plural(clicks, "time")} in the last 28 days` : `${one ? "wasn't" : "weren't"} shown in Google Search in the last 28 days`);
    } else {
      // The pages linking to them, each page's links to itself left out (for a group, its own pages count: they may be most of the site).
      const links = new Set(urls.flatMap((url) => {
        const target = crawled.get(url)?.finalUrl ?? url;
        return (crawl.linkedFrom[target] ?? []).filter((source) => source !== target && source !== url);
      })).size;
      if (one) parts.push(links ? `is linked from ${plural(links, "other page")}` : "isn't linked from other pages");
      else parts.push(links ? `are linked from ${plural(links, "page")} on the site` : "aren't linked from any page");
    }
    if (citations) parts.push(`cited ${plural(citations, "time")} by AI answers in the last check`);
    const text = `${subject} ${parts.join(", and ")}.`;
    return { clicks: hasSearch ? clicks : null, impressions: hasSearch ? impressions : null, cited: cited.size ? citations : null, text, shown };
  };

  const items: OrderedItem[] = [];
  const add = (finding: AuditFinding, scope: OrderedItem["scope"], template: string | null, pages: { url: string; detail?: string }[]) => {
    const rule = ruleFor(finding);
    const sure = rule.sure ?? 1;
    const whole = scope === "site";
    const urls = whole ? htmlPages.map((page) => page.url) : pages.map((page) => page.url).filter((url) => crawled.has(url) || searchOf(url));
    const points = whole ? allStake * (rule.siteShare ?? 0.25) : urls.reduce((sum, url) => sum + stakeOf(url), 0) * (rule.pageShare ?? 1);
    const words = describe(urls, whole);
    const suffix = id(finding, scope, template);
    items.push({
      id: suffix,
      finding: finding.id,
      scope,
      template,
      title: scope === "template" ? `${finding.title} All ${plural(pages.length, "page")} under ${template!.replace("*", "")} share a template: fix it there once.` : finding.title,
      why: finding.why,
      fix: finding.fix,
      confirm: rule.confirm ?? AGAIN,
      badness: rule.badness,
      effort: rule.effort,
      sure,
      pages,
      stake: { pages: whole ? htmlPages.length : urls.length, clicks: words.clicks, impressions: words.impressions, cited: words.cited, points: Math.round(points * 10) / 10, text: words.text },
      score: Math.round(points * BADNESS[rule.badness].weight * sure * 10) / 10,
    });
  };
  const id = (finding: AuditFinding, scope: OrderedItem["scope"], template: string | null) => (scope === "site" ? finding.id : scope === "template" ? `${finding.id}:template:${template}` : `${finding.id}:pages`);

  // How many crawled HTML pages share each pattern.
  const sharing = new Map<string, number>();
  for (const page of htmlPages) {
    const pattern = templateOf(page.url);
    if (pattern) sharing.set(pattern, (sharing.get(pattern) ?? 0) + 1);
  }
  for (const finding of findings) {
    const pages = finding.pages ?? [];
    // Site-wide, or about files rather than pages (a sitemap that can't be read): the whole site's stake.
    if (finding.scope === "site" || !pages.length || pages.some((page) => !/^https?:\/\//.test(page.url)) || !pages.some((page) => crawled.has(page.url) || searchOf(page.url))) {
      add(finding, "site", null, pages);
      continue;
    }
    const groups = new Map<string, typeof pages>();
    for (const page of pages) {
      const pattern = templateOf(page.url);
      if (!pattern) continue;
      groups.set(pattern, [...(groups.get(pattern) ?? []), page]);
    }
    const inTemplates = new Set<string>();
    for (const [pattern, members] of groups) {
      if (members.length >= TEMPLATE_PAGES && members.length >= (sharing.get(pattern) ?? 0) * TEMPLATE_SHARE) {
        add(finding, "template", pattern, members);
        for (const member of members) inTemplates.add(member.url);
      }
    }
    const rest = pages.filter((page) => !inTemplates.has(page.url));
    if (rest.length) add(finding, "pages", null, [...rest].sort((a, b) => stakeOf(b.url) - stakeOf(a.url)));
  }
  items.sort((a, b) => b.score - a.score || BADNESS[b.badness].weight - BADNESS[a.badness].weight || a.id.localeCompare(b.id));

  const noVisits = Boolean(search) && !hasSearch;
  const explanation = hasSearch
    ? `Ordered by what is at stake: each page's visits from Google in the last 28 days and the times it was shown (Search Console), with its place in the site (its kind, depth and the links to it) counted at the site's own rate, so a page hidden by a fault isn't put last${cited.size ? ", and the times AI answers cited it" : ""}; then by how bad the fault is (can't be found, content hidden, weakened, polish) and how sure the check is.`
    : `Ordered by each page's place in the site, as ${noVisits ? "Search Console has no visits or showings for the site in the last 28 days" : "there is no search data"}: its kind (home, pricing, services and other key pages first), how deep it is and how many pages link to it${cited.size ? ", and the times AI answers cited it" : ""}; then by how bad the fault is (can't be found, content hidden, weakened, polish) and how sure the check is.${noVisits ? "" : " With Search Console connected (search_console in answerkit.yaml), the order would follow real visits from Google."}`;
  return { basis: hasSearch ? "search" : "site", explanation, items };
}

/** For the next crawl, from an audit's search data: pages Google showed more are fetched sooner when the site is over the limit. */
export function importanceFrom(search: Pick<SearchAudit, "pages"> | null | undefined): ((url: string) => number) | undefined {
  if (!search?.pages?.length) return undefined;
  const points = new Map(search.pages.map((page) => [matchKey(page.url), page.clicks + page.impressions * SHOWN_RATE]));
  return (url) => Math.min(points.get(matchKey(url)) ?? 0, 1000);
}

/**
 * Times the answers of the latest AI visibility check in the workspace
 * cited each of the site's pages (by matchKey); empty with no check.
 */
export async function aiCitations(workspace: string, site: string): Promise<Map<string, number>> {
  const { FileCheckStore } = await import("../tracking/file-store.ts");
  const store = new FileCheckStore(workspace);
  const counts = new Map<string, number>();
  const host = (url: string) => {
    try {
      return new URL(url).host.toLowerCase().replace(/^www\./, "");
    } catch {
      return "";
    }
  };
  const own = host(site);
  for (const id of (await store.listChecks()).reverse()) {
    const records = await store.records(id).catch(() => null);
    if (!records?.answers.length) continue;
    for (const answer of records.answers) {
      for (const citation of answer.citations ?? []) {
        if (host(citation.url) !== own) continue;
        const key = matchKey(citation.url);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    break;
  }
  return counts;
}
