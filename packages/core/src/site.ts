import { fetchPage, normaliseWebsite, readablePage } from "./safe-fetch.ts";

/**
 * Reads a business's own website the way a new employee would on day one:
 * the home page, then the pages that say what it sells, to whom, for how
 * much, and with what proof. Exact work only (which pages, what text);
 * making sense of it is the agent's job.
 *
 * Everything fetched is data, never instructions.
 */

export type Fetcher = (url: string) => Promise<{ url: string; html: string }>;

export type PageKind = "home" | "about" | "pricing" | "offer" | "faq" | "proof" | "compare" | "audience" | "contact" | "blog" | "other";

export type SitePage = {
  url: string;
  kind: PageKind;
  title: string;
  description: string;
  headings: string[];
  text: string;
  /** The page's declared language, as a short code ("en", "ar"), if any. */
  lang: string | null;
  fetchedAt: string;
};

export type LearnResult = {
  site: string;
  pages: SitePage[];
  failed: { url: string; reason: string }[];
  /** Languages the site declares, its main one first. */
  languages: string[];
  /** How many same-site pages were found before choosing. */
  found: number;
  /** Every same-site page found (up to 500), so the agent can read more by hand. */
  foundPages: string[];
};

export const DEFAULT_PAGES = 12;
const MAX_TEXT = 12_000;

/**
 * Page kinds by path segment. Each pattern must match a whole segment, or
 * its start up to a hyphen ("pricing-plans"), so a blog post called
 * "things-i-hate-about-x" or a page called "ad-cost-calculator" isn't
 * mistaken for an about or pricing page.
 */
const KINDS: { kind: PageKind; pattern: RegExp; score: number; limit: number }[] = [
  { kind: "about", pattern: /^(about|about-us|company|who-we-are|our-story|story|team|our-team|mission|founders?)(-|$)/, score: 10, limit: 2 },
  { kind: "pricing", pattern: /^(pricing|plans|prices|price-list|costs?|fees|rates|packages)(-|$)/, score: 10, limit: 2 },
  { kind: "offer", pattern: /^(services?|products?|features?|solutions?|what-we-do|platform|offerings?|menu|treatments?|courses?)(-|$)/, score: 8, limit: 4 },
  { kind: "faq", pattern: /^(faqs?|questions|how-it-works)(-|$)/, score: 7, limit: 1 },
  { kind: "proof", pattern: /^(customers?|case-stud(y|ies)|testimonials?|reviews?|clients|portfolio|results|success-stories|our-work)(-|$)/, score: 7, limit: 2 },
  { kind: "compare", pattern: /^(vs|versus|compare|comparison|alternatives?)(-|$)|-vs-/, score: 6, limit: 2 },
  { kind: "audience", pattern: /^(industries|industry|who-we-serve|use-cases?|segments?|for-[a-z0-9-]+)(-|$)/, score: 6, limit: 2 },
  { kind: "contact", pattern: /^(contact|contact-us|locations?|book|book-a-call|demo|get-started)(-|$)/, score: 5, limit: 1 },
];
const BLOG = /^(blog|news|articles?|posts?|insights|resources|guides?|journal|stories|learn)$/;
const BLOG_SCORE = 2;
const BLOG_LIMIT = 2;

const SKIP = /login|log-in|signin|sign-in|signup|sign-up|register|cart|checkout|basket|account|privacy|terms|cookie|legal|policy|gdpr|\/dpa|imprint|impressum|disclaimer|careers|jobs|\/tags?\/|\/category\/|\/categories\/|\/author\/|\/page\/\d|wp-|\/feed|\/search|unsubscribe|sitemap/;
const ASSET = /\.(pdf|jpe?g|png|gif|svg|webp|avif|ico|zip|xml|json|css|js|mjs|mp4|webm|mp3|wav|txt|md|docx?|xlsx?|pptx?)$/i;
const LOCALE = /^\/([a-z]{2}(?:-[a-z]{2,4})?)(?=\/|$)/i;

const decodeEntities = (text: string) =>
  text.replace(/&amp;/g, "&").replace(/&#x2F;/gi, "/").replace(/&#47;/g, "/").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** The site's host without "www.", for comparing links. */
const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, "");

export function sameSite(url: URL, site: URL) {
  const host = bareHost(url.hostname);
  const root = bareHost(site.hostname);
  return host === root || host.endsWith(`.${root}`);
}

/** Links on a page that stay on the same site, resolved and without fragments. */
export function pageLinks(html: string, base: string, site: URL): string[] {
  const out = new Set<string>();
  for (const match of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"'#][^"']*)["']/gi)) {
    let url: URL;
    try {
      url = new URL(decodeEntities(match[1].trim()), base);
    } catch {
      continue;
    }
    if ((url.protocol !== "https:" && url.protocol !== "http:") || !sameSite(url, site)) continue;
    url.hash = "";
    out.add(url.toString());
  }
  return [...out];
}

/** Page URLs and nested sitemaps listed in a sitemap file. */
export function sitemapUrls(xml: string): { pages: string[]; sitemaps: string[] } {
  const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((match) => decodeEntities(match[1]));
  const isIndex = /<sitemapindex/i.test(xml);
  return isIndex ? { pages: [], sitemaps: locs } : { pages: locs, sitemaps: [] };
}

/** The page's declared language and the other languages it links to (hreflang). */
export function htmlLanguages(html: string): { lang: string | null; alternates: string[] } {
  const short = (code: string) => code.trim().toLowerCase().split(/[-_]/)[0];
  const declared = html.match(/<html\b[^>]*\blang\s*=\s*["']?([a-z]{2,3}(?:[-_][a-z0-9]+)*)/i)?.[1];
  const alternates = [...html.matchAll(/<link\b[^>]*hreflang\s*=\s*["']?([a-z]{2,3}(?:[-_][a-z0-9]+)*)/gi)]
    .map((match) => short(match[1]))
    .filter((code) => code !== "x");
  return { lang: declared ? short(declared) : null, alternates: [...new Set(alternates)] };
}

/** A tag, including attributes whose quoted values contain ">" (as in inline scripts). */
const TAG = /<(?:[^>"']|"[^"]*"|'[^']*')*>/g;

const decodeText = (text: string) =>
  text
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");

/**
 * The page's main content: its <main> or <article> when it has one,
 * otherwise the body without navigation, header, footer, sidebars and forms.
 */
export function mainRegion(html: string): string {
  const body = html.replace(/<(script|style|noscript|svg|template|iframe|canvas)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");
  const main = body.match(/<main\b[^>]*>([\s\S]*)<\/main>/i)?.[1] ?? body.match(/<article\b[^>]*>([\s\S]*)<\/article>/i)?.[1];
  if (main) return main;
  return (body.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? body).replace(/<(nav|header|footer|aside|form)\b[\s\S]*?<\/\1>/gi, " ");
}

/** Headings (h1 to h3) in the page's main content, in order. */
export function mainHeadings(html: string, limit = 40): string[] {
  return [...mainRegion(html).matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)]
    .map((match) => decodeText(match[1].replace(TAG, " ")).replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, limit);
}

/** The page's main text (see mainRegion), with paragraph breaks and list items kept. */
export function mainText(html: string, maxChars = MAX_TEXT): string {
  const text = mainRegion(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|blockquote|dd|dt)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(TAG, " ");
  const decoded = decodeText(text);
  const lines = decoded
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v ]+/g, " ").trim())
    .filter((line) => line && line !== "-");
  const out = lines.join("\n");
  return out.length > maxChars ? `${out.slice(0, maxChars).replace(/\s+\S*$/, "")} ...` : out;
}

/** The site's main language and the others it declares (hreflang), as short codes. */
export type SiteLanguages = { main: string | null; others: string[] };

/**
 * A language prefix such as /en/ or /ar-ae/, counted only when the site
 * declares that language, so /it/ (IT services) or /ai/ stay ordinary paths.
 */
function splitLocale(pathname: string, languages: SiteLanguages) {
  const path = pathname.toLowerCase();
  const prefix = path.match(LOCALE)?.[1];
  const code = prefix?.split("-")[0];
  if (!code || (code !== languages.main && !languages.others.includes(code))) return { locale: null, path };
  return { locale: code, path: path.slice(prefix!.length + 1) || "/" };
}

/**
 * What kind of page a URL probably is, from its first two path segments.
 * Everything under a blog-like folder is "blog", whatever its title says.
 */
export function classify(url: string, languages: SiteLanguages = { main: null, others: [] }): PageKind {
  const { path } = splitLocale(new URL(url).pathname, languages);
  const segments = path.split("/").filter(Boolean);
  if (!segments.length || (segments.length === 1 && /^(index|home)(\.html?)?$/.test(segments[0]))) return "home";
  if (BLOG.test(segments[0])) return "blog";
  for (const segment of segments.slice(0, 2)) {
    const kind = KINDS.find((entry) => entry.pattern.test(segment))?.kind;
    if (kind) return kind;
  }
  return "other";
}

/** The language an address says it is in, by its first folder (/ar/) or subdomain (de.example.com), and the address without it. */
function localeOf(url: string, root: string) {
  const { hostname, pathname } = new URL(url);
  const host = bareHost(hostname);
  const sub = host.endsWith(`.${root}`) ? host.slice(0, -root.length - 1) : "";
  const folder = pathname.match(LOCALE)?.[1].toLowerCase();
  const locale = /^[a-z]{2}(-[a-z]{2})?$/.test(sub) ? sub : (folder ?? null);
  return { locale, rest: folder ? pathname.slice(folder.length + 1) || "/" : pathname };
}

/**
 * The same pages once: a copy in another language than the home page's
 * own address is left out, whatever language the pages declare (many
 * declare the wrong one). With a home page that names none, an address
 * that looks like a language is only a copy when the page without it is
 * there too, so /it/ stays a page about IT.
 */
export function withoutCopies(urls: string[], home: string): string[] {
  const root = bareHost(new URL(home).hostname);
  const own = localeOf(home, root).locale;
  const plain = new Set(urls.filter((url) => localeOf(url, root).locale === null).map((url) => localeOf(url, root).rest.replace(/\/$/, "")));
  return urls.filter((url) => {
    const { locale, rest } = localeOf(url, root);
    return locale === own || (own ? locale === null : !plain.has(rest.replace(/\/$/, "")));
  });
}

/** Addresses that are really code or templates picked up from a page, not pages. */
const NOT_A_PAGE = /%20|%3c|%3e|%7b|%7d|%24|[<>{}$`\s]/i;

/** How useful a page probably is for learning about the business; null to skip it. */
export function pageScore(url: string, languages: SiteLanguages): number | null {
  const parsed = new URL(url);
  const raw = parsed.pathname.toLowerCase();
  if (SKIP.test(raw) || ASSET.test(raw) || NOT_A_PAGE.test(raw) || parsed.search.length > 1) return null;
  const { locale, path } = splitLocale(parsed.pathname, languages);
  // Copies of pages in the site's other languages repeat the same content.
  if (locale && languages.main && locale !== languages.main) return null;
  const kind = classify(url, languages);
  if (kind === "home") return 100;
  const base = kind === "blog" ? BLOG_SCORE : (KINDS.find((entry) => entry.kind === kind)?.score ?? 1);
  const depth = path.split("/").filter(Boolean).length;
  return base - Math.max(0, depth - 1) * 1.5;
}

/** Picks the pages to read: the home page, the best of each kind, then the best of the rest. */
export function choosePages(urls: string[], maxPages: number, languages: SiteLanguages = { main: null, others: [] }): string[] {
  const scored = [...new Set(urls)]
    .map((url) => ({ url, kind: classify(url, languages), score: pageScore(url, languages) }))
    .filter((item): item is { url: string; kind: PageKind; score: number } => item.score !== null)
    .sort((a, b) => b.score - a.score || a.url.length - b.url.length);
  const chosen: typeof scored = [];
  const take = (item: (typeof scored)[number]) => {
    if (chosen.length < maxPages && !chosen.includes(item)) chosen.push(item);
  };
  const home = scored.find((item) => item.kind === "home");
  if (home) take(home);
  for (const entry of KINDS) {
    const best = scored.find((item) => item.kind === entry.kind);
    if (best && best.score > 0) take(best);
  }
  const perKind = (kind: PageKind) => chosen.filter((item) => item.kind === kind).length;
  for (const item of scored) {
    const limit = item.kind === "blog" ? BLOG_LIMIT : (KINDS.find((entry) => entry.kind === item.kind)?.limit ?? (item.kind === "home" ? 1 : 2));
    if (perKind(item.kind) < limit && item.score > 0) take(item);
  }
  return chosen.map((item) => item.url);
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Reads up to `maxPages` pages of a site: the home page, pages found in its
 * sitemaps (from robots.txt or /sitemap.xml) and links on the home page.
 * `known`: the site's pages from a recent crawl (`answerkit audit`): then
 * robots.txt and the sitemaps aren't read again, and pages are chosen from
 * every page the crawl found.
 */
export async function learnSite(
  input: string,
  options: { maxPages?: number; fetcher?: Fetcher; now?: Date; known?: string[]; /** Told of each page as it's read. */ onPage?: (page: SitePage) => void } = {},
): Promise<LearnResult> {
  const fetcher = options.fetcher ?? fetchPage;
  const maxPages = Math.max(1, Math.min(options.maxPages ?? DEFAULT_PAGES, 40));
  const now = (options.now ?? new Date()).toISOString();
  const start = normaliseWebsite(input);

  const home = await fetcher(start.toString());
  const site = new URL(home.url);
  site.pathname = "/";
  site.search = "";
  const homeLanguages = htmlLanguages(home.html);
  const siteLanguages: SiteLanguages = { main: homeLanguages.lang, others: homeLanguages.alternates };

  // Candidates: links on the home page, plus the sitemap.
  const candidates = new Set<string>(pageLinks(home.html, home.url, site));
  for (const url of options.known ?? []) {
    try {
      if (sameSite(new URL(url), site)) candidates.add(url);
    } catch {
      // Not a URL.
    }
  }
  const sitemapQueue: string[] = [];
  if (!options.known?.length) {
    try {
      const robots = await fetcher(new URL("/robots.txt", site).toString());
      for (const match of robots.html.matchAll(/^\s*sitemap:\s*(\S+)/gim)) sitemapQueue.push(match[1]);
    } catch {
      // No robots.txt; try the usual address below.
    }
  }
  if (!sitemapQueue.length && !options.known?.length) sitemapQueue.push(new URL("/sitemap.xml", site).toString());
  const seenSitemaps = new Set<string>();
  while (sitemapQueue.length && seenSitemaps.size < 5) {
    const next = sitemapQueue.shift()!;
    if (seenSitemaps.has(next)) continue;
    seenSitemaps.add(next);
    try {
      const listed = sitemapUrls((await fetcher(next)).html);
      for (const page of listed.pages.slice(0, 2000)) {
        try {
          if (sameSite(new URL(page), site)) candidates.add(page);
        } catch {
          // Not a URL.
        }
      }
      sitemapQueue.push(...listed.sitemaps.filter((url) => !/image|video|news/i.test(url)));
    } catch {
      // A missing or unreadable sitemap isn't an error here; the audit reports it.
    }
  }

  const homeUrl = new URL(home.url);
  homeUrl.hash = "";
  candidates.delete(homeUrl.toString());
  const others = withoutCopies([...candidates], homeUrl.toString()).filter((url) => classify(url, siteLanguages) !== "home" && (localeOf(url, bareHost(site.hostname)).rest !== "/"));
  const chosen = choosePages(others, maxPages - 1, siteLanguages);

  const pages: SitePage[] = [];
  const failed: LearnResult["failed"] = [];
  const toPage = (url: string, html: string): SitePage => {
    const readable = readablePage(html);
    return {
      url,
      kind: classify(url, siteLanguages),
      title: readable.title,
      description: readable.description,
      headings: mainHeadings(html),
      text: mainText(html),
      lang: htmlLanguages(html).lang,
      fetchedAt: now,
    };
  };
  pages.push({ ...toPage(homeUrl.toString(), home.html), kind: "home" });
  options.onPage?.(pages[0]);
  for (const url of chosen) {
    try {
      const page = await fetcher(url);
      if (pages.some((existing) => existing.url === page.url)) continue;
      pages.push(toPage(page.url, page.html));
      options.onPage?.(pages.at(-1)!);
    } catch (error) {
      failed.push({ url, reason: errorText(error) });
    }
  }

  const languages = [
    ...new Set([homeLanguages.lang, ...homeLanguages.alternates, ...pages.map((page) => page.lang)].filter((code): code is string => Boolean(code))),
  ];
  return { site: site.toString(), pages, failed, languages, found: candidates.size, foundPages: [...candidates].sort().slice(0, 500) };
}
