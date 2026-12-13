import { classify, type PageKind } from "../site.ts";
import { pageKey, subjectOf, type CrawledPage, type CrawlResult } from "./crawl.ts";
import { noindexOf, pricesIn } from "./page.ts";
import { CRAWLERS, decidingRule, isAllowed, type CrawlerKind } from "./robots.ts";
import { checkStructuredData } from "./structured-data.ts";

/**
 * Turns a crawl into what to fix: one finding per problem, with every
 * address it affects, why it matters and the exact change. Findings are
 * facts about the site as fetched; nothing here guesses at rankings.
 */

export type Severity = "critical" | "high" | "medium" | "low";
export const SEVERITIES: Severity[] = ["critical", "high", "medium", "low"];

export const NEEDS_JAVASCRIPT = "needs-javascript";
/** The finding for pages drawn by JavaScript: made by the checks from the HTML, and by the browser sample when a browser shows far more. */
export const NEEDS_JAVASCRIPT_TEXT = {
  title: "Pages show their content only after JavaScript runs.",
  why: "The HTML these pages send holds little or none of their text. Most AI crawlers don't run JavaScript, so they miss what these pages say, and Google indexes them later and less reliably.",
  fix: "Render the content on the server (server-side rendering or static generation in your framework), so the text is in the HTML.",
};

export type AuditFinding = {
  id: string;
  severity: Severity;
  /** "site": one problem for the whole site; "pages": a problem on the pages listed. */
  scope: "site" | "pages";
  title: string;
  why: string;
  fix: string;
  /** Affected addresses, each with what is wrong there. Empty for site-wide findings. */
  pages: { url: string; detail?: string }[];
};

export type CrawlerAccess = {
  token: string;
  name: string;
  kind: CrawlerKind;
  owner: string;
  /** By robots.txt: may it read the home page, and which key pages may it not read. */
  robots: "allowed" | "blocked" | "partly blocked" | "no rules";
  rule: string | null;
  blockedPages: string[];
  /** The home page fetched with this crawler's user agent. */
  live: "ok" | "refused" | "not checked";
  liveStatus: number | null;
};

export type PageStatus = {
  url: string;
  kind: PageKind;
  status: number;
  words: number | null;
  inSitemap: boolean;
  labels: string[];
  ready: boolean;
};

export type AuditChecks = {
  findings: AuditFinding[];
  crawlers: CrawlerAccess[];
  pages: PageStatus[];
  notes: string[];
};

const KEY_KINDS: PageKind[] = ["home", "about", "pricing", "offer", "compare", "faq", "proof", "audience"];
const PRICE = /([$€£¥₹₩₺₦₱]|\b(usd|eur|gbp|aed|sar|inr|cad|aud|chf|jpy|sek|nok|dkk|egp|qar|kwd|bhd|omr)\b)\s?\d|\d[\d,.]*\s?([$€£]|\b(usd|eur|gbp|aed|sar|inr|cad|aud|dollars?|euros?|pounds?|dirhams?|riyals?)\b)|\bfree\b|\/\s?(mo|month|yr|year)\b|per (month|year|user|seat)|\bcustom pricing\b|\bcontact (us|sales) for (a )?(quote|pricing)\b/i;
const LANG_CODE = /^([a-z]{2,3}(-[a-z0-9]{2,8})*|x-default)$/i;
/** A title or main heading that says the page isn't there. */
const NOT_FOUND = /\b404\b|\bpage not found\b|\bnot found\b|\bpage (?:does not|doesn't|could not|couldn't|can't|cannot) (?:exist|be found)\b|\bno longer (?:exists|available)\b|\bnothing (?:was )?found\b/i;
const SLOW_MS = 2000;
const HEAVY_BYTES = 1_000_000;
const MAX_CLICKS = 3;
const MAX_DESCRIPTION = 160;
const NEAR_COPY_BITS = 8;
const OLD_DAYS = 730;
/** An article: under a blog-like folder, or marked up as one. */
const ARTICLE_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:blog|news|articles?|guides?|insights|resources|posts?|learn|journal|stories)\/[^/]+/i;
const ARTICLE_TYPE = /"@type"\s*:\s*(?:\[[^\]]*)?"(?:Article|BlogPosting|NewsArticle|TechArticle)"/;
const isArticle = (page: CrawledPage, pathname: string) => ARTICLE_PATH.test(pathname) || (page.facts?.jsonLd ?? []).some((block) => ARTICLE_TYPE.test(block.raw));
/** An opening that warms up instead of answering. */
const PREAMBLE = /^(?:welcome to\b|in today's\b|in this (?:article|post|guide|blog)\b|are you (?:looking|wondering|struggling|tired)\b|have you ever\b|imagine\b|when it comes to\b|it's no secret\b|let's (?:face it|dive in)\b|if you're like most\b|look no further\b)/i;
const QUESTION = /\?\s*$|^(?:how|what|why|when|where|which|who|can|does|do|is|are|should|will)\b/i;
const bitsApart = (value: number) => {
  let count = 0;
  for (let rest = value >>> 0; rest; rest &= rest - 1) count++;
  return count;
};
const sameHost = (a: string, b: string) => {
  try {
    return new URL(a).host.replace(/^www\./, "") === new URL(b).host.replace(/^www\./, "");
  } catch {
    return false;
  }
};
/** A price as a whole number: "$29.99" → "29", "1.299,00 €" → "1299". */
export const priceNumber = (price: string) => price.replace(/[.,]\d{1,2}(?!\d)(?=\D*$)/, "").replace(/\D/g, "").replace(/^0+(?=\d)/, "");

const path = (url: string) => {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}` || "/";
  } catch {
    return url;
  }
};
/** An address as the report shows it: the path on the site's own host; with the host when it's another (useforeword.com/ against www.useforeword.com/). */
const shownOn = (host: string) => (url: string) => {
  try {
    const parsed = new URL(url);
    return parsed.host === host ? path(url) : `${parsed.host}${path(url)}`;
  } catch {
    return url;
  }
};

/** What the checks can compare the site with: prices in the fact base (facts.md), as written there. */
export type CheckContext = { factPrices?: string[]; published?: string[] };

/** The prices stated in the fact base's sourced facts. */
export function factPrices(facts: { text: string; status: string }[]): string[] {
  return [...new Set(facts.filter((fact) => fact.status === "sourced").flatMap((fact) => pricesIn(fact.text)))];
}

export function runChecks(crawl: CrawlResult, context: CheckContext = {}): AuditChecks {
  const findings: AuditFinding[] = [];
  const notes: string[] = [];
  // Findings about robots.txt, sitemaps, crawler access and https concern the whole site.
  const shown = shownOn((() => {
    try {
      return new URL(crawl.pages.find((page) => page.depth === 0)?.finalUrl ?? crawl.site).host;
    } catch {
      return "";
    }
  })());
  const SITE_WIDE = /^(robots-|sitemap-missing|sitemap-undeclared|blocked-|firewall-|http-|soft-404-site)/;
  const add = (finding: Omit<AuditFinding, "scope">) => findings.push({ ...finding, scope: SITE_WIDE.test(finding.id) ? "site" : "pages" });

  const byUrl = new Map<string, CrawledPage>();
  for (const page of crawl.pages) {
    byUrl.set(page.url, page);
    if (!byUrl.has(page.finalUrl)) byUrl.set(page.finalUrl, page);
  }
  const sitemapSet = new Set(crawl.sitemapPages);
  const home = crawl.pages.find((page) => page.depth === 0);
  const languages = { main: crawl.pages[0]?.facts?.lang?.split("-")[0] ?? null, others: [] as string[] };
  const kindOf = (page: CrawledPage) => (page.depth === 0 ? "home" : classify(page.finalUrl, languages));
  // Local audits compare addresses by path: canonicals there name the live domain.
  const sameAddress = (a: string, b: string) => (crawl.local ? path(a) === path(b) : pageKey(a) === pageKey(b));
  const html = crawl.pages.filter((page) => page.facts && page.status === 200);
  const noindex = (page: CrawledPage) => Boolean(page.facts && noindexOf(page.facts, page.xRobotsTag));
  const canonicalElsewhere = (page: CrawledPage) => {
    const canonical = page.facts?.canonicals[0];
    if (!canonical || sameAddress(canonical, page.finalUrl)) return null;
    const target = byUrl.get(pageKey(canonical));
    if (target && sameAddress(target.finalUrl, page.finalUrl)) return null;
    return canonical;
  };
  const indexable = (page: CrawledPage) => page.status === 200 && Boolean(page.facts) && !noindex(page) && !canonicalElsewhere(page);
  const keyPages = html.filter((page) => KEY_KINDS.includes(kindOf(page)));
  const list = (pages: CrawledPage[], detail?: (page: CrawledPage) => string | undefined) =>
    pages.map((page) => ({ url: page.url, ...(detail?.(page) ? { detail: detail(page) } : {}) }));
  const linkedBy = (url: string) => (crawl.linkedFrom[url] ?? []).filter((source) => source !== url);

  /* ---------- robots.txt and sitemaps ---------- */

  const robots = crawl.robots;
  const sitemapAddress = `${crawl.site}sitemap.xml`;
  if (robots.state === "missing") {
    add({
      id: "robots-missing",
      severity: "medium",
      title: "There's no robots.txt file.",
      why: "Crawlers then assume they may read everything, which works, but robots.txt is where search engines and AI crawlers look first for your sitemap and your rules.",
      fix: `Publish /robots.txt with:\n\nUser-agent: *\nAllow: /\n\nSitemap: ${sitemapAddress}`,
      pages: [],
    });
  } else if (robots.state === "error") {
    add({
      id: "robots-error",
      severity: "critical",
      title: `robots.txt answers with an error (${robots.status || robots.error || "no answer"}).`,
      why: "Google treats a robots.txt that fails with a server error as 'keep out' and stops crawling the whole site until it works again.",
      fix: "Make /robots.txt return 200 with plain text (or 404 if you want no rules). Check the server or CDN rule that is failing for that address.",
      pages: [],
    });
  } else if (robots.state === "html") {
    add({
      id: "robots-html",
      severity: "medium",
      title: "robots.txt returns a web page instead of a text file.",
      why: "Crawlers find no rules and no sitemap in it. This usually means the site sends every unknown address to the home page.",
      fix: `Serve a plain-text /robots.txt, for example:\n\nUser-agent: *\nAllow: /\n\nSitemap: ${sitemapAddress}`,
      pages: [],
    });
  }

  const readable = crawl.sitemaps.filter((file) => file.kind === "urlset" || file.kind === "index");
  const broken = crawl.sitemaps.filter((file) => file.kind === "unreachable" || file.kind === "invalid");
  const declared = robots.state === "present" && robots.robots.sitemaps.length > 0;
  if (!readable.length && !crawl.sitemaps.some((file) => file.kind === "compressed")) {
    add({
      id: "sitemap-missing",
      severity: "high",
      title: declared ? "The sitemap robots.txt names can't be read." : "There's no sitemap.",
      why: "A sitemap lists every page you want found, so search engines and AI crawlers don't have to discover them through links, and learn when pages change.",
      fix: declared
        ? `Fix the sitemap address in robots.txt, or make it return sitemap XML: ${broken.map((file) => `${file.url} (${file.error ?? file.status})`).join(", ")}.`
        : `Publish /sitemap.xml listing every page you want found (most site builders and frameworks can generate it), and add "Sitemap: ${sitemapAddress}" to robots.txt.`,
      pages: [],
    });
  } else {
    if (broken.length) {
      add({
        id: "sitemap-broken",
        severity: "medium",
        title: "Part of the sitemap can't be read.",
        why: "Pages listed only in the unreadable part aren't found through the sitemap.",
        fix: "Make each sitemap file return sitemap XML with status 200, or remove it from the index and robots.txt.",
        pages: broken.map((file) => ({ url: file.url, detail: file.error ?? `status ${file.status}` })),
      });
    }
    if (!declared && robots.state === "present") {
      add({
        id: "sitemap-undeclared",
        severity: "low",
        title: "robots.txt doesn't say where the sitemap is.",
        why: "Crawlers that don't guess /sitemap.xml won't find it.",
        fix: `Add this line to robots.txt: Sitemap: ${readable[0].url}`,
        pages: [],
      });
    }
  }

  /* ---------- Can crawlers read the site? ---------- */

  const crawlers: CrawlerAccess[] = CRAWLERS.map((crawler) => {
    const probe = crawl.probes.crawlers.find((item) => item.token === crawler.token);
    let state: CrawlerAccess["robots"] = "no rules";
    let rule: string | null = null;
    let blockedPages: string[] = [];
    if (robots.state === "present") {
      const homeAllowed = isAllowed(robots.robots, crawler.token, "/");
      const decided = decidingRule(robots.robots, crawler.token, "/");
      blockedPages = keyPages.filter((page) => !isAllowed(robots.robots, crawler.token, path(page.finalUrl))).map((page) => page.url);
      state = !homeAllowed ? "blocked" : blockedPages.length ? "partly blocked" : "allowed";
      if (decided && !decided.allow) rule = `Disallow: ${decided.pattern}`;
      else if (blockedPages.length) {
        const first = decidingRule(robots.robots, crawler.token, path(byUrl.get(blockedPages[0])?.finalUrl ?? blockedPages[0]));
        rule = first ? `Disallow: ${first.pattern}` : null;
      }
    }
    const refused =
      probe && crawl.probes.browser.status === 200 && !crawl.probes.browser.challenge && (probe.challenge || probe.status === 0 || probe.status >= 400);
    return {
      token: crawler.token,
      name: crawler.name,
      kind: crawler.kind,
      owner: crawler.owner,
      robots: state,
      rule,
      blockedPages,
      live: !probe ? "not checked" : refused ? "refused" : "ok",
      liveStatus: probe?.status ?? null,
    };
  });

  const blockedBy = (kind: CrawlerKind, tokens?: string[]) =>
    crawlers.filter((item) => item.kind === kind && (!tokens || tokens.includes(item.token)) && (item.robots === "blocked" || item.robots === "partly blocked"));
  const describe = (items: CrawlerAccess[]) =>
    items.map((item) => `${item.token} (${item.name}): ${item.robots === "blocked" ? "the whole site" : `${item.blockedPages.length} key page(s)`}${item.rule ? `, by "${item.rule}"` : ""}`);
  const robotsFix = (items: CrawlerAccess[]) =>
    `In robots.txt, remove the Disallow rules that apply to ${items.map((item) => item.token).join(", ")} (or add "Allow: /" under "User-agent: ${items[0].token}"). Keep private areas such as /admin disallowed.`;

  const searchEngines = blockedBy("search", ["Googlebot", "Bingbot"]);
  if (searchEngines.length) {
    add({
      id: "blocked-search-engines",
      severity: "critical",
      title: `robots.txt keeps ${searchEngines.map((item) => item.owner).join(" and ")} out of ${searchEngines.some((item) => item.robots === "blocked") ? "the site" : "key pages"}.`,
      why: "Pages a search engine may not read can't rank, and Bing also feeds Copilot and other assistants.",
      fix: robotsFix(searchEngines),
      pages: describe(searchEngines).map((detail) => ({ url: `${crawl.site}robots.txt`, detail })),
    });
  }
  const aiSearch = blockedBy("search", ["OAI-SearchBot", "PerplexityBot", "Claude-SearchBot"]);
  if (aiSearch.length) {
    add({
      id: "blocked-ai-search",
      severity: "critical",
      title: `robots.txt keeps AI search crawlers out: ${aiSearch.map((item) => item.name).join(", ")}.`,
      why: "These crawlers build the indexes ChatGPT, Perplexity and Claude search when they answer; a page they may not read can't be cited in an answer.",
      fix: robotsFix(aiSearch),
      pages: describe(aiSearch).map((detail) => ({ url: `${crawl.site}robots.txt`, detail })),
    });
  }
  const userFetchers = blockedBy("user");
  if (userFetchers.length) {
    add({
      id: "blocked-ai-user",
      severity: "high",
      title: `robots.txt stops assistants reading your pages when a person asks them to: ${userFetchers.map((item) => item.token).join(", ")}.`,
      why: "When someone pastes your address into ChatGPT or Claude, or asks about your page, the assistant fetches it with these agents.",
      fix: robotsFix(userFetchers),
      pages: describe(userFetchers).map((detail) => ({ url: `${crawl.site}robots.txt`, detail })),
    });
  }
  const training = crawlers.filter((item) => item.kind === "training" && item.robots !== "allowed" && item.robots !== "no rules");
  if (training.length) notes.push(`Training crawlers kept out by robots.txt (your choice; it doesn't affect search or answers): ${training.map((item) => item.token).join(", ")}.`);

  const refusedAi = crawlers.filter((item) => item.live === "refused" && item.kind !== "training" && item.token !== "Googlebot" && item.token !== "Bingbot");
  if (refusedAi.length) {
    add({
      id: "firewall-ai",
      severity: "high",
      title: `The site refused requests that identify as AI crawlers: ${refusedAi.map((item) => item.token).join(", ")}.`,
      why: "A browser got the home page, but these got a block or a challenge page. If your firewall or CDN treats the real crawlers the same way, those assistants can't read or cite you. Some CDNs block AI crawlers by default.",
      fix: "In your CDN or firewall (for example Cloudflare's bot settings), allow the AI search and assistant crawlers you want: OAI-SearchBot, ChatGPT-User, PerplexityBot, Perplexity-User, Claude-SearchBot, Claude-User. Blocking training crawlers is your choice.",
      pages: refusedAi.map((item) => ({ url: crawl.site, detail: `${item.token}: ${item.liveStatus ? `status ${item.liveStatus}` : "no answer"}` })),
    });
  }
  const refusedSearch = crawlers.filter((item) => item.live === "refused" && (item.token === "Googlebot" || item.token === "Bingbot"));
  if (refusedSearch.length) {
    notes.push(
      `Requests that claimed to be ${refusedSearch.map((item) => item.token).join(" and ")} were refused. That's normal when a CDN checks such requests really come from Google or Microsoft; check Search Console's crawl stats to be sure the real crawler gets through.`,
    );
  }
  const refusedTraining = crawlers.filter((item) => item.live === "refused" && item.kind === "training");
  if (refusedTraining.length) notes.push(`Requests that identify as training crawlers were refused: ${refusedTraining.map((item) => item.token).join(", ")} (your choice).`);
  if (crawl.probes.browser.status !== 200 || crawl.probes.browser.challenge) {
    notes.push(`The home page answered a browser with ${crawl.probes.browser.challenge ? "a challenge page" : `status ${crawl.probes.browser.status}`}, so crawler access couldn't be compared live.`);
  }

  // Only when http:// serves something itself: an http address that doesn't answer at all is left alone.
  if (crawl.httpRedirect && crawl.httpRedirect.status > 0 && crawl.httpRedirect.status < 400 && !(crawl.httpRedirect.to ?? "").startsWith("https://")) {
    add({
      id: "http-not-redirected",
      severity: "medium",
      title: "http:// doesn't redirect to https://.",
      why: "The same pages at two addresses split links and signals, and visitors on http:// aren't protected.",
      fix: "Redirect every http:// address to its https:// version with a permanent (301) redirect.",
      pages: [{ url: crawl.site.replace(/^https:/, "http:"), detail: crawl.httpRedirect.status ? `status ${crawl.httpRedirect.status}` : "no answer" }],
    });
  }

  if (robots.state === "present") {
    const blockedFiles = new Map<string, { rule: string; pages: number }>();
    for (const page of html) {
      for (const resource of page.facts!.resources ?? []) {
        if (isAllowed(robots.robots, "Googlebot", resource)) continue;
        const rule = decidingRule(robots.robots, "Googlebot", resource);
        const entry = blockedFiles.get(resource) ?? { rule: rule ? `Disallow: ${rule.pattern}` : "disallowed", pages: 0 };
        entry.pages++;
        blockedFiles.set(resource, entry);
      }
    }
    if (blockedFiles.size) {
      const origin = new URL(home?.finalUrl ?? crawl.site).origin;
      add({
        id: "robots-blocks-resources",
        severity: "medium",
        title: "robots.txt blocks scripts or stylesheets Google needs to draw the pages.",
        why: "Google draws each page with its scripts and stylesheets; with them blocked it may see a broken or empty page and judge the page by that.",
        fix: "Let Googlebot fetch these files: remove the Disallow lines that cover them, or add Allow lines for them.",
        pages: [...blockedFiles.entries()]
          .sort((a, b) => b[1].pages - a[1].pages)
          .slice(0, 20)
          .map(([resource, entry]) => ({ url: `${origin}${resource}`, detail: `${entry.rule}; used by ${entry.pages} page${entry.pages === 1 ? "" : "s"}` })),
      });
    }
  }

  /* ---------- Pages ---------- */

  const whereBroken = (page: CrawledPage) => {
    const sources = linkedBy(page.url);
    return `${page.status ? `status ${page.status}` : (page.error ?? "no answer")}${sources.length ? `; linked from ${sources.slice(0, 3).map(path).join(", ")}${sources.length > 3 ? ` and ${sources.length - 3} more` : ""}` : ""}${page.inSitemap ? "; in the sitemap" : ""}`;
  };
  const serverErrors = crawl.pages.filter((page) => page.status === 0 || page.status >= 500);
  if (serverErrors.length) {
    add({
      id: "server-errors",
      severity: "high",
      title: `${serverErrors.length} page${serverErrors.length === 1 ? "" : "s"} answered with a server error or not at all.`,
      why: "A crawler that gets a server error tries again later, then drops the page; a visitor sees an error.",
      fix: "Find the cause in the server's or host's error log (a crash, a timeout, a database that didn't answer) and fix it. If a page is gone for good, answer 404 or redirect it (301).",
      pages: list(serverErrors, whereBroken),
    });
  }
  const brokenPages = crawl.pages.filter((page) => page.status >= 400 && page.status < 500);
  if (brokenPages.length) {
    add({
      id: "broken-pages",
      severity: "high",
      title: `${brokenPages.length} page${brokenPages.length === 1 ? "" : "s"} on the site ${brokenPages.length === 1 ? "is" : "are"} broken.`,
      why: "Links and sitemap entries that lead nowhere waste crawls and lose the visitor.",
      fix: "Restore each page, redirect it (301) to the closest live page, or remove the links to it and its sitemap entry.",
      pages: list(brokenPages, whereBroken),
    });
  }

  // A page that says it isn't there while answering 200: crawlers keep it as a page, and Google calls it a "soft 404".
  const softMissing = html.filter((page) => page.depth > 0 && page.facts!.words < 300 && [page.facts!.titles[0] ?? "", page.facts!.h1[0] ?? ""].some((text) => NOT_FOUND.test(text)));
  if (softMissing.length) {
    add({
      id: "soft-404-pages",
      severity: "high",
      title: "Pages say they can't be found, yet answer as if they were there (status 200).",
      why: "Links and sitemap entries lead to a \"not found\" page; search engines treat it as missing (a soft 404) after wasting a crawl, and visitors are lost.",
      fix: "Restore each page, or redirect it (301) to the closest live page, and update the links to it. The site should answer status 404 for an address that doesn't exist.",
      pages: list(softMissing, (page) => `"${page.facts!.titles[0] || page.facts!.h1[0]}"${linkedBy(page.url).length ? `; linked from ${linkedBy(page.url).slice(0, 3).map(path).join(", ")}` : ""}`),
    });
  }
  if (crawl.missing && crawl.missing.status === 200) {
    const toHome = Boolean(home && crawl.missing.finalUrl === home.finalUrl);
    add({
      id: "soft-404-site",
      severity: "medium",
      title: toHome ? "Addresses that don't exist redirect to the home page." : "Addresses that don't exist answer with a page (status 200), not 404.",
      why: "Crawlers can't tell a missing page from a real one: removed pages stay in search results, and every mistyped link looks like a page. Google treats these as soft 404s.",
      fix: "Answer status 404 (or 410 for pages removed for good) for any address with no page, with a helpful \"not found\" page; redirect only addresses that moved, each to its new page.",
      pages: [{ url: crawl.missing.url, detail: toHome ? "a made-up address redirected to the home page" : "a made-up address answered 200" }],
    });
  }
  if (!crawl.local) {
    const slow = html.filter((page) => (page.ms ?? 0) >= SLOW_MS);
    if (slow.length) {
      add({
        id: "slow-pages",
        severity: "medium",
        title: "Pages take more than two seconds to arrive.",
        why: "A slow answer costs visitors before anything shows, and crawlers fetch fewer pages from a slow site. (Measured once, from here: worth confirming.)",
        fix: "Find what makes the server slow on these pages: caching rendered pages, a faster host or database, a CDN in front of the site.",
        pages: list(slow, (page) => `${((page.ms ?? 0) / 1000).toFixed(1)} s`),
      });
    }
  }
  const heavy = html.filter((page) => (page.bytes ?? 0) >= HEAVY_BYTES);
  if (heavy.length) {
    add({
      id: "heavy-pages",
      severity: "low",
      title: "Pages send more than 1 MB of HTML.",
      why: "Big HTML is slow to arrive and read; some AI crawlers stop reading long before the end, and what's past that point isn't seen.",
      fix: "Move inline data, styles and scripts out of the HTML, and stop sending what the page doesn't show.",
      pages: list(heavy, (page) => `${((page.bytes ?? 0) / 1_000_000).toFixed(1)} MB of HTML`),
    });
  }
  if (crawl.outgoing?.broken.length) {
    const byPage = new Map<string, string[]>();
    for (const link of crawl.outgoing.broken) {
      for (const source of link.from) byPage.set(source, [...(byPage.get(source) ?? []), `${link.url} (${link.status ? link.status : "no such site"})`]);
    }
    add({
      id: "broken-links-out",
      severity: "low",
      title: "Links to other sites lead nowhere.",
      why: "A link that ends in \"not found\" lets the reader down and makes the page look neglected to people and to the systems that weigh sources.",
      fix: "Link to the page's new address, or to another source that says the same, or remove the link.",
      pages: [...byPage.entries()].map(([url, links]) => ({ url, detail: `→ ${links.slice(0, 3).join(", ")}${links.length > 3 ? ` and ${links.length - 3} more` : ""}` })),
    });
  }

  const redirectedLinks = crawl.pages.filter((page) => page.redirects.length && page.status === 200 && linkedBy(page.url).length);
  const chains = crawl.pages.filter((page) => page.redirects.length > 1);
  if (chains.length) {
    add({
      id: "redirect-chains",
      severity: "medium",
      title: "Some addresses redirect more than once before reaching a page.",
      why: "Each hop slows crawlers and visitors, and crawlers may give up on long chains.",
      fix: "Point each redirect straight at the final address.",
      pages: list(chains, (page) => [...page.redirects.map((hop) => `${shown(hop.url)} (${hop.status})`), shown(page.finalUrl)].join(" → ")),
    });
  }
  if (redirectedLinks.length) {
    add({
      id: "links-to-redirects",
      severity: "low",
      title: "Internal links point at addresses that redirect.",
      why: "It works, but each link costs an extra hop; linking to the final address is cleaner.",
      fix: "Update these links to the final address.",
      pages: list(redirectedLinks, (page) => `→ ${shown(page.finalUrl)}; linked from ${linkedBy(page.url).slice(0, 3).map(shown).join(", ")}`),
    });
  }

  const noindexInSitemap = html.filter((page) => noindex(page) && (page.inSitemap || sitemapSet.has(page.finalUrl)));
  const noindexKey = keyPages.filter((page) => noindex(page));
  if (noindexKey.length) {
    add({
      id: "noindex-key-pages",
      severity: "critical",
      title: "Key pages tell search engines not to index them (noindex).",
      why: "A page marked noindex is left out of search results, and AI search built on those indexes won't cite it.",
      fix: "Remove the noindex (the robots meta tag or the X-Robots-Tag header) from these pages, unless you really want them hidden.",
      pages: list(noindexKey, (page) => (page.xRobotsTag && /noindex|none/i.test(page.xRobotsTag) ? `X-Robots-Tag: ${page.xRobotsTag}` : "meta robots noindex")),
    });
  }
  const noindexListed = noindexInSitemap.filter((page) => !noindexKey.includes(page));
  if (noindexListed.length) {
    add({
      id: "noindex-in-sitemap",
      severity: "medium",
      title: "The sitemap lists pages that say noindex.",
      why: "The sitemap asks for the page to be indexed and the page says not to: crawlers get mixed signals.",
      fix: "Either remove noindex from these pages or take them out of the sitemap.",
      pages: list(noindexListed),
    });
  }

  const offSite = html.filter((page) => {
    const canonical = page.facts!.canonicals[0];
    if (!canonical || crawl.local) return false;
    try {
      return new URL(canonical).host.replace(/^www\./, "") !== new URL(crawl.site).host.replace(/^www\./, "");
    } catch {
      return false;
    }
  });
  if (offSite.length) {
    add({
      id: "canonical-other-site",
      severity: "high",
      title: "Pages name a different website as their canonical address.",
      why: "Search engines index the canonical address instead of the page; a staging or old domain here can drop pages from results.",
      fix: "Set each page's canonical link to its own address on this site.",
      pages: list(offSite, (page) => `canonical: ${page.facts!.canonicals[0]}`),
    });
  }
  const multiple = html.filter((page) => new Set(page.facts!.canonicals.map(pageKey)).size > 1);
  if (multiple.length) {
    add({
      id: "canonical-multiple",
      severity: "medium",
      title: "Pages declare more than one canonical address.",
      why: "With conflicting canonicals, search engines may ignore them all.",
      fix: "Keep a single <link rel=\"canonical\"> per page.",
      pages: list(multiple, (page) => page.facts!.canonicals.map(path).join(", ")),
    });
  }
  const badCanonical = html.filter((page) => {
    const canonical = canonicalElsewhere(page);
    if (!canonical || offSite.includes(page)) return false;
    const target = byUrl.get(pageKey(canonical));
    return target && (target.status !== 200 || target.redirects.length > 0 || noindex(target));
  });
  if (badCanonical.length) {
    add({
      id: "canonical-broken",
      severity: "high",
      title: "Canonical links point at addresses that redirect, are broken or say noindex.",
      why: "Search engines may then index neither the page nor its canonical.",
      fix: "Point each canonical at a live, indexable address (usually the page itself).",
      pages: list(badCanonical, (page) => {
        const target = byUrl.get(pageKey(page.facts!.canonicals[0]))!;
        return `canonical ${shown(page.facts!.canonicals[0])}: ${target.status !== 200 ? `status ${target.status}` : target.redirects.length ? `redirects to ${shown(target.finalUrl)}` : "noindex"}`;
      }),
    });
  }
  const canonicalConflict = html.filter((page) => (page.inSitemap || sitemapSet.has(page.finalUrl)) && canonicalElsewhere(page) && !offSite.includes(page) && !badCanonical.includes(page));
  if (canonicalConflict.length) {
    add({
      id: "canonical-in-sitemap",
      severity: "medium",
      title: "The sitemap lists pages whose canonical address is another page.",
      why: "The sitemap should list only the addresses you want indexed.",
      fix: "List the canonical addresses in the sitemap instead of these.",
      pages: list(canonicalConflict, (page) => `canonical: ${shown(page.facts!.canonicals[0])}`),
    });
  }

  const indexablePages = html.filter(indexable);
  const noTitle = indexablePages.filter((page) => !page.facts!.titles.some((title) => title.trim()));
  if (noTitle.length) {
    add({
      id: "title-missing",
      severity: "high",
      title: "Pages have no title.",
      why: "The title is the link text in search results and a strong clue to what the page answers.",
      fix: "Give each page a <title> of 50 to 60 characters saying what it offers, with your brand at the end.",
      pages: list(noTitle),
    });
  }
  const titleGroups = new Map<string, CrawledPage[]>();
  for (const page of indexablePages) {
    const title = page.facts!.titles[0]?.trim().toLowerCase();
    if (title) titleGroups.set(title, [...(titleGroups.get(title) ?? []), page]);
  }
  const sameTitles = [...titleGroups.values()].filter((group) => group.length > 1);
  if (sameTitles.length) {
    add({
      id: "title-duplicate",
      severity: "medium",
      title: "Different pages share the same title.",
      why: "Search engines and assistants can't tell from the title which page answers which question.",
      fix: "Write a distinct title for each page.",
      pages: sameTitles.flatMap((group) => list(group, (page) => `"${page.facts!.titles[0]}"`)),
    });
  }
  const longTitles = indexablePages.filter((page) => (page.facts!.titles[0] ?? "").length > 70);
  if (longTitles.length) {
    add({
      id: "title-long",
      severity: "low",
      title: "Some titles are longer than about 70 characters.",
      why: "Search results cut long titles short.",
      fix: "Shorten them to 50 to 60 characters, most important words first.",
      pages: list(longTitles, (page) => `${page.facts!.titles[0].length} characters`),
    });
  }
  const noDescription = indexablePages.filter((page) => !page.facts!.descriptions.some((text) => text.trim()));
  if (noDescription.length) {
    add({
      id: "description-missing",
      severity: "low",
      title: "Pages have no meta description.",
      why: "Search engines then write their own snippet from the page, which may not be the part that makes people click.",
      fix: "Add a <meta name=\"description\"> of about 150 characters summarising each page.",
      pages: list(noDescription),
    });
  }
  const descriptionGroups = new Map<string, CrawledPage[]>();
  for (const page of indexablePages) {
    const description = (page.facts!.descriptions[0] ?? "").trim().toLowerCase();
    if (description) descriptionGroups.set(description, [...(descriptionGroups.get(description) ?? []), page]);
  }
  const sameDescriptions = [...descriptionGroups.values()].filter((group) => group.length > 1);
  if (sameDescriptions.length) {
    add({
      id: "description-duplicate",
      severity: "low",
      title: "Different pages share the same description.",
      why: "Search engines then write their own snippet, and nothing in the results tells the pages apart.",
      fix: "Write a description for each page that says what that page offers.",
      pages: sameDescriptions.flatMap((group) => {
        const length = (group[0].facts!.descriptions[0] ?? "").trim().length;
        return list(group, () => `${length > MAX_DESCRIPTION ? `${length} characters, ` : ""}the same as ${group.length - 1} other page${group.length === 2 ? "" : "s"}`);
      }),
    });
  }
  // A long description that several pages share is one fix, listed with the shared ones.
  const shared = new Set(sameDescriptions.flat());
  const longDescriptions = indexablePages.filter((page) => !shared.has(page) && (page.facts!.descriptions[0] ?? "").trim().length > MAX_DESCRIPTION);
  if (longDescriptions.length) {
    add({
      id: "description-long",
      severity: "low",
      title: "Some descriptions are longer than about 160 characters.",
      why: "Search results cut long descriptions short, often before the point that makes people click.",
      fix: "Shorten them to about 150 characters, the point first.",
      pages: list(longDescriptions, (page) => `${page.facts!.descriptions[0].trim().length} characters`),
    });
  }
  const severalH1 = indexablePages.filter((page) => new Set(page.facts!.h1.map((text) => text.trim().toLowerCase()).filter(Boolean)).size > 1);
  if (severalH1.length) {
    add({
      id: "h1-multiple",
      severity: "low",
      title: "Pages have more than one main heading (h1).",
      why: "It's allowed, but one main heading says most clearly what the page is about.",
      fix: "Keep one <h1> that states the page's subject and make the others <h2>.",
      pages: list(severalH1, (page) => `${page.facts!.h1.length} h1 headings`),
    });
  }
  const noAlt = indexablePages.filter((page) => (page.facts!.images?.noAlt ?? 0) > 0);
  if (noAlt.length) {
    add({
      id: "images-no-alt",
      severity: "low",
      title: "Images have no alt text.",
      why: "Alt text is how screen readers, image search and AI crawlers know what an image shows; without it the image says nothing.",
      fix: "Give each image an alt text that says what it shows; give decorative images an empty one (alt=\"\").",
      pages: list(noAlt, (page) => `${page.facts!.images!.noAlt} of ${page.facts!.images!.count} images`),
    });
  }
  const noShare = indexablePages.filter((page) => page.facts!.shareImage === null);
  if (noShare.length) {
    add({
      id: "share-image-missing",
      severity: "low",
      title: "Pages have no share picture (og:image).",
      why: "When a page is shared, or shown by an assistant or a search feature with a picture, the page has none to offer.",
      fix: "Add <meta property=\"og:image\" content=\"https://…\"> with a picture of about 1200×630 to each page (or to the template).",
      pages: list(noShare),
    });
  }
  const noH1 = indexablePages.filter((page) => !page.facts!.jsShell && !page.facts!.h1.some(Boolean));
  if (noH1.length) {
    add({
      id: "h1-missing",
      severity: "medium",
      title: "Pages have no main heading (h1).",
      why: "The main heading tells readers, crawlers and assistants what the page is about.",
      fix: "Give each page one <h1> that states its subject.",
      pages: list(noH1),
    });
  }
  // Only pages meant to be found: an app's login screen drawn by JavaScript is fine.
  const jsPages = html.filter((page) => page.facts!.jsShell && !noindex(page) && !canonicalElsewhere(page));
  if (jsPages.length) {
    add({
      id: NEEDS_JAVASCRIPT,
      severity: "high",
      ...NEEDS_JAVASCRIPT_TEXT,
      pages: list(jsPages, (page) => `${page.facts!.words} words in the HTML`),
    });
  }
  const thin = indexablePages.filter(
    (page) => page.depth > 0 && !page.facts!.jsShell && page.facts!.words < 120 && !["contact", "home"].includes(kindOf(page)) && !/\/(privacy|terms|legal|imprint|cookie)/i.test(path(page.finalUrl)),
  );
  if (thin.length) {
    add({
      id: "thin-pages",
      severity: "low",
      title: "Some pages have very little text.",
      why: "A page with a few sentences rarely answers a buyer's question well enough to be cited.",
      fix: "Expand these pages with what buyers need to know, or merge them into a fuller page.",
      pages: list(thin, (page) => `${page.facts!.words} words`),
    });
  }

  const priceless = html.filter((page) => kindOf(page) === "pricing" && indexable(page) && !page.facts!.jsShell && !PRICE.test(page.facts!.visibleText));
  if (priceless.length) {
    add({
      id: "missing-price",
      severity: "medium",
      title: "The pricing page shows no price.",
      why: "Buyers ask assistants what things cost; with no price on the page, assistants guess or quote someone else's.",
      fix: "State prices (or a clear starting price, or how pricing works) in the page text, not only in images or a form.",
      pages: list(priceless),
    });
  }

  // How many clicks from the home page, following the site's links.
  const clicks = new Map<string, number>();
  if (home) {
    const out = new Map<string, string[]>();
    for (const [target, sources] of Object.entries(crawl.linkedFrom)) for (const source of sources) out.set(source, [...(out.get(source) ?? []), target]);
    let level = [home.finalUrl];
    clicks.set(home.finalUrl, 0);
    for (let depth = 1; level.length && depth < 50; depth++) {
      const next: string[] = [];
      for (const url of level) {
        for (const target of out.get(url) ?? []) {
          const final = byUrl.get(target)?.finalUrl ?? target;
          if (clicks.has(final)) continue;
          clicks.set(final, depth);
          next.push(final);
        }
      }
      level = next;
    }
  }
  const deepKey = keyPages.filter((page) => indexable(page) && (clicks.get(page.finalUrl) ?? 0) > MAX_CLICKS);
  if (deepKey.length) {
    add({
      id: "deep-key-pages",
      severity: "medium",
      title: "Key pages are more than three clicks from the home page.",
      why: "The further a page is from the home page, the less crawlers and readers take it to matter, and the less often it's crawled.",
      fix: "Link to these pages from the home page, the main navigation or a hub page one click away.",
      pages: list(deepKey, (page) => `${clicks.get(page.finalUrl)} clicks from the home page`),
    });
  }

  // Whether every page found was read: only then does "no page links to it" hold.
  const complete = !crawl.notFetched && !crawl.requests?.stopped;
  if (sitemapSet.size) {
    const orphans = !complete ? [] : html.filter((page) => page.depth > 0 && indexable(page) && (page.inSitemap || sitemapSet.has(page.finalUrl)) && !linkedBy(page.url).length && !linkedBy(page.finalUrl).length);
    if (orphans.length) {
      add({
        id: "orphan-pages",
        severity: "medium",
        title: "Pages in the sitemap that no page links to.",
        why: "Links tell crawlers and readers a page matters; a page reachable only through the sitemap looks unimportant.",
        fix: "Link to each from a relevant page (navigation, a hub page or related articles), or remove it if it's no longer needed.",
        pages: list(orphans),
      });
    }
    const unlisted = indexablePages.filter((page) => !page.inSitemap && !sitemapSet.has(page.finalUrl) && !sitemapSet.has(page.url));
    if (unlisted.length) {
      add({
        id: "not-in-sitemap",
        severity: "low",
        title: "Indexable pages missing from the sitemap.",
        why: "They can still be found through links, but the sitemap is how crawlers learn about every page and its changes.",
        fix: "Add them to the sitemap.",
        pages: list(unlisted),
      });
    }
    const badListed = crawl.pages.filter((page) => page.inSitemap && (page.redirects.length || page.status !== 200));
    if (badListed.length) {
      add({
        id: "sitemap-bad-urls",
        severity: "medium",
        title: "The sitemap lists addresses that redirect or don't work.",
        why: "A sitemap should list only final, working addresses; others waste crawls and make the sitemap less trusted.",
        fix: "Replace redirected addresses with their final address and remove broken ones.",
        pages: list(badListed, (page) => (page.status !== 200 ? `status ${page.status}` : `redirects to ${shown(page.finalUrl)}`)),
      });
    }
  }

  const noLang = indexablePages.filter((page) => !page.facts!.lang);
  if (noLang.length) {
    add({
      id: "lang-missing",
      severity: "low",
      title: "Pages don't declare their language.",
      why: "The lang attribute tells crawlers, assistants and screen readers which language the page is in.",
      fix: 'Add the language to the html tag, for example <html lang="en">.',
      pages: list(noLang),
    });
  }
  const hreflangProblems: { url: string; detail: string }[] = [];
  for (const page of html) {
    for (const alternate of page.facts!.hreflang) {
      if (!LANG_CODE.test(alternate.lang)) {
        hreflangProblems.push({ url: page.url, detail: `"${alternate.lang}" isn't a language code` });
        continue;
      }
      const target = byUrl.get(pageKey(alternate.href));
      if (!target) continue;
      if (target.status !== 200 || target.redirects.length) {
        hreflangProblems.push({ url: page.url, detail: `${alternate.lang} → ${shown(alternate.href)}: ${target.status !== 200 ? `status ${target.status}` : "redirects"}` });
      } else if (target.facts && !sameAddress(target.finalUrl, page.finalUrl) && !target.facts.hreflang.some((back) => sameAddress(back.href, page.finalUrl))) {
        hreflangProblems.push({ url: page.url, detail: `${alternate.lang} → ${shown(alternate.href)} doesn't link back` });
      }
    }
  }
  if (hreflangProblems.length) {
    add({
      id: "hreflang",
      severity: "medium",
      title: "Language versions (hreflang) don't line up.",
      why: "Search engines ignore hreflang links that point at broken pages or aren't returned, and may show the wrong language.",
      fix: "Each language version should list every version, including itself, with valid codes and working addresses.",
      pages: hreflangProblems,
    });
  }

  /* ---------- Content, and readiness for AI answers ---------- */

  // Near-copies: similar text (8 of 64 bits or fewer apart) and similar length (within 20%).
  const comparable = indexablePages.filter((page) => page.facts!.simhash && page.facts!.words >= 100).sort((a, b) => a.facts!.words - b.facts!.words);
  const halves = comparable.map((page) => [parseInt(page.facts!.simhash!.slice(0, 8), 16) >>> 0, parseInt(page.facts!.simhash!.slice(8), 16) >>> 0]);
  const copiesOf = new Map<CrawledPage, Set<CrawledPage>>();
  for (let first = 0; first < comparable.length; first++) {
    for (let second = first + 1; second < comparable.length && comparable[second].facts!.words <= comparable[first].facts!.words * 1.25; second++) {
      if (bitsApart(halves[first][0] ^ halves[second][0]) + bitsApart(halves[first][1] ^ halves[second][1]) > NEAR_COPY_BITS) continue;
      for (const [one, other] of [[comparable[first], comparable[second]], [comparable[second], comparable[first]]]) copiesOf.set(one, (copiesOf.get(one) ?? new Set()).add(other));
    }
  }
  if (copiesOf.size) {
    add({
      id: "near-copies",
      severity: "medium",
      title: "Pages that are near-copies of each other.",
      why: "Search engines keep one of a set of near-copies and drop the rest, and assistants have nothing to tell them apart by; the pages compete instead of adding up.",
      fix: "Make each page say what only it can (its own place, product or question), or merge the copies into one page and redirect the others to it.",
      pages: list([...copiesOf.keys()], (page) => `near-copy of ${[...copiesOf.get(page)!].slice(0, 3).map((other) => shown(other.finalUrl)).join(", ")}`),
    });
  }

  const startedAt = Date.parse(crawl.startedAt) || 0;
  const articles = indexablePages.filter((page) => isArticle(page, path(page.finalUrl)));
  const undated = articles.filter((page) => page.facts!.dates && !page.facts!.dates.published && !page.facts!.dates.modified);
  if (undated.length) {
    add({
      id: "article-undated",
      severity: "low",
      title: "Articles don't say when they were written or updated.",
      why: "Readers, search engines and assistants weigh how current a page is; with no date they can't tell, and fresher pages win.",
      fix: "Show the date it was published and the date it was last updated on each article, and put them in its structured data (datePublished, dateModified).",
      pages: list(undated),
    });
  }
  const old = articles.filter((page) => {
    const latest = page.facts!.dates?.modified ?? page.facts!.dates?.published;
    return Boolean(latest && startedAt - Date.parse(latest) > OLD_DAYS * 86_400_000);
  });
  if (old.length) {
    add({
      id: "article-old",
      severity: "low",
      title: "Articles last updated more than two years ago.",
      why: "Searchers and assistants prefer current answers; a page that looks out of date is passed over even when it's still right.",
      fix: "Check each one: correct what has changed and show the new date. A page that needs rewriting belongs in the content plan as a refresh.",
      pages: list(old, (page) => `last dated ${page.facts!.dates!.modified ?? page.facts!.dates!.published}`),
    });
  }
  const anonymous = articles.filter((page) => page.facts!.author === null);
  if (anonymous.length) {
    add({
      id: "article-no-author",
      severity: "low",
      title: "Articles don't say who wrote them.",
      why: "A named author with a known background is one of the things search engines and assistants weigh when choosing what to trust and cite.",
      fix: "Show the author's name on each article, linked to a short page about them, and add author to its structured data.",
      pages: list(anonymous),
    });
  }
  const preamble = indexablePages.filter((page) => (isArticle(page, path(page.finalUrl)) || KEY_KINDS.includes(kindOf(page))) && PREAMBLE.test(page.facts!.opening ?? ""));
  if (preamble.length) {
    add({
      id: "opening-preamble",
      severity: "low",
      title: "Pages open with a preamble instead of the answer.",
      why: "Assistants quote the sentences that answer the question, and they look for them first at the top; an opening that warms up says nothing they can use.",
      fix: "Start with the answer or the offer in one or two plain sentences, then explain.",
      pages: list(preamble, (page) => `"${(page.facts!.opening ?? "").slice(0, 60)}…"`),
    });
  }
  const noQuestions = articles.filter((page) => {
    const sections = (page.facts!.headings ?? []).filter((heading) => heading.level === 2);
    return sections.length >= 4 && !sections.some((heading) => QUESTION.test(heading.text));
  });
  if (noQuestions.length) {
    add({
      id: "headings-not-questions",
      severity: "low",
      title: "Articles have no headings phrased as the questions people ask.",
      why: "People ask assistants questions; a heading that asks the question, with the answer under it, is the easiest part of a page to find and quote.",
      fix: "Phrase some section headings as the questions buyers ask (\"How much does X cost?\"), each answered in the first sentence below it.",
      pages: list(noQuestions, (page) => `${(page.facts!.headings ?? []).filter((heading) => heading.level === 2).length} sections`),
    });
  }
  const untabled = indexablePages.filter((page) => kindOf(page) === "compare" && page.facts!.tables === 0);
  if (untabled.length) {
    add({
      id: "compare-no-table",
      severity: "low",
      title: "Comparison pages have no table.",
      why: "A table is the clearest way to set options side by side, and assistants lift comparisons from tables more readily than from paragraphs.",
      fix: "Add a table comparing the options on the points buyers decide by (price, what's included, who it suits).",
      pages: list(untabled),
    });
  }
  const unsourced = articles.filter((page) => page.facts!.words >= 600 && !page.facts!.links.some((link) => /^https?:\/\//.test(link) && !sameHost(link, page.finalUrl)));
  if (unsourced.length) {
    add({
      id: "no-sources",
      severity: "low",
      title: "Long articles name no sources.",
      why: "Claims with a source are easier to trust and to check; assistants favour pages that show where their facts come from.",
      fix: "Link to the studies, data or official pages behind the article's main claims.",
      pages: list(unsourced, (page) => `${page.facts!.words} words, no links to other sites`),
    });
  }
  const mentioning = indexablePages.filter((page) => (page.mentions ?? []).some((target) => byUrl.get(target)?.status === 200));
  if (mentioning.length) {
    add({
      id: "unlinked-mentions",
      severity: "low",
      title: "Pages name a key page's subject without linking to it.",
      why: "A link where the subject comes up tells readers and crawlers where the full answer is, and tells search engines which page is about it.",
      fix: "Turn the first mention on each page into a link to the page about it.",
      pages: list(mentioning, (page) =>
        (page.mentions ?? [])
          .filter((target) => byUrl.get(target)?.status === 200)
          .slice(0, 3)
          .map((target) => `"${subjectOf(byUrl.get(target)!)}" (${shown(target)})`)
          .join(", "),
      ),
    });
  }
  const onFile = new Set((context.factPrices ?? []).map(priceNumber).filter(Boolean));
  if (onFile.size) {
    const differing = indexablePages.filter((page) => kindOf(page) === "pricing" && (page.facts!.prices ?? []).length && !(page.facts!.prices ?? []).some((price) => onFile.has(priceNumber(price))));
    if (differing.length) {
      add({
        id: "price-differs",
        severity: "medium",
        title: "The pricing page's prices aren't the prices in facts.md.",
        why: "Assistants repeat what the page says. If the page or the fact base is out of date, buyers are quoted the wrong price, and drafts built from facts.md will disagree with the site.",
        fix: "Find which is right. Correct the page, or correct facts.md (with its source) so drafts quote the same price.",
        pages: list(differing, (page) => `the page says ${(page.facts!.prices ?? []).slice(0, 4).join(", ")}; facts.md says ${(context.factPrices ?? []).slice(0, 4).join(", ")}`),
      });
    }
  }

  // Pages the kit published: live, open to search engines, and found from the site.
  const hiddenPublished: { url: string; detail: string }[] = [];
  const unlinkedPublished: { url: string; detail: string }[] = [];
  for (const address of new Set((context.published ?? []).map((url) => pageKey(url)))) {
    const page = byUrl.get(address);
    if (!page) continue;
    const problems: string[] = [];
    if (page.status !== 200) problems.push(page.status ? `status ${page.status}` : (page.error ?? "no answer"));
    else if (noindex(page)) problems.push("it says noindex");
    else if (canonicalElsewhere(page)) problems.push(`its canonical points to ${shown(canonicalElsewhere(page)!)}`);
    if (problems.length) {
      hiddenPublished.push({ url: page.url, detail: problems.join("; ") });
      continue;
    }
    const missing: string[] = [];
    if (complete && !linkedBy(page.url).length && !linkedBy(page.finalUrl).length) missing.push("no page on the site links to it");
    if (sitemapSet.size && !page.inSitemap && !sitemapSet.has(page.finalUrl)) missing.push("it isn't in the sitemap");
    if (missing.length) unlinkedPublished.push({ url: page.url, detail: missing.join("; ") });
  }
  if (hiddenPublished.length) {
    add({
      id: "published-hidden",
      severity: "high",
      title: "Pages the kit published aren't live to search engines.",
      why: "A published piece only helps once search engines and assistants can read and index it.",
      fix: "Check each page in the site's editor: publish it (not a draft or scheduled post), take off noindex, and let its canonical point to itself.",
      pages: hiddenPublished,
    });
  }
  if (unlinkedPublished.length) {
    add({
      id: "published-unlinked",
      severity: "medium",
      title: "Published pages that the site doesn't link to or list.",
      why: "Crawlers find new pages through links and the sitemap; a page with neither is found late, and looks unimportant when it is.",
      fix: "Link to each from the blog or a related page, and make sure the sitemap lists it.",
      pages: unlinkedPublished,
    });
  }

  /* ---------- Structured data ---------- */

  const structured = checkStructuredData(
    indexablePages.map((page) => ({ url: page.url, kind: kindOf(page), facts: page.facts! })),
  );
  findings.push(...structured.findings);

  /* ---------- Readiness per page ---------- */

  const pages: PageStatus[] = crawl.pages.map((page) => {
    const labels: string[] = [];
    if (page.status === 0) labels.push(`No answer (${page.error ?? "error"})`);
    else if (page.status >= 400) labels.push(`Broken (${page.status})`);
    if (page.redirects.length && page.status === 200) labels.push(`Redirects to ${shown(page.finalUrl)}`);
    if (page.facts) {
      const pathname = path(page.finalUrl);
      if (robots.state === "present") {
        if (!isAllowed(robots.robots, "Googlebot", pathname)) labels.push("Blocked for Google");
        const ai = ["OAI-SearchBot", "PerplexityBot", "Claude-SearchBot"].filter((token) => !isAllowed(robots.robots, token, pathname));
        if (ai.length) labels.push("Blocked for AI search");
      }
      if (noindex(page)) labels.push("Not indexable (noindex)");
      const canonical = canonicalElsewhere(page);
      if (canonical) labels.push(`Canonical points to ${crawl.local ? path(canonical) : canonical}`);
      if (page.facts.jsShell) labels.push("Needs JavaScript to show its content");
      if (!page.facts.titles.some((title) => title.trim())) labels.push("Missing title");
      if (priceless.includes(page)) labels.push("Missing price");
      if (structured.pages.has(page.url)) labels.push("Structured data problem");
      if (thin.includes(page)) labels.push(`Thin (${page.facts.words} words)`);
      if (softMissing.includes(page)) labels.push("Says not found (status 200)");
    }
    return {
      url: page.url,
      kind: kindOf(page),
      status: page.status,
      words: page.facts?.words ?? null,
      inSitemap: page.inSitemap,
      labels,
      ready: page.status === 200 && Boolean(page.facts) && labels.length === 0,
    };
  });

  if (crawl.notFetched) notes.push(`${crawl.notFetched} more address(es) on the site were found but not fetched (the page limit). Run with a higher --pages to audit them.`);
  const nonHtml = crawl.pages.filter((page) => page.status === 200 && !page.facts);
  if (nonHtml.length) notes.push(`${nonHtml.length} address(es) weren't web pages (${[...new Set(nonHtml.map((page) => page.contentType.split(";")[0] || "unknown type"))].join(", ")}) and were only checked for status.`);

  // By severity, site-wide problems first, then in the order the checks run (most fundamental first).
  const position = new Map(findings.map((finding, index) => [finding, index]));
  const order = (finding: AuditFinding) => SEVERITIES.indexOf(finding.severity) * 10_000 + (finding.scope === "site" ? 0 : 1000) + position.get(finding)!;
  findings.sort((a, b) => order(a) - order(b));
  return { findings, crawlers, pages, notes };
}

/** How much each search crawler counts towards access: Google most, then the AI search engines and Bing. */
const ACCESS_WEIGHTS: Record<string, number> = { Googlebot: 0.35, Bingbot: 0.15, "OAI-SearchBot": 0.2, PerplexityBot: 0.15, "Claude-SearchBot": 0.15 };
/**
 * Findings already counted in access or visibility; and a missing or malformed
 * llms.txt, which isn't counted at all: nothing shows yet that assistants
 * answer differently with one (the crawler report shows who fetches it).
 */
const COUNTED_ELSEWHERE = new Set(["blocked-search-engines", "blocked-ai-search", "firewall-ai", "robots-error", "noindex-key-pages", "llms-missing", "llms-format"]);

/**
 * A readiness assessment out of 100: how ready the site is for search
 * engines and AI assistants to read and cite it. It does not predict
 * rankings. Three parts, multiplied:
 *   access      can the search crawlers read the home page (robots.txt,
 *               and the live check; an uncertain refusal counts half)
 *   visibility  are the key pages indexable (the home page counts twice)
 *   quality     everything else on the fix list: site-wide problems
 *               weigh fully, others by the share of pages they affect
 */
export function readinessScore(checks: AuditChecks): number {
  if (checks.findings.some((finding) => finding.id === "robots-error")) return 0;
  let access = 0;
  for (const crawler of checks.crawlers) {
    const weight = ACCESS_WEIGHTS[crawler.token];
    if (!weight) continue;
    const byRobots = crawler.robots === "blocked" ? 0 : crawler.robots === "partly blocked" ? 0.5 : 1;
    const live = crawler.live === "refused" && crawler.token !== "Googlebot" && crawler.token !== "Bingbot" ? 0.5 : 1;
    access += weight * byRobots * live;
  }

  const key = checks.pages.filter((page) => KEY_KINDS.includes(page.kind) && page.words !== null);
  const indexable = (page: PageStatus) => !page.labels.some((label) => /^(Not indexable|Canonical points to|Broken|No answer)/.test(label));
  const weightOf = (page: PageStatus) => (page.kind === "home" ? 2 : 1);
  const total = key.reduce((sum, page) => sum + weightOf(page), 0);
  const visibility = total ? key.filter(indexable).reduce((sum, page) => sum + weightOf(page), 0) / total : 0;

  const weight: Record<Severity, number> = { critical: 25, high: 12, medium: 5, low: 1.5 };
  const pageCount = Math.max(1, checks.pages.filter((page) => page.status === 200).length);
  let quality = 100;
  for (const finding of checks.findings) {
    if (COUNTED_ELSEWHERE.has(finding.id)) continue;
    const share = finding.scope === "site" ? 1 : Math.min(1, 0.4 + (0.6 * new Set(finding.pages.map((page) => page.url)).size) / pageCount);
    quality -= weight[finding.severity] * share;
  }
  return Math.max(0, Math.round(access * (0.5 + 0.5 * visibility) * Math.max(0, quality)));
}
