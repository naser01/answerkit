import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { checkOpenAIKey, checkOpenRouterKey } from "../src/access.ts";
import { checkNode } from "../src/doctor.ts";

/** Answers fetch calls from a table of URL → response, and records what was asked. */
function fakeFetch(routes: Record<string, () => Response>) {
  const calls: { url: string; auth: string | null }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    const route = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    if (!route) throw new TypeError("fetch failed");
    return routes[route]();
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("OpenAI key check", () => {
  test("lists the models the key can use", async () => {
    const fake = fakeFetch({ "https://api.openai.com/v1/models": () => json({ data: [{ id: "gpt-5.6-luna" }] }) });
    restore = fake.restore;
    const result = await checkOpenAIKey("sk-test");
    assert.equal(result.status, "ok");
    assert.deepEqual(result.models, ["gpt-5.6-luna"]);
    assert.equal(fake.calls[0].auth, "Bearer sk-test");
  });

  test("a 401 means the key is rejected; a 429 means limited", async () => {
    restore = fakeFetch({ "https://api.openai.com/": () => json({ error: {} }, 401) }).restore;
    assert.equal((await checkOpenAIKey("bad")).status, "rejected");
    restore();
    restore = fakeFetch({ "https://api.openai.com/": () => json({ error: {} }, 429) }).restore;
    assert.equal((await checkOpenAIKey("busy")).status, "limited");
  });

  test("no network is reported as unreachable, not as a bad key", async () => {
    restore = fakeFetch({}).restore;
    const result = await checkOpenAIKey("sk-test");
    assert.equal(result.status, "unreachable");
    assert.match(result.detail, /api\.openai\.com/);
  });
});

describe("OpenRouter key check", () => {
  test("reports the spendable balance", async () => {
    process.env.OPENROUTER_API_KEY = "or-test";
    restore = fakeFetch({
      "https://openrouter.ai/api/v1/key": () => json({ data: { limit_remaining: 3.5 } }),
      "https://openrouter.ai/api/v1/credits": () => json({ data: { total_credits: 10, total_usage: 4 } }),
    }).restore;
    const result = await checkOpenRouterKey("or-test");
    assert.equal(result.status, "ok");
    assert.equal(result.balance, 3.5);
  });

  test("a 401 means the key is rejected", async () => {
    restore = fakeFetch({ "https://openrouter.ai/": () => json({ error: {} }, 401) }).restore;
    assert.equal((await checkOpenRouterKey("bad")).status, "rejected");
  });
});

describe("Node version", () => {
  test("22 and newer pass; older is a problem with a fix", () => {
    assert.equal(checkNode("22.0.0").status, "ok");
    assert.equal(checkNode("26.1.0").status, "ok");
    const old = checkNode("20.19.0");
    assert.equal(old.status, "problem");
    assert.match(old.fix!, /nodejs\.org/);
  });
});
