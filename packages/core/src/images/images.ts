import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseDraft } from "../writing/draft.ts";
import { DRAFT_FILE, pieceDir } from "../writing/pieces.ts";

/**
 * Images for a piece, drawn here as SVG so they cost nothing and come out
 * the same every time: a cover in the site's colours with the page's
 * title, and a bar chart for each table of numbers in the draft. Each has
 * alt text. They're kept in content/<piece>/images/ with images.json, and
 * a static page carries them; other targets list them for the owner.
 */

export const IMAGES_DIR = "images";
export type PieceImage = { file: string; kind: "cover" | "chart"; alt: string; width: number; height: number; /** For charts: which table (0 for the first) it draws. */ table?: number };

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/* ---------- Colours ---------- */

const DEFAULT_COLORS = ["#1a56db", "#0f172a"];

function hexRgb(hex: string) {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}
const saturation = (hex: string) => {
  const [r, g, b] = hexRgb(hex).map((part) => part / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
};
const lightness = (hex: string) => {
  const [r, g, b] = hexRgb(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
};

/** The site's colours from its HTML and CSS: theme-color, brand custom properties, then the most used saturated colours. */
export function siteColors(html: string, css = ""): string[] {
  const found: string[] = [];
  const add = (value: string | undefined) => {
    if (!value) return;
    let hex = value.trim().toLowerCase();
    if (/^#[0-9a-f]{3}$/.test(hex)) hex = `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
    if (/^#[0-9a-f]{6}$/.test(hex) && saturation(hex) > 0.25 && lightness(hex) > 0.08 && lightness(hex) < 0.9 && !found.includes(hex)) found.push(hex);
  };
  add(/<meta[^>]+name=["']theme-color["'][^>]*content=["']([^"']+)["']/i.exec(html)?.[1]);
  const all = `${html}\n${css}`;
  for (const match of all.matchAll(/--(?:[\w-]*?)(?:primary|brand|accent|main)[\w-]*\s*:\s*(#[0-9a-f]{3,6})\b/gi)) add(match[1]);
  const counts = new Map<string, number>();
  for (const match of all.matchAll(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi)) counts.set(match[0].toLowerCase(), (counts.get(match[0].toLowerCase()) ?? 0) + 1);
  for (const [hex] of [...counts].sort((a, b) => b[1] - a[1])) add(hex);
  return found.slice(0, 3);
}

/** A darker shade, for the cover's second colour and text on light colours. */
function shade(hex: string, amount: number) {
  return `#${hexRgb(hex)
    .map((part) => Math.round(part * (1 - amount)).toString(16).padStart(2, "0"))
    .join("")}`;
}

/* ---------- The cover ---------- */

/** Splits a title into lines of about `width` characters. */
export function wrap(text: string, width: number, maxLines = 4) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if ((line ? `${line} ${word}` : word).length > width && line) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = `${lines[maxLines - 1].replace(/\s+\S*$/, "")}…`;
  }
  return lines;
}

export function coverSvg(input: { title: string; brand: string; colors: string[] }) {
  const [primary, second] = [input.colors[0] ?? DEFAULT_COLORS[0], input.colors[1] ?? shade(input.colors[0] ?? DEFAULT_COLORS[0], 0.55)];
  const seed = createHash("sha256").update(input.title).digest();
  const lines = wrap(input.title, 26);
  const size = lines.length > 3 ? 58 : 66;
  const top = 315 - ((lines.length - 1) * size * 1.15) / 2;
  // A few soft circles, placed from the title, so each cover differs but stays calm.
  const circles = [0, 1, 2]
    .map((index) => {
      const x = 760 + (seed[index] % 400);
      const y = 60 + (seed[index + 3] % 510);
      const r = 90 + (seed[index + 6] % 160);
      return `<circle cx="${x}" cy="${y}" r="${r}" fill="#ffffff" opacity="${(0.06 + (seed[index + 9] % 6) / 100).toFixed(2)}"/>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${escape(input.title)}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${primary}"/><stop offset="1" stop-color="${second}"/></linearGradient></defs>
<rect width="1200" height="630" fill="url(#g)"/>${circles}
<g font-family="system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" fill="#ffffff">
${lines.map((line, index) => `<text x="80" y="${Math.round(top + index * size * 1.15)}" font-size="${size}" font-weight="700">${escape(line)}</text>`).join("\n")}
<text x="80" y="570" font-size="30" opacity="0.85">${escape(input.brand)}</text>
</g>
</svg>
`;
}

/* ---------- Charts from tables ---------- */

export type Table = { head: string[]; rows: string[][] };

/** The Markdown tables in a text. */
export function markdownTables(body: string): Table[] {
  const tables: Table[] = [];
  const lines = body.split("\n");
  for (let index = 0; index < lines.length - 2; index++) {
    if (!/^\s*\|.*\|\s*$/.test(lines[index]) || !/^\s*\|?\s*:?-{3,}/.test(lines[index + 1])) continue;
    const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim().replace(/\*\*|__|`/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"));
    const head = cells(lines[index]);
    const rows: string[][] = [];
    let at = index + 2;
    while (at < lines.length && /^\s*\|.*\|\s*$/.test(lines[at])) rows.push(cells(lines[at++]));
    tables.push({ head, rows });
    index = at;
  }
  return tables;
}

/** A cell as one number ("$49", "1,200", "35%", "4.5"), or null (ranges and words aren't charted). */
export function cellNumber(cell: string) {
  const match = /^[^\d-]{0,3}(-?\d[\d,]*(?:\.\d+)?)\s*(%|[a-z][a-z .]{0,20}(?:\/\s*\w+)?)?$/i.exec(cell.trim());
  if (!match || /[–—]|\bto\b/.test(cell)) return null;
  const value = Number(match[1].replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

/** The first column where most rows hold a single number, with the first column as labels; null if there's none. */
export function chartable(table: Table) {
  if (table.rows.length < 2 || table.head.length < 2) return null;
  for (let column = 1; column < table.head.length; column++) {
    const values = table.rows.map((row) => cellNumber(row[column] ?? ""));
    const usable = values.filter((value) => value !== null).length;
    if (usable >= 2 && usable >= table.rows.length * 0.75) {
      const rows = table.rows.map((row, index) => ({ label: row[0] ?? "", value: values[index], text: row[column] ?? "" })).filter((row): row is { label: string; value: number; text: string } => row.value !== null).slice(0, 12);
      return { label: table.head[0], metric: table.head[column], rows };
    }
  }
  return null;
}

export function chartSvg(chart: NonNullable<ReturnType<typeof chartable>>, color: string) {
  const width = 960;
  const row = 44;
  const left = 300;
  const height = 70 + chart.rows.length * row + 20;
  const max = Math.max(...chart.rows.map((item) => item.value), 0) || 1;
  const bars = chart.rows
    .map((item, index) => {
      const y = 70 + index * row;
      const length = Math.max(2, Math.round(((width - left - 120) * Math.max(0, item.value)) / max));
      return `<text x="${left - 14}" y="${y + 27}" text-anchor="end" font-size="18" fill="#1f2937">${escape(item.label.length > 30 ? `${item.label.slice(0, 29)}…` : item.label)}</text>
<rect x="${left}" y="${y + 8}" width="${length}" height="28" rx="4" fill="${color}"/>
<text x="${left + length + 10}" y="${y + 28}" font-size="17" fill="#374151">${escape(item.text)}</text>`;
    })
    .join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(`${chart.metric} by ${chart.label}`)}">
<rect width="${width}" height="${height}" fill="#ffffff"/>
<g font-family="system-ui,-apple-system,'Segoe UI',Roboto,sans-serif">
<text x="24" y="40" font-size="22" font-weight="700" fill="#111827">${escape(`${chart.metric} by ${chart.label}`)}</text>
${bars}
</g>
</svg>
`;
}

/* ---------- A piece's images ---------- */

export function loadImages(workspace: string, id: string): PieceImage[] {
  try {
    return JSON.parse(fs.readFileSync(path.join(pieceDir(workspace, id), IMAGES_DIR, "images.json"), "utf8")) as PieceImage[];
  } catch {
    return [];
  }
}

/** Draws a piece's cover and charts into content/<piece>/images/, replacing any drawn before. */
export function makeImages(workspace: string, id: string, options: { brand: string; colors: string[]; covers: boolean; charts: boolean }) {
  const draft = parseDraft(fs.readFileSync(path.join(pieceDir(workspace, id), DRAFT_FILE), "utf8"));
  const title = (/^#\s+(.+)$/m.exec(draft.body)?.[1] ?? String(draft.meta.title ?? id)).trim();
  const dir = path.join(pieceDir(workspace, id), IMAGES_DIR);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const colors = options.colors.length ? options.colors : DEFAULT_COLORS;
  const images: PieceImage[] = [];
  if (options.covers) {
    fs.writeFileSync(path.join(dir, "cover.svg"), coverSvg({ title, brand: options.brand, colors }));
    images.push({ file: "cover.svg", kind: "cover", alt: `${title}: ${options.brand}`, width: 1200, height: 630 });
  }
  if (options.charts) {
    let n = 0;
    for (const [index, table] of markdownTables(draft.body).entries()) {
      const chart = chartable(table);
      if (!chart) continue;
      const file = `chart-${++n}.svg`;
      fs.writeFileSync(path.join(dir, file), chartSvg(chart, colors[0]));
      images.push({
        file,
        kind: "chart",
        alt: `Bar chart of ${chart.metric.toLowerCase()} by ${chart.label.toLowerCase()}: ${chart.rows.map((item) => `${item.label} ${item.text}`).join("; ")}.`,
        width: 960,
        height: 90 + chart.rows.length * 44,
        table: index,
      });
    }
  }
  fs.writeFileSync(path.join(dir, "images.json"), `${JSON.stringify(images, null, 2)}\n`);
  return { dir, images };
}

/* ---------- Placing them in a page ---------- */

/** A page's HTML with its cover under the main heading and each chart after the table it draws; paths relative to the page. */
export function withImages(html: string, images: PieceImage[]) {
  let out = html;
  const charts = images.filter((image) => image.kind === "chart" && image.table !== undefined);
  if (charts.length) {
    let index = -1;
    out = out.replace(/<\/table>/g, (match) => {
      index++;
      const chart = charts.find((image) => image.table === index);
      return chart ? `${match}\n<figure><img src="${chart.file}" alt="${escape(chart.alt)}" width="${chart.width}" height="${chart.height}" loading="lazy"></figure>` : match;
    });
  }
  const cover = images.find((image) => image.kind === "cover");
  return cover ? `<figure><img src="${cover.file}" alt="${escape(cover.alt)}" width="${cover.width}" height="${cover.height}"></figure>\n${out}` : out;
}

/** The site's colours, read once from its home page and stylesheets and kept in cache/site-colors.json. */
export async function detectColors(workspace: string, site: string, fetcher: (url: string) => Promise<{ url: string; html: string }>) {
  const file = path.join(workspace, "cache", "site-colors.json");
  try {
    const kept = JSON.parse(fs.readFileSync(file, "utf8")) as { site: string; colors: string[] };
    if (kept.site === site) return kept.colors;
  } catch {}
  let colors: string[] = [];
  try {
    const home = await fetcher(site);
    const sheets = [...home.html.matchAll(/<link[^>]+rel=["']?stylesheet["']?[^>]*href=["']([^"']+)["']/gi)].map((match) => new URL(match[1], home.url).toString()).filter((url) => new URL(url).host === new URL(home.url).host).slice(0, 2);
    let css = "";
    for (const sheet of sheets) {
      try {
        css += (await fetcher(sheet)).html;
      } catch {}
    }
    colors = siteColors(home.html, css);
  } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ site, colors }));
  return colors;
}
