import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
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
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", ANSWERKIT_NO_REGISTRY: "1" };
  for (const name of Object.keys(env)) {
    if (/^(OPENAI_API_KEY|OPENROUTER_API_KEY|GOOGLE_SERVICE_ACCOUNT_(FILE|JSON)|DATAFORSEO_(LOGIN|PASSWORD)|BING_WEBMASTER_API_KEY)$/i.test(name)) delete env[name];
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
    assert.match(assistants.title, /ChatGPT \(API\) \(1 of 4\)/);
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
    // Not on npm (the registry check is off in tests): the release's two files.
    const v = VERSION.replace(/\./g, "\\.");
    assert.match(preview.out, new RegExp(`npx --yes --package https://github\\.com/naser01/answerkit/releases/download/v${v}/answerkit-core-${v}\\.tgz --package \\S+/answerkit-${v}\\.tgz answerkit run --dir answerkit`));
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

describe("the owner's own changes", () => {
  test("facts lists the fact base numbered, and adds, corrects and takes out a fact with its source", () => {
    const project = fresh("facts");
    run(project, "init", "--site", "https://acme.io");
    const file = path.join(project, "answerkit", "facts.md");
    assert.match(run(project, "facts").out, /facts\.md has no facts yet/);
    const added = run(project, "facts", "--add", "Plans start at $49 a month.", "--section", "prices", "--source", "https://acme.io/pricing");
    assert.equal(added.code, 0, added.out + added.err);
    assert.match(added.out, /Added to Prices in facts\.md \(line \d+\): Plans start at \$49 a month\./);
    run(project, "facts", "--add", "the cheapest", "--section", "Never claim");
    assert.equal(run(project, "facts", "--add", "No source.", "--section", "Proof").code, 2, "a fact needs a source");
    assert.match(run(project, "facts", "--add", "A fact.").err, /Say which section/);
    assert.match(run(project, "facts", "--add", "Two", "words").err, /put a fact in quotes/);
    const listed = run(project, "facts");
    assert.match(listed.out, /Prices\n {3}1\. Plans start at \$49 a month\. {2}\[source: https:\/\/acme\.io\/pricing\]\nNever claim\n {3}2\. the cheapest\n/);
    const changed = run(project, "facts", "--change", "1", "--text", "Plans start at $59 a month.");
    assert.equal(changed.code, 0, changed.err);
    assert.match(fs.readFileSync(file, "utf8"), /^- Plans start at \$59 a month\. \[source: https:\/\/acme\.io\/pricing\]$/m);
    assert.equal(run(project, "facts", "--change", "1", "--to-confirm").code, 0);
    assert.match(fs.readFileSync(file, "utf8"), /^- Plans start at \$59 a month\. \[to confirm\]$/m);
    assert.equal(run(project, "facts", "--change", "1").code, 2, "a change says what changes");
    assert.equal(run(project, "facts", "--change", "1", "--unknown", "--source", "x").code, 2);
    assert.equal(run(project, "facts", "--change", "9", "--text", "x").code, 2);
    const json = JSON.parse(run(project, "facts", "--json").out);
    assert.deepEqual(json.facts.map((fact: { n: number; status: string }) => [fact.n, fact.status]), [[1, "to-confirm"], [2, "never-claim"]]);
    assert.match(run(project, "facts", "--remove", "2").out, /Taken out of Never claim in facts\.md: the cheapest/);
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /^- the cheapest$/m);
  });

  test("plan --add, --next and --pace steer the plan; edit --by-hand and comment --done check what they're given", () => {
    const project = fresh("steer");
    run(project, "init", "--site", "https://acme.io");
    const settings = path.join(project, "answerkit", "answerkit.yaml");

    const added = run(project, "plan", "--add", "how to choose a bookkeeper");
    assert.equal(added.code, 0, added.out + added.err);
    assert.match(added.out, /Added how-to-choose-a-bookkeeper: "How to choose a bookkeeper"/);
    assert.match(added.out, /Plan refreshes keep it until you dismiss it/);
    assert.match(run(project, "plan", "--add", "How to choose a bookkeeper?").out, /Already in the plan: how-to-choose-a-bookkeeper/);
    assert.match(run(project, "plan", "--add", "how", "to", "choose").err, /Put the topic in quotes/);
    assert.equal(run(project, "plan", "--add", "?!").code, 2);

    run(project, "plan", "--add", "year-end tasks for a shop");
    const next = run(project, "plan", "year-end-tasks-for-a-shop", "--next");
    assert.equal(next.code, 0, next.err);
    assert.match(next.out, /year-end-tasks-for-a-shop: written \d{4}-\d\d-\d\d \(fixed\), the next writing day/);
    assert.equal(run(project, "plan", "--next").code, 2);

    // Skipped with a reason, which is kept; the same topic in other words isn't refused when the owner asks for it.
    assert.match(run(project, "plan", "year-end-tasks-for-a-shop", "--skip").err, /--skip/);
    assert.match(run(project, "plan", "year-end-tasks-for-a-shop", "--skip", "Not now").out, /Skipped year-end-tasks-for-a-shop: not now\. It may come back after 8 weeks/);
    assert.match(fs.readFileSync(path.join(project, "answerkit", "tracking.yaml"), "utf8"), /not_topics:\n {2}- topic: Year-end tasks for a shop\n {4}why: not now/);
    assert.match(run(project, "plan", "year-end-tasks-for-a-shop", "--status", "planned").out, /planned/);
    assert.doesNotMatch(fs.readFileSync(path.join(project, "answerkit", "tracking.yaml"), "utf8"), /^not_topics/m);
    assert.match(run(project, "plan", "--week").out, /This week, \d{4}-\d{2}-\d{2} to/);
    assert.match(run(project, "plan", "--leave", "pricing").err, /isn't a page's web address/);
    assert.equal(run(project, "plan", "--week", "--swap").code, 2);

    const paced = run(project, "plan", "--pace", "3", "--days", "tuesday,friday");
    assert.equal(paced.code, 0, paced.err);
    assert.match(paced.out, /Pace: 3 pieces of writing a week, on Tuesday and Friday/);
    assert.match(paced.out, /The daily run writes on monday, thursday \(schedule: write:\)/);
    const text = fs.readFileSync(settings, "utf8");
    assert.match(text, /^  per_week: 3$/m);
    assert.match(text, /^  days: \[tuesday, friday\]$/m);
    assert.match(text, /# The content plan's pace/);
    const refused = run(project, "plan", "--pace", "30");
    assert.equal(refused.code, 2);
    assert.match(refused.err, /0 to 21/);
    assert.equal(fs.readFileSync(settings, "utf8"), text);

    assert.match(run(project, "edit", "how-to-choose-a-bookkeeper", "--answers", "1").err, /--answers goes with --by-hand/);
    assert.match(run(project, "edit", "how-to-choose-a-bookkeeper", "--by-hand").err, /is planned; only a draft being written or waiting for review/);
    assert.match(run(project, "comment", "how-to-choose-a-bookkeeper", "--done", "x").err, /--done takes a comment's number/);
    assert.match(run(project, "comment", "how-to-choose-a-bookkeeper", "--done", "1").err, /is planned; only a draft/);
  });
});

describe("add-ons", () => {
  test("keywords: a quote, and what's needed, before anything is spent", () => {
    const project = fresh("keywords");
    run(project, "init");
    const quote = run(project, "keywords", "bookkeeping cost", "payroll software", "--serp");
    assert.equal(quote.code, 1, "no DataForSEO account yet");
    assert.match(quote.out, /Keyword data for 2 terms \(United States, en\): about \$0\.089/);
    assert.match(quote.out, /DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD/);
    assert.equal(fs.existsSync(path.join(project, "answerkit", "keywords")), false);
    assert.match(run(project, "keywords").out, /No keyword data yet/);
    assert.equal(run(project, "keywords", "x", "--yes").code, 1);
  });

  test("crawlers: a report from an access log, offline", () => {
    const project = fresh("crawlers");
    run(project, "init");
    const log = path.join(project, "access.log");
    fs.writeFileSync(
      log,
      [
        '20.171.207.10 - - [01/Dec/2026:08:00:00 +0000] "GET /guide HTTP/1.1" 200 512 "-" "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)"',
        '198.51.100.7 - - [01/Dec/2026:09:00:00 +0000] "GET / HTTP/1.1" 200 512 "-" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0"',
      ].join("\n"),
    );
    const result = run(project, "crawlers", log, "--offline");
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /2 lines read \(2 understood\), 2026-12-01 to 2026-12-01; 1 from search and AI crawlers/);
    assert.match(result.out, /GPTBot\s+1 requests \(1 by name only\)/);
    const reports = fs.readdirSync(path.join(project, "answerkit", "crawlers"));
    assert.ok(reports.some((name) => name.endsWith(".md")));
    assert.equal(run(project, "crawlers").code, 2);
  });

  test("the assistant connector speaks MCP over stdio and keeps to its rules", async () => {
    const project = fresh("mcp");
    run(project, "init");
    fs.writeFileSync(path.join(project, "answerkit", ".env"), "OPENAI_API_KEY=secret-test-value\n");
    const child = spawn(process.execPath, [CLI, "mcp"], { cwd: project, env: cleanEnv(), stdio: ["pipe", "pipe", "pipe"] });
    const replies = new Map<number, { result?: Record<string, unknown>; error?: { code: number } }>();
    let buffer = "";
    const waiting = new Map<number, () => void>();
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let newline;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const message = JSON.parse(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        replies.set(message.id, message);
        waiting.get(message.id)?.();
      }
    });
    let id = 0;
    const ask = (method: string, params: Record<string, unknown> = {}) => {
      const mine = ++id;
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: mine, method, params })}\n`);
      return new Promise<{ result?: Record<string, unknown>; error?: { code: number } }>((resolve) => waiting.set(mine, () => resolve(replies.get(mine)!)));
    };
    const call = async (name: string, args: Record<string, unknown>) => {
      const reply = await ask("tools/call", { name, arguments: args });
      const result = reply.result as { content: { text: string }[]; isError?: boolean };
      return { text: result.content[0].text, isError: Boolean(result.isError) };
    };
    try {
      const init = await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
      assert.equal(init.result!.protocolVersion, "2025-06-18");
      assert.equal((init.result!.serverInfo as { name: string }).name, "answerkit");
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      const tools = (await ask("tools/list")).result!.tools as { name: string }[];
      assert.deepEqual(tools.map((tool) => tool.name), ["answerkit_list", "answerkit_read", "answerkit"]);

      const listed = await call("answerkit_list", {});
      assert.match(listed.text, /^answerkit\.yaml$/m);
      assert.doesNotMatch(listed.text, /^\.env$/m);
      assert.match((await call("answerkit_read", { path: "profile.yaml" })).text, /^name:/m);
      const secret = await call("answerkit_read", { path: ".env" });
      assert.ok(secret.isError);
      assert.doesNotMatch(secret.text, /secret-test-value/);
      assert.ok((await call("answerkit_read", { path: "../access.log" })).isError);

      const status = await call("answerkit", { command: "status" });
      assert.match(status.text, /No unattended run yet/);
      assert.match(status.text, /\[exit code 0\]/);
      const spend = await call("answerkit", { command: "check", args: ["--yes"] });
      assert.ok(spend.isError);
      assert.match(spend.text, /^Not run: it spends money/);
      assert.match((await call("answerkit", { command: "schedule", args: ["--install", "local"] })).text, /ask them to run/);
      assert.match((await call("answerkit", { command: "init" })).text, /isn't available through the connector/);
      assert.match((await call("answerkit", { command: "plan", args: ["--dir", ".."] })).text, /leave out --dir/);
      assert.equal((await ask("no/such/method")).error!.code, -32601);
    } finally {
      child.stdin.end();
      await new Promise((resolve) => child.on("close", resolve));
    }
  });
});
