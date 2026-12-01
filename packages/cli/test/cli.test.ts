import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, test } from "node:test";

// Runs the built command (npm test builds first), as a user would.
const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-cli-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const fresh = (name: string) => fs.mkdtempSync(path.join(temp, `${name}-`));

/** The developer's own keys must not leak into the tests. */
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

type Report = { ok: boolean; workspace: string | null; findings: { id: string; status: string; title: string }[] };
const doctorJson = (cwd: string, ...args: string[]) => {
  const result = run(cwd, "doctor", "--json", "--offline", ...args);
  return { ...result, report: JSON.parse(result.out) as Report };
};

const hasGit = spawnSync("git", ["--version"]).status === 0;

describe("the answerkit command", () => {
  test("prints its version and help", () => {
    assert.equal(run(temp, "--version").out.trim(), VERSION);
    const help = run(temp, "help");
    assert.equal(help.code, 0);
    assert.match(help.out, /init \[folder\]/);
    assert.match(help.out, /doctor/);
  });

  test("an unknown command or option exits 2 and points to help", () => {
    const unknown = run(temp, "launch");
    assert.equal(unknown.code, 2);
    assert.match(unknown.err, /Unknown command "launch"/);
    assert.equal(run(temp, "doctor", "--fast").code, 2);
  });
});

describe("doctor", () => {
  test("runs on a folder with nothing set up, and says what to do first", () => {
    const result = run(fresh("empty"), "doctor");
    assert.equal(result.code, 0, result.out + result.err);
    assert.match(result.out, /No workspace in this folder/);
    assert.match(result.out, /npx answerkit init/);
  });

  test("after init: finds the workspace, no problems, nothing to fix but setup", () => {
    const project = fresh("project");
    assert.equal(run(project, "init", "--site", "https://acme.io").code, 0);
    const { code, report } = doctorJson(project);
    assert.equal(code, 0);
    assert.equal(report.ok, true);
    assert.equal(path.basename(report.workspace!), "answerkit");
    const ids = report.findings.map((finding) => finding.id);
    for (const file of ["answerkit.yaml", "profile.yaml", "facts.md", "voice.md", "questions.yaml", "competitors.yaml"]) {
      assert.ok(ids.includes(`file:${file}`), file);
    }
    assert.deepEqual(report.findings.filter((finding) => finding.status === "problem"), []);
  });

  test("a broken file is a problem and the exit code is 1", () => {
    const project = fresh("broken");
    run(project, "init");
    fs.writeFileSync(path.join(project, "answerkit", "answerkit.yaml"), "format: 1\nassistants: [chatgpt]\n");
    const result = run(project, "doctor", "--offline");
    assert.equal(result.code, 1);
    assert.match(result.out, /answerkit\.yaml has a problem/);
    assert.match(result.out, /"chatgpt", which isn't an assistant/);
  });

  test("reads keys from the workspace's .env without ever printing them", () => {
    const project = fresh("keys");
    run(project, "init");
    fs.writeFileSync(path.join(project, "answerkit", ".env"), "OPENAI_API_KEY=sk-secret-value-123\n");
    const { report, out } = doctorJson(project);
    const key = report.findings.find((finding) => finding.id === "key:OPENAI_API_KEY")!;
    assert.equal(key.status, "ok");
    assert.match(key.title, /set \(from .*\.env\)/);
    assert.ok(!out.includes("sk-secret-value-123"));
    assert.ok(!run(project, "doctor", "--offline").out.includes("sk-secret-value-123"));
    const assistants = report.findings.find((finding) => finding.id === "assistants")!;
    assert.match(assistants.title, /ChatGPT \(1 of 4\)/);
  });

  test("--dir that isn't a workspace is a problem", () => {
    const result = run(fresh("nodir"), "doctor", "--offline", "--dir", "nowhere");
    assert.equal(result.code, 1);
    assert.match(result.out, /There's no workspace at nowhere/);
  });

  test("in a git repository, a .env git would commit is a problem", { skip: !hasGit && "git isn't installed" }, () => {
    const project = fresh("git");
    spawnSync("git", ["init", "-q"], { cwd: project });
    run(project, "init");
    fs.writeFileSync(path.join(project, "answerkit", ".env"), "OPENROUTER_API_KEY=or-x\n");
    const ignored = doctorJson(project).report.findings.find((finding) => finding.id === "env")!;
    assert.equal(ignored.status, "ok");
    assert.match(ignored.title, /ignored by git/);

    fs.rmSync(path.join(project, "answerkit", ".gitignore"));
    const { code, report } = doctorJson(project);
    assert.equal(code, 1);
    const env = report.findings.find((finding) => finding.id === "env")!;
    assert.equal(env.status, "problem");
    assert.match(env.title, /git doesn't ignore/);
  });
});

describe("init", () => {
  test("into a named folder, then again without overwriting", () => {
    const project = fresh("named");
    const first = run(project, "init", "seo");
    assert.equal(first.code, 0);
    assert.match(first.out, /Created a workspace in seo/);
    assert.match(first.out, /never paste keys into a chat/);
    const second = run(project, "init", "seo");
    assert.match(second.out, /already has every file; nothing changed/);
    assert.equal(doctorJson(project, "--dir", "seo").report.ok, true);
  });

  test("a bad --site exits 2 with a plain message", () => {
    const result = run(fresh("badsite"), "init", "--site", "not a site");
    assert.equal(result.code, 2);
    assert.match(result.err, /isn't a web address/);
  });
});
