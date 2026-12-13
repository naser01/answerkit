import { isHeadedTable } from "../images/images.ts";
import { blocksOf, type Block } from "../writing/draft.ts";

/**
 * Markdown to HTML for publishing targets that take HTML (WordPress,
 * Webflow): the Markdown a draft uses (headings, paragraphs, lists, task
 * lists, tables, quotes, code, links, images, bold, italic, code spans).
 * Everything else is escaped, never passed through.
 */

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ESCAPES[char]);

/** Only web, mail and site-relative addresses become links. */
function safeUrl(url: string) {
  const trimmed = url.trim();
  return /^(https?:\/\/|mailto:|\/|#|\.\.?\/)/i.test(trimmed) || /^[\w-]+(\/|\.html?$|$)/.test(trimmed) ? trimmed : "#";
}

const emphasis = (html: string) =>
  html
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "<strong>$2</strong>")
    .replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/(^|[^\w_])_(?=\S)([^_]+?)(?<=\S)_(?![\w_])/g, "$1<em>$2</em>");

/** Inline Markdown: code spans, images and links are set aside first; the rest is escaped, then bold and italic. */
export function inlineHtml(text: string): string {
  const held: string[] = [];
  const hold = (html: string) => {
    held.push(html);
    return `\u0000${held.length - 1}\u0000`;
  };
  let out = text.replace(/`([^`]+)`/g, (_, code: string) => hold(`<code>${escapeHtml(code)}</code>`));
  // An address may hold one level of brackets, as in https://en.wikipedia.org/wiki/Foo_(bar).
  const address = String.raw`<?((?:[^()\s>]|\([^()\s]*\))+)>?(?:\s+["'][^"']*["'])?`;
  out = out.replace(new RegExp(String.raw`!\[([^\]]*)\]\(\s*${address}\s*\)`, "g"), (_, alt: string, url: string) => hold(`<img src="${escapeHtml(safeUrl(url))}" alt="${escapeHtml(alt)}">`));
  out = out.replace(new RegExp(String.raw`\[([^\]]+)\]\(\s*${address}\s*\)`, "g"), (_, label: string, url: string) => hold(`<a href="${escapeHtml(safeUrl(url))}">${emphasis(escapeHtml(label))}</a>`));
  out = out.replace(/<(https?:\/\/[^>\s]+)>/g, (_, url: string) => hold(`<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`));
  out = emphasis(escapeHtml(out));
  return out.replace(/\u0000(\d+)\u0000/g, (_, index: string) => held[Number(index)]);
}

function listHtml(block: Block) {
  const ordered = block.kind === "ordered";
  const items: string[] = [];
  for (const line of block.lines) {
    const item = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/);
    if (item) items.push(`<li>${item[1] !== undefined ? `<input type="checkbox" disabled${item[1].trim() ? " checked" : ""}> ` : ""}${inlineHtml(item[2])}</li>`);
    else if (items.length) items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, ` ${inlineHtml(line.trim())}</li>`);
  }
  const start = ordered ? Number(block.lines[0].match(/^\s*(\d+)/)?.[1] ?? 1) : 1;
  return ordered ? `<ol${start !== 1 ? ` start="${start}"` : ""}>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`;
}

function tableHtml(block: Block) {
  const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
  const rows = block.lines.filter((line) => line.trim());
  const divider = rows.findIndex((line) => /^\s*\|?\s*:?-{3,}/.test(line));
  const head = divider > 0 ? cells(rows[0]) : null;
  const body = rows.filter((_, index) => index !== divider && !(head && index === 0)).map(cells);
  return `<table>${head ? `<thead><tr>${head.map((cell) => `<th>${inlineHtml(cell)}</th>`).join("")}</tr></thead>` : ""}<tbody>${body.map((row) => `<tr>${row.map((cell) => `<td>${inlineHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

export function blockHtml(block: Block): string {
  switch (block.kind) {
    case "heading": {
      const level = Math.min(6, block.level ?? 2);
      return `<h${level}>${inlineHtml(block.lines[0].replace(/^\s{0,3}#{1,6}\s+/, "").replace(/\s+#+\s*$/, ""))}</h${level}>`;
    }
    case "paragraph":
      return `<p>${block.lines.map((line) => inlineHtml(line.trim())).join("<br>\n")}</p>`;
    case "list":
    case "ordered":
    case "tasks":
      return listHtml(block);
    case "table":
      return tableHtml(block);
    case "quote":
      return `<blockquote><p>${block.lines.map((line) => inlineHtml(line.replace(/^\s*>\s?/, ""))).join("<br>\n")}</p></blockquote>`;
    case "code": {
      const language = block.lines[0].match(/^\s*(?:```|~~~)\s*([\w-]+)/)?.[1];
      return `<pre><code${language ? ` class="language-${language}"` : ""}>${escapeHtml(block.lines.slice(1, -1).join("\n"))}</code></pre>`;
    }
  }
}

/**
 * The draft's body as HTML, and its main heading (which targets that keep
 * the title separately take out of the body). `afterTable` adds HTML after
 * a table with a head row, by its place among them (the numbering charts
 * use: markdownTables in images.ts).
 */
export function markdownToHtml(markdown: string, options: { dropTitle?: boolean; afterTable?: (index: number) => string | null } = {}) {
  const blocks = blocksOf(markdown);
  const titleBlock = blocks.find((block) => block.kind === "heading" && block.level === 1);
  const heading = titleBlock ? titleBlock.lines[0].replace(/^\s{0,3}#\s+/, "").trim() : null;
  let table = -1;
  const html = blocks
    .filter((block) => !(options.dropTitle && block === titleBlock))
    .map((block) => {
      const out = blockHtml(block);
      if (block.kind !== "table" || !options.afterTable || !isHeadedTable(block.lines)) return out;
      const after = options.afterTable(++table);
      return after ? `${out}\n${after}` : out;
    })
    .join("\n");
  return { html, heading };
}
