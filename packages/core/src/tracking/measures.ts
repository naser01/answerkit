import type { Dashboard, Figure, Moved, SplitRow, Tally } from "./dashboard.ts";
import { MODE_LABELS } from "../surfaces.ts";

/* ---------------------------------------------------------------
   The measures as rows: each way of asking, the figures, Google's AI
   Overviews and how complete the answers are. The Markdown, the HTML and
   the spreadsheet all draw these rows, so they can't disagree.
   --------------------------------------------------------------- */

export type MeasureRow = {
  group: "ways" | "figures" | "countries" | "languages" | "brands" | "overviews" | "health";
  name: string;
  /** The way of asking it counts. */
  mode: string;
  /** As shown: 34%, 2.1. */
  value: string;
  /** What it rests on: "12 of 35 answers". */
  detail: string;
  n: number | null;
  of: number | null;
  /** The period before, like for like, and the change on it. */
  before: string | null;
  change: number | null;
  unit: string | null;
  margin: number | null;
  clear: boolean | null;
};

const percent = (tally: Tally) => (tally.of ? `${Math.round((tally.n / tally.of) * 100)}%` : "–");
const moves = (moved: (Moved & { unit?: string }) | null) => ({
  change: moved ? Math.round(moved.change * 10) / 10 : null,
  unit: moved ? (moved.unit ?? "points") : null,
  margin: moved && Number.isFinite(moved.margin) ? Math.round(moved.margin * 10) / 10 : null,
  clear: moved ? moved.clear : null,
});
const still = { before: null, change: null, unit: null, margin: null, clear: null };

export function measureRows(d: Dashboard): MeasureRow[] {
  const mode = MODE_LABELS[d.mode];
  const figure = (item: Figure<string>): MeasureRow => ({ group: "figures", name: item.label, mode, value: item.value, detail: item.detail, n: item.tally?.n ?? null, of: item.tally?.of ?? null, before: item.before, ...moves(item.moved) });
  const rate = (group: MeasureRow["group"], name: string, tally: Tally, detail: string, way = mode): MeasureRow => ({ group, name, mode: way, value: percent(tally), detail, n: tally.n, of: tally.of, ...still });
  const split = (group: "countries" | "languages", rows: SplitRow[]) =>
    rows.map((row): MeasureRow => ({
      ...rate(group, row.name, row.visibility, `named in ${row.visibility.n} of ${row.visibility.of} answers to ${row.questions} question${row.questions === 1 ? "" : "s"}; your site cited in ${row.cited.n}${row.notTaken && group === "countries" ? `; ${row.notTaken} from assistants that didn't take the country` : ""}`),
      before: row.before ? percent(row.before) : null,
      ...moves(row.moved),
    }));
  return [
    ...d.modes.map((row): MeasureRow => ({ ...rate("ways", `Visibility, ${row.assistants.join(", ") || "no assistant"}`, row.visibility, `named in ${row.visibility.n} of ${row.visibility.of} answers${row.headline ? "; what the headline counts" : ""}`, row.label), before: row.before ? percent(row.before) : null, ...moves(row.moved) })),
    ...[...d.figures, ...d.moreFigures].map(figure),
    ...split("countries", d.countries),
    ...split("languages", d.languages),
    ...d.brands.flatMap((brand): MeasureRow[] => {
      const value = (name: string, text: string, detail: string): MeasureRow => ({ group: "brands", name: `${brand.name}: ${name}`, mode, value: text, detail, n: null, of: null, ...still });
      return [
        value("position among tracked brands", brand.trackedPosition === null ? "–" : brand.trackedPosition.toFixed(1), `over the ${brand.ranked} answers that rank it`),
        value("equal-weight visibility", brand.equalWeight === null ? "–" : `${Math.round(brand.equalWeight * 100)}%`, "each question and assistant counting once"),
        ...(d.brands.some((item) => item.sentimentScore) ? [value("sentiment score", brand.sentimentScore ? String(brand.sentimentScore.score) : "–", `out of 100, over ${brand.sentimentScore?.answers ?? 0} answers read for tone`)] : []),
      ];
    }),
    ...(d.overviews
      ? [
          rate("overviews", "Google shows an AI Overview", d.overviews.shown, `${d.overviews.shown.n} of ${d.overviews.shown.of} searches`, MODE_LABELS.app),
          rate("overviews", "It names you when shown", d.overviews.namedWhenShown, `${d.overviews.namedWhenShown.n} of ${d.overviews.namedWhenShown.of} overviews shown`, MODE_LABELS.app),
          rate("overviews", "It names you, over all searches", d.overviews.named, `${d.overviews.named.n} of ${d.overviews.named.of} searches`, MODE_LABELS.app),
        ]
      : []),
    ...d.health.map((row) => rate("health", `${row.assistant}: collected`, { n: row.collected, of: row.expected }, `${row.collected} of ${row.expected} answers; ${row.failed} failed, ${row.waiting} waiting; newest ${row.newest ?? "none"}`, MODE_LABELS[row.mode])),
  ];
}
