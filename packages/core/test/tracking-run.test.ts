import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import { extractionUsd, worstCaseUsd } from "../src/pricing.ts";
import { parseStructured } from "../src/providers/openrouter.ts";
import { SURFACES } from "../src/surfaces.ts";
import { CheckBusy } from "../src/tracking/store.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { buildReport } from "../src/tracking/report.ts";
import {
  ageInDays,
  allowance,
  createRun,
  jobsOf,
  jobStates,
  mergeRun,
  newCheckId,
  processCheck,
  questionId,
  quoteJobs,
  type Asker,
  type Extractor,
} from "../src/tracking/run.ts";
import { spendOf, type CheckRecords } from "../src/tracking/store.ts";

const RESPONSES = fileURLToPath(new URL("./fixtures/responses/", import.meta.url));
const saved = (name: string) => fs.readFileSync(path.join(RESPONSES, name), "utf8");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-run-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
let counter = 0;
const freshStore = () => new FileCheckStore(fs.mkdtempSync(path.join(temp, `ws${++counter}-`)));

const BRANDS = [
  { name: "Acme Analytics", aliases: ["Acme"], domains: ["acme.example"], role: "self" as const },
  { name: "Bolt Metrics", aliases: [], domains: ["bolt.example"], role: "competitor" as const },
  { name: "Crate", aliases: [], domains: [], role: "competitor" as const },
];
const QUESTIONS = ["Which analytics tools suit a small online shop?", "What are alternatives to big analytics suites?", "Which analytics tool is cheapest?"].map(
  (text) => ({ id: questionId(text), text, intent: "recommendation", language: "en" }),
);

async function newCheck(store: FileCheckStore, surfaces: string[], attempts: number, questions = QUESTIONS) {
  const run = createRun({
    id: "2026-12-01",
    brands: BRANDS,
    questions,
    plan: surfaces.map((surface) => ({ surface, attempts, questions: questions.map((question) => question.id) })),
    now: new Date("2026-12-01T09:00:00.000Z"),
  });
  await store.saveCheck(run);
  return run;
}

/** A pretend assistant: answers instantly with a fixed cost, and counts what it was asked. */
function fakeAsker(cost = 0.02) {
  const asked: string[] = [];
  const ask: Asker = async (surface, question) => {
    asked.push(`${surface.key}|${question}`);
    return {
      model: surface.model,
      text: asked.length % 2 ? "Acme Analytics and Bolt Metrics are both good." : "Try Bolt Metrics.",
      citations: [{ url: "https://acme.example/", domain: "acme.example", title: null }],
      usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, reasoningTokens: 0 },
      searchCalls: 1,
      costUsd: cost,
      costSource: "estimate",
      latencyMs: 1,
      raw: {},
    };
  };
  return { ask, asked };
}

const fakeExtract: Extractor = async ({ answer }) => ({
  costUsd: 0.001,
  mentions: [
    ...(answer.includes("Acme") ? [{ name: "Acme Analytics", kind: "software" as const, recommended: true, snippet: "" }] : []),
    { name: "Bolt Metrics", kind: "software" as const, recommended: true, snippet: "" },
  ],
});

describe("a check through the real providers, on saved responses", () => {
  const original = globalThis.fetch;
  const keys = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY };
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  let openRouterOut = false;

  before(() => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    process.env.OPENROUTER_API_KEY = "test-openrouter-key";
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ url, body });
      const json = (text: string, status = 200) => new Response(text, { status, headers: { "content-type": "application/json" } });
      if (url === "https://api.openai.com/v1/responses") return json(saved(!body.text ? "openai-ask-web.json" : JSON.stringify(body.text).includes("brand_check") ? "openai-check.json" : "openai-extract.json"));
      if (url === "https://openrouter.ai/api/v1/chat/completions") {
        if (openRouterOut) return json(saved("openrouter-402.json"), 402);
        return json(saved(body.response_format ? "openrouter-extract.json" : "openrouter-ask.json"));
      }
      throw new Error(`No saved response for ${url}`);
    }) as typeof fetch;
  });
  after(() => {
    globalThis.fetch = original;
    for (const [name, value] of Object.entries(keys)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  test("asks, stores every answer in full, finds the brands and counts the cost", async () => {
    const store = freshStore();
    await newCheck(store, ["openai-luna-web", "or-perplexity-sonar"], 1, QUESTIONS.slice(0, 1));
    const result = await processCheck(store, "2026-12-01", { budgetUsd: 2, concurrency: 2 });
    assert.equal(result.status, "done");
    assert.equal(result.asked, 2);
    assert.equal(result.parsed, 2);

    const records = await store.records("2026-12-01");
    const chatgpt = records.answers.find((answer) => answer.surface === "openai-luna-web")!;
    assert.match(chatgpt.text, /Acme Analytics is the simplest choice/);
    assert.equal(chatgpt.searchCalls, 2);
    assert.equal(chatgpt.costUsd.toFixed(6), "0.025800");
    assert.deepEqual(
      chatgpt.citations.map((citation) => citation.url),
      ["https://acme.example/pricing", "https://review-site.example/best-analytics"],
    );
    const perplexity = records.answers.find((answer) => answer.surface === "or-perplexity-sonar")!;
    assert.equal(perplexity.costUsd, 0.0062);
    assert.equal(perplexity.costSource, "provider");
    assert.deepEqual(
      perplexity.citations.map((citation) => citation.domain),
      ["bolt.example", "g2.example"],
    );

    // Brands, in order, matched to your brand list; the repeat is dropped.
    const mentions = records.extractions.find((extraction) => extraction.job === chatgpt.job)!;
    assert.deepEqual(
      mentions.mentions.map((mention) => [mention.name, mention.role]),
      [
        ["Acme Analytics", "self"],
        ["Bolt Metrics", "competitor"],
        ["Delta Insights", null],
      ],
    );
    assert.equal(mentions.named, true);
    assert.equal(mentions.position, 1);
    // Perplexity's answer names Crate, which the saved reading doesn't list: checked in one more call, and counted.
    const second = records.extractions.find((extraction) => extraction.job === perplexity.job)!;
    assert.deepEqual(second.found!.find((item) => item.brand === "Crate"), { brand: "Crate", how: "checked" });
    assert.ok(second.checkCall);
    // Every paid call was recorded before it was made, and settled after: two answers, two readings, one check.
    assert.equal(records.calls.length, 5);
    assert.equal(spendOf(records).unrecorded, 0);
    const checked = (500 * 0.2 + 50 * 1.2) / 1e6;
    assert.equal(spendOf(records).total.toFixed(6), (0.0258 + 0.0062 + 0.000324 * 2 + checked).toFixed(6));
    // The brand extraction ran on OpenAI with a strict schema.
    const extraction = requests.find((request) => request.url.includes("openai.com") && request.body.text)!;
    assert.equal((extraction.body.text as { format: { strict: boolean } }).format.strict, true);

    const report = buildReport((await store.loadCheck("2026-12-01"))!, records);
    assert.equal(report.totals.answers, 2);
    // Perplexity's answer doesn't have Acme in it: the saved reading, shared by both answers, lists it all the same.
    assert.equal(report.totals.named, 1);
    assert.equal(report.assistants.find((assistant) => assistant.key === "openai-luna-web")?.ownSiteCited, 1);
  });

  test("an assistant out of credit waits; the rest of the check goes on", async () => {
    const store = freshStore();
    await newCheck(store, ["openai-luna-web", "or-perplexity-sonar"], 1, QUESTIONS.slice(0, 2));
    openRouterOut = true;
    try {
      const result = await processCheck(store, "2026-12-01", { budgetUsd: 2, concurrency: 1 });
      assert.equal(result.status, "stopped");
      assert.match(result.reason ?? "", /openrouter has no credit left; 2 answer\(s\) left/);
      assert.equal(result.asked, 2);
    } finally {
      openRouterOut = false;
    }
    const resumed = await processCheck(store, "2026-12-01", { budgetUsd: 2, concurrency: 1 });
    assert.equal(resumed.status, "done");
    assert.equal(resumed.asked, 2);
    assert.equal((await store.loadCheck("2026-12-01"))?.status, "done");
  });

  test("brands can be found through OpenRouter when there's no OpenAI key", () => {
    const parsed = parseStructured<{ mentions: { name: string }[] }>(JSON.parse(saved("openrouter-extract.json")), "openai/gpt-5.6-luna");
    assert.deepEqual(
      parsed.data.mentions.map((mention) => mention.name),
      ["Bolt Metrics", "Crate"],
    );
    assert.equal(parsed.costUsd, 0.00025);
  });
});

describe("the spending cap", () => {
  test("never starts a call that could take spending over the cap", async () => {
    const store = freshStore();
    await newCheck(store, ["openai-luna-web", "or-perplexity-sonar", "or-claude-web"], 3);
    const { ask, asked } = fakeAsker(0.05);
    const budget = 0.6;
    const result = await processCheck(store, "2026-12-01", { budgetUsd: budget, concurrency: 4, ask, extract: fakeExtract });
    assert.equal(result.status, "stopped");
    assert.match(result.reason ?? "", /spending cap/);
    assert.ok(result.spentUsd <= budget, `spent ${result.spentUsd}`);
    assert.ok(asked.length > 0 && asked.length < 27);
    const records = await store.records("2026-12-01");
    assert.ok(spendOf(records).total <= budget);
    // Every answer that was paid for was also parsed.
    assert.equal(records.extractions.length, records.answers.length);
    // Every question is asked once on every assistant before any is asked again.
    if (records.answers.some((answer) => answer.attempt > 1)) {
      assert.equal(records.answers.filter((answer) => answer.attempt === 1).length, 9);
    }
  });

  test("calls in progress don't end the run early: it waits for them to settle, then uses what's left", async () => {
    const store = freshStore();
    await newCheck(store, ["openai-luna-web"], 3);
    const { ask, asked } = fakeAsker(0.01);
    // Room for one call at its most, not two at once; at their real cost, eight fit.
    const budget = 0.2;
    const result = await processCheck(store, "2026-12-01", { budgetUsd: budget, concurrency: 2, ask, extract: fakeExtract });
    assert.equal(result.status, "stopped");
    assert.equal(asked.length, 8);
    assert.ok(result.spentUsd <= budget);
    const next = worstCaseUsd("gpt-5.6-luna", true) + extractionUsd("gpt-5.6-luna", "worst");
    assert.ok(spendOf(await store.records("2026-12-01")).total + next > budget, "it stopped only when the next job couldn't fit");
  });

  test("with no room for even one call, nothing is asked", async () => {
    const store = freshStore();
    await newCheck(store, ["or-claude-web"], 1);
    const { ask, asked } = fakeAsker();
    const result = await processCheck(store, "2026-12-01", { budgetUsd: worstCaseUsd("anthropic/claude-sonnet-5.5", true) / 2, ask, extract: fakeExtract });
    assert.equal(result.status, "stopped");
    assert.equal(asked.length, 0);
    assert.deepEqual((await store.records("2026-12-01")).calls, []);
  });

  test("the allowance is the lower of what's left this check and this month", () => {
    const at = (iso: string, cost: number): CheckRecords => ({
      calls: [],
      answers: [{ call: iso, job: iso, question: "q", surface: "openai-luna-web", attempt: 1, at: iso, model: "m", text: "", citations: [], usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 }, searchCalls: 0, costUsd: cost, costSource: "estimate", latencyMs: 0 }],
      extractions: [],
      failures: [],
      damaged: 0,
    });
    const current = at("2026-12-01T08:00:00.000Z", 0.5);
    const lastMonth = at("2026-11-30T23:00:00.000Z", 9);
    const earlier = at("2026-12-01T01:00:00.000Z", 8.2);
    const now = new Date("2026-12-01T09:00:00.000Z");
    const caps = { perRunUsd: 2, perMonthUsd: 10 };
    const roomy = allowance({ caps, check: current, all: [lastMonth, current], now });
    assert.equal(roomy.usd, 1.5);
    assert.equal(roomy.limit, "check");
    const tight = allowance({ caps, check: current, all: [lastMonth, earlier, current], now });
    assert.equal(tight.limit, "month");
    assert.equal(tight.usd.toFixed(2), "1.30");
    assert.equal(allowance({ caps, check: current, all: [earlier, at("2026-12-01T02:00:00.000Z", 2), current], now }).usd, 0);
  });
});

describe("interruptions", () => {
  test("Ctrl-C stops after the calls in progress; the next run asks only what's left", async () => {
    const store = freshStore();
    await newCheck(store, ["openai-luna-web", "or-perplexity-sonar"], 2);
    const controller = new AbortController();
    const first = fakeAsker();
    const ask: Asker = async (surface, question) => {
      const answer = await first.ask(surface, question);
      if (first.asked.length === 4) controller.abort();
      return answer;
    };
    const stopped = await processCheck(store, "2026-12-01", { budgetUsd: 2, concurrency: 2, ask, extract: fakeExtract, signal: controller.signal });
    assert.equal(stopped.status, "stopped");
    assert.match(stopped.reason ?? "", /Interrupted/);
    assert.ok(stopped.asked >= 4 && stopped.asked < 12);
    assert.equal((await store.loadCheck("2026-12-01"))?.status, "stopped");

    const second = fakeAsker();
    const resumed = await processCheck(store, "2026-12-01", { budgetUsd: 2, concurrency: 2, ask: second.ask, extract: fakeExtract });
    assert.equal(resumed.status, "done");
    assert.equal(stopped.asked + resumed.asked, 12);
    const jobs = (await store.records("2026-12-01")).answers.map((answer) => answer.job);
    assert.equal(new Set(jobs).size, 12, "no question was asked twice");
  });

  test("after a crash: a cut-off line is skipped, an unrecorded call counts at its most, an unparsed answer is parsed without asking again", async () => {
    const store = freshStore();
    const run = await newCheck(store, ["openai-luna-web"], 1);
    const jobs = jobsOf(run);
    const { ask } = fakeAsker();
    // A run that got as far as one answer, one answer without its brands, then died mid-call and mid-write.
    await processCheck(store, run.id, { budgetUsd: worstCaseUsd("gpt-5.6-luna", true) + extractionUsd("gpt-5.6-luna", "worst") + 0.001, concurrency: 1, ask, extract: fakeExtract });
    const answer = (await ask(SURFACES["openai-luna-web"], jobs[1].question.text)) as Awaited<ReturnType<Asker>>;
    await store.addAnswer(run.id, { call: "crash-1", job: jobs[1].job, question: jobs[1].question.id, surface: "openai-luna-web", attempt: 1, at: new Date().toISOString(), ...answer, raw: undefined });
    await store.addCall(run.id, { call: "crash-2", job: jobs[2].job, stage: "answer", at: new Date().toISOString(), maxUsd: 0.07 });
    fs.appendFileSync(store.file(run.id, "answers.jsonl"), '{"call":"crash-2","job":"openai-luna-web/');

    const before = await store.records(run.id);
    assert.equal(before.damaged, 1);
    assert.equal(spendOf(before).unrecorded, 0.07);
    assert.deepEqual(
      jobStates(run, before).map((job) => job.state),
      ["done", "parse", "todo"],
    );

    const resumed = fakeAsker();
    const result = await processCheck(new FileCheckStore(store.workspace), run.id, { budgetUsd: 2, concurrency: 1, ask: resumed.ask, extract: fakeExtract });
    assert.equal(result.status, "done");
    assert.equal(resumed.asked.length, 1, "only the job with no answer is asked");
    assert.equal(result.parsed, 2);
    const after = await store.records(run.id);
    assert.equal(after.damaged, 1, "the cut-off line stays unread, and the lines after it are whole");
    assert.equal(after.answers.length, 3);
  });

  test("failed calls are retried, then reported", async () => {
    const store = freshStore();
    await newCheck(store, ["openai-luna-web"], 1, QUESTIONS.slice(0, 2));
    let calls = 0;
    const ask: Asker = async (surface, question) => {
      calls++;
      if (question === QUESTIONS[1].text) throw new Error("OpenAI 400: bad request");
      return (await fakeAsker().ask(surface, question)) as Awaited<ReturnType<Asker>>;
    };
    const result = await processCheck(store, "2026-12-01", { budgetUsd: 2, concurrency: 1, ask, extract: fakeExtract });
    assert.equal(result.status, "failed");
    assert.equal(result.failed, 1);
    assert.equal(calls, 4);
    const records = await store.records("2026-12-01");
    assert.equal(records.failures.length, 3);
    assert.equal(spendOf(records).unrecorded, 0, "a failed call settles its record");
  });
});

describe("planning", () => {
  test("question ids are stable; jobs go attempt by attempt", () => {
    assert.equal(questionId("Which  tool?"), questionId("which tool?"));
    assert.match(questionId("x"), /^q-[0-9a-f]{8}$/);
    const run = createRun({ id: "c", brands: BRANDS, questions: QUESTIONS.slice(0, 2), plan: [{ surface: "a", attempts: 2, questions: QUESTIONS.slice(0, 2).map((q) => q.id) }, { surface: "b", attempts: 1, questions: [QUESTIONS[0].id] }] });
    assert.deepEqual(
      jobsOf(run).map((job) => job.job),
      [`a/${QUESTIONS[0].id}/1`, `b/${QUESTIONS[0].id}/1`, `a/${QUESTIONS[1].id}/1`, `a/${QUESTIONS[0].id}/2`, `a/${QUESTIONS[1].id}/2`],
    );
  });

  test("continuing a check adds questions and assistants, and removes nothing", () => {
    const run = createRun({ id: "c", brands: BRANDS, questions: QUESTIONS.slice(0, 1), plan: [{ surface: "a", attempts: 1, questions: [QUESTIONS[0].id] }] });
    const merged = mergeRun(run, {
      brands: BRANDS.slice(0, 1),
      questions: QUESTIONS.slice(1, 2),
      plan: [
        { surface: "a", attempts: 2, questions: [QUESTIONS[1].id] },
        { surface: "b", attempts: 1, questions: [QUESTIONS[1].id] },
      ],
    });
    assert.deepEqual(
      merged.questions.map((question) => question.id),
      [QUESTIONS[0].id, QUESTIONS[1].id],
    );
    assert.deepEqual(merged.plan, [
      { surface: "a", attempts: 2, questions: [QUESTIONS[0].id, QUESTIONS[1].id] },
      { surface: "b", attempts: 1, questions: [QUESTIONS[1].id] },
    ]);
    assert.equal(merged.brands.length, 1);
  });

  test("check names and ages", () => {
    const day = new Date(2026, 11, 1, 10);
    assert.equal(newCheckId([], day), "2026-12-01");
    assert.equal(newCheckId(["2026-12-01", "2026-12-01-2"], day), "2026-12-01-3");
    assert.equal(ageInDays({ createdAt: new Date(2026, 10, 24, 23).toISOString() }, day), 7);
    assert.equal(ageInDays({ createdAt: new Date(2026, 10, 25, 1).toISOString() }, day), 6);
  });

  test("the quote: list prices at first, then what earlier answers cost", async () => {
    const run = createRun({ id: "c", brands: BRANDS, questions: QUESTIONS, plan: [{ surface: "openai-luna-web", attempts: 2, questions: QUESTIONS.map((q) => q.id) }] });
    const states = jobStates(run, { calls: [], answers: [], extractions: [], failures: [], damaged: 0 });
    const quote = quoteJobs(states, run.extractModel);
    assert.equal(quote.toAsk, 6);
    assert.equal(quote.maxUsd.toFixed(4), (6 * (worstCaseUsd("gpt-5.6-luna", true) + extractionUsd("gpt-5.6-luna", "worst"))).toFixed(4));
    assert.ok(quote.typicalUsd < quote.maxUsd);
    const history = Object.assign(new Map([["openai-luna-web", { answers: 2, totalUsd: 0.1 }]]), { extractUsd: 0.001 });
    const measured = quoteJobs(states, run.extractModel, history);
    assert.equal(measured.typicalUsd.toFixed(4), (6 * 0.051).toFixed(4));
    assert.equal(measured.perAssistant[0].measured, true);
  });
});

describe("the check lock", () => {
  test("one run at a time; a lock left by a dead process is taken over", async () => {
    const store = freshStore();
    await newCheck(store, ["openai-luna-web"], 1);
    const release = await store.lock("2026-12-01");
    await assert.rejects(store.lock("2026-12-01"), CheckBusy);
    await release();
    const again = await store.lock("2026-12-01");
    await again();

    // A lock from a process that no longer exists.
    fs.mkdirSync(path.dirname(store.lockFile("2026-12-01")), { recursive: true });
    fs.writeFileSync(store.lockFile("2026-12-01"), JSON.stringify({ pid: 2 ** 22 + 12345, host: os.hostname(), at: new Date().toISOString() }));
    const taken = await store.lock("2026-12-01");
    await taken();
    assert.equal(fs.existsSync(store.lockFile("2026-12-01")), false);
  });

  test("check names can't reach outside checks/", () => {
    const store = freshStore();
    assert.throws(() => store.dir("../outside"), /isn't a check name/);
    assert.throws(() => store.dir(".hidden"), /isn't a check name/);
  });
});
