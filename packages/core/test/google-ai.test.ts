import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, test } from "node:test";
import { runDoctor } from "../src/doctor.ts";
import { askGoogle, NO_AI_OVERVIEW, QUEUED_PRICES } from "../src/providers/dataforseo.ts";
import { askOn, isAvailable, keyNameFor, queueOf, SURFACES, typicalFor, worstCaseFor } from "../src/surfaces.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { reportMarkdown } from "../src/tracking/render.ts";
import { createRun, planFromWorkspace, processCheck } from "../src/tracking/run.ts";
import { loadView } from "../src/tracking/view.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { loadWorkspace } from "../src/workspace/load.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-google-"));
const original = globalThis.fetch;
after(() => fs.rmSync(temp, { recursive: true, force: true }));
afterEach(() => {
  globalThis.fetch = original;
  delete process.env.DATAFORSEO_LOGIN;
  delete process.env.DATAFORSEO_PASSWORD;
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A DataForSEO reply: an AI answer with nested references, or none. */
function reply(answer: boolean, cost = 0.004) {
  const items: Record<string, unknown>[] = [{ type: "organic", rank_group: 1, url: "https://bolt.example/", domain: "bolt.example", title: "Bolt" }];
  if (answer) {
    items.unshift({
      type: "ai_overview",
      markdown: "**Acme Books** and Bolt Ledger both keep the books of online shops.",
      items: [{ type: "ai_overview_element", title: "Options", text: "Acme Books", references: [{ type: "ai_overview_reference", source: "Acme", domain: "acme.example", url: "https://acme.example/pricing?utm_source=x", title: "Acme pricing" }, { type: "ai_overview_reference", source: "Bolt", domain: "bolt.example", url: "https://bolt.example/", title: "Bolt" }] }],
    });
  }
  return json({ status_code: 20000, cost, tasks: [{ status_code: 20000, cost, result: [{ items }] }] });
}

describe("Google's AI answers through DataForSEO", () => {
  test("through the queue: the same question and the same answer as asked at once, % and + kept", async () => {
    const question = "Which tool takes 20% less time, a+b?";
    for (const kind of ["google-ai-overview", "google-ai-mode"] as const) {
      const sent: { path: string; body?: Record<string, unknown>[] }[] = [];
      globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
        const at = String(url).replace("https://api.dataforseo.com/v3/", "");
        sent.push({ path: at, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
        if (at.endsWith("task_post")) return json({ status_code: 20000, tasks: [{ id: "t1", status_code: 20100, cost: QUEUED_PRICES[kind], data: { tag: "ref1" } }] });
        if (at.endsWith("tasks_ready")) return json({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ id: "t1", tag: "ref1" }] }] });
        return reply(true, 0);
      }) as typeof fetch;
      Object.assign(process.env, { DATAFORSEO_LOGIN: "l", DATAFORSEO_PASSWORD: "p" });
      const surface = SURFACES[kind];
      const queue = queueOf(surface)!;
      const [posted] = await queue.post(surface, [{ ref: "ref1", question, market: null }]);
      assert.ok(!(posted instanceof Error));
      const base = `serp/google/${kind === "google-ai-mode" ? "ai_mode" : "organic"}`;
      assert.equal(sent[0].path, `${base}/task_post`);
      const { tag, priority, ...task } = sent[0].body![0];
      assert.deepEqual([tag, priority, task.keyword], ["ref1", 1, "Which tool takes 20%25 less time, a%2Bb?"]);
      const live = await askGoogle(kind, question, { login: "l", password: "p" });
      const asked = sent.at(-1)!;
      assert.equal(asked.path, `${base}/live/advanced`);
      assert.deepEqual(asked.body![0], task, "the same task either way");
      const [got] = await queue.collect(surface, [{ ref: "ref1", task: "t1", question, look: true }]);
      const { answer } = got as { answer: typeof live };
      assert.equal(answer.text, live.text);
      assert.deepEqual(answer.citations, live.citations);
    }
  });

  test("Google's highlighting isn't part of the answer's text", async () => {
    const ask = async (markdown: string) =>
      (await askGoogle("google-ai-mode", "Which tool?", { login: "l", password: "p", fetcher: (async () => json({ status_code: 20000, tasks: [{ status_code: 20000, cost: 0.004, result: [{ items: [{ type: "ai_overview", markdown }] }] }] })) as typeof fetch })).text;
    assert.equal(await ask("[Highlight start] **Acme** [Highlight end] is best."), "**Acme** is best.");
    assert.equal(await ask("Tools such as  [Highlight start] **Acme**, **Bolt** [Highlight end] —they skip it.\n\n- [Highlight start]Acme[Highlight end]: fast"), "Tools such as **Acme**, **Bolt** —they skip it.\n\n- Acme: fast");
  });

  test("AI Mode: the answer's text and its references, from where the check says", async () => {
    const requests: { url: string; body: Record<string, unknown>[] }[] = [];
    const result = await askGoogle("google-ai-mode", "Which bookkeeping service suits an online shop?", {
      login: "l",
      password: "p",
      locale: { location: "United Kingdom", language: "en" },
      fetcher: (async (url: string, init: RequestInit) => {
        requests.push({ url, body: JSON.parse(String(init.body)) });
        return reply(true, 0.0041);
      }) as typeof fetch,
    });
    assert.equal(requests[0].url, "https://api.dataforseo.com/v3/serp/google/ai_mode/live/advanced");
    assert.deepEqual(requests[0].body, [{ keyword: "Which bookkeeping service suits an online shop?", location_name: "United Kingdom", language_code: "en", device: "desktop" }]);
    assert.equal(result.text, "**Acme Books** and Bolt Ledger both keep the books of online shops.");
    assert.deepEqual(result.citations.map((citation) => citation.url), ["https://acme.example/pricing", "https://bolt.example/"]);
    assert.equal(result.costUsd, 0.0041);
    assert.equal(result.costSource, "provider");
  });

  test("AI Overviews: loaded with the results; when Google shows none, the answer says so", async () => {
    const bodies: Record<string, unknown>[][] = [];
    const fetcher = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return reply(bodies.length === 1);
    }) as typeof fetch;
    const shown = await askGoogle("google-ai-overview", "q", { login: "l", password: "p", fetcher });
    assert.equal(bodies[0][0].load_async_ai_overview, true);
    assert.match(shown.text, /Acme Books/);
    assert.equal(shown.raw.aiOverview, true);
    const none = await askGoogle("google-ai-overview", "q", { login: "l", password: "p", fetcher });
    assert.equal(none.text, NO_AI_OVERVIEW);
    assert.deepEqual(none.citations, []);
    assert.equal(none.raw.aiOverview, false);
  });

  test("AI Mode with no answer, and a refused login, are failures", async () => {
    await assert.rejects(askGoogle("google-ai-mode", "q", { login: "l", password: "p", fetcher: (async () => reply(false)) as unknown as typeof fetch }), /gave no answer/);
    await assert.rejects(askGoogle("google-ai-mode", "q", { login: "l", password: "p", fetcher: (async () => json({ status_code: 40100 }, 401)) as unknown as typeof fetch }), /refused the login/);
    await assert.rejects(askGoogle("google-ai-mode", "q", {}), /DATAFORSEO_LOGIN/);
  });

  test("the surfaces: their key, both login and password needed, a flat price", () => {
    const overview = SURFACES["google-ai-overview"];
    assert.equal(keyNameFor(overview), "DATAFORSEO_LOGIN");
    process.env.DATAFORSEO_LOGIN = "l";
    assert.equal(isAvailable(overview), false, "the password is needed too");
    process.env.DATAFORSEO_PASSWORD = "p";
    assert.equal(isAvailable(overview), true);
    assert.equal(typicalFor(overview), 0.004);
    assert.ok(Math.abs(worstCaseFor(SURFACES["google-ai-mode"]) - 0.006) < 1e-9);
  });

  test("a check asks from the workspace's location, skips reading an Overview Google didn't show, and the report says how many it showed", async () => {
    const dir = path.join(temp, "ws");
    initWorkspace(dir, { site: "https://acme.example" });
    const edit = (file: string, change: (text: string) => string) => fs.writeFileSync(path.join(dir, file), change(fs.readFileSync(path.join(dir, file), "utf8")));
    edit("profile.yaml", (text) => text.replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^languages: \[.*\]$/m, "languages: [de]"));
    edit("questions.yaml", (text) => text.replace(/^questions: \[\]$/m, 'questions:\n  - text: "Welche Buchhaltung passt zu einem Onlineshop?"\n  - text: "Was kostet Buchhaltung für Onlineshops?"'));
    edit("answerkit.yaml", (text) => `${text.replace(/^assistants:\n(?:  - .*\n)+/m, "assistants:\n  - google-ai-overview\n").replace(/^answers_per_question: 2$/m, "answers_per_question: 1")}\nkeywords:\n  location: Germany\n`);
    const planned = planFromWorkspace(loadWorkspace(dir));
    assert.deepEqual(planned.locale, { location: "Germany", language: "de" });
    const store = new FileCheckStore(dir);
    const run = createRun({ id: "2026-12-07", ...planned, now: new Date("2026-12-07T07:00:00Z") });
    assert.deepEqual(run.locale, { location: "Germany", language: "de" });
    await store.saveCheck(run);

    process.env.DATAFORSEO_LOGIN = "l";
    process.env.DATAFORSEO_PASSWORD = "p";
    const requests: Record<string, unknown>[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (!String(url).startsWith("https://api.dataforseo.com/")) throw new Error(`Unexpected fetch: ${url}`);
      requests.push(JSON.parse(String(init.body))[0]);
      return reply(false);
    }) as typeof fetch;
    const result = await processCheck(store, run.id, { budgetUsd: 1 });
    assert.equal(result.status, "done");
    assert.ok(requests.every((body) => body.location_name === "Germany" && body.language_code === "de"));
    const records = await store.records(run.id);
    assert.equal(records.extractions.length, 2, "both read, without a paid call");
    assert.ok(records.extractions.every((extraction) => extraction.costUsd === 0), "nothing paid to read them");
    const markdown = reportMarkdown((await loadView(store, run.id))!);
    assert.match(markdown, /Google showed an AI Overview for 0 of 2 searches; where it showed none, Google AI Overviews counts as not naming anyone\./);
  });

  test("doctor asks for the DataForSEO login only when a Google surface is chosen", async () => {
    const dir = path.join(temp, "doc");
    initWorkspace(dir, { site: "https://acme.example" });
    const before = await runDoctor({ dir, online: false });
    assert.equal(before.findings.find((finding) => finding.id === "key:DATAFORSEO_LOGIN"), undefined);
    fs.writeFileSync(path.join(dir, "answerkit.yaml"), fs.readFileSync(path.join(dir, "answerkit.yaml"), "utf8").replace(/^assistants:\n/m, "assistants:\n  - google-ai-mode\n"));
    const after_ = await runDoctor({ dir, online: false });
    const finding = after_.findings.find((item) => item.id === "key:DATAFORSEO_LOGIN");
    assert.equal(finding?.status, "todo");
    assert.match(finding!.title, /No DataForSEO login, so Google AI Mode can't be asked/);
  });

  test("askOn passes the check's location through", async () => {
    process.env.DATAFORSEO_LOGIN = "l";
    process.env.DATAFORSEO_PASSWORD = "p";
    let body: Record<string, unknown> = {};
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body))[0];
      return reply(true);
    }) as typeof fetch;
    await askOn(SURFACES["google-ai-mode"], "q", { location: "France", language: "fr" });
    assert.deepEqual([body.location_name, body.language_code], ["France", "fr"]);
  });
});
