// The dashboard report (A19): every figure and chart number below was worked
// out by hand from the answers in this file, then checked against the code.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { findBrowser } from "../src/audit/browser.ts";
import { answerRows, buildDashboard, type DashboardCheck } from "../src/tracking/dashboard.ts";
import { answerHtml, answerMarkers, answerParts, DASHBOARD_SCRIPT, dashboardHtml, summaryHtml } from "../src/tracking/dashboard-html.ts";
import { csvCell, dashboardCsv } from "../src/tracking/exports.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { nameKey, type TrackedBrand } from "../src/tracking/mentions.ts";
import { buildReport } from "../src/tracking/report.ts";
import { reportHtml, reportMarkdown, reportSummaryHtml } from "../src/tracking/render.ts";
import type { AnswerRecord, CheckRun, ExtractionRecord, MentionRecord } from "../src/tracking/store.ts";
import { loadView } from "../src/tracking/view.ts";

const S1 = "openai-luna-web"; // ChatGPT
const S2 = "or-perplexity-sonar"; // Perplexity
const BRANDS: TrackedBrand[] = [
  { name: "Acme", aliases: [], domains: ["acme.example"], role: "self" },
  { name: "Bolt", aliases: [], domains: ["bolt.example"], role: "competitor" },
  { name: "Crate", aliases: [], domains: [], role: "competitor" },
];
const Q = {
  q1: { id: "q-1", text: "Which tool should I use?", intent: "recommendation", language: "en" },
  // Names you: counted apart from the headline.
  q2: { id: "q-2", text: "Is Acme any good?", intent: "evaluation", language: "en" },
  q3: { id: "q-3", text: "Best tool for teams & <crews>?", intent: "recommendation", language: "en" },
};

type Spec = {
  q: keyof typeof Q;
  s: string;
  attempt?: number;
  /** Your brand found (by the model or by text search). */
  named: boolean;
  /** Brands in the model's list, in order: [name, recommended]. */
  /** Name, recommended, and the kind when it isn't software. */
  mentions: [string, boolean, MentionRecord["kind"]?][];
  text?: string;
  cites?: string[];
  searches?: { queries: string[]; sources: string[] }[];
};

function makeCheck(id: string, createdAt: string, specs: Spec[], brands = BRANDS, questions = Object.values(Q)): DashboardCheck {
  const run: CheckRun = {
    format: 1,
    id,
    label: id,
    createdAt,
    finishedAt: createdAt,
    status: "done",
    notes: null,
    extractModel: "gpt-5.6-luna",
    brands,
    questions,
    plan: [],
  };
  const answers: AnswerRecord[] = [];
  const extractions: ExtractionRecord[] = [];
  specs.forEach((spec, index) => {
    const question = questions.find((item) => item.id === Q[spec.q]?.id) ?? questions[0];
    const job = `${spec.s}/${question.id}/${spec.attempt ?? 1}`;
    answers.push({
      call: `a-${id}-${index}`,
      job,
      question: question.id,
      surface: spec.s,
      attempt: spec.attempt ?? 1,
      at: createdAt,
      model: spec.s === S1 ? "gpt-5.6-luna" : "perplexity/sonar",
      text: spec.text ?? `${spec.mentions.map(([name]) => name).join(", ")}.`,
      citations: (spec.cites ?? []).map((url) => ({ url, domain: new URL(url).hostname, title: null })),
      usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      searchCalls: 0,
      costUsd: 0.01,
      costSource: "estimate",
      latencyMs: 1,
      ...(spec.searches ? { raw: { provider: "openai", searches: spec.searches } } : {}),
    });
    const mentions: MentionRecord[] = spec.mentions.map(([name, recommended, kind]) => {
      const brand = brands.find((item) => nameKey(item.name) === nameKey(name));
      return { name, key: nameKey(name), kind: kind ?? "software", recommended, brand: brand?.name ?? null, role: brand?.role ?? null, snippet: "" };
    });
    extractions.push({ call: `x-${id}-${index}`, job, at: createdAt, model: "gpt-5.6-luna", costUsd: 0.001, named: spec.named, position: null, mentions });
  });
  return { run, records: { calls: [], answers, extractions, failures: [], damaged: 0 }, statements: null };
}

// Four checks. With the report for 1 December and 28 days, the period is
// (3 Nov 09:00, 1 Dec 09:00]: c2 and c3. The period before is (6 Oct, 3 Nov]: c1.
// c0 is only on the trend line.
const c0 = makeCheck("2026-09-01", "2026-09-01T09:00:00.000Z", [{ q: "q1", s: S1, named: false, mentions: [["Bolt", true]] }]);
const c1 = makeCheck("2026-10-27", "2026-10-27T09:00:00.000Z", [
  { q: "q1", s: S1, attempt: 1, named: true, mentions: [["Bolt", true], ["Acme", true]] },
  { q: "q1", s: S1, attempt: 2, named: false, mentions: [["Bolt", true]] },
  { q: "q2", s: S1, named: true, mentions: [["Acme", true]] },
]);
const c2 = makeCheck("2026-11-10", "2026-11-10T09:00:00.000Z", [
  { q: "q1", s: S1, named: true, mentions: [["Acme", true], ["Bolt", true]], searches: [{ queries: ["Best tool"], sources: [] }] },
  { q: "q1", s: S2, named: false, mentions: [["Crate", true], ["Dyno", true]], cites: ["https://review.example/r"] },
  { q: "q3", s: S1, named: true, mentions: [["Bolt", true], ["Crate", false], ["Acme", true]], cites: ["https://acme.example/page"] },
  { q: "q2", s: S1, named: true, mentions: [["Acme", true]] },
]);
const PLANTED = 'Acme first. <script>alert(1)</script> <img src=x onerror=alert(2)> [see this](javascript:alert(3)) **Bold** =HYPERLINK("http://x.example")';
const c3 = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", [
  {
    q: "q1",
    s: S1,
    attempt: 1,
    named: true,
    mentions: [["Acme", true]],
    text: PLANTED,
    cites: ["https://acme.example/a"],
    searches: [{ queries: ["best tool", "acme reviews"], sources: ["https://acme.example/a", "https://bolt.example/y"] }],
  },
  // Crate is in the text only: counted, without a place.
  { q: "q1", s: S1, attempt: 2, named: false, mentions: [["Bolt", true]], text: "Bolt, or Crate." },
  // You, found by text search alone: named, without a place.
  { q: "q1", s: S2, named: true, mentions: [], text: "Acme is fine." },
  { q: "q3", s: S2, named: false, mentions: [["Bolt", true], ["Dyno", true]], cites: ["https://bolt.example/x"] },
  { q: "q2", s: S1, named: true, mentions: [["Acme", true]] },
]);
const CHECKS = [c0, c1, c2, c3];
const NOW = new Date("2026-12-01T10:00:00.000Z");
const dashboard = (options: { days?: number; assistant?: string; intent?: string } = {}) => buildDashboard({ id: "2026-12-01", checks: CHECKS, now: NOW, ...options });

describe("the period and its measures, worked out by hand", () => {
  const d = dashboard();

  test("the period pools the checks in it; branded questions are counted apart", () => {
    assert.equal(d.period.days, 28);
    assert.deepEqual(d.period.checks.map((check) => [check.id, check.answers]), [["2026-11-10", 3], ["2026-12-01", 4]]);
    assert.deepEqual(d.period.before, { start: "2026-10-06", end: "2026-11-03", checks: 1, answers: 2 });
    assert.deepEqual(d.totals, { answers: 7, questions: 2, assistants: ["ChatGPT (API)", "Perplexity (API)"], all: 9, branded: { questions: 1, answers: 2, named: 2, counted: false } });
  });

  test("the change is like for like: only question and assistant pairs asked in both periods", () => {
    // In both: "Which tool should I use?" on ChatGPT. Now 2 of 3, before 1 of 2.
    assert.deepEqual(d.period.like, { pairs: 1, now: 3, before: 2 });
    const visibility = d.figures[0];
    assert.equal(visibility.key, "visibility");
    assert.deepEqual(visibility.tally, { n: 4, of: 7 });
    assert.equal(visibility.value, "57%");
    assert.equal(visibility.before, "50%");
    assert.equal(visibility.nowLike, "67%");
    assert.equal(Math.round(visibility.moved!.change * 100) / 100, 16.67);
    // Smoothed: now (2+1)/(3+2), before (1+1)/(2+2); margin 196 × √(0.6·0.4/3 + 0.5·0.5/2).
    assert.equal(Math.round(visibility.moved!.margin * 100) / 100, Math.round(196 * Math.sqrt(0.08 + 0.125) * 100) / 100);
    assert.equal(visibility.moved!.clear, false);
  });

  test("share of voice, position, first place, recommended and site cited", () => {
    const [, share, position, first, cited, recommended] = d.figures;
    assert.deepEqual(d.figures.map((figure) => figure.key), ["visibility", "share", "position", "first", "cited", "recommended"]);
    // First place among the headline figures: the same count as Acme's row in the brands table.
    assert.deepEqual(first.tally, { n: 2, of: 7 });
    assert.equal(first.value, "29%");
    assert.equal(first.detail, "named first in 2 of 7 answers");
    // Tracked brands' mentions, each brand once per answer: 2+1+3+1+2+1+1 = 11; Acme in 4.
    assert.deepEqual(share.tally, { n: 4, of: 11 });
    assert.equal(share.value, "36%");
    // Like for like: Acme 2 of 5 now, 1 of 3 before.
    assert.equal(share.before, "33%");
    assert.equal(share.nowLike, "40%");
    // Places 1, 3 and 1 (named by text once, without a place).
    assert.equal(position.number, 5 / 3);
    assert.equal(position.value, "1.7");
    assert.equal(position.before, "2.0");
    assert.equal(position.moved!.change, -1);
    assert.equal(position.moved!.clear, false);
    assert.deepEqual(cited.tally, { n: 2, of: 7 });
    assert.deepEqual(recommended.tally, { n: 3, of: 7 });

    const byName = Object.fromEntries(d.brands.map((brand) => [brand.name, brand]));
    assert.deepEqual(d.brands.map((brand) => brand.name), ["Acme", "Bolt", "Crate"]);
    assert.deepEqual(byName.Acme.first, { n: 2, of: 7 });
    assert.deepEqual(byName.Bolt.visibility, { n: 4, of: 7 });
    assert.equal(byName.Bolt.share, 4 / 11);
    assert.equal(byName.Bolt.position, 1.25);
    assert.deepEqual(byName.Bolt.first, { n: 3, of: 7 });
    assert.deepEqual(byName.Bolt.recommended, { n: 4, of: 7 });
    assert.deepEqual(byName.Bolt.cited, { n: 1, of: 7 });
    assert.deepEqual(byName.Bolt.before, { n: 2, of: 2 });
    assert.deepEqual(byName.Crate.visibility, { n: 3, of: 7 });
    assert.equal(byName.Crate.share, 3 / 11);
    assert.equal(byName.Crate.position, 1.5);
    assert.deepEqual(byName.Crate.first, { n: 1, of: 7 });
    assert.deepEqual(byName.Crate.recommended, { n: 1, of: 7 });
    assert.deepEqual(d.untracked, [{ name: "Dyno", recommended: 2, named: 2, questions: 2, aliases: [], line: "- name: Dyno" }]);
  });

  test("the chart's lines, the grid and the assistants", () => {
    assert.deepEqual(d.series.days, ["2026-09-01", "2026-10-27", "2026-11-10", "2026-12-01"]);
    const lines = Object.fromEntries(d.series.lines.map((line) => [line.name, line.values]));
    assert.deepEqual(lines.Acme, [0, 1 / 2, 2 / 3, 2 / 4]);
    assert.deepEqual(lines.Bolt, [1, 1, 2 / 3, 2 / 4]);
    assert.deepEqual(lines.Crate, [0, 0, 2 / 3, 1 / 4]);
    assert.deepEqual(d.figures[0].trend, lines.Acme);

    assert.deepEqual(d.grid.assistants, ["ChatGPT (API)", "Perplexity (API)"]);
    assert.deepEqual(d.grid.rows.map((row) => [row.text, row.cells.map((cell) => [cell.n, cell.of]), [row.all.n, row.all.of], row.branded]), [
      ["Which tool should I use?", [[2, 3], [1, 2]], [3, 5], false],
      ["Best tool for teams & <crews>?", [[1, 1], [0, 1]], [1, 2], false],
      ["Is Acme any good?", [[2, 2], [0, 0]], [2, 2], true],
    ]);
    assert.deepEqual(d.grid.totals.map((cell) => [cell.n, cell.of]), [[3, 4], [1, 3]]);
    assert.deepEqual([d.grid.all.n, d.grid.all.of], [4, 7]);

    const [chatgpt, perplexity] = d.assistants;
    assert.deepEqual([chatgpt.you, chatgpt.before, chatgpt.cited], [{ n: 3, of: 4 }, { n: 1, of: 2 }, { n: 2, of: 4 }]);
    assert.deepEqual([perplexity.you, perplexity.before], [{ n: 1, of: 3 }, null]);
  });

  test("questions open to the latest check's answers; sources and searches", () => {
    const q1 = d.questions[0];
    assert.deepEqual([q1.you, q1.before], [{ n: 3, of: 5 }, { n: 1, of: 2 }]);
    assert.deepEqual(q1.answers.map((answer) => [answer.assistant, answer.attempt, answer.named, answer.position]), [
      ["ChatGPT (API)", 1, true, 1],
      ["ChatGPT (API)", 2, false, null],
      ["Perplexity (API)", 1, true, null],
    ]);
    assert.deepEqual(q1.answers[0].searches, ["best tool", "acme reviews"]);
    assert.deepEqual([q1.answers[0].read, q1.answers[0].readOwn], [2, 1]);

    assert.deepEqual(d.sources.sites.map((site) => [site.domain, site.answers, site.named, site.own]), [
      ["acme.example", 2, 2, true],
      ["bolt.example", 1, 0, false],
      ["review.example", 1, 0, false],
    ]);
    assert.deepEqual(d.sources.own, [
      { url: "https://acme.example/a", cited: 1, read: 1, questions: 1 },
      { url: "https://acme.example/page", cited: 1, read: 0, questions: 1 },
    ]);
    assert.deepEqual(d.sources.citedNotNamed, []);
    assert.deepEqual(d.sources.namedNotCited, [{ question: "Is Acme any good?", n: 2 }, { question: "Which tool should I use?", n: 2 }]);
    assert.deepEqual(d.searches, { total: 3, answersWith: 2, answersFrom: ["ChatGPT (API)"], rows: [
        { query: "Best tool", times: 2, questions: ["Which tool should I use?"], state: "cited", detail: "cited in 1 of the 2 answers that ran it", page: null },
        { query: "acme reviews", times: 1, questions: ["Which tool should I use?"], state: "cited", detail: "cited in the one answer that ran it", page: null },
      ],
    });
    assert.equal(d.cost.total.toFixed(3), "0.099");
    assert.equal(d.cost.perAnswer.toFixed(3), "0.011");
  });

  test("what to do next: the audit, then pages for the gaps, by answers at stake", () => {
    assert.deepEqual(d.todo.map((item) => [item.group, item.title, item.stake, item.command]), [
      ["readable", "Check that AI crawlers can read your site", 3, "npx answerkit audit"],
      ["own-pages", "Plan a page for “Which tool should I use?”", 2, "npx answerkit plan"],
      ["own-pages", "Plan a page for “Best tool for teams & <crews>?”", 1, "npx answerkit plan"],
    ]);
    // Each says what it's about, so a screen can take the owner there.
    assert.deepEqual(d.todo.map((item) => item.target), [
      { kind: "audit" },
      { kind: "question", text: "Which tool should I use?" },
      { kind: "question", text: "Best tool for teams & <crews>?" },
    ]);
  });

  test("the headline as text: the HTML's words, your rate the one run marked", () => {
    const unescape = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
    assert.equal(d.headlineParts.map((part) => part.text).join(""), unescape(d.headline));
    assert.deepEqual(d.headlineParts.filter((part) => part.mark).map((part) => part.text), [d.figures[0].value]);
    assert.match(d.headline, new RegExp(`^Acme was named in <span class="hl">${d.figures[0].value}</span> of the 7 answers`));
    const none = dashboard({ assistant: "nobody" });
    assert.deepEqual(none.headlineParts.filter((part) => part.mark), []);
    assert.equal(none.headlineParts.map((part) => part.text).join(""), unescape(none.headline));
  });

  test("periods of 7 and 90 days, one assistant, one intent", () => {
    const week = dashboard({ days: 7 });
    assert.deepEqual([week.figures[0].tally, week.period.before, week.figures[0].moved], [{ n: 2, of: 4 }, null, null]);
    const quarter = dashboard({ days: 90 });
    assert.deepEqual(quarter.figures[0].tally, { n: 5, of: 9 });
    assert.deepEqual(quarter.period.like, { pairs: 1, now: 5, before: 1 });
    const perplexity = dashboard({ assistant: S2 });
    assert.deepEqual([perplexity.figures[0].tally, perplexity.totals.assistants], [{ n: 1, of: 3 }, ["Perplexity (API)"]]);
    // Only the branded question has this intent, so it is counted.
    const evaluation = dashboard({ intent: "evaluation" });
    assert.deepEqual([evaluation.figures[0].tally, evaluation.totals.branded.counted], [{ n: 2, of: 2 }, true]);
  });
});

describe("the page", () => {
  const d = dashboard();
  const html = dashboardHtml(d, { text: "Don't want to run this yourself? Host it", link: "https://hosted.example?from=kit-report", talk: "https://hosted.example/talk?from=kit-report" });

  test("an answer's script and markup show as text, and its links aren't links", () => {
    assert.doesNotMatch(html, /<script>alert/);
    assert.doesNotMatch(html, /<img src=x/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /&lt;img src=x onerror=alert\(2\)&gt;/);
    assert.doesNotMatch(html, /href="javascript/i);
    assert.match(html, /<span class="ref" title="javascript:alert\(3\)">see this<\/span>/);
    // Our own marks: your name, and bold.
    assert.match(html, /<mark class="you-mark">Acme<\/mark> first\./);
    assert.match(html, /<strong>Bold<\/strong>/);
    // A question's text, escaped wherever it appears.
    assert.doesNotMatch(html, /<crews>/);
    assert.match(html, /teams &amp; &lt;crews&gt;\?/);
  });

  test("an answer as runs of its own text, marked as the page marks it", () => {
    const markers = answerMarkers(d);
    const color = (name: string) => d.brands.find((brand) => brand.name === name)!.color;
    const text = "## Picks for **Acme** fans\nAcme first. Bolt, then [Crate's page](https://crate.example/a) and acme.example. **Bold** & <b>x</b>";
    assert.deepEqual(answerParts(text, markers), [
      { text: "Picks for ", heading: true },
      { text: "Acme", heading: true, strong: true, brand: { name: "Acme", you: true, color: null } },
      { text: " fans", heading: true },
      { text: "\n" },
      { text: "Acme", brand: { name: "Acme", you: true, color: null } },
      { text: " first. " },
      { text: "Bolt", brand: { name: "Bolt", you: false, color: color("Bolt") } },
      { text: ", then " },
      { text: "Crate", ref: "https://crate.example/a", brand: { name: "Crate", you: false, color: color("Crate") } },
      { text: "'s page", ref: "https://crate.example/a" },
      { text: " and acme.example. " },
      { text: "Bold", strong: true },
      { text: " & <b>x</b>" },
    ]);
    // The page draws the same runs: escaped, the marks its own.
    assert.equal(
      answerHtml(text, markers),
      `<strong class="answer-heading">Picks for <strong><mark class="you-mark">Acme</mark></strong> fans</strong>\n<mark class="you-mark">Acme</mark> first. ` +
        `<span class="rival" style="text-decoration-color:${color("Bolt")}">Bolt</span>, then <span class="ref" title="https://crate.example/a"><span class="rival" style="text-decoration-color:${color("Crate")}">Crate</span>&#39;s page</span>` +
        ` and acme.example. <strong>Bold</strong> &amp; &lt;b&gt;x&lt;/b&gt;`,
    );
    // A name before a semicolon is a name too.
    assert.deepEqual(answerParts("Try Bolt; or Acme.", markers).filter((part) => part.brand).map((part) => part.text), ["Bolt", "Acme"]);
    assert.deepEqual(answerParts("", markers), []);
  });

  test("a content policy that allows nothing from outside, and only our script", () => {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    assert.deepEqual(scripts, [DASHBOARD_SCRIPT]);
    const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1];
    assert.ok(policy);
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, new RegExp(`script-src 'sha256-${createHash("sha256").update(DASHBOARD_SCRIPT).digest("base64").replace(/[+/]/g, "\\$&")}'`));
    assert.match(policy, /img-src data:; font-src data:/);
    assert.doesNotMatch(html, /(src|href)="https?:(?!\/\/hosted\.example)/, "only the offer's two links point outside");
    assert.doesNotMatch(html, /url\((?!data:)/);
    assert.doesNotMatch(html, /@import/);
    // The page is whole without the script: filters start hidden, nothing else waits for it.
    assert.match(html, /<div class="filter" id="q-filter" data-js hidden>/);
    assert.equal((html.match(/<details class="q"/g) ?? []).length, 3);

    const summary = summaryHtml(d, null);
    assert.doesNotMatch(summary, /<script/);
    assert.doesNotMatch(summary, /@font-face/);
    assert.match(summary, /Three things to do/);
    assert.match(summary, /default-src 'none'/);
  });

  test("the charts carry the numbers worked out above", () => {
    assert.match(html, /<title>Acme \(you\), 1 Dec: 50%<\/title>/);
    assert.match(html, /<title>Bolt, 10 Nov: 67%<\/title>/);
    assert.match(html, /<title>Crate, 1 Dec: 25%<\/title>/);
    assert.match(html, /title="ChatGPT \(API\): named in 3 of 4\. Named most: Bolt"/);
    assert.match(html, /title="Acme \(you\): 75%"/);
    assert.match(html, /<span class="hl">57%<\/span> of the 7 answers ChatGPT \(API\) and Perplexity \(API\) gave to 2 buyer questions in the 28 days to 1 Dec 2026\./);
    // The print layout puts the summary alone on page 1, with the three things to do.
    assert.match(html, /#summary\{break-after:page\}/);
    assert.match(html, /<div class="print-only"><div class="top3">/);
  });
});

describe("a brand named nowhere", () => {
  test("still gets its competitors, sources, searches and three things to do", () => {
    const specs: Spec[] = [
      { q: "q1", s: S1, named: false, mentions: [["Bolt", true], ["Dyno", true]], cites: ["https://review.example/best-tools", "https://forum.example/t/which-tool/12"], searches: [{ queries: ["best tool"], sources: ["https://review.example/best-tools"] }] },
      { q: "q1", s: S2, named: false, mentions: [["Crate", true]], cites: ["https://review.example/best-tools"] },
      { q: "q3", s: S1, named: false, mentions: [["Dyno", true], ["Bolt", false]], cites: ["https://forum.example/t/which-tool/12"] },
      { q: "q3", s: S2, named: false, mentions: [["Bolt", true]], cites: ["https://review.example/top-10-tools"] },
    ];
    const check = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", specs);
    const d = buildDashboard({ id: "2026-12-01", checks: [check], now: NOW });
    assert.equal(d.figures[0].value, "0%");
    assert.deepEqual(d.brands.filter((brand) => !brand.you).map((brand) => [brand.name, brand.visibility.n]), [["Bolt", 3], ["Crate", 1]]);
    assert.deepEqual(d.sources.sites.map((site) => [site.domain, site.answers]), [["review.example", 3], ["forum.example", 2]]);
    assert.equal(d.searches.rows.length, 1);
    assert.ok(d.todo.length >= 3, `${d.todo.length} things to do`);
    assert.deepEqual(d.todo.map((item) => item.group), ["readable", "elsewhere", "own-pages", "own-pages", "elsewhere"]);
    assert.equal(d.todo[1].title, "Get named on review.example");
    const text = dashboardHtml(d).replace(/<style>[\s\S]*?<\/style>|<script>[\s\S]*?<\/script>/g, "").replace(/data:[^"')]+/g, "");
    assert.doesNotMatch(text, /NaN|undefined|Infinity/);
  });

  test("two assistants of one name, a check with no answers, a long list of rivals", () => {
    const terra = "openai-terra-web";
    const many: Spec["mentions"] = [["Bolt", true], ["Crate", true], ["Dyno", true], ["Echo", true], ["Flux", true]];
    const full = makeCheck("2026-11-30", "2026-11-30T09:00:00.000Z", [
      { q: "q1", s: S1, named: false, mentions: many },
      { q: "q1", s: terra, named: false, mentions: [["Bolt", true]] },
    ]);
    const empty = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", []);
    const d = buildDashboard({ id: "2026-12-01", checks: [full, empty], now: NOW });
    assert.deepEqual(d.grid.assistants, ["ChatGPT (API, gpt-5.6-luna)", "ChatGPT (API, gpt-5.6-terra)"]);
    assert.deepEqual(d.assistants.map((card) => card.assistant), ["ChatGPT (API, gpt-5.6-luna)", "ChatGPT (API, gpt-5.6-terra)"]);
    assert.deepEqual(d.period.checks.map((check) => check.id), ["2026-11-30"], "a check with no answers isn't pooled");
    const gap = d.todo.find((item) => item.title.startsWith("Plan a page"));
    assert.match(gap?.evidence ?? "", /they named Bolt, Crate, Dyno, and 2 more\./);
    assert.deepEqual(answerRows({ id: "2026-12-01", checks: [full, empty], now: NOW }).map((row) => row.assistant), ["ChatGPT (API, gpt-5.6-luna)", "ChatGPT (API, gpt-5.6-terra)"]);
  });

  test("a competitor's own site, tracked or not, isn't a place to get named", () => {
    const specs: Spec[] = [
      { q: "q1", s: S1, named: false, mentions: [["Dyno", true], ["Omniscient Digital", true], ["Listly", true, "platform"]], cites: ["https://help.dyno.example/a", "https://beomniscient.example/b", "https://listly.example/best-quote-tools", "https://bolt.example/d", "https://quoter.example/f"] },
      { q: "q3", s: S1, named: false, mentions: [["Dyno", false], ["Listly", false, "platform"], ["Quoter Studio", true]], cites: ["https://help.dyno.example/a", "https://beomniscient.example/b", "https://listly.example/best-quote-tools", "https://bolt.example/d", "https://quoter.example/f"] },
    ];
    const d = buildDashboard({ id: "2026-12-01", checks: [makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", specs)], now: NOW });
    const sites = d.todo.filter((item) => item.title.startsWith("Get named on ")).map((item) => item.title.slice("Get named on ".length));
    // Dyno and Omniscient Digital are software here, as an agency would be: their sites are theirs,
    // a long name found inside the site's, and Quoter Studio's starts with its site's. Bolt's domain is
    // tracked. Listly is a platform, a place to be named.
    assert.deepEqual(sites, ["listly.example"]);
    assert.ok(d.sources.sites.some((site) => site.domain === "help.dyno.example"), "still listed among the sites AI relies on");
  });
});

describe("the written report", () => {
  async function workspace() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-dashboard-"));
    const store = new FileCheckStore(dir);
    for (const check of CHECKS) {
      await store.saveCheck(check.run);
      for (const answer of check.records.answers) await store.addAnswer(check.run.id, answer);
      for (const extraction of check.records.extractions) await store.addExtraction(check.run.id, extraction);
    }
    return { dir, store };
  }

  test("loadView builds the period's dashboard and keeps the check's own numbers", async () => {
    const { dir, store } = await workspace();
    try {
      const view = (await loadView(store, "2026-12-01", NOW))!;
      assert.deepEqual(JSON.parse(JSON.stringify(view.report)), JSON.parse(JSON.stringify(buildReport(c3.run, c3.records))));
      assert.deepEqual(view.dashboard.figures, dashboard().figures);
      assert.deepEqual(view.dashboard.series, dashboard().series);

      const markdown = reportMarkdown(view);
      // The check's own sections are still there, then the period's.
      assert.match(markdown, /## Summary\n\n- Acme was named in 3 of 5 \(60%\)/);
      assert.match(markdown, /## The last 28 days\n/);
      assert.match(markdown, /\| Visibility \| 57% \(4 of 7\) \| 50% \(now 67% on the same\) \| \+17 points, within the usual variation \|/);
      assert.match(markdown, /\| Position \| 1\.7 \| 2\.0 \(now 1\.0 on the same\) \| −1\.0 places, within the usual variation \|/);
      assert.match(markdown, /## What to do next\n\n1\. \*\*Check that AI crawlers can read your site\*\*/);
      assert.match(markdown, /\| \*\*Acme\*\* \(you\) \| 4 of 7 \(57%\) \| \+17 points \(within the usual variation\) \| 36% \| 1\.7 \| 2 of 7 \(29%\)/);
      assert.match(markdown, /\| Which tool should I use\? \| 2 of 3 \| 1 of 2 \| 3 of 5 \|/);
      assert.match(markdown, /\| Is Acme any good\? \(branded\) \| 2 of 2 \| – \| 2 of 2 \|/);
      assert.match(markdown, /## The searches behind the answers\n\n3 searches in 2 answers, from ChatGPT \(API\)\./);

      const html = reportHtml(view);
      assert.match(html, /^<!doctype html>/);
      assert.match(html, /--color-signal: #c8ff3d/);
      assert.match(html, /src="data:image\/png;base64,/);
      assert.match(html, /@font-face\{font-family:"Geist";font-weight:400/);
      assert.doesNotMatch(reportSummaryHtml(view), /<script|@font-face/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CSV: one row per answer, a formula written as text", async () => {
    const rows = answerRows({ id: "2026-12-01", checks: CHECKS, now: NOW });
    assert.equal(rows.length, 9);
    const sheets = dashboardCsv(dashboard(), rows);
    assert.deepEqual(Object.keys(sheets), ["answers", "brands", "questions", "sources", "searches"]);
    assert.ok(sheets.answers.startsWith("﻿check,day,question,"));
    assert.equal(sheets.answers.trimEnd().split("\r\n").length, 10);
    assert.match(sheets.answers, /=HYPERLINK\(""http:\/\/x\.example""\)"/, "inside a quoted cell");
    assert.match(sheets.brands, /\r\nAcme,yes,57\.1,4,7,16\.7,no,36\.4,1\.67,3,28\.6,2,42\.9,3,28\.6,2,,,\r\n/, "sentiment empty: no answer read for tone");
    assert.equal(csvCell("=1+1"), "'=1+1");
    assert.equal(csvCell("+1"), "'+1");
    assert.equal(csvCell("-1"), "'-1");
    assert.equal(csvCell("@SUM(A1)"), "'@SUM(A1)");
    assert.equal(csvCell(-1), "-1");
    assert.equal(csvCell('a "b", c'), '"a ""b"", c"');
  });

  test("a check of 200 answers makes a page under 3 MB", () => {
    const questions = Array.from({ length: 50 }, (_, index) => ({ id: `q-${index + 1}`, text: `Which tool is best for job number ${index + 1}?`, intent: "recommendation", language: "en" }));
    const paragraph = "Acme, Bolt and Crate all do this. Acme is the simplest to start with, Bolt has the most features and Crate is the cheapest. [Acme](https://acme.example/pricing) ";
    const answers: AnswerRecord[] = [];
    const extractions: ExtractionRecord[] = [];
    for (const question of questions) {
      for (const surface of [S1, S2]) {
        for (const attempt of [1, 2]) {
          const job = `${surface}/${question.id}/${attempt}`;
          answers.push({
            call: job, job, question: question.id, surface, attempt, at: "2026-12-01T09:00:00.000Z", model: "m",
            text: paragraph.repeat(20),
            citations: Array.from({ length: 8 }, (_, index) => ({ url: `https://site${index}.example/a/long/path/to/page-${question.id}`, domain: `site${index}.example`, title: `Page ${index}` })),
            usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 }, searchCalls: 2, costUsd: 0.01, costSource: "estimate", latencyMs: 1,
            raw: { searches: [{ queries: [`best tool ${question.id}`, `acme vs bolt ${question.id}`], sources: Array.from({ length: 10 }, (_, index) => `https://read${index}.example/${question.id}`) }] },
          });
          extractions.push({
            call: job, job, at: "2026-12-01T09:00:00.000Z", model: "m", costUsd: 0.001, named: true, position: 1,
            mentions: ["Acme", "Bolt", "Crate"].map((name) => ({ name, key: nameKey(name), kind: "software" as const, recommended: true, brand: name, role: name === "Acme" ? ("self" as const) : ("competitor" as const), snippet: "" })),
          });
        }
      }
    }
    const run: CheckRun = { ...c3.run, questions };
    const d = buildDashboard({ id: run.id, checks: [{ run, records: { calls: [], answers, extractions, failures: [], damaged: 0 }, statements: null }], now: NOW });
    assert.equal(d.totals.answers, 200);
    const size = Buffer.byteLength(dashboardHtml(d));
    assert.ok(size < 3 * 1024 * 1024, `${(size / 1024 / 1024).toFixed(2)} MB`);
  });
});

/* ---------------------------------------------------------------
   In a real browser, when there is one: Chrome, Chromium or Edge,
   headless, driven over its DevTools protocol (no dependency).
   --------------------------------------------------------------- */

type Cdp = { send: (method: string, params?: Record<string, unknown>) => Promise<any>; requests: string[]; close: () => Promise<void> };

async function openBrowser(executable: string): Promise<Cdp | null> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-cdp-"));
  const child = spawn(
    executable,
    ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--hide-scrollbars", "--remote-debugging-port=0", `--user-data-dir=${profile}`, ...(typeof process.getuid === "function" && process.getuid() === 0 ? ["--no-sandbox"] : []), "about:blank"],
    { stdio: "ignore" },
  );
  // Stops the browser and removes its profile once it has let go of the files.
  const close = async () => {
    const exited = new Promise((resolve) => (child.exitCode !== null ? resolve(null) : child.once("exit", resolve)));
    child.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      // A file still held: the temporary folder is left for the system to clear.
    }
  };
  let port: string | null = null;
  for (let index = 0; index < 75 && !port; index++) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    try {
      port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0].trim() || null;
    } catch {
      // Not started yet.
    }
  }
  if (!port) {
    await close();
    return null;
  }
  const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const target = targets.find((item) => item.type === "page");
  if (!target) {
    await close();
    return null;
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let id = 0;
  const waiting = new Map<number, (value: unknown) => void>();
  const requests: string[] = [];
  const loads: (() => void)[] = [];
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id && waiting.has(message.id)) {
      waiting.get(message.id)!(message.result);
      waiting.delete(message.id);
    } else if (message.method === "Network.requestWillBeSent") requests.push(message.params.request.url);
    else if (message.method === "Page.loadEventFired") loads.splice(0).forEach((resolve) => resolve());
  };
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<any>((resolve) => {
      const ref = ++id;
      waiting.set(ref, resolve);
      socket.send(JSON.stringify({ id: ref, method, params }));
    });
  await send("Page.enable");
  await send("Network.enable");
  return {
    send: async (method, params) => {
      if (method !== "Page.navigate") return send(method, params);
      const loaded = new Promise<void>((resolve) => loads.push(resolve));
      const result = await send(method, params);
      await loaded;
      return result;
    },
    requests,
    close: async () => {
      socket.close();
      await close();
    },
  };
}

const browser = findBrowser();

describe("in a browser", { skip: browser ? false : "no Chrome, Chromium or Edge found" }, () => {
  test("scripts blocked: nothing fetched, nothing wider than a phone, the summary alone on printed page 1", { timeout: 90_000 }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-page-"));
    const file = path.join(dir, "report.html");
    fs.writeFileSync(file, dashboardHtml(dashboard()));
    const cdp = await openBrowser(browser!.path);
    if (!cdp) {
      fs.rmSync(dir, { recursive: true, force: true });
      t.skip("the browser didn't start");
      return;
    }
    try {
      const evaluate = async <T>(expression: string): Promise<T> => (await cdp.send("Runtime.evaluate", { expression, returnByValue: true })).result.value as T;
      await cdp.send("Emulation.setScriptExecutionDisabled", { value: true });
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });
      await cdp.send("Page.navigate", { url: `file://${file.startsWith("/") ? "" : "/"}${file.replace(/\\/g, "/")}` });
      assert.deepEqual(cdp.requests.filter((url) => !/^(file|data):/.test(url)), [], "no request leaves the page");
      // With scripts off, the filter stays hidden and every question is there.
      const state = await evaluate<{ filter: boolean; questions: number; sections: number; overflow: string[] }>(`({
        filter: document.getElementById("q-filter").hidden && getComputedStyle(document.getElementById("q-filter")).display === "none" && [...document.querySelectorAll("[data-js]")].every((e) => getComputedStyle(e).display === "none"),
        questions: document.querySelectorAll("details.q").length,
        sections: document.querySelectorAll("section").length,
        overflow: [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1 && !e.closest(".scroll, .toc-in")).slice(0, 5).map((e) => e.tagName + "." + e.className),
      })`);
      assert.equal(state.filter, true);
      assert.equal(state.questions, 3);
      assert.equal(state.sections, 13);
      assert.deepEqual(state.overflow, [], "nothing wider than 360px outside a scrolling table");

      // Printed on Letter with 14 mm margins: about 710 × 950 CSS pixels a page.
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 710, height: 950, deviceScaleFactor: 1, mobile: false });
      await cdp.send("Emulation.setEmulatedMedia", { media: "print" });
      const printed = await evaluate<{ bottom: number; breakAfter: string; topThree: boolean }>(`({
        bottom: document.getElementById("summary").getBoundingClientRect().bottom,
        breakAfter: getComputedStyle(document.getElementById("summary")).breakAfter,
        topThree: getComputedStyle(document.querySelector("#summary .print-only")).display !== "none",
      })`);
      assert.equal(printed.breakAfter, "page");
      assert.equal(printed.topThree, true);
      assert.ok(printed.bottom <= 950, `the summary ends at ${Math.round(printed.bottom)}px`);
    } finally {
      await cdp.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
