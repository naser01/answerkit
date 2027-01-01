// Tracking that suggests, and says when something moved (A21): questions
// worth adding and pausing, what moved with its evidence, model changes on
// the lines, alerts, and a daily pace priced. Every count below was worked
// out by hand from the planted answers first.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { WEEKDAYS, type Plan } from "../src/planning/plan.ts";
import { buildDashboard, type DashboardCheck, type DashboardInput } from "../src/tracking/dashboard.ts";
import { dashboardHtml, summaryHtml } from "../src/tracking/dashboard-html.ts";
import { keepAsking, loadTracking, parseTracking, rejectQuestion } from "../src/tracking/decisions.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { nameKey, READING, type Point, type TrackedBrand } from "../src/tracking/mentions.ts";
import { CHECKS_A_MONTH_PER_DAY, quotePace, trackingGap } from "../src/tracking/pace.ts";
import { reportMarkdown } from "../src/tracking/render.ts";
import type { Asker, Extractor } from "../src/tracking/run.ts";
import type { SearchConsoleData } from "../src/tracking/search-console.ts";
import { guessIntent, questionShaped, suggestQuestions } from "../src/tracking/suggest.ts";
import type { AnswerRecord, CheckRun, ExtractionRecord, MentionRecord } from "../src/tracking/store.ts";
import { loadView } from "../src/tracking/view.ts";
import { runScheduled } from "../src/unattended/run.ts";
import { FILES } from "../src/workspace/files.ts";
import { parseLog, parseSettings } from "../src/workspace/formats.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { loadWorkspace } from "../src/workspace/load.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-a21-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const S1 = "openai-luna-web"; // ChatGPT
const S2 = "or-perplexity-sonar"; // Perplexity
const BRANDS: TrackedBrand[] = [
  { name: "Acme", aliases: [], domains: ["acme.example"], role: "self" },
  { name: "Bolt", aliases: [], domains: ["bolt.example"], role: "competitor" },
  { name: "Crate", aliases: [], domains: [], role: "competitor" },
];
const Q = {
  q1: { id: "q-1", text: "Which quote tool should I use?", intent: "recommendation", language: "en", topic: "choosing" },
  q3: { id: "q-3", text: "Best quote tool for small teams?", intent: "recommendation", language: "en", topic: "teams" },
  q4: { id: "q-4", text: "How much does a quote tool cost?", intent: "pricing", language: "en", topic: "pricing" },
  // Names you: counted apart.
  q2: { id: "q-2", text: "Is Acme any good?", intent: "evaluation", language: "en", topic: "choosing" },
};
type QKey = keyof typeof Q;

const LIST = "https://listly.example/best-quote-tools";
const NEW_PAGE = "https://quotereview.example/best-tools-2026";
const OWN_PAGE = "https://acme.example/teams";
const FALSE_PRICE: Point = { point: "costs $99 a month", theme: "price", tone: "unfavourable", quote: "Acme costs $99 a month" };

type Spec = { q: QKey; s: string; named: boolean; cites?: string[]; model?: string; rivals?: string[]; points?: Point[]; text?: string; searches?: string[] };

function makeCheck(id: string, createdAt: string, specs: Spec[]): DashboardCheck {
  const run: CheckRun = { format: 1, id, label: id, createdAt, finishedAt: createdAt, status: "done", notes: null, extractModel: "gpt-5.6-luna", brands: BRANDS, questions: Object.values(Q), plan: [] };
  const answers: AnswerRecord[] = [];
  const extractions: ExtractionRecord[] = [];
  specs.forEach((spec, index) => {
    const question = Q[spec.q];
    const job = `${spec.s}/${question.id}/${index + 1}`;
    const rivals = spec.rivals ?? ["Bolt"];
    answers.push({
      call: `a-${id}-${index}`,
      job,
      question: question.id,
      surface: spec.s,
      attempt: index + 1,
      at: createdAt,
      model: spec.model ?? (spec.s === S1 ? "gpt-5.6-luna" : "perplexity/sonar"),
      text: spec.text ?? `${spec.named ? "Acme or " : ""}${rivals.join(" or ") || "nothing"}.`,
      citations: (spec.cites ?? [LIST]).map((url) => ({ url, domain: new URL(url).hostname, title: null })),
      usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      searchCalls: 0,
      costUsd: 0.01,
      costSource: "estimate",
      latencyMs: 1,
      ...(spec.searches ? { raw: { provider: "openai", searches: [{ queries: spec.searches, sources: [] }] } } : {}),
    });
    const mention = (name: string): MentionRecord => {
      const brand = BRANDS.find((item) => nameKey(item.name) === nameKey(name));
      return { name, key: nameKey(name), kind: "software", recommended: true, brand: brand?.name ?? null, role: brand?.role ?? null, snippet: "", ...(brand ? { tone: "neutral" as const, points: brand.role === "self" ? (spec.points ?? []) : [] } : {}) };
    };
    const mentions = [...(spec.named ? [mention("Acme")] : []), ...rivals.map(mention)];
    extractions.push({ call: `x-${id}-${index}`, job, at: createdAt, model: "gpt-5.6-luna", costUsd: 0.001, reading: READING, named: spec.named, position: null, mentions });
  });
  return { run, records: { calls: [], answers, extractions, failures: [], damaged: 0 }, statements: null };
}

/** q1 and q3 on both assistants, three times each: twelve answers; `make` says what each is like. */
function grid(make: (q: QKey, s: string, attempt: number) => Omit<Spec, "q" | "s">): Spec[] {
  const out: Spec[] = [];
  for (const q of ["q1", "q3"] as const) for (const s of [S1, S2]) for (let attempt = 0; attempt < 3; attempt++) out.push({ q, s, ...make(q, s, attempt) });
  return out;
}

const NOW = new Date("2026-12-01T10:00:00.000Z");
// The period is the 28 days to 1 December; 1 November is in the 28 days before.
const BEFORE = makeCheck("2026-11-01", "2026-11-01T09:00:00.000Z", grid(() => ({ named: true })));
// Named in 2 of 12 now (q1 on ChatGPT, twice), against 12 of 12 before.
const fell = (q: QKey, s: string, attempt: number) => q === "q1" && s === S1 && attempt < 2;
const FALL = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", grid((q, s, attempt) => ({ named: fell(q, s, attempt) })));
const input = (checks: DashboardCheck[], more: Partial<DashboardInput> = {}): DashboardInput => ({ id: checks.at(-1)!.run.id, checks, now: NOW, ...more });

describe("alerts", () => {
  test("a fall past the margin raises one alert; the questions that moved show no visible cause", () => {
    const d = buildDashboard(input([BEFORE, FALL]));
    assert.equal(d.alerts.length, 1, JSON.stringify(d.alerts, null, 2));
    const [alert] = d.alerts;
    assert.equal(alert.kind, "visibility");
    assert.equal(alert.title, "Your visibility fell from 100% to 17%");
    assert.match(alert.detail, /^Named in 2 of 12 answers, against 12 of 12 in the 28 days before, on the same questions and assistants: down 83 points, more than the usual variation\./);
    assert.match(alert.detail, /It fell most on “Best quote tool for small teams\?” \(6 of 6 to 0 of 6\) and “Which quote tool should I use\?” \(6 of 6 to 2 of 6\)\./);
    assert.deepEqual(alert.causes, []);
    // q3: 6 of 6 to 0 of 6 (−100, margin 35); q1: 6 of 6 to 2 of 6 (−67, margin 42).
    assert.deepEqual(d.moved.map((item) => [item.text, Math.round(item.change), item.visible]), [
      ["Best quote tool for small teams?", -100, false],
      ["Which quote tool should I use?", -67, false],
    ]);
    assert.ok(d.moved.every((item) => item.margin < Math.abs(item.change)));
  });

  test("a fall within the margin raises none, and nothing moved", () => {
    // 8 of 12 before (q3 named twice), 6 of 12 now (q3 never): −17 points, margin 39; q3 −33, margin 47.
    const before = makeCheck("2026-11-01", "2026-11-01T09:00:00.000Z", grid((q, s, attempt) => ({ named: !(q === "q3" && (s === S2 || attempt === 0)) })));
    const now = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", grid((q) => ({ named: q === "q1" })));
    const d = buildDashboard(input([before, now]));
    assert.equal(d.figures[0].moved?.clear, false);
    assert.deepEqual(d.alerts, []);
    assert.deepEqual(d.moved, []);
  });

  test("with alerts off nothing is raised; what moved still shows", () => {
    const d = buildDashboard(input([BEFORE, FALL], { alerts: false }));
    assert.deepEqual(d.alerts, []);
    assert.equal(d.moved.length, 2);
  });

  test("an alert the previous check raised isn't raised again", () => {
    const again = makeCheck("2026-12-08", "2026-12-08T09:00:00.000Z", grid((q, s, attempt) => ({ named: fell(q, s, attempt) })));
    const d = buildDashboard({ ...input([BEFORE, FALL, again]), now: new Date("2026-12-08T10:00:00.000Z") });
    // Still a clear fall on the period before (1 November), but 1 December raised it already.
    assert.equal(d.figures[0].moved?.clear, true);
    assert.deepEqual(d.alerts, []);
  });

  test("a competitor's clear rise, your site no longer cited, a new site among the top, a wrong statement", () => {
    // Before: Bolt named nowhere, your teams page cited for q3; now Bolt everywhere, q3 cites a new review site
    // instead, and one answer says you cost $99 when facts.md says $49.
    const before = makeCheck("2026-11-01", "2026-11-01T09:00:00.000Z", grid((q) => ({ named: true, rivals: [], cites: q === "q3" ? [OWN_PAGE] : [LIST] })));
    const now = makeCheck(
      "2026-12-01",
      "2026-12-01T09:00:00.000Z",
      grid((q, s, attempt) => ({
        named: true,
        rivals: ["Bolt"],
        cites: q === "q3" ? [NEW_PAGE] : [LIST],
        ...(q === "q1" && s === S1 && attempt === 0 ? { points: [FALSE_PRICE], text: "Acme costs $99 a month, but it is easy to set up. Bolt too." } : {}),
      })),
    );
    const facts = [{ line: 3, section: "Prices", text: "Acme costs $49 a month", status: "sourced" as const, source: "https://acme.example/pricing" }];
    const d = buildDashboard(input([before, now], { factBase: facts }));
    const byKind = new Map(d.alerts.map((alert) => [alert.kind, alert]));
    assert.deepEqual([...byKind.keys()].sort(), ["cited", "competitor", "source", "statement"]);
    assert.equal(byKind.get("competitor")!.title, "Bolt rose from 0% to 100%");
    assert.equal(byKind.get("cited")!.title, "Your site is no longer cited for “Best quote tool for small teams?”");
    assert.match(byKind.get("cited")!.detail, /Cited in 6 of its 6 answers in the 28 days before, and in none of 6 now\. Newly cited instead: quotereview\.example\./);
    assert.equal(byKind.get("source")!.title, "A new site among the five cited most: quotereview.example");
    assert.equal(byKind.get("statement")!.title, "A wrong statement about you: “Acme costs $99 a month, but it is easy to set up.”");
    assert.match(byKind.get("statement")!.detail, /^ChatGPT \(API\) said it, answering “Which quote tool should I use\?”; facts\.md gives \$49\./);
    // Visibility held (12 of 12 both times): no alert for it.
    assert.ok(!byKind.has("visibility"));
  });
});

describe("model changes and what moved", () => {
  test("a model change is marked on the line and named as a possible cause", () => {
    const changed = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", grid((q, s, attempt) => ({ named: fell(q, s, attempt), ...(s === S1 ? { model: "gpt-5.7-luna" } : {}) })));
    const d = buildDashboard(input([BEFORE, changed]));
    assert.deepEqual(
      d.series.events.filter((event) => event.kind === "model").map((event) => [event.day, event.label]),
      [["2026-12-01", "The model behind ChatGPT (API) changed: gpt-5.6-luna → gpt-5.7-luna (1 Dec 2026)"]],
    );
    assert.deepEqual(d.alerts[0].causes, ["the model behind ChatGPT (API) changed (gpt-5.6-luna → gpt-5.7-luna)"]);
    for (const item of d.moved) {
      assert.deepEqual(item.models, [{ assistant: "ChatGPT (API)", before: ["gpt-5.6-luna"], now: ["gpt-5.7-luna"] }]);
      assert.equal(item.visible, true);
    }
    // On the chart: the diamond and its key.
    const html = dashboardHtml(d);
    assert.match(html, /Assistant&#39;s model changed|Assistant's model changed/);
  });

  test("a question that moved lists the page newly cited and the one dropped; a tracking tag doesn't make a page new", () => {
    const now = makeCheck(
      "2026-12-01",
      "2026-12-01T09:00:00.000Z",
      grid((q, s, attempt) => ({ named: fell(q, s, attempt), cites: q === "q3" ? [NEW_PAGE] : [`${LIST}?utm_source=openai`] })),
    );
    const d = buildDashboard(input([BEFORE, now]));
    const q3 = d.moved.find((item) => item.text === Q.q3.text)!;
    assert.deepEqual(q3.newlyCited, [{ url: NEW_PAGE, title: null, own: false, answers: 6 }]);
    assert.deepEqual(q3.noLongerCited, [{ url: LIST, title: null, own: false, answers: 6 }]);
    const q1 = d.moved.find((item) => item.text === Q.q1.text)!;
    assert.deepEqual([q1.newlyCited, q1.noLongerCited], [[], []]);
    assert.equal(q1.visible, false);
    assert.ok(d.alerts[0].causes.includes("For “Best quote tool for small teams?”, newly cited: quotereview.example"), d.alerts[0].causes.join("\n"));
  });

  test("a brand newly recommended and your page that went live are listed", () => {
    const now = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", grid((q, s, attempt) => ({ named: fell(q, s, attempt), rivals: q === "q3" ? ["Bolt", "Crate"] : ["Bolt"] })));
    const plan = { pieces: [{ id: "teams-guide", title: "Quote tools for small teams", status: "published", targetQuestions: [{ id: "q-3", text: Q.q3.text }] }] } as unknown as Plan;
    const published = [{ piece: "teams-guide", live: { date: "2026-11-20T12:00:00.000Z", url: "https://acme.example/teams" }, baseline: [], rechecks: [] }] as unknown as DashboardInput["published"];
    const d = buildDashboard(input([BEFORE, now], { plan, published }));
    const q3 = d.moved.find((item) => item.text === Q.q3.text)!;
    assert.deepEqual(q3.newlyRecommended, ["Crate"]);
    assert.deepEqual(q3.live, [{ title: "Quote tools for small teams", day: "2026-11-20", url: "https://acme.example/teams" }]);
  });
});

describe("questions worth adding", () => {
  const ON_FILE = Object.values(Q).map((question) => ({ text: question.text, intent: question.intent, topic: question.topic }));
  const CONSOLE: SearchConsoleData = {
    property: "sc-domain:acme.example",
    fetchedAt: "2026-12-01T09:00:00.000Z",
    range: { start: "2026-11-01", end: "2026-11-28" },
    totals: { clicks: 9, impressions: 700, ctr: 0.01, position: 9 },
    pages: [],
    queries: [
      { key: "what is the best quote tool for freelancers", clicks: 3, impressions: 120, ctr: 0.025, position: 8.2 },
      // Repeats "How much does a quote tool cost?".
      { key: "how much does a quote tool cost", clicks: 2, impressions: 80, ctr: 0.025, position: 6 },
      // Not question-shaped, and after a login.
      { key: "acme login", clicks: 4, impressions: 500, ctr: 0.008, position: 1 },
      // Too few impressions.
      { key: "which crm for small agencies", clicks: 0, impressions: 5, ctr: 0, position: 30 },
      { key: "how to send quotes faster", clicks: 0, impressions: 40, ctr: 0, position: 12 },
    ],
  };
  const SEARCHES = [
    // Repeats "Best quote tool for small teams?".
    { query: "quote software for small teams", times: 3, questions: [Q.q3.text] },
    { query: "how to send quotes faster", times: 2, questions: [Q.q1.text, Q.q3.text] },
    // Keywords, not a question: proposed to word.
    { query: "quote approval workflow", times: 2, questions: [Q.q1.text] },
    // Once only; names a brand; for one site; names you.
    { query: "free invoice generator", times: 1, questions: [Q.q1.text] },
    { query: "Bolt pricing plans", times: 4, questions: [Q.q4.text] },
    { query: "site:g2.com quote tools", times: 2, questions: [Q.q1.text] },
    { query: "acme review", times: 2, questions: [Q.q2.text] },
  ];
  const RIVALS = [
    { name: "Bolt", aliases: [], named: 10, answers: 12 },
    { name: "Crate", aliases: [], named: 2, answers: 12 },
  ];
  const suggest = (more: Partial<Parameters<typeof suggestQuestions>[0]> = {}) =>
    suggestQuestions({ questions: ON_FILE, searches: SEARCHES, console: CONSOLE, self: BRANDS[0], rivals: RIVALS, brandNames: ["Acme", "Bolt", "Crate"], rejected: [], ...more });

  test("planted searches and Search Console rows give the expected candidates, none repeating a question", () => {
    const out = suggest();
    assert.deepEqual(
      out.map((item) => [item.from, item.key, item.intent, item.impressions]),
      [
        ["searches", "How to send quotes faster?", "problem", 40],
        ["searches", "quote approval workflow", "recommendation", null],
        ["console", "What is the best quote tool for freelancers?", "recommendation", 120],
        ["competitor", "What are the best alternatives to Bolt?", "alternatives", null],
        ["competitor", "Bolt or Acme: which is better?", "comparison", null],
        ["competitor", "What are the best alternatives to Crate?", "alternatives", null],
        ["competitor", "Crate or Acme: which is better?", "comparison", null],
        ["gap", "topic: teams", null, null],
        ["gap", "topic: pricing", null, null],
      ],
    );
    assert.equal(out[0].topic, "choosing");
    assert.match(out[0].evidence, /^Assistants searched “how to send quotes faster” in 2 answers, answering “Which quote tool should I use\?” and “Best quote tool for small teams\?”; no question asks it\.$/);
    assert.match(out[2].evidence, /^Google showed your site for “what is the best quote tool for freelancers” 120 times in 28 days \(position 8\.2\)/);
    assert.equal(out[1].text, null);
    assert.match(out[1].evidence, /It's written as a search: word it as a buyer would ask it\.$/);
    assert.equal(out[4].branded, true);
    assert.equal(out[7].text, null);
    // None repeats a question on file, nor the search Google shows (the search candidate took it).
    assert.ok(!out.some((item) => /small teams|cost/.test(item.key)));
  });

  test("one turned down doesn't return; a paused question still counts as asked; a gap fills when nothing covers an intent", () => {
    const out = suggest({ rejected: ["what are the best alternatives to crate"], questions: [...ON_FILE, { text: "How do I send quotes faster?", intent: "problem", topic: null, paused: true }] });
    assert.ok(!out.some((item) => item.key === "What are the best alternatives to Crate?"));
    assert.ok(!out.some((item) => item.key === "How to send quotes faster?"), "the paused question covers the search");
    // Only one question asked, on recommendations: the other intents are gaps (three at most).
    const lone = suggestQuestions({ questions: [{ text: Q.q1.text, intent: "recommendation", topic: null }], searches: [], console: null, self: BRANDS[0], rivals: [], brandNames: [], rejected: [] });
    assert.deepEqual(lone.map((item) => item.key), ["intent: comparison", "intent: alternatives", "intent: pricing"]);
  });

  test("question shapes and intents, by rule", () => {
    assert.equal(questionShaped("best crm for agencies"), true);
    assert.equal(questionShaped("crm for agencies"), false);
    assert.equal(guessIntent("How much does Bolt cost?"), "pricing");
    assert.equal(guessIntent("Bolt vs Crate"), "comparison");
    assert.equal(guessIntent("What can I use instead of Bolt?"), "alternatives");
  });

  test("the dashboard proposes from the period's searches and Search Console, without changing anything", () => {
    const now = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", grid((q) => ({ named: q === "q1", searches: ["how to send <b>quotes</b> faster"] })));
    const d = buildDashboard(input([now], { search: { now: CONSOLE, before: null }, questionTags: ON_FILE }));
    assert.equal(d.suggest.add[0].key, "How to send <b>quotes</b> faster?");
    assert.equal(d.suggest.add[0].from, "searches");
    // The planted markup is text in both reports.
    const html = dashboardHtml(d);
    assert.ok(html.includes("How to send &lt;b&gt;quotes&lt;/b&gt; faster?"));
    assert.ok(!html.includes("<b>quotes</b>"));
    assert.match(html, /Questions worth adding/);
  });
});

describe("questions worth pausing", () => {
  // Eight weekly checks, 13 October to 1 December: seven weeks from the first to the last.
  const DAYS = ["2026-10-13", "2026-10-20", "2026-10-27", "2026-11-03", "2026-11-10", "2026-11-17", "2026-11-24", "2026-12-01"];
  const weekly = (named: (q: QKey) => boolean, days = DAYS) =>
    days.map((day) => makeCheck(day, `${day}T09:00:00.000Z`, (["q1", "q3", "q4", "q2"] as const).flatMap((q) => [S1, S2].map((s): Spec => ({ q, s, named: named(q) })))));
  // q1 always named, q3 never, q4 named once a check (mixed), q2 branded and always named.
  const CHECKS = weekly((q) => q === "q1" || q === "q2");
  const mixed = CHECKS.map((check) => {
    const answers = check.records.answers;
    const extractions = check.records.extractions.map((extraction) => (extraction.job.startsWith(`${S1}/q-4/`) ? { ...extraction, named: true, mentions: [...extraction.mentions, { name: "Acme", key: "acme", kind: "software" as const, recommended: true, brand: "Acme", role: "self" as const, snippet: "", tone: "neutral" as const, points: [] }] } : extraction));
    return { ...check, records: { ...check.records, answers, extractions } };
  });

  test("always named, on every assistant, for eight weeks: proposed, a quarter at most", () => {
    const d = buildDashboard(input(mixed));
    // Four asked: one at most. q1 comes first.
    assert.deepEqual(d.suggest.pause.map((item) => [item.text, item.state, item.answers, item.checks]), [[Q.q1.text, "always", 16, 8]]);
    assert.equal(d.suggest.pause[0].evidence, "Asked in 8 checks since 13 Oct 2026 on ChatGPT (API) and Perplexity (API): every one of its 16 answers named you.");
    assert.ok(d.suggest.pause[0].perCheckUsd > 0);
  });

  test("never named: proposed while you're named elsewhere, not while a piece aims at it, nor once kept", () => {
    const keep = { corrections: { sites: {}, pages: {} }, notCompetitors: [], notAliases: [], notWrong: [], notQuestions: [], keepAsking: [Q.q1.text, Q.q2.text], notTopics: [], leaveAlone: [] };
    const d = buildDashboard(input(mixed, { decisions: keep }));
    assert.deepEqual(d.suggest.pause.map((item) => [item.text, item.state]), [[Q.q3.text, "never"]]);
    const plan = { pieces: [{ id: "teams", title: "Teams", status: "writing", targetQuestions: [{ id: "q-3", text: Q.q3.text }] }] } as unknown as Plan;
    assert.deepEqual(buildDashboard(input(mixed, { decisions: keep, plan })).suggest.pause, []);
    // Named nowhere at all: nothing is proposed for never.
    const nowhere = weekly(() => false);
    assert.deepEqual(buildDashboard(input(nowhere)).suggest.pause, []);
  });

  test("six weeks isn't eight; a paused question isn't proposed", () => {
    assert.deepEqual(buildDashboard(input(weekly((q) => q === "q1", DAYS.slice(2)))).suggest.pause, []);
    const tags = Object.values(Q).map((question) => ({ text: question.text, paused: question === Q.q1 }));
    assert.ok(!buildDashboard(input(mixed, { questionTags: tags })).suggest.pause.some((item) => item.text === Q.q1.text));
  });
});

describe("the reports", () => {
  test("alerts at the top of the HTML, the summary and the Markdown; what moved under the lines", () => {
    const d = buildDashboard(input([BEFORE, FALL]));
    const html = dashboardHtml(d);
    const top = html.indexOf('class="alerts"');
    assert.ok(top > 0 && top < html.indexOf('class="headline"'), "before the headline");
    assert.match(html, /New since the last check/);
    assert.match(html, /Questions that moved/);
    assert.match(html, /The cause isn&#39;t visible in the answers|The cause isn't visible in the answers/);
    assert.match(summaryHtml(d), /Your visibility fell from 100% to 17%/);
  });
});

describe("tracking.yaml and answerkit.yaml", () => {
  test("not_questions and keep_asking are read, added once and kept with comments", () => {
    const dir = fs.mkdtempSync(path.join(temp, "decisions-"));
    fs.writeFileSync(path.join(dir, "tracking.yaml"), "# mine\nnot_wrong:\n  - x\n");
    assert.equal(rejectQuestion(dir, "intent: pricing"), true);
    assert.equal(rejectQuestion(dir, "Intent: pricing"), false);
    assert.equal(keepAsking(dir, "Which quote tool should I use?"), true);
    const text = fs.readFileSync(path.join(dir, "tracking.yaml"), "utf8");
    assert.match(text, /^# mine/);
    const parsed = loadTracking(dir).value;
    assert.deepEqual([parsed.notQuestions, parsed.keepAsking, parsed.notWrong], [["intent: pricing"], ["Which quote tool should I use?"], ["x"]]);
    assert.deepEqual(parseTracking("keep_asking: nope\n").issues.map((issue) => issue.level), ["problem"]);
  });

  test("alerts: on by default; false or off turns them off", () => {
    assert.equal(parseSettings("format: 1\n").value.alerts, true);
    assert.equal(parseSettings("format: 1\nalerts: false\n").value.alerts, false);
    assert.equal(parseSettings("format: 1\nalerts: off\n").value.alerts, false);
    assert.ok(parseSettings("format: 1\nalerts: maybe\n").issues.some((issue) => issue.level === "problem"));
  });
});

/* ---------- The daily run: alerts in its log, and a daily pace ---------- */

const QUESTIONS = ["Which bookkeeping service suits a small online shop?", "Who keeps the books for ecommerce stores?"];

/** A workspace for Acme Books: two questions, one assistant, three answers each, no writing days. */
function workspace(name: string, change: (settings: string) => string = (text) => text) {
  const dir = path.join(temp, name);
  initWorkspace(dir, { site: "https://acme.example" });
  const edit = (file: string, apply: (text: string) => string) => fs.writeFileSync(path.join(dir, file), apply(fs.readFileSync(path.join(dir, file), "utf8")));
  edit("profile.yaml", (text) => text.replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^languages: \[\]$/m, "languages: [en]"));
  edit("questions.yaml", (text) => text.replace(/^questions: \[\]$/m, `questions:\n${QUESTIONS.map((question) => `  - text: "${question}"\n    intent: recommendation`).join("\n")}`));
  edit("answerkit.yaml", (text) =>
    change(
      `${text
        .replace(/^answers_per_question: 2$/m, "answers_per_question: 3")
        .replace(/^assistants:\n(?:  - .*\n)+/m, "assistants:\n  - openai-luna-web\n")
        .replace("write: [monday, thursday]", "write: []")}\nkeywords:\n  research: false\n`,
    ),
  );
  return dir;
}

/** Assistants that name Acme Books, or don't. */
function assistants(naming: boolean) {
  const ask: Asker = async (surface) => ({
    model: surface.model,
    text: naming ? "Acme Books or Bolt Ledger." : "Bolt Ledger is the usual choice.",
    citations: [{ url: "https://bolt.example/pricing", domain: "bolt.example", title: "Bolt pricing" }],
    usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, reasoningTokens: 0 },
    searchCalls: 1,
    costUsd: 0.02,
    costSource: "estimate",
    latencyMs: 1,
    raw: {},
  });
  const extract: Extractor = async () => ({
    costUsd: 0.001,
    mentions: [...(naming ? [{ name: "Acme Books", kind: "software" as const, recommended: true, snippet: "" }] : []), { name: "Bolt Ledger", kind: "software" as const, recommended: true, snippet: "" }],
  });
  return { ask, extract, writer: null, envFile: null };
}

const lastRun = (dir: string) => parseLog(fs.readFileSync(path.join(dir, FILES.log), "utf8")).value.filter((entry) => entry.command === "run").at(-1)!;

describe("the daily run", () => {
  test("a clear fall is in the run's report and log.jsonl; with alerts: false it isn't", async () => {
    for (const off of [false, true]) {
      const dir = workspace(`alerts-${off ? "off" : "on"}`, (text) => (off ? `${text}alerts: false\n` : text));
      // Monday 2 November: named in 6 of 6. Monday 7 December: in none.
      await runScheduled(dir, { ...assistants(true), now: new Date("2026-11-02T07:00:00") });
      const report = await runScheduled(dir, { ...assistants(false), now: new Date("2026-12-07T07:00:00") });
      assert.equal(report.steps.find((step) => step.job === "check")?.outcome, "done");
      const logged = lastRun(dir);
      if (off) {
        assert.deepEqual(report.alerts, []);
        assert.equal(logged.alerts, undefined);
      } else {
        assert.deepEqual(report.alerts.map((alert) => alert.title), ["Your visibility fell from 100% to 0%"]);
        assert.deepEqual((logged.alerts as { title: string }[]).map((alert) => alert.title), ["Your visibility fell from 100% to 0%"]);
        // And at the top of the report the run wrote.
        const markdown = fs.readFileSync(path.join(dir, "reports", "2026-12-07.md"), "utf8");
        assert.ok(markdown.indexOf("## New since the last check") < markdown.indexOf("## Summary"));
        const view = await loadView(new FileCheckStore(dir), "2026-12-07", new Date("2026-12-07T08:00:00"));
        assert.match(reportMarkdown(view!), /Your visibility fell from 100% to 0%/);
      }
    }
  });

  test("tracking daily: a check each day, not one every four", async () => {
    const dir = workspace("daily", (text) => text.replace("track: [monday]", "track: daily"));
    for (const day of ["2026-12-07T07:00:00", "2026-12-08T07:00:00", "2026-12-09T07:00:00"]) await runScheduled(dir, { ...assistants(true), now: new Date(day) });
    assert.deepEqual(await new FileCheckStore(dir).listChecks(), ["2026-12-07", "2026-12-08", "2026-12-09"]);
    // A second run the same day starts nothing.
    await runScheduled(dir, { ...assistants(true), now: new Date("2026-12-09T15:00:00") });
    assert.equal((await new FileCheckStore(dir).listChecks()).length, 3);
  });

  test("the gap between tracking days", () => {
    assert.equal(trackingGap(["monday"]), 7);
    assert.equal(trackingGap(["monday", "thursday"]), 3);
    assert.equal(trackingGap(WEEKDAYS), 1);
    assert.equal(trackingGap(["rechecks"]), 7);
  });

  test("a daily pace is priced a month ahead, against the cap", async () => {
    const dir = workspace("pace");
    const loaded = loadWorkspace(dir);
    // Two questions, one assistant, three answers: six a check, at list prices.
    const weekly = quotePace(loaded, []);
    const daily = quotePace(loaded, [], WEEKDAYS);
    assert.deepEqual(weekly.days, ["monday"]);
    assert.equal(weekly.perCheck.answers, 6);
    assert.equal(weekly.perCheck.measured, false);
    assert.equal(daily.checksPerMonth, 7 * CHECKS_A_MONTH_PER_DAY);
    assert.ok(Math.abs(daily.perMonth.typicalUsd - 7 * weekly.perMonth.typicalUsd) < 1e-9);
    assert.equal(daily.capUsd, 10);
    assert.equal(daily.checksWithinCap, Math.floor(10 / weekly.perCheck.typicalUsd));
    assert.equal(daily.fits, daily.perMonth.typicalUsd <= 10);
    // What earlier answers cost is used once there are some: 2 cents an answer here.
    await runScheduled(dir, { ...assistants(true), now: new Date("2026-12-07T07:00:00") });
    const store = new FileCheckStore(dir);
    const measured = quotePace(loaded, [await store.records("2026-12-07")]);
    assert.equal(measured.perCheck.measured, true);
    assert.ok(Math.abs(measured.perCheck.typicalUsd - 6 * 0.021) < 1e-9, String(measured.perCheck.typicalUsd));
  });
});
