import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { testProvider } from "../src/doctor.ts";
import { EnvValueError, readEnvFile, setEnvValues } from "../src/env.ts";
import { allProviders } from "../src/index.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-env-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
let made = 0;
const file = (text?: string) => {
  const name = path.join(temp, `${made++}.env`);
  if (text !== undefined) fs.writeFileSync(name, text);
  return name;
};

describe("keys written to a .env file", () => {
  test("every other line stays as it was", () => {
    const env = file("# My keys\r\nOPENAI_API_KEY=old\r\n\r\n# the site\r\nGITHUB_TOKEN='a b'\r\n# OPENROUTER_API_KEY=\r\n");
    setEnvValues(env, { OPENAI_API_KEY: "sk-new_1", OPENROUTER_API_KEY: "or-2" });
    assert.equal(fs.readFileSync(env, "utf8"), "# My keys\r\nOPENAI_API_KEY=sk-new_1\r\n\r\n# the site\r\nGITHUB_TOKEN='a b'\r\nOPENROUTER_API_KEY=or-2\r\n");
  });

  test("a name written twice is written once, where the one that counted was", () => {
    const env = file("A_KEY=1\nB_KEY=x\nexport A_KEY=2\n");
    setEnvValues(env, { A_KEY: "3" });
    assert.equal(fs.readFileSync(env, "utf8"), "B_KEY=x\nA_KEY=3\n");
  });

  test("a new file starts from the template, readable by its owner alone", () => {
    const template = file("# Your keys\nOPENAI_API_KEY=\n");
    const env = file();
    setEnvValues(env, { OPENAI_API_KEY: "sk-1" }, { template });
    assert.equal(fs.readFileSync(env, "utf8"), "# Your keys\nOPENAI_API_KEY=sk-1\n");
    if (process.platform !== "win32") assert.equal(fs.statSync(env).mode & 0o777, 0o600);
  });

  test("a value with spaces, quotes or a # reads back the same", () => {
    for (const value of ["two words", "a#b", 'say "hi"', "it's", "a\\nb", "p@$$w0rd!", "$HOME"]) {
      const env = file("");
      setEnvValues(env, { APP_PASSWORD: value });
      assert.equal(readEnvFile(env)!.APP_PASSWORD, value);
    }
  });

  test("taken out, the name stays and its value goes", () => {
    const env = file("A_KEY=secret\nB_KEY=x\n");
    setEnvValues(env, { A_KEY: null, C_KEY: null });
    assert.equal(fs.readFileSync(env, "utf8"), "A_KEY=\nB_KEY=x\n");
  });

  test("what can't be a key is refused, never repeated, and the file isn't touched", () => {
    const env = file("A_KEY=1\n");
    for (const value of ["one\nB_KEY=2", " padded", "", "clé", "it's a \"mix\"", "x".repeat(4001)]) {
      assert.throws(() => setEnvValues(env, { A_KEY: value }), (error) => error instanceof EnvValueError && (value.trim().length < 3 || !error.message.includes(value.trim())));
    }
    assert.throws(() => setEnvValues(env, { "A KEY": "1" }), EnvValueError);
    assert.equal(fs.readFileSync(env, "utf8"), "A_KEY=1\n");
    assert.deepEqual(fs.readdirSync(temp).filter((name) => name.endsWith(".tmp")), []);
  });
});

test("testing one provider's key says what doctor says, and never the key", async () => {
  const provider = allProviders().find((one) => one.id === "openai")!;
  const before = { fetch: globalThis.fetch, key: process.env.OPENAI_API_KEY };
  process.env.OPENAI_API_KEY = "sk-made-up-1234567890";
  try {
    globalThis.fetch = (async () => Response.json({ data: [] })) as typeof fetch;
    assert.equal((await testProvider(provider)).status, "ok");
    globalThis.fetch = (async () => Response.json({ error: { message: "Incorrect API key provided: sk-made-up-1234567890" } }, { status: 401 })) as typeof fetch;
    const refused = await testProvider(provider, ["openai-luna-web"]);
    assert.equal(refused.status, "problem");
    assert.ok(refused.fix);
    assert.ok(!JSON.stringify(refused).includes("sk-made-up"));
  } finally {
    globalThis.fetch = before.fetch;
    if (before.key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = before.key;
  }
});
