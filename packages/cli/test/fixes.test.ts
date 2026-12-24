import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, test } from "node:test";

// The fix list by hand, through the built command (npm test builds first).
// Nothing here reaches the network: the fixes made need no page read live.
const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-fixes-cli-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const cleanEnv = () => {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
  for (const name of Object.keys(env)) {
    if (/^(OPENAI_API_KEY|OPENROUTER_API_KEY|GOOGLE_SERVICE_ACCOUNT_(FILE|JSON))$/i.test(name)) delete env[name];
  }
  return env;
};
function run(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env: cleanEnv(), encoding: "utf8" });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

const S = "https://acme.example";
const A = `h1-missing:${S}/a`;
const B = `h1-missing:${S}/b`;
const DATA = `structured-data-none:${S}/`;

/** A workspace with one audit on file: two pages without a main heading, and a home page without structured data. */
function workspace() {
  const project = fs.mkdtempSync(path.join(temp, "ws-"));
  assert.equal(run(project, "init", "--site", S).code, 0);
  const dir = path.join(project, "answerkit");
  const settings = path.join(dir, "answerkit.yaml");
  fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace(/^ {2}writer_model: .*$/m, "  writer_model: none"));
  fs.mkdirSync(path.join(dir, "audit"), { recursive: true });
  const finding = (id: string, severity: string, urls: string[]) => ({ id, severity, scope: "pages", title: `Found: ${id}.`, why: `Why ${id}.`, fix: `Fix ${id}.`, pages: urls.map((url) => ({ url })) });
  fs.writeFileSync(
    path.join(dir, "audit", "2026-12-01.json"),
    JSON.stringify({ format: 1, site: `${S}/`, startedAt: "2026-12-01T08:00:00.000Z", score: 70, counts: {}, pagesAudited: 3, findings: [finding("h1-missing", "medium", [`${S}/a`, `${S}/b`]), finding("structured-data-none", "low", [`${S}/`])] }),
  );
  return { project, fixes: () => JSON.parse(run(project, "fixes", "--json").out).fixes as { id: string; status: string; delivery?: { kind: string; file: string } }[] };
}
const status = (list: { id: string; status: string }[], id: string) => list.find((item) => item.id === id)?.status;

describe("answerkit fixes, by hand", () => {
  test("--done by an id, or the first letters of only one; the list from the same audit leaves it done", () => {
    const ws = workspace();
    assert.match(run(ws.project, "fixes").out, /3 to do, 0 sent, 0 done/);

    const many = run(ws.project, "fixes", "--done", "h1-missing");
    assert.equal(many.code, 2);
    assert.match(many.err, new RegExp(`2 fixes start with h1-missing: ${A.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}, ${B.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\. Give more of the id\\.`));
    assert.ok(ws.fixes().every((item) => item.status === "open"), "nothing was changed");

    const one = run(ws.project, "fixes", "--done", B);
    assert.equal(one.code, 0, one.err);
    assert.match(one.out, /Found: h1-missing\. \(https:\/\/acme\.example\/b\): done \(the next audit confirms it, or opens it again\)\./);
    const short = run(ws.project, "fixes", "--done", "structured");
    assert.equal(short.code, 0, short.err);
    // The list brings the queue up to date with the same audit: what was marked stays marked.
    assert.match(run(ws.project, "fixes").out, /1 to do, 0 sent, 2 done/);
    assert.equal(status(ws.fixes(), B), "done");
    assert.equal(status(ws.fixes(), DATA), "done");

    assert.equal(run(ws.project, "fixes", "--done", "nothing-like-it").code, 2);
  });

  test("--dismiss, then --open brings it back; one of them at a time", () => {
    const ws = workspace();
    assert.equal(run(ws.project, "fixes", "--dismiss", A).code, 0);
    assert.equal(status(ws.fixes(), A), "dismissed");
    const back = run(ws.project, "fixes", "--open", A);
    assert.equal(back.code, 0, back.err);
    assert.match(back.out, /: open again\./);
    assert.equal(status(ws.fixes(), A), "open");
    const both = run(ws.project, "fixes", "--done", A, "--open", B);
    assert.equal(both.code, 2);
    assert.match(both.err, /one of --next, --make, --done, --dismiss or --open at a time/);
  });

  test("--make makes the fix named, not the next in the queue", () => {
    const ws = workspace();
    const made = run(ws.project, "fixes", "--make", "structured-data");
    assert.equal(made.code, 0, made.err);
    assert.match(made.out, /^Made: Found: structured-data-none\. \(https:\/\/acme\.example\/\)/m);
    const list = ws.fixes();
    assert.equal(status(list, DATA), "sent");
    assert.equal(list.find((item) => item.id === DATA)?.delivery?.kind, "steps");
    assert.equal(status(list, A), "open", "the queue's first is left for --next");
    assert.equal(run(ws.project, "fixes", "--make", "h1-missing").code, 2, "the start of two ids names neither");
  });
});
