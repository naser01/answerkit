import { createHash } from "node:crypto";
import { mainText } from "../site.ts";

/**
 * What the audit reads from one HTML page, as the page arrives from the
 * server (before any JavaScript runs, which is what most crawlers see).
 */
export type JsonLdBlock = { raw: string; value?: unknown; error?: string };

/** Bumped when readPage reads more: a page kept from a crawl with older facts is fetched in full again. */
export const FACTS_VERSION = 2;

export type PageFacts = {
  version?: number;
  titles: string[];
  descriptions: string[];
  /** Absolute canonical addresses (normally one). */
  canonicals: string[];
  /** Meta robots tags: name (robots, googlebot, gptbot ...) and content, lowercased. */
  robotsMeta: { name: string; content: string }[];
  h1: string[];
  lang: string | null;
  hreflang: { lang: string; href: string }[];
  /** Links on the page, absolute, without fragments. */
  links: string[];
  /** Words of main content (navigation, header and footer left out). */
  words: number;
  /** A short checksum of the main content's words: the same when the content is the same. */
  fingerprint: string;
  /** All visible text on the page, lowercased, for checking structured data against. */
  visibleText: string;
  /** Signs the content is only drawn by JavaScript. */
  jsShell: boolean;
  jsonLd: JsonLdBlock[];
  /** Microdata or RDFa markup is present (not checked further). */
  otherMarkup: boolean;
  /** Images in the page, those with no alt attribute at all (alt="" is a decorative image, and fine), and a few of those. */
  images?: { count: number; noAlt: number; examples: string[] };
  /** The picture shown when the page is shared or cited (og:image, twitter:image). */
  shareImage?: string | null;
  /** The page's own scripts and stylesheets on the same host, as paths (for robots.txt). */
  resources?: string[];
  /** Second- and third-level headings, in order. */
  headings?: { level: number; text: string }[];
  tables?: number;
  /** Dates the page states (structured data, meta tags, <time>), as YYYY-MM-DD. */
  dates?: { published: string | null; modified: string | null };
  /** Who wrote it, where the page says so. */
  author?: string | null;
  /** Prices in the main text, as written ("$29", "1,299 EUR"). */
  prices?: string[];
  /** The main text's opening, after the main heading. */
  opening?: string;
  /** A similarity hash of the main text (64 bits as hex): near-copies differ in few bits. */
  simhash?: string;
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decodeEntities(text: string) {
  return text
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match);
}

/** The attributes of one tag, names lowercased, values decoded. */
export function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const inner = tag.replace(/^<\s*[a-z0-9-]+/i, "").replace(/\/?>$/, "");
  for (const match of inner.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    out[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return out;
}

/** Every opening tag of a kind, including attributes whose quoted values contain ">". */
function tags(html: string, name: string): Record<string, string>[] {
  const pattern = new RegExp(`<${name}\\b(?:[^>"']|"[^"]*"|'[^']*')*>`, "gi");
  return [...html.matchAll(pattern)].map((match) => attributes(match[0]));
}

const textOf = (fragment: string) =>
  decodeEntities(fragment.replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();

const resolve = (href: string, base: string) => {
  try {
    const url = new URL(href.trim(), base);
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
};

export function readPage(html: string, url: string): PageFacts {
  const head = html.match(/<head\b[\s\S]*?<\/head>/i)?.[0] ?? html;
  const withoutCode = html.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");
  // A <base href> changes how relative links resolve.
  const baseHref = tags(head, "base").find((tag) => tag.href)?.href;
  const base = (baseHref && resolve(baseHref, url)) || url;

  const titles = [...head.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)].map((match) => textOf(match[1]));
  const metas = tags(head, "meta");
  const descriptions = metas.filter((tag) => (tag.name ?? "").toLowerCase() === "description").map((tag) => (tag.content ?? "").trim());
  const robotsMeta = metas
    .filter((tag) => tag.name && /^(robots|googlebot|bingbot|gptbot|oai-searchbot|chatgpt-user|perplexitybot|claudebot)$/i.test(tag.name))
    .map((tag) => ({ name: tag.name.toLowerCase(), content: (tag.content ?? "").toLowerCase() }));
  const linkTags = tags(head, "link");
  const canonicals = linkTags
    .filter((tag) => (tag.rel ?? "").toLowerCase().split(/\s+/).includes("canonical") && tag.href)
    .map((tag) => resolve(tag.href, base))
    .filter((href): href is string => Boolean(href));
  const hreflang = linkTags
    .filter((tag) => (tag.rel ?? "").toLowerCase().split(/\s+/).includes("alternate") && tag.hreflang && tag.href)
    .map((tag) => ({ lang: tag.hreflang.toLowerCase(), href: resolve(tag.href, base) ?? tag.href }));
  const lang = tags(html, "html")[0]?.lang?.trim().toLowerCase() || null;

  const h1 = [...withoutCode.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((match) => textOf(match[1]));
  const links = [
    ...new Set(
      tags(withoutCode, "a")
        .map((tag) => tag.href)
        .filter((href) => href && !/^(#|mailto:|tel:|javascript:|data:)/i.test(href.trim()))
        .map((href) => resolve(href, base))
        .filter((href): href is string => Boolean(href)),
    ),
  ];

  const main = mainText(html, 400_000);
  const wordList = main.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
  const words = wordList.length;
  const fingerprint = createHash("sha256").update(wordList.join(" ").toLowerCase()).digest("hex").slice(0, 16);
  const body = withoutCode.match(/<body\b[\s\S]*<\/body>/i)?.[0] ?? withoutCode;
  const visibleText = textOf(body).toLowerCase().slice(0, 300_000);

  const emptyRoot = /<div\b[^>]*\bid=["'](root|app|__next|__nuxt|svelte|q-app)["'][^>]*>\s*<\/div>/i.test(html) || /<app-root\b[^>]*>\s*<\/app-root>/i.test(html);
  const noscript = [...html.matchAll(/<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi)].some((match) => /enable javascript|javascript (is )?(required|disabled)|requires javascript/i.test(match[1]));
  const scripts = (html.match(/<script\b/gi) ?? []).length;
  const jsShell = words < 50 && (emptyRoot || noscript || (scripts >= 3 && visibleText.split(" ").length < 80));

  const jsonLd: JsonLdBlock[] = [...html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => {
    const raw = match[1].trim();
    try {
      return { raw, value: JSON.parse(raw) as unknown };
    } catch (error) {
      return { raw, error: (error as Error).message };
    }
  });
  const otherMarkup = /\bitemscope\b|\bitemtype\s*=|\btypeof\s*=\s*["'][a-z]/i.test(withoutCode);

  const imageTags = tags(withoutCode, "img").filter((tag) => !(tag.width === "1" && tag.height === "1"));
  const noAlt = imageTags.filter((tag) => !("alt" in tag));
  const images = { count: imageTags.length, noAlt: noAlt.length, examples: noAlt.slice(0, 3).map((tag) => resolve(tag.src ?? tag["data-src"] ?? "", base) ?? "").filter(Boolean) };
  const metaNamed = (...names: string[]) => metas.find((tag) => names.includes((tag.property ?? tag.name ?? "").toLowerCase()) && tag.content?.trim())?.content.trim() ?? null;
  const share = metaNamed("og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src");
  const shareImage = share ? resolve(share, base) : null;

  const own = new URL(url).host;
  const resources = [
    ...new Set(
      [...tags(html, "script").map((tag) => tag.src), ...tags(html, "link").filter((tag) => (tag.rel ?? "").toLowerCase().split(/\s+/).includes("stylesheet")).map((tag) => tag.href)]
        .filter(Boolean)
        .map((href) => resolve(href, base))
        .filter((href): href is string => Boolean(href) && new URL(href!).host === own)
        .map((href) => { const parsed = new URL(href); return `${parsed.pathname}${parsed.search}`; }),
    ),
  ].slice(0, 40);

  const headings = [...withoutCode.matchAll(/<h([23])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map((match) => ({ level: Number(match[1]), text: textOf(match[2]).slice(0, 150) })).filter((heading) => heading.text).slice(0, 40);
  const tables = (withoutCode.match(/<table\b/gi) ?? []).length;

  const fromLd = (key: string) => {
    for (const block of jsonLd) {
      const found = findKey(block.value, key);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const day = (value: unknown) => {
    if (typeof value !== "string" || !/\d{4}/.test(value)) return null;
    const time = Date.parse(value);
    return Number.isNaN(time) ? null : new Date(time).toISOString().slice(0, 10);
  };
  const timeTag = tags(withoutCode, "time").find((tag) => tag.datetime)?.datetime;
  const dates = {
    published: day(fromLd("datePublished")) ?? day(metaNamed("article:published_time", "date", "dc.date", "publish-date")) ?? day(timeTag),
    modified: day(fromLd("dateModified")) ?? day(metaNamed("article:modified_time", "og:updated_time", "last-modified")),
  };
  const ldAuthor = fromLd("author");
  const authorName = (value: unknown): string | null => {
    if (typeof value === "string") return value.trim() || null;
    if (Array.isArray(value)) return authorName(value[0]);
    if (value && typeof value === "object" && typeof (value as { name?: unknown }).name === "string") return ((value as { name: string }).name).trim() || null;
    return null;
  };
  const byline = withoutCode.match(/<(\w+)\b[^>]*\b(?:class=["'][^"']*\b(?:author|byline)\b[^"']*["']|rel=["']author["']|itemprop=["']author["'])[^>]*>([\s\S]*?)<\/\1>/i);
  const byLine = main.match(/^by\s+(\p{Lu}[\p{L}'.-]+(?:\s+\p{Lu}[\p{L}'.-]+){0,3})/mu)?.[1];
  const author = authorName(ldAuthor) ?? metaNamed("author", "article:author") ?? (byline ? textOf(byline[2]).replace(/^by\s+/i, "").slice(0, 80) || null : null) ?? byLine ?? null;

  const prices = pricesIn(main).slice(0, 20);
  const firstHeading = h1[0] ?? "";
  const opening = main
    .split("\n")
    .filter((line) => line !== firstHeading)
    .join(" ")
    .slice(0, 500);

  return { version: FACTS_VERSION, titles, descriptions, canonicals, robotsMeta, h1, lang, hreflang, links, words, fingerprint, visibleText, jsShell, jsonLd, otherMarkup, images, shareImage, resources, headings, tables, dates, author, prices, opening, simhash: simhash(wordList) };
}

const PRICES = /(?:[$€£¥₹]\s?\d[\d,.]*(?:\s?(?:k|m)\b)?|\b\d[\d,.]*\s?(?:usd|eur|gbp|aed|sar|€|£)(?![\p{L}]))/giu;

/** Prices in a text, as written ("$29", "1,299 EUR"), each once. */
export function pricesIn(text: string): string[] {
  return [...new Set([...text.matchAll(PRICES)].map((match) => match[0].replace(/\s+/g, " ").trim().replace(/[.,]$/, "")))];
}

/** The first value under a key, anywhere in parsed JSON-LD. */
function findKey(value: unknown, key: string, depth = 0): unknown {
  if (!value || typeof value !== "object" || depth > 6) return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findKey(item, key, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (key in record) return record[key];
  for (const item of Object.values(record)) {
    const found = findKey(item, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * A 64-bit similarity hash (SimHash) of the text's three-word runs: two
 * pages with mostly the same text differ in a few bits, unrelated pages
 * in about half. Empty for under 50 words.
 */
export function simhash(words: string[]): string {
  if (words.length < 50) return "";
  const counts = new Array<number>(64).fill(0);
  const lower = words.map((word) => word.toLowerCase());
  for (let index = 0; index + 2 < lower.length; index++) {
    const digest = createHash("md5").update(`${lower[index]} ${lower[index + 1]} ${lower[index + 2]}`).digest();
    for (let bit = 0; bit < 64; bit++) counts[bit] += (digest[bit >> 3] >> (bit & 7)) & 1 ? 1 : -1;
  }
  let hex = "";
  for (let nibble = 0; nibble < 16; nibble++) {
    let value = 0;
    for (let bit = 0; bit < 4; bit++) if (counts[nibble * 4 + bit] > 0) value |= 1 << bit;
    hex += value.toString(16);
  }
  return hex;
}

/** How many of the 64 bits two similarity hashes differ in (64 when either is empty). */
export function simhashDistance(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return 64;
  let distance = 0;
  for (let index = 0; index < a.length; index++) {
    let x = parseInt(a[index], 16) ^ parseInt(b[index], 16);
    while (x) {
      distance += x & 1;
      x >>= 1;
    }
  }
  return distance;
}

/** noindex from meta robots (for all crawlers or Google) or the X-Robots-Tag header. */
export function noindexOf(facts: Pick<PageFacts, "robotsMeta">, xRobotsTag: string | undefined) {
  const meta = facts.robotsMeta.some((tag) => (tag.name === "robots" || tag.name === "googlebot") && /\b(noindex|none)\b/.test(tag.content));
  const header = (xRobotsTag ?? "")
    .toLowerCase()
    .split(",")
    .some((part) => {
      // "googlebot: noindex" applies to that bot only; a bare directive applies to all.
      const scoped = part.match(/^\s*([a-z-]+)\s*:\s*(.*)$/);
      if (scoped && !/^(noindex|none|nofollow|noarchive|nosnippet|max-|unavailable_after|noimageindex|notranslate|all)/.test(scoped[1])) {
        return scoped[1] === "googlebot" && /\b(noindex|none)\b/.test(scoped[2]);
      }
      return /\b(noindex|none)\b/.test(part);
    });
  return meta || header;
}
