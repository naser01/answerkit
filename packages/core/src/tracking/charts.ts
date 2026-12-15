/**
 * Charts drawn as SVG and HTML when the report is written: no script, no
 * request. Hover text is the SVG's own <title> or an element's title, which
 * browsers show without scripts. Every string that goes in is escaped.
 */

export const chartEscape = (value: string | number) =>
  String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

const esc = chartEscape;
const r1 = (value: number) => Math.round(value * 10) / 10;

/** The chart inks: Growth Avenue's text colours, its stone grid and paper, and lime for you. */
export const CHART_INK = {
  ink: "#0a0a0b",
  soft: "#4f4f54",
  muted: "#6b6b70",
  grid: "#e6e4dd",
  axis: "#c9c6bc",
  paper: "#fbfaf7",
  lime: "#c8ff3d",
} as const;

/**
 * Competitors' colours, in this order and never cycled: checked for
 * colour-blind separation on paper. They're always named beside the mark
 * and there's a table view, because some are light against paper.
 */
export const RIVAL_COLORS = ["#3653d4", "#f47230", "#00b894", "#6a4ce2", "#ec4647", "#f2a600"] as const;
/** Brands past the sixth, and untracked brands: a quiet grey. */
export const OTHER_COLOR = "#a9a7a0";

export type LineSeries = { name: string; color: string; you?: boolean; values: (number | null)[] };
export type ChartEvent = { at: number; kind: "page" | "fix" | "model"; label: string };

function niceMax(max: number) {
  for (const step of [0.05, 0.1, 0.2, 0.25, 0.5, 1]) if (max <= step * 4) return { top: Math.max(step * Math.ceil(max / step - 1e-9), step), step };
  return { top: 1, step: 0.25 };
}

const pct = (value: number) => `${Math.round(value * 100)}%`;

/**
 * Visibility over time, a line each. `x` are times (ms), so uneven checks
 * keep their real spacing. Your line is ink over the lime highlighter;
 * competitors are thin lines in their own colours, named at their ends
 * (moved apart, with a leader, where names would collide).
 */
export function lineChart(params: {
  x: number[];
  labels: string[];
  series: LineSeries[];
  events: ChartEvent[];
  width: number;
  height: number;
  compact?: boolean;
  title: string;
}) {
  const { x, labels, series, events, width, height, compact } = params;
  const max = Math.max(0.05, ...series.flatMap((item) => item.values.filter((value): value is number => value !== null)));
  const { top, step } = niceMax(max);
  const left = 38;
  const right = compact ? 14 : 150;
  const plotTop = 14;
  const plotBottom = height - (events.length ? 52 : 30);
  const x0 = Math.min(...x);
  const x1 = Math.max(...x);
  const px = (time: number) => left + (x1 === x0 ? 0.5 : (time - x0) / (x1 - x0)) * (width - left - right);
  const py = (value: number) => plotBottom - (value / top) * (plotBottom - plotTop);
  const out: string[] = [];
  out.push(`<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(params.title)}" class="chart">`);
  out.push(`<title>${esc(params.title)}</title>`);
  for (let index = 0; index * step <= top + 1e-9; index++) {
    const value = index * step;
    const y = r1(py(value));
    out.push(`<line x1="${left}" x2="${width - right}" y1="${y}" y2="${y}" stroke="${value === 0 ? CHART_INK.axis : CHART_INK.grid}" stroke-width="1"/>`);
    out.push(`<text x="${left - 8}" y="${y + 4}" text-anchor="end" class="tick">${pct(value)}</text>`);
  }
  // Every check's date when there's room, otherwise thinned evenly; always the last.
  const room = Math.max(1, Math.floor((width - left - right) / (compact ? 64 : 76)));
  const every = Math.max(1, Math.ceil(labels.length / room));
  labels.forEach((label, index) => {
    const last = index === labels.length - 1;
    if (!last && (index % every !== 0 || labels.length - 1 - index < every)) return;
    const anchor = labels.length === 1 ? "middle" : last ? "end" : index === 0 ? "start" : "middle";
    out.push(`<text x="${r1(px(x[index]))}" y="${plotBottom + 18}" text-anchor="${anchor}" class="tick">${esc(label)}</text>`);
  });
  // Events: a hairline and a marked foot under the axis.
  for (const event of events) {
    const ex = r1(px(event.at));
    out.push(`<line x1="${ex}" x2="${ex}" y1="${plotTop}" y2="${plotBottom}" stroke="${CHART_INK.axis}" stroke-width="1"/>`);
    const fy = plotBottom + 36;
    const shape =
      event.kind === "page"
        ? `<path d="M${ex - 6} ${fy + 5} L${ex} ${fy - 6} L${ex + 6} ${fy + 5} Z" fill="${CHART_INK.ink}"/>`
        : event.kind === "fix"
          ? `<circle cx="${ex}" cy="${fy}" r="5.5" fill="${CHART_INK.paper}" stroke="${CHART_INK.ink}" stroke-width="2"/>`
          : `<path d="M${ex} ${fy - 6.5} L${ex + 6.5} ${fy} L${ex} ${fy + 6.5} L${ex - 6.5} ${fy} Z" fill="${CHART_INK.muted}"/>`;
    out.push(`<g class="hit"><title>${esc(event.label)}</title><rect x="${ex - 12}" y="${fy - 12}" width="24" height="24" fill="transparent"/>${shape}</g>`);
  }
  const path = (values: (number | null)[]) => {
    let d = "";
    let pen = false;
    values.forEach((value, index) => {
      if (value === null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${r1(px(x[index]))} ${r1(py(value))} `;
      pen = true;
    });
    return d.trim();
  };
  const ordered = [...series.filter((item) => !item.you), ...series.filter((item) => item.you)];
  for (const item of ordered) {
    const d = path(item.values);
    if (!d) continue;
    if (item.you) {
      out.push(`<path d="${d}" fill="none" stroke="${CHART_INK.lime}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`);
      out.push(`<path d="${d}" fill="none" stroke="${CHART_INK.ink}" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"/>`);
    } else {
      out.push(`<path d="${d}" fill="none" stroke="${item.color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`);
    }
  }
  // End dots, and a hover target on every point.
  const ends: { item: LineSeries; x: number; y: number; value: number }[] = [];
  for (const item of ordered) {
    let lastIndex = -1;
    item.values.forEach((value, index) => {
      if (value === null) return;
      lastIndex = index;
      out.push(`<g class="hit"><title>${esc(`${item.name}${item.you ? " (you)" : ""}, ${labels[index]}: ${pct(value)}`)}</title><circle cx="${r1(px(x[index]))}" cy="${r1(py(value))}" r="9" fill="transparent"/></g>`);
    });
    if (lastIndex < 0) continue;
    const value = item.values[lastIndex]!;
    const cx = r1(px(x[lastIndex]));
    const cy = r1(py(value));
    out.push(
      item.you
        ? `<circle cx="${cx}" cy="${cy}" r="5" fill="${CHART_INK.ink}" stroke="${CHART_INK.lime}" stroke-width="3" pointer-events="none"/>`
        : `<circle cx="${cx}" cy="${cy}" r="4" fill="${item.color}" stroke="${CHART_INK.paper}" stroke-width="2" pointer-events="none"/>`,
    );
    ends.push({ item, x: cx, y: cy, value });
  }
  if (!compact) {
    // Names at the line ends, moved apart, with a leader.
    const gap = 15;
    const placed = [...ends].sort((a, b) => a.y - b.y).map((end) => ({ ...end, ly: end.y }));
    for (let pass = 0; pass < 20; pass++) {
      for (let index = 1; index < placed.length; index++) {
        const overlap = placed[index - 1].ly + gap - placed[index].ly;
        if (overlap > 0) {
          placed[index - 1].ly -= overlap / 2;
          placed[index].ly += overlap / 2;
        }
      }
      for (const end of placed) end.ly = Math.min(Math.max(end.ly, plotTop + 4), plotBottom);
    }
    const labelX = width - right + 22;
    for (const end of placed) {
      out.push(`<path d="M${end.x + 7} ${end.y} L${labelX - 6} ${r1(end.ly)}" stroke="${CHART_INK.axis}" stroke-width="1" fill="none"/>`);
      const name = end.item.you ? `<tspan class="you-label">${esc(end.item.name)}</tspan>` : esc(end.item.name);
      out.push(`<text x="${labelX}" y="${r1(end.ly + 4)}" class="end">${name} <tspan class="end-value">${pct(end.value)}</tspan></text>`);
    }
  }
  out.push(`</svg>`);
  return out.join("");
}

/** A small trend line for a figure: the quiet ink, the latest point marked as you. Empty under two points. */
export function sparkline(values: (number | null)[], options: { width?: number; height?: number; lowerIsBetter?: boolean; label: string }) {
  const width = options.width ?? 132;
  const height = options.height ?? 34;
  const known = values.filter((value): value is number => value !== null);
  if (known.length < 2) return "";
  let min = Math.min(...known);
  let max = Math.max(...known);
  if (max - min < 1e-9) {
    min -= 0.5;
    max += 0.5;
  }
  const px = (index: number) => 4 + (index / (values.length - 1)) * (width - 10);
  const py = (value: number) => {
    const t = (value - min) / (max - min);
    return 5 + (options.lowerIsBetter ? t : 1 - t) * (height - 10);
  };
  let d = "";
  let pen = false;
  let end: [number, number] | null = null;
  values.forEach((value, index) => {
    if (value === null) {
      pen = false;
      return;
    }
    d += `${pen ? "L" : "M"}${r1(px(index))} ${r1(py(value))} `;
    pen = true;
    end = [px(index), py(value)];
  });
  const last = end as [number, number] | null;
  return (
    `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" class="spark" role="img" aria-label="${esc(options.label)}"><title>${esc(options.label)}</title>` +
    `<path d="${d.trim()}" fill="none" stroke="${CHART_INK.muted}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>` +
    (last ? `<circle cx="${r1(last[0])}" cy="${r1(last[1])}" r="5.5" fill="${CHART_INK.lime}"/><circle cx="${r1(last[0])}" cy="${r1(last[1])}" r="2.75" fill="${CHART_INK.ink}"/>` : "") +
    `</svg>`
  );
}

/**
 * Horizontal bars as plain HTML rows (label, track, value), so text keeps
 * its size at any width. Each in its entity's colour; you in lime.
 */
export function barRows(params: {
  rows: { label: string; value: number; color: string; you?: boolean; note?: string }[];
  max?: number;
  format?: (value: number) => string;
  title: string;
}) {
  const max = Math.max(0.0001, params.max ?? Math.max(0, ...params.rows.map((row) => row.value)));
  const format = params.format ?? pct;
  return (
    `<div class="hbars" role="list" aria-label="${esc(params.title)}">` +
    params.rows
      .map((row) => {
        const width = Math.max(row.value > 0 ? 1.5 : 0, Math.min(100, (row.value / max) * 100));
        return (
          `<div class="hbar${row.you ? " you" : ""}" role="listitem" title="${esc(`${row.label}${row.you ? " (you)" : ""}: ${format(row.value)}${row.note ? `, ${row.note}` : ""}`)}">` +
          `<span class="hbar-label">${esc(row.label)}</span>` +
          `<span class="hbar-track"><span class="hbar-fill" style="width:${r1(width)}%;background:${row.you ? CHART_INK.lime : row.color}"></span></span>` +
          `<span class="hbar-value">${esc(format(row.value))}</span></div>`
        );
      })
      .join("") +
    `</div>`
  );
}

/** Mixes a colour with paper: the grid's one-hue ramp. */
export function mixColor(hex: string, amount: number, base: string = CHART_INK.paper) {
  const a = Number.parseInt(hex.slice(1), 16);
  const b = Number.parseInt(base.slice(1), 16);
  const channel = (shift: number) => Math.round(((a >> shift) & 255) * amount + ((b >> shift) & 255) * (1 - amount));
  return `#${[16, 8, 0].map((shift) => channel(shift).toString(16).padStart(2, "0")).join("")}`;
}
