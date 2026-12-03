import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { competitorCandidates, findTopics, searchConsoleCandidates } from "../src/planning/find-topics.ts";
import { makePlan } from "../src/planning/make.ts";
import { loadPlan } from "../src/planning/plan.ts";
import { fallbackSeeds, loadTopics, ruleIntent, rulePick, sameTopic, topicScore, topicShaped } from "../src/planning/topics.ts";
import type { Report } from "../src/tracking/report.ts";
import type { SearchConsoleData } from "../src/tracking/search-console.ts";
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

/** Google's suggestions as the browser search box gets them, for the queries given (others get none); every request is kept. */
const SUGGESTIONS: Record<string, string[]> = {
  "online shop bookkeeping": ["online shop bookkeeping", "online shop bookkeeping software", "online shop bookkeeping login"],
  "best online shop bookkeeping": ["best bookkeeping for online shops"],
  "online shop bookkeeping vs": ["online shop bookkeeping vs accounting"],
  "online shop bookkeeping cost": ["bookkeeping cost small online shop", "online shop bookkeeping cost uk"],
  "online shop bookkeeping for": ["online shop bookkeeping for beginners"],
};

type Fake = { volume?: Record<string, number>; difficulty?: Record<string, number>; refuse?: boolean; blockSuggestions?: boolean };

/** A pretend Google (suggestions) and, for the optional extra, a pretend DataForSEO where acme.example ranks for VAT. */
function internet(fake: Fake = {}) {
  const suggestions: URL[] = [];
  const dataforseo: { endpoint: string; body: Record<string, unknown>[] }[] = [];
  const fetcher = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    if (url.hostname === "suggestqueries.google.com") {
      suggestions.push(url);
      if (fake.blockSuggestions) return new Response("", { status: 429 });
      const query = url.searchParams.get("q")!;
      return json([query, SUGGESTIONS[query] ?? []]);
    }
    const endpoint = input.replace("https://api.dataforseo.com/v3/", "");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>[];
    dataforseo.push({ endpoint, body });
    if (fake.refuse) return json({ status_code: 40100, status_message: "Unauthorized" }, 401);
    const terms = (body[0].keywords as string[] | undefined) ?? [];
    if (endpoint === "keywords_data/google_ads/search_volume/live") {
      return json({ status_code: 20000, cost: 0.075, tasks: [{ status_code: 20000, result: terms.map((keyword) => ({ keyword, search_volume: fake.volume?.[keyword] ?? 100, cpc: 1.2, competition: "LOW", monthly_searches: [] })) }] });
    }
    if (endpoint === "dataforseo_labs/google/bulk_keyword_difficulty/live") {
      return json({ status_code: 20000, cost: 0.01, tasks: [{ status_code: 20000, result: [{ items: terms.map((keyword) => ({ keyword, keyword_difficulty: fake.difficulty?.[keyword] ?? 20 })) }] }] });
    }
    if (endpoint === "serp/google/organic/live/regular") {
      const term = String(body[0].keyword);
      const own = term.includes("beginners") ? [{ type: "organic", rank_group: 4, url: "https://acme.example/start", domain: "acme.example", title: "Start" }] : [];
      return json({ status_code: 20000, cost: 0.002, tasks: [{ status_code: 20000, result: [{ items: [{ type: "organic", rank_group: 1, url: "https://bolt.example/x", domain: "bolt.example", title: "Bolt" }, ...own] }] }] });
    }
    throw new Error(endpoint);
  }) as unknown as typeof fetch;
  return { fetcher, suggestions, dataforseo };
}

const NOW = new Date("2026-12-03T10:00:00Z");

describe("topics that don't run out", () => {
  test("the same topic, said differently, is one topic; what can be a topic; where topics rank", () => {
    assert.ok(sameTopic("bookkeeping for online shops", "online shop bookkeeping"));
    assert.ok(sameTopic("client intake tool for studios", "studio client intake tools"), "word order and plurals don't matter");
    assert.ok(!sameTopic("client intake software", "client intake software pricing"), "a different angle is a different page");
    assert.ok(!sameTopic("client intake software", "client intake software for agencies and studios"));
    assert.ok(!sameTopic("ecommerce vat returns", "how to reconcile stripe payouts"));
    assert.ok(!sameTopic("best bookkeeping for online shops", "online shop bookkeeping software"), "\"best\" is an angle, though it isn't a topic word");
    assert.ok(sameTopic("bolt books vs acme books", "acme books versus bolt books"));
    assert.deepEqual(fallbackSeeds(["How much does bookkeeping cost for a small online shop?"]), ["bookkeeping cost online"]);

    assert.ok(topicShaped("online shop bookkeeping software"));
    assert.ok(!topicShaped("acme books login"), "after a particular site");
    assert.ok(!topicShaped("bookkeeping"), "one word is a category, not a topic");
    assert.equal(ruleIntent("bolt books alternatives"), "commercial");
    assert.equal(ruleIntent("how to reconcile stripe payouts"), "informational");

    const scored = (sources: ("suggest" | "search-console" | "competitor" | "model")[], impressions: number | null = null) => topicScore({ volume: null, difficulty: null, sources, impressions });
    assert.ok(scored(["search-console"], 300) > scored(["search-console"], 20), "more impressions first");
    assert.ok(scored(["competitor"]) > scored(["suggest"]));
    assert.ok(scored(["suggest"]) > scored(["model"]), "a topic with search evidence beats one without");
    assert.ok(topicScore({ volume: 900, difficulty: 30, sources: [], impressions: null }) > topicScore({ volume: 80, difficulty: 30, sources: [], impressions: null }));
    for (const score of [scored(["search-console"], 1_000_000), topicScore({ volume: 10000, difficulty: 0, sources: [], impressions: null })]) assert.ok(score < 60, "topics rank below the AI gaps");
  });

  test("searches the site was shown for, and the competitors AI recommends, become candidates", () => {
    const data = {
      range: { start: "2026-11-01", end: "2026-11-28" },
      queries: [
        { key: "acme books pricing", clicks: 40, impressions: 500, ctr: 0.08, position: 5 },
        { key: "shopify bookkeeping", clicks: 3, impressions: 120, ctr: 0.025, position: 14 },
        { key: "stripe payout reconciliation", clicks: 1, impressions: 40, ctr: 0.025, position: 12 },
        { key: "ecommerce vat returns", clicks: 0, impressions: 340, ctr: 0, position: 31 },
        { key: "bookkeeping basics", clicks: 0, impressions: 5, ctr: 0, position: 40 },
        { key: "online bookkeeping", clicks: 90, impressions: 900, ctr: 0.1, position: 2 },
      ],
      pairs: [
        { query: "stripe payout reconciliation", page: "https://acme.example/stripe", clicks: 1, impressions: 40, position: 12 },
        { query: "ecommerce vat returns", page: "https://acme.example/", clicks: 0, impressions: 340, position: 31 },
      ],
    } as unknown as SearchConsoleData;
    const fromConsole = searchConsoleCandidates(data, ["acme books", "acme"]);
    assert.deepEqual(
      fromConsole.map((item) => [item.keyword, item.own?.url ?? null]),
      [
        ["stripe payout reconciliation", "https://acme.example/stripe"],
        ["ecommerce vat returns", null],
      ],
      "not the brand's own name, not near the top, not what the plan already lifts, not a handful of impressions",
    );
    assert.equal(fromConsole[1].evidence, "shown 340 times in Google search (2026-11-01 to 2026-11-28), at position 31");
    assert.equal(fromConsole[0].own?.rank, 12, "on the first two pages: a refresh of that page");

    const report = {
      totals: { answers: 20 },
      leaderboard: [
        { name: "Acme Books", answers: 3, share: 0.15, avgPosition: 2, isSelf: true },
        { name: "Bolt Books", answers: 7, share: 0.35, avgPosition: 1.5, isSelf: false },
      ],
    } as unknown as Report;
    const fromRivals = competitorCandidates(report, ["Ledgerly", "bolt books"], "Acme Books");
    assert.deepEqual(fromRivals.map((item) => item.keyword), ["bolt books alternatives", "acme books vs bolt books", "ledgerly alternatives", "acme books vs ledgerly"]);
    assert.equal(fromRivals[0].evidence, "AI assistants recommended Bolt Books in 7 of 20 answers");
    assert.equal(fromRivals[2].evidence, "Ledgerly is in your competitors list");

    const picked = rulePick([...fromRivals, ...fromConsole], 3).map((item) => item.keyword);
    assert.deepEqual(picked, ["ecommerce vat returns", "stripe payout reconciliation", "bolt books alternatives"], "without a model: Search Console by impressions, then competitors");
  });

  test("with no key at all: Google's suggestions, picked by rules, free, kept a week, nothing repeated", async () => {
    const dir = workspace();
    const { fetcher, suggestions } = internet();
    const found = await findTopics(dir, { seeds: ["online shop bookkeeping"], wanted: 3, fetcher, suggestDelayMs: 0, now: NOW });
    assert.equal(found.pickedBy, "rules");
    assert.equal(found.spentUsd, 0);
    assert.deepEqual(
      found.added.map((topic) => topic.keyword),
      ["online shop bookkeeping software", "best bookkeeping for online shops", "online shop bookkeeping vs accounting"],
      "Google's own order; not the seed itself, not a login",
    );
    assert.ok(found.added.every((topic) => topic.evidence === 'Google suggests it for "online shop bookkeeping"' && topic.volume === null && topic.sources[0] === "suggest"));
    const why = Object.fromEntries(found.rejected.map((item) => [item.keyword, item.why]));
    assert.match(why["bookkeeping cost small online shop"], /the same topic as "How much does bookkeeping cost/);
    assert.match(why["online shop bookkeeping cost uk"], /the same topic as "How much does bookkeeping cost/, "a country added is the same page");
    assert.equal(suggestions.length, 9, "the seed, three lead-ins and five follow-ons");
    assert.ok(suggestions.every((url) => url.searchParams.get("hl") === "en" && url.searchParams.get("gl") === "us" && url.searchParams.get("client") === "firefox"));
    const log = parseLog(fs.readFileSync(path.join(dir, FILES.log), "utf8")).value.at(-1)!;
    assert.equal(log.command, "keywords");
    assert.equal(Number(log.spentUsd), 0);

    // The next round, within the week, asks Google nothing and finds the rest.
    const again = await findTopics(dir, { wanted: 3, fetcher, suggestDelayMs: 0, now: new Date("2026-12-04T10:00:00Z") });
    assert.equal(again.seedsFrom, "kept from before");
    assert.equal(suggestions.length, 9 + 9, "only the first round's topics, one layer down, are new to ask about");
    assert.deepEqual(again.added.map((topic) => topic.keyword), ["online shop bookkeeping for beginners"]);
  });

  test("the writing model picks from the candidates, and fills in with its own ideas marked as having no evidence", async () => {
    const dir = workspace();
    fs.writeFileSync(path.join(dir, "competitors.yaml"), "competitors:\n  - name: Bolt Books\n");
    const { fetcher } = internet();
    let offered: { keyword: string; evidence: string }[] = [];
    const found = await findTopics(dir, {
      seeds: ["online shop bookkeeping"],
      wanted: 3,
      fetcher,
      suggestDelayMs: 0,
      now: NOW,
      pick: async (material, candidates, wanted) => {
        assert.match(material, /BUSINESS: Acme Books/);
        assert.equal(wanted, 3);
        offered = candidates;
        return {
          picked: [
            { keyword: "Bolt Books Alternatives", intent: "commercial" },
            { keyword: "something it made up", intent: "informational" },
            { keyword: "online shop bookkeeping for beginners", intent: "informational" },
          ],
          proposed: [
            { keyword: "bookkeeping cost for a small online shop", intent: "commercial" },
            { keyword: "month end checklist for online shops", intent: "informational" },
          ],
          costUsd: 0.012,
        };
      },
    });
    assert.ok(offered.some((item) => item.keyword === "acme books vs bolt books" && item.evidence === "Bolt Books is in your competitors list"));
    assert.equal(found.pickedBy, "model");
    assert.deepEqual(
      found.added.map((topic) => [topic.keyword, topic.sources.join("+"), topic.evidence]),
      [
        ["bolt books alternatives", "competitor", "Bolt Books is in your competitors list"],
        ["online shop bookkeeping for beginners", "suggest", 'Google suggests it for "online shop bookkeeping"'],
        ["month end checklist for online shops", "model", "proposed by the writing model, no search evidence"],
      ],
      "only candidates it was offered; its own idea that repeats a buyer question is dropped",
    );
    assert.equal(found.spentUsd, 0.012);

    await makePlan(dir, { now: NOW });
    const pieces = loadPlan(dir)!.pieces.filter((piece) => piece.source === "keyword");
    assert.equal(pieces.length, 3);
    const reason = pieces.find((piece) => piece.targetQuestions[0].text === "bolt books alternatives")!.reason;
    assert.match(reason, /A search topic: "bolt books alternatives" \(Bolt Books is in your competitors list\), and the site has no page on it\./);
    assert.ok(pieces.every((piece) => !/searches a month/.test(piece.reason) && piece.score < 60), "no invented numbers");
  });

  test("Google's suggestions not answering: the round carries on with what else it has", async () => {
    const dir = workspace();
    fs.writeFileSync(path.join(dir, "competitors.yaml"), "competitors:\n  - name: Bolt Books\n");
    const { fetcher, suggestions } = internet({ blockSuggestions: true });
    const found = await findTopics(dir, { seeds: ["online shop bookkeeping"], wanted: 3, fetcher, suggestDelayMs: 0, now: NOW });
    assert.equal(found.suggestionsBlocked, true);
    assert.equal(suggestions.length, 1, "stops asking after the first refusal");
    assert.deepEqual(found.added.map((topic) => topic.keyword), ["bolt books alternatives", "acme books vs bolt books"]);
  });

  test("a DataForSEO login, if there is one, adds volumes, difficulty and today's results; a refused one changes nothing else", async () => {
    const dir = workspace();
    const { fetcher, dataforseo } = internet({ volume: { "online shop bookkeeping vs accounting": 3 }, difficulty: { "online shop bookkeeping software": 85 } });
    const found = await findTopics(dir, { seeds: ["online shop bookkeeping"], wanted: 4, fetcher, suggestDelayMs: 0, now: NOW, dataforseo: { login: "l", password: "p" } });
    assert.deepEqual(found.added.map((topic) => [topic.keyword, topic.volume, topic.difficulty]), [
      ["best bookkeeping for online shops", 100, 20],
      ["online shop bookkeeping for beginners", 100, 20],
    ]);
    const why = Object.fromEntries(found.rejected.map((item) => [item.keyword, item.why]));
    assert.match(why["online shop bookkeeping software"], /difficulty 85/);
    assert.match(why["online shop bookkeeping vs accounting"], /fewer than 10 searches/);
    const beginners = found.added[1];
    assert.equal(beginners.own?.url, "https://acme.example/start", "the site already ranks: a refresh");
    assert.equal(beginners.evidence, 'Google suggests it for "online shop bookkeeping"; 100 searches a month');
    assert.equal(dataforseo.filter((request) => request.endpoint.startsWith("serp/")).length, 4);
    assert.ok(Math.abs(found.spentUsd - (0.075 + 0.01 + 4 * 0.002)) < 1e-9);

    const other = workspace();
    const refused = internet({ refuse: true });
    const without = await findTopics(other, { seeds: ["online shop bookkeeping"], wanted: 2, fetcher: refused.fetcher, suggestDelayMs: 0, now: NOW, dataforseo: { login: "l", password: "wrong" } });
    assert.match(without.dataforseoProblem ?? "", /refused the login/);
    assert.equal(without.added.length, 2);
    assert.ok(without.added.every((topic) => topic.volume === null));
  });

  test("the daily pace, and \"daily\" for every day", () => {
    const parsed = parseSettings("format: 1\ncontent:\n  per_week: 7\n  days: daily\nschedule:\n  write: daily\n  fix: [daily]\n  audit: [monday]\n").value;
    assert.deepEqual(parsed.content, { perWeek: 7, days: ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] });
    assert.equal(parsed.schedule.write.length, 7);
    assert.equal(parsed.schedule.fix.length, 7);
    assert.deepEqual(parsed.schedule.audit, ["monday"]);
  });

  test("a scheduled writing day tops the plan up with no DataForSEO account", async () => {
    const dir = workspace();
    assert.equal(process.env.DATAFORSEO_LOGIN, undefined);
    const { fetcher, dataforseo } = internet();
    const report = await runScheduled(dir, { writer: null, keywordFetcher: fetcher, proposeSeeds: async () => ({ seeds: ["online shop bookkeeping"], costUsd: 0 }), pickTopics: null, now: new Date(2026, 11, 3, 7) });
    const step = report.steps.find((item) => item.job === "topics");
    assert.equal(step?.outcome, "done", JSON.stringify(report.steps));
    assert.match(step!.detail, /^4 new topic\(s\), picked by simple rules from \d+ candidates; 4 added to the plan$/);
    assert.equal(step!.spentUsd, 0);
    assert.equal(dataforseo.length, 0);
    assert.equal(loadPlan(dir)!.pieces.filter((piece) => piece.source === "keyword").length, 4);
  });

  test("keywords: research: false turns the top-up off", async () => {
    const dir = workspace("keywords:\n  research: false\n");
    const { fetcher, suggestions } = internet();
    const report = await runScheduled(dir, { writer: null, keywordFetcher: fetcher, proposeSeeds: null, pickTopics: null, now: new Date(2026, 11, 3, 7) });
    assert.equal(report.steps.find((item) => item.job === "topics"), undefined);
    assert.equal(suggestions.length, 0);
  });
});
