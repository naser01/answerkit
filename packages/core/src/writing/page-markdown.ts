import { decodeEntities, attributes } from "../audit/page.ts";

/* ---------------------------------------------------------------
   A live page's article as Markdown: what an improvement starts from
   when the page isn't one the kit wrote. Headings, paragraphs, lists,
   tables, quotes, code, links and images are kept in order; the site's
   own frame (menus, footers, sidebars) is left out. What Markdown can't
   hold (a form, a video, an embedded map) is named in `lost`, so a new
   text never quietly replaces a page that has one.
   --------------------------------------------------------------- */

export type PageText = {
  title: string;
  description: string;
  language: string | null;
  heading: string;
  /** The article, its main heading first. */
  markdown: string;
  /** What the page holds that Markdown doesn't: "a form", "2 videos". */
  lost: string[];
};

const HIDDEN = /<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi;
const TOKEN = /<!--[\s\S]*?-->|<(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+|</g;
const BLOCKS = new Set(["p", "div", "section", "article", "main", "header", "blockquote", "figure", "figcaption", "dl", "dt", "dd", "address", "details", "summary", "center", "fieldset"]);
const FRAME = ["nav", "aside", "footer"];
const EMBEDS: [RegExp, string, string][] = [
  [/<form\b/gi, "a form", "forms"],
  [/<iframe\b/gi, "an embedded frame (a video, a map or a booking form)", "embedded frames (videos, maps or booking forms)"],
  [/<video\b/gi, "a video", "videos"],
  [/<audio\b/gi, "a sound player", "sound players"],
  [/<(?:object|embed)\b/gi, "an embedded object", "embedded objects"],
  [/<canvas\b/gi, "a drawing made by a script", "drawings made by a script"],
  [/<(?:select|textarea)\b/gi, "a field to fill in", "fields to fill in"],
];

const inner = (html: string, tag: string) => html.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*)<\\/${tag}>`, "i"))?.[1] ?? null;
const plainText = (html: string) => decodeEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

/** Takes out every element of a kind, nested ones with it. */
function without(html: string, tag: string) {
  const pattern = new RegExp(`<(/?)${tag}\\b(?:[^>"']|"[^"]*"|'[^']*')*>`, "gi");
  let out = "";
  let depth = 0;
  let from = 0;
  for (const match of html.matchAll(pattern)) {
    if (!match[1]) {
      if (depth === 0) out += html.slice(from, match.index);
      depth++;
    } else if (depth > 0) {
      depth--;
      if (depth === 0) from = match.index! + match[0].length;
    }
  }
  return depth > 0 ? out : out + html.slice(from);
}

/** The part of a page that is its article: its one <article>, else its <main>, else its body without menus and footers. */
function articleRegion(html: string) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, " ").replace(HIDDEN, " ");
  const body = inner(clean, "body") ?? clean;
  const main = inner(body, "main") ?? body;
  const articles = main.match(/<article\b/gi)?.length ?? 0;
  let region = (articles === 1 ? inner(main, "article") : null) ?? main;
  for (const tag of FRAME) region = without(region, tag);
  if (region === body || !inner(body, "main")) region = articles === 1 ? region : without(region, "header");
  return { region, body };
}

const cell = (text: string) => text.replace(/\|/g, "/").replace(/\s+/g, " ").trim();

/** The HTML of an article as Markdown. Addresses on `base`'s own site become paths; others stay whole. */
export function htmlToMarkdown(html: string, base: string): string {
  const origin = new URL(base).origin;
  const address = (value: string) => {
    try {
      const url = new URL(value.trim(), base);
      if (!/^(https?|mailto|tel):$/.test(url.protocol)) return null;
      return url.origin === origin ? `${url.pathname}${url.search}${url.hash}` : url.toString();
    } catch {
      return null;
    }
  };
  const out: string[] = [];
  let text = "";
  let heading = 0;
  let quote = 0;
  let pre: string | null = null;
  let link: { href: string | null; at: number } | null = null;
  const bold: number[] = [];
  const lists: { ordered: boolean; n: number }[] = [];
  let item = "";
  let rows: string[][] | null = null;
  let row: string[] | null = null;
  let tables = 0;

  const closeLink = () => {
    if (!link) return;
    const words = text.slice(link.at);
    if (link.href && words.trim()) {
      const lead = words.match(/^\s*/)![0];
      const label = words.trim();
      // An image that is a link keeps the image; the kit's Markdown holds no image inside a link.
      text = `${text.slice(0, link.at)}${lead}${/^!\[/.test(label) ? label : `[${label.replace(/[[\]]/g, "")}](${link.href})`}${/\s$/.test(words) ? " " : ""}`;
    }
  };
  const flush = () => {
    closeLink();
    bold.length = 0;
    const words = text.replace(/\s+/g, " ").trim();
    text = "";
    if (link) link.at = 0;
    if (!words) return;
    if (row) {
      // Inside a table cell, blocks run on.
      text = `${words} `;
      if (link) link.at = text.length;
      return;
    }
    if (heading) out.push(`${"#".repeat(heading)} ${words.replace(/\*\*/g, "")}`, "");
    else if (lists.length) {
      const indent = "  ".repeat(lists.length - 1);
      if (item) out.push(`${indent}${item}${words}`);
      else if (out.length && /^\s*(-|\d+\.) /.test(out.at(-1)!)) out[out.length - 1] += ` ${words}`;
      else out.push(`${indent}- ${words}`);
      item = "";
    } else out.push(`${quote ? "> " : ""}${words}`, "");
  };

  for (const token of html.match(TOKEN) ?? []) {
    if (pre !== null && !/^<\/pre/i.test(token)) {
      pre += /^<br/i.test(token) ? "\n" : token.startsWith("<") ? "" : decodeEntities(token);
      continue;
    }
    if (!token.startsWith("<") || token === "<") {
      text += decodeEntities(token).replace(/\s+/g, " ");
      continue;
    }
    const match = token.match(/^<(\/?)([a-z][a-z0-9-]*)/i);
    if (!match) continue;
    const close = match[1] === "/";
    const tag = match[2].toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      flush();
      heading = close ? 0 : Number(tag[1]);
    } else if (tag === "pre") {
      flush();
      if (!close) pre = "";
      else {
        if (pre?.trim()) out.push("```", pre.replace(/^\n+|\s+$/g, ""), "```", "");
        pre = null;
      }
    } else if (tag === "br") text += " ";
    else if (tag === "hr") flush();
    else if (tag === "ul" || tag === "ol") {
      flush();
      if (close) {
        lists.pop();
        item = "";
        if (!lists.length) out.push("");
      } else lists.push({ ordered: tag === "ol", n: 0 });
    } else if (tag === "li") {
      flush();
      const list = lists.at(-1);
      item = close || !list ? "" : list.ordered ? `${++list.n}. ` : "- ";
    } else if (tag === "table") {
      if (!close) {
        flush();
        if (++tables === 1) rows = [];
      } else if (--tables === 0 && rows) {
        const width = Math.max(0, ...rows.map((cells) => cells.length));
        const full = rows.filter((cells) => cells.some(Boolean)).map((cells) => [...cells, ...Array<string>(width - cells.length).fill("")]);
        if (full.length) out.push(`| ${full[0].join(" | ")} |`, `|${"---|".repeat(width)}`, ...full.slice(1).map((cells) => `| ${cells.join(" | ")} |`), "");
        rows = null;
        row = null;
        text = "";
      }
    } else if (rows && tables === 1 && tag === "tr") {
      if (!close) row = [];
      else if (row) {
        rows.push(row);
        row = null;
        text = "";
      }
    } else if (rows && tables === 1 && (tag === "td" || tag === "th")) {
      if (!close) text = "";
      else if (row) {
        closeLink();
        link = null;
        row.push(cell(text));
        text = "";
      }
    } else if (tag === "a") {
      if (close) {
        closeLink();
        link = null;
      } else link = { href: address(attributes(token).href ?? ""), at: text.length };
    } else if (tag === "strong" || tag === "b") {
      if (!close) bold.push(text.length);
      else if (bold.length) {
        const at = bold.pop()!;
        const words = text.slice(at);
        if (words.trim() && !heading && !words.includes("**")) text = `${text.slice(0, at)}${words.match(/^\s*/)![0]}**${words.trim()}**${/\s$/.test(words) ? " " : ""}`;
      }
    } else if (tag === "img") {
      const given = attributes(token);
      const source = [given["data-src"], given["data-lazy-src"], given.src].find((value) => value && !/^data:/i.test(value));
      const src = source ? address(source) : null;
      // A tracking dot isn't a picture.
      if (src && given.width !== "1" && given.height !== "1") text += `${text && !/\s$/.test(text) ? " " : ""}![${(given.alt ?? "").replace(/[[\]]/g, "").replace(/\s+/g, " ").trim()}](${/\s/.test(src) ? encodeURI(src) : src})`;
    } else if (tag === "blockquote") {
      flush();
      quote += close ? -1 : 1;
      if (quote < 0) quote = 0;
    } else if (tag === "summary") {
      // A folded question: its words are a heading, and what it unfolds follows.
      flush();
      heading = close ? 0 : 3;
    } else if (BLOCKS.has(tag)) flush();
  }
  flush();
  return `${out.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
}

/** Reads a live page's HTML as the page an improvement starts from. */
export function pageText(html: string, url: string): PageText {
  const head = html.match(/<head\b[\s\S]*?<\/head>/i)?.[0] ?? html;
  const title = plainText(head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const metas = [...head.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)].map((match) => attributes(match[0]));
  const description = (metas.find((meta) => meta.name?.toLowerCase() === "description")?.content ?? "").replace(/\s+/g, " ").trim();
  const language = html.match(/<html\b[^>]*\blang\s*=\s*["']?([a-z]{2,3}(?:-[a-z0-9]+)*)/i)?.[1]?.toLowerCase() ?? null;
  const { region, body } = articleRegion(html);
  const lost = EMBEDS.flatMap(([pattern, one, many]) => {
    const count = region.match(pattern)?.length ?? 0;
    return count ? [count === 1 ? one : `${count} ${many}`] : [];
  });
  let held = region;
  for (const tag of ["form", "iframe", "video", "audio", "object", "canvas", "select", "textarea", "button"]) held = without(held, tag);
  let markdown = htmlToMarkdown(held, url);
  // One main heading, first: the page's own, wherever in the page it sits.
  const own = markdown.match(/^# (.+)$/m)?.[1];
  const heading = own ?? (plainText(body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? "") || title);
  const rest = markdown.replace(/^# (.+)$/gm, (line, words: string) => (words === own ? "\u0000" : `## ${words}`)).replace("\u0000", "").replace(/\u0000/g, "");
  markdown = `# ${heading}\n\n${rest.replace(/^\s+/, "").replace(/\n{3,}/g, "\n\n")}`;
  return { title, description, language, heading, markdown, lost };
}
