import { classify } from "../site.ts";
import { sitemapUrls } from "../site.ts";
import { BROWSER_UA, type AuditFetcher, type HttpOptions, type HttpResult } from "./http.ts";
import { FACTS_VERSION, readPage, type PageFacts } from "./page.ts";
import { CRAWLERS, parseRobots, type Robots } from "./robots.ts";

/**
 * Crawls a site the way a search engine starts: robots.txt, then the
 * sitemaps, then the pages, following links from the home page outwards
 * (breadth first) and adding the sitemap's pages, up to a limit. Only
 * pages on the site's own host (with or without www) are fetched.
 *
 * Given the last crawl, it asks the server for each page only if it has
 * changed (If-None-Match, If-Modified-Since), so a crawl of an unchanged
 * site transfers almost nothing, and it checks again every page the last
 * crawl found, so pages that went missing are noticed. It keeps a steady
 * pace, slows down when the server asks (429, 503, Retry-After), stops
 * at a time limit, and when the site is bigger than the limit it fetches
 * the pages that matter most first.
 */

export type RobotsFile =
  | { state: "present"; status: number; robots: Robots; text: string }
  | { state: "missing"; status: number }
  | { state: "error"; status: number; error?: string }
  | { state: "html"; status: number };

export type SitemapFile = {
  url: string;
  status: number;
  urls: number;
  kind: "urlset" | "index" | "invalid" | "unreachable" | "compressed";
  error?: string;
  etag?: string;
  lastModified?: string;
  /** What it lists: page addresses (urlset) or sitemap addresses (index). */
  listed?: string[];
};

/** How a page was found: by following links, from a sitemap, from the last crawl, or named by another page as its canonical or language version. */
export type PageSource = "links" | "sitemap" | "earlier crawl" | "referenced" | "published";

export type CrawledPage = {
  url: string;
  finalUrl: string;
  status: number;
  redirects: { url: string; status: number }[];
  contentType: string;
  xRobotsTag?: string;
  error?: string;
  /** Read only for HTML pages that answered 200. */
  facts?: PageFacts;
  depth: number;
  inSitemap: boolean;
  source?: PageSource;
  etag?: string;
  lastModified?: string;
  fetchedAt?: string;
  /** How long the server took, in milliseconds, and the page's size in bytes (as last read, when unchanged). */
  ms?: number;
  bytes?: number;
  /** The server said it hadn't changed since the last crawl (304): what was read then is kept. */
  unchanged?: boolean;
  /** Key pages whose subject this page names without linking to them, found when its text was last read. */
  mentions?: string[];
};

export type CrawlerProbe = { token: string; status: number; challenge: boolean; words: number | null; error?: string };

export type CrawlRequests = {
  /** Requests made, and how many pages the server said were as the last crawl left them ("not modified"). */
  made: number;
  notModified: number;
  bytes: number;
  /** Times the server asked us to slow down. */
  slowDowns: number;
  /** Why the crawl stopped early, if it did. */
  stopped: "time" | "server" | null;
  seconds: number;
  /** The pace kept, in requests a second (null: no pace, as in tests). */
  perSecond: number | null;
  /** Pages taken as read from a crawl stopped at its time limit (carryOn), without asking again. */
  carried?: number;
};

export type CrawlResult = {
  site: string;
  local: boolean;
  startedAt: string;
  robots: RobotsFile;
  sitemaps: SitemapFile[];
  /** Page addresses the sitemaps list. */
  sitemapPages: string[];
  pages: CrawledPage[];
  /** Links found to each address (target → pages linking to it). */
  linkedFrom: Record<string, string[]>;
  /** Same-site addresses found but not fetched (over the limit). */
  notFetched: number;
  /** The home page fetched as a browser, then as each crawler that fetches pages. */
  probes: { browser: CrawlerProbe; crawlers: CrawlerProbe[] };
  /** For an https site: what plain http:// gives. */
  httpRedirect: { status: number; to: string | null } | null;
  requests?: CrawlRequests;
  /** A made-up address on the site and what it answered: a missing page should say 404. */
  missing?: { url: string; status: number; finalUrl: string } | null;
  /** A sample of the links to other sites, checked: how many, and those that lead nowhere. */
  outgoing?: { checked: number; broken: { url: string; status: number; error?: string; from: string[] }[] } | null;
};

/** What the crawler takes from the last crawl. */
export type PreviousCrawl = Pick<CrawlResult, "site" | "pages" | "sitemaps">;

export type CrawlClock = { now(): number; sleep(ms: number): Promise<void> };

export type CrawlOptions = {
  fetch: AuditFetcher;
  maxPages?: number;
  concurrency?: number;
  local?: boolean;
  now?: Date;
  previous?: PreviousCrawl | null;
  /**
   * A crawl of the same site that stopped at its time limit: the pages it
   * read are taken as read, without asking again, so this crawl carries on
   * where that one stopped (the home page, robots.txt and the sitemaps are
   * read again).
   */
  carryOn?: PreviousCrawl | null;
  /** Requests a second at most; leave out for no pace (a fake web in tests). */
  perSecond?: number;
  /** Stop fetching pages after this long (the crawlers' check of the home page still runs). */
  timeLimitMs?: number;
  /** When the site is over the limit: higher means fetched sooner (from search data, say). */
  importance?: (url: string) => number;
  clock?: CrawlClock;
  /** How many links to other sites to check (the ones most linked first); none unless asked. */
  outgoing?: number;
  /** Pages the kit published: always fetched, even past the page limit, so each is checked. */
  extra?: string[];
  /** Told how many pages have been read so far, after each one (a service shows it while the crawl runs). A callback that throws is ignored. */
  onPage?: (pages: number) => void;
};

export const DEFAULT_AUDIT_PAGES = 500;
export const MAX_AUDIT_PAGES = 5000;
export const DEFAULT_TIME_LIMIT_MS = 30 * 60_000;
/** The pace for real sites: polite for a small business's server. */
export const DEFAULT_PER_SECOND = { remote: 4, local: 50 } as const;
const MAX_SITEMAP_FILES = 50;
const MAX_SITEMAP_URLS = 50_000;
const MAX_SLOW_DOWNS = 6;
const MAX_WAIT_MS = 60_000;

export const ASSET = /\.(pdf|jpe?g|png|gif|svg|webp|avif|ico|zip|gz|xml|json|css|js|mjs|map|mp4|webm|mp3|wav|txt|docx?|xlsx?|pptx?|woff2?|ttf|eot|rss|atom)$/i;
const CHALLENGE = /cf-chl|challenge-platform|cf_chl_opt|just a moment\.\.\.|attention required|checking your browser|captcha|px-captcha|ddos-guard|access denied|request unsuccessful\. incapsula|sucuri website firewall/i;

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, "");

/** One form per page address: no fragment, no trailing ? */
export function pageKey(url: string) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.toString().replace(/\?$/, "");
  } catch {
    return url;
  }
}

/** Whether an address is on the site (its host, with or without www, over http or https). */
export function onSiteOf(site: string) {
  const host = bareHost(new URL(site).host);
  return (url: string) => {
    try {
      const parsed = new URL(url);
      return (parsed.protocol === "http:" || parsed.protocol === "https:") && bareHost(parsed.host) === host;
    } catch {
      return false;
    }
  };
}

/**
 * Links between the site's pages (target → the pages linking to it), from
 * the links each page read: the same whether worked out during a crawl or
 * from a crawl kept on file.
 */
export function linkMap(site: string, pages: CrawledPage[]): Record<string, string[]> {
  const onSite = onSiteOf(site);
  const map = new Map<string, Set<string>>();
  for (const page of pages) {
    if (!page.facts || page.source === "referenced") continue;
    for (const link of page.facts.links) {
      if (!onSite(link)) continue;
      const key = pageKey(link);
      if (ASSET.test(new URL(key).pathname)) continue;
      const sources = map.get(key) ?? new Set<string>();
      sources.add(page.finalUrl);
      map.set(key, sources);
    }
  }
  // Sorted, so the list doesn't depend on which page happened to arrive first.
  return Object.fromEntries([...map.entries()].map(([target, sources]) => [target, [...sources].sort()]));
}

const isHtml = (result: HttpResult) => /html/i.test(result.headers["content-type"] ?? "") || (!result.headers["content-type"] && /<html|<!doctype html/i.test(result.body.slice(0, 500)));

export function isChallenge(result: HttpResult) {
  return result.status === 403 || result.status === 429 || (result.status === 503 && CHALLENGE.test(result.body)) || (result.status < 400 && CHALLENGE.test(result.body.slice(0, 20_000)) && /<title>[^<]*(just a moment|attention required|access denied|captcha)/i.test(result.body));
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>, stop: () => boolean = () => false) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length && !stop()) await work(items[next++]);
    }),
  );
}

/** Seconds (or an HTTP date) from Retry-After, as milliseconds. */
function retryAfter(value: string | undefined, now: number) {
  if (!value) return null;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

/** Pages whose subject other pages may name: what's offered, compared, priced, proven. */
const SUBJECT_KINDS = new Set(["offer", "compare", "pricing", "proof", "audience", "faq"]);
const GENERIC = /^(?:our |the |all )?(?:services?|products?|pricing|prices|plans(?: and pricing)?|about(?: us)?|contact(?: us)?|faqs?|frequently asked questions|get started|home|blog|case studies|customers|resources|features|solutions|industries|who we help|how it works|why us)$/;

/** What a key page is about, in the words other pages would use: its main heading (or title) when that is two to five words and not a generic label. */
export function subjectOf(page: Pick<CrawledPage, "facts">): string | null {
  const facts = page.facts;
  if (!facts) return null;
  for (const candidate of [facts.h1[0] ?? "", (facts.titles[0] ?? "").split(/\s[|–—-]\s|:\s/)[0]]) {
    const clean = candidate.toLowerCase().replace(/[^\p{L}\p{N}' -]/gu, " ").replace(/\s+/g, " ").trim();
    const words = clean.split(" ").filter(Boolean);
    if (words.length >= 2 && words.length <= 5 && !GENERIC.test(clean)) return clean;
  }
  return null;
}

/**
 * Pages that name a key page's subject in their text without linking to
 * it. Read from the text in hand; a page unchanged since the last crawl
 * (whose text isn't kept) keeps what was found when it was last read.
 */
export function findMentions(pages: CrawledPage[]) {
  const subjects = new Map<string, string>();
  for (const page of pages) {
    if (page.status !== 200 || !page.facts || page.depth === 0 || !SUBJECT_KINDS.has(classify(page.finalUrl))) continue;
    const subject = subjectOf(page);
    if (subject && !subjects.has(subject)) subjects.set(subject, page.finalUrl);
    if (subjects.size >= 50) break;
  }
  if (!subjects.size) return;
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${[...subjects.keys()].sort((a, b) => b.length - a.length).map(escape).join("|")})(?![\\p{L}\\p{N}])`, "gu");
  const finalOf = new Map(pages.map((page) => [page.url, page.finalUrl]));
  for (const page of pages) {
    if (!page.facts || page.status !== 200 || (page.unchanged && !page.facts.visibleText)) continue;
    const linked = new Set(page.facts.links.map((link) => finalOf.get(pageKey(link)) ?? pageKey(link)));
    const found = new Set<string>();
    for (const match of page.facts.visibleText.matchAll(pattern)) {
      const target = subjects.get(match[1]);
      if (target && target !== page.finalUrl && !linked.has(target)) found.add(target);
    }
    if (found.size) page.mentions = [...found].slice(0, 10);
    else delete page.mentions;
  }
}

/** The weight of a kind of page when choosing what to fetch first. */
const KIND_WEIGHT: Record<string, number> = { home: 100, pricing: 60, offer: 50, compare: 40, about: 30, proof: 30, faq: 25, audience: 25, contact: 15, blog: 5, other: 10 };

const conditional = (page: CrawledPage | undefined): Record<string, string> | null => {
  // A page read by an older version is read again, so every page has the same facts.
  if (!page || page.status !== 200 || page.redirects.length || !page.facts || page.facts.version !== FACTS_VERSION) return null;
  const headers: Record<string, string> = {};
  if (page.etag) headers["if-none-match"] = page.etag;
  if (page.lastModified) headers["if-modified-since"] = page.lastModified;
  return Object.keys(headers).length ? headers : null;
};

export async function crawlSite(start: string, options: CrawlOptions): Promise<CrawlResult> {
  const maxPages = Math.max(1, Math.min(options.maxPages ?? DEFAULT_AUDIT_PAGES, MAX_AUDIT_PAGES));
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, 8));
  const clock: CrawlClock = options.clock ?? { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };
  const began = clock.now();
  const deadline = began + (options.timeLimitMs ?? DEFAULT_TIME_LIMIT_MS);
  const previous = options.previous ?? null;
  const before = new Map<string, CrawledPage>((previous?.pages ?? []).map((page) => [page.url, page]));
  const carried = new Map<string, CrawledPage>((options.carryOn?.pages ?? []).map((page) => [page.url, page]));

  /* ---------- Fetching, at a steady pace ---------- */

  const requests: CrawlRequests = { made: 0, notModified: 0, bytes: 0, slowDowns: 0, stopped: null, seconds: 0, perSecond: options.perSecond ?? null };
  let gap = options.perSecond ? 1000 / options.perSecond : 0;
  let nextSlot = began;
  let pausedUntil = 0;
  const slot = async () => {
    for (;;) {
      const now = clock.now();
      if (pausedUntil > now) {
        await clock.sleep(pausedUntil - now);
        continue;
      }
      const at = Math.max(nextSlot, now);
      nextSlot = at + gap;
      if (at > now) await clock.sleep(at - now);
      if (pausedUntil > clock.now()) continue;
      return;
    }
  };
  const get = async (url: string, request: HttpOptions = {}, retry = true): Promise<HttpResult & { ms: number }> => {
    if (gap || pausedUntil) await slot();
    const started = clock.now();
    const result = await options.fetch(url, request);
    const ms = Math.round(clock.now() - started);
    requests.made += 1;
    requests.bytes += result.body.length;
    const tooFast = result.status === 429 || (result.status === 503 && !CHALLENGE.test(result.body));
    if (tooFast && retry && requests.stopped === null) {
      requests.slowDowns += 1;
      if (requests.slowDowns > MAX_SLOW_DOWNS) {
        requests.stopped = "server";
        return { ...result, ms };
      }
      const wait = Math.min(retryAfter(result.headers["retry-after"], clock.now()) ?? 5000 * requests.slowDowns, MAX_WAIT_MS);
      pausedUntil = Math.max(pausedUntil, clock.now() + wait);
      // Half the pace from here on (four a second if there was none), never slower than one request every four seconds.
      gap = Math.min(gap ? gap * 2 : 250, 4000);
      if (requests.perSecond !== null || gap) requests.perSecond = Math.round((1000 / gap) * 100) / 100;
      return get(url, request, false);
    }
    return { ...result, ms };
  };

  const home = await get(start);
  if (home.status === 0) throw new Error(`Couldn't reach ${start}: ${home.error ?? "no answer"}`);
  const origin = new URL(home.finalUrl);
  const site = `${origin.protocol}//${origin.host}/`;
  const onSite = onSiteOf(site);
  // The last crawl only helps when it was of this site.
  if (previous && bareHost(new URL(previous.site).host) !== bareHost(origin.host)) before.clear();
  if (options.carryOn && bareHost(new URL(options.carryOn.site).host) !== bareHost(origin.host)) carried.clear();

  /* ---------- robots.txt ---------- */

  const robotsResult = await get(new URL("/robots.txt", site).toString(), { accept: "text/plain,*/*;q=0.8" });
  let robots: RobotsFile;
  if (robotsResult.status === 404 || robotsResult.status === 410) robots = { state: "missing", status: robotsResult.status };
  else if (robotsResult.status === 0 || robotsResult.status >= 500) robots = { state: "error", status: robotsResult.status, error: robotsResult.error };
  else if (robotsResult.status >= 400) robots = { state: "missing", status: robotsResult.status };
  else if (/<html|<!doctype html/i.test(robotsResult.body.slice(0, 1000))) robots = { state: "html", status: robotsResult.status };
  else robots = { state: "present", status: robotsResult.status, robots: parseRobots(robotsResult.body), text: robotsResult.body.slice(0, 20_000) };

  /* ---------- Sitemaps: those robots.txt lists, else the usual address ---------- */

  const sitemapQueue = robots.state === "present" && robots.robots.sitemaps.length ? [...robots.robots.sitemaps] : [new URL("/sitemap.xml", site).toString()];
  const sitemaps: SitemapFile[] = [];
  const sitemapPages = new Set<string>();
  const sitemapsBefore = new Map((before.size ? (previous?.sitemaps ?? []) : []).map((file) => [file.url, file]));
  const takePages = (listed: string[]) => {
    for (const page of listed) if (sitemapPages.size < MAX_SITEMAP_URLS && onSite(page)) sitemapPages.add(pageKey(page));
  };
  while (sitemapQueue.length && sitemaps.length < MAX_SITEMAP_FILES) {
    const url = sitemapQueue.shift()!;
    if (sitemaps.some((file) => file.url === url)) continue;
    if (/\.gz$/i.test(url)) {
      sitemaps.push({ url, status: 0, urls: 0, kind: "compressed" });
      continue;
    }
    const earlier = sitemapsBefore.get(url);
    const ifChanged: Record<string, string> = {};
    if (earlier?.listed && (earlier.kind === "urlset" || earlier.kind === "index")) {
      if (earlier.etag) ifChanged["if-none-match"] = earlier.etag;
      if (earlier.lastModified) ifChanged["if-modified-since"] = earlier.lastModified;
    }
    const result = await get(url, { accept: "application/xml,text/xml,*/*;q=0.8", ...(Object.keys(ifChanged).length ? { headers: ifChanged } : {}) });
    if (result.status === 304 && earlier?.listed) {
      sitemaps.push({ ...earlier, status: 200 });
      if (earlier.kind === "index") sitemapQueue.push(...earlier.listed);
      else takePages(earlier.listed);
      continue;
    }
    if (result.status !== 200) {
      sitemaps.push({ url, status: result.status, urls: 0, kind: "unreachable", error: result.error });
      continue;
    }
    const body = result.body.replace(/^﻿/, "");
    if (!/<(urlset|sitemapindex)\b/i.test(body)) {
      sitemaps.push({ url, status: result.status, urls: 0, kind: "invalid", error: /<html/i.test(body) ? "an HTML page, not a sitemap" : "not sitemap XML" });
      continue;
    }
    const validators = { ...(result.headers.etag ? { etag: result.headers.etag } : {}), ...(result.headers["last-modified"] ? { lastModified: result.headers["last-modified"] } : {}) };
    const listed = sitemapUrls(body);
    if (listed.sitemaps.length) {
      sitemaps.push({ url, status: result.status, urls: listed.sitemaps.length, kind: "index", ...validators, listed: listed.sitemaps });
      sitemapQueue.push(...listed.sitemaps);
      continue;
    }
    const own = listed.pages.filter(onSite).map(pageKey).slice(0, MAX_SITEMAP_URLS);
    sitemaps.push({ url, status: result.status, urls: listed.pages.length, kind: "urlset", ...validators, listed: own });
    takePages(own);
  }

  /* ---------- Pages: breadth first from the home page, then the sitemap's, then the last crawl's ---------- */

  const pages = new Map<string, CrawledPage>();
  const inbound = new Map<string, number>();
  const seen = new Set<string>();
  const homeKey = pageKey(home.finalUrl);
  seen.add(homeKey);
  seen.add(pageKey(start));
  const sitemapList = [...sitemapPages];
  let depth = 0;
  let notFetched = 0;
  const outOfTime = () => {
    if (requests.stopped) return true;
    if (clock.now() > deadline) requests.stopped = "time";
    return requests.stopped !== null;
  };
  const importance = (url: string) =>
    (options.importance?.(url) ?? 0) + (KIND_WEIGHT[classify(url)] ?? 10) + Math.min(inbound.get(url) ?? 0, 50) + (sitemapPages.has(url) ? 5 : 0);

  const told = () => {
    try {
      options.onPage?.(pages.size);
    } catch {
      // Only a report of progress: the crawl goes on.
    }
  };
  const record = (url: string, result: HttpResult & { ms: number }, level: number, source: PageSource) => {
    const earlier = before.get(url);
    const common = { depth: level, inSitemap: sitemapPages.has(url), source, fetchedAt: new Date(clock.now()).toISOString(), ms: result.ms };
    if (result.status === 304 && earlier) {
      const page: CrawledPage = { ...earlier, ...common, unchanged: true };
      requests.notModified += 1;
      pages.set(url, page);
      told();
      return page;
    }
    const contentType = result.headers["content-type"] ?? "";
    const page: CrawledPage = {
      url,
      finalUrl: pageKey(result.finalUrl),
      status: result.status,
      redirects: result.redirects,
      contentType,
      ...(result.headers["x-robots-tag"] ? { xRobotsTag: result.headers["x-robots-tag"] } : {}),
      ...(result.error ? { error: result.error } : {}),
      ...common,
      bytes: result.body.length,
      ...(result.headers.etag ? { etag: result.headers.etag } : {}),
      ...(result.headers["last-modified"] ? { lastModified: result.headers["last-modified"] } : {}),
    };
    if (result.status === 200 && isHtml(result) && onSite(result.finalUrl)) page.facts = readPage(result.body, result.finalUrl);
    pages.set(url, page);
    told();
    return page;
  };
  const fetchPage = async (url: string, level: number, source: PageSource) => {
    const kept = carried.get(url);
    if (kept) {
      requests.carried = (requests.carried ?? 0) + 1;
      const page: CrawledPage = { ...kept, depth: level, source };
      pages.set(url, page);
      told();
      return page;
    }
    const headers = conditional(before.get(url));
    return record(url, await get(url, headers ? { headers } : {}), level, source);
  };

  const addLinks = (page: CrawledPage, next: string[]) => {
    for (const link of page.facts?.links ?? []) {
      if (!onSite(link)) continue;
      const key = pageKey(link);
      const parsed = new URL(key);
      if (ASSET.test(parsed.pathname)) continue;
      inbound.set(key, (inbound.get(key) ?? 0) + 1);
      // Addresses with query strings multiply endlessly (filters, tracking); follow them only from the sitemap.
      if (parsed.search && !sitemapPages.has(key)) continue;
      if (!seen.has(key)) {
        seen.add(key);
        next.push(key);
      }
    }
  };

  // The home page is already fetched (in full: its links are needed, and it's one page). It is filed under
  // its final address, so the hops from the address typed (example.com to www.example.com) aren't its own.
  let frontier: string[] = [];
  addLinks(record(homeKey, { ...home, redirects: [] }, 0, "links"), frontier);
  const earlierPages = [...before.values()].map((page) => page.url).filter((url) => onSite(url) && !ASSET.test(new URL(url).pathname));
  let source: PageSource = "links";
  while (pages.size < maxPages && !outOfTime()) {
    depth += 1;
    // Once links run out, add sitemap pages not yet seen, then the pages the last crawl found.
    if (!frontier.length) {
      const fromSitemap = sitemapList.filter((url) => !seen.has(url));
      const fromBefore = earlierPages.filter((url) => !seen.has(url) && !sitemapPages.has(url));
      const fresh = fromSitemap.length ? fromSitemap : fromBefore;
      if (!fresh.length) break;
      source = fromSitemap.length ? "sitemap" : "earlier crawl";
      for (const url of fresh) seen.add(url);
      frontier = fresh;
    }
    const room = maxPages - pages.size;
    if (frontier.length > room) frontier = [...frontier].sort((a, b) => importance(b) - importance(a));
    const batch = frontier.slice(0, room);
    notFetched += frontier.length - batch.length;
    const next: string[] = [];
    const level = depth;
    const found = source;
    let done = 0;
    await pool(
      batch,
      concurrency,
      async (url) => {
        const page = await fetchPage(url, level, found);
        done += 1;
        if (page.facts) {
          if (page.finalUrl !== url && !pages.has(page.finalUrl)) seen.add(page.finalUrl);
          addLinks(page, next);
        }
      },
      outOfTime,
    );
    notFetched += batch.length - done;
    frontier = next;
    if (found !== "links" && !next.length) source = "links";
  }
  notFetched += frontier.length + sitemapList.filter((url) => !seen.has(url)).length;

  // Addresses pages name as their canonical or language versions: checked even when nothing links to them.
  const referenced = [
    ...new Set(
      [...pages.values()]
        .flatMap((page) => [...(page.facts?.canonicals ?? []), ...(page.facts?.hreflang.map((item) => item.href) ?? [])])
        .filter(onSite)
        .map(pageKey)
        .filter((url) => !seen.has(url) && !ASSET.test(new URL(url).pathname)),
    ),
  ].slice(0, 50);
  await pool(
    referenced,
    concurrency,
    async (url) => {
      seen.add(url);
      await fetchPage(url, depth + 1, "referenced");
    },
    outOfTime,
  );

  // The home page as a browser and as each crawler that fetches pages; "not modified" means it got the page.
  const homePage = pages.get(homeKey);
  const homeHeaders: Record<string, string> | null = homePage?.etag ? { "if-none-match": homePage.etag } : homePage?.lastModified ? { "if-modified-since": homePage.lastModified } : null;
  const probe = async (token: string, userAgent: string): Promise<CrawlerProbe> => {
    const result = await get(home.finalUrl, { userAgent, ...(homeHeaders ? { headers: homeHeaders } : {}) }, false);
    if (result.status === 304) return { token, status: 200, challenge: false, words: homePage?.facts?.words ?? null };
    const words = result.status === 200 && isHtml(result) ? readPage(result.body, result.finalUrl).words : null;
    return { token, status: result.status, challenge: isChallenge(result), words, ...(result.error ? { error: result.error } : {}) };
  };
  // A server that asked the crawl to stop isn't sent the crawlers' check either.
  const refused = requests.stopped === "server";
  const browser = refused ? { token: "browser", status: 0, challenge: false, words: null, error: "not checked: the site asked the crawl to stop" } : await probe("browser", BROWSER_UA);
  const crawlers: CrawlerProbe[] = [];
  await pool(
    refused ? [] : CRAWLERS.filter((crawler) => crawler.userAgent),
    3,
    async (crawler) => {
      crawlers.push(await probe(crawler.token, crawler.userAgent!));
    },
  );
  crawlers.sort((a, b) => CRAWLERS.findIndex((item) => item.token === a.token) - CRAWLERS.findIndex((item) => item.token === b.token));

  let httpRedirect: CrawlResult["httpRedirect"] = null;
  if (origin.protocol === "https:" && !options.local && !refused) {
    const plain = await get(`http://${origin.host}/`, {}, false);
    httpRedirect = { status: plain.redirects[0]?.status ?? plain.status, to: plain.redirects.length ? plain.finalUrl : null };
  }

  // Published pages the crawl didn't reach: fetched anyway (they're few), so each is checked.
  const extra = [...new Set((options.extra ?? []).map(pageKey))].filter((url) => onSite(url) && !seen.has(url)).slice(0, 50);
  if (extra.length && !refused && !outOfTime()) {
    for (const url of extra) seen.add(url);
    await pool(extra, concurrency, async (url) => {
      await fetchPage(url, depth + 1, "published");
    });
  }

  // A made-up address: a site that answers it with a page tells crawlers that missing pages exist.
  let missing: CrawlResult["missing"] = null;
  if (!refused) {
    const made = `${origin.origin}/answerkit-check-${Math.random().toString(36).slice(2, 10)}`;
    const result = await get(made, {}, false);
    missing = { url: made, status: result.status, finalUrl: pageKey(result.finalUrl) };
  }

  const crawled = [...pages.values()];
  findMentions(crawled);

  // Links to other sites, the ones most linked first: those that answer 404 or 410, or whose host doesn't exist.
  let outgoing: CrawlResult["outgoing"] = null;
  if (options.outgoing && !outOfTime()) {
    const from = new Map<string, string[]>();
    for (const page of crawled) {
      for (const link of page.facts?.links ?? []) {
        if (!/^https?:\/\//i.test(link) || onSite(link)) continue;
        from.set(link, [...(from.get(link) ?? []), page.url]);
      }
    }
    const sample = [...from.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, options.outgoing);
    const broken: NonNullable<CrawlResult["outgoing"]>["broken"] = [];
    await pool(sample, 4, async ([url, sources]) => {
      const result = await options.fetch(url, { userAgent: BROWSER_UA });
      if (result.status === 404 || result.status === 410 || (result.status === 0 && /ENOTFOUND|EAI_AGAIN/.test(result.error ?? ""))) {
        broken.push({ url, status: result.status, ...(result.error ? { error: result.error } : {}), from: sources.slice(0, 5) });
      }
    });
    outgoing = { checked: sample.length, broken: broken.sort((a, b) => a.url.localeCompare(b.url)) };
  }

  requests.seconds = Math.round((clock.now() - began) / 100) / 10;
  return {
    site,
    local: Boolean(options.local),
    startedAt: (options.now ?? new Date()).toISOString(),
    robots,
    sitemaps,
    sitemapPages: sitemapList,
    pages: crawled,
    linkedFrom: linkMap(site, crawled),
    notFetched,
    probes: { browser, crawlers },
    httpRedirect,
    requests,
    missing,
    outgoing,
  };
}
