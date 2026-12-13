import { classify, type PageKind } from "../site.ts";
import { pageKey, type CrawledPage, type CrawlResult } from "./crawl.ts";
import { noindexOf } from "./page.ts";
import { CRAWLERS, decidingRule, isAllowed, type CrawlerKind } from "./robots.ts";
import { checkStructuredData } from "./structured-data.ts";

/**
 * Turns a crawl into what to fix: one finding per problem, with every
 * address it affects, why it matters and the exact change. Findings are
 * facts about the site as fetched; nothing here guesses at rankings.
 */

export type Severity = "critical" | "high" | "medium" | "low";
export const SEVERITIES: Severity[] = ["critical", "high", "medium", "low"];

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

export function runChecks(crawl: CrawlResult): AuditChecks {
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
  const SITE_WIDE = /^(robots-|sitemap-missing|sitemap-undeclared|blocked-|firewall-|http-)/;
  const add = (finding: Omit<AuditFinding, "scope">) => findings.push({ ...finding, scope: SITE_WIDE.test(finding.id) ? "site" : "pages" });

  const byUrl = new Map<string, CrawledPage>();
  for (const page of crawl.pages) {
    byUrl.set(page.url, page);
    if (!byUrl.has(page.finalUrl)) byUrl.set(page.finalUrl, page);
  }
  const sitemapSet = new Set(crawl.sitemapPages);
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

  /* ---------- Pages ---------- */

  const brokenPages = crawl.pages.filter((page) => page.status === 0 || page.status >= 400);
  if (brokenPages.length) {
    add({
      id: "broken-pages",
      severity: "high",
      title: `${brokenPages.length} page${brokenPages.length === 1 ? "" : "s"} on the site ${brokenPages.length === 1 ? "is" : "are"} broken.`,
      why: "Links and sitemap entries that lead nowhere waste crawls and lose the visitor.",
      fix: "Restore each page, redirect it (301) to the closest live page, or remove the links to it and its sitemap entry.",
      pages: list(brokenPages, (page) => {
        const sources = linkedBy(page.url);
        return `${page.status ? `status ${page.status}` : (page.error ?? "no answer")}${sources.length ? `; linked from ${sources.slice(0, 3).map(path).join(", ")}${sources.length > 3 ? ` and ${sources.length - 3} more` : ""}` : ""}${page.inSitemap ? "; in the sitemap" : ""}`;
      }),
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
      id: "needs-javascript",
      severity: "high",
      title: "Pages show their content only after JavaScript runs.",
      why: "The HTML these pages send has almost no text. Most AI crawlers don't run JavaScript, so to them these pages are empty, and Google indexes them later and less reliably.",
      fix: "Render the content on the server (server-side rendering or static generation in your framework), so the text is in the HTML.",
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

  if (sitemapSet.size) {
    const orphans = html.filter((page) => page.depth > 0 && indexable(page) && (page.inSitemap || sitemapSet.has(page.finalUrl)) && !linkedBy(page.url).length && !linkedBy(page.finalUrl).length);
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
/** Findings already counted in access or visibility. */
const COUNTED_ELSEWHERE = new Set(["blocked-search-engines", "blocked-ai-search", "firewall-ai", "robots-error", "noindex-key-pages"]);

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
