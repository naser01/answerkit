// Draws the kit's visuals (visuals/1.png to 3.png): the artwork a kit
// catalogue shows for Answerkit, 1600 by 900 as Kit Standard v1 suggests.
// Drawn as SVG in the Growth Avenue look (packages/core/src/brand.ts) and
// rendered by the kit's own renderer (svgToPng, the bundled Geist font), so
// the same source gives the same PNG on every computer and costs nothing.
// There are no numbers in them: they show what the kit does, not results.
//
//   npm run build && node scripts/visuals.mjs           draws them
//   npm run build && node scripts/visuals.mjs --check   says whether the files match this source
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const core = await import(new URL("../packages/core/dist/index.js", import.meta.url).href);
const C = core.COLORS;
const W = 1600;
const H = 900;

// ---- Text widths, from the font's own advance widths (no kerning: a little wide, never narrow).
function fontMetrics(file) {
  const data = fs.readFileSync(core.fontPath(file));
  const tables = {};
  for (let index = 0; index < data.readUInt16BE(4); index++) {
    const at = 12 + index * 16;
    tables[data.toString("latin1", at, at + 4)] = data.readUInt32BE(at + 8);
  }
  const unitsPerEm = data.readUInt16BE(tables.head + 18);
  const metrics = data.readUInt16BE(tables.hhea + 34);
  const advance = (glyph) => data.readUInt16BE(tables.hmtx + Math.min(glyph, metrics - 1) * 4);
  const glyphs = new Map();
  const cmap = tables.cmap;
  for (let index = 0; index < data.readUInt16BE(cmap + 2); index++) {
    const at = cmap + data.readUInt32BE(cmap + 8 + index * 8);
    if (data.readUInt16BE(at) !== 4) continue;
    const segments = data.readUInt16BE(at + 6) / 2;
    const ends = at + 14;
    const startsAt = ends + segments * 2 + 2;
    const deltas = startsAt + segments * 2;
    const offsets = deltas + segments * 2;
    for (let segment = 0; segment < segments; segment++) {
      const end = data.readUInt16BE(ends + segment * 2);
      const start = data.readUInt16BE(startsAt + segment * 2);
      const delta = data.readInt16BE(deltas + segment * 2);
      const offset = data.readUInt16BE(offsets + segment * 2);
      for (let code = start; code <= end && code !== 0xffff; code++) {
        const glyph = offset === 0 ? (code + delta) & 0xffff : data.readUInt16BE(offsets + segment * 2 + offset + (code - start) * 2);
        if (!glyphs.has(code)) glyphs.set(code, glyph);
      }
    }
    break;
  }
  return (text, size, spacing = 0) => [...text].reduce((sum, char) => sum + (advance(glyphs.get(char.codePointAt(0)) ?? 0) / unitsPerEm) * size + spacing, 0) - spacing;
}
const widthOf = { 400: fontMetrics("Geist-Regular.ttf"), 700: fontMetrics("Geist-Bold.ttf") };
const measure = (text, size, weight = 400, spacing = 0) => widthOf[weight](text, size, spacing);

// ---- Drawing.
const esc = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function text(x, y, value, { size = 24, weight = 400, fill = C.obsidian, anchor = "start", spacing = 0 } = {}) {
  const space = spacing ? ` letter-spacing="${spacing}"` : "";
  return `<text x="${x}" y="${y}" font-family="Geist" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${space}>${esc(value)}</text>`;
}
const rect = (x, y, width, height, fill, { radius = 0, stroke, strokeWidth = 2, extra = "" } = {}) =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="${strokeWidth}"` : ""}${extra}/>`;
/** A card on the canvas: paper, a stone edge, a soft shadow. */
const card = (x, y, width, height, radius = 22, fill = C.paper) =>
  rect(x, y, width, height, fill, { radius, stroke: C.stone, extra: ' filter="url(#shadow)"' });
/** A rounded label: text on a fill, sized to the text. */
function pill(x, y, value, { size = 22, weight = 700, fill = C.stone, ink = C.obsidian, padding = 18, height = 44 } = {}) {
  const width = Math.round(measure(value, size, weight) + padding * 2);
  return { width, svg: rect(x, y, width, height, fill, { radius: height / 2 }) + text(x + padding, y + height / 2 + size * 0.36, value, { size, weight, fill: ink }) };
}
/** The signal-lime highlighter mark behind a run of headline text. */
const mark = (x, y, width, size) => rect(x - 10, y - size * 0.78, width + 20, size * 0.98, C.signal, { radius: 10 });
/** A line of grey bars standing for the words of a paragraph. */
const words = (x, y, widths, fill = C.stone, height = 14) => {
  let at = x;
  return widths.map((width) => {
    const bar = rect(at, y, width, height, fill, { radius: height / 2 });
    at += width + 10;
    return bar;
  }).join("");
};

const defs = `<defs>
  <filter id="shadow" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="10" stdDeviation="16" flood-color="${C.obsidian}" flood-opacity="0.07"/></filter>
  <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="${C.stone}" stroke-width="1"/></pattern>
  <linearGradient id="fade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${C.porcelain}"/><stop offset="0.55" stop-color="${C.porcelain}" stop-opacity="0.94"/><stop offset="1" stop-color="${C.porcelain}" stop-opacity="0.35"/></linearGradient>
  <clipPath id="coverClip"><rect x="864" y="174" width="282" height="170" rx="14"/></clipPath>
  <linearGradient id="cover" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${C.electric}"/><stop offset="1" stop-color="${C.cobalt}"/></linearGradient>
  <marker id="arrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1L8 5L1 9" fill="none" stroke="${C.cobalt}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></marker>
</defs>`;

/** The shared frame: porcelain canvas, a faint grid, the eyebrow, a headline with one marked phrase, the subline and the credit. */
function frame({ eyebrow, headline, subline, art }) {
  const left = 104;
  const size = 70;
  const lineHeight = 80;
  let y = 300;
  const lines = headline.map((parts) => {
    let x = left;
    const pieces = parts.map(([value, marked]) => {
      const width = measure(value, size, 700, -2);
      const out = (marked ? mark(x, y, width, size) : "") + text(x, y, value, { size, weight: 700, spacing: -2 });
      x += width + measure(" ", size, 700);
      return out;
    });
    y += lineHeight;
    return pieces.join("");
  });
  const sub = subline.map((line, index) => text(left, y + 34 + index * 42, line, { size: 29, fill: C.inkSoft }));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
${defs}
${rect(0, 0, W, H, C.porcelain)}
${rect(0, 0, W, H, "url(#grid)")}
${rect(0, 0, 820, H, "url(#fade)")}
${art}
${text(left, 168, eyebrow, { size: 20, weight: 700, fill: C.cobalt, spacing: 3 })}
${lines.join("\n")}
${sub.join("\n")}
${rect(left, 790, 12, 12, C.signal, { radius: 6, stroke: C.obsidian, strokeWidth: 1.5 })}
${text(left + 26, 801, "Answerkit by Growth Avenue", { size: 21, weight: 700, fill: C.obsidian })}
${text(left + 26 + measure("Answerkit by Growth Avenue", 21, 700) + 8, 801, "· a kit for your coding agent", { size: 21, fill: C.inkMuted })}
</svg>`;
}

// ---- 1. The loop the kit runs every week.
function loop() {
  const cx = 1205;
  const cy = 452;
  const r = 240;
  const steps = [
    { title: "Track", note: "what AI answers say", angle: -90 },
    { title: "Plan", note: "what’s worth writing", angle: -18 },
    { title: "Write", note: "from your fact base", angle: 40 },
    { title: "Publish", note: "drafts to your site", angle: 140 },
    { title: "Re-check", note: "at 2, 4 and 8 weeks", angle: 198 },
  ];
  const width = Math.ceil(Math.max(...steps.flatMap((step) => [measure(step.title, 26, 700), measure(step.note, 17)])) + 92);
  const height = 92;
  const point = (degrees) => [cx + r * Math.cos((degrees * Math.PI) / 180), cy + r * Math.sin((degrees * Math.PI) / 180)];
  const inside = (degrees, step) => {
    const [x, y] = point(degrees);
    const [sx, sy] = point(step.angle);
    return Math.abs(x - sx) < width / 2 + 16 && Math.abs(y - sy) < height / 2 + 16;
  };
  // Each arrow runs along the ring from where it leaves one card to where it meets the next.
  const arcs = steps.map((step, index) => {
    const next = steps[(index + 1) % steps.length];
    const end = next.angle > step.angle ? next.angle : next.angle + 360;
    let a0 = step.angle;
    while (inside(a0, step) && a0 < end) a0 += 0.5;
    let a1 = end;
    while (inside(a1 - 360 * (end !== next.angle), next) && a1 > a0) a1 -= 0.5;
    const [x0, y0] = point(a0);
    const [x1, y1] = point(a1);
    return `<path d="M${x0.toFixed(1)} ${y0.toFixed(1)}A${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}" fill="none" stroke="${C.cobalt}" stroke-width="3" stroke-linecap="round" marker-end="url(#arrow)"/>`;
  });
  const nodes = steps.map((step, index) => {
    const [x, y] = point(step.angle);
    const first = index === 0;
    const left = Math.round(x - width / 2);
    const top = Math.round(y - height / 2);
    return [
      card(left, top, width, height, 20, first ? C.signal : C.paper),
      rect(left + 20, top + 29, 34, 34, first ? C.obsidian : C.porcelain, { radius: 17, stroke: first ? undefined : C.stone }),
      text(left + 37, top + 52, String(index + 1), { size: 18, weight: 700, fill: first ? C.signal : C.cobalt, anchor: "middle" }),
      text(left + 70, top + 44, step.title, { size: 26, weight: 700 }),
      text(left + 70, top + 70, step.note, { size: 17, fill: first ? C.graphite : C.inkMuted }),
    ].join("");
  });
  const centre = [
    `<circle cx="${cx}" cy="${cy}" r="${r - 78}" fill="${C.paper}" fill-opacity="0.6" stroke="${C.stone}" stroke-width="2" stroke-dasharray="4 10"/>`,
    text(cx, cy - 26, "EVERY WEEK", { size: 17, weight: 700, fill: C.inkMuted, anchor: "middle", spacing: 3 }),
    text(cx, cy + 14, "Your agent runs it;", { size: 25, weight: 700, anchor: "middle" }),
    text(cx, cy + 46, "you approve drafts.", { size: 25, weight: 700, anchor: "middle" }),
  ];
  return frame({
    eyebrow: "GEO AND SEO, RUN BY YOUR AGENT",
    headline: [[["Get your brand"]], [["named in"], ["AI answers.", true]]],
    subline: ["See what assistants and Google say about", "you, write the pages that change it, and", "track what moved."],
    art: [...centre, ...arcs, ...nodes].join("\n"),
  });
}

// ---- 2. One buyer question, asked of the assistants: who gets named, and on what sources.
function answer() {
  const x = 880;
  const y = 120;
  const width = 616;
  const parts = [card(x, y, width, 660, 26)];
  parts.push(text(x + 40, y + 64, "BUYER QUESTION", { size: 16, weight: 700, fill: C.inkMuted, spacing: 3 }));
  parts.push(rect(x + 40, y + 86, width - 80, 76, C.porcelain, { radius: 16 }));
  parts.push(text(x + 64, y + 133, "Which bookkeeper suits a small studio?", { size: 23, weight: 700 }));
  parts.push(text(x + 40, y + 214, "AI ANSWER", { size: 16, weight: 700, fill: C.inkMuted, spacing: 3 }));
  parts.push(words(x + 40, y + 238, [110, 60, 140, 90, 70]));
  // A line naming three firms, the reader's own among them (the others are placeholders, not real firms).
  let at = x + 40;
  const named = [
    { value: "Firm A", fill: C.stone, ink: C.graphite },
    { value: "Your brand", fill: C.signal, ink: C.obsidian },
    { value: "Firm B", fill: C.stone, ink: C.graphite },
  ];
  for (const firm of named) {
    const chip = pill(at, y + 270, firm.value, { size: 20, fill: firm.fill, ink: firm.ink, height: 40, padding: 16 });
    parts.push(chip.svg);
    at += chip.width + 12;
  }
  parts.push(words(x + 40, y + 336, [96, 140, 70, 128]));
  parts.push(words(x + 40, y + 364, [150, 88, 112]));
  parts.push(text(x + 40, y + 436, "SOURCES IT RELIED ON", { size: 16, weight: 700, fill: C.inkMuted, spacing: 3 }));
  const sources = ["A review site", "Your pricing page", "A forum thread"];
  sources.forEach((source, index) => {
    const top = y + 458 + index * 58;
    parts.push(rect(x + 40, top, width - 80, 46, index === 1 ? C.porcelain : C.paper, { radius: 12, stroke: C.stone }));
    parts.push(`<circle cx="${x + 66}" cy="${top + 23}" r="6" fill="${index === 1 ? C.signal : C.electric}" stroke="${index === 1 ? C.obsidian : "none"}" stroke-width="1.5"/>`);
    parts.push(text(x + 86, top + 30, source, { size: 19, fill: C.graphite }));
  });
  // The assistants the question goes to, beside the card.
  const asked = ["ChatGPT", "Perplexity", "Gemini", "Claude", "Grok"];
  const top = y + 40;
  parts.push(text(x - 44, top, "ASKED OF", { size: 15, weight: 700, fill: C.inkMuted, anchor: "end", spacing: 2.5 }));
  asked.forEach((name, index) => {
    const ty = top + 36 + index * 52;
    const chip = measure(name, 18, 700) + 28;
    parts.push(rect(x - 44 - chip, ty - 26, chip, 38, C.paper, { radius: 19, stroke: C.stone }));
    parts.push(text(x - 44 - chip / 2, ty - 1, name, { size: 18, weight: 700, fill: C.graphite, anchor: "middle" }));
  });
  return frame({
    eyebrow: "TRACK AI VISIBILITY",
    headline: [[["See who the"]], [["answers name,"]], [["and why.", true]]],
    subline: ["Your buyers’ questions, asked of the", "assistants each week: who they recommend,", "the sources behind it, and what’s wrong."],
    art: parts.join("\n"),
  });
}

// ---- 3. An approved piece, with its cover and chart, going to the site as a draft.
function publish() {
  const x = 840;
  const y = 150;
  const inner = 282;
  const parts = [card(x, y, inner + 48, 556, 24)];
  parts.push(`<g clip-path="url(#coverClip)">${rect(x + 24, y + 24, inner, 170, "url(#cover)")}<circle cx="${x + 252}" cy="${y + 66}" r="56" fill="${C.signal}"/></g>`);
  parts.push(rect(x + 48, y + 124, 150, 16, C.paper, { radius: 8 }));
  parts.push(rect(x + 48, y + 152, 104, 16, C.paper, { radius: 8, extra: ' opacity="0.7"' }));
  parts.push(text(x + 24, y + 238, "How to choose a", { size: 24, weight: 700 }));
  parts.push(text(x + 24, y + 268, "bookkeeper for a studio", { size: 24, weight: 700 }));
  parts.push(words(x + 24, y + 292, [90, 120, 52]));
  parts.push(words(x + 24, y + 318, [112, 70, 80]));
  // A chart drawn from the draft's own table.
  const base = y + 450;
  parts.push(rect(x + 24, y + 350, inner, 120, C.porcelain, { radius: 12 }));
  [44, 70, 58, 86].forEach((height, index) => {
    parts.push(rect(x + 50 + index * 64, base - height + 6, 40, height, index === 3 ? C.cobalt : C.electric, { radius: 6, extra: index === 3 ? "" : ' opacity="0.55"' }));
  });
  parts.push(pill(x + 24, y + 492, "Approved", { size: 18, fill: C.signal, height: 40, padding: 16 }).svg);
  // Where it goes: the four ways the kit sends a draft.
  const targets = [
    { title: "Pull request", note: "on the site’s repository" },
    { title: "WordPress draft", note: "with its images uploaded" },
    { title: "Webflow draft", note: "in the blog collection" },
    { title: "Word document", note: "to paste anywhere" },
  ];
  const tx = 1296;
  const tw = 252;
  targets.forEach((target, index) => {
    const ty = y + 2 + index * 132;
    parts.push(`<path d="M${x + inner + 50} ${y + 260}C${x + inner + 110} ${y + 260} ${tx - 80} ${ty + 46} ${tx - 12} ${ty + 46}" fill="none" stroke="${C.cobalt}" stroke-width="2.5" stroke-linecap="round" marker-end="url(#arrow)"/>`);
    parts.push(card(tx, ty, tw, 92, 18));
    parts.push(text(tx + 24, ty + 42, target.title, { size: 23, weight: 700 }));
    parts.push(text(tx + 24, ty + 68, target.note, { size: 17, fill: C.inkMuted }));
  });
  parts.push(text((x + tx + tw) / 2, y + 616, "Then re-checked at two, four and eight weeks.", { size: 19, weight: 700, fill: C.cobalt, anchor: "middle" }));
  return frame({
    eyebrow: "PLAN, WRITE, PUBLISH",
    headline: [[["Write the pages"]], [["worth publishing,"]], [["send them as drafts.", true]]],
    subline: ["Drafts from your fact base, checked by an", "editor, with covers and charts, sent to", "your site for you to make live."],
    art: parts.join("\n"),
  });
}

export const VISUALS = [
  { file: "visuals/1.png", draw: loop },
  { file: "visuals/2.png", draw: answer },
  { file: "visuals/3.png", draw: publish },
];

const check = process.argv.includes("--check");
let stale = 0;
for (const visual of VISUALS) {
  const svg = visual.draw();
  const target = path.join(ROOT, visual.file);
  const { png, width, height, sha256 } = await core.svgToPng(svg);
  if (check) {
    const same = fs.existsSync(target) && fs.readFileSync(target).equals(png);
    if (!same) stale++;
    console.log(`${same ? "up to date" : "out of date"}  ${visual.file}`);
    continue;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, png);
  console.log(`${visual.file}  ${width}×${height}  ${Math.round(png.length / 1024)} KB  sha256 ${sha256.slice(0, 12)}`);
}
if (check && stale) {
  console.log(`${stale} visual(s) don't match scripts/visuals.mjs: run node scripts/visuals.mjs and commit them.`);
  process.exitCode = 1;
}
