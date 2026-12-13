import type { AuditFinding } from "./checks.ts";

/**
 * Speed for real visitors: Google's Chrome UX Report, what Chrome users
 * actually saw over the last 28 days (the 75th percentile, as Google's
 * Core Web Vitals use it), for the whole site and its most visited
 * pages. Free with an API key for the Chrome UX Report API; optional.
 * Pages with too few visits have no data, and that is said, not guessed.
 * https://developer.chrome.com/docs/crux/api
 */

export type SpeedRating = "good" | "needs improvement" | "poor";
export type SpeedMetrics = {
  /** Largest Contentful Paint, milliseconds. */
  lcp: number | null;
  /** Interaction to Next Paint, milliseconds. */
  inp: number | null;
  /** Cumulative Layout Shift. */
  cls: number | null;
  /** The worst of the three. */
  rating: SpeedRating | null;
};
export type SpeedAudit = {
  /** The whole site (its origin), or null with too few visits for data. */
  origin: SpeedMetrics | null;
  pages: ({ url: string } & SpeedMetrics)[];
  /** Pages asked about; those not in `pages` have too few visits for data. */
  asked: number;
};
export type SpeedPost = (url: string, body: unknown) => Promise<{ status: number; json: unknown }>;

/** Google's thresholds: good up to the first number, poor beyond the second. */
const THRESHOLDS = { lcp: [2500, 4000], inp: [200, 500], cls: [0.1, 0.25] } as const;
const METRICS = { lcp: "largest_contentful_paint", inp: "interaction_to_next_paint", cls: "cumulative_layout_shift" } as const;
const ENDPOINT = "https://chromeuxreport.googleapis.com/v1/records:queryRecord";
/** Pages asked about besides the site as a whole. */
export const SPEED_PAGES = 10;

const RANK: Record<SpeedRating, number> = { good: 0, "needs improvement": 1, poor: 2 };
function rate(metrics: Omit<SpeedMetrics, "rating">): SpeedRating | null {
  let worst: SpeedRating | null = null;
  for (const key of ["lcp", "inp", "cls"] as const) {
    const value = metrics[key];
    if (value === null) continue;
    const [good, poor] = THRESHOLDS[key];
    const rating: SpeedRating = value <= good ? "good" : value <= poor ? "needs improvement" : "poor";
    if (!worst || RANK[rating] > RANK[worst]) worst = rating;
  }
  return worst;
}

function read(json: unknown): SpeedMetrics {
  const metrics = ((json as { record?: { metrics?: Record<string, { percentiles?: { p75?: number | string } }> } }).record?.metrics ?? {}) as Record<string, { percentiles?: { p75?: number | string } }>;
  const p75 = (name: string) => {
    const value = metrics[name]?.percentiles?.p75;
    const number = typeof value === "string" ? Number(value) : value;
    return typeof number === "number" && Number.isFinite(number) ? number : null;
  };
  const values = { lcp: p75(METRICS.lcp), inp: p75(METRICS.inp), cls: p75(METRICS.cls) };
  return { ...values, rating: rate(values) };
}

/** The site's origin and up to ten pages. A 404 from the API means too few visits, not an error. */
export async function speedAudit(site: string, pages: string[], options: { key: string; post?: SpeedPost }): Promise<SpeedAudit> {
  const post: SpeedPost =
    options.post ??
    (async (url, body) => {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
      return { status: response.status, json: await response.json().catch(() => null) };
    });
  const address = `${ENDPOINT}?key=${encodeURIComponent(options.key)}`;
  const ask = async (target: { origin: string } | { url: string }) => {
    const { status, json } = await post(address, { ...target, metrics: Object.values(METRICS) });
    if (status === 404) return null;
    // Never repeat the address: it carries the key.
    if (status !== 200) throw new Error(`the Chrome UX Report answered ${status}${status === 400 || status === 403 ? " (check CRUX_API_KEY and that the Chrome UX Report API is enabled for it)" : ""}`);
    return read(json);
  };
  const origin = await ask({ origin: new URL(site).origin });
  const asked = [...new Set(pages)].slice(0, SPEED_PAGES);
  const measured: SpeedAudit["pages"] = [];
  for (const url of asked) {
    const metrics = await ask({ url });
    if (metrics) measured.push({ url, ...metrics });
  }
  return { origin, pages: measured, asked: asked.length };
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
/** "LCP 4.8 s (poor), INP 180 ms, CLS 0.02" */
export function speedWords(metrics: SpeedMetrics) {
  const parts: string[] = [];
  const mark = (key: keyof typeof THRESHOLDS, value: number) => {
    const [good, poor] = THRESHOLDS[key];
    return value > poor ? " (poor)" : value > good ? " (needs improvement)" : "";
  };
  if (metrics.lcp !== null) parts.push(`LCP ${seconds(metrics.lcp)}${mark("lcp", metrics.lcp)}`);
  if (metrics.inp !== null) parts.push(`INP ${Math.round(metrics.inp)} ms${mark("inp", metrics.inp)}`);
  if (metrics.cls !== null) parts.push(`CLS ${metrics.cls.toFixed(2)}${mark("cls", metrics.cls)}`);
  return parts.join(", ");
}

export function speedFindings(speed: SpeedAudit, site: string): AuditFinding[] {
  const slow = [...(speed.origin && speed.origin.rating !== "good" && speed.origin.rating ? [{ url: site, ...speed.origin, whole: true }] : []), ...speed.pages.filter((page) => page.rating && page.rating !== "good").map((page) => ({ ...page, whole: false }))];
  if (!slow.length) return [];
  const poor = slow.some((page) => page.rating === "poor");
  return [
    {
      id: "slow-for-visitors",
      severity: poor ? "medium" : "low",
      scope: "pages",
      title: poor ? "Real visitors find the site slow (Google's Core Web Vitals: poor)." : "Real visitors find parts of the site slower than Google counts as good.",
      why: "These are Chrome users' own measurements over the last 28 days. Google uses them in ranking, and a page that loads late, jumps about or answers clicks slowly loses visitors before they read it.",
      fix: "Run each address through PageSpeed Insights for what holds it back: usually the largest image or font (LCP), heavy scripts (INP), or images and embeds without a set size (CLS).",
      pages: slow.map((page) => ({ url: page.url, detail: `${page.whole ? "the whole site: " : ""}${speedWords(page)}` })),
    },
  ];
}
