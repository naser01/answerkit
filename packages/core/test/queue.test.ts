import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { getSurface, queueOf } from "../src/surfaces.ts";
import { latestEvidence } from "../src/planning/make.ts";
import { buildProof } from "../src/proof/proof.ts";
import { allPublished } from "../src/publishing/publish.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { reportMarkdown } from "../src/tracking/render.ts";
import { allowance, answersSince, createRun, jobStates, planFromWorkspace, processCheck, quoteJobs, type ProcessOptions } from "../src/tracking/run.ts";
import { questionIdOf } from "../src/workspace/question-id.ts";
import { loadTrend } from "../src/tracking/report.ts";
import { spendOf, stillWaiting } from "../src/tracking/store.ts";
import { loadView } from "../src/tracking/view.ts";
import { runScheduled } from "../src/unattended/run.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { loadWorkspace } from "../src/workspace/load.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-queue-"));
const original = globalThis.fetch;
const KEYS = { DATAFORSEO_LOGIN: "l", DATAFORSEO_PASSWORD: "p", OPENAI_API_KEY: "k" };
const before = Object.fromEntries(Object.keys(KEYS).map((key) => [key, process.env[key]]));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
beforeEach(() => Object.assign(process.env, KEYS));
afterEach(() => {
  globalThis.fetch = original;
  for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key];
  else process.env[key] = value;
});

const PRICE = 0.0012;
type Held = { id: string; path: string; tag: string; keyword: string; state: "waiting" | "ready" | "broken"; listed: boolean };

/** A stand-in for DataForSEO's queue, in the shape its sandbox answers in. */
function queueService() {
  const tasks: Held[] = [];
  const service = {
    tasks,
    /** Runs when a posting arrives, before the reply: throw to lose the reply. */
    onPost: (_count: number) => {},
    lose: false,
    live: 0,
    finish(state: Held["state"] = "ready", which: (task: Held) => boolean = () => true) {
      for (const task of tasks) if (task.state === "waiting" && which(task)) task.state = state;
    },
  };
  const reply = (list: unknown[]) => Response.json({ status_code: 20000, status_message: "Ok.", cost: 0, tasks: list });
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const at = String(url).replace("https://api.dataforseo.com/v3/", "");
    if (at.endsWith("/live/advanced")) {
      service.live += 1;
      return reply([{ status_code: 20000, cost: 0.004, result: [{ markdown: "**Acme Books** is simple.", items: [], sources: null }] }]);
    }
    if (at.endsWith("/task_post")) {
      const posted = JSON.parse(String(init.body)) as { tag: string; keyword: string }[];
      if (service.lose) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
      const made = posted.map((task) => {
        const held: Held = { id: `task-${tasks.length + 1}`, path: at.replace("/task_post", ""), tag: task.tag, keyword: task.keyword, state: "waiting", listed: true };
        tasks.push(held);
        return held;
      });
      service.onPost(made.length);
      return reply(made.map((task) => ({ id: task.id, status_code: 20100, status_message: "Task Created.", cost: PRICE, data: { tag: task.tag }, result: null })));
    }
    if (at.endsWith("/tasks_ready")) {
      const list = tasks.filter((task) => task.path === at.replace("/tasks_ready", "") && task.state !== "waiting" && task.listed);
      return reply([{ status_code: 20000, result: list.map(({ id, tag }) => ({ id, tag })) }]);
    }
    const task = tasks.find((item) => at.endsWith(`/task_get/advanced/${item.id}`));
    if (!task) return reply([{ status_code: 40401, status_message: "Task Not Found.", result: null }]);
    if (task.state === "waiting") return reply([{ id: task.id, status_code: 40602, status_message: "Task In Queue.", result: null }]);
    task.listed = false;
    if (task.state === "broken") return reply([{ id: task.id, status_code: 40102, status_message: "No Search Results.", result: null }]);
    return reply([{ id: task.id, status_code: 20000, cost: 0, result: [{ model: "app", location_code: 2840, markdown: `**Acme Books** suits this: ${task.keyword}`, sources: [{ url: "https://acme.example/", title: "Acme" }], items: [] }] }]);
  }) as typeof fetch;
  return service;
}

let made = 0;
function workspace(assistants: string[], questions = 3, extra = "") {
  const dir = path.join(temp, `ws${++made}`);
  initWorkspace(dir, { site: "https://acme.example" });
  const file = path.join(dir, "answerkit.yaml");
  const text = fs.readFileSync(file, "utf8").replace(/^assistants:\n(  - .*\n)+/m, `assistants:\n${assistants.map((key) => `  - ${key}\n`).join("")}`).replace("answers_per_question: 2", "answers_per_question: 1").replace("write: [monday, thursday]", "write: []").replace("track: [monday]", "track: daily");
  fs.writeFileSync(file, extra ? text.replace(/^caps:\n/m, `caps:\n  ${extra}\n`) : text);
  fs.writeFileSync(path.join(dir, "profile.yaml"), "name: Acme Books\nsite: https://acme.example\ndomains: [acme.example]\nlanguages: [en]\n");
  fs.writeFileSync(path.join(dir, "competitors.yaml"), "competitors:\n  - name: Bolt Ledger\n");
  fs.writeFileSync(path.join(dir, "questions.yaml"), `questions:\n${Array.from({ length: questions }, (_, index) => `  - text: "Question number ${index + 1}?"\n`).join("")}`);
  return dir;
}
const at = (day: number, hour = 7, minute = 0) => new Date(2026, 11, day, hour, minute);
const extract: ProcessOptions["extract"] = async () => ({ mentions: [{ name: "Acme Books", kind: "software", recommended: true, snippet: "" }], costUsd: 0.001 });

async function check(dir: string, options: { now?: Date } = {}) {
  const store = new FileCheckStore(dir);
  const now = options.now ?? at(1);
  const run = createRun({ id: "one", now, ...planFromWorkspace(loadWorkspace(dir)) });
  await store.saveCheck(run);
  return { store, run, go: (more: Partial<ProcessOptions> = {}) => processCheck(store, "one", { budgetUsd: 1, extract, now: () => now, queue: {}, ...more }) };
}
const answerCalls = async (store: FileCheckStore, id = "one") => (await store.records(id)).calls.filter((call) => call.stage === "answer");

describe("questions asked through a provider's queue", () => {
  test("posted in one go for less, collected as they come, with one paid call a question", async () => {
    const service = queueService();
    const { store, go } = await check(workspace(["chatgpt-app", "google-ai-mode"]));
    let looks = 0;
    const timer = setInterval(() => (++looks === 2 ? service.finish() : null), 10);
    // Google's answer has another shape: that one isn't given here, so it fails for want of an answer.
    const result = await go({ only: ["chatgpt-app"], queue: { waitMs: 5000, pollMs: 15 } });
    clearInterval(timer);
    assert.deepEqual([result.asked, result.parsed, service.live], [3, 3, 0]);
    const records = await store.records("one");
    assert.equal((await answerCalls(store)).length, 3);
    assert.deepEqual(records.answers.map((answer) => [answer.costUsd, answer.costSource, answer.citations.length]), [[PRICE, "provider", 1], [PRICE, "provider", 1], [PRICE, "provider", 1]]);
    assert.ok(records.posted!.every((item) => item.task && item.locale?.code === 2840 && item.costUsd === PRICE));
    assert.ok(Math.abs(result.spentUsd - 3 * (PRICE + 0.001)) < 1e-9);
  });

  test("cut off after posting: the next run collects without posting or paying again", async () => {
    const service = queueService();
    const { store, run, go } = await check(workspace(["gemini-app"]));
    const first = await go();
    assert.deepEqual([first.status, first.posted, first.asked], ["running", 3, 0]);
    assert.match(first.reason!, /3 answer\(s\) are still to come from the queue; the next run collects them/);
    assert.deepEqual(jobStates(run, await store.records("one")).map((job) => job.state), ["posted", "posted", "posted"]);
    // Looked for while they're still waiting: nothing is posted again.
    assert.equal((await go()).posted, 3);
    service.finish();
    const second = await go();
    assert.deepEqual([second.status, second.asked, second.remaining], ["done", 3, 0]);
    assert.equal(service.tasks.length, 3, "posted once");
    assert.equal((await answerCalls(store)).length, 3, "one paid call a question");
    const { total } = spendOf(await store.records("one"));
    assert.ok(Math.abs(total - 3 * (PRICE + 0.001)) < 1e-9);
    assert.ok(Math.abs(first.spentUsd + second.spentUsd - total) < 0.002, "what the runs say adds up to about what it cost");
  });

  test("cut off before the queue's numbers were written: found by the call's own id", async () => {
    const service = queueService();
    const { store, go } = await check(workspace(["chatgpt-app"]));
    service.onPost = () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    };
    const first = await go();
    assert.equal(first.posted, 3);
    assert.equal((await store.records("one")).posted, undefined, "nobody confirmed them");
    assert.deepEqual((await store.records("one")).failures, []);
    service.finish();
    const second = await go();
    assert.deepEqual([second.status, second.asked], ["done", 3]);
    assert.deepEqual([service.tasks.length, (await answerCalls(store)).length], [3, 3]);
  });

  test("a posting that never arrived is made again once the queue has had time to list it, not before", async () => {
    const service = queueService();
    const { store, go } = await check(workspace(["chatgpt-app"], 1), { now: at(1, 7) });
    service.lose = true;
    assert.equal((await go()).posted, 1);
    service.lose = false;
    await go({ now: () => at(1, 7, 30) });
    assert.equal(service.tasks.length, 0, "it may still be on its way");
    await go({ now: () => at(1, 9) });
    assert.equal(service.tasks.length, 1);
    // The first one may have been charged: it stays counted at its most.
    const records = await store.records("one");
    assert.deepEqual(records.failures.map((failure) => [failure.charged, failure.final]), [[true, undefined]]);
    assert.ok(Math.abs(spendOf(records).unrecorded - 2 * PRICE * 1.5) < 1e-9);
  });

  test("no connection: nothing was sent, so nothing is counted and it's posted again", async () => {
    const service = queueService();
    const fetching = globalThis.fetch;
    let refused = 0;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (String(url).endsWith("/task_post") && ++refused <= 1) return Response.json({ status_code: 40000, status_message: "Try later." }, { status: 400 });
      return fetching(url, init);
    }) as typeof fetch;
    const { store, go } = await check(workspace(["chatgpt-app"], 2));
    const result = await go();
    assert.deepEqual([result.posted, service.tasks.length], [2, 2]);
    const records = await store.records("one");
    assert.equal(records.failures.length, 2);
    assert.ok(Math.abs(spendOf(records).total - 2 * PRICE * 1.5) < 1e-9, "the refused ones cost nothing");
  });

  test("the account out of money: said once, and left for the next run", async () => {
    queueService();
    const fetching = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => (String(url).endsWith("/task_post") ? Response.json({ status_code: 40200, status_message: "Payment Required." }, { status: 402 }) : fetching(url, init))) as typeof fetch;
    const { store, go } = await check(workspace(["chatgpt-app"], 2));
    const lines: string[] = [];
    const result = await go({ log: (line) => lines.push(line) });
    assert.equal(result.status, "stopped");
    assert.match(result.reason!, /has no credit left; 2 answer\(s\) left/);
    assert.equal(lines.filter((line) => line.startsWith("STOPPED")).length, 1);
    assert.equal(spendOf(await store.records("one")).total, 0);
  });

  test("posted questions count at their most against the caps until they settle", async () => {
    const service = queueService();
    const dir = workspace(["chatgpt-app"]);
    const { store, go } = await check(dir);
    const surface = getSurface("chatgpt-app");
    const most = queueOf(surface)!.worstUsd(surface);
    await go();
    const caps = { perRunUsd: 2, perMonthUsd: 10 };
    const left = async () => {
      const records = await store.records("one");
      return allowance({ caps, check: records, all: [records], now: at(1) }).check.spentUsd;
    };
    assert.ok(Math.abs((await left()) - 3 * most) < 1e-9);
    service.finish();
    await go();
    assert.ok(Math.abs((await left()) - 3 * (PRICE + 0.001)) < 1e-9);
  });

  test("the budget holds for what's posted and its reading; the rest is posted as earlier ones settle", async () => {
    const service = queueService();
    const { store, go } = await check(workspace(["chatgpt-app"], 6));
    let largest = 0;
    let open = 0;
    service.onPost = (count) => {
      open += count;
      largest = Math.max(largest, open);
      setTimeout(() => {
        service.finish();
        open = 0;
      }, 5);
    };
    const { maxUsd } = quoteJobs(jobStates((await store.loadCheck("one"))!, await store.records("one")), "gpt-5.6-luna", undefined, { queued: true });
    const budget = maxUsd * 0.55;
    const result = await go({ budgetUsd: budget, queue: { waitMs: 5000, pollMs: 10 } });
    assert.equal(largest, 3);
    assert.deepEqual([result.status, result.asked], ["done", 6]);
    assert.ok(result.spentUsd <= budget);
    // With room for none, it says so and posts nothing.
    const { go: poor } = await check(workspace(["chatgpt-app"], 2));
    const none = await poor({ budgetUsd: 0.001 });
    assert.match(none.reason!, /spending cap/);
  });

  test("a question never answered is a failure, never an answer that names nobody, and isn't asked again", async () => {
    const service = queueService();
    const dir = workspace(["chatgpt-app"]);
    const { store, run, go } = await check(dir);
    await go();
    service.finish("ready", (task) => /number 1/.test(task.keyword));
    const late = await go({ now: () => at(2) });
    assert.deepEqual([late.status, late.asked, late.failed, late.remaining], ["done", 1, 2, 0]);
    assert.match((await store.loadCheck("one"))!.notes!, /2 answer\(s\) never came, and are left out/);
    const records = await store.records("one");
    assert.deepEqual(jobStates(run, records).map((job) => job.state), ["done", "failed", "failed"]);
    assert.ok(records.failures.every((failure) => failure.final && failure.charged && /No answer came within 12 hours/.test(failure.error)));
    const view = (await loadView(store, "one", at(2)))!;
    assert.deepEqual([view.report.totals.named, view.report.totals.answers], [1, 1]);
    assert.deepEqual(view.dashboard.health.map(({ expected, collected, failed, waiting }) => ({ expected, collected, failed, waiting })), [{ expected: 3, collected: 1, failed: 2, waiting: 0 }]);
    assert.match(reportMarkdown(view), /1 of 1/);
    // Again: nothing to do, nothing posted.
    await go({ now: () => at(3) });
    assert.equal(service.tasks.length, 3);
  });

  test("a question the queue couldn't answer is posted again, three times at most", async () => {
    const service = queueService();
    const { store, go } = await check(workspace(["chatgpt-app"], 1));
    service.onPost = () => setTimeout(() => service.finish("broken"), 2);
    const result = await go({ queue: { waitMs: 3000, pollMs: 10 } });
    assert.deepEqual([result.status, service.tasks.length], ["failed", 3]);
    assert.ok((await store.records("one")).failures.every((failure) => /No Search Results/.test(failure.error)));
  });

  test("the others are asked while the queue's wait; told to stop, it leaves them for the next run", async () => {
    const service = queueService();
    const { go } = await check(workspace(["chatgpt-app"], 2));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    const started = Date.now();
    const result = await go({ signal: controller.signal, queue: { waitMs: 60_000, pollMs: 60_000 } });
    assert.ok(Date.now() - started < 5000);
    assert.deepEqual([result.posted, service.tasks.length], [2, 2]);
  });

  test("without a queue asked for, everything is asked at once, at the live price", async () => {
    const service = queueService();
    const { go } = await check(workspace(["chatgpt-app"], 2));
    const result = await go({ queue: undefined });
    assert.deepEqual([result.status, service.live, service.tasks.length], ["done", 2, 0]);
  });

  test("quoted at the queue's price, whatever earlier answers cost", async () => {
    const { store, run } = await check(workspace(["chatgpt-app"], 2));
    const states = jobStates(run, await store.records("one"));
    const history = new Map([["chatgpt-app", { answers: 10, totalUsd: 0.04 }]]);
    const live = quoteJobs(states, run.extractModel, history);
    const queued = quoteJobs(states, run.extractModel, history, { queued: true });
    assert.ok(Math.abs(live.typicalUsd - queued.typicalUsd - 2 * (0.004 - PRICE)) < 1e-9);
    assert.deepEqual([live.perAssistant[0].queued, queued.perAssistant[0].queued, queued.perAssistant[0].measured], [undefined, true, false]);
  });
});

describe("the month's ceiling on answers", () => {
  test("stops a check before it sends, counting what's still in a queue", async () => {
    const service = queueService();
    const dir = workspace(["chatgpt-app"], 3, "answers_per_month: 4");
    const options = { extract, writer: null, fetcher: async () => ({ url: "", status: 404, html: "" }) as never, envFile: null, queue: { waitMs: 0 } };
    assert.equal(loadWorkspace(dir).settings.caps.answersPerMonth, 4);
    const first = await runScheduled(dir, { ...options, now: at(1) });
    assert.match(first.steps.find((step) => step.job === "check")!.detail, /3 answer\(s\) are still to come/);
    // The next day: 3 are used, so 1 more is posted.
    service.finish();
    const second = await runScheduled(dir, { ...options, now: at(2) });
    assert.equal(service.tasks.length, 4);
    assert.deepEqual(second.steps.filter((step) => step.job === "check").map((step) => [step.check, step.outcome]), [["2026-12-01", "done"], ["2026-12-02", "stopped"]]);
    // The day after, nothing is sent at all.
    service.finish();
    const third = await runScheduled(dir, { ...options, now: at(3) });
    assert.match(third.steps.filter((step) => step.job === "check").at(-1)!.detail, /this month's ceiling on answers is reached \(4 of 4\)/);
    assert.equal(service.tasks.length, 4);
    // It counts by calendar month.
    const next = await runScheduled(dir, { ...options, now: new Date(2027, 0, 2, 7) });
    assert.equal(service.tasks.length, 7, next.steps.map((step) => step.detail).join("; "));
  });

  test("a call that surely sent nothing isn't an answer; one that may have been paid for is", () => {
    const call = (id: string, more = {}) => ({ call: id, job: `s/${id}/1`, stage: "answer" as const, at: "2026-12-05T10:00:00Z", maxUsd: 1, ...more });
    const failure = (id: string, more = {}) => ({ call: id, job: `s/${id}/1`, stage: "answer" as const, at: "2026-12-05T10:00:00Z", error: "x", ...more });
    const records = { calls: [call("a"), call("b"), call("c", { queued: true }), call("d", { at: "2026-11-30T10:00:00Z" })], answers: [], extractions: [], failures: [failure("a"), failure("b", { charged: true })], damaged: 0 };
    assert.equal(answersSince(records, new Date("2026-12-01T00:00:00Z")), 2);
  });
});

describe("a run a day, or several", () => {
  const steps = (report: Awaited<ReturnType<typeof runScheduled>>) => report.steps.filter((step) => step.job === "check").map((step) => `${step.check ?? "-"} ${step.outcome}`);
  const options = { extract, writer: null, fetcher: async () => ({ url: "", status: 404, html: "" }) as never, envFile: null, queue: { waitMs: 0 } };

  test("each day collects what the day before posted, then posts its own", async () => {
    const service = queueService();
    const dir = workspace(["chatgpt-app"], 2);
    assert.deepEqual(steps(await runScheduled(dir, { ...options, now: at(1) })), ["2026-12-01 stopped"]);
    service.finish();
    assert.deepEqual(steps(await runScheduled(dir, { ...options, now: at(2) })), ["2026-12-01 done", "2026-12-02 stopped"]);
    service.finish();
    assert.deepEqual(steps(await runScheduled(dir, { ...options, now: at(2, 9) })), ["2026-12-02 done"], "a second run the same day only collects");
    assert.equal(service.tasks.length, 4);
    const store = new FileCheckStore(dir);
    const { answers } = await store.records("2026-12-01");
    assert.ok(answers.every((answer) => answer.at === at(1).toISOString()), "an answer belongs to the day it was asked");
  });

  test("a check with answers still to come is nobody's latest: not in the trend, a plan, a proof or the before of a page", async () => {
    const service = queueService();
    const dir = workspace(["chatgpt-app", "gemini-app"], 2);
    service.onPost = () => service.finish();
    await runScheduled(dir, { ...options, queue: { waitMs: 3000, pollMs: 5 }, now: at(1) });
    service.onPost = () => {};
    await runScheduled(dir, { ...options, now: at(2) });
    service.finish("ready", (task) => task.path.includes("chat_gpt"));
    await runScheduled(dir, { ...options, now: at(2, 9) });
    const store = new FileCheckStore(dir);
    const latest = (await store.loadCheck("2026-12-02"))!;
    const records = await store.records("2026-12-02");
    assert.deepEqual([records.answers.length, stillWaiting(latest, records)], [2, true]);
    const seen = async () => [(await loadTrend(store)).at(-1)!.id, (await latestEvidence(dir)).report!.check.id, (await buildProof(dir, at(2))).checks.at(-1)!.id];
    assert.deepEqual(await seen(), ["2026-12-01", "2026-12-01", "2026-12-01"]);
    service.finish();
    await runScheduled(dir, { ...options, now: at(2, 12) });
    assert.deepEqual(await seen(), ["2026-12-02", "2026-12-02", "2026-12-02"]);
  });

  test("a page's re-check still in the queue is collected the next day, not asked again", async () => {
    const service = queueService();
    const dir = workspace(["chatgpt-app"], 2);
    const settings = path.join(dir, "answerkit.yaml");
    fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace("track: daily", "track: [rechecks]"));
    const [question] = loadWorkspace(dir).questions;
    fs.mkdirSync(path.join(dir, "content", "a-page"), { recursive: true });
    fs.writeFileSync(path.join(dir, "content", "a-page", "publish.json"), JSON.stringify({
      piece: "a-page", publishDate: "2026-11-24", targets: {}, live: { url: "https://acme.example/a", date: "2026-11-24", indexnow: null },
      baseline: [{ question: question.text, questionId: questionIdOf(question), named: 0, total: 1, check: null }],
      rechecks: [{ weeks: 1, due: "2026-12-01" }],
    }));
    assert.deepEqual(steps(await runScheduled(dir, { ...options, now: at(1) })), ["2026-12-01 stopped"]);
    service.finish();
    assert.deepEqual(steps(await runScheduled(dir, { ...options, now: at(2) })), ["2026-12-01 done"]);
    assert.equal(service.tasks.length, 2);
    assert.equal(allPublished(dir)[0].rechecks[0].check, "2026-12-01");
  });

  test("a check cut off yesterday doesn't take today's place when tracking daily", async () => {
    const service = queueService();
    const dir = workspace(["chatgpt-app"], 2, "answers_per_month: 100");
    service.lose = true;
    await runScheduled(dir, { ...options, now: at(1) });
    service.lose = false;
    const second = steps(await runScheduled(dir, { ...options, now: at(2) }));
    assert.deepEqual(second, ["2026-12-01 done", "2026-12-02 stopped"]);
    assert.equal(service.tasks.length, 2, "yesterday's lost questions aren't asked today under yesterday's date");
  });

  test("two times of day make two checks; a second start in one window does nothing", async () => {
    const service = queueService();
    const dir = workspace(["chatgpt-app"], 1);
    const file = path.join(dir, "answerkit.yaml");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("track: daily", 'times: ["7:00", 19:00]\n  track: daily'));
    assert.deepEqual(loadWorkspace(dir).settings.schedule.times, ["07:00", "19:00"]);
    const start = async (hour: number, minute = 0) => {
      service.finish();
      return steps(await runScheduled(dir, { ...options, queue: { waitMs: 2000, pollMs: 5 }, now: at(1, hour, minute) }));
    };
    service.onPost = () => setTimeout(() => service.finish(), 1);
    assert.deepEqual(await start(6, 59), [], "before the first time");
    assert.deepEqual(await start(7, 1), ["2026-12-01 done"]);
    assert.deepEqual(await start(7, 30), []);
    assert.deepEqual(await start(18, 59), []);
    assert.deepEqual(await start(19), ["2026-12-01-2 done"]);
    assert.deepEqual(await start(23), []);
    assert.equal(service.tasks.length, 2);
    assert.deepEqual(await new FileCheckStore(dir).listChecks(), ["2026-12-01", "2026-12-01-2"]);
  });

  test("two starts at the same moment: one check, asked once", async () => {
    const service = queueService();
    const dir = workspace(["chatgpt-app"], 2);
    const reports = await Promise.all([runScheduled(dir, { ...options, now: at(1) }), runScheduled(dir, { ...options, now: at(1) })]);
    assert.equal(service.tasks.length, 2);
    assert.deepEqual(await new FileCheckStore(dir).listChecks(), ["2026-12-01"]);
    assert.equal(reports.flatMap(steps).filter((step) => step.endsWith("stopped")).length, 1);
  });
});
