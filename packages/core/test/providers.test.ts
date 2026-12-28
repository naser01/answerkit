import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { runDoctor } from "../src/doctor.ts";
import { MAX_OUTPUT_TOKENS } from "../src/pricing.ts";
import type { AskResult, Provider } from "../src/providers/types.ts";
import { allProviders, askedFrom, getSurface, inReportOrder, isAvailable, keyNameFor, modeOf, nameWithModel, openRouterKey, registerProvider, runnableSurfaces, SURFACES, surfaceOf, typicalFor, worstCaseFor } from "../src/surfaces.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { buildReport } from "../src/tracking/report.ts";
import { createRun, jobStates, mergeRun, planFromWorkspace, processCheck, quoteJobs } from "../src/tracking/run.ts";
import { parseSettings } from "../src/workspace/formats.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { loadWorkspace } from "../src/workspace/load.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-providers-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const NAMES = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD", "MADE_UP_KEY"];
const kept = new Map(NAMES.map((name) => [name, process.env[name]]));
const realFetch = globalThis.fetch;
beforeEach(() => {
  for (const name of NAMES) delete process.env[name];
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [name, value] of kept) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const settings = (body: string) => parseSettings(`format: 1\n${body}`);
const QUESTION = "Which web analytics tool is best for a small shop?";
function workspace(name: string, assistants: string) {
  const dir = path.join(temp, name);
  initWorkspace(dir, { site: "https://acme.example" });
  const file = path.join(dir, "answerkit.yaml");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^assistants:\n(  - .*\n)+/m, `${assistants}\n`));
  fs.writeFileSync(path.join(dir, "profile.yaml"), "name: Acme\nsite: https://acme.example\nlanguages: [en]\n");
  fs.writeFileSync(path.join(dir, "questions.yaml"), `questions:\n  - text: "${QUESTION}"\n`);
  return dir;
}

/** Everything a new provider takes, in one place. */
const madeUp: Provider = {
  id: "madeup",
  label: "Made Up",
  keys: ["MADE_UP_KEY"],
  createAt: "https://madeup.example/keys",
  access: "key",
  surfaces: [{ key: "madeup-app", assistant: "Oracle", label: "The Oracle app, via Made Up", provider: "madeup", model: "oracle-1", web: "builtin" }],
  mode: () => "app",
  takesMarket: () => true,
  ask: async (surface, question, { market }): Promise<AskResult> => ({
    model: surface.model,
    text: `For "${question}" from ${market?.country ?? "anywhere"}: Acme.`,
    citations: [{ url: "https://acme.example/", domain: "acme.example", title: null }],
    usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 },
    searchCalls: 1,
    costUsd: 0.002,
    costSource: "provider",
    latencyMs: 1,
    raw: {},
  }),
  typicalUsd: () => 0.002,
  worstUsd: () => 0.003,
  check: async () => ({ status: "ok", detail: "the key works", balance: 4 }),
};

describe("one provider, one file", () => {
  test("every assistant the kit ships belongs to a provider that says how it counts, what it costs and where it's asked from", () => {
    assert.deepEqual(allProviders().map((provider) => provider.id).slice(0, 3), ["openai", "openrouter", "dataforseo"]);
    for (const surface of Object.values(SURFACES)) {
      assert.ok(["app", "search", "memory"].includes(modeOf(surface.key)));
      assert.ok(typicalFor(surface) > 0 && worstCaseFor(surface) > typicalFor(surface), surface.key);
      // Asked through its maker's API, or read from the app: the name says which.
      assert.equal(/\(API[,)]/.test(surface.assistant), modeOf(surface.key) !== "app", surface.assistant);
    }
  });

  test("a made-up provider runs, is quoted, reported and tested, from its own definition alone", async () => {
    registerProvider(madeUp);
    registerProvider(madeUp);
    const { value, issues } = settings("assistants: [madeup-app]");
    assert.deepEqual([value.assistants, issues], [["madeup-app"], []]);
    assert.equal(keyNameFor(getSurface("madeup-app")), "MADE_UP_KEY");
    assert.equal(isAvailable(getSurface("madeup-app")), false);
    assert.deepEqual((await runnableSurfaces(["madeup-app"])).skipped, [{ key: "madeup-app", reason: "no MADE_UP_KEY" }]);
    process.env.MADE_UP_KEY = "k";
    assert.deepEqual((await runnableSurfaces(["madeup-app"])).skipped, []);

    const dir = workspace("madeup", "market:\n  country: DE\nassistants:\n  - madeup-app");
    const run = createRun({ id: "2026-12-28", ...planFromWorkspace(loadWorkspace(dir), { answers: 1 }) });
    const quote = quoteJobs(jobStates(run, { calls: [], answers: [], extractions: [], failures: [], damaged: 0 }), run.extractModel);
    assert.equal(quote.perAssistant[0].assistant, "Oracle");
    const store = new FileCheckStore(dir);
    await store.saveCheck(run);
    await processCheck(store, run.id, { budgetUsd: 1, extract: async () => ({ mentions: [{ name: "Acme", role: "self", recommended: true, position: 1 }], named: true, position: 1, costUsd: 0 }) as never });
    const records = await store.records(run.id);
    assert.equal(records.answers[0].text, `For "${QUESTION}" from DE: Acme.`);
    assert.equal(records.answers[0].marketUse, "taken");
    assert.deepEqual(buildReport(run, records).assistants.map((item) => [item.assistant, item.answers]), [["Oracle", 1]]);

    const findings = (await runDoctor({ dir, online: true })).findings;
    assert.equal(findings.find((item) => item.id === "key:MADE_UP_KEY")?.title, "Made Up key works (from the environment; balance $4.00).");
    assert.equal(findings.find((item) => item.id === "can:madeup")?.title, "Made Up can ask Oracle as people see it in the app; takes a country; usually $0.002 an answer.");
  });

  test("a second provider or assistant of the same name is refused", () => {
    assert.throws(() => registerProvider({ ...madeUp }), /a provider called madeup already/);
    assert.throws(() => registerProvider({ ...madeUp, id: "other", surfaces: [{ ...SURFACES["openai-luna-web"], provider: "other" }] }), /an assistant called openai-luna-web already/);
    assert.throws(() => registerProvider({ ...madeUp, id: "other", surfaces: [{ ...madeUp.surfaces[0], key: "a/b", provider: "other" }] }), /can't be an assistant's key/);
  });
});

describe("a model named in the settings, through OpenRouter", () => {
  const KEY = "openrouter.mistralai.mistral-large-2512";
  const named = "assistants:\n  - openrouter:mistralai/mistral-large-2512\nprice_ceilings:\n  mistralai/mistral-large-2512: { input: 0.5, output: 1.5 }";

  test("its key holds its name both ways, search or not, and is safe in a stored answer's address", () => {
    for (const model of ["mistralai/mistral-large-2512", "z-ai/glm-4.6", "deepseek/deepseek-r1:free"]) {
      for (const memory of [false, true]) {
        const made = openRouterKey(`openrouter:${model}${memory ? "@memory" : ""}`)!;
        assert.match(made.key, /^[A-Za-z0-9._-]{1,80}$/);
        assert.deepEqual([surfaceOf(made.key)?.model, modeOf(made.key)], [model, memory ? "memory" : "search"]);
      }
    }
    for (const wrong of ["openrouter:", "openrouter:mistral", "openrouter:a/b/c", "openrouter:../x", "mistralai/mistral-large"]) assert.equal(openRouterKey(wrong), null, wrong);
    assert.equal(surfaceOf(KEY)?.assistant, "mistralai/mistral-large-2512 (API)");
    assert.equal(surfaceOf("constructor"), undefined);
  });

  test("refused without a price ceiling, with the line to write", () => {
    const { value, issues } = settings("assistants:\n  - openai-luna-web\n  - openrouter:mistralai/mistral-large-2512");
    assert.deepEqual([value.assistants, value.priceCeilings], [["openai-luna-web"], undefined]);
    assert.match(issues[0].message, /has no price ceiling, so it isn't asked/);
    assert.match(issues[0].fix!, /price_ceilings: \{ "mistralai\/mistral-large-2512": \{ input: 2, output: 6 \} \}/);
    for (const bad of ["{ input: 1 }", "{ input: -1, output: 2 }", "3", "{ input: a, output: 2 }"]) {
      assert.deepEqual(settings(`assistants:\n  - openrouter:mistralai/mistral-large-2512\nprice_ceilings:\n  mistralai/mistral-large-2512: ${bad}`).value.assistants, [], bad);
    }
    assert.match(settings("assistants: [openrouter:mistral]").issues[0].message, /doesn't name a model/);
    // Nothing prices it at zero by mistake, either.
    assert.throws(() => worstCaseFor(getSurface(KEY)), /no price ceiling/);
  });

  test("runs with search, only from hosts at or under the ceiling, and its caps hold for the longest answer", async () => {
    const dir = workspace("named", named);
    const loaded = loadWorkspace(dir);
    assert.deepEqual(loaded.settings.priceCeilings, { [KEY]: { input: 0.5, output: 1.5 } });
    process.env.OPENROUTER_API_KEY = "k";
    const planned = planFromWorkspace(loaded, { answers: 1 });
    const run = createRun({ id: "2026-12-28", ...planned });
    const most = worstCaseFor(getSurface(KEY), run.plan[0].ceiling);
    // 100,000 tokens read, the longest answer written, eight searches at the highest fee.
    assert.ok(Math.abs(most - (0.05 + (MAX_OUTPUT_TOKENS * 1.5) / 1e6 + 8 * 0.014)) < 1e-9);
    const store = new FileCheckStore(dir);
    await store.saveCheck(run);
    let body: Record<string, unknown> = {};
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return Response.json({ id: "g", model: "mistralai/mistral-large-2512", choices: [{ finish_reason: "stop", message: { content: "Acme." } }], usage: { prompt_tokens: 1000, completion_tokens: 100 } });
    }) as typeof fetch;
    await processCheck(store, run.id, { budgetUsd: 1, extract: async () => ({ mentions: [], named: false, position: null, costUsd: 0 }) as never });
    assert.deepEqual(body.provider, { max_price: { prompt: 0.5, completion: 1.5 } });
    assert.equal(body.max_tokens, MAX_OUTPUT_TOKENS);
    assert.ok(Array.isArray(body.plugins));
    const answer = (await store.records(run.id)).answers[0];
    // OpenRouter didn't say what it cost, so it's counted at the ceiling.
    assert.deepEqual([answer.surface, answer.costSource], [KEY, "estimate"]);
    assert.ok(Math.abs(answer.costUsd - (0.0005 + 0.00015 + 0.014)) < 1e-9);
    // A ceiling changed since is the one a continued check uses.
    assert.deepEqual(mergeRun(run, { ...planned, plan: [{ ...planned.plan[0], ceiling: { input: 1, output: 2 } }] }).plan[0].ceiling, { input: 1, output: 2 });
  });

  test("the kit's own assistants are asked as before: no ceiling, no limit", async () => {
    process.env.OPENROUTER_API_KEY = "k";
    let body: Record<string, unknown> = {};
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return Response.json({ choices: [{ message: { content: "Acme." } }], usage: { cost: 0.01 } });
    }) as typeof fetch;
    const { askOn } = await import("../src/surfaces.ts");
    await askOn(getSurface("or-claude-web"), QUESTION);
    assert.deepEqual(Object.keys(body).sort(), ["messages", "model", "plugins"]);
  });

  test("it comes after the kit's own in a report, and two of one name are told apart by the model", () => {
    assert.deepEqual([KEY, "or-grok-web", "openai-luna-web"].sort(inReportOrder), ["openai-luna-web", "or-grok-web", KEY]);
    assert.equal(nameWithModel(SURFACES["openai-terra-web"]), "ChatGPT (API, gpt-5.6-terra)");
    assert.deepEqual(askedFrom(getSurface(KEY), { market: { country: "DE", region: null, city: null, language: null } }).use, "none");
  });
});

describe("doctor", () => {
  test("a DataForSEO account that isn't verified is said to be so", async () => {
    process.env.DATAFORSEO_LOGIN = "l";
    process.env.DATAFORSEO_PASSWORD = "p";
    globalThis.fetch = (async () => Response.json({ status_code: 40104, status_message: "Please verify your account." }, { status: 403 })) as typeof fetch;
    const dir = workspace("unverified", "assistants:\n  - google-ai-mode");
    const findings = (await runDoctor({ dir, online: true })).findings;
    assert.match(findings.find((item) => item.id === "key:DATAFORSEO_LOGIN")!.title, /has to be verified at app\.dataforseo\.com/);
    assert.equal(findings.find((item) => item.id === "can:dataforseo"), undefined);
  });
});
