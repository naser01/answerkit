import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { findTopics } from "../src/planning/find-topics.ts";
import { makePlan } from "../src/planning/make.ts";
import { loadPlan } from "../src/planning/plan.ts";
import { fallbackSeeds, loadTopics, researchTopics, sameTopic, topicScore } from "../src/planning/topics.ts";
import { runScheduled } from "../src/unattended/run.ts";
import { FILES } from "../src/workspace/files.ts";
import { parseLog, parseSettings } from "../src/workspace/formats.ts";
import { initWorkspace } from "../src/workspace/init.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-autopilot-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
let counter = 0;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function workspace(settings = "") {
  const dir = path.join(temp, `ws${++counter}`);
  initWorkspace(dir, { site: "https://acme.example" });
  const edit = (file: string, change: (text: string) => string) => fs.writeFileSync(path.join(dir, file), change(fs.readFileSync(path.join(dir, file), "utf8")));
  edit("profile.yaml", (text) => text.replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^summary: ""$/m, 'summary: "Bookkeeping for online shops."').replace(/^languages: \[\]$/m, "languages: [en]"));
  edit("questions.yaml", (text) => text.replace(/^questions: \[\]$/m, 'questions:\n  - text: "How much does bookkeeping cost for a small online shop?"\n    intent: pricing'));
  edit("answerkit.yaml", (text) => `${text}\n${settings}`);
  return dir;
}

/** A pretend DataForSEO: keyword ideas, then results pages where acme.example ranks for one term. */
function dataforseo(ideas: { keyword: string; volume: number; difficulty: number; intent: string }[]) {
  const requests: { endpoint: string; body: Record<string, unknown>[] }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const endpoint = url.replace("https://api.dataforseo.com/v3/", "");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>[];
    requests.push({ endpoint, body });
    if (endpoint === "dataforseo_labs/google/keyword_ideas/live") {
      return json({
        status_code: 20000,
        cost: 0.03,
        tasks: [{ status_code: 20000, result: [{ items: ideas.map((idea) => ({ keyword: idea.keyword, keyword_info: { search_volume: idea.volume, cpc: 1.2 }, keyword_properties: { keyword_difficulty: idea.difficulty }, search_intent_info: { main_intent: idea.intent } })) }] }],
      });
    }
    if (endpoint === "serp/google/organic/live/regular") {
      const term = String(body[0].keyword);
      const own = term.includes("vat") ? [{ type: "organic", rank_group: 4, url: "https://acme.example/vat-guide", domain: "acme.example", title: "VAT" }] : [];
      return json({ status_code: 20000, cost: 0.002, tasks: [{ status_code: 20000, result: [{ items: [{ type: "organic", rank_group: 1, url: "https://bolt.example/x", domain: "bolt.example", title: "Bolt" }, ...own] }] }] });
    }
    throw new Error(endpoint);
  }) as unknown as typeof fetch;
  return { fetcher, requests };
}

const IDEAS = [
  { keyword: "bookkeeping for online shops", volume: 900, difficulty: 30, intent: "informational" },
  { keyword: "online shop bookkeeping", volume: 400, difficulty: 25, intent: "informational" },
  { keyword: "ecommerce vat returns", volume: 300, difficulty: 20, intent: "informational" },
  { keyword: "shopify accounting software", volume: 2000, difficulty: 85, intent: "commercial" },
  { keyword: "acme books login", volume: 50, difficulty: 5, intent: "navigational" },
  { keyword: "bookkeeping cost small online shop", volume: 80, difficulty: 15, intent: "commercial" },
  { keyword: "inventory accounting basics", volume: 5, difficulty: 10, intent: "informational" },
  { keyword: "how to reconcile stripe payouts", volume: 150, difficulty: 18, intent: "informational" },
];

describe("topics that don't run out", () => {
  test("the same topic, said differently, is one topic", () => {
    assert.ok(sameTopic("bookkeeping for online shops", "online shop bookkeeping"));
    assert.ok(sameTopic("client intake tool for studios", "studio client intake tools"), "word order and plurals don't matter");
    assert.ok(!sameTopic("client intake software", "client intake software pricing"), "a different angle is a different page");
    assert.ok(!sameTopic("client intake software", "client intake software for agencies and studios"));
    assert.ok(!sameTopic("ecommerce vat returns", "how to reconcile stripe payouts"));
    assert.ok(topicScore({ volume: 900, difficulty: 30 }) > topicScore({ volume: 80, difficulty: 30 }));
    assert.ok(topicScore({ volume: 10000, difficulty: 0 }) <= 60, "topics rank below the AI gaps");
    assert.deepEqual(fallbackSeeds(["How much does bookkeeping cost for a small online shop?"]), ["bookkeeping cost online"]);
  });

  test("research keeps topics people search for, repeats nothing, and checks today's results", async () => {
    const { fetcher, requests } = dataforseo(IDEAS);
    const result = await researchTopics({
      seeds: ["online shop bookkeeping"],
      location: "United States",
      language: "en",
      existing: ["How much does bookkeeping cost for a small online shop?"],
      ownDomains: ["acme.example"],
      wanted: 3,
      maxDifficulty: 60,
      minVolume: 10,
      login: "l",
      password: "p",
      fetcher,
      now: new Date("2026-12-03T10:00:00Z"),
    });
    assert.deepEqual(result.topics.map((topic) => topic.keyword), ["bookkeeping for online shops", "ecommerce vat returns", "how to reconcile stripe payouts"]);
    assert.equal(result.topics.find((topic) => topic.keyword === "ecommerce vat returns")?.own?.url, "https://acme.example/vat-guide");
    const why = Object.fromEntries(result.rejected.map((item) => [item.keyword, item.why]));
    assert.match(why["online shop bookkeeping"], /the same topic as "bookkeeping for online shops"/);
    assert.match(why["shopify accounting software"], /difficulty 85/);
    assert.match(why["acme books login"], /navigational/);
    assert.match(why["bookkeeping cost small online shop"], /the same topic as "How much does bookkeeping cost/);
    assert.match(why["inventory accounting basics"], /fewer than 10 searches/);
    assert.equal(requests.filter((request) => request.endpoint.startsWith("serp/")).length, 3, "results checked only for the topics kept");
    assert.ok(Math.abs(result.costUsd - (0.03 + 3 * 0.002)) < 1e-9);
  });

  test("found topics become pieces; one the site already ranks for becomes a refresh; nothing repeats", async () => {
    const dir = workspace("content:\n  per_week: 2\n");
    fs.writeFileSync(path.join(dir, "answerkit.yaml"), fs.readFileSync(path.join(dir, "answerkit.yaml"), "utf8").replace(/^content:\n  per_week: 2\n  days: \[monday, thursday\]\n/m, ""));
    const { fetcher } = dataforseo(IDEAS);
    const found = await findTopics(dir, { login: "l", password: "p", fetcher, propose: async () => ({ seeds: ["online shop bookkeeping"], costUsd: 0.001 }), now: new Date("2026-12-03T10:00:00Z") });
    assert.equal(found.seedsFrom, "proposed from the profile and facts");
    assert.equal(found.added.length, 3);
    assert.deepEqual(loadTopics(dir).seeds, ["online shop bookkeeping"]);
    const log = parseLog(fs.readFileSync(path.join(dir, FILES.log), "utf8")).value.at(-1)!;
    assert.equal(log.command, "keywords");
    assert.ok(Math.abs(Number(log.spentUsd) - 0.037) < 1e-9);

    await makePlan(dir, { now: new Date("2026-12-03T10:00:00Z") });
    const pieces = loadPlan(dir)!.pieces.filter((piece) => piece.source === "keyword");
    assert.deepEqual(pieces.map((piece) => [piece.title, piece.kind]).sort(), [
      ["Bookkeeping for online shops", "new_page"],
      ["How to reconcile stripe payouts", "new_page"],
      ['Improve https://acme.example/vat-guide for "ecommerce vat returns"', "refresh"],
    ]);
    assert.ok(pieces.every((piece) => piece.date && piece.score < 60));

    // A second round finds nothing new: everything is already in the plan or found before.
    const again = await findTopics(dir, { login: "l", password: "p", fetcher, now: new Date("2026-12-04T10:00:00Z") });
    assert.equal(again.seedsFrom, "kept from before");
    assert.equal(again.added.length, 0);
  });

  test("the daily pace, and \"daily\" for every day", () => {
    const parsed = parseSettings("format: 1\ncontent:\n  per_week: 7\n  days: daily\nschedule:\n  write: daily\n  fix: [daily]\n  audit: [monday]\n").value;
    assert.deepEqual(parsed.content, { perWeek: 7, days: ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] });
    assert.equal(parsed.schedule.write.length, 7);
    assert.equal(parsed.schedule.fix.length, 7);
    assert.deepEqual(parsed.schedule.audit, ["monday"]);
  });

  test("a scheduled writing day tops the plan up when fewer than two weeks of pages are left", async () => {
    const dir = workspace("keywords:\n  research: true\n");
    process.env.DATAFORSEO_LOGIN = "l";
    process.env.DATAFORSEO_PASSWORD = "p";
    try {
      const { fetcher } = dataforseo(IDEAS);
      const report = await runScheduled(dir, { writer: null, keywordFetcher: fetcher, proposeSeeds: async () => ({ seeds: ["online shop bookkeeping"], costUsd: 0 }), now: new Date(2026, 11, 3, 7) });
      const step = report.steps.find((item) => item.job === "topics");
      assert.equal(step?.outcome, "done", JSON.stringify(report.steps));
      assert.match(step!.detail, /3 new topic\(s\) from keyword research; 3 added to the plan/);
      assert.equal(loadPlan(dir)!.pieces.filter((piece) => piece.source === "keyword").length, 3);
    } finally {
      delete process.env.DATAFORSEO_LOGIN;
      delete process.env.DATAFORSEO_PASSWORD;
    }
  });
});
