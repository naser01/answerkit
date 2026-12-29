// The measures beside the headline's, worked out by hand; the ways of asking
// kept apart; and margins that hold when answers to one question move together.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { buildProof } from "../src/proof/proof.ts";
import { recheckStatus } from "../src/publishing/publish.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { NO_AI_OVERVIEW } from "../src/providers/dataforseo.ts";
import { headlineMode, modeOf } from "../src/surfaces.ts";
import { answerRows, buildDashboard, type DashboardCheck, type DashboardInput } from "../src/tracking/dashboard.ts";
import { dashboardHtml } from "../src/tracking/dashboard-html.ts";
import { dashboardCsv, measuresCsv } from "../src/tracking/exports.ts";
import { BLOCKS, spreadMargin, widen, type Unit } from "../src/tracking/margins.ts";
import { measureRows } from "../src/tracking/measures.ts";
import { nameKey, READING, type Tone, type TrackedBrand } from "../src/tracking/mentions.ts";
import { reportMarkdown } from "../src/tracking/render.ts";
import { buildReport, compareReports, rateChange, trendPoint } from "../src/tracking/report.ts";
import type { AnswerRecord, CheckRun, ExtractionRecord } from "../src/tracking/store.ts";
import type { ReportView } from "../src/tracking/view.ts";

const AIO = "google-ai-overview";
const WEB = "openai-luna-web";
const MEMORY = "openai-luna-memory";
const BRANDS: TrackedBrand[] = [
  { name: "Acme", aliases: [], domains: ["acme.example"], role: "self" },
  { name: "Bolt", aliases: [], domains: [], role: "competitor" },
  { name: "Crate", aliases: [], domains: [], role: "competitor" },
];
const QUESTIONS = [1, 2, 3, 4].map((n) => ({ id: `q-${n}`, text: `Which tool for job ${n}?`, intent: "recommendation", language: "en" }));
type Spec = { q: number; s: string; attempt?: number; names?: string[]; tone?: Tone; text?: string };

function check(id: string, specs: Spec[], more: Partial<CheckRun> = {}, failed: string[] = []): DashboardCheck {
  const at = `${id}T09:00:00.000Z`;
  const run: CheckRun = { format: 1, id, label: id, createdAt: at, finishedAt: at, status: "done", notes: null, extractModel: "m", brands: BRANDS, questions: QUESTIONS, plan: [], ...more };
  const answers: AnswerRecord[] = [];
  const extractions: ExtractionRecord[] = [];
  for (const spec of specs) {
    const job = `${spec.s}/q-${spec.q}/${spec.attempt ?? 1}`;
    const names = spec.names ?? [];
    answers.push({
      call: `a-${job}`, job, question: `q-${spec.q}`, surface: spec.s, attempt: spec.attempt ?? 1, at, model: spec.s, text: spec.text ?? `${names.join(", ")}.`, citations: [],
      usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 }, searchCalls: 0, costUsd: 0, costSource: "estimate", latencyMs: 1,
    });
    extractions.push({
      call: `x-${job}`, job, at, model: "m", costUsd: 0, reading: READING, named: names.includes("Acme"), position: null, found: [],
      mentions: names.map((name) => {
        const brand = BRANDS.find((item) => item.name === name);
        return { name, key: nameKey(name), kind: "software", recommended: true, brand: brand?.name ?? null, role: brand?.role ?? null, snippet: "", ...(name === "Acme" && spec.tone ? { tone: spec.tone, points: [] } : {}) };
      }),
    });
  }
  return { run, records: { calls: [], answers, extractions, failures: failed.map((job) => ({ call: `f-${job}`, job, stage: "answer", at, error: "refused" })), damaged: 0 }, statements: null };
}

const NOW = check(
  "2026-12-01",
  [
    { q: 1, s: AIO, attempt: 1, names: ["Dyno", "Bolt", "Acme"], tone: "favourable" },
    { q: 1, s: AIO, attempt: 2, names: ["Acme"], tone: "favourable" },
    { q: 2, s: AIO, attempt: 1, text: NO_AI_OVERVIEW },
    { q: 3, s: AIO, attempt: 1, names: ["Bolt"] },
    { q: 3, s: AIO, attempt: 2, names: ["Acme", "Bolt"], tone: "neutral" },
    { q: 1, s: WEB, names: ["Acme"], tone: "unfavourable" },
    { q: 2, s: WEB, names: ["Crate"] },
    { q: 3, s: WEB, names: ["Crate"] },
    { q: 1, s: MEMORY, names: ["Crate"] },
  ],
  { plan: [{ surface: AIO, attempts: 2, questions: ["q-1", "q-2", "q-3"] }, { surface: WEB, attempts: 1, questions: ["q-1", "q-2", "q-3", "q-4"] }, { surface: MEMORY, attempts: 1, questions: ["q-1"] }] },
  [`${AIO}/q-2/2`],
);
const input = (checks: DashboardCheck[], more: Partial<DashboardInput> = {}): DashboardInput => ({ id: checks.at(-1)!.run.id, checks, now: new Date("2026-12-01T10:00:00.000Z"), ...more });
const more = (d: ReturnType<typeof buildDashboard>) => Object.fromEntries([...d.figures, ...d.moreFigures].map((figure) => [figure.key, figure]));

describe("ways of asking", () => {
  test("each assistant has one; the headline prefers the app, then search, then memory", () => {
    assert.deepEqual([AIO, "google-ai-mode", WEB, "or-gemini-web", MEMORY].map(modeOf), ["app", "app", "search", "search", "memory"]);
    assert.equal(headlineMode([MEMORY, WEB, AIO]), "app");
    assert.equal(headlineMode([MEMORY, WEB]), "search");
    assert.equal(headlineMode([MEMORY]), "memory");
  });

  test("no figure adds an app answer to an API answer", () => {
    const d = buildDashboard(input([NOW]));
    assert.equal(d.mode, "app");
    assert.deepEqual(d.modes.map((row) => [row.mode, row.headline, row.visibility]), [["app", true, { n: 3, of: 5 }], ["search", false, { n: 1, of: 3 }], ["memory", false, { n: 0, of: 1 }]]);
    assert.deepEqual(d.figures[0].tally, { n: 3, of: 5 });
    assert.equal(d.totals.answers, 5);
    assert.deepEqual(d.brands.map((brand) => [brand.name, brand.visibility.n, brand.visibility.of]), [["Acme", 3, 5], ["Bolt", 3, 5], ["Crate", 0, 5]]);
    // Each assistant keeps a column of its own; only the last column adds up, and counts one way.
    assert.deepEqual(d.grid.keys, [WEB, MEMORY, AIO]);
    assert.deepEqual(d.grid.all, { n: 3, of: 5, top: "Bolt" });
    assert.deepEqual(d.grid.rows[0].cells.map((cell) => [cell.n, cell.of]), [[1, 1], [0, 1], [2, 2]]);
    assert.deepEqual([d.grid.rows[0].all.n, d.grid.rows[0].all.of], [2, 2]);
    assert.match(d.headlineParts.map((part) => part.text).join(""), /60% of the 5 answers Google AI Overviews gave to 3 buyer questions.* Counted apart: the API with search, 33% and the model's memory, 0%\./);
    // The same workspace without the app: the API's own figures, as if the app had never been asked.
    const api = buildDashboard(input([NOW], { mode: "search" }));
    assert.deepEqual([api.mode, api.figures[0].tally, api.brands.find((brand) => brand.name === "Crate")!.visibility], ["search", { n: 1, of: 3 }, { n: 2, of: 3 }]);
    assert.equal(buildDashboard(input([NOW], { assistant: MEMORY })).mode, "memory");
  });

  test("a check's own report counts one way too, and is compared on it", () => {
    const report = buildReport(NOW.run, NOW.records);
    assert.equal(report.mode, "app");
    assert.deepEqual([report.totals.named, report.totals.answers, report.assistants.length], [3, 5, 3]);
    assert.ok(report.questions.every((question) => question.answers.every((answer) => answer.surfaceKey === AIO)));
    const search = buildReport(NOW.run, NOW.records, { mode: "search" });
    assert.deepEqual([search.totals.named, search.totals.answers], [1, 3]);
    assert.deepEqual([trendPoint(NOW.run, NOW.records)!.answers, trendPoint(NOW.run, NOW.records, { mode: "search" })!.answers], [5, 3]);
    const alone = check("2026-11-20", [{ q: 1, s: WEB, names: ["Acme"] }]);
    assert.equal(buildReport(alone.run, alone.records).mode, undefined, "one way asked: nothing to say");
    assert.equal(trendPoint(alone.run, alone.records, { mode: "app" }), null);
  });
});

describe("before and after count the same way of asking", () => {
  test("an app assistant added after the baseline is not read as a change, by a re-check or by the proof", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-modes-"));
    try {
      const store = new FileCheckStore(dir);
      const save = async ({ run, records }: DashboardCheck) => {
        await store.saveCheck(run);
        for (const answer of records.answers) await store.addAnswer(run.id, answer);
        for (const extraction of records.extractions) await store.addExtraction(run.id, extraction);
      };
      await save(check("2026-10-01", [{ q: 1, s: WEB, names: ["Acme"] }]));
      await save(check("2026-11-01", [{ q: 1, s: WEB, names: ["Acme"] }, { q: 1, s: AIO, text: NO_AI_OVERVIEW }]));
      fs.mkdirSync(path.join(dir, "content", "p-1"), { recursive: true });
      const record = { piece: "p-1", publishDate: "2026-10-02", targets: {}, baseline: [{ question: QUESTIONS[0].text, questionId: "q-1", named: 1, total: 1, check: "2026-10-01" }], rechecks: [{ weeks: 2, due: "2026-10-16", check: null, results: null }], live: { url: "https://acme.example/p", date: "2026-10-02", indexnow: null } };
      fs.writeFileSync(path.join(dir, "content", "p-1", "publish.json"), JSON.stringify(record));
      const now = new Date("2026-11-02T10:00:00.000Z");
      const [recheck] = await recheckStatus(dir, now);
      assert.deepEqual([recheck.check, recheck.after], ["2026-11-01", [{ question: QUESTIONS[0].text, named: 1, total: 1 }]]);
      const proof = await buildProof(dir, now);
      assert.deepEqual([proof.baseline?.overall, proof.latest?.overall], [{ named: 1, answers: 1 }, { named: 1, answers: 1 }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the measures, worked out by hand", () => {
  const d = buildDashboard(input([NOW]));
  const figures = more(d);

  test("AI Overviews: a search with none counts in the first rate, and not against the second", () => {
    assert.deepEqual(d.overviews, { shown: { n: 4, of: 5 }, namedWhenShown: { n: 3, of: 4 }, named: { n: 3, of: 5 } });
    assert.equal(buildDashboard(input([NOW], { assistant: WEB })).overviews, null);
  });

  test("place among tracked brands, sentiment both ways, equal weight, consistency", () => {
    // Places 3, 1, 1 among every brand; without Dyno 2, 1, 1.
    assert.equal(figures.position.number, 5 / 3);
    assert.equal(figures["tracked-position"].number, 4 / 3);
    // Favourable, favourable, neutral: 2 of the 2 that judge it; (100 + 100 + 50) / 3.
    assert.equal(figures.sentiment.value, "100");
    assert.equal(figures["sentiment-score"].value, "83");
    assert.deepEqual(d.brands[0].sentimentScore, { score: 83, answers: 3 });
    // Questions 1, 2, 3: 2 of 2, 0 of 1, 1 of 2.
    assert.equal(figures["equal-weight"].number, 0.5);
    // Asked twice: question 1 (named both times) and question 3 (once).
    assert.deepEqual(figures.consistency.tally, { n: 1, of: 2 });
  });

  test("an answer that cites nothing still counts, and one that only criticises still names you", () => {
    const day = check("2026-12-01", [{ q: 1, s: WEB, names: ["Acme"], tone: "unfavourable", text: "Avoid Acme: it loses data." }, { q: 2, s: WEB, names: ["Bolt"] }]);
    day.records.answers[1].citations = [{ url: "https://acme.example/p", title: "Acme", domain: "acme.example" }] as never;
    const d = buildDashboard(input([day]));
    const keys = more(d);
    assert.deepEqual(d.figures.find((figure) => figure.key === "visibility")!.tally, { n: 1, of: 2 });
    assert.deepEqual(keys.cited.tally, { n: 1, of: 2 }, "of both answers, not of the one that cites");
    assert.equal(keys.sentiment.value, "0");
  });

  test("how complete the answers are, by assistant", () => {
    assert.deepEqual(d.health.map((row) => [row.key, row.expected, row.collected, row.failed, row.waiting, row.newest]), [
      [WEB, 4, 3, 0, 1, "2026-12-01"],
      [MEMORY, 1, 1, 0, 0, "2026-12-01"],
      [AIO, 6, 5, 1, 0, "2026-12-01"],
    ]);
  });

  test("the Markdown, the HTML and the spreadsheet agree on every figure, before and after", () => {
    const earlier = check("2026-11-01", [
      ...[1, 2, 3].flatMap((q) => [1, 2].map((attempt) => ({ q, s: AIO, attempt, names: ["Bolt"] }))),
      { q: 1, s: WEB, names: ["Acme"], tone: "favourable" as const },
    ]);
    const both = buildDashboard(input([earlier, NOW]));
    const rows = measureRows(both);
    const report = buildReport(NOW.run, NOW.records);
    const view = { report, comparison: compareReports(report, buildReport(earlier.run, earlier.records)), trend: [], spend: { answers: 0, extraction: 0, unrecorded: 0, total: 0 }, statements: null, statementIssues: [], search: null, damaged: 0, generatedAt: "2026-12-01T10:00:00.000Z", dashboard: both } as ReportView;
    const markdown = reportMarkdown(view);
    const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
    const html = dashboardHtml(both).split("<tr>").map(plain);
    const csv = measuresCsv(both).trimEnd().split("\r\n").slice(1);
    assert.equal(csv.length, rows.length);
    assert.ok(rows.some((row) => row.before !== null && row.change !== null));
    const headline = new Set(both.figures.map((figure) => figure.label));
    rows.forEach((row, index) => {
      assert.ok(csv[index].includes(row.value) && csv[index].includes(row.group), csv[index]);
      const name = row.name.replace(/: collected$/, "").replace(/^Visibility, /, "");
      const line = markdown.split("\n").find((text) => text.startsWith("|") && text.includes(name) && text.includes(row.value) && (headline.has(row.name) || text.includes(row.detail)));
      assert.ok(line, `Markdown: ${row.name} ${row.value}`);
      if (row.before !== null) assert.ok(line.includes(row.before), line);
      if (headline.has(row.name)) assert.ok(plain(dashboardHtml(both)).includes(`${row.name} ${row.value} ${row.detail}`), `HTML: ${row.name}`);
      else assert.ok(html.some((text) => text.includes(name) && text.includes(` ${row.value} `) && text.includes(row.detail)), `HTML: ${row.name} ${row.value}`);
    });
    // Each measure is defined where the method is.
    for (const figure of both.moreFigures) assert.ok(both.method.measures.some((measure) => measure.name === figure.label), figure.label);
    assert.match(dashboardCsv(both, answerRows(input([earlier, NOW]))).answers, /,asked_through\r\n[^]*,app\r\n[^]*,memory\r\n/);
  });
});

/* ---------- Margins ---------- */

/** A fixed sequence of random numbers, so every run of the test is the same. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 28 days of four answers a question a day, twice, with nothing changed:
 * how often each margin calls it a clear change. `sticky`: how often an
 * answer repeats the day's; `lasting`: how often a day repeats the one before.
 */
function falseAlarms(options: { questions: number; sticky: number; lasting: number; runs?: number }) {
  const random = seeded(20261227);
  const runs = options.runs ?? 1000;
  let plain = 0;
  let across = 0;
  for (let run = 0; run < runs; run++) {
    const sides: Unit[][] = [[], []];
    for (let q = 0; q < options.questions; q++) {
      const rate = 0.05 + 0.9 * random();
      for (const side of sides) {
        let today = random() < rate;
        for (let day = 0; day < 28; day++) {
          if (random() >= options.lasting) today = random() < rate;
          let named = 0;
          for (let sample = 0; sample < 4; sample++) if (random() < options.sticky ? today : random() < rate) named += 1;
          side.push({ q: `q-${q}`, block: Math.floor(day / (28 / BLOCKS)), x: named, w: 4 });
        }
      }
    }
    const [now, before] = sides.map((side) => ({ named: side.reduce((sum, unit) => sum + unit.x, 0), answers: side.length * 4 }));
    const change = rateChange(now, before);
    if (change.clear) plain += 1;
    if (widen(change, sides[0], sides[1], 100).clear) across += 1;
  }
  return { plain: plain / runs, across: across / runs };
}

describe("margins count questions, not answers", () => {
  test("four answers a question a day and no change: called clear in at most 6% of 1,000 runs", (t) => {
    for (const scene of [
      { name: "answers of a day alike, 10 questions", questions: 10, sticky: 0.6, lasting: 0 },
      { name: "answers of a day alike, 30 questions", questions: 30, sticky: 0.6, lasting: 0 },
      { name: "alike for days, 10 questions", questions: 10, sticky: 0.6, lasting: 0.8 },
      { name: "alike for days, 30 questions", questions: 30, sticky: 0.6, lasting: 0.8 },
      { name: "alike for days, 3 questions", questions: 3, sticky: 0.6, lasting: 0.8 },
      { name: "answers of a day alike, 1 question", questions: 1, sticky: 0.6, lasting: 0 },
    ]) {
      const { plain, across } = falseAlarms(scene);
      t.diagnostic(`${scene.name}: ${(across * 100).toFixed(1)}%, against ${(plain * 100).toFixed(1)}% when every answer counts as independent`);
      assert.ok(across <= 0.06, `${scene.name}: ${across}`);
      assert.ok(plain > across, scene.name);
    }
  });

  test("a real fall is still seen, and one question alone can't carry the whole", () => {
    const side = (rates: number[]): Unit[] => rates.map((x, q) => ({ q: `q-${q}`, block: 0, x: x * 28, w: 28 }));
    const clear = (now: number[], before: number[]) => {
      const sum = (rates: number[]) => ({ named: rates.reduce((total, x) => total + x * 28, 0), answers: rates.length * 28 });
      return [rateChange(sum(now), sum(before)).clear, widen(rateChange(sum(now), sum(before)), side(now), side(before), 100).clear];
    };
    assert.deepEqual(clear([0.25, 0.25, 0.5, 0.25, 0.25], [0.75, 0.75, 0.75, 0.5, 0.75]), [true, true]);
    assert.deepEqual(clear([0, 0.5, 0.5, 0.5, 0.5], [1, 0.5, 0.5, 0.5, 0.5]), [true, false]);
  });

  test("worked out by hand, and silent where there's too little to go by", () => {
    // Three questions, one answer each a side: +1, 0, 0; the whole +1/3. Pulls 2/9, −1/9, −1/9: squares 6/81; × 3/2 = 1/9.
    const now: Unit[] = [1, 0, 0].map((x, q) => ({ q: `${q}`, block: 0, x, w: 1 }));
    const before: Unit[] = [0, 0, 0].map((x, q) => ({ q: `${q}`, block: 0, x, w: 1 }));
    assert.ok(Math.abs(spreadMargin(now, before)! - 4.303 / 3) < 1e-9);
    assert.equal(spreadMargin(now.slice(0, 1), before.slice(0, 1)), null, "one question, one check");
    assert.equal(spreadMargin([], before), null);
  });
});
