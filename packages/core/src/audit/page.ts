import { createHash } from "node:crypto";
import { mainText } from "../site.ts";

/**
 * What the audit reads from one HTML page, as the page arrives from the
 * server (before any JavaScript runs, which is what most crawlers see).
 */
export type JsonLdBlock = { raw: string; value?: unknown; error?: string };

export type PageFacts = {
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

  return { titles, descriptions, canonicals, robotsMeta, h1, lang, hreflang, links, words, fingerprint, visibleText, jsShell, jsonLd, otherMarkup };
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
