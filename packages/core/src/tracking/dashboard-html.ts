import { createHash } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { BRAND, COLORS, tokensCss, WORDMARK } from "../brand.ts";
import { barRows, CHART_INK, chartEscape as esc, lineChart, mixColor, sparkline } from "./charts.ts";
import { longDay, type AnswerView, type Cell, type Dashboard, type Figure, type Moved, type QuestionView, type Tally, type TodoItem } from "./dashboard.ts";
import { countryName, languageName } from "../locations.ts";
import type { MarketUse } from "../providers/types.ts";
import { MODE_WORDS } from "../surfaces.ts";
import { PAGE_KIND_LABELS } from "./kinds.ts";
import { measureRows, type MeasureRow } from "./measures.ts";
import { markPattern } from "./names.ts";
import { SEARCH_STATE_LABELS } from "./search-states.ts";

/* ---------------------------------------------------------------
   The dashboard report: one file, nothing fetched, readable with
   scripts off. Answers are other people's text: escaped first, never
   drawn as markup, their links shown as plain addresses.
   --------------------------------------------------------------- */

export type Offer = { text: string; link: string; talk: string };

const pct = (rate: Tally | number) => {
  if (typeof rate === "number") return `${Math.round(rate * 100)}%`;
  return rate.of ? `${Math.round((rate.n / rate.of) * 100)}%` : "–";
};
const ratio = (rate: Tally) => (rate.of ? rate.n / rate.of : 0);
const plural = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString("en")} ${count === 1 ? word : many}`;
const shortDay = (day: string) => longDay(day).replace(/ \d{4}$/, "");
const usd = (value: number) => `$${value.toFixed(value && value < 1 ? 4 : 2)}`;
const ordinal = (value: number) => `${value}${value % 10 === 1 && value % 100 !== 11 ? "st" : value % 10 === 2 && value % 100 !== 12 ? "nd" : value % 10 === 3 && value % 100 !== 13 ? "rd" : "th"}`;

export const TODO_GROUPS: Record<TodoItem["group"], string> = {
  readable: "Make the site readable by AI",
  "own-pages": "Your own pages",
  elsewhere: "Get named elsewhere",
  wrong: "Correct wrong claims",
};

const KIND_LABELS: Record<string, string> = {
  yours: "Your site",
  competitor: "A competitor's",
  reviews: "Reviews and directories",
  forums: "Forums and communities",
  news: "News and magazines",
  reference: "Reference",
  social: "Video and social",
  edu: "Government and education",
  company: "Another company's",
  other: "Other",
};

function moveText(moved: Moved & { unit?: string }, lowerIsBetter = false) {
  const places = moved.unit === "places";
  const better = lowerIsBetter ? moved.change < 0 : moved.change > 0;
  const size = Math.abs(moved.change);
  const amount = places ? size.toFixed(1) : String(Math.round(size));
  const unit = places ? (amount === "1.0" ? "place" : "places") : Math.round(size) === 1 ? "point" : "points";
  if (!moved.clear) {
    const margin = Number.isFinite(moved.margin) ? ` (±${places ? moved.margin.toFixed(1) : Math.round(moved.margin)})` : "";
    return { cls: "flat", arrow: "", text: `${moved.change >= 0 ? "+" : "−"}${amount} ${unit}`, note: `within the usual variation${margin}` };
  }
  return { cls: better ? "up" : "down", arrow: moved.change > 0 ? "▲" : "▼", text: `${amount} ${unit}`, note: "more than the usual variation" };
}

/* ---------- Answers: escaped text, brand names marked ---------- */

/** A brand name to mark in answers: yours, a tracked competitor's (with its colour) or one the answers recommend that isn't tracked. */
export type AnswerMarker = { name: string; you: boolean; color: string | null };
type Marker = AnswerMarker;

/** The names the report marks in answers: every tracked brand's, by each of its names, and the brands proposed for tracking. */
export function answerMarkers(d: Pick<Dashboard, "brands" | "untracked">): AnswerMarker[] {
  const markers: AnswerMarker[] = [];
  for (const brand of d.brands) for (const name of [brand.name, ...brand.aliases]) markers.push({ name, you: brand.you, color: brand.you ? null : brand.color });
  for (const item of d.untracked) markers.push({ name: item.name, you: false, color: null });
  return markers;
}

/**
 * A run of an answer's text, as written (not escaped), with what the report
 * makes of it: a brand named, bold, a heading, or a link's label with its
 * address. A screen that draws answers itself draws these, and marks the
 * same names the report does.
 */
export type AnswerPart = {
  text: string;
  brand?: { name: string; you: boolean; color: string | null };
  strong?: true;
  heading?: true;
  /** The part is a link's label; this is its address. */
  ref?: string;
};

const namePattern = (markers: Marker[]) => markPattern(markers.map((marker) => marker.name));

/** One pass over the text, so a mark never lands inside another. */
function nameParts(text: string, style: Omit<AnswerPart, "text">, markers: Marker[], pattern: RegExp | null, out: AnswerPart[]) {
  let last = 0;
  if (pattern) {
    for (const match of text.matchAll(pattern)) {
      const marker = markers.find((item) => item.name.toLowerCase() === match[0].toLowerCase());
      if (!marker) continue;
      if (match.index! > last) out.push({ text: text.slice(last, match.index), ...style });
      out.push({ text: match[0], ...style, brand: { name: marker.name, you: marker.you, color: marker.you ? null : marker.color } });
      last = match.index! + match[0].length;
    }
  }
  if (last < text.length) out.push({ text: text.slice(last), ...style });
}

function boldParts(text: string, style: Omit<AnswerPart, "text">, markers: Marker[], pattern: RegExp | null, out: AnswerPart[]) {
  let last = 0;
  for (const match of text.matchAll(/\*\*([^*\n]{1,300})\*\*/g)) {
    nameParts(text.slice(last, match.index), style, markers, pattern, out);
    nameParts(match[1], { ...style, strong: true }, markers, pattern, out);
    last = match.index! + match[0].length;
  }
  nameParts(text.slice(last), style, markers, pattern, out);
}

function proseParts(text: string, markers: Marker[], pattern: RegExp | null, out: AnswerPart[]) {
  let last = 0;
  for (const match of text.matchAll(/^#{1,6} (.+)$/gm)) {
    boldParts(text.slice(last, match.index), {}, markers, pattern, out);
    boldParts(match[1], { heading: true }, markers, pattern, out);
    last = match.index! + match[0].length;
  }
  boldParts(text.slice(last), {}, markers, pattern, out);
}

/**
 * An answer as runs of its own text: brand names marked (yours, competitors',
 * others'), bold and headings kept, and Markdown links turned into their
 * label with the address beside it. The text is never markup: a screen
 * draws each run as text.
 */
export function answerParts(text: string, markers: AnswerMarker[]): AnswerPart[] {
  const pattern = namePattern(markers);
  const out: AnswerPart[] = [];
  // [label](address), the address allowed one level of brackets, as in Markdown.
  const link = /\[([^\]\n]{1,200})\]\(((?:[^()\s]|\([^()\s]{0,200}\)){1,2000})\)/g;
  let last = 0;
  for (const match of text.matchAll(link)) {
    proseParts(text.slice(last, match.index), markers, pattern, out);
    nameParts(match[1], { ref: match[2] }, markers, pattern, out);
    last = match.index! + match[0].length;
  }
  proseParts(text.slice(last), markers, pattern, out);
  return out;
}

function partHtml(part: AnswerPart) {
  const text = esc(part.text);
  if (!part.brand) return text;
  if (part.brand.you) return `<mark class="you-mark">${text}</mark>`;
  return part.brand.color ? `<span class="rival" style="text-decoration-color:${part.brand.color}">${text}</span>` : `<span class="other-brand">${text}</span>`;
}

/** Runs side by side with the same wrapper share one: a link's label, a heading, then bold inside it. */
function wrapRuns(parts: AnswerPart[], level: number): string {
  const out: string[] = [];
  for (let start = 0; start < parts.length; ) {
    const key = (part: AnswerPart) => (level === 0 ? (part.ref ?? null) : level === 1 ? (part.heading ?? null) : (part.strong ?? null));
    const value = key(parts[start]);
    let end = start + 1;
    while (end < parts.length && key(parts[end]) === value) end += 1;
    const group = parts.slice(start, end);
    const inner = level === 2 ? group.map(partHtml).join("") : wrapRuns(group, level + 1);
    if (value === null) out.push(inner);
    else if (level === 0) out.push(`<span class="ref" title="${esc(String(value))}">${inner}</span>`);
    else if (level === 1) out.push(`<strong class="answer-heading">${inner}</strong>`);
    else out.push(`<strong>${inner}</strong>`);
    start = end;
  }
  return out.join("");
}

/**
 * An answer as the page shows it: the text escaped first, then only our own
 * marks added (your name, competitors' names, bold), and Markdown links
 * turned into their label, with the address as plain hover text.
 */
export function answerHtml(text: string, markers: AnswerMarker[]) {
  return wrapRuns(answerParts(text, markers), 0);
}

/* ---------- Pieces ---------- */

function wordmark() {
  try {
    return `<img class="wordmark" alt="${esc(BRAND.maker)}" width="130" height="29" src="data:image/png;base64,${fs.readFileSync(WORDMARK.onLight).toString("base64")}">`;
  } catch {
    return `<span class="wordmark-text">${esc(BRAND.maker)}</span>`;
  }
}

/** Geist, embedded, so the page looks the same offline (SIL Open Font License, shipped with the package). */
function fontFaces() {
  const face = (file: string, weight: number) => {
    try {
      const font = fs.readFileSync(fileURLToPath(new URL(`../../assets/fonts/${file}`, import.meta.url)));
      return `@font-face{font-family:"Geist";font-weight:${weight};font-style:normal;font-display:swap;src:url(data:font/ttf;base64,${font.toString("base64")}) format("truetype")}\n`;
    } catch {
      return "";
    }
  };
  return face("Geist-Regular.ttf", 400) + face("Geist-Bold.ttf", 600);
}

const chip = (text: string, cls = "") => `<span class="chip${cls ? ` ${cls}` : ""}">${esc(text)}</span>`;
const empty = (text: string) => `<p class="muted none">${esc(text)}</p>`;

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** What the answers say about you, point by point with their words; one line for each competitor. */
function saidHtml(d: Dashboard) {
  if (!d.said.length) return "";
  const you = d.said.find((item) => item.you);
  const rivals = d.said.filter((item) => !item.you && item.judged);
  const partly = d.reading.toned < d.reading.answers ? ` ${d.reading.toned} of the period's ${d.reading.answers} answers were read for tone${d.commands ? "; `npx answerkit reparse` reads the rest" : ""}.` : "";
  return (
    `<div class="card" style="margin-top:12px"><h3>What the answers say</h3><p class="muted">${esc(`The points answers make about each brand, with their own words. Sentiment is the favourable share of the answers that judge a brand at all.${partly}`)}</p>` +
    (you
      ? `<h3 style="font-size:15px;margin-top:14px">About you${you.judged ? ` <span class="muted" style="font-weight:400">${esc(`favourable in ${you.favourable} of ${you.judged}`)}</span>` : ""}</h3>${
          you.points.length
            ? `<ul class="said">${you.points.map((point) => `<li class="t-${esc(point.tone)}"><b>${esc(point.point)}</b> <span class="muted" style="font-size:12.5px">${esc(`${point.theme} · ${point.tone} · ${point.n} ${point.n === 1 ? "answer" : "answers"}`)}</span>${point.quotes.map((quote) => `<q title="${esc(`${quote.assistant}, asked “${quote.question}”`)}">${esc(quote.quote)}</q>`).join("")}</li>`).join("")}</ul>`
            : empty("No answer read for tone says anything about you.")
        }`
      : "") +
    (rivals.length
      ? `<h3 style="font-size:15px;margin-top:16px">About competitors</h3><ul class="notes">${rivals.map((item) => `<li><b>${esc(item.brand)}</b> ${esc(`${Math.round((100 * item.favourable) / item.judged)} (favourable in ${item.favourable} of ${item.judged})`)}${item.points.length ? `<span class="muted">: ${esc(item.points.slice(0, 3).map((point) => `${point.point} (${point.n})`).join("; "))}</span>` : ""}</li>`).join("")}</ul>`
      : "") +
    `</div>`
  );
}

/** Pages that name competitors and not you, by gap score, with the move for each. */
function gapsHtml(d: Dashboard) {
  const read = d.sources.read;
  const status = read
    ? `${read.read} cited ${read.read === 1 ? "page" : "pages"} read${read.refused ? `; ${read.refused} wouldn't be read` : ""}${read.failed ? `; ${read.failed} couldn't be fetched` : ""}${read.unread ? `; ${read.unread} cited often and not read yet${d.commands ? " (npx answerkit gaps)" : ""}` : ""}.`
    : "";
  if (!read) return `<div class="card" style="margin-top:12px"><h3>Where competitors are named and you aren't</h3>${empty(d.commands ? "The pages cited haven't been read yet, so it isn't known which name you. npx answerkit gaps reads the 50 cited most, free." : "The pages cited haven't been read yet, so it isn't known which name you. They're read after the next check.")}</div>`;
  return (
    `<div class="card" style="margin-top:12px"><h3>Where competitors are named and you aren't</h3><p class="muted">${esc(`Pages cited for your questions that name a competitor and not you, by gap score: the competitors named in the answers citing the page that don't name you, added up (as Peec counts it). ${status}`)}</p>` +
    (d.sources.gaps.length
      ? `<div class="scroll"><table class="sortable tw"><thead><tr><th>Page</th><th>Kind</th><th class="n">Answers</th><th class="n">Questions</th><th>It names</th><th class="n">Gap score</th><th>The move</th></tr></thead><tbody>${d.sources.gaps
          .map((gap) => `<tr><td><div class="url">${esc(gap.url)}</div>${gap.title ? `<div class="muted" style="font-size:12.5px">${esc(gap.title)}</div>` : ""}</td><td>${chip(PAGE_KIND_LABELS[gap.kind] ?? gap.kind)}</td><td class="n">${gap.answers}</td><td class="n">${gap.questions}</td><td>${esc(gap.names.join(", "))} <span class="not-you">not you</span></td><td class="n">${gap.score}</td><td>${esc(gap.move.charAt(0).toUpperCase() + gap.move.slice(1))}</td></tr>`)
          .join("")}</tbody></table></div>`
      : empty("No page read names a competitor without naming you."))
    + `</div>`
  );
}

/** Wrong statements proposed by rules, to confirm or turn down. */
function proposedHtml(d: Dashboard) {
  if (!d.proposed?.length) return "";
  return (
    `<div class="card" style="margin-top:12px"><h3>Proposed, to check</h3><p class="muted">Prices, numbers and product names said about you that facts.md doesn't have, or has differently. A rule found them; nothing is wrong until ${d.commands ? "you or your agent confirm it: <code>npx answerkit statements</code>" : "it's confirmed"}.</p><div class="scroll"><table class="tw"><thead><tr><th>Assistant</th><th>It said</th><th>Why it's proposed</th><th>Probably from</th></tr></thead><tbody>${d.proposed
      .slice(0, 20)
      .map((item) => `<tr><td><b>${esc(item.assistant)}</b><div class="muted" style="font-size:12.5px">${esc(item.question)}</div><div class="muted" style="font-size:12px">${esc(shortDay(item.day))}</div></td><td>“${esc(item.says)}”</td><td>${esc(item.why)}${item.fact ? `<div class="muted" style="font-size:12.5px">${esc(item.fact)}</div>` : ""}</td><td>${item.source ? `<span class="url">${esc(item.source)}</span>` : "–"}</td></tr>`)
      .join("")}</tbody></table></div></div>`
  );
}

function section(id: string, title: string, lede: string, body: string) {
  return `<section id="${id}" class="block"><h2>${esc(title)}</h2>${lede ? `<p class="lede">${lede}</p>` : ""}${body}</section>`;
}

function figureTile(figure: Figure, hero: boolean) {
  const move = figure.moved ? moveText(figure.moved, figure.lowerIsBetter) : null;
  const from = figure.before === null ? "" : `from ${figure.before}${figure.nowLike ? ` (${figure.nowLike} now on the same questions and assistants)` : ""}; `;
  return (
    `<div class="fig${hero ? " fig-hero" : ""}">` +
    `<div class="fig-label">${esc(figure.label)}</div>` +
    `<div class="fig-value">${hero ? `<span class="hl">${esc(figure.value)}</span>` : esc(figure.value)}</div>` +
    `<div class="fig-detail">${esc(figure.detail)}</div>` +
    (move ? `<div class="fig-move ${move.cls}"><b>${move.arrow ? `${move.arrow} ` : ""}${esc(move.text)}</b> <span>${esc(`${from}${move.note}`)}</span></div>` : "") +
    `<div class="fig-spark">${sparkline(figure.trend, { width: hero ? 320 : 132, height: hero ? 44 : 34, lowerIsBetter: figure.lowerIsBetter, label: `${figure.label} at each check` })}</div>` +
    `</div>`
  );
}

function figuresGrid(figures: Figure[]) {
  // The hero spans two columns on wide screens and a full row below that.
  return `<div class="figs" style="--cols:${figures.length + 1};--rest:${Math.max(1, Math.min(6, figures.length - 1))};--n:${figures.length}">${figures.map((figure, index) => figureTile(figure, index === 0)).join("")}</div>`;
}

function rateBar(value: number, you = false, color: string = CHART_INK.ink) {
  return `<span class="mini" aria-hidden="true"><span style="width:${Math.round(Math.max(0, Math.min(1, value)) * 100)}%;background:${you ? COLORS.signal : color}"></span></span>`;
}

const HEAT_EMPTY = "#f1efe8";
const heatFill = (value: number) => mixColor(COLORS.cobalt, 0.14 + value * 0.86);

function heatCell(cell: Cell, label: string) {
  if (!cell.of) return `<td class="heat empty" title="${esc(`${label}: not asked`)}">–</td>`;
  const value = cell.n / cell.of;
  const dark = cell.n > 0 && 0.14 + value * 0.86 > 0.55;
  const title = `${label}: named in ${cell.n} of ${cell.of}${cell.top ? `. Named most: ${cell.top}` : ""}`;
  return `<td class="heat${dark ? " dark" : ""}" style="background:${cell.n ? heatFill(value) : HEAT_EMPTY}" title="${esc(title)}" data-v="${value.toFixed(3)}"><b>${cell.n}</b><span>/${cell.of}</span></td>`;
}

/** Where an answer was asked from, as it happened. */
const PLACE_USE: Record<MarketUse, (place: string) => string> = {
  taken: (place) => `Asked from ${place}.`,
  ignored: (place) => `Meant to be asked from ${place}, but this assistant answered from elsewhere.`,
  none: (place) => `Meant to be asked from ${place}; this assistant has no country setting.`,
};

/** A reworded question's life: each wording on its own, with the day it changed. */
function historyBlock(question: QuestionView) {
  if (!question.history) return "";
  const { wordings, changes } = question.history;
  return (
    `<div style="grid-column:1/-1"><b>Asked differently before</b><div class="scroll"><table class="tw-s"><thead><tr><th>Asked as</th><th>When</th><th>Names you</th></tr></thead><tbody>${[...wordings].reverse().map((item) => `<tr><td>${esc(`${item.text}${item.place ? ` (${item.place})` : ""}`)}</td><td style="white-space:nowrap">${esc(`${shortDay(item.first)} to ${shortDay(item.last)}`)}</td><td>${esc(`${item.you.n} of ${item.you.of}`)}</td></tr>`).join("")}</tbody></table></div>` +
    `<p class="muted" style="font-size:12.5px">${esc(`${changes.map((change) => `Changed ${longDay(change.day)}, from “${change.from}”.`).join(" ")} Its rate starts again each time; the two are never compared.`)}</p></div>`
  );
}

function answerBlock(answer: AnswerView, markers: Marker[]) {
  const status = answer.named ? `<span class="pill pill-you">Names you${answer.position ? `, ${ordinal(answer.position)}` : ""}</span>` : `<span class="pill">Doesn't name you</span>`;
  const preview = answer.text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*#>`]/g, "").replace(/\s+/g, " ").trim().slice(0, 140);
  return (
    `<details class="answer"><summary><span class="answer-who">${esc(answer.assistant)}</span><span class="answer-when">${esc(`${shortDay(answer.day)} · ask ${answer.attempt}`)}</span>${status}<span class="answer-preview">${esc(preview)}</span></summary>` +
    `<div class="answer-body"><div class="answer-meta">` +
    (answer.brands.length
      ? `<p><b>Brands, in order:</b> ${answer.brands.map((brand) => `${brand.you ? `<mark class="you-mark">${esc(brand.name)}</mark>` : esc(brand.name)}${brand.recommended ? "" : ` <span class="muted">(named, not recommended)</span>`}`).join(", ")}</p>`
      : `<p><b>Brands:</b> none named.</p>`) +
    (answer.place ? `<p class="muted">${esc(PLACE_USE[answer.marketUse ?? "none"](answer.place))}</p>` : "") +
    `<p class="muted">${esc(`${answer.model}. Answers vary from one ask to the next; this is one of them.`)}</p>` +
    `</div>` +
    `<div class="answer-text">${answerHtml(answer.text, markers)}</div>` +
    (answer.cited.length
      ? `<div class="answer-list"><b>Pages cited (${answer.cited.length})</b><ul>${answer.cited.map((cite) => `<li class="url${cite.own ? " own" : ""}">${esc(cite.url)}${cite.own ? ` <span class="pill pill-you">yours</span>` : ""}</li>`).join("")}</ul></div>`
      : `<div class="answer-list muted">No page cited.</div>`) +
    (answer.searches.length
      ? `<div class="answer-list"><b>Searches it ran (${answer.searches.length})</b><ul>${answer.searches.map((query) => `<li>“${esc(query)}”</li>`).join("")}</ul>${answer.read ? `<p class="muted">${esc(`It read ${plural(answer.read, "page")}${answer.readOwn ? `, ${answer.readOwn} of them yours` : ", none of them yours"}.`)}</p>` : ""}</div>`
      : "") +
    `</div></details>`
  );
}

function topThree(d: Dashboard) {
  const items = d.todo.slice(0, 3);
  if (!items.length) return "";
  return `<div class="top3"><h3>Three things to do</h3><ol>${items.map((item) => `<li><b>${esc(item.title)}</b><span>${esc(item.evidence)}</span>${item.command ? ` <code>${esc(item.command)}</code>` : ""}</li>`).join("")}</ol></div>`;
}

function periodLine(d: Dashboard, full: boolean) {
  const parts = [
    `${d.period.days} days to ${longDay(d.period.end)}`,
    ...(full ? [plural(d.period.checks.length, "check")] : []),
    plural(d.totals.answers, "answer"),
    ...(full ? [plural(d.totals.questions, "question")] : []),
    d.totals.assistants.join(", "),
  ];
  const filtered = [
    d.filter.assistant ? `only ${d.totals.assistants.join(", ") || d.filter.assistant}` : "",
    d.filter.intent ? `intent: ${d.filter.intent}` : "",
    d.filter.topic ? `topic: ${d.filter.topic}` : "",
    d.filter.tag ? `tag: ${d.filter.tag}` : "",
    d.filter.country ? `asked from ${countryName(d.filter.country)}` : "",
    d.filter.language ? `in ${languageName(d.filter.language)}` : "",
  ].filter(Boolean);
  return [...parts, ...filtered].filter(Boolean).join(" · ");
}

/* ---------- The page ---------- */

const STYLE = `
*{box-sizing:border-box}
html{scroll-padding-top:60px;-webkit-text-size-adjust:100%}
body{margin:0;background:var(--color-porcelain);color:var(--color-obsidian);font:15px/1.55 var(--font-sans)}
a{color:var(--color-cobalt)}
.toc{position:sticky;top:0;z-index:10;background:rgba(251,250,247,.96);border-bottom:1px solid var(--color-stone)}
.toc-in{max-width:1180px;margin:0 auto;display:flex;align-items:center;gap:2px;padding:8px 12px;overflow-x:auto;white-space:nowrap;scrollbar-width:thin}
.toc a{color:var(--color-ink-soft);text-decoration:none;font-size:13px;padding:6px 10px;border-radius:999px}
.toc a:hover,.toc a:focus-visible{background:var(--color-stone);color:var(--color-obsidian)}
.toc .toc-brand{color:var(--color-obsidian);font-weight:600;margin-right:6px;padding-left:4px}
.toc .toc-brand .dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--color-signal);box-shadow:0 0 0 1.5px var(--color-obsidian);margin-right:7px;vertical-align:1px}
main{max-width:1180px;margin:0 auto;padding:24px 16px 72px}
main.summary{max-width:860px}
.notice{background:var(--color-paper);border:1px solid var(--color-stone);border-left:4px solid var(--color-signal);padding:12px 16px;border-radius:8px;margin:0 0 18px}
.alerts{background:var(--color-paper);border:1px solid var(--color-stone);border-left:4px solid var(--color-obsidian);padding:14px 18px;border-radius:8px;margin:0 0 22px;max-width:880px}
.alerts-h{font-weight:600;margin:0 0 8px}
.alerts ul{margin:0;padding-left:18px}
.alerts li{margin:0 0 10px}
.alerts li:last-child{margin-bottom:0}
.alerts li b,.alerts li span{display:block}
.alerts li span{color:var(--color-ink-soft)}
.alerts li span.muted{color:var(--color-ink-muted);margin-top:2px}
.moved{list-style:none;margin:0;padding:0}
.moved>li{border-top:1px solid var(--color-stone);padding:12px 0}
.moved>li:first-child{border-top:0;padding-top:4px}
.moved-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 12px}
.moved-head a{color:var(--color-obsidian);font-weight:500}
.moved ul{margin:6px 0 0;padding-left:18px;color:var(--color-ink-soft);font-size:14px}
.moved .url{overflow-wrap:anywhere}
.moved-head .fig-move{margin-top:0}
.hero-top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.wordmark{height:22px;width:auto;display:block}
.kicker{font:500 12px/1.4 var(--font-mono);color:var(--color-ink-muted);letter-spacing:.06em;text-transform:uppercase}
h1{font-size:clamp(36px,6.4vw,60px);line-height:1;letter-spacing:-.035em;margin:22px 0 10px;font-weight:600;overflow-wrap:anywhere}
.period{color:var(--color-ink-muted);font-size:14px;margin:0 0 16px}
.headline{font-size:clamp(18px,2.3vw,23px);line-height:1.45;letter-spacing:-.01em;max-width:62ch;margin:0 0 26px}
.hl{background:var(--color-signal);border-radius:4px;padding:0 .08em;box-decoration-break:clone;-webkit-box-decoration-break:clone}
h2{font-size:clamp(22px,3vw,28px);line-height:1.15;letter-spacing:-.02em;margin:0 0 6px;font-weight:600}
h3{font-size:16px;line-height:1.3;margin:0 0 4px;font-weight:600}
p{margin:0 0 10px}
.lede{color:var(--color-ink-soft);margin:0 0 18px;max-width:75ch}
.muted{color:var(--color-ink-muted)}
.none{margin:0}
.small{font-size:13px}
.print-only{display:none}
.top3{margin-top:18px}
.top3 ol{margin:6px 0 0;padding-left:20px}
.top3 li{margin:0 0 8px}
.top3 li b{display:block}
.top3 li span{color:var(--color-ink-soft)}
.block{margin-top:64px}
.card{background:var(--color-paper);border:1px solid var(--color-stone);border-radius:14px;padding:20px;min-width:0}
.card+.card{margin-top:12px}
.figs{display:grid;grid-template-columns:repeat(var(--cols,6),minmax(0,1fr));gap:12px}
.fig{background:var(--color-paper);border:1px solid var(--color-stone);border-radius:14px;padding:16px 16px 12px;display:flex;flex-direction:column;min-width:0}
.fig-hero{grid-column:span 2}
.fig-label{font-size:13px;color:var(--color-ink-soft);font-weight:500}
.fig-value{font-size:34px;line-height:1.1;letter-spacing:-.03em;font-weight:600;margin:6px 0 2px}
.fig-hero .fig-value{font-size:54px}
.fig-detail{font-size:13px;color:var(--color-ink-muted)}
.fig-move{font-size:13px;margin-top:8px;color:var(--color-ink-muted)}
.fig-move b{font-weight:600}
.fig-move.up b{color:#006c10}
.fig-move.down b{color:#b3261e}
.fig-move.flat b{color:var(--color-ink-soft)}
.fig-spark{margin-top:auto;padding-top:10px}
.spark{display:block;max-width:100%;height:auto}
.todo{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.todo li{background:var(--color-paper);border:1px solid var(--color-stone);border-radius:14px;padding:16px 18px 16px 58px;position:relative;min-width:0}
.todo .n{position:absolute;left:16px;top:16px;width:28px;height:28px;border-radius:50%;background:var(--color-porcelain);border:1px solid var(--color-stone);font:600 13px/26px var(--font-sans);text-align:center}
.todo li.first .n{background:var(--color-signal);border-color:var(--color-obsidian)}
.group{font:500 11px/1.4 var(--font-mono);letter-spacing:.05em;text-transform:uppercase;color:var(--color-ink-muted);margin:3px 0 6px}
.how{font-size:13px;color:var(--color-ink-soft);margin:10px 0 0}
.how code{display:table;margin-top:6px}
code{font:500 12.5px/1.5 var(--font-mono);background:var(--color-porcelain);border:1px solid var(--color-stone);border-radius:5px;padding:1px 6px;white-space:pre-wrap;word-break:break-word}
.legend{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:13px;color:var(--color-ink-soft);margin:0 0 10px;padding:0;list-style:none}
.legend li{display:flex;align-items:center;gap:7px}
.sw{display:inline-block;width:16px;height:3px;border-radius:2px}
.sw-you{height:8px;background:var(--color-signal);position:relative;border-radius:4px}
.sw-you::after{content:"";position:absolute;left:0;right:0;top:3px;height:2px;background:var(--color-obsidian)}
.ev{font-size:13px;color:var(--color-ink-soft);display:flex;gap:16px;flex-wrap:wrap;margin:10px 0 0}
.ev span{display:inline-flex;align-items:center;gap:6px}
.chart{display:block;width:100%;height:auto;overflow:visible}
.chart .tick{font:11.5px var(--font-sans);fill:var(--color-ink-muted)}
.chart .end{font:600 12.5px var(--font-sans);fill:var(--color-obsidian)}
.chart .end-value{font-weight:400;fill:var(--color-ink-soft)}
.chart .you-label{font-weight:600;fill:var(--color-obsidian)}
.narrow{display:none}
.tableview{margin-top:14px}
details>summary{cursor:pointer}
.tableview>summary{font-size:13px;color:var(--color-cobalt)}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid var(--color-stone);vertical-align:top}
tbody tr:last-child td{border-bottom:0}
th{font:500 11px/1.4 var(--font-mono);color:var(--color-ink-muted);text-transform:uppercase;letter-spacing:.05em;white-space:nowrap;background:var(--color-paper)}
th[data-dir]::after{content:" ↓"}
th[data-dir="asc"]::after{content:" ↑"}
th.sorter{cursor:pointer}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
tr.you-row td{background:color-mix(in srgb,var(--color-signal) 22%,var(--color-paper))}
.brand-cell{display:flex;align-items:center;gap:8px;white-space:nowrap;font-weight:500}
.brand-cell .sw{width:10px;height:10px;border-radius:50%}
.brand-cell .sw-you{width:10px;height:10px;border-radius:50%;box-shadow:0 0 0 1.5px var(--color-obsidian)}
.brand-cell .sw-you::after{display:none}
.mini{display:inline-block;width:56px;height:6px;border-radius:3px;background:#ebe9e2;margin-right:8px;vertical-align:middle;overflow:hidden}
.mini span{display:block;height:100%;border-radius:3px}
.chip{display:inline-block;font:500 11px/1.5 var(--font-mono);color:var(--color-ink-soft);background:var(--color-porcelain);border:1px solid var(--color-stone);border-radius:999px;padding:1px 8px;white-space:nowrap}
.pill{display:inline-block;font-size:12px;line-height:1.5;border-radius:999px;padding:1px 8px;background:var(--color-porcelain);border:1px solid var(--color-stone);color:var(--color-ink-soft);white-space:nowrap}
.pill-you{background:var(--color-signal);border-color:var(--color-obsidian);color:var(--color-obsidian)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:12px}
.cards .card+.card{margin-top:0}
.ast h3{display:flex;justify-content:space-between;gap:8px;align-items:baseline}
.ast .big{font-size:28px;font-weight:600;letter-spacing:-.02em;line-height:1.1}
.ast .label{font-size:12px;color:var(--color-ink-muted);margin:0 0 10px;min-height:2.6em}
.ast .row{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap;margin-bottom:12px;font-size:13px;color:var(--color-ink-muted)}
.heat-table td,.heat-table th{padding:8px 10px}
.heat-table .q-col{min-width:260px;max-width:420px;position:sticky;left:0;background:var(--color-paper);z-index:1;box-shadow:1px 0 0 var(--color-stone)}
td.heat{text-align:center;font-variant-numeric:tabular-nums;white-space:nowrap;min-width:78px;border-left:2px solid var(--color-paper);border-bottom:2px solid var(--color-paper)}
td.heat b{font-weight:600}
td.heat span{color:var(--color-ink-muted);font-size:12px}
td.heat.dark{color:#fff}
td.heat.dark span{color:rgba(255,255,255,.82)}
td.heat.empty{color:var(--color-mist)}
.heat-table tfoot td{border-top:1px solid var(--color-stone);font-weight:600}
.scale{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--color-ink-muted);margin-top:12px;flex-wrap:wrap}
.scale i{display:inline-block;width:26px;height:12px;border-radius:3px}
[hidden]{display:none!important}
.filter{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:0 0 12px}
.filter input,.filter select{font:inherit;font-size:14px;padding:8px 12px;border:1px solid var(--color-stone);border-radius:10px;background:var(--color-paper);color:var(--color-obsidian)}
.filter input{flex:1 1 220px}
.filter output{font-size:13px;color:var(--color-ink-muted)}
details.q{background:var(--color-paper);border:1px solid var(--color-stone);border-radius:14px;margin-bottom:10px}
details.q>summary{list-style:none;padding:14px 18px 14px 44px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 16px;align-items:center;position:relative}
details.q>summary::-webkit-details-marker{display:none}
details.q>summary::before{content:"";position:absolute;left:19px;top:22px;width:7px;height:7px;border-right:2px solid var(--color-ink-soft);border-bottom:2px solid var(--color-ink-soft);transform:rotate(-45deg)}
details.q[open]>summary::before{transform:rotate(45deg);top:20px}
details.q[open]>summary{border-bottom:1px solid var(--color-stone)}
details.answer>summary{list-style:none;position:relative;padding-left:32px!important}
details.answer>summary::-webkit-details-marker{display:none}
details.answer>summary::before{content:"";position:absolute;left:14px;top:16px;width:6px;height:6px;border-right:2px solid var(--color-ink-muted);border-bottom:2px solid var(--color-ink-muted);transform:rotate(-45deg)}
details.answer[open]>summary::before{transform:rotate(45deg);top:14px}
.q-text{font-weight:500;overflow-wrap:anywhere}
.q-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
.q-rate{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.q-rate b{font-size:18px}
.q-dots{display:flex;gap:4px;justify-content:flex-end;margin-top:6px}
.q-dots i{width:12px;height:12px;border-radius:3px;display:inline-block}
.q-body{padding:16px 18px 18px}
.q-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-bottom:14px;font-size:14px}
.q-facts>div{background:var(--color-porcelain);border-radius:10px;padding:10px 12px}
.q-facts b{display:block;font:500 11px/1.4 var(--font-mono);text-transform:uppercase;letter-spacing:.05em;color:var(--color-ink-muted);margin-bottom:4px}
details.answer{border:1px solid var(--color-stone);border-radius:10px;margin-top:8px;background:#fff}
details.answer>summary{padding:10px 14px;display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center;font-size:14px}
.answer-who{font-weight:600}
.answer-when{color:var(--color-ink-muted);font-size:13px}
.answer-preview{flex-basis:100%;color:var(--color-ink-soft);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
details.answer[open] .answer-preview{display:none}
.answer-body{padding:4px 14px 14px;border-top:1px solid var(--color-stone)}
.answer-meta{font-size:13px;margin-top:10px}
.answer-meta p{margin:0 0 4px}
.answer-text{white-space:pre-wrap;overflow-wrap:anywhere;font-size:14.5px;line-height:1.62;margin:10px 0;padding:14px 16px;background:var(--color-paper);border-radius:8px;border:1px solid var(--color-stone)}
.answer-heading{display:inline-block}
.you-mark{background:var(--color-signal);color:var(--color-obsidian);border-radius:3px;padding:0 .12em;box-decoration-break:clone;-webkit-box-decoration-break:clone}
.rival{text-decoration-line:underline;text-decoration-thickness:2px;text-underline-offset:3px}
.other-brand{text-decoration-line:underline;text-decoration-style:dotted;text-decoration-color:var(--color-mist);text-underline-offset:3px}
.ref{color:var(--color-ink-muted);font-size:.92em;border-bottom:1px dotted var(--color-mist)}
.answer-list{font-size:13px;margin-top:10px}
.answer-list ul{margin:4px 0 0;padding-left:18px}
.url{font-family:var(--font-mono);font-size:12.5px;overflow-wrap:anywhere;color:var(--color-ink-soft)}
.url.own{color:var(--color-obsidian)}
.hbars{display:grid;gap:7px}
.hbar{display:grid;grid-template-columns:minmax(72px,34%) minmax(40px,1fr) auto;gap:10px;align-items:center;font-size:13px}
.hbar-label{color:var(--color-ink-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hbar.you .hbar-label{color:var(--color-obsidian);font-weight:600}
.hbar-track{height:10px;border-radius:3px;background:#ebe9e2;overflow:hidden}
.hbar-fill{display:block;height:100%;border-radius:3px}
.hbar.you .hbar-fill{box-shadow:inset 0 -2px 0 var(--color-obsidian)}
.hbar-value{font-variant-numeric:tabular-nums;min-width:3ch;text-align:right}
.grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.grid2 .card+.card{margin-top:0}
.stack>*+*{margin-top:12px}
.stats{display:flex;gap:18px;flex-wrap:wrap;margin:6px 0 12px}
.stats .fig-value{font-size:26px}
.recheck{display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap;font-variant-numeric:tabular-nums}
.recheck i{font-style:normal;font-size:12px;border:1px solid var(--color-stone);border-radius:6px;padding:1px 6px;background:var(--color-porcelain);white-space:nowrap}
.recheck i.got{background:color-mix(in srgb,var(--color-signal) 45%,var(--color-paper));border-color:#b5d94a}
dl.defs{display:grid;grid-template-columns:minmax(140px,200px) 1fr;gap:10px 18px;margin:0}
dl.defs dt{font-weight:600}
dl.defs dd{margin:0;color:var(--color-ink-soft)}
ul.notes,ol.notes{margin:0;padding-left:18px;color:var(--color-ink-soft)}
.said{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.said li{border-left:3px solid var(--color-stone);padding:2px 0 2px 12px}
.said li.t-favourable{border-left-color:#00b894}
.said li.t-unfavourable{border-left-color:#ec4647}
.said q{display:block;font-size:13px;color:var(--color-ink-soft);margin-top:3px;quotes:"“" "”"}
.said q::before{content:open-quote}.said q::after{content:close-quote}
.not-you{color:var(--color-ink-muted);font-size:12.5px;white-space:nowrap}
tr.topic-row td{font-weight:600;font-size:12.5px;letter-spacing:.02em;color:var(--color-ink-soft);background:var(--color-porcelain);padding-top:10px}
code.line{white-space:pre;display:inline-block}
ul.notes li,ol.notes li{margin:5px 0}
footer{margin-top:64px;padding-top:20px;border-top:1px solid var(--color-stone);display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;color:var(--color-ink-muted);font-size:13px}
@media (max-width:1000px){.figs{grid-template-columns:repeat(var(--rest,4),minmax(0,1fr))}.fig-hero{grid-column:1/-1}}
main.summary .figs{grid-template-columns:repeat(var(--rest,4),minmax(0,1fr))}
main.summary .fig-hero{grid-column:1/-1}
@media (max-width:720px){
  main{padding:16px 14px 56px}
  .figs,main.summary .figs{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
  .fig{padding:14px 14px 10px}
  .fig-value{font-size:28px}
  .fig-hero .fig-value{font-size:46px}
  .todo,.grid2{grid-template-columns:1fr}
  .grid2 .card+.card{margin-top:0}
  .todo li{padding:14px 14px 14px 52px}
  .todo .n{left:12px;top:14px}
  .wide{display:none}
  .narrow{display:block}
  .card{padding:16px 14px}
  details.q>summary{grid-template-columns:1fr;padding:14px 16px 14px 40px}
  details.q>summary::before{left:16px}
  table.tw{min-width:720px}
  table.tw-s{min-width:540px}
  .sticky1 td:first-child,.sticky1 th:first-child{position:sticky;left:0;z-index:1;background:var(--color-paper);box-shadow:1px 0 0 var(--color-stone)}
  .sticky1 tr.you-row td:first-child{background:color-mix(in srgb,var(--color-signal) 22%,var(--color-paper))}
  .q-rate{text-align:left}
  .q-dots{justify-content:flex-start}
  .heat-table .q-col{min-width:180px;max-width:200px;font-size:13px}
  dl.defs{grid-template-columns:1fr;gap:2px}
  dl.defs dd{margin-bottom:10px}
  .block{margin-top:52px}
}
@media print{
  @page{margin:14mm}
  body{background:#fff;font-size:12px}
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .toc,.filter,.tableview{display:none!important}
  main{padding:0;max-width:none}
  .block{margin-top:28px;break-inside:auto}
  #summary{break-after:page}
  .print-only{display:block!important}
  .fig-spark{display:none}
  .figs,main.summary .figs{grid-template-columns:repeat(var(--n,5),minmax(0,1fr))!important;gap:8px}
  .fig-hero{grid-column:span 1!important}
  .fig-hero .fig-value,.fig-value{font-size:24px}
  .fig{padding:10px}
  .fig-move{font-size:11px}
  h1{font-size:34px;margin-top:12px}
  .headline{font-size:15px}
  .card,.fig,.todo li,details.q,tr{break-inside:avoid}
  .wide{display:block}.narrow{display:none}
  .scroll{overflow:visible}
  table.tw,table.tw-s{min-width:0}
  details.answer{display:none}
}
`;

/** Sorting tables and filtering questions, where scripts run. Nothing depends on it: the page is whole without it. */
export const DASHBOARD_SCRIPT = `(()=>{for(const e of document.querySelectorAll("[data-js]"))e.hidden=false;
for(const t of document.querySelectorAll("table.sortable")){const hs=[...t.tHead.rows[0].cells];hs.forEach((h,c)=>{h.tabIndex=0;h.classList.add("sorter");const go=()=>{const b=t.tBodies[0],rs=[...b.rows],d=h.dataset.dir==="desc"?"asc":"desc";hs.forEach(x=>delete x.dataset.dir);h.dataset.dir=d;const v=r=>{const x=r.cells[c];const s=x?(x.dataset.v??x.textContent.trim()):"";const n=parseFloat(s);return isNaN(n)?s.toLowerCase():n};rs.sort((a,b)=>{const x=v(a),y=v(b),k=typeof x=="number"&&typeof y=="number"?x-y:String(x).localeCompare(String(y));return d==="asc"?k:-k});for(const r of rs)b.appendChild(r)};h.addEventListener("click",go);h.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();go()}})})}
const f=document.getElementById("q-filter");if(f){const i=f.querySelector("input"),s=f.querySelector("select"),o=f.querySelector("output");const run=()=>{const q=i.value.trim().toLowerCase(),k=s.value;let n=0;for(const d of document.querySelectorAll("details.q")){const ok=(!q||d.dataset.text.includes(q))&&(!k||d.dataset.filter.split(" ").includes(k));d.hidden=!ok;if(ok)n++}o.textContent=n+" shown"};i.addEventListener("input",run);s.addEventListener("change",run)}})();`;

/** The content policy: nothing from outside, and only our own script, by its hash. */
export function dashboardPolicy(script: boolean) {
  const hash = createHash("sha256").update(DASHBOARD_SCRIPT).digest("base64");
  return `default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; ${script ? `script-src 'sha256-${hash}'; ` : ""}base-uri 'none'; form-action 'none'`;
}

function page(body: string, options: { script: boolean; fonts: boolean; title: string }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${dashboardPolicy(options.script)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="${COLORS.porcelain}">
<title>${esc(options.title)}</title>
<style>
${options.fonts ? fontFaces() : ""}${tokensCss()}${STYLE}</style>
</head>
<body>
${body}
${options.script ? `<script>${DASHBOARD_SCRIPT}</script>` : ""}
</body>
</html>
`;
}

function footer(d: Dashboard, offer: Offer | null | undefined) {
  return (
    `<footer><span>${esc(`${BRAND.credit} · generated ${d.generatedAt.slice(0, 16).replace("T", " ")} UTC`)}</span>` +
    (offer ? `<span>${esc(offer.text)}: <a href="${esc(offer.link)}">see the plans</a> · <a href="${esc(offer.talk)}">or have us do it</a></span>` : "") +
    `</footer>`
  );
}

/** What's new since the previous check, at the top. Light: a paper box with a thin ink edge. */
function alertsBox(d: Dashboard) {
  if (!d.alerts.length) return "";
  const head = d.alerts.length === 1 ? "New since the last check" : `${d.alerts.length} things new since the last check`;
  return (
    `<div class="alerts" role="note"><p class="alerts-h">${esc(head)}</p><ul>` +
    d.alerts
      .map((alert) => `<li><b>${esc(alert.title)}</b><span>${esc(alert.detail)}</span>${alert.causes.length ? `<span class="muted small">${esc(`Changed at the same time: ${alert.causes.join("; ")}.`)}</span>` : ""}</li>`)
      .join("") +
    `</ul></div>`
  );
}

/** Each question that moved past its margin, with what changed in its answers. */
function movedCard(d: Dashboard) {
  if (!d.period.like) return "";
  const pages = (label: string, items: { url: string; answers: number; own: boolean }[]) =>
    items.length ? [`${label}: ${items.map((page) => `<span class="url">${esc(page.url)}</span>${page.own ? ` <span class="pill pill-you">yours</span>` : ""} <span class="muted">(${page.answers})</span>`).join(", ")}`] : [];
  const names = (label: string, items: string[]) => (items.length ? [`${label}: ${esc(items.join(", "))}`] : []);
  const body = d.moved.length
    ? `<ul class="moved">${d.moved
        .map((item) => {
          const move = moveText({ change: item.change, margin: item.margin, clear: true });
          const evidence = [
            ...pages("Newly cited", item.newlyCited),
            ...pages("No longer cited", item.noLongerCited),
            ...names("Newly recommended", item.newlyRecommended),
            ...names("No longer recommended", item.noLongerRecommended),
            ...item.live.map((page) => `${esc(`Your page went live: ${page.title} (${longDay(page.day)})`)}`),
            ...item.models.map((change) => esc(`the model behind ${change.assistant} changed: ${change.before.join(", ")} → ${change.now.join(", ")}`)),
          ];
          return (
            `<li><div class="moved-head"><a href="#${esc(item.id)}">${esc(item.text)}${item.place ? ` (${esc(item.place)})` : ""}</a><span class="fig-move ${move.cls}"><b>${move.arrow} ${esc(move.text)}</b></span><span class="muted small">${esc(`${item.before.n} of ${item.before.of} before, ${item.now.n} of ${item.now.of} now`)}</span></div>` +
            (evidence.length ? `<ul>${evidence.map((line) => `<li>${line}</li>`).join("")}</ul>` : `<p class="muted small">The cause isn't visible in the answers: no page newly cited or dropped, no brand newly recommended, no page of yours live and no model change.</p>`) +
            `</li>`
          );
        })
        .join("")}</ul>`
    : empty("No question moved by more than the usual variation.");
  return `<div class="card" style="margin-top:12px"><h3>Questions that moved</h3><p class="muted">${esc(`Against the ${d.period.days} days before, on the same assistants, past each question's margin; with what changed in its answers. What changed alongside isn't proof of the cause.`)}</p>${body}</div>`;
}

/** The measures beside the headline's: ways of asking, other figures, AI Overviews, how complete the answers are. */
function measuresBlock(d: Dashboard) {
  const rows = measureRows(d);
  const move = (row: MeasureRow) => (row.change === null ? "–" : `${esc(`${row.change >= 0 ? "+" : "−"}${Math.abs(row.change).toFixed(row.unit === "places" ? 1 : 0)} ${row.unit}`)}<div class="muted" style="font-size:12.5px">${row.clear ? "more than" : "within"} the usual variation</div>`);
  const card = (title: string, note: string, head: string[], lines: string[][]) =>
    lines.length ? `<div class="card" style="margin-top:12px"><h3>${esc(title)}</h3>${note ? `<p class="muted">${esc(note)}</p>` : ""}<div class="scroll"><table class="tw-s"><thead><tr>${head.map((cell) => `<th>${esc(cell)}</th>`).join("")}</tr></thead><tbody>${lines.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>` : "";
  const of = (group: MeasureRow["group"]) => rows.filter((row) => row.group === group);
  const more = new Set(d.moreFigures.map((figure) => figure.label));
  const text = (name: string) => d.method.measures.find((measure) => measure.name === name)?.text ?? "";
  return (
    `<h3 id="measures" style="margin-top:26px">More measures</h3><p class="muted">The same answers, looked at in other ways. Each says what it counts; Method has every definition.</p>` +
    (d.modes.length > 1 ? card("Ways of asking", "Each way of asking is its own series. The headline counts one, and none is added to another.", ["Asked", "Assistants", "Names you", "It rests on", "Before", "Change"], of("ways").map((row) => [esc(row.mode), esc(row.name.replace(/^Visibility, /, "")), `<b>${esc(row.value)}</b>`, esc(row.detail), esc(row.before ?? "–"), move(row)])) : "") +
      card("About you", "", ["Measure", "Now", "It rests on", "Before", "Change"], of("figures").filter((row) => more.has(row.name)).map((row) => [`<b>${esc(row.name)}</b><div class="muted" style="font-size:12.5px">${esc(text(row.name))}</div>`, `<b>${esc(row.value)}</b>`, esc(row.detail), esc(row.before ?? "–"), move(row)])) +
      card("By country", "Each country asked from, on its own: a question in one is never compared with a question in another.", ["Asked from", "Names you", "It rests on", "Before", "Change"], of("countries").map((row) => [`<b>${esc(row.name)}</b>`, `<b>${esc(row.value)}</b>`, esc(row.detail), esc(row.before ?? "–"), move(row)])) +
      card("By language", "", ["Language", "Names you", "It rests on", "Before", "Change"], of("languages").map((row) => [`<b>${esc(row.name)}</b>`, `<b>${esc(row.value)}</b>`, esc(row.detail), esc(row.before ?? "–"), move(row)])) +
      card("Google's AI Overviews", text("Google's AI Overviews"), ["Rate", "Now", "It rests on"], of("overviews").map((row) => [esc(row.name), `<b>${esc(row.value)}</b>`, esc(row.detail)])) +
      card("Each brand", "", ["Brand's measure", "Now", "It rests on"], of("brands").map((row) => [esc(row.name), `<b>${esc(row.value)}</b>`, esc(row.detail)])) +
      card("Answers collected", text("Collected"), ["Assistant", "Collected", "It rests on"], of("health").map((row) => [esc(row.name.replace(/: collected$/, "")), `<b>${esc(row.value)}</b>`, esc(row.detail)]))
  );
}

const FROM_LABELS: Record<string, string> = { searches: "Assistants' searches", console: "Google Search Console", competitor: "A competitor", gap: "A gap" };

/** Questions worth adding and worth pausing: proposals, each with what it rests on. */
function suggestCard(d: Dashboard) {
  const { add, pause } = d.suggest;
  if (!add.length && !pause.length) return "";
  const adding = add.length
    ? `<h3>Questions worth adding</h3><p class="muted">Proposals only: none is asked until ${d.commands ? "you or your agent add it (<code>npx answerkit questions --add n</code>; <code>--reject n</code> and it isn't proposed again)" : "it's added"}. Impressions are Google's, where a Search Console search matches; no volume is given where none does.</p>` +
      `<div class="scroll"><table class="tw"><thead><tr><th class="n">#</th><th>Question</th><th>Intent</th><th>From</th><th>What it rests on</th><th class="n">Impressions</th></tr></thead><tbody>${add
        .map(
          (item, index) =>
            `<tr><td class="n">${index + 1}</td><td>${item.text ? esc(item.text) : `<span class="muted">${esc(item.topic ? `On “${item.topic}”: to word` : "To word")}</span>`}${item.branded ? ` <span class="pill">names you</span>` : ""}</td><td>${item.intent ? chip(item.intent) : "–"}</td><td style="white-space:nowrap">${esc(FROM_LABELS[item.from] ?? item.from)}</td><td>${esc(item.evidence)}</td><td class="n">${item.impressions === null ? "–" : item.impressions.toLocaleString("en")}</td></tr>`,
        )
        .join("")}</tbody></table></div>`
    : "";
  const pausing = pause.length
    ? `<h3${add.length ? ' style="margin-top:18px"' : ""}>Worth pausing</h3><p class="muted">Eight weeks of answers that never name you, or always do, on every assistant: they've stopped telling you much. ${d.commands ? "Pause one with <code>npx answerkit questions --pause n</code>; <code>--keep n</code> keeps it asked." : "Pausing one saves what it costs; it can be asked again later."}</p><ol class="notes">${pause
        .map((item) => `<li><b>${esc(item.text)}</b> <span class="muted">${esc(`${item.evidence}${item.perCheckUsd > 0 ? ` Pausing it saves about $${item.perCheckUsd.toFixed(2)} a check.` : ""}`)}</span></li>`)
        .join("")}</ol>`
    : "";
  return `<div class="card" style="margin-top:12px">${adding}${pausing}</div>`;
}

function notices(d: Dashboard) {
  const out: string[] = [];
  if (d.check.status !== "done") out.push(`This check isn't finished (${d.check.status}). The numbers cover the answers stored so far; ${d.commands ? "run npx answerkit check --yes to finish it" : "the next run finishes it"}.`);
  if (d.damaged) out.push(`${plural(d.damaged, "stored line")} couldn't be read (a write cut off by a crash) and ${d.damaged === 1 ? "is" : "are"} left out.`);
  return out.map((text) => `<p class="notice">${esc(text)}</p>`).join("");
}

/** The full report for people: one self-contained page. */
export function dashboardHtml(d: Dashboard, offer?: Offer | null) {
  const markers = answerMarkers(d);
  const parts: string[] = [];
  const counting = d.totals.branded.questions && !d.totals.branded.counted ? " Questions that name you are counted apart." : "";

  /* The headline and the figures */
  parts.push(
    `<section id="summary">` +
      `<div class="hero-top">${wordmark()}<span class="kicker">AI visibility report</span></div>` +
      `<h1>${esc(d.brand.name)}</h1>` +
      `<p class="period">${esc(periodLine(d, true))}</p>` +
      notices(d) +
      alertsBox(d) +
      `<p class="headline">${d.headline}</p>` +
      figuresGrid(d.figures) +
      `<div class="print-only">${topThree(d)}</div>` +
      `</section>`,
  );

  /* What to do next */
  parts.push(
    section(
      "todo",
      "What to do next",
      "The first few are one of each kind, the biggest of each; the rest follow by the answers at stake. Each says what it rests on and what does it; a gain is never promised.",
      d.todo.length
        ? `<ol class="todo">${d.todo
            .map(
              (item, index) =>
                `<li class="${index < 3 ? "first" : ""}"><span class="n">${index + 1}</span><p class="group">${esc(TODO_GROUPS[item.group])}</p><h3>${esc(item.title)}</h3><p class="muted">${esc(item.evidence)}</p><p class="how">${esc(item.how)}${item.command ? ` <code>${esc(item.command)}</code>` : ""}</p></li>`,
            )
            .join("")}</ol>`
        : empty("Nothing to suggest yet: there are no answers in the period."),
    ),
  );

  /* Over time */
  const xs = d.series.days.map((day) => Date.parse(`${day}T12:00:00Z`));
  const labels = d.series.days.map(shortDay);
  const events = d.series.events.map((event) => ({ at: Date.parse(`${event.day}T12:00:00Z`), kind: event.kind, label: event.label }));
  const legend = `<ul class="legend">${d.series.lines
    .map((line) => `<li>${line.you ? `<span class="sw sw-you"></span><b>${esc(line.name)} (you)</b>` : `<span class="sw" style="background:${line.color}"></span>${esc(line.name)}`}</li>`)
    .join("")}</ul>`;
  const eventKinds = new Set(d.series.events.map((event) => event.kind));
  const eventKey = eventKinds.size
    ? `<div class="ev">${eventKinds.has("page") ? `<span><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M1 12 L7 1 L13 12 Z" fill="${CHART_INK.ink}"/></svg>Page went live</span>` : ""}${eventKinds.has("fix") ? `<span><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5" fill="${CHART_INK.paper}" stroke="${CHART_INK.ink}" stroke-width="2"/></svg>Fix made</span>` : ""}${eventKinds.has("model") ? `<span><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1 L13 7 L7 13 L1 7 Z" fill="${CHART_INK.muted}"/></svg>Assistant's model changed</span>` : ""}</div>`
    : "";
  const trendTable = `<details class="tableview"><summary>Show the numbers</summary><div class="scroll"><table><thead><tr><th>Check</th>${d.series.lines.map((line) => `<th class="n">${esc(line.name)}</th>`).join("")}</tr></thead><tbody>${labels
    .map((label, index) => `<tr><td>${esc(label)}</td>${d.series.lines.map((line) => `<td class="n">${line.values[index] === null ? "–" : pct(line.values[index]!)}</td>`).join("")}</tr>`)
    .join("")}</tbody></table></div></details>`;
  const chartTitle = "Visibility at each check, you and tracked competitors";
  parts.push(
    section(
      "trend",
      "You against competitors, over time",
      "Visibility at each check: the share of its answers that name each brand. Marks under the axis show when a page went live, a fix was made or an assistant's model changed. Hover a point for its number.",
      d.series.days.length > 1
        ? `<div class="card">${legend}<div class="wide">${lineChart({ x: xs, labels, series: d.series.lines, events, width: 1080, height: 360, title: chartTitle })}</div>` +
            `<div class="narrow">${lineChart({ x: xs, labels, series: d.series.lines, events, width: 340, height: 270, compact: true, title: chartTitle })}</div>${eventKey}${trendTable}</div>${movedCard(d)}`
        : `<div class="card">${empty("One check so far: the lines start with the next one.")}${d.series.days.length ? trendTable : ""}</div>`,
    ),
  );

  /* The brands */
  const sentiment = d.brands.some((brand) => brand.sentiment);
  const brandRows = d.brands
    .map((brand) => {
      const move = brand.moved ? moveText(brand.moved) : null;
      return (
        `<tr class="${brand.you ? "you-row" : ""}">` +
        `<td data-v="${esc(brand.name)}"><span class="brand-cell">${brand.you ? `<span class="sw sw-you" style="background:${COLORS.signal}"></span>` : `<span class="sw" style="background:${brand.color}"></span>`}${esc(brand.name)}${brand.you ? ` <span class="muted">(you)</span>` : ""}</span></td>` +
        `<td class="n" data-v="${ratio(brand.visibility).toFixed(4)}" title="${esc(`${brand.visibility.n} of ${brand.visibility.of} answers`)}">${rateBar(ratio(brand.visibility), brand.you, brand.color)}${pct(brand.visibility)}</td>` +
        `<td class="n" data-v="${brand.moved ? brand.moved.change.toFixed(2) : ""}">${move ? `<span class="fig-move ${move.cls}" title="${esc(`${brand.before ? `before: ${brand.before.n} of ${brand.before.of}; ` : ""}${move.note}`)}"><b>${move.arrow ? `${move.arrow} ` : ""}${esc(move.text.replace(/ points?$/, ""))}</b></span>` : "–"}</td>` +
        `<td class="n" data-v="${brand.share.toFixed(4)}">${pct(brand.share)}</td>` +
        `<td class="n" data-v="${brand.position ?? 99}" title="${esc(`ranked in ${plural(brand.ranked, "answer")}`)}">${brand.position ? brand.position.toFixed(1) : "–"}</td>` +
        `<td class="n" data-v="${ratio(brand.first).toFixed(4)}" title="${esc(`${brand.first.n} of ${brand.first.of}`)}">${pct(brand.first)}</td>` +
        `<td class="n" data-v="${ratio(brand.recommended).toFixed(4)}" title="${esc(`${brand.recommended.n} of ${brand.recommended.of}`)}">${pct(brand.recommended)}</td>` +
        `<td class="n" data-v="${ratio(brand.cited).toFixed(4)}" title="${esc(`${brand.cited.n} of ${brand.cited.of}`)}">${pct(brand.cited)}</td>` +
        (sentiment ? `<td class="n" data-v="${brand.sentiment?.score ?? -1}">${brand.sentiment ? brand.sentiment.score : "–"}</td>` : "") +
        `</tr>`
      );
    })
    .join("");
  const compared = d.period.like ? `Change is against the ${d.period.days} days before, on the same questions and assistants only.` : `There's no earlier period to compare with yet.`;
  parts.push(
    section(
      "brands",
      "The brands",
      esc(`You and every brand in competitors.yaml, over the ${plural(d.totals.answers, "answer")} in the period. ${compared}${counting}`),
      `<div class="card"><div class="scroll"><table class="sortable tw sticky1"><thead><tr><th>Brand</th><th class="n">Visibility</th><th class="n">Change</th><th class="n">Share of voice</th><th class="n">Position</th><th class="n">First place</th><th class="n">Recommended</th><th class="n">Site cited</th>${sentiment ? `<th class="n">Sentiment</th>` : ""}</tr></thead><tbody>${brandRows}</tbody></table></div><p class="muted small" style="margin:12px 0 0">A change in green or red is more than the usual variation; in grey, within it. Hover a number for its count.</p></div>` +
        `<div class="card"><h3>Named often, not tracked</h3>${
          d.untracked.length
            ? `<p class="muted">Recommended in two answers or more and not in competitors.yaml. Add the ones that are your competitors, so they get their own line.</p><div class="scroll"><table class="tw-s"><thead><tr><th>Brand</th><th class="n">Recommended in</th><th class="n">Named in</th><th class="n">Questions</th><th>To track it, in competitors.yaml</th></tr></thead><tbody>${d.untracked
                .map((item) => `<tr><td>${esc(item.name)}${item.aliases?.length ? `<div class="muted" style="font-size:12px">${esc(`also written ${item.aliases.join(", ")}`)}</div>` : ""}</td><td class="n">${item.recommended}</td><td class="n">${item.named}</td><td class="n">${item.questions}</td><td><code class="line">${esc(item.line ?? `- name: ${item.name}`)}</code></td></tr>`)
                .join("")}</tbody></table></div>`
            : empty("No brand outside competitors.yaml was recommended in two answers or more.")
        }${d.untracked.length && d.commands ? `<p class="muted small" style="margin:12px 0 0">Not a competitor? <code>npx answerkit competitors --reject "Name"</code> and it isn't proposed again.</p>` : ""}${
          d.aliases.length
            ? `<h3 style="margin-top:18px">Spellings that look like a tracked brand</h3><p class="muted">Add the right ones to the brand's aliases, so the answers that use them count${d.commands ? "; <code>npx answerkit competitors</code> lists them" : ""}.</p><ul class="notes">${d.aliases.map((item) => `<li>${esc(`“${item.alias}” for ${item.brand}`)} <span class="muted">${esc(`(${item.answers} ${item.answers === 1 ? "answer" : "answers"})`)}</span></li>`).join("")}</ul>`
            : ""
        }</div>` + saidHtml(d),
    ),
  );

  /* By assistant */
  const barMax = Math.max(0.0001, ...d.assistants.flatMap((card) => card.brands.map((brand) => brand.rate)));
  parts.push(
    section(
      "assistants",
      "By assistant",
      "Each assistant on its own: how often it names you, and the brands it names most.",
      (d.assistants.length
        ? `<div class="cards">${d.assistants
            .map((card) => {
              const move = card.moved ? moveText(card.moved) : null;
              return (
                `<div class="card ast"><h3><span>${esc(card.assistant)}</span><span class="big">${pct(card.you)}</span></h3>` +
                `<p class="label">${esc(card.label.replace(/ \(optional: [^)]*\)/, ""))}</p>` +
                `<div class="row"><span>${esc(`${card.you.n} of ${card.you.of} answers name you`)}</span>${move ? `<span class="fig-move ${move.cls}" style="margin:0" title="${esc(move.note)}"><b>${move.arrow ? `${move.arrow} ` : ""}${esc(move.text)}</b></span>` : ""}<span>${esc(`your site cited in ${card.cited.n}`)}</span></div>` +
                barRows({ rows: card.brands.map((brand) => ({ label: brand.name, value: brand.rate, color: brand.color, you: brand.you })), max: barMax, title: `${card.assistant}: share of answers naming each brand` }) +
                `</div>`
              );
            })
            .join("")}</div>`
        : empty("No answers in the period.")) + measuresBlock(d),
    ),
  );

  /* Questions against assistants */
  const scale = [0, 0.25, 0.5, 0.75, 1].map((value) => `<i style="background:${value === 0 ? HEAT_EMPTY : heatFill(value)}"></i>`).join("");
  parts.push(
    section(
      "grid",
      "Questions against assistants",
      `How often each assistant named you for each question, over the period. Darker means named more often; hover a cell for the brand named most there.${d.totals.branded.questions && !d.totals.branded.counted ? " Questions that name you come last and aren't in the totals." : ""}`,
      (d.grid.rows.length
        ? `<div class="card" style="padding:0"><div class="scroll"><table class="heat-table"><thead><tr><th class="q-col">Question</th>${d.grid.assistants.map((name) => `<th class="n">${esc(name)}</th>`).join("")}<th class="n">${esc(d.modes.length > 1 ? `All of ${MODE_WORDS[d.mode]}` : "All")}</th></tr></thead><tbody>${d.grid.rows
            .map((row, index, rows) => `${row.topic && !row.branded && row.topic !== rows[index - 1]?.topic ? `<tr class="topic-row"><td colspan="${d.grid.assistants.length + 2}">${esc(row.topic)}</td></tr>` : ""}<tr><td class="q-col"><a href="#${esc(row.id)}" style="color:inherit;text-decoration:none">${esc(row.text)}</a>${row.note ? ` <span class="muted" style="font-size:12px">${esc(row.note)}</span>` : ""}${row.branded ? ` ${chip("branded")}` : ""}</td>${row.cells.map((cell, index) => heatCell(cell, d.grid.assistants[index])).join("")}${heatCell(row.all, d.modes.length > 1 ? `All of ${MODE_WORDS[d.mode]}` : "All assistants")}</tr>`)
            .join("")}</tbody><tfoot><tr><td class="q-col">${d.totals.branded.questions && !d.totals.branded.counted ? "All, without branded" : "All questions"}</td>${d.grid.totals.map((cell, index) => heatCell(cell, d.grid.assistants[index])).join("")}${heatCell(d.grid.all, "Everything counted")}</tr></tfoot></table></div></div><div class="scale">Named in none ${scale} all of the answers</div>`
        : empty("No answers in the period.")) + suggestCard(d),
    ),
  );

  /* The questions, opening to their answers */
  const intents = [...new Set(d.questions.map((question) => question.intent).filter((intent): intent is string => Boolean(intent)))];
  const filterOptions: [string, string][] = [
    ["", "All questions"],
    ["named", "Named you at least once"],
    ["not-named", "Never named you"],
    ...intents.map((intent): [string, string] => [`intent-${intent.replace(/\s+/g, "-")}`, `Intent: ${intent}`]),
    ...[...new Set(d.questions.map((question) => question.topic).filter((topic): topic is string => Boolean(topic)))].map((topic): [string, string] => [`topic-${slug(topic)}`, `Topic: ${topic}`]),
    ...[...new Set(d.questions.flatMap((question) => question.tags))].map((tag): [string, string] => [`tag-${slug(tag)}`, `Tag: ${tag}`]),
  ];
  const questionHtml = d.questions
    .map((question) => {
      const filter = [question.you.n ? "named" : "not-named", question.intent ? `intent-${question.intent.replace(/\s+/g, "-")}` : "", question.topic ? `topic-${slug(question.topic)}` : "", ...question.tags.map((tag) => `tag-${slug(tag)}`)].filter(Boolean).join(" ");
      const dots = question.byAssistant
        .map((cell, index) => `<i title="${esc(`${d.grid.assistants[index]}: ${cell.of ? `${cell.n} of ${cell.of}` : "not asked"}`)}" style="background:${cell.of ? (cell.n ? heatFill(cell.n / cell.of) : "#ebe9e2") : "transparent"}"></i>`)
        .join("");
      return (
        `<details class="q" id="${esc(question.id)}" data-text="${esc(question.text.toLowerCase())}" data-filter="${esc(filter)}"><summary>` +
        `<div><div class="q-text">${esc(question.text)}</div><div class="q-chips">${question.place ? chip(question.place) : ""}${question.earlier ? `<span class="chip" title="The question is asked in other words, or from another place, now">earlier wording</span>` : ""}${question.topic ? chip(question.topic) : ""}${question.intent ? chip(question.intent) : ""}${question.tags.map((tag) => chip(`#${tag}`)).join("")}${question.branded ? `<span class="chip" title="Names your brand, so counted apart from the headline">branded</span>` : ""}</div></div>` +
        `<div><div class="q-rate"><b>${pct(question.you)}</b> <span class="muted">${esc(`${question.you.n} of ${question.you.of}`)}</span>${question.before ? `<div class="muted" style="font-size:12px">${esc(`before: ${question.before.n} of ${question.before.of}`)}</div>` : ""}</div><div class="q-dots">${dots}</div></div>` +
        `</summary><div class="q-body"><div class="q-facts">` +
        `<div><b>Named most here</b>${question.top.length ? question.top.map((item) => (item.you ? `<mark class="you-mark">${esc(item.name)}</mark> ${item.n}` : `${esc(item.name)} ${item.n}`)).join(" · ") : `<span class="muted">No brand named.</span>`}</div>` +
        `<div><b>Plan piece aimed at it</b>${question.piece ? `${esc(question.piece.title)} <span class="muted">(${esc(question.piece.status)})</span>` : `<span class="muted">None yet.${d.commands ? " <code>npx answerkit plan</code> adds one when it's a gap." : ""}</span>`}</div>` +
        `<div><b>Answers below</b>${esc(`The ${question.answers.length} from the latest check that asked it (${shortDay(question.latest)}); earlier checks are counted above.`)}</div>` +
        historyBlock(question) +
        `</div>${question.answers.map((answer) => answerBlock(answer, markers)).join("")}</div></details>`
      );
    })
    .join("");
  parts.push(
    section(
      "questions",
      "The questions",
      "Each opens to the answers themselves, in full. Your name is marked; tracked competitors are underlined in their colour. The answers are other people's text, shown as text: links in them aren't followed, their addresses show on hover.",
      d.questions.length
        ? `<div class="filter" id="q-filter" data-js hidden><input type="search" placeholder="Find a question" aria-label="Find a question"><select aria-label="Show">${filterOptions.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join("")}</select><output>${d.questions.length} shown</output></div>${questionHtml}`
        : empty("No answers in the period."),
    ),
  );

  /* Sources */
  const siteKinds = d.sources.sites.some((site) => site.kind);
  const pageExtras = d.sources.pages.some((row) => row.kind || row.names || row.move);
  const kinds = d.sources.kinds;
  const topSite = Math.max(1, d.sources.sites[0]?.answers ?? 1);
  parts.push(
    section(
      "sources",
      "Sources",
      esc(`The pages assistants cite. ${plural(d.sources.cited, "answer")} of ${d.totals.all} cited at least one.`),
      (kinds
        ? `<div class="card"><h3>Whose pages are cited</h3><p class="muted">Share of all citations in the period, by the kind of site.</p>${barRows({
            rows: kinds.map((kind) => ({ label: KIND_LABELS[kind.kind] ?? kind.kind, value: kind.share, color: COLORS.cobalt, you: kind.own })),
            title: "Share of citations by kind of site",
          })}</div>`
        : "") +
        `<div class="card"><h3>Sites cited most</h3>${
          d.sources.sites.length
            ? `<div class="scroll"><table class="sortable tw"><thead><tr><th>Site</th>${siteKinds ? "<th>Kind</th>" : ""}<th class="n">Answers</th><th class="n">They name you</th><th class="n">Questions</th><th>Assistants</th><th>Those answers recommend</th></tr></thead><tbody>${d.sources.sites
                .map(
                  (site) =>
                    `<tr class="${site.own ? "you-row" : ""}"><td class="url" style="white-space:nowrap">${esc(site.domain)}${site.own ? ` <span class="pill pill-you">yours</span>` : ""}</td>${siteKinds ? `<td>${site.kind ? chip(KIND_LABELS[site.kind] ?? site.kind) : "–"}</td>` : ""}<td class="n" data-v="${site.answers}">${rateBar(site.answers / topSite, site.own, COLORS.cobalt)}${site.answers}</td><td class="n" data-v="${site.named}">${esc(`${site.named} of ${site.answers}`)}</td><td class="n">${site.questions}</td><td style="white-space:nowrap">${esc(site.assistants.join(", "))}</td><td>${site.recommends.length ? site.recommends.map((item) => `${esc(item.name)} <span class="muted">${item.n}</span>`).join(", ") : "–"}</td></tr>`,
                )
                .join("")}</tbody></table></div>`
            : empty("No answer in the period cited a page.")
        }</div>` +
        (d.sources.pages.length
          ? `<div class="card"><h3>Pages cited most</h3><div class="scroll"><table class="sortable tw"><thead><tr><th>Page</th><th class="n">Answers</th><th class="n">They name you</th><th class="n">Questions</th>${pageExtras ? "<th>Kind</th><th>Names</th><th>The move</th>" : ""}</tr></thead><tbody>${d.sources.pages
              .map(
                (row) =>
                  `<tr class="${row.own ? "you-row" : ""}"><td><div class="url">${esc(row.url)}</div>${row.title ? `<div class="muted" style="font-size:12.5px">${esc(row.title)}</div>` : ""}</td><td class="n">${row.answers}</td><td class="n" data-v="${row.named}">${esc(`${row.named} of ${row.answers}`)}</td><td class="n">${row.questions}</td>${pageExtras ? `<td>${row.kind ? chip(PAGE_KIND_LABELS[row.kind] ?? row.kind) : "–"}</td><td>${row.status === "refused" ? `<span class="muted">wouldn't be read</span>` : row.names ? (row.names.length ? `${esc(row.names.join(", "))}${!row.own && !row.names.includes(d.brand.name) ? ` <span class="not-you">not you</span>` : ""}` : `<span class="muted">no tracked brand</span>`) : "–"}</td><td>${row.move ? esc(row.move) : "–"}</td>` : ""}</tr>`,
              )
              .join("")}</tbody></table></div></div>`
          : "") +
        gapsHtml(d) +
        `<div class="grid2" style="margin-top:12px"><div class="card"><h3>Your pages, cited or read</h3><p class="muted">Read: a page ChatGPT's searches gave it, whether or not it cited it.</p>${
          d.sources.own.length
            ? `<div class="scroll"><table class="tw-s"><thead><tr><th>Page</th><th class="n">Cited</th><th class="n">Read</th><th class="n">Questions</th></tr></thead><tbody>${d.sources.own
                .map((row) => `<tr><td class="url">${esc(row.url)}</td><td class="n">${row.cited}</td><td class="n">${row.read}</td><td class="n">${row.questions}</td></tr>`)
                .join("")}</tbody></table></div>`
            : empty(d.brand.domains.length ? "No page of yours was cited or read in the period." : "Your site's domain isn't in profile.yaml, so your pages can't be told apart.")
        }</div>` +
        `<div class="card"><h3>Cited, but not named</h3><p class="muted">Your site was cited and the answer still didn't name you.</p>${
          d.sources.citedNotNamed.length ? `<ul class="notes">${d.sources.citedNotNamed.map((item) => `<li>${esc(item.question)} <span class="muted">${esc(`(${item.n})`)}</span></li>`).join("")}</ul>` : empty("None in the period.")
        }<h3 style="margin-top:16px">Named, but not cited</h3><p class="muted">You were named and no page of yours was cited.</p>${
          d.sources.namedNotCited.length ? `<ul class="notes">${d.sources.namedNotCited.map((item) => `<li>${esc(item.question)} <span class="muted">${esc(`(${item.n})`)}</span></li>`).join("")}</ul>` : empty("None in the period.")
        }</div></div>`,
    ),
  );

  /* The searches behind the answers */
  const states = d.searches.rows.some((row) => row.state);
  parts.push(
    section(
      "searches",
      "The searches behind the answers",
      esc(
        d.searches.rows.length
          ? `${plural(d.searches.total, "search", "searches")} in ${plural(d.searches.answersWith, "answer")}, from ${d.searches.answersFrom.join(" and ")}. An answer with no search kept doesn't prove none was run: other assistants don't say what they searched.`
          : "",
      ),
      d.searches.rows.length
        ? `<div class="card"><div class="scroll"><table class="sortable tw"><thead><tr><th>Search</th><th class="n">Times</th><th>From the questions</th>${states ? "<th>For your site</th>" : ""}</tr></thead><tbody>${d.searches.rows
            .slice(0, 40)
            .map((row) => `<tr><td>“${esc(row.query)}”</td><td class="n">${row.times}</td><td>${row.questions.map((question) => `<div style="font-size:13px">${esc(question)}</div>`).join("")}</td>${states ? `<td>${row.state ? chip(SEARCH_STATE_LABELS[row.state]) : "–"}${row.detail ? `<div class="muted" style="font-size:12.5px;margin-top:4px">${esc(row.detail)}</div>` : ""}</td>` : ""}</tr>`)
            .join("")}</tbody></table></div>${d.searches.rows.length > 40 ? `<p class="muted small" style="margin:12px 0 0">${esc(`The 40 run most; ${d.searches.rows.length - 40} more ${d.commands ? "in the CSV (npx answerkit report --csv)" : "not shown"}.`)}</p>` : ""}</div>`
        : empty("No searches kept in the period: only ChatGPT's answers say what it searched, and the kit keeps them from its answers on."),
    ),
  );

  /* Wrong statements */
  parts.push(
    section(
      "statements",
      "Wrong statements",
      "What answers said about you that your fact base contradicts. Nothing is marked wrong by a model alone: your agent checks the answers that name you against facts.md.",
      (d.statements === null
        ? empty("Not reviewed yet: ask your agent to check the answers that name you against facts.md (the answerkit-tracking skill).")
        : !d.statements.length
          ? empty("Reviewed: no answer said anything about you that your fact base contradicts.")
          : `<div class="card"><div class="scroll"><table class="tw"><thead><tr><th>Assistant</th><th>It said</th><th>Your fact base</th><th>Kind</th></tr></thead><tbody>${d.statements
              .map((statement) => `<tr><td><b>${esc(statement.assistant)}</b><div class="muted" style="font-size:12.5px">${esc(statement.question)}</div><div class="muted" style="font-size:12px">${esc(shortDay(statement.day))}</div></td><td>“${esc(statement.says)}”</td><td>${esc(statement.fact)}</td><td>${esc(statement.kind)}</td></tr>`)
              .join("")}</tbody></table></div></div>`) + proposedHtml(d),
    ),
  );

  /* Google, Bing, AI visits and AI crawlers */
  const g = d.data.google;
  const v = d.data.visits;
  const b = d.data.bing;
  const c = d.data.crawlers;
  const change = (nowValue: number, beforeValue: number | null) => {
    if (beforeValue === null) return "";
    const delta = nowValue - beforeValue;
    return ` <span class="fig-move ${delta > 0 ? "up" : delta < 0 ? "down" : "flat"}" style="margin:0" title="${esc(`${beforeValue.toLocaleString("en")} the 28 days before`)}"><b>${delta > 0 ? "▲ " : delta < 0 ? "▼ " : "±"}${Math.abs(delta).toLocaleString("en")}</b></span>`;
  };
  const stat = (value: string, label: string) => `<div><div class="fig-value">${value}</div><div class="muted small">${label}</div></div>`;
  const cards = [
    g
      ? `<div class="card"><h3>Google Search</h3><p class="muted small">${esc(`${longDay(g.start)} to ${longDay(g.end)}`)}</p><div class="stats">${stat(g.clicks.toLocaleString("en"), `clicks${change(g.clicks, g.clicksBefore)}`)}${stat(g.impressions.toLocaleString("en"), `impressions${change(g.impressions, g.impressionsBefore)}`)}${stat(g.position.toFixed(1), "average position")}</div>${
          g.pages.length ? barRows({ rows: g.pages.map((row) => ({ label: row.page, value: row.clicks, color: COLORS.cobalt, note: row.before === null ? undefined : `${row.before} the 28 days before` })), format: (value) => value.toLocaleString("en"), title: "Clicks by page" }) : ""
        }</div>`
      : "",
    v
      ? `<div class="card"><h3>AI visits (Google Analytics)</h3><p class="muted small">${esc(`${longDay(v.start)} to ${longDay(v.end)}`)}</p><div class="stats">${stat(v.ai.toLocaleString("en"), `visits from assistants${change(v.ai, v.aiBefore)}`)}${stat(v.total ? pct(v.ai / v.total) : "–", esc(`of ${v.total.toLocaleString("en")} visits`))}</div>${
          v.by.length ? barRows({ rows: v.by.map((item) => ({ label: item.name, value: item.n, color: COLORS.cobalt })), format: (value) => value.toLocaleString("en"), title: "AI visits by assistant" }) : ""
        }<p class="muted small" style="margin-top:8px">Assistants that hide where a visit came from show up as direct, so this undercounts.</p></div>`
      : "",
    b
      ? `<div class="card"><h3>Bing</h3><p class="muted small">${esc(`${longDay(b.start)} to ${longDay(b.end)}`)}</p><div class="stats">${stat(b.clicks.toLocaleString("en"), `clicks${change(b.clicks, b.clicksBefore)}`)}${stat(b.impressions.toLocaleString("en"), `impressions${change(b.impressions, b.impressionsBefore)}`)}</div>${
          b.queries.length ? barRows({ rows: b.queries.map((row) => ({ label: row.query, value: row.clicks, color: COLORS.cobalt })), format: (value) => value.toLocaleString("en"), title: "Bing clicks by search" }) : ""
        }</div>`
      : "",
    c
      ? `<div class="card"><h3>AI crawlers (server logs)</h3>${c.from && c.to ? `<p class="muted small">${esc(`${longDay(c.from)} to ${longDay(c.to)}`)}</p>` : ""}<div class="stats">${stat(c.total.toLocaleString("en"), "requests from AI crawlers")}${stat(c.total ? pct(c.verified / c.total) : "–", "from their owners' addresses")}</div>${
          c.by.length ? barRows({ rows: c.by.map((item) => ({ label: item.name, value: item.n, color: COLORS.cobalt, note: `${item.verified} verified` })), format: (value) => value.toLocaleString("en"), title: "Requests by crawler" }) : ""
        }</div>`
      : "",
  ].filter(Boolean);
  parts.push(
    section(
      "data",
      "Google, Bing, AI visits and AI crawlers",
      "From the add-ons that are on: the 28 days to the latest check, against the 28 before.",
      cards.length
        ? `<div class="grid2">${cards.join("")}</div>`
        : empty(d.commands ? "No add-on is on. Google Search, Google Analytics and Bing each add a card here once set up in answerkit.yaml; npx answerkit crawlers adds what AI crawlers fetched from your server logs." : "No add-on is on. Google Search, Google Analytics and Bing each add a card here once connected."),
    ),
  );

  /* What was done, and what moved */
  parts.push(
    section(
      "done",
      "What was done, and what moved",
      "Pages that went live, with their questions before and at each re-check; fixes, with the search data for the 28 days after. What moved is reported, not claimed as caused.",
      `<div class="card"><h3>Published pages</h3>${
        d.done.pages.length
          ? `<div class="scroll"><table class="tw"><thead><tr><th>Page</th><th>Live</th><th class="n">Questions</th><th>Before</th><th>Re-checks</th><th>So far</th></tr></thead><tbody>${d.done.pages
              .map(
                (row) =>
                  `<tr><td><b>${esc(row.title)}</b>${row.url ? `<div class="url">${esc(row.url)}</div>` : ""}</td><td style="white-space:nowrap">${esc(longDay(row.live))}</td><td class="n">${row.questions}</td><td class="n">${row.before ? esc(`${row.before.n} of ${row.before.of}`) : "–"}</td><td><span class="recheck">${row.rechecks
                    .map((item) => (item.result ? `<i class="${row.before && item.result.n > row.before.n ? "got" : ""}" title="${esc(`${item.weeks} weeks, ${longDay(item.due)}`)}">${esc(`${item.weeks}w: ${item.result.n} of ${item.result.of}`)}</i>` : `<i title="${esc(`due ${longDay(item.due)}`)}">${esc(`${item.weeks}w: ${shortDay(item.due)}`)}</i>`))
                    .join("")}</span></td><td>${esc(row.verdict)}</td></tr>`,
              )
              .join("")}</tbody></table></div>`
          : empty(d.commands ? "No page has gone live through the kit yet. npx answerkit published records one, and its re-checks follow." : "No page has gone live yet. When one does, its re-checks follow.")
      }</div>` +
        `<div class="card"><h3>Fixes</h3>${
          d.done.fixes.length
            ? `<div class="scroll"><table class="tw"><thead><tr><th>Fix</th><th>Done</th><th>Counted on</th><th class="n">Clicks before</th><th class="n">After</th><th>So far</th></tr></thead><tbody>${d.done.fixes
                .map((fix) => `<tr><td><b>${esc(fix.title)}</b></td><td style="white-space:nowrap">${esc(longDay(fix.done))}</td><td class="url">${esc(fix.where)}</td><td class="n">${fix.before ?? "–"}</td><td class="n">${fix.after ?? "–"}</td><td>${esc(fix.verdict)}</td></tr>`)
                .join("")}</tbody></table></div>`
            : empty(d.commands ? "No fix marked done yet. npx answerkit fixes shows the queue." : "No fix marked done yet.")
        }</div>`,
    ),
  );

  /* How the numbers are made, and the cost */
  parts.push(
    section(
      "method",
      "How the numbers are made",
      "",
      `<div class="grid2"><div class="card"><h3>The measures</h3><dl class="defs">${d.method.measures.map((measure) => `<dt>${esc(measure.name)}</dt><dd>${esc(measure.text)}</dd>`).join("")}</dl></div>` +
        `<div class="stack"><div class="card"><h3>The period</h3><ul class="notes">${d.method.notes.map((note) => `<li>${esc(note)}</li>`).join("")}</ul></div>` +
        `<div class="card"><h3>Checks in the period, and the cost</h3><div class="scroll"><table><thead><tr><th>Check</th><th>Started</th><th class="n">Answers counted</th></tr></thead><tbody>${d.period.checks.map((check) => `<tr><td>${esc(check.id)}</td><td>${esc(longDay(check.day))}</td><td class="n">${check.answers}</td></tr>`).join("")}</tbody></table></div><p style="margin-top:12px">${esc(
          `${usd(d.cost.total)} for the period: ${usd(d.cost.answers)} for answers and ${usd(d.cost.extraction)} for finding brands${d.cost.unrecorded ? `, and up to ${usd(d.cost.unrecorded)} for calls cut off before their cost was recorded` : ""}; about ${(d.cost.perAnswer * 100).toFixed(1)} cents an answer.`,
        )}</p></div></div></div>`,
    ),
  );

  const nav: [string, string][] = [
    ["todo", "To do"],
    ["trend", "Over time"],
    ["brands", "Brands"],
    ["assistants", "Assistants"],
    ["grid", "Grid"],
    ["questions", "Questions"],
    ["sources", "Sources"],
    ["searches", "Searches"],
    ["statements", "Wrong statements"],
    ["data", "Search data"],
    ["done", "Done"],
    ["method", "Method"],
  ];
  const body =
    `<nav class="toc" aria-label="Contents"><div class="toc-in"><a class="toc-brand" href="#summary"><span class="dot"></span>${esc(d.brand.name)}</a>${nav.map(([id, label]) => `<a href="#${id}">${esc(label)}</a>`).join("")}</div></nav>\n` +
    `<main>\n${parts.join("\n")}\n${footer(d, offer)}\n</main>`;
  return page(body, { script: true, fonts: true, title: `AI visibility: ${d.brand.name}, ${d.period.days} days to ${longDay(d.period.end)}` });
}

/** One page for email and for hosted: the headline, the figures and three things to do. No script and no fonts embedded. */
export function summaryHtml(d: Dashboard, offer?: Offer | null) {
  const body =
    `<main class="summary">` +
    `<div class="hero-top">${wordmark()}<span class="kicker">AI visibility summary</span></div>` +
    `<h1>${esc(d.brand.name)}</h1>` +
    `<p class="period">${esc(periodLine(d, false))}</p>` +
    notices(d) +
    alertsBox(d) +
    `<p class="headline">${d.headline}</p>` +
    figuresGrid(d.figures) +
    topThree(d) +
    `<p class="muted" style="margin-top:18px">The full report has every answer, the sources and the searches behind them.</p>` +
    footer(d, offer) +
    `</main>`;
  return page(body, { script: false, fonts: false, title: `AI visibility summary: ${d.brand.name}, ${longDay(d.period.end)}` });
}
