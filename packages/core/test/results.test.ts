import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { searchOpportunities, searchPeriods } from "../src/planning/gaps.ts";
import { makePlan } from "../src/planning/make.ts";
import { addTopic, allowPage, leavePage, skipPiece, swapPiece } from "../src/planning/owner.ts";
import { loadPlan, type Piece, type Plan } from "../src/planning/plan.ts";
import { existingTopics, findTopics } from "../src/planning/find-topics.ts";
import { buildResearch } from "../src/planning/research.ts";
import { otherFormat } from "../src/planning/results.ts";
import { evidenceLines, weekPlan, whyWords } from "../src/planning/week.ts";
import { buildProof, proofMarkdown } from "../src/proof/proof.ts";
import { loadTracking } from "../src/tracking/decisions.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import type { SearchConsoleData } from "../src/tracking/search-console.ts";
import { questionId } from "../src/workspace/question-id.ts";
import { writingMaterial } from "../src/writing/revise.ts";
import { kindOf } from "../src/writing/improve.ts";
import { loadWorkspace } from "../src/workspace/load.ts";
import { PAGE, QUESTION, workspace } from "./fixtures/improving.ts";

/* ---------------------------------------------------------------
   Results decide what's improved: each rule on a made-up history,
   once proposing and once holding back. Nothing here is connected but
   the checks' own answers, unless a test says so.
   --------------------------------------------------------------- */

const NOW = new Date(2027, 0, 4, 9);
const day = (offset: number, from = NOW) => {
  const date = new Date(from);
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
const Q = questionId(QUESTION);

type Work = { id: string; on: number; kind?: Piece["kind"]; round?: number; format?: string; url?: string; before?: [number, number]; after?: [number, number] | null; weeks?: number; made?: string; evidence?: Record<string, unknown>; title?: string; status?: Piece["status"]; fingerprint?: string; questions?: Piece["targetQuestions"] };

function piece(given: Partial<Piece> & { id: string }): Piece {
  return {
    fingerprint: given.id, kind: "new_page", source: "ai-gap", title: "What does bookkeeping cost?", targetQuestions: [{ id: Q, text: QUESTION }], format: "Pricing explainer", reason: "AI named Acme Books in 0 of 4 answers.",
    score: 70, intent: "pricing", page: null, evidence: {}, status: "planned", date: null, pinned: false, addedAt: NOW.toISOString(), updatedAt: NOW.toISOString(), research: null, ...given,
  };
}

/** A workspace where these went live, each with its re-check as given, and these pieces besides. */
function history(name: string, works: Work[], others: Piece[] = [], improvements: number | null = 1) {
  const dir = workspace(name, "", improvements);
  const pieces = works.map((work) =>
    piece({
      id: work.id, kind: work.kind ?? "new_page", fingerprint: work.fingerprint ?? `question:${Q}${work.round ? ` (round ${work.round})` : ""}`, format: work.format ?? "Pricing explainer", page: work.kind === "refresh" ? (work.url ?? PAGE) : null,
      evidence: work.evidence ?? (work.round ? { improves: works[0].id, round: work.round } : {}), status: work.status ?? "published", date: day(work.on - 3), addedAt: `${day(work.on - 20)}T09:00:00.000Z`, updatedAt: `${day(work.on)}T09:00:00.000Z`, title: work.title ?? "What does bookkeeping cost?", ...(work.questions ? { targetQuestions: work.questions } : {}),
    }),
  );
  const plan: Plan = { format: 1, updatedAt: NOW.toISOString(), basedOn: { check: null }, pace: { perWeek: 1, days: ["monday"] }, facts: [], pieces: [...pieces, ...others] };
  fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan));
  for (const work of works) {
    if (work.status && work.status !== "published") continue;
    const folder = path.join(dir, "content", work.id);
    fs.mkdirSync(folder, { recursive: true });
    const before = work.before ?? [1, 12];
    const weeks = work.weeks ?? 4;
    const done = work.after ?? null;
    fs.writeFileSync(path.join(folder, "publish.json"), JSON.stringify({
      piece: work.id, publishDate: day(work.on), targets: { wordpress: { at: `${day(work.on)}T09:00:00.000Z` } },
      baseline: [{ question: QUESTION, questionId: Q, named: before[0], total: before[1], check: "base" }],
      rechecks: [2, 4, 8].map((n) => (done && n === weeks ? { weeks: n, due: day(work.on + n * 7), check: "later", results: [{ question: QUESTION, named: done[0], total: done[1] }] } : { weeks: n, due: day(work.on + n * 7), check: null, results: null })).filter((recheck) => recheck.check || !works.some((other) => other.on > work.on && (other.url ?? PAGE) === (work.url ?? PAGE))),
      live: { url: work.url ?? PAGE, date: day(work.on), indexnow: null },
    }));
    if (work.made) fs.writeFileSync(path.join(folder, "improvement.json"), JSON.stringify({ format: 1, page: work.url ?? PAGE, round: work.round ?? 1, kind: work.made, why: "", changes: [`Changed in ${work.id}`], writtenAt: NOW.toISOString(), diagnosis: null, lost: [] }));
  }
  return dir;
}
const made = async (dir: string, now = NOW) => (await makePlan(dir, { now })).plan;
const proposed = (plan: Plan) => plan.pieces.filter((item) => item.status === "planned" && item.source === "results");
const state = (plan: Plan, url = PAGE) => plan.pages!.find((page) => page.url === url)!;

const NO_CHANGE: [number, number] = [2, 12];
const ROSE: [number, number] = [10, 12];

describe("a page's re-check decides what happens to it next", () => {
  test("no clear change at four weeks: an improvement, with its figures; the workspace has nothing connected", async () => {
    const dir = history("flat", [{ id: "cost", on: -30, after: NO_CHANGE }]);
    const plan = await made(dir);
    const [item] = proposed(plan);
    assert.equal(proposed(plan).length, 1);
    assert.equal(item.rule, "recheck");
    assert.equal(item.kind, "refresh");
    assert.equal(item.page, PAGE);
    assert.equal(item.fingerprint, `question:${Q} (round 2)`);
    assert.match(item.reason, /^No clear change: named in 1 of 12 answers before it and 2 of 12 at its 4-week re-check\./);
    assert.ok(item.date, "it has a day in the improvements' lane");
    assert.deepEqual(evidenceLines(item), [`Changed ${day(-30)}; named in 1 of 12 answers before it and 2 of 12 at its 4-week re-check`, `Changes ${PAGE}`]);
    assert.equal(whyWords(item), "Its re-check showed no rise");
    // Made again the next day, it's the same piece.
    assert.deepEqual(proposed(await made(dir, new Date(2027, 0, 5, 9))).map((one) => one.id), [item.id]);
  });

  test("a clear fall: an improvement too, ahead of no change", async () => {
    const plan = await made(history("fell", [{ id: "cost", on: -30, before: [8, 12], after: [0, 12] }]));
    assert.equal(state(plan).state, "down");
    assert.match(proposed(plan)[0].reason, /^Named less often: named in 8 of 12/);
    assert.equal(proposed(plan)[0].score, 82);
  });

  test("held back: changed under four weeks ago, its two-week re-check not enough to judge", async () => {
    const plan = await made(history("recent", [{ id: "cost", on: -20, after: NO_CHANGE, weeks: 2 }]));
    assert.deepEqual(proposed(plan), []);
    assert.equal(state(plan).state, "waiting");
    assert.match(state(plan).next, new RegExp(`until ${day(8)}`));
  });

  test("held back: most answers name you already, so no clear change is no failure", async () => {
    const plan = await made(history("holding", [{ id: "cost", on: -30, before: [9, 12], after: [10, 12] }]));
    assert.deepEqual(proposed(plan), []);
    assert.equal(state(plan).state, "holding");
  });

  test("no clear change after one improvement: another format on a page of ours", async () => {
    const plan = await made(history("angle", [{ id: "cost", on: -60, after: NO_CHANGE }, { id: "improve-cost", on: -30, kind: "refresh", round: 2, after: NO_CHANGE, made: "rewrite" }]));
    const [item] = proposed(plan);
    assert.equal(item.rule, "new-angle");
    assert.equal(item.kind, "refresh");
    assert.equal(item.format, "Worked example");
    assert.equal(item.evidence.angle, "Worked example");
    assert.equal(item.fingerprint, `question:${Q} (round 3)`);
    const change = kindOf(item, { at: "", model: "", missing: [], outdated: [], lacks: [], summary: true });
    assert.equal(change.kind, "rewrite", "a new angle is a rewrite even where the text has nothing wrong");
    assert.match(change.why, /Worked example/);
  });

  test("no clear change after one improvement of a page the site had: a page beside it, which links to it", async () => {
    const dir = history("beside", [{ id: "lift", on: -30, kind: "refresh", fingerprint: "query:bookkeeping cost", after: NO_CHANGE, made: "title", format: "Page improvement", title: "Lift “bookkeeping cost”" }]);
    const plan = await made(dir);
    const [item] = proposed(plan);
    assert.equal(item.rule, "page-beside");
    assert.equal(item.kind, "new_page");
    assert.equal(item.page, null);
    assert.equal((item.evidence.around as { page: string }).page, PAGE);
    const loaded = loadWorkspace(dir);
    assert.equal(writingMaterial(dir, loaded)(item).ownPages[0].url, PAGE, "the writer is told of the page it goes with");
    const pack = await buildResearch({ workspace: dir, piece: item, brand: { name: "Acme Books", aliases: [] }, report: null, facts: loaded.facts, pages: [], fetcher: async () => { throw new Error("offline"); }, now: NOW });
    assert.match(fs.readFileSync(path.join(dir, pack.file), "utf8"), new RegExp(`The page this one goes with[\\s\\S]*${PAGE}`));
  });

  test("every format has another to turn to", () => {
    const formats = ["Pricing explainer", "Comparison page", "Alternatives page", '"Best for" guide', "How-to guide", "Worked example", "Checklist", "FAQ hub", "Answer page", "Landing page", "Refresh"];
    for (const format of formats) assert.notEqual(otherFormat(format), format, format);
  });

  test("three rounds without a clear rise: stop, and Results says it didn't work and why", async () => {
    const dir = history("stop", [
      { id: "cost", on: -95, after: NO_CHANGE },
      { id: "improve-1", on: -62, kind: "refresh", round: 2, after: NO_CHANGE, made: "rewrite" },
      { id: "improve-2", on: -30, kind: "refresh", round: 3, after: NO_CHANGE, made: "rewrite" },
    ]);
    const plan = await made(dir);
    assert.deepEqual(proposed(plan), []);
    assert.equal(state(plan).state, "stopped");
    const proof = await buildProof(dir, NOW);
    assert.equal(proof.pages![0].state, "stopped");
    assert.ok(proof.didntWork.some((line) => /it didn't work\. 3 rounds of work on it and no clear rise/.test(line)), proof.didntWork.join("\n"));
    assert.match(proofMarkdown(proof), /3 rounds of work on it/);
  });

  test("a clear rise starts the count again", async () => {
    const plan = await made(history("again", [
      { id: "cost", on: -130, after: ROSE },
      { id: "improve-1", on: -95, kind: "refresh", round: 2, before: [10, 12], after: [4, 12], made: "rewrite" },
      { id: "improve-2", on: -30, kind: "refresh", round: 3, before: [4, 12], after: [3, 12], made: "rewrite" },
    ]));
    assert.equal(state(plan).rounds, 2);
    assert.equal(proposed(plan).length, 1);
  });

  test("it moved up: left as it is, with one or two pages around it that link to it", async () => {
    const dir = history("up", [{ id: "cost", on: -30, after: ROSE }]);
    const profile = path.join(dir, "profile.yaml");
    fs.writeFileSync(profile, fs.readFileSync(profile, "utf8").replace(/^audience: .*$/m, 'audience: "Owners of small online shops, who do their own books"'));
    await check(dir, "2027-01-03", [{ named: true, recommended: ["Bolt Ledger"] }, { named: true, recommended: ["Bolt Ledger"] }]);
    const plan = await made(dir);
    assert.equal(state(plan).state, "up");
    const around = proposed(plan);
    assert.deepEqual(around.map((item) => [item.rule, item.kind, item.title]), [["around", "new_page", "Acme Books vs Bolt Ledger: which is better?"], ["around", "new_page", "Acme Books for owners of small online shops"]]);
    for (const item of around) assert.equal((item.evidence.around as { page: string }).page, PAGE);
    // The same again: no third page, and none beside one already in the plan on the subject.
    assert.equal(proposed(await made(dir, new Date(2027, 0, 5, 9))).length, 2);
  });
});

/* ---------- Checks, made up ---------- */

type Answer = { named?: boolean; recommended?: string[]; cites?: string[] };
async function check(dir: string, on: string, answers: Answer[], search?: SearchConsoleData) {
  const store = new FileCheckStore(dir);
  const at = new Date(`${on}T06:00:00`).toISOString();
  await store.saveCheck({
    format: 1, id: on, label: on, status: "done", createdAt: at, finishedAt: at, notes: null, extractModel: "m",
    questions: [{ id: Q, text: QUESTION, intent: "pricing", language: "en" }], brands: [{ name: "Acme Books", role: "self", aliases: [], domains: ["acme.example"] }],
    plan: [{ surface: "openai-luna-web", attempts: answers.length, questions: [Q] }],
  });
  for (const [index, answer] of answers.entries()) {
    const job = `openai-luna-web/${Q}/${index + 1}`;
    const names = [...(answer.named ? ["Acme Books"] : []), ...(answer.recommended ?? [])];
    await store.addAnswer(on, { call: `a${index}`, job, question: Q, surface: "openai-luna-web", attempt: index + 1, at, model: "m", text: names.join(", ") || "None.", citations: (answer.cites ?? []).map((url) => ({ url, domain: new URL(url).hostname, title: null })), usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 }, searchCalls: 0, costUsd: 0, costSource: "estimate", latencyMs: 0 } as never);
    await store.addExtraction(on, { call: `x${index}`, job, at, model: "m", costUsd: 0, named: Boolean(answer.named), position: answer.named ? 1 : null, mentions: names.map((name, rank) => ({ name, key: name.toLowerCase().replace(/[^a-z0-9]/g, ""), brand: name === "Acme Books" ? name : null, recommended: true, rank: rank + 1 })) } as never);
  }
  if (search) fs.writeFileSync(path.join(dir, "checks", on, "search-console.json"), JSON.stringify(search));
}

describe("citations lost", () => {
  const cited = (n: number, of: number) => Array.from({ length: of }, (_, index): Answer => ({ cites: index < n ? [PAGE] : ["https://bolt.example/pricing"] }));

  test("a page AI cited in the 28 days before and not since: an improvement, on the answers alone", async () => {
    const dir = workspace("lost");
    await check(dir, day(-40), cited(6, 8));
    await check(dir, day(-33), cited(5, 8));
    await check(dir, day(-5), cited(0, 8));
    await check(dir, day(-1), cited(1, 8));
    const [item] = proposed(await made(dir));
    assert.equal(item.rule, "lost-citations");
    assert.equal(item.page, PAGE);
    assert.match(item.reason, /cited it in 11 of 16 answers in the 28 days to .* and in 1 of 16/);
  });

  test("held back: cited as often as before, or too few to say", async () => {
    const steady = workspace("steady");
    await check(steady, day(-33), cited(5, 8));
    await check(steady, day(-1), cited(4, 8));
    assert.deepEqual(proposed(await made(steady)), []);
    const few = workspace("few");
    await check(few, day(-33), cited(2, 8));
    await check(few, day(-1), cited(0, 8));
    assert.deepEqual(proposed(await made(few)), []);
  });

  test("held back: the page changed less than four weeks ago", async () => {
    const dir = history("lost-recent", [{ id: "cost", on: -10 }]);
    await check(dir, day(-40), cited(8, 8));
    await check(dir, day(-1), cited(0, 8));
    const plan = await made(dir);
    assert.deepEqual(proposed(plan), []);
    assert.ok(plan.held!.some((item) => item.rule === "changed-recently" && item.page === PAGE));
  });
});

/* ---------- Google's searches ---------- */

const row = (key: string, clicks: number, impressions = 1000, position = 5) => ({ key, clicks, impressions, ctr: clicks / impressions, position });
const range = (ends: number) => ({ start: day(ends - 27), end: day(ends) });
const search = (ends: number, pages: ReturnType<typeof row>[], extra: Partial<SearchConsoleData> = {}): SearchConsoleData => ({ property: "sc-domain:acme.example", fetchedAt: NOW.toISOString(), range: range(ends), totals: { clicks: 0, impressions: 0, ctr: 0, position: 0 }, pages, queries: [], ...extra });
const kinds = (now: SearchConsoleData, stored: SearchConsoleData[] = []) => searchOpportunities(now, ...searchPeriods(now, stored)).map((item) => item.kind);

describe("the searches' rules", () => {
  test("slipping is 28 days against the 28 before, with a check every day", async () => {
    // Clicks fall by one a day: yesterday's check, which shares 27 days with today's, never shows it.
    const daily = Array.from({ length: 40 }, (_, index) => search(-3 - index, [row(PAGE, 20 + index)]));
    assert.deepEqual(kinds(daily[0], daily.slice(1)), ["slipping_page"]);
    assert.deepEqual(searchOpportunities(daily[0], daily[1]), [], "against the check before it, nothing shows");
    const [before] = searchPeriods(daily[0], daily.slice(1));
    assert.equal(before!.range.end, day(-31), "the day before today's 28 began");
    // And through the plan, with the checks on file.
    const dir = workspace("daily");
    for (const [index, data] of daily.slice(0, 32).entries()) await check(dir, day(-index), [{}], data);
    const item = (await made(dir)).pieces.find((one) => one.rule === "losing-clicks")!;
    assert.match(item.reason, /48 clicks in the 28 days to .*, 20 in the 28 days to/);
  });

  test("the periods that come with the check are used from the first one; overlapping ones never are", () => {
    const now = search(-3, [row(PAGE, 10)], { earlier: [{ range: range(-31), pages: [row(PAGE, 40)] }] });
    assert.deepEqual(kinds(now), ["slipping_page"]);
    assert.deepEqual(searchPeriods(search(-3, []), [search(-4, [row(PAGE, 40)]), search(-60, [row(PAGE, 40)])]), [null, null]);
  });

  test("two smaller falls running count; one alone, or a rise between, doesn't", () => {
    const now = (middle: number, first: number) => search(-3, [row(PAGE, 80)], { earlier: [{ range: range(-31), pages: [row(PAGE, middle)] }, { range: range(-59), pages: [row(PAGE, first)] }] });
    assert.deepEqual(kinds(now(92, 105)), ["slipping_page"]);
    assert.match(searchOpportunities(now(92, 105), ...searchPeriods(now(92, 105)))[0].rationale, /^105 clicks .*, 92 in .*, 80 in/);
    assert.deepEqual(kinds(now(92, 90)), []);
    assert.deepEqual(kinds(now(81, 105)), []);
  });

  test("a page gone from a full list had at most what the last on it had", () => {
    const full = Array.from({ length: 50 }, (_, index) => row(`https://acme.example/${index}`, 100 - index));
    assert.deepEqual(kinds({ ...search(-3, full), earlier: [{ range: range(-31), pages: [row(PAGE, 55)] }] }).filter((kind) => kind === "slipping_page"), []);
  });

  test("many showings and hardly a click: its title and description change; fewer showings, or more clicks, and nothing does", () => {
    const now = search(-3, [row(PAGE, 2, 900)]);
    const [item] = searchOpportunities(now, null);
    assert.equal(item.kind, "rarely_clicked");
    assert.equal(kindOf(piece({ id: "x", kind: "refresh", evidence: item.evidence }), null).kind, "title");
    assert.deepEqual(kinds(search(-3, [row(PAGE, 1, 200)])), []);
    assert.deepEqual(kinds(search(-3, [row(PAGE, 20, 900)])), []);
    assert.deepEqual(kinds(search(-3, [row(PAGE, 2, 900, 14)])), [], "far down the results, it's the place and not the title");
  });

  test("position 8 to 20 is kept; held back while the page's last change is under four weeks old, and after it moved up", async () => {
    const near = search(-3, [], { queries: [row("bookkeeping cost", 4, 400, 11)], pairs: [{ query: "bookkeeping cost", page: PAGE, clicks: 4, impressions: 400, position: 11 }] });
    const open = workspace("near");
    await check(open, day(-1), [{ named: true }], near);
    assert.equal((await made(open)).pieces.find((item) => item.page === PAGE)!.rule, "near-first-page");
    for (const [name, on, after, held] of [["near-recent", -10, null, "changed-recently"], ["near-up", -30, ROSE, "moved-up"]] as const) {
      const dir = history(name, [{ id: "cost", on, after: after ? [...after] as [number, number] : null }]);
      await check(dir, day(-1), [{ named: true }], near);
      const plan = await made(dir);
      assert.ok(!plan.pieces.some((item) => item.rule === "near-first-page"), name);
      assert.ok(plan.held!.some((item) => item.rule === held), name);
    }
  });

  test("one change a page: the strongest reason", async () => {
    const dir = workspace("one-each");
    await check(dir, day(-1), [{ named: true }], search(-3, [row(PAGE, 2, 900)], { queries: [row("bookkeeping cost", 4, 2000, 9)], pairs: [{ query: "bookkeeping cost", page: PAGE, clicks: 4, impressions: 2000, position: 9 }] }));
    assert.equal((await made(dir)).pieces.filter((item) => item.page === PAGE).length, 1);
  });
});

/* ---------- The owner's word ---------- */

describe("pages left alone", () => {
  test("never proposed, for any reason; allowed again, they are", async () => {
    const dir = history("alone", [{ id: "cost", on: -30, after: NO_CHANGE }]);
    const [item] = proposed(await made(dir));
    const left = leavePage(dir, `${PAGE}/`, NOW);
    assert.deepEqual(left.gone, [item.id], "a change not written yet comes off the plan");
    assert.equal(loadPlan(dir)!.pages![0].state, "left-alone");
    // A search just off the first page asks for it too, and is held.
    await check(dir, day(-1), [{ named: true }], search(-3, [], { queries: [row("bookkeeping cost", 4, 400, 11)], pairs: [{ query: "bookkeeping cost", page: PAGE, clicks: 4, impressions: 400, position: 11 }] }));
    const plan = await made(dir);
    assert.ok(!plan.pieces.some((one) => one.page === PAGE && one.status === "planned"));
    assert.equal(state(plan).state, "left-alone");
    assert.ok(plan.held!.some((one) => one.rule === "left-alone"));
    assert.equal(leavePage(dir, PAGE, NOW).added, false);
    assert.ok(allowPage(dir, PAGE, NOW));
    assert.equal((await made(dir)).pieces.filter((one) => one.page === PAGE && one.status === "planned").length, 1);
    assert.throws(() => leavePage(dir, "https://bolt.example/pricing", NOW), /isn't a page of your site/);
  });

  test("without a pace for improvements they hold as well, and nothing else changes", async () => {
    const near = search(-3, [], { queries: [row("bookkeeping cost", 4, 400, 11)], pairs: [{ query: "bookkeeping cost", page: PAGE, clicks: 4, impressions: 400, position: 11 }] });
    const dir = history("old", [{ id: "cost", on: -10 }], [], null);
    await check(dir, day(-1), [{ named: true }], near);
    const plan = await made(dir);
    assert.ok(plan.pieces.some((item) => item.page === PAGE && item.status === "planned"), "as before there was such a pace");
    assert.equal(plan.pages, undefined);
    leavePage(dir, PAGE, NOW);
    assert.ok(!(await made(dir)).pieces.some((item) => item.page === PAGE && item.status === "planned"));
  });

  test("a page put back isn't changed again for eight weeks", async () => {
    const plan = await made(history("put-back", [{ id: "cost", on: -90, after: NO_CHANGE }, { id: "improve-1", on: -60, kind: "refresh", round: 2, after: NO_CHANGE, made: "rewrite" }, { id: "back", on: -30, kind: "refresh", fingerprint: "back:improve-1", evidence: { restores: "improve-1" }, after: NO_CHANGE, made: "back" }]));
    assert.deepEqual(proposed(plan), []);
    assert.ok(plan.held!.some((item) => item.rule === "put-back"));
    assert.equal(state(plan).rounds, 2, "putting it back isn't a round");
  });
});

describe("skipping takes a reason", () => {
  const topics = (dir: string, ...keywords: string[]) => {
    fs.mkdirSync(path.join(dir, "keywords"), { recursive: true });
    fs.writeFileSync(path.join(dir, "keywords", "topics.json"), JSON.stringify({ format: 1, seeds: ["bookkeeping"], topics: keywords.map((keyword) => ({ keyword, sources: ["suggest"], evidence: "Google suggests it", impressions: null, volume: null, difficulty: null, cpc: null, intent: "informational", serp: [], own: null, location: "US", language: "en", foundAt: NOW.toISOString() })), rejected: [] }));
  };
  const planned = (plan: Plan) => plan.pieces.filter((item) => item.status === "planned" && item.source === "keyword").map((item) => item.targetQuestions[0].text);

  test("its reworded copy doesn't come back, and the reason reaches the next topic pick", async () => {
    const dir = workspace("skip");
    topics(dir, "payroll software for restaurants");
    const first = (await made(dir)).pieces.find((item) => item.source === "keyword")!;
    assert.throws(() => skipPiece(dir, first.id, " ", NOW), /Say why/);
    const skipped = skipPiece(dir, first.id, "Not our customer", NOW);
    assert.equal(skipped.status, "dismissed");
    assert.deepEqual(skipped.skipped, { why: "not our customer", on: day(0) });
    assert.deepEqual(loadTracking(dir).value.notTopics, [{ topic: "payroll software for restaurants", why: "not our customer", on: day(0) }]);
    assert.deepEqual(loadTracking(dir).issues, []);
    topics(dir, "payroll software for restaurants", "restaurant payroll software", "payroll software for shops");
    assert.deepEqual(planned(await made(dir)), ["payroll software for shops"]);
    assert.ok(existingTopics(dir, NOW).includes("payroll software for restaurants"));
    let told = "";
    await findTopics(dir, {
      wanted: 1, now: NOW, suggestDelayMs: 0, seeds: ["bookkeeping"],
      fetcher: (async () => new Response(JSON.stringify(["bookkeeping", ["bookkeeping for online shops guide", "restaurants payroll software"]]), { status: 200 })) as unknown as typeof fetch,
      pick: async (material, offered) => {
        told = material;
        assert.ok(!offered.some((item) => /restaurant/.test(item.keyword)), "not even offered");
        return { picked: [], proposed: [{ keyword: "restaurant payroll software", intent: "commercial" }], costUsd: 0 };
      },
    });
    assert.match(told, /TOPICS THE OWNER TURNED DOWN, AND WHY:\n- payroll software for restaurants: not our customer/);
    assert.ok(!JSON.stringify(JSON.parse(fs.readFileSync(path.join(dir, "keywords", "topics.json"), "utf8")).topics.slice(3)).includes("restaurant payroll"), "the model's own reworded idea is refused too");
  });

  test("“not now” holds eight weeks, then the piece may come back; asking for it takes the skip back at once", async () => {
    const dir = workspace("later");
    topics(dir, "payroll software for restaurants");
    const id = (await made(dir)).pieces.find((item) => item.source === "keyword")!.id;
    skipPiece(dir, id, "not now", NOW);
    assert.deepEqual(planned(await made(dir, new Date(2027, 1, 20, 9))), []);
    assert.deepEqual(planned(await made(dir, new Date(2027, 2, 2, 9))), ["payroll software for restaurants"]);
    skipPiece(dir, id, "we already have a partner for that", NOW);
    assert.equal(addTopic(dir, "payroll software for a restaurant", NOW).added, true);
    assert.deepEqual(loadTracking(dir).value.notTopics, []);
  });

  test("a skipped improvement stays skipped, and its page is left for eight weeks", async () => {
    const dir = history("skip-page", [{ id: "cost", on: -30, after: NO_CHANGE }]);
    const [item] = proposed(await made(dir));
    skipPiece(dir, item.id, "already covered", NOW);
    assert.deepEqual(proposed(await made(dir)), []);
    assert.deepEqual(proposed(await made(dir, new Date(2027, 3, 1, 9))), []);
    assert.deepEqual(loadTracking(dir).value.notTopics, [], "the subject itself isn't turned down");
  });
});

describe("the week", () => {
  test("its new pages and improvements with why; a swap brings in the next in line; last week's ends", async () => {
    const waiting = [1, 2, 3, 4].map((n) => piece({ id: `page-${n}`, source: "owner", title: `Page ${n} about ledgers`, targetQuestions: [{ id: null, text: `Topic ${n}` }], score: 90 - n }));
    const dir = history("week", [{ id: "cost", on: -30, after: NO_CHANGE }, { id: "sent", on: -4, url: "https://acme.example/sent" }], [...waiting, piece({ id: "draft", source: "owner", status: "review", date: day(-5), title: "A draft" })]);
    await made(dir);
    // One page put on a day of this week; the improvement has Thursday, in its own lane.
    const plan = loadPlan(dir)!;
    const first = plan.pieces.find((item) => item.id === "page-1")!;
    Object.assign(first, { date: day(2), pinned: true });
    fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan));
    const week = weekPlan(dir, plan, NOW);
    assert.equal(week.from, day(0));
    assert.deepEqual(week.items.map((item) => item.piece.id), ["draft", "page-1", "improve-what-does-bookkeeping-cost"], "a draft waits first, then the week's page and its improvement");
    assert.equal(week.items[1].next!.id, "page-2");
    assert.equal(week.items[0].next, null, "a written draft isn't swapped");
    assert.deepEqual(week.last.items.map((item) => [item.piece.id, item.state]), [["sent", "live"], ["draft", "review"]]);
    const swapped = swapPiece(dir, "page-1", NOW);
    assert.equal(swapped.in.id, "page-2");
    assert.equal(swapped.in.date, day(2));
    assert.ok(swapped.out.date! > day(6), "the one swapped out waits for a later week");
    const again = swapPiece(dir, "page-2", NOW);
    assert.equal(again.in.id, "page-3", "not the one just swapped out");
    assert.throws(() => swapPiece(dir, "draft", NOW), /only a piece not started yet/);
  });
});

describe("each page's history", () => {
  test("every change with its date, what changed and the figures before and after, answers and clicks", async () => {
    const dir = history("history", [{ id: "cost", on: -62, after: NO_CHANGE }, { id: "improve-1", on: -32, kind: "refresh", round: 2, after: ROSE, made: "rewrite" }]);
    await check(dir, day(-1), [{ named: true }], search(-3, [row(PAGE, 50)], { earlier: [{ range: range(-33), pages: [row(PAGE, 20)] }] }));
    const [page] = (await made(dir)).pages!;
    assert.deepEqual(page.changes.map((change) => [change.kind, change.date, change.changes, change.answers?.after, change.answers?.clear]), [
      ["new", day(-62), [], { named: 2, answers: 12 }, false],
      ["rewrite", day(-32), ["Changed in improve-1"], { named: 10, answers: 12 }, true],
    ]);
    assert.deepEqual([page.changes[1].clicks!.before.clicks, page.changes[1].clicks!.after!.clicks], [20, 50]);
    assert.match(fs.readFileSync(path.join(dir, "plan.md"), "utf8"), /## Your pages and how they did[\s\S]*the page was rewritten, named in 1 of 12 answers before it and 10 of 12 at its 4-week re-check, 20 clicks/);
  });
});
