// A question keeps its identity through a rewording, may be asked from a
// country of its own, and is only ever compared with itself.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { countryOf, googleLocationCode, placeName } from "../src/locations.ts";
import { buildProof } from "../src/proof/proof.ts";
import { recheckStatus } from "../src/publishing/publish.ts";
import { askedFrom, SURFACES } from "../src/surfaces.ts";
import { answerRows, buildDashboard, type DashboardCheck, type DashboardInput } from "../src/tracking/dashboard.ts";
import { dashboardHtml } from "../src/tracking/dashboard-html.ts";
import { dashboardCsv, measuresCsv } from "../src/tracking/exports.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { nameKey, READING, type TrackedBrand } from "../src/tracking/mentions.ts";
import { addQuestion, pauseQuestion, resumeQuestion, rewordQuestion } from "../src/tracking/proposals.ts";
import { reportMarkdown } from "../src/tracking/render.ts";
import { buildReport, compareChecks } from "../src/tracking/report.ts";
import { changedSince, createRun, mergeRun, planFromWorkspace, processCheck } from "../src/tracking/run.ts";
import type { AnswerRecord, CheckQuestion, CheckRun, ExtractionRecord } from "../src/tracking/store.ts";
import { loadView, type ReportView } from "../src/tracking/view.ts";
import { parseQuestions } from "../src/workspace/formats.ts";
import { loadWorkspace } from "../src/workspace/load.ts";
import { questionId, questionIdOf, seriesKey } from "../src/workspace/question-id.ts";
import { questionsYaml, writeQuestions } from "../src/workspace/write.ts";

const OLD = "Which bookkeeping app is best for a shop?";
const NEW = "What is the best bookkeeping software for online shops?";
const OTHER = "How much does bookkeeping cost a month?";
const DE = { country: "DE", region: null, city: null, language: null };
const FR = { country: "FR", region: null, city: null, language: null };
const WEB = "openai-luna-web";
const GEMINI = "or-gemini-web";
const BRANDS: TrackedBrand[] = [{ name: "Acme", aliases: [], domains: ["acme.example"], role: "self" }, { name: "Bolt", aliases: [], domains: [], role: "competitor" }];
const question = (text: string, more: Partial<CheckQuestion> = {}): CheckQuestion => ({ id: questionId(text), text, intent: "recommendation", language: "en", ...more });

const dirs: string[] = [];
function workspace(questions: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-questions-"));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, "questions.yaml"), questions);
  fs.writeFileSync(path.join(dir, "profile.yaml"), "name: Acme\nsite: https://acme.example\nlanguages: [en, de]\n");
  fs.writeFileSync(path.join(dir, "answerkit.yaml"), `format: 1\nassistants: [${WEB}]\n`);
  return dir;
}
after(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const inFile = (dir: string) => loadWorkspace(dir).questions;

/** A check with, for each question, how many of its answers name Acme. */
function check(day: string, asked: { q: CheckQuestion; named: number; of: number; s?: string }[], more: Partial<CheckRun> = {}): DashboardCheck {
  const at = `${day}T09:00:00.000Z`;
  const questions = [...new Map(asked.map(({ q }) => [q.id, q])).values()];
  const run: CheckRun = { format: 1, id: day, label: day, createdAt: at, finishedAt: at, status: "done", notes: null, extractModel: "m", brands: BRANDS, questions, plan: [], ...more };
  const answers: AnswerRecord[] = [];
  const extractions: ExtractionRecord[] = [];
  for (const { q, named, of, s = WEB } of asked) {
    for (let attempt = 1; attempt <= of; attempt++) {
      const job = `${s}/${q.id}/${attempt}`;
      const name = attempt <= named ? "Acme" : "Bolt";
      answers.push({ call: `a-${job}`, job, question: q.id, surface: s, attempt, at, model: s, text: `${name}.`, citations: [], usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 }, searchCalls: 0, costUsd: 0, costSource: "estimate", latencyMs: 1 });
      extractions.push({ call: `x-${job}`, job, at, model: "m", costUsd: 0, reading: READING, named: name === "Acme", position: name === "Acme" ? 1 : null, found: [], mentions: [{ name, key: nameKey(name), kind: "software", recommended: true, brand: name, role: name === "Acme" ? "self" : "competitor", snippet: "" }] });
    }
  }
  return { run, records: { calls: [], answers, extractions, failures: [], damaged: 0 }, statements: null };
}
const input = (checks: DashboardCheck[], more: Partial<DashboardInput> = {}): DashboardInput => ({ id: checks.at(-1)!.run.id, checks, now: new Date("2026-12-28T10:00:00.000Z"), ...more });
async function stored(dir: string, checks: DashboardCheck[]) {
  const store = new FileCheckStore(dir);
  for (const { run, records } of checks) {
    await store.saveCheck(run);
    for (const answer of records.answers) await store.addAnswer(run.id, answer);
    for (const extraction of records.extractions) await store.addExtraction(run.id, extraction);
  }
  return store;
}

describe("a question's id", () => {
  test("comes from its first wording, as it always has", () => {
    assert.equal(questionId("  Which TOOL \n is best? "), questionId("which tool is best?"));
    assert.equal(questionId("which tool is best?"), "q-96acd195");
    assert.equal(questionIdOf({ text: OLD }), questionId(OLD));
    assert.equal(questionIdOf({ text: NEW, was: [OLD] }), questionId(OLD), "a rewording noted by hand");
    assert.equal(questionIdOf({ text: NEW, was: [OLD], id: "q-kept" }), "q-kept");
    assert.notEqual(questionId(OLD, DE), questionId(OLD));
    assert.notEqual(questionId(OLD, DE), questionId(OLD, FR));
  });

  test("rewording keeps it, with the earlier wording and everything else the file has", () => {
    const dir = workspace(`# Ours\nquestions:\n  - text: "${OLD}" # the main one\n    intent: comparison\n    topic: apps\n    tags: [shops]\n  - text: "${OTHER}"\n`);
    assert.equal(fs.readFileSync(path.join(dir, "questions.yaml"), "utf8").includes("id:"), false);
    assert.equal(rewordQuestion(dir, OLD, NEW), true);
    const text = fs.readFileSync(path.join(dir, "questions.yaml"), "utf8");
    assert.match(text, /^# Ours/);
    const [first, second] = inFile(dir);
    assert.deepEqual([first.text, first.id, first.was, first.intent, first.topic, first.tags], [NEW, questionId(OLD), [OLD], "comparison", "apps", ["shops"]]);
    assert.equal(second.id, undefined);
    assert.deepEqual(loadWorkspace(dir).reports.find((report) => report.file === "questions.yaml")!.issues, []);
    // The next check asks the new words under the same id.
    assert.deepEqual(planFromWorkspace(loadWorkspace(dir)).questions.map((item) => [item.id, item.text]), [[questionId(OLD), NEW], [questionId(OTHER), OTHER]]);
    // Again, found by its id; and back to the first words.
    assert.equal(rewordQuestion(dir, questionId(OLD), "Best bookkeeping app for shops?"), true);
    assert.deepEqual(inFile(dir)[0].was, [OLD, NEW]);
    assert.equal(rewordQuestion(dir, questionId(OLD), OLD), true);
    assert.deepEqual([inFile(dir)[0].id, inFile(dir)[0].was], [questionId(OLD), [NEW, "Best bookkeeping app for shops?"]]);
    assert.equal(rewordQuestion(dir, OLD, OLD), false);
    assert.throws(() => rewordQuestion(dir, OLD, OTHER), /already in questions\.yaml/);
    // Written out whole, nothing is lost.
    const questions = inFile(dir);
    writeQuestions(dir, questions);
    assert.deepEqual(inFile(dir), questions);
  });

  test("capitals and spacing aren't a new wording", () => {
    const dir = workspace(`questions:\n  - text: "${OLD}"\n`);
    assert.equal(rewordQuestion(dir, OLD, OLD.toUpperCase()), true);
    assert.deepEqual([inFile(dir)[0].id, inFile(dir)[0].was], [undefined, undefined]);
    assert.equal(questionIdOf(inFile(dir)[0]), questionId(OLD));
  });

  test("two questions never share one, even when one has the other's first words", () => {
    const { value, issues } = parseQuestions(`questions:\n  - text: "${OLD}"\n  - text: "${NEW}"\n    was: ["${OLD}"]\n`);
    assert.deepEqual(issues, []);
    assert.equal(questionIdOf(value[1]), questionId(OLD));
    assert.notEqual(questionIdOf(value[0]), questionId(OLD));
    assert.deepEqual(parseQuestions(questionsYaml(value)).value.map(questionIdOf), value.map(questionIdOf));
    assert.ok(parseQuestions(`questions:\n  - { text: "${OLD}", id: a }\n  - { text: "${NEW}", id: a }\n`).issues.some((issue) => /another question's id/.test(issue.message)));
    assert.ok(parseQuestions(`questions:\n  - { text: "${OLD}", id: "a/b" }\n`).issues.some((issue) => issue.level === "problem"));
  });

  test("a check asks one wording: a question reworded while it's open waits for the next, unless it has no answer yet", () => {
    const run = createRun({ id: "2026-12-01", brands: BRANDS, questions: [question(OLD)], plan: [{ surface: WEB, attempts: 1, questions: [questionId(OLD)] }] });
    const planned = { questions: [question(NEW, { id: questionId(OLD) })], plan: run.plan, brands: BRANDS };
    const answered = check("2026-12-01", [{ q: question(OLD), named: 1, of: 1 }]).records;
    const kept = mergeRun(run, planned, answered);
    assert.deepEqual(kept.questions.map((item) => item.text), [OLD]);
    assert.deepEqual(changedSince(kept, planned).map((item) => item.text), [NEW]);
    const swapped = mergeRun(run, planned, { answers: [] });
    assert.deepEqual(swapped.questions.map((item) => item.text), [NEW]);
    assert.deepEqual(changedSince(swapped, planned), []);
  });
});

describe("a reworded question in the reports", () => {
  const reworded = question(NEW, { id: questionId(OLD) });
  // Named in all 8 before and none after: pooled or paired, it would be a clear fall.
  const checks = [
    check("2026-11-10", [{ q: question(OLD), named: 8, of: 8 }, { q: question(OTHER), named: 4, of: 8 }]),
    check("2026-11-20", [{ q: question(OLD), named: 8, of: 8 }, { q: question(OTHER), named: 4, of: 8 }]),
    check("2026-12-20", [{ q: reworded, named: 0, of: 8 }, { q: question(OTHER), named: 4, of: 8 }]),
  ];

  test("is never compared with its earlier wording, while the rest is", () => {
    const d = buildDashboard(input(checks));
    assert.deepEqual(d.period.like, { pairs: 1, now: 8, before: 16 });
    assert.equal(d.figures[0].before, "50%");
    assert.equal(d.figures[0].nowLike, "50%");
    assert.equal(d.questions[0].before, null);
    assert.deepEqual(d.questions[1].before, { n: 8, of: 16 });
    assert.deepEqual([d.moved, d.alerts], [[], []]);
    // Had it kept its words, the fall would be there to see: the test can tell.
    const same = buildDashboard(input([checks[0], checks[1], check("2026-12-20", [{ q: question(OLD), named: 0, of: 8 }, { q: question(OTHER), named: 4, of: 8 }])]));
    assert.equal(same.moved.length, 1);
  });

  test("keeps its history, both wordings in it and the change marked, in each format", () => {
    const d = buildDashboard(input(checks));
    assert.deepEqual(d.questions[0].history, {
      wordings: [
        { text: OLD, place: null, first: "2026-11-10", last: "2026-11-20", checks: 2, you: { n: 16, of: 16 } },
        { text: NEW, place: null, first: "2026-12-20", last: "2026-12-20", checks: 1, you: { n: 0, of: 8 } },
      ],
      changes: [{ day: "2026-12-20", what: "wording", from: OLD, to: NEW }],
    });
    assert.equal(d.questions[1].history, null);
    const html = dashboardHtml(d, null);
    assert.ok(html.includes("Asked differently before") && html.includes(`Changed 20 Dec 2026, from “${OLD}”.`));
    const report = buildReport(checks[2].run, checks[2].records);
    const markdown = reportMarkdown({ report, comparison: compareChecks(checks[2], checks[1]), trend: [], spend: { answers: 0, extraction: 0, unrecorded: 0, total: 0 }, statements: null, statementIssues: [], search: null, damaged: 0, generatedAt: d.generatedAt, dashboard: d } as ReportView);
    assert.ok(markdown.includes("## Questions asked differently since") && markdown.includes(`| ${OLD} | 2026-11-10 to 2026-11-20 | 2 | 16 of 16 | earlier |`));
    assert.ok(markdown.includes(`| ${NEW} | 0 of 8 | asked differently |`));
    assert.ok(markdown.includes("1 question asked in other words, or from another country, than before is left out of both."));
  });

  test("in one period, each wording has its own row and the question counts once", () => {
    const d = buildDashboard(input(checks, { days: 90, questionTags: [{ id: questionId(OLD), text: NEW, topic: "apps" }, { id: questionId(OTHER), text: OTHER }] }));
    assert.deepEqual(d.questions.map((item) => [item.text, item.earlier, item.you]), [[NEW, false, { n: 0, of: 8 }], [OLD, true, { n: 16, of: 16 }], [OTHER, false, { n: 12, of: 24 }]]);
    assert.equal(d.totals.questions, 2);
    assert.deepEqual(d.topics, [{ name: "apps", questions: 1, you: { n: 16, of: 24 } }], "its topic covers its earlier words too");
    assert.equal(d.grid.rows.reduce((sum, row) => sum + row.all.of, 0), d.grid.all.of);
    const csv = dashboardCsv(d, answerRows(input(checks, { days: 90 })));
    assert.equal(csv.questions.split(questionId(OLD)).length - 1, 2);
    assert.equal(csv.answers.split(`,${questionId(OLD)},`).length - 1, 24);
  });

  test("check against check: left out of both sides, and said; nothing left is no comparison", () => {
    const moved = compareChecks(checks[2], checks[1])!;
    assert.deepEqual([moved.overall.before, moved.overall.now], [{ named: 4, answers: 8 }, { named: 4, answers: 8 }]);
    assert.deepEqual(moved.changed, [{ id: questionId(OLD), text: NEW, before: OLD }]);
    assert.equal(compareChecks(check("2026-12-20", [{ q: reworded, named: 0, of: 8 }]), check("2026-11-20", [{ q: question(OLD), named: 8, of: 8 }])), null);
    assert.equal("changed" in compareChecks(checks[1], checks[0])!, false);
  });

  test("a re-check and the proof don't read a rewording as a change", async () => {
    const dir = workspace(`questions:\n  - text: "${OLD}"\n  - text: "${OTHER}"\n`);
    await stored(dir, [checks[0], checks[2]]);
    const piece = path.join(dir, "content", "a");
    fs.mkdirSync(piece, { recursive: true });
    fs.writeFileSync(
      path.join(piece, "publish.json"),
      JSON.stringify({
        piece: "a", publishDate: "2026-11-15", targets: {}, live: { url: "https://acme.example/a", date: "2026-11-15", indexnow: null },
        baseline: [OLD, OTHER].map((text) => ({ question: text, questionId: questionId(text), named: text === OLD ? 8 : 4, total: 8, check: "2026-11-10" })),
        rechecks: [{ weeks: 2, due: "2026-11-29", check: null, results: null }],
      }),
    );
    const [status] = await recheckStatus(dir, new Date("2026-12-28T10:00:00.000Z"));
    assert.deepEqual([status.state, status.after, status.changed], ["done", [{ question: OTHER, named: 4, total: 8 }], [OLD]]);
    const proof = await buildProof(dir, new Date("2026-12-28T10:00:00.000Z"));
    assert.equal(proof.published[0].verdict, "no clear change");
    assert.deepEqual([proof.baseline!.overall, proof.latest!.overall], [{ named: 4, answers: 8 }, { named: 4, answers: 8 }]);
    assert.ok(proof.didntWork.some((line) => line.startsWith("1 question was reworded or moved to another country since the baseline")));
    assert.ok(!proof.didntWork.some((line) => line.includes("named less often")));
  });
});

describe("a country per question", () => {
  test("questions.yaml: checked, kept, and the same words in two countries are two questions", () => {
    const { value, issues } = parseQuestions(`questions:\n  - text: "${OLD}"\n  - text: "${OLD}"\n    market: { country: de, city: Berlin }\n  - text: "${OLD}"\n    market: { country: FR }\n`);
    assert.deepEqual(issues, []);
    assert.deepEqual(value[1].market, { country: "DE", region: null, city: "Berlin", language: null });
    assert.equal(new Set(value.map(questionIdOf)).size, 3);
    assert.deepEqual(parseQuestions(questionsYaml(value)).value, value);
    assert.ok(parseQuestions(`questions:\n  - text: "${OLD}"\n    market: { country: Germany }\n`).issues.some((issue) => issue.level === "problem" && /question 1: market: .*two-letter/.test(issue.message)));
    assert.ok(parseQuestions(`questions:\n  - { text: "${OLD}", market: { country: DE } }\n  - { text: "${OLD}", market: { country: DE } }\n`).issues.some((issue) => /repeat/.test(issue.message)));
  });

  test("added, paused, resumed and reworded one country at a time", () => {
    const dir = workspace(`questions:\n  - text: "${OLD}"\n`);
    addQuestion(dir, { text: OLD, country: "de", language: "en" });
    assert.throws(() => addQuestion(dir, { text: OLD, country: "DE" }), /already in questions\.yaml for Germany/);
    assert.throws(() => addQuestion(dir, { text: OLD, country: "Germany" }), /two-letter/);
    const id = questionId(OLD, DE);
    assert.equal(pauseQuestion(dir, id), true);
    assert.deepEqual(inFile(dir).map((item) => item.paused), [false, true]);
    assert.equal(resumeQuestion(dir, id), true);
    // An id from a check stored elsewhere: the words find it.
    assert.equal(pauseQuestion(dir, OLD, "00000000-0000-4000-8000-000000000002"), true);
    assert.deepEqual(inFile(dir).map((item) => item.paused), [true, false]);
    assert.equal(resumeQuestion(dir, OLD), true);
    assert.throws(() => rewordQuestion(dir, "Never asked by anyone?", NEW), /isn't in questions\.yaml/);
    assert.equal(rewordQuestion(dir, id, NEW), true);
    assert.deepEqual(inFile(dir).map((item) => [item.text, item.market?.country, questionIdOf(item)]), [[OLD, undefined, questionId(OLD)], [NEW, "DE", id]]);
  });

  test("Google's codes are its own, and a location's name gives its country", () => {
    assert.deepEqual(["US", "gb", "DE", "HK", "CU"].map(googleLocationCode), [2840, 2826, 2276, 2344, null]);
    assert.deepEqual(["United States", "London,England,United Kingdom", "Turkiye", "The Bahamas", "Atlantis", null].map(countryOf), ["US", "GB", "TR", "BS", null, null]);
    assert.equal(placeName({ country: "DE", region: "Berlin", city: "Berlin" }), "Berlin, Germany");
  });

  test("where each assistant is asked from, and what becomes of the country", () => {
    const locale = { location: "United States", language: "en" };
    const from = (key: string, own: typeof DE | null, market: typeof DE | null = null) => askedFrom(SURFACES[key], { locale, own, market });
    assert.deepEqual([WEB, "or-perplexity-sonar", "or-claude-web", "or-grok-web", "google-ai-mode"].map((key) => from(key, DE).use), Array(5).fill("taken"));
    assert.deepEqual([GEMINI, "openai-luna-memory"].map((key) => from(key, DE).use), ["none", "none"]);
    assert.deepEqual(from("google-ai-overview", { ...DE, language: "de-at" } as never).locale, { location: "Germany", language: "de", code: 2276 });
    // No country, or only the workspace's: Google is asked as every check has asked it.
    assert.deepEqual(from("google-ai-overview", null), { market: null, locale, use: null });
    assert.deepEqual(from("google-ai-overview", null, DE), { market: null, locale, use: "ignored" });
    assert.equal(from("google-ai-overview", null, { ...DE, country: "US" }).use, "taken");
    assert.equal(from("google-ai-overview", { ...DE, country: "CU" }).use, "ignored", "Google has no such location");
    assert.equal(from(WEB, FR, DE).market!.country, "FR", "the question's own comes first");
  });

  describe("in a check, through every provider", () => {
    const original = globalThis.fetch;
    const names = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
    const keys = names.map((name) => process.env[name]);
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    let echoes = true;
    const responses = fileURLToPath(new URL("./fixtures/responses/", import.meta.url));
    before(() => {
      for (const name of names) process.env[name] = "test";
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const address = String(url);
        const task = Array.isArray(body) ? body[0] : body;
        sent.push({ url: address, body: task });
        let reply: Record<string, unknown>;
        if (address.includes("dataforseo")) reply = { status_code: 20000, tasks: [{ status_code: 20000, cost: 0.004, result: [{ location_code: echoes ? (task.location_code ?? 2840) : 2840, items: [{ type: "ai_overview", markdown: "Acme." }] }] }] };
        else {
          reply = JSON.parse(fs.readFileSync(path.join(responses, address.includes("openai.com") ? "openai-ask-web.json" : "openrouter-ask.json"), "utf8"));
          if (address.includes("openai.com")) reply.tools = echoes ? body.tools : [{ type: "web_search", user_location: { type: "approximate", country: "US" } }];
        }
        return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch;
    });
    after(() => {
      globalThis.fetch = original;
      names.forEach((name, index) => (keys[index] === undefined ? delete process.env[name] : (process.env[name] = keys[index])));
    });

    const surfaces = [WEB, "or-perplexity-sonar", "or-claude-web", GEMINI, "google-ai-overview"];
    async function ran(day: string) {
      const store = new FileCheckStore(workspace("questions: []\n"));
      const questions = [question(OTHER), question(OLD, { id: questionId(OLD, DE), market: DE, language: "de" })];
      const run = createRun({ id: day, brands: BRANDS, questions, plan: surfaces.map((surface) => ({ surface, attempts: 1, questions: questions.map((item) => item.id) })), locale: { location: "United States", language: "en" }, now: new Date(`${day}T09:00:00.000Z`) });
      await store.saveCheck(run);
      sent.length = 0;
      await processCheck(store, run.id, { budgetUsd: 5, concurrency: 1, extract: async () => ({ costUsd: 0, mentions: [] }) });
      return { store, run, answers: (await store.records(run.id)).answers };
    }

    test("it's asked from its country on each assistant that takes one, and each answer says so", async () => {
      echoes = true;
      const { answers } = await ran("2026-12-01");
      assert.equal(answers.length, 10);
      const own = Object.fromEntries(answers.filter((answer) => answer.question === questionId(OLD, DE)).map((answer) => [answer.surface, [answer.marketUse, answer.market?.country ?? null]]));
      assert.deepEqual(own, { [WEB]: ["taken", "DE"], "or-perplexity-sonar": ["taken", "DE"], "or-claude-web": ["taken", "DE"], [GEMINI]: ["none", null], "google-ai-overview": ["taken", "DE"] });
      // The other question, with no country, is sent as it always was.
      assert.ok(answers.filter((answer) => answer.question === questionId(OTHER)).every((answer) => !("marketUse" in answer) && !("market" in answer)));
      const located = sent.filter(({ body }) => JSON.stringify(body).includes('"country":"DE"'));
      assert.equal(located.length, 3);
      assert.ok(located.every(({ body }) => JSON.stringify(body).includes(OLD)));
      const google = sent.filter(({ url }) => url.includes("dataforseo")).map(({ body }) => [body.keyword, body.location_code, body.location_name, body.language_code]);
      assert.deepEqual(google, [[OTHER, undefined, "United States", "en"], [OLD, 2276, undefined, "de"]]);
    });

    test("a reply that shows another country says it was ignored", async () => {
      echoes = false;
      const { store, run, answers } = await ran("2026-12-02");
      const use = Object.fromEntries(answers.filter((answer) => answer.question === questionId(OLD, DE)).map((answer) => [answer.surface, answer.marketUse]));
      assert.equal(use[WEB], "ignored");
      assert.equal(use["google-ai-overview"], "ignored");
      assert.equal(answers.some((answer) => answer.surface === WEB && answer.market), false);
      const d = (await loadView(store, run.id, new Date("2026-12-02T10:00:00.000Z"), { mode: "search" }))!.dashboard;
      const html = dashboardHtml(d, null);
      assert.ok(html.includes("Asked from Germany.") && html.includes("Meant to be asked from Germany, but this assistant answered from elsewhere.") && html.includes("Meant to be asked from Germany; this assistant has no country setting."));
    });
  });
});

describe("reports by country and language", () => {
  const de = question(OLD, { id: questionId(OLD, DE), market: DE, language: "de" });
  const fr = question(OLD, { id: questionId(OLD, FR), market: FR, language: "fr" });
  const plain = question(OLD);
  const checks = [
    check("2026-11-20", [{ q: de, named: 8, of: 8 }, { q: plain, named: 2, of: 8 }]),
    check("2026-12-20", [{ q: fr, named: 0, of: 8 }, { q: de, named: 6, of: 8 }, { q: de, named: 1, of: 2, s: GEMINI }, { q: plain, named: 2, of: 8 }]),
  ];

  test("the same words in two countries are never paired", () => {
    const d = buildDashboard(input(checks));
    assert.equal(d.period.like!.pairs, 2);
    const by = (place: string | null) => d.questions.find((item) => item.place === place)!;
    assert.equal(by("France").before, null);
    assert.deepEqual([by("Germany").before, by(null).before], [{ n: 8, of: 8 }, { n: 2, of: 8 }]);
    assert.equal(d.totals.questions, 3);
    assert.deepEqual(d.todo.filter((item) => item.target.kind === "question").map((item) => item.title.split("”")[1]), [", asked from France", "", ", asked from Germany"]);
    // The whole workspace moving country is the same: nothing to compare.
    const moved = [check("2026-11-20", [{ q: plain, named: 8, of: 8 }], { market: DE }), check("2026-12-20", [{ q: plain, named: 0, of: 8 }], { market: FR })];
    const after = buildDashboard(input(moved));
    assert.equal(after.period.like, null);
    assert.deepEqual(after.questions[0].history!.changes, [{ day: "2026-12-20", what: "country", from: "Germany", to: "France" }]);
    assert.equal(compareChecks(moved[1], moved[0]), null);
    // Google asked from another place is another series too.
    const google = [check("2026-11-20", [{ q: plain, named: 8, of: 8, s: "google-ai-mode" }]), check("2026-12-20", [{ q: plain, named: 0, of: 8, s: "google-ai-mode" }], { locale: { location: "Germany", language: "de" } })];
    assert.equal(buildDashboard(input(google)).period.like, null);
    assert.notEqual(buildDashboard(input([google[0], check("2026-12-20", [{ q: plain, named: 0, of: 8, s: "google-ai-mode" }], { locale: { location: "United States", language: "en" } })])).period.like, null, "the default, written out, is the same place");
  });

  test("broken down by each, worked by hand, the same in every format", () => {
    const d = buildDashboard(input(checks));
    assert.deepEqual(d.countries.map((row) => [row.key, row.name, row.questions, row.visibility, row.before, row.notTaken]), [
      ["DE", "Germany", 1, { n: 7, of: 10 }, { n: 8, of: 8 }, 10],
      ["FR", "France", 1, { n: 0, of: 8 }, null, 8],
      ["", "Not set", 1, { n: 2, of: 8 }, { n: 2, of: 8 }, 0],
    ]);
    assert.deepEqual(d.languages.map((row) => [row.name, row.visibility.n, row.visibility.of]), [["German", 7, 10], ["English", 2, 8], ["French", 0, 8]]);
    assert.ok(measuresCsv(d).includes("countries,Germany,API with search,70%,7,10,100%"));
    const html = dashboardHtml(d, null);
    assert.match(html, /By country[^]*<b>Germany<\/b><\/td><td><b>70%<\/b>/);
    const view = { report: buildReport(checks[1].run, checks[1].records), comparison: null, trend: [], spend: { answers: 0, extraction: 0, unrecorded: 0, total: 0 }, statements: null, statementIssues: [], search: null, damaged: 0, generatedAt: d.generatedAt, dashboard: d } as ReportView;
    assert.match(reportMarkdown(view), /### By country[^]*\| Germany \| 70% \| named in 7 of 10 answers/);
    assert.deepEqual([buildDashboard(input([check("2026-12-20", [{ q: plain, named: 1, of: 2 }])])).countries, buildDashboard(input([check("2026-12-20", [{ q: plain, named: 1, of: 2 }])])).languages], [[], []], "one of each: nothing to break down");
  });

  test("filtered by each", () => {
    const only = (more: Partial<DashboardInput>) => buildDashboard(input(checks, more));
    assert.deepEqual(only({ country: "de" }).figures[0].tally, { n: 7, of: 10 });
    assert.deepEqual(only({ country: "FR" }).figures[0].tally, { n: 0, of: 8 });
    assert.deepEqual(only({ language: "en" }).figures[0].tally, { n: 2, of: 8 });
    assert.ok(only({ country: "de" }).method.notes.some((note) => note === "Only questions asked from Germany."));
    assert.equal(answerRows(input(checks, { country: "DE" })).length, 10);
    assert.deepEqual(answerRows(input(checks, { country: "DE", assistant: GEMINI })).map((row) => [row.country, row.language]), [["DE", "de"], ["DE", "de"]]);
  });

  test("a series is the words and the place", () => {
    assert.equal(seriesKey({ text: " Best  Tool? " }), "best tool?");
    assert.equal(seriesKey({ text: "Best tool?", market: DE }, FR), "best tool? @de");
    assert.equal(seriesKey({ text: "Best tool?" }, { ...FR, city: "Paris" }), "best tool? @fr//paris");
  });
});
