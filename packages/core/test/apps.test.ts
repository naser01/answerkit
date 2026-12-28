import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { runDoctor } from "../src/doctor.ts";
import { APP_PRICE, askApp } from "../src/providers/dataforseo.ts";
import { askedFrom, getSurface, headlineMode, modeOf, typicalFor, worstCaseFor } from "../src/surfaces.ts";
import { dashboardHtml } from "../src/tracking/dashboard-html.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { reportMarkdown } from "../src/tracking/render.ts";
import { createRun, planFromWorkspace, processCheck } from "../src/tracking/run.ts";
import { loadView } from "../src/tracking/view.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { loadWorkspace } from "../src/workspace/load.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-apps-"));
const original = globalThis.fetch;
after(() => fs.rmSync(temp, { recursive: true, force: true }));
beforeEach(() => {
  process.env.DATAFORSEO_LOGIN = "l";
  process.env.DATAFORSEO_PASSWORD = "p";
});
afterEach(() => {
  globalThis.fetch = original;
  delete process.env.DATAFORSEO_LOGIN;
  delete process.env.DATAFORSEO_PASSWORD;
});

type Task = Record<string, unknown>;
/** The replies' shape is the sandbox's, as it answered on 28 December 2026; the words are made up. */
const envelope = (se: string, task: Task, result: unknown, status = { status_code: 20000, status_message: "Ok." }) =>
  Response.json({ version: "0.1", status_code: 20000, status_message: "Ok.", cost: 0.004, tasks_count: 1, tasks_error: 0, tasks: [{ id: "t", ...status, cost: 0.004, path: ["v3", "ai_optimization", se, "llm_scraper", "live", "advanced"], data: { se, ...task }, result: result ? [result] : null }] });
const image = "![Bolt Ledger's dashboard](https://images.example/p3-Bolt?purpose=fullsize)";
const source = (url: string, title: string) => ({ type: "chat_gpt_source", title, snippet: null, domain: new URL(url).hostname, url, thumbnail: null, source_name: title, publication_date: null, markdown: null });
const found = (url: string) => ({ type: "chatgpt_search_result", url, domain: new URL(url).hostname, title: "A page", description: "…", breadcrumb: "a" });
const chatgpt = (task: Task) =>
  envelope("chat_gpt", task, {
    keyword: task.keyword, location_code: task.location_code ?? 2840, language_code: task.language_code, model: "gpt-6", check_url: "https://chatgpt.com/", datetime: "2026-12-28 10:00:00 +00:00",
    markdown: `# Bookkeeping for shops\n${image}${image}\n\n**Acme Books** is the simplest to start with.`,
    search_results: [found("https://reviews.example/best?utm_source=chatgpt.com"), found("https://reviews.example/best?utm_source=chatgpt.com"), found("https://acme.example/pricing?utm_source=chatgpt.com"), found("https://forum.example/t/1")],
    sources: [source("https://reviews.example/best?utm_source=chatgpt.com", "Best bookkeeping")],
    fan_out_queries: ["best bookkeeping software online shops 2026", "Acme Books pricing"],
    brand_entities: null, se_results_count: 0, item_types: ["chat_gpt_text", "chat_gpt_images"], items_count: 2,
    items: [{ type: "chat_gpt_text", rank_group: 1, rank_absolute: 1, markdown: "# Bookkeeping for shops\n", sources: null, brand_entities: null }, { type: "chat_gpt_images", rank_group: 1, rank_absolute: 2, markdown: image, items: [] }],
  });
const gemini = (task: Task) =>
  envelope("gemini", task, {
    keyword: task.keyword, location_code: task.location_code ?? 2840, language_code: task.language_code, model: "3.5 Flash-Lite", datetime: "2026-12-28 10:00:00 +00:00",
    markdown: `**Acme Books** suits small shops.\n\n${image}\n\n---\n\nIt has a free plan.`,
    sources: null, se_results_count: 0, item_types: ["gemini_text"], items_count: 1,
    items: [{ type: "gemini_text", rank_group: 1, rank_absolute: 1, markdown: "**Acme Books** suits small shops.", original_text: "Acme Books suits small shops.", sources: [{ type: "gemini_source", url: "https://acme.example/", title: "Acme Books" }] }],
  });

function answering() {
  const sent: { url: string; task: Task }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const task = JSON.parse(String(init.body))[0] as Task;
    sent.push({ url: String(url), task });
    return String(url).includes("/chat_gpt/") ? chatgpt(task) : gemini(task);
  }) as typeof fetch;
  return sent;
}

describe("the ChatGPT and Gemini apps, through DataForSEO", () => {
  test("ChatGPT: the text without its pictures, the pages cited, the searches and every page they gave", async () => {
    const sent = answering();
    const answer = await askApp("chatgpt-app", "What takes 20% less time, a+b or QuickBooks?");
    assert.equal(sent[0].url, "https://api.dataforseo.com/v3/ai_optimization/chat_gpt/llm_scraper/live/advanced");
    assert.deepEqual(sent[0].task, { keyword: "What takes 20%25 less time, a%2Bb or QuickBooks?", location_name: "United States", language_code: "en" });
    assert.equal(answer.text, "# Bookkeeping for shops\n\n**Acme Books** is the simplest to start with.");
    assert.deepEqual(answer.citations, [{ url: "https://reviews.example/best", domain: "reviews.example", title: "Best bookkeeping" }]);
    assert.deepEqual(answer.raw.searches, [{ queries: ["best bookkeeping software online shops 2026", "Acme Books pricing"], sources: ["https://reviews.example/best", "https://acme.example/pricing", "https://forum.example/t/1"] }]);
    assert.deepEqual([answer.model, answer.searchCalls, answer.costUsd, answer.costSource], ["gpt-6", 2, 0.004, "provider"]);
  });

  test("Gemini: the text and its sources; it doesn't say what it searched, so nothing is said", async () => {
    answering();
    const answer = await askApp("gemini-app", "Which bookkeeping app is best?");
    assert.equal(answer.text, "**Acme Books** suits small shops.\n\n---\n\nIt has a free plan.");
    assert.deepEqual(answer.citations.map((page) => page.url), ["https://acme.example/"]);
    assert.deepEqual([answer.model, answer.searchCalls, "searches" in answer.raw], ["3.5 Flash-Lite", 0, false]);
  });

  test("a source's mark isn't the answer naming a site; one page cited for two passages is one page", async () => {
    globalThis.fetch = (async () =>
      envelope("gemini", {}, {
        markdown: "**Acme Books** is simple.[bolt.example](https://www.bolt.example/blog#:~:text=Bolt%20Ledger%20is) See [its prices](https://acme.example/pricing?utm_source=chatgpt.com).",
        sources: [{ url: "https://www.bolt.example/blog#:~:text=one", title: "Bolt" }, { url: "https://www.bolt.example/blog#:~:text=two", title: "Bolt" }],
        items: [],
      })) as typeof fetch;
    const answer = await askApp("gemini-app", "Q?");
    assert.equal(answer.text, "**Acme Books** is simple. See [its prices](https://acme.example/pricing).");
    assert.deepEqual(answer.citations.map((page) => page.url), ["https://www.bolt.example/blog"]);
  });

  test("asked again only when no connection opened; anything that may have been paid for isn't", async () => {
    let calls = 0;
    const failing = (code: string, times: number) =>
      (async (_url: string, init: RequestInit) => {
        calls += 1;
        if (calls <= times) throw Object.assign(new TypeError("fetch failed"), { cause: { code } });
        return gemini(JSON.parse(String(init.body))[0]);
      }) as typeof fetch;
    globalThis.fetch = failing("UND_ERR_CONNECT_TIMEOUT", 1);
    assert.match((await askApp("gemini-app", "Q?")).text, /Acme Books/);
    assert.equal(calls, 2);
    calls = 0;
    globalThis.fetch = failing("ECONNRESET", 1);
    await assert.rejects(askApp("gemini-app", "Q?"), /fetch failed/);
    assert.equal(calls, 1);
  });

  test("no answer, a refused field and an account not verified are failures, never an answer that names nobody", async () => {
    globalThis.fetch = (async () => envelope("gemini", {}, { markdown: image, items: [], sources: null })) as typeof fetch;
    await assert.rejects(askApp("gemini-app", "Q?"), /Gemini gave no answer/);
    globalThis.fetch = (async () => envelope("chat_gpt", {}, null, { status_code: 40501, status_message: "Invalid Field: 'location_code'." })) as typeof fetch;
    await assert.rejects(askApp("chatgpt-app", "Q?"), /Invalid Field: 'location_code'/);
    globalThis.fetch = (async () => Response.json({ status_code: 40104, status_message: "Please verify your account." }, { status: 403 })) as typeof fetch;
    await assert.rejects(askApp("chatgpt-app", "Q?"), /has to be verified/);
  });

  test("counted as the app, priced by the answer, and asked from the question's country, the check's, or the keywords'", () => {
    const DE = { country: "DE", region: "Berlin", city: "Berlin", language: null };
    const locale = { location: "London,England,United Kingdom", language: "en" };
    for (const key of ["chatgpt-app", "gemini-app"]) {
      const surface = getSurface(key);
      assert.equal(modeOf(key), "app");
      assert.deepEqual([typicalFor(surface), worstCaseFor(surface)], [APP_PRICE, APP_PRICE * 1.5]);
      assert.deepEqual(askedFrom(surface, { locale, own: DE, language: "de" }), { market: { country: "DE", region: null, city: null, language: "de" }, locale: { location: "Germany", language: "de", code: 2276 }, use: "taken" });
      assert.deepEqual([askedFrom(surface, { locale, market: DE }).locale?.code, askedFrom(surface, { locale, market: DE }).use], [2276, "taken"]);
      assert.deepEqual(askedFrom(surface, { locale }), { market: null, locale: { location: "United Kingdom", language: "en", code: 2826 }, use: null });
      assert.equal(askedFrom(surface, { locale, own: { ...DE, country: "CU" } }).use, "ignored");
    }
    assert.equal(headlineMode(["openai-luna-web", "chatgpt-app"]), "app");
  });

  test("a check of both: stored, read, and in the report with the app's own searches, apart from the API", async () => {
    const dir = path.join(temp, "ws");
    initWorkspace(dir, { site: "https://acme.example" });
    const file = path.join(dir, "answerkit.yaml");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^assistants:\n(  - .*\n)+/m, "assistants:\n  - chatgpt-app\n  - gemini-app\n"));
    fs.writeFileSync(path.join(dir, "profile.yaml"), "name: Acme Books\nsite: https://acme.example\ndomains: [acme.example]\nlanguages: [en]\n");
    fs.writeFileSync(path.join(dir, "competitors.yaml"), "competitors:\n  - name: Bolt Ledger\n");
    fs.writeFileSync(path.join(dir, "questions.yaml"), 'questions:\n  - text: "Which bookkeeping app is best for online shops?"\n');
    const sent = answering();
    const store = new FileCheckStore(dir);
    const run = createRun({ id: "2026-12-28", now: new Date("2026-12-28T10:00:00Z"), ...planFromWorkspace(loadWorkspace(dir), { answers: 1 }) });
    await store.saveCheck(run);
    const result = await processCheck(store, run.id, { budgetUsd: 1, extract: async () => ({ mentions: [{ name: "Acme Books", role: "self", recommended: true, position: 1 }], named: true, position: 1, costUsd: 0 }) as never });
    assert.equal(result.status, "done");
    assert.ok(sent.every((call) => call.task.location_code === 2840));
    const view = (await loadView(store, run.id, new Date("2026-12-28T12:00:00Z")))!;
    const d = view.dashboard!;
    assert.deepEqual(d.totals.assistants, ["ChatGPT", "Gemini"]);
    assert.deepEqual([d.searches.total, d.searches.answersFrom], [2, ["ChatGPT"]]);
    // Read without being cited, by ChatGPT; cited by Gemini.
    assert.deepEqual(d.sources.own.map((page) => [page.url, page.cited, page.read]), [["https://acme.example/", 1, 0], ["https://acme.example/pricing", 0, 1]]);
    const markdown = reportMarkdown(view);
    assert.match(markdown, /2 searches in 1 answers?, from ChatGPT\. Other assistants don't say what they searched\./);
    assert.match(markdown, /Read from the product people use, through a data provider: The ChatGPT app as people see it/);
    assert.doesNotMatch(markdown, /Answers come from the assistants' APIs/);
    assert.match(dashboardHtml(d, null), /best bookkeeping software online shops 2026/);
  });

  test("doctor proposes them to someone whose DataForSEO login works, until one is chosen", async () => {
    globalThis.fetch = (async () => Response.json({ status_code: 20000, tasks: [{ result: [{ money: { balance: 5 } }] }] })) as typeof fetch;
    const dir = path.join(temp, "doc");
    initWorkspace(dir, { site: "https://acme.example" });
    const ids = async () => (await runDoctor({ dir, online: true })).findings.map((item) => item.id);
    assert.ok((await ids()).includes("apps"));
    const file = path.join(dir, "answerkit.yaml");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^assistants:\n/m, "assistants:\n  - chatgpt-app\n"));
    assert.ok(!(await ids()).includes("apps"));
  });
});
