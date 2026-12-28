import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { buildReport, compareReports, loadTrend, rateChange, trendPoint } from "../src/tracking/report.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { loadView } from "../src/tracking/view.ts";
import { reportHtml, reportMarkdown } from "../src/tracking/render.ts";
import { matchBrand, nameKey, textNames, uniqueMentions } from "../src/tracking/mentions.ts";
import type { CheckRecords, CheckRun } from "../src/tracking/store.ts";
import { gapsFromReport } from "../src/planning/gaps.ts";

const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));

describe("the report maths match the Growth Avenue portal", () => {
  // Synthetic answers whose expected numbers were computed by the portal's
  // own report code: brand named by alias, named by text only, the same
  // brand twice in one answer, uneven attempts, unparsed and failed answers,
  // your site and its subdomains cited, and ties on the leaderboard. Both
  // count a brand named by an alias, or found by text alone, on the brand's
  // own line (the portal's numbers were recomputed after that fix).
  test("the same answers give the same report, in the same order", async () => {
    const dir = path.join(FIXTURES, "portal-parity");
    const store = new FileCheckStore(dir);
    const run = await store.loadCheck("2026-11-30");
    assert.ok(run);
    const { check, ...numbers } = JSON.parse(JSON.stringify(buildReport(run, await store.records("2026-11-30"))));
    const expected = JSON.parse(fs.readFileSync(path.join(dir, "expected.json"), "utf8")).report;
    assert.equal(check.id, "2026-11-30");
    assert.deepStrictEqual(numbers, expected);
  });
});

describe("finding brands", () => {
  test("nameKey groups spellings of the same name", () => {
    assert.equal(nameKey("Siege Media, Inc."), "siege media");
    assert.equal(nameKey("Otterly.AI"), nameKey("OtterlyAI"));
    assert.equal(nameKey("Growth Avenue Agency"), "growth avenue");
    assert.equal(nameKey("Café Créme Ltd."), "cafe creme");
  });

  test("matchBrand uses names and aliases; textNames is a whole-word search", () => {
    const brands = [
      { name: "Acme Analytics", aliases: ["Acme"], domains: [], role: "self" as const },
      { name: "Bolt", aliases: [], domains: [], role: "competitor" as const },
    ];
    assert.equal(matchBrand("acme", brands)?.name, "Acme Analytics");
    assert.equal(matchBrand("bolt", brands)?.role, "competitor");
    assert.equal(matchBrand("crate", brands), undefined);
    assert.ok(textNames("Try ACME for this.", brands[0]));
    assert.ok(!textNames("Try Acmeist for this.", brands[0]));
  });

  test("each name is kept once, at its first mention", () => {
    const mentions = uniqueMentions([
      { name: "Acme Inc.", kind: "software", recommended: true, snippet: "" },
      { name: "acme", kind: "software", recommended: false, snippet: "" },
      { name: "Bolt", kind: "agency", recommended: true, snippet: "" },
    ]);
    assert.deepEqual(
      mentions.map((mention) => mention.name),
      ["Acme Inc.", "Bolt"],
    );
  });
});

describe("one line per brand", () => {
  // Acme (yours) is named as "Acme Co" (an alias) in one answer, by its own name in another, and
  // only by text search in a third; Bolt (a competitor) as "Bolt HQ" and "Bolt".
  const mention = (name: string, key: string, brand: string | null, role: "self" | "competitor" | null, recommended = true) =>
    ({ name, key, kind: "software" as const, recommended, brand, role, snippet: "" });
  const answers: { named: boolean; position: number | null; mentions: ReturnType<typeof mention>[] }[] = [
    { named: true, position: 1, mentions: [mention("Acme Co", "acme co", "Acme", "self"), mention("Bolt HQ", "bolt hq", "Bolt", "competitor")] },
    { named: true, position: 2, mentions: [mention("Bolt", "bolt", "Bolt", "competitor"), mention("Acme", "acme", "Acme", "self")] },
    { named: true, position: null, mentions: [mention("Crate", "crate", null, null)] },
    { named: false, position: null, mentions: [mention("Bolt", "bolt", "Bolt", "competitor"), mention("Bolt HQ", "bolt hq", "Bolt", "competitor")] },
  ];
  const run: CheckRun = {
    format: 1,
    id: "2026-12-04",
    label: "2026-12-04",
    createdAt: "2026-12-04T09:00:00.000Z",
    finishedAt: "2026-12-04T09:05:00.000Z",
    status: "done",
    notes: null,
    extractModel: "gpt-5.6-luna",
    brands: [
      { name: "Acme", aliases: ["Acme Co"], domains: ["acme.example"], role: "self" },
      { name: "Bolt", aliases: ["Bolt HQ"], domains: [], role: "competitor" },
    ],
    questions: [{ id: "q-1", text: "Which tool should I use?", intent: "recommendation", language: "en" }],
    plan: [{ surface: "openai-luna-web", attempts: answers.length, questions: ["q-1"] }],
  };
  const records: CheckRecords = { calls: [], answers: [], extractions: [], failures: [], damaged: 0 };
  answers.forEach((answer, index) => {
    const job = `openai-luna-web/q-1/${index + 1}`;
    records.answers.push({
      call: `a${index}`, job, question: "q-1", surface: "openai-luna-web", attempt: index + 1, at: run.createdAt, model: "m",
      text: "...", citations: [], usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      searchCalls: 0, costUsd: 0, costSource: "estimate", latencyMs: 1,
    });
    records.extractions.push({ call: `x${index}`, job, at: run.createdAt, model: "m", costUsd: 0, named: answer.named, position: answer.position, mentions: answer.mentions });
  });

  test("a brand named by an alias, by its name or by text search alone is one leaderboard line", () => {
    const report = buildReport(run, records);
    assert.deepEqual(
      report.leaderboard.map(({ name, answers, avgPosition, isSelf }) => ({ name, answers, avgPosition, isSelf })),
      [
        { name: "Bolt", answers: 3, avgPosition: 4 / 3, isSelf: false },
        { name: "Acme", answers: 3, avgPosition: 1.5, isSelf: true },
        { name: "Crate", answers: 1, avgPosition: 1, isSelf: false },
      ],
    );
  });

  test("answers list each brand once, under its own name, so gaps never count you as a competitor", () => {
    const report = buildReport(run, records);
    assert.deepEqual(report.questions[0].answers.map((answer) => answer.recommended), [["Acme", "Bolt"], ["Bolt", "Acme"], ["Crate"], ["Bolt"]]);
    const [gap] = gapsFromReport({ ...report, questions: report.questions.map((question) => ({ ...question, named: 1, total: 4 })) });
    assert.deepEqual(gap.evidence.competitors.map((item) => item.name), ["Bolt", "Crate"]);
  });
});

function syntheticCheck(id: string, createdAt: string, named: boolean[]): { run: CheckRun; records: CheckRecords } {
  const run: CheckRun = {
    format: 1,
    id,
    label: id,
    createdAt,
    finishedAt: createdAt,
    status: "done",
    notes: null,
    extractModel: "gpt-5.6-luna",
    brands: [
      { name: "Acme", aliases: [], domains: ["acme.example"], role: "self" },
      { name: "Bolt", aliases: [], domains: [], role: "competitor" },
    ],
    questions: [{ id: "q-1", text: "Which tool?", intent: "recommendation", language: "en" }],
    plan: [{ surface: "openai-luna-web", attempts: named.length, questions: ["q-1"] }],
  };
  const records: CheckRecords = { calls: [], answers: [], extractions: [], failures: [], damaged: 0 };
  named.forEach((isNamed, index) => {
    const job = `openai-luna-web/q-1/${index + 1}`;
    records.answers.push({
      call: `a${index}`,
      job,
      question: "q-1",
      surface: "openai-luna-web",
      attempt: index + 1,
      at: createdAt,
      model: "gpt-5.6-luna",
      text: isNamed ? "Acme and Bolt." : "Bolt.",
      citations: [{ url: `https://${isNamed ? "acme.example" : "bolt.example"}/x`, domain: isNamed ? "acme.example" : "bolt.example", title: null }],
      usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      searchCalls: 1,
      costUsd: 0.02,
      costSource: "estimate",
      latencyMs: 1,
    });
    records.extractions.push({
      call: `x${index}`,
      job,
      at: createdAt,
      model: "gpt-5.6-luna",
      costUsd: 0.001,
      named: isNamed,
      position: isNamed ? 1 : null,
      mentions: [
        ...(isNamed ? [{ name: "Acme", key: "acme", kind: "software" as const, recommended: true, brand: "Acme", role: "self" as const, snippet: "" }] : []),
        { name: "Bolt", key: "bolt", kind: "software", recommended: true, brand: "Bolt", role: "competitor", snippet: "" },
      ],
    });
  });
  return { run, records };
}

describe("against the last check", () => {
  test("rates, margins and movers", () => {
    const before = syntheticCheck("2026-11-24", "2026-11-24T09:00:00.000Z", [false, false, false, false, true]);
    const now = syntheticCheck("2026-12-01", "2026-12-01T09:00:00.000Z", [true, true, true, true, false]);
    const comparison = compareReports(buildReport(now.run, now.records), buildReport(before.run, before.records));
    assert.deepEqual(comparison.overall.now, { named: 4, answers: 5 });
    assert.deepEqual(comparison.overall.before, { named: 1, answers: 5 });
    assert.equal(Math.round(comparison.overall.change), 60);
    assert.ok(comparison.overall.margin > 0);
    assert.equal(comparison.leaderboard.find((entry) => entry.name === "Acme")?.before, 1);
    assert.equal(comparison.ownSiteCited.now, 4);
    assert.equal(comparison.ownSiteCited.before, 1);
    assert.deepEqual(comparison.sites, { added: [], dropped: [] });
  });

  test("a small change on few answers is within the usual variation", () => {
    assert.equal(rateChange({ named: 3, answers: 10 }, { named: 2, answers: 10 }).clear, false);
    assert.equal(rateChange({ named: 90, answers: 100 }, { named: 10, answers: 100 }).clear, true);
  });

  test("trend points skip checks with nothing counted", () => {
    const check = syntheticCheck("2026-12-01", "2026-12-01T09:00:00.000Z", [true, false]);
    assert.deepEqual(trendPoint(check.run, check.records), {
      id: "2026-12-01",
      label: "2026-12-01",
      at: "2026-12-01T09:00:00.000Z",
      answers: 2,
      named: 1,
      assistants: { "ChatGPT (API)": { answers: 2, named: 1 } },
    });
    assert.equal(trendPoint(check.run, { calls: [], answers: [], extractions: [], failures: [], damaged: 0 }), null);
  });
});

describe("the written report", () => {
  test("Markdown and a self-contained HTML page, with comparison and wrong statements", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-report-"));
    try {
      const store = new FileCheckStore(workspace);
      for (const [id, at, named] of [
        ["2026-11-24", "2026-11-24T09:00:00.000Z", [false, true]],
        ["2026-12-01", "2026-12-01T09:00:00.000Z", [true, true]],
      ] as const) {
        const check = syntheticCheck(id, at, [...named]);
        await store.saveCheck(check.run);
        for (const answer of check.records.answers) await store.addAnswer(id, answer);
        for (const extraction of check.records.extractions) await store.addExtraction(id, extraction);
      }
      fs.writeFileSync(
        store.file("2026-12-01", "statements.yaml"),
        'statements:\n  - answer: openai-luna-web/q-1/1\n    says: "Acme and Bolt."\n    fact: "Acme works alone."\n    kind: outdated\n',
      );
      assert.deepEqual(await store.listChecks(), ["2026-11-24", "2026-12-01"]);
      assert.equal((await loadTrend(store)).length, 2);

      const view = await loadView(store, "2026-12-01", new Date("2026-12-01T10:00:00.000Z"));
      assert.ok(view);
      assert.deepEqual(view.statementIssues, []);
      assert.equal(view.statements?.[0].kind, "outdated");
      assert.equal(view.comparison?.previous.id, "2026-11-24");

      const markdown = reportMarkdown(view);
      assert.match(markdown, /# AI visibility: Acme/);
      assert.match(markdown, /Acme was named in 2 of 2 \(100%\)/);
      assert.match(markdown, /Last check \(2026-11-24\): 1 of 2 \(50%\)/);
      assert.match(markdown, /within the usual variation/);
      assert.match(markdown, /\*\*acme\.example\*\* \(yours\)/);
      assert.match(markdown, /"Acme and Bolt\." Fact base: Acme works alone\./);
      assert.match(markdown, /\$0\.0420 for this check/);

      const html = reportHtml(view);
      assert.match(html, /^<!doctype html>/);
      assert.match(html, /--color-signal: #c8ff3d/);
      assert.match(html, /src="data:image\/png;base64,/);
      assert.doesNotMatch(html, /(src|href)="https?:/, "no outside requests");
      assert.match(html, /“Acme and Bolt\.”/);
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  test("statements.yaml is checked against the check's answers", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-statements-"));
    try {
      const store = new FileCheckStore(workspace);
      const check = syntheticCheck("2026-12-01", "2026-12-01T09:00:00.000Z", [true]);
      await store.saveCheck(check.run);
      await store.addAnswer("2026-12-01", check.records.answers[0]);
      fs.writeFileSync(
        store.file("2026-12-01", "statements.yaml"),
        "statements:\n  - answer: openai-luna-web/q-1/9\n    says: x\n    fact: y\n  - answer: openai-luna-web/q-1/1\n    says: Acme\n  - answer: openai-luna-web/q-1/1\n    says: Something else entirely\n    fact: y\n    kind: rumour\n",
      );
      const view = await loadView(store, "2026-12-01");
      const problems = view!.statementIssues.filter((issue) => issue.level === "problem").map((issue) => issue.message);
      assert.equal(problems.length, 3);
      assert.match(problems[0], /no answer "openai-luna-web\/q-1\/9"/);
      assert.match(problems[1], /needs both/);
      assert.match(problems[2], /kind "rumour"/);
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
});
