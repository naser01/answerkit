import { sitemapUrls } from "../site.ts";
import { BROWSER_UA, type AuditFetcher, type HttpResult } from "./http.ts";
import { readPage, type PageFacts } from "./page.ts";
import { CRAWLERS, parseRobots, type Robots } from "./robots.ts";

/**
 * Crawls a site the way a search engine starts: robots.txt, then the
 * sitemaps, then the pages, following links from the home page outwards
 * (breadth first) and adding the sitemap's pages, up to a limit. Only
 * pages on the site's own host (with or without www) are fetched.
 */

export type RobotsFile =
  | { state: "present"; status: number; robots: Robots; text: string }
  | { state: "missing"; status: number }
  | { state: "error"; status: number; error?: string }
  | { state: "html"; status: number };

export type SitemapFile = { url: string; status: number; urls: number; kind: "urlset" | "index" | "invalid" | "unreachable" | "compressed"; error?: string };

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
};

export type CrawlerProbe = { token: string; status: number; challenge: boolean; words: number | null; error?: string };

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
};

export const DEFAULT_AUDIT_PAGES = 100;
const MAX_SITEMAP_FILES = 10;
const MAX_SITEMAP_URLS = 5000;

const ASSET = /\.(pdf|jpe?g|png|gif|svg|webp|avif|ico|zip|gz|xml|json|css|js|mjs|map|mp4|webm|mp3|wav|txt|docx?|xlsx?|pptx?|woff2?|ttf|eot|rss|atom)$/i;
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

const isHtml = (result: HttpResult) => /html/i.test(result.headers["content-type"] ?? "") || (!result.headers["content-type"] && /<html|<!doctype html/i.test(result.body.slice(0, 500)));

export function isChallenge(result: HttpResult) {
  return result.status === 403 || result.status === 429 || (result.status === 503 && CHALLENGE.test(result.body)) || (result.status < 400 && CHALLENGE.test(result.body.slice(0, 20_000)) && /<title>[^<]*(just a moment|attention required|access denied|captcha)/i.test(result.body));
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) await work(items[next++]);
    }),
  );
}

export async function crawlSite(
  start: string,
  options: { fetch: AuditFetcher; maxPages?: number; concurrency?: number; local?: boolean; now?: Date },
): Promise<CrawlResult> {
  const fetch = options.fetch;
  const maxPages = Math.max(1, Math.min(options.maxPages ?? DEFAULT_AUDIT_PAGES, 1000));
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, 8));

  const home = await fetch(start);
  if (home.status === 0) throw new Error(`Couldn't reach ${start}: ${home.error ?? "no answer"}`);
  const origin = new URL(home.finalUrl);
  const site = `${origin.protocol}//${origin.host}/`;
  const onSite = (url: string) => {
    try {
      const parsed = new URL(url);
      return (parsed.protocol === "http:" || parsed.protocol === "https:") && bareHost(parsed.host) === bareHost(origin.host);
    } catch {
      return false;
    }
  };

  // robots.txt
  const robotsResult = await fetch(new URL("/robots.txt", site).toString(), { accept: "text/plain,*/*;q=0.8" });
  let robots: RobotsFile;
  if (robotsResult.status === 404 || robotsResult.status === 410) robots = { state: "missing", status: robotsResult.status };
  else if (robotsResult.status === 0 || robotsResult.status >= 500) robots = { state: "error", status: robotsResult.status, error: robotsResult.error };
  else if (robotsResult.status >= 400) robots = { state: "missing", status: robotsResult.status };
  else if (/<html|<!doctype html/i.test(robotsResult.body.slice(0, 1000))) robots = { state: "html", status: robotsResult.status };
  else robots = { state: "present", status: robotsResult.status, robots: parseRobots(robotsResult.body), text: robotsResult.body.slice(0, 20_000) };

  // Sitemaps: those robots.txt lists, else the usual address.
  const sitemapQueue = robots.state === "present" && robots.robots.sitemaps.length ? [...robots.robots.sitemaps] : [new URL("/sitemap.xml", site).toString()];
  const declared = robots.state === "present" && robots.robots.sitemaps.length > 0;
  const sitemaps: SitemapFile[] = [];
  const sitemapPages = new Set<string>();
  while (sitemapQueue.length && sitemaps.length < MAX_SITEMAP_FILES) {
    const url = sitemapQueue.shift()!;
    if (sitemaps.some((file) => file.url === url)) continue;
    if (/\.gz$/i.test(url)) {
      sitemaps.push({ url, status: 0, urls: 0, kind: "compressed" });
      continue;
    }
    const result = await fetch(url, { accept: "application/xml,text/xml,*/*;q=0.8" });
    if (result.status !== 200) {
      sitemaps.push({ url, status: result.status, urls: 0, kind: "unreachable", error: result.error });
      continue;
    }
    const body = result.body.replace(/^﻿/, "");
    if (!/<(urlset|sitemapindex)\b/i.test(body)) {
      sitemaps.push({ url, status: result.status, urls: 0, kind: "invalid", error: /<html/i.test(body) ? "an HTML page, not a sitemap" : "not sitemap XML" });
      continue;
    }
    const listed = sitemapUrls(body);
    if (listed.sitemaps.length) {
      sitemaps.push({ url, status: result.status, urls: listed.sitemaps.length, kind: "index" });
      sitemapQueue.push(...listed.sitemaps);
      continue;
    }
    sitemaps.push({ url, status: result.status, urls: listed.pages.length, kind: "urlset" });
    for (const page of listed.pages) if (sitemapPages.size < MAX_SITEMAP_URLS && onSite(page)) sitemapPages.add(pageKey(page));
  }
  // A sitemap at /sitemap.xml that robots.txt doesn't mention is still found by most crawlers.
  if (!declared && !sitemaps.some((file) => file.kind === "urlset" || file.kind === "index")) {
    // Nothing more to try: reported as no sitemap.
  }

  // Pages, breadth first from the home page, then the sitemap's.
  const pages = new Map<string, CrawledPage>();
  const linkedFrom = new Map<string, Set<string>>();
  const seen = new Set<string>();
  const homeKey = pageKey(home.finalUrl);
  let frontier: string[] = [homeKey];
  seen.add(homeKey);
  seen.add(pageKey(start));
  const sitemapList = [...sitemapPages];
  let depth = 0;
  let notFetched = 0;

  const record = (url: string, result: HttpResult, level: number) => {
    const contentType = result.headers["content-type"] ?? "";
    const page: CrawledPage = {
      url,
      finalUrl: pageKey(result.finalUrl),
      status: result.status,
      redirects: result.redirects,
      contentType,
      ...(result.headers["x-robots-tag"] ? { xRobotsTag: result.headers["x-robots-tag"] } : {}),
      ...(result.error ? { error: result.error } : {}),
      depth: level,
      inSitemap: sitemapPages.has(url),
    };
    if (result.status === 200 && isHtml(result) && onSite(result.finalUrl)) page.facts = readPage(result.body, result.finalUrl);
    pages.set(url, page);
    return page;
  };

  const addLinks = (from: string, page: CrawledPage, next: string[]) => {
    for (const link of page.facts?.links ?? []) {
      if (!onSite(link)) continue;
      const key = pageKey(link);
      const parsed = new URL(key);
      if (ASSET.test(parsed.pathname)) continue;
      const sources = linkedFrom.get(key) ?? new Set<string>();
      sources.add(from);
      linkedFrom.set(key, sources);
      // Addresses with query strings multiply endlessly (filters, tracking); follow them only from the sitemap.
      if (parsed.search && !sitemapPages.has(key)) continue;
      if (!seen.has(key)) {
        seen.add(key);
        next.push(key);
      }
    }
  };

  // The home page is already fetched.
  addLinks(homeKey, record(homeKey, home, 0), (frontier = []));
  while (pages.size < maxPages) {
    depth += 1;
    // Once links run out at this depth, add sitemap pages not yet seen.
    if (!frontier.length) {
      const fromSitemap = sitemapList.filter((url) => !seen.has(url));
      if (!fromSitemap.length) break;
      for (const url of fromSitemap) seen.add(url);
      frontier = fromSitemap;
    }
    const batch = frontier.slice(0, maxPages - pages.size);
    notFetched += frontier.length - batch.length;
    const next: string[] = [];
    await pool(batch, concurrency, async (url) => {
      const result = await fetch(url);
      const page = record(url, result, depth);
      if (page.facts) {
        const finalKey = page.finalUrl;
        if (finalKey !== url && !pages.has(finalKey)) seen.add(finalKey);
        addLinks(finalKey, page, next);
      }
    });
    frontier = next;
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
  await pool(referenced, concurrency, async (url) => {
    seen.add(url);
    record(url, await fetch(url), depth + 1);
  });

  // The home page as a browser and as each crawler that fetches pages.
  const probe = async (token: string, userAgent: string): Promise<CrawlerProbe> => {
    const result = await fetch(home.finalUrl, { userAgent });
    const words = result.status === 200 && isHtml(result) ? readPage(result.body, result.finalUrl).words : null;
    return { token, status: result.status, challenge: isChallenge(result), words, ...(result.error ? { error: result.error } : {}) };
  };
  const browser = await probe("browser", BROWSER_UA);
  const crawlers: CrawlerProbe[] = [];
  await pool(
    CRAWLERS.filter((crawler) => crawler.userAgent),
    3,
    async (crawler) => {
      crawlers.push(await probe(crawler.token, crawler.userAgent!));
    },
  );
  crawlers.sort((a, b) => CRAWLERS.findIndex((item) => item.token === a.token) - CRAWLERS.findIndex((item) => item.token === b.token));

  let httpRedirect: CrawlResult["httpRedirect"] = null;
  if (origin.protocol === "https:" && !options.local) {
    const plain = await fetch(`http://${origin.host}/`);
    httpRedirect = { status: plain.redirects[0]?.status ?? plain.status, to: plain.redirects.length ? plain.finalUrl : null };
  }

  return {
    site,
    local: Boolean(options.local),
    startedAt: (options.now ?? new Date()).toISOString(),
    robots,
    sitemaps,
    sitemapPages: sitemapList,
    pages: [...pages.values()],
    linkedFrom: Object.fromEntries([...linkedFrom.entries()].map(([target, sources]) => [target, [...sources]])),
    notFetched,
    probes: { browser, crawlers },
    httpRedirect,
  };
}
