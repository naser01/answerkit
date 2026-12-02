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

describe("evidence, voice, export, learn", () => {
  const withInput = (cwd: string, input: string, ...args: string[]) => {
    const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env: cleanEnv(), encoding: "utf8", input });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };

  test("evidence from pasted text and from a file, logged, and refused when empty", () => {
    const project = fresh("evidence");
    run(project, "init");
    const pasted = withInput(project, "Buyer asked whether we file VAT returns.", "evidence", "-", "--label", "Call with a buyer");
    assert.equal(pasted.code, 0, pasted.err);
    assert.match(pasted.out, /Saved .*sources[\\/]evidence[\\/]\d{4}-\d\d-\d\d-call-with-a-buyer\.md \(7 words; git-ignored\)/);
    const notes = path.join(project, "notes.txt");
    fs.writeFileSync(notes, "They compared us with Globex.");
    assert.equal(run(project, "evidence", notes).code, 0);
    const files = fs.readdirSync(path.join(project, "answerkit", "sources", "evidence"));
    assert.equal(files.length, 2);
    const log = fs.readFileSync(path.join(project, "answerkit", "log.jsonl"), "utf8");
    assert.equal((log.match(/"command":"evidence"/g) ?? []).length, 2);
    assert.equal(withInput(project, "   ", "evidence", "-").code, 2);
    assert.equal(run(project, "evidence", "missing.txt").code, 2);
  });

  test("evidence needs a workspace", () => {
    const result = withInput(fresh("noworkspace"), "notes", "evidence", "-");
    assert.equal(result.code, 1);
    assert.match(result.err, /No workspace/);
  });

  test("voice measures files and saves the result", () => {
    const project = fresh("voice");
    run(project, "init");
    const page = path.join(project, "about.html");
    fs.writeFileSync(
      page,
      '<html lang="en"><body><main><p>We keep your books in order. You send us receipts each month. We send you clear reports every week. ' +
        "Your accountant gets everything on time. You never chase a missing invoice again.</p></main></body></html>",
    );
    const text = run(project, "voice", page);
    assert.equal(text.code, 0, text.err);
    assert.match(text.out, /Measured 1 page, 32 words/);
    assert.match(text.out, /Reading level {2}ease \d/);
    const json = JSON.parse(run(project, "voice", page, "--json").out);
    assert.equal(json.language, "en");
    assert.equal(json.sentences, 5);
    const short = path.join(project, "short.txt");
    fs.writeFileSync(short, "We keep your books in order. You send us receipts.");
    assert.match(run(project, "voice", short, "--lang", "en").out, /needs at least 30 words/);
    assert.ok(fs.existsSync(path.join(project, "answerkit", "sources", "voice.json")));
    assert.equal(run(project, "voice").code, 2);
  });

  test("export writes the fact base", () => {
    const project = fresh("export");
    run(project, "init");
    fs.appendFileSync(path.join(project, "answerkit", "facts.md"), "\n## Prices\n\n- From AED 499 a month. [source: https://acme.test/pricing]\n");
    const result = run(project, "export");
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /Exported 1 facts/);
    const json = JSON.parse(fs.readFileSync(path.join(project, "answerkit", "exports", "facts.json"), "utf8"));
    assert.equal(json.facts[0].source, "https://acme.test/pricing");
  });

  test("learn with no site anywhere says how to give one", () => {
    const project = fresh("learn");
    run(project, "init");
    const result = run(project, "learn");
    assert.equal(result.code, 2);
    assert.match(result.err, /Set `site` in profile\.yaml/);
    assert.equal(run(project, "learn", "--site", "acme.test", "--pages", "99").code, 2);
  });

  test("doctor: site not read yet is optional; sources git would commit is a problem", { skip: !hasGit && "git isn't installed" }, () => {
    const project = fresh("sources");
    spawnSync("git", ["init", "-q"], { cwd: project });
    run(project, "init");
    const before = doctorJson(project).report.findings.find((finding) => finding.id === "site")!;
    assert.equal(before.status, "optional");

    withInput(project, "Private call notes", "evidence", "-");
    assert.equal(doctorJson(project).report.findings.find((finding) => finding.id === "sources"), undefined, "ignored by the template");

    fs.writeFileSync(path.join(project, "answerkit", ".gitignore"), ".env\n");
    const { code, report } = doctorJson(project);
    assert.equal(code, 1);
    const sources = report.findings.find((finding) => finding.id === "sources")!;
    assert.equal(sources.status, "problem");
    assert.match(sources.title, /private call notes/);
  });
});

describe("run, schedule, status", () => {
  test("a run with nothing set up spends nothing, is logged, and shows in status and doctor", () => {
    const project = fresh("run");
    run(project, "init");
    const result = run(project, "run", "--json");
    assert.equal(result.code, 0, result.out + result.err);
    const report = JSON.parse(result.out) as { day: string; spentUsd: number; steps: { job: string; outcome: string }[] };
    assert.equal(report.spentUsd, 0);
    assert.ok(report.steps.every((step) => step.outcome !== "failed"), result.out);
    const status = run(project, "status");
    assert.equal(status.code, 0);
    assert.match(status.out, new RegExp(`Last run ${report.day}`));
    assert.match(status.out, /This month: \$0\.00 on checks \+ \$0\.00 on writing = \$0\.00 of the \$10\.00 cap/);
    const doctor = doctorJson(project).report.findings.find((finding) => finding.id === "run")!;
    assert.equal(doctor.status, "ok");
    assert.match(doctor.title, new RegExp(`Last unattended run ${report.day}`));
  });

  test("schedule shows first and changes nothing without --yes", () => {
    const project = fresh("schedule");
    run(project, "init");
    const shown = run(project, "schedule");
    assert.equal(shown.code, 0);
    assert.match(shown.out, /Tracking: monday · writing: monday, thursday \(gpt-5\.6-terra when no agent is present\) · approved pieces go to: document/);
    const preview = run(project, "schedule", "--install", "local", "--time", "06:45");
    assert.equal(preview.code, 0);
    assert.match(preview.out, /This adds a daily run at 06:45/);
    assert.match(preview.out, /Nothing installed yet/);
    assert.equal(fs.existsSync(path.join(project, "answerkit", "cache", "answerkit-run.cmd")), false);
    assert.equal(run(project, "schedule", "--time", "25:00").code, 2);
    assert.equal(run(project, "schedule", "--install", "cloud").code, 2);
  });

  test("schedule --install github writes the workflow into the site's repository", { skip: !hasGit && "git isn't installed" }, () => {
    const project = fresh("github");
    spawnSync("git", ["init", "-q"], { cwd: project });
    run(project, "init");
    const workflow = path.join(project, ".github", "workflows", "answerkit.yml");
    const preview = run(project, "schedule", "--install", "github");
    assert.equal(preview.code, 0, preview.err);
    assert.match(preview.out, new RegExp(`npx --yes answerkit@${VERSION.replace(/\./g, "\.")} run --dir answerkit`));
    assert.equal(fs.existsSync(workflow), false);
    const written = run(project, "schedule", "--install", "github", "--yes");
    assert.equal(written.code, 0, written.err);
    assert.match(fs.readFileSync(workflow, "utf8"), /cron: "0 6 \* \* \*"/);
    assert.match(run(project, "schedule").out, /GitHub Actions: workflow in \.github\/workflows\/answerkit\.yml/);

    const outside = fresh("outside");
    run(outside, "init");
    if (spawnSync("git", ["rev-parse"], { cwd: outside }).status !== 0) {
      const refused = run(outside, "schedule", "--install", "github");
      assert.equal(refused.code, 1);
      assert.match(refused.err, /isn't in a git repository/);
    }
  });
});
