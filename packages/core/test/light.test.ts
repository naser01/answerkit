import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { lightFile } from "../src/tracking/light.ts";
import { loadAnswerRows, loadView } from "../src/tracking/view.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import type { CheckRun } from "../src/tracking/store.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-light-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

/** The same numbers every time. */
function numbers(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
const next = numbers(7);
const pick = <T>(list: T[]) => list[Math.floor(next() * list.length)];
const WORDS = Array.from({ length: 4000 }, () => Array.from({ length: 2 + Math.floor(next() * 7) }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join(""));
const words = (count: number) => Array.from({ length: count }, () => pick(WORDS)).join(" ");
const NAMES = ["Acme Books", "Bolt Ledger", "Cobalt Accounts", "Dune Finance", "Ember Tax", "Fjord Books", "Garnet Pay", "Harbor Ledger", "Ion Invoices", "Juniper Pro"];

let made = 0;
/** A workspace of daily checks, each answer about the size of a real one (some 11 KB with its records). */
function workspace(days: number, questions: number, attempts = 1) {
  const dir = path.join(temp, `ws${++made}`);
  initWorkspace(dir, { site: "https://acme.example" });
  fs.writeFileSync(path.join(dir, "profile.yaml"), "name: Acme Books\nsite: https://acme.example\ndomains: [acme.example]\nlanguages: [en]\n");
  fs.writeFileSync(path.join(dir, "competitors.yaml"), "competitors:\n  - name: Bolt Ledger\n");
  const asked = Array.from({ length: questions }, (_, index) => ({ id: `q${index + 1}`, text: `Which ${WORDS[index]} accounting tool is best for ${WORDS[index + 900]}?`, intent: null, language: "en" }));
  fs.writeFileSync(path.join(dir, "questions.yaml"), `questions:\n${asked.map((question) => `  - text: "${question.text}"\n    id: ${question.id}\n`).join("")}`);
  const surfaces = ["openai-api", "perplexity-api"];
  for (let day = 1; day <= days; day++) {
    const id = `2026-11-${String(day).padStart(2, "0")}`;
    const at = `${id}T07:00:00.000Z`;
    const run: CheckRun = {
      format: 1,
      id,
      label: "Check",
      createdAt: at,
      finishedAt: at,
      status: "done",
      notes: null,
      extractModel: "gpt-5.6-luna",
      brands: [{ name: "Acme Books", aliases: [], domains: ["acme.example"], role: "self" }, { name: "Bolt Ledger", aliases: [], domains: [], role: "competitor" }] as CheckRun["brands"],
      questions: asked,
      plan: surfaces.map((surface) => ({ surface, attempts, questions: asked.map((question) => question.id) })),
    };
    const lines = { answers: [] as string[], mentions: [] as string[], calls: [] as string[] };
    for (const surface of surfaces) for (const question of asked) for (let attempt = 1; attempt <= attempts; attempt++) {
      const job = `${surface}/${question.id}/${attempt}`;
      const call = `${id}-${job}`;
      const named = NAMES.filter(() => next() < 0.5);
      lines.calls.push(JSON.stringify({ call, job, stage: "answer", at, maxUsd: 0.12 }), JSON.stringify({ call: `${call}-x`, job, stage: "extract", at, maxUsd: 0.01 }));
      const citations = Array.from({ length: 6 }, () => pick(WORDS)).map((site) => ({ url: `https://${site}.example/${pick(WORDS)}-${pick(WORDS)}`, domain: `${site}.example`, title: words(6) }));
      const text = `${words(150)}\n\n${named.map((name, index) => `${index + 1}. **${name}**: ${words(30)}`).join("\n")}\n\n${words(150)}`;
      lines.answers.push(JSON.stringify({ call, job, question: question.id, surface, attempt, at, model: "some-model", text, citations, usage: { inputTokens: 9000, outputTokens: 700 }, searchCalls: 1, costUsd: 0.02, costSource: "estimate", latencyMs: 9000, raw: { output: words(150) } }));
      const mentions = named.map((name) => ({ name, key: name.toLowerCase(), kind: "software", recommended: next() < 0.5, brand: name === "Acme Books" || name === "Bolt Ledger" ? name : null, role: name === "Acme Books" ? "self" : name === "Bolt Ledger" ? "competitor" : null, snippet: words(22) }));
      const place = named.indexOf("Acme Books");
      lines.mentions.push(JSON.stringify({ call: `${call}-x`, job, at, model: "gpt-5.6-luna", costUsd: 0.002, reading: 3, named: place >= 0, position: place < 0 ? null : place + 1, mentions, found: [] }));
    }
    const folder = path.join(dir, "checks", id);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "run.json"), JSON.stringify(run));
    for (const [name, list] of Object.entries(lines)) fs.writeFileSync(path.join(folder, `${name}.jsonl`), `${list.join("\n")}\n`);
  }
  return dir;
}
const last = (days: number) => `2026-11-${String(days).padStart(2, "0")}`;
const now = new Date("2026-11-28T12:00:00Z");

/** The store as it was before compact rows: every record read whole. */
class WholeStore extends FileCheckStore {
  override light(id: string) {
    return this.records(id);
  }
}

/** The bytes read from files while this runs. */
async function bytesRead<T>(work: () => Promise<T>): Promise<[T, number]> {
  const { readFileSync, readSync } = fs;
  let bytes = 0;
  fs.readFileSync = ((...args: Parameters<typeof readFileSync>) => {
    const value = readFileSync(...args);
    bytes += Buffer.byteLength(value as string);
    return value;
  }) as typeof readFileSync;
  fs.readSync = ((...args: unknown[]) => {
    const count = (readSync as (...all: unknown[]) => number)(...args);
    bytes += count;
    return count;
  }) as typeof readSync;
  try {
    return [await work(), bytes];
  } finally {
    Object.assign(fs, { readFileSync, readSync });
  }
}
const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
const stored = (dir: string, id: string) => Object.fromEntries(["answers", "mentions", "calls"].map((name) => [name, fs.readFileSync(path.join(dir, "checks", id, `${name}.jsonl`), "utf8")]));

describe("compact rows", () => {
  test("a 28-day report over 6,000 answers reads under a tenth of the files, says the same, and opens any answer", async (t) => {
    const dir = workspace(28, 54, 2);
    const store = new FileCheckStore(dir);
    const first = await store.records(last(28));
    assert.equal(first.answers.length * 28, 6048);
    const before = stored(dir, last(28));
    const [whole, wholeBytes] = await bytesRead(() => loadView(new WholeStore(dir), last(28), now));
    // The first report makes the rows; from then on they're read.
    const made = await loadView(store, last(28), now);
    const [view, bytes] = await bytesRead(() => loadView(store, last(28), now));
    t.diagnostic(`${(wholeBytes / 1e6).toFixed(1)} MB whole, ${(bytes / 1e6).toFixed(1)} MB compact`);
    assert.ok(bytes * 10 < wholeBytes, `${bytes} of ${wholeBytes}`);
    // Written out it opens the answers it shows.
    assert.deepEqual(plain(view), plain(whole));
    assert.deepEqual(plain(made), plain(whole));
    const light = await store.light(last(28));
    for (const index of [0, 57, 215]) {
      const [text, opened] = await bytesRead(async () => light.answers[index].text);
      assert.equal(text, first.answers[index].text);
      assert.ok(opened < 20_000, "one line is read, not the file");
    }
    assert.deepEqual(stored(dir, last(28)), before, "stored answers are untouched");
  });

  test("the CSV has every answer's text from them too", async () => {
    const dir = workspace(2, 4);
    const rows = await loadAnswerRows(new FileCheckStore(dir), last(2));
    assert.equal(rows.length, 16);
    assert.deepEqual(plain(rows), plain(await loadAnswerRows(new WholeStore(dir), last(2))));
  });

  test("made again when they're lost, damaged, or an answer is read again", async () => {
    const dir = workspace(1, 4);
    const store = new FileCheckStore(dir);
    const file = lightFile(dir, last(1));
    const expected = plain((await store.light(last(1))).answers);
    fs.rmSync(file);
    assert.deepEqual(plain((await store.light(last(1))).answers), expected);
    fs.writeFileSync(file, "not brotli");
    assert.deepEqual(plain((await store.light(last(1))).answers), expected);
    const { extractions } = await store.records(last(1));
    await store.addExtraction(last(1), { ...extractions[0], call: "again", named: false, position: null, mentions: [] });
    assert.deepEqual((await store.light(last(1))).extractions.at(-1)!.mentions, []);
    assert.deepEqual(plain(await loadView(store, last(1), now)), plain(await loadView(new WholeStore(dir), last(1), now)));
  });

  test("a competitor added since is looked for in the stored answers", async () => {
    const dir = workspace(2, 6);
    const store = new FileCheckStore(dir);
    await loadView(store, last(2), now);
    fs.writeFileSync(path.join(dir, "competitors.yaml"), "competitors:\n  - name: Bolt Ledger\n  - name: Cobalt Accounts\n");
    const view = plain(await loadView(store, last(2), now));
    assert.deepEqual(view, plain(await loadView(new WholeStore(dir), last(2), now)));
    assert.match(JSON.stringify(view), /Cobalt Accounts/);
  });

  test("a file moved or changed under an open report: the answer is found by its call, or said to be gone", async () => {
    const dir = workspace(1, 3);
    const store = new FileCheckStore(dir);
    const light = await store.light(last(1));
    const { answers } = await store.records(last(1));
    const file = path.join(dir, "checks", last(1), "answers.jsonl");
    fs.writeFileSync(file, `\n\n${fs.readFileSync(file, "utf8")}`);
    assert.equal(light.answers[2].text, answers[2].text);
    fs.writeFileSync(file, "");
    assert.throws(() => light.answers[1].text, /no longer has the record/);
  });

  test("a check still running is read whole, and leaves no rows behind", async () => {
    const dir = workspace(1, 2);
    const store = new FileCheckStore(dir);
    await store.saveCheck({ ...(await store.loadCheck(last(1)))!, status: "running" });
    assert.deepEqual(await store.light(last(1)), await store.records(last(1)));
    assert.equal(fs.existsSync(lightFile(dir, last(1))), false);
  });

  test("what a check cost is the same from either", async () => {
    const dir = workspace(1, 3);
    const store = new FileCheckStore(dir);
    await store.addCall(last(1), { call: "lost", job: "openai-api/q1/3", stage: "answer", at: "2026-11-01T08:00:00Z", maxUsd: 0.5 });
    const { spendOf } = await import("../src/tracking/store.ts");
    const [whole, light] = [spendOf(await store.records(last(1))), spendOf(await store.light(last(1)))];
    assert.ok(Math.abs(whole.total - light.total) < 1e-9);
    assert.ok(Math.abs(light.unrecorded - 0.5) < 1e-9);
  });
});
