import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, test } from "node:test";

// The one-line hosting offer, as the built command prints it: only at its moments, never with the setting off.
const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-offers-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const OFFER = /Host it on Growth Avenue/;

function run(cwd: string, hosted: string | null, ...args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", ANSWERKIT_NO_REGISTRY: "1" };
  for (const name of Object.keys(env)) if (/^(OPENAI_API_KEY|OPENROUTER_API_KEY|GOOGLE_SERVICE_ACCOUNT_(FILE|JSON)|DATAFORSEO_(LOGIN|PASSWORD)|BING_WEBMASTER_API_KEY|ANSWERKIT_HOSTED_URL)$/i.test(name)) delete env[name];
  if (hosted) env.ANSWERKIT_HOSTED_URL = hosted;
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: "utf8" });
  return { code: result.status, out: result.stdout + result.stderr };
}

describe("the hosting offer in the command", () => {
  const project = fs.mkdtempSync(path.join(temp, "p-"));
  run(project, null, "init");

  test("doctor shows it when the keys are missing, and only once hosted plans exist", () => {
    assert.doesNotMatch(run(project, null, "doctor", "--offline").out, OFFER);
    const shown = run(project, "https://hosted.example", "doctor", "--offline").out;
    assert.equal((shown.match(OFFER) ?? []).length, 1);
    assert.match(shown, /from=kit-doctor-keys/);
  });

  test("schedule shows it while a schedule is being set up, not otherwise", () => {
    assert.match(run(project, "https://hosted.example", "schedule", "--install", "local").out, /from=kit-schedule/);
    assert.doesNotMatch(run(project, "https://hosted.example", "schedule").out, OFFER);
    assert.doesNotMatch(run(project, "https://hosted.example", "status").out, OFFER);
  });

  test("offers: false turns it off everywhere", () => {
    fs.appendFileSync(path.join(project, "answerkit", "answerkit.yaml"), "\noffers: false\n");
    assert.doesNotMatch(run(project, "https://hosted.example", "doctor", "--offline").out, OFFER);
    assert.doesNotMatch(run(project, "https://hosted.example", "schedule", "--install", "local").out, OFFER);
  });

  test("connect shows what it would send, and sends nothing without --yes", () => {
    const shown = run(project, null, "connect");
    assert.equal(shown.code, 1);
    assert.match(shown.out, /This would send \d+ files/);
    assert.match(shown.out, /hosted plans aren't open yet/);
    const preview = run(project, "https://hosted.example", "connect");
    assert.equal(preview.code, 0);
    assert.match(preview.out, /Nothing sent yet/);
  });
});
