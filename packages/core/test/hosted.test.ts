import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { after, afterEach, describe, test } from "node:test";
import { bundleFiles, BundleError, bundleSecrets, packWorkspace, readBundle, safeBundlePath, unpackBundle } from "../src/hosted/bundle.ts";
import { connectWorkspace, ConnectError } from "../src/hosted/connect.ts";
import { hostedUrl, offerLine, offerLink } from "../src/hosted/offers.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { reportHtml, reportMarkdown, reportSummaryHtml } from "../src/tracking/render.ts";
import { createRun, questionId } from "../src/tracking/run.ts";
import { loadView } from "../src/tracking/view.ts";
import { parseSettings } from "../src/workspace/formats.ts";
import { initWorkspace } from "../src/workspace/init.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-hosted-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
afterEach(() => delete process.env.ANSWERKIT_HOSTED_URL);
let counter = 0;

function workspace() {
  const dir = path.join(temp, `ws${++counter}`, "answerkit");
  initWorkspace(dir, { site: "https://acme.example" });
  fs.writeFileSync(path.join(dir, ".env"), "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789\n");
  fs.writeFileSync(path.join(dir, "google.key.json"), '{"private_key": "-----BEGIN PRIVATE KEY-----\\nabc"}');
  for (const [file, text] of Object.entries({
    "checks/2026-12-01/answers.jsonl": '{"answer":"Acme Books is good."}\n',
    "content/piece/draft.md": "---\npiece: piece\n---\n# A draft\n\nText with ünicode and emoji ✓.\n",
    "content/piece/images/cover.svg": "<svg/>",
    "cache/locks/x.lock": "lock",
    "sources/evidence/call.md": "Private call notes.",
  })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  fs.writeFileSync(path.join(dir, "content", "piece", "images", "chart.bin"), Buffer.from([0, 255, 1, 254, 10, 13]));
  return dir;
}

const walk = (root: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const go = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) go(full);
      else out[path.relative(root, full).split(path.sep).join("/")] = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
    }
  };
  go(root);
  return out;
};

describe("the way up: offers", () => {
  test("no line until hosted plans exist; then one line per moment, with where it came from", () => {
    assert.equal(hostedUrl(), null);
    assert.equal(offerLine("report", { offers: true }), null, "nowhere to send people yet");
    process.env.ANSWERKIT_HOSTED_URL = "https://hosted.example/";
    const offer = offerLine("cap", { offers: true });
    assert.deepEqual(offer, { text: "Don't want to watch spending caps? Host it on Growth Avenue", link: "https://hosted.example?from=kit-cap", talk: "https://hosted.example/talk?from=kit-cap" });
    assert.equal(offerLink("report"), "https://hosted.example?from=kit-report");
  });

  test("offers: false turns every one off", () => {
    process.env.ANSWERKIT_HOSTED_URL = "https://hosted.example";
    const off = parseSettings("format: 1\noffers: false\n").value;
    for (const moment of ["doctor-keys", "schedule", "cap", "report"] as const) assert.equal(offerLine(moment, off), null);
    assert.equal(parseSettings("format: 1\n").value.offers, true);
    assert.ok(parseSettings("format: 1\noffers: maybe\n").issues.some((issue) => /offers/.test(issue.message)));
  });
});

describe("the way up: the report's footer", () => {
  test("carries the offer only when there is one", async () => {
    const dir = workspace();
    const store = new FileCheckStore(dir);
    const text = "Which bookkeeping service suits an online shop?";
    const run = createRun({
      id: "2026-12-07",
      brands: [{ name: "Acme Books", aliases: [], domains: ["acme.example"], role: "self" }],
      questions: [{ id: questionId(text), text, intent: "recommendation", language: "en" }],
      plan: [{ surface: "openai-luna-web", attempts: 1, questions: [questionId(text)] }],
      now: new Date("2026-12-07T07:00:00Z"),
    });
    await store.saveCheck(run);
    const view = (await loadView(store, run.id))!;
    assert.doesNotMatch(reportMarkdown(view), /Host it on Growth Avenue/);
    assert.doesNotMatch(reportHtml(view), /Host it on Growth Avenue/);
    process.env.ANSWERKIT_HOSTED_URL = "https://hosted.example";
    const offered = { ...view, offer: offerLine("report", { offers: true }) };
    assert.match(reportMarkdown(offered), /Don't want to run this yourself\? Host it on Growth Avenue: https:\/\/hosted\.example\?from=kit-report · or have us do it: https:\/\/hosted\.example\/talk\?from=kit-report\n$/);
    assert.match(reportHtml(offered), /<a href="https:\/\/hosted\.example\?from=kit-report">see the plans<\/a>/);
  });
});

describe("a service's clients: the report without the kit's commands", () => {
  test("commands: false leaves out every npx answerkit, in the report and the summary", async () => {
    const dir = workspace();
    fs.rmSync(path.join(dir, "checks", "2026-12-01"), { recursive: true });
    const parity = new URL("./fixtures/portal-parity/checks/2026-11-30/", import.meta.url);
    const checks = path.join(dir, "checks", "2026-11-30");
    fs.mkdirSync(checks, { recursive: true });
    for (const file of fs.readdirSync(parity)) {
      const text = fs.readFileSync(new URL(file, parity), "utf8");
      // Left unfinished, so the report's notice about finishing it shows too.
      fs.writeFileSync(path.join(checks, file), file === "run.json" ? text.replace('"status": "done"', '"status": "stopped"') : text);
    }
    fs.writeFileSync(path.join(dir, "profile.yaml"), fs.readFileSync(path.join(dir, "profile.yaml"), "utf8").replace(/^name: ""$/m, 'name: "Acme Analytics"'));
    fs.writeFileSync(path.join(dir, "competitors.yaml"), "competitors:\n  - name: Crate\n");
    const store = new FileCheckStore(dir);
    const kit = (await loadView(store, "2026-11-30", new Date("2026-12-01T00:00:00Z")))!;
    assert.match(reportHtml(kit), /npx answerkit (check --yes|plan|statements)/, "the kit's own report names its commands");
    const hosted = (await loadView(store, "2026-11-30", new Date("2026-12-01T00:00:00Z"), { commands: false }))!;
    assert.equal(hosted.dashboard.commands, false);
    assert.ok(hosted.dashboard.todo.length > 0 && hosted.dashboard.todo.every((item) => item.command === null));
    for (const html of [reportHtml(hosted), reportSummaryHtml(hosted)]) {
      assert.doesNotMatch(html, /npx answerkit|answerkit (check|plan|statements|questions|competitors|gaps|reparse)\b/);
    }
    assert.match(reportHtml(hosted), /the next run finishes it/);
    assert.ok(hosted.dashboard.alerts.every((alert) => !/npx/.test(alert.detail)));
  });
});

describe("the way up: the bundle", () => {
  test("never keys, the cache or (unless asked) sources", () => {
    const dir = workspace();
    const { files, secrets } = bundleFiles(dir);
    assert.ok(files.includes(".env.example"));
    assert.ok(files.includes("content/piece/draft.md"));
    for (const never of [".env", "google.key.json", "cache/locks/x.lock", "sources/evidence/call.md"]) assert.ok(!files.includes(never), never);
    assert.deepEqual(secrets, []);
    assert.ok(bundleFiles(dir, { withSources: true }).files.includes("sources/evidence/call.md"));
  });

  test("a key anywhere else stops the packing", () => {
    const dir = workspace();
    fs.appendFileSync(path.join(dir, "facts.md"), "\n- Our key is sk-proj-abcdefghijklmnopqrstuvwxyz0123456789\n");
    assert.throws(() => packWorkspace(dir, { kit: "0.10.0" }), (error: Error) => error instanceof BundleError && /facts\.md/.test(error.message));
  });

  test("packed and unpacked, it comes back identical", () => {
    const dir = workspace();
    const packed = packWorkspace(dir, { kit: "0.10.0", now: new Date("2026-12-03T10:00:00Z") });
    const text = gunzipSync(packed.buffer).toString("utf8");
    assert.doesNotMatch(text, /sk-proj-abcdefghijklmnopqrstuvwxyz/);
    assert.doesNotMatch(text, /BEGIN PRIVATE KEY/);
    const copy = path.join(temp, `copy${counter}`);
    const { written } = unpackBundle(packed.buffer, copy);
    assert.equal(written.length, packed.files.length);
    const before = walk(dir);
    const back = walk(copy);
    for (const file of [".env", "google.key.json", "cache/locks/x.lock", "sources/evidence/call.md"]) delete before[file];
    assert.deepEqual(back, before);
    // Unpacking the same bundle again changes nothing; a changed file is only replaced on purpose.
    unpackBundle(packed.buffer, copy);
    fs.writeFileSync(path.join(copy, "facts.md"), "changed\n");
    assert.throws(() => unpackBundle(packed.buffer, copy), /differ from the bundle/);
    unpackBundle(packed.buffer, copy, { overwrite: true });
    assert.deepEqual(walk(copy), before);
  });

  test("crafted names, key files and wrong checksums are refused before anything is written", () => {
    for (const bad of ["../escape.md", "/abs.md", "C:/win.md", "a/../../b.md", "a\\b.md", "", "a//b", "./x", "x\0y"]) assert.equal(safeBundlePath(bad), null, bad);
    assert.equal(safeBundlePath("content/piece/draft.md"), "content/piece/draft.md");
    const bundle = (files: { path: string; data: Buffer }[]) =>
      gzipSync(JSON.stringify({ format: "answerkit-bundle", version: 1, kit: "x", createdAt: "", name: "w", files: files.map((file) => ({ path: file.path, size: file.data.length, sha256: createHash("sha256").update(file.data).digest("hex"), data: file.data.toString("base64") })) }));
    const target = path.join(temp, `crafted${++counter}`);
    const ok = { path: "facts.md", data: Buffer.from("fine") };
    assert.throws(() => unpackBundle(bundle([ok, { path: "../outside.md", data: Buffer.from("x") }]), target), /unsafe file name/);
    assert.throws(() => unpackBundle(bundle([ok, { path: ".env", data: Buffer.from("OPENAI_API_KEY=x") }]), target), /never writes/);
    assert.throws(() => unpackBundle(bundle([ok, { path: "cache/x", data: Buffer.from("x") }]), target), /never writes/);
    const tampered = JSON.parse(gunzipSync(bundle([ok])).toString("utf8"));
    tampered.files[0].data = Buffer.from("changed").toString("base64");
    assert.throws(() => unpackBundle(gzipSync(JSON.stringify(tampered)), target), /checksum/);
    assert.equal(fs.existsSync(path.join(target, "facts.md")), false, "nothing was written");
    assert.throws(() => readBundle(Buffer.from("not a bundle")), /isn't an Answerkit bundle/);
  });
});

describe("the way up: connect", () => {
  test("nowhere to go yet: refused, and nothing is fetched", async () => {
    const dir = workspace();
    let calls = 0;
    await assert.rejects(connectWorkspace(dir, { code: "abcdefgh12", kit: "0.10.0", fetcher: (async () => (calls++, new Response())) as unknown as typeof fetch }), (error: Error) => error instanceof ConnectError && /aren't open yet/.test(error.message));
    assert.equal(calls, 0);
  });

  test("sends the bundle, and only the bundle, with the connect code", async () => {
    process.env.ANSWERKIT_HOSTED_URL = "https://hosted.example";
    const dir = workspace();
    const requests: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      requests.push({ url, headers: init.headers as Record<string, string>, body: Buffer.from(init.body as Uint8Array) });
      return new Response(JSON.stringify({ account: "https://hosted.example/w/acme" }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const sent = await connectWorkspace(dir, { code: "abcdefgh12", kit: "0.10.0", fetcher });
    assert.equal(sent.account, "https://hosted.example/w/acme");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://hosted.example/api/kit/connect");
    assert.equal(requests[0].headers.Authorization, "Bearer abcdefgh12");
    const bundle = readBundle(requests[0].body);
    assert.ok(!bundle.files.some((file) => /\.env$|key\.json$|^cache\/|^sources\//.test(file.path)));
    assert.doesNotMatch(gunzipSync(requests[0].body).toString("utf8"), /sk-proj-/);
    const log = fs.readFileSync(path.join(dir, "log.jsonl"), "utf8");
    assert.match(log, /"command":"connect"/);
    assert.doesNotMatch(log, /abcdefgh12/, "the code isn't kept");
  });

  test("goes to the site's root, whatever path the hosted address has", async () => {
    process.env.ANSWERKIT_HOSTED_URL = "https://hosted.example/hosted";
    const dir = workspace();
    const urls: string[] = [];
    const fetcher = (async (url: string) => (urls.push(url), new Response("{}", { status: 200 }))) as unknown as typeof fetch;
    await connectWorkspace(dir, { code: "abcdefgh12", kit: "0.10.0", fetcher });
    assert.deepEqual(urls, ["https://hosted.example/api/kit/connect"]);
  });

  test("a refused code says so", async () => {
    process.env.ANSWERKIT_HOSTED_URL = "https://hosted.example";
    const dir = workspace();
    await assert.rejects(connectWorkspace(dir, { code: "abcdefgh12", kit: "x", fetcher: (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch }), /isn't valid, or it has expired/);
    await assert.rejects(connectWorkspace(dir, { code: "bad code!", kit: "x" }), /doesn't look like a connect code/);
  });
});

describe("the way up: a bundle that holds a key", () => {
  test("bundleSecrets names the files that look like keys, before anything is written", () => {
    const dir = workspace();
    const clean = readBundle(packWorkspace(dir, { kit: "0.10.0" }).buffer);
    assert.deepEqual(bundleSecrets(clean), []);
    const planted = {
      ...clean,
      files: [
        ...clean.files,
        ...["facts.md", "notes/keys.txt"].map((file, index) => {
          const data = Buffer.from(index ? "token: ghp_abcdefghijklmnopqrstuvwxyz0123456789" : "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789");
          return { path: file, size: data.length, sha256: createHash("sha256").update(data).digest("hex"), data: data.toString("base64") };
        }),
      ],
    };
    assert.deepEqual(bundleSecrets(planted), ["facts.md", "notes/keys.txt"]);
    assert.deepEqual(bundleSecrets(readBundle(gzipSync(JSON.stringify(planted)))), ["facts.md", "notes/keys.txt"]);
  });
});
