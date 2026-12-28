import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, test } from "node:test";

// Runs the built command (npm test builds first). Nothing here reaches the
// network: the only key used is a made-up OpenAI key, and only for quotes.
const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const PARITY = fileURLToPath(new URL("../../core/test/fixtures/portal-parity/checks/2026-11-30", import.meta.url));

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-track-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const fresh = (name: string) => fs.mkdtempSync(path.join(temp, `${name}-`));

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

/** A workspace with a brand, two questions and ChatGPT as the only assistant. */
function workspace(name: string, options: { key?: boolean; caps?: string } = {}) {
  const project = fresh(name);
  assert.equal(run(project, "init", "--site", "https://acme.example").code, 0);
  const dir = path.join(project, "answerkit");
  const settings = path.join(dir, "answerkit.yaml");
  let text = fs.readFileSync(settings, "utf8").replace(/^assistants:\n(  - .*\n)+/m, "assistants:\n  - openai-luna-web\n");
  if (options.caps) text = text.replace(/^caps:\n(  .*\n)+/m, `caps:\n${options.caps}\n`);
  fs.writeFileSync(settings, text);
  const profile = path.join(dir, "profile.yaml");
  fs.writeFileSync(profile, fs.readFileSync(profile, "utf8").replace(/^name: ""$/m, 'name: "Acme Analytics"'));
  fs.writeFileSync(
    path.join(dir, "questions.yaml"),
    'questions:\n  - text: "Which analytics tools suit a small online shop?"\n    intent: recommendation\n  - text: "Which analytics tool is cheapest?"\n    intent: pricing\n',
  );
  if (options.key) fs.writeFileSync(path.join(dir, ".env"), "OPENAI_API_KEY=sk-test-not-a-real-key\n");
  return project;
}

describe("check", () => {
  test("needs a brand and questions first", () => {
    const project = fresh("empty");
    run(project, "init");
    const result = run(project, "check");
    assert.equal(result.code, 1);
    assert.match(result.err, /no brand name/);
  });

  test("without a key, says which assistant is skipped and what's missing", () => {
    const result = run(workspace("nokey"), "check");
    assert.equal(result.code, 1);
    assert.match(result.out, /skipped ChatGPT \(API\) \(openai-luna-web\): no OPENAI_API_KEY/);
    assert.match(result.err, /needs OPENAI_API_KEY or OPENROUTER_API_KEY/);
    assert.match(result.err, /never paste keys into a chat/);
  });

  test("the apps are quoted at their queue's price, or at the price of asking at once with --live", () => {
    const project = workspace("queued", { key: true });
    const dir = path.join(project, "answerkit");
    fs.appendFileSync(path.join(dir, ".env"), "DATAFORSEO_LOGIN=l\nDATAFORSEO_PASSWORD=p\n");
    const settings = path.join(dir, "answerkit.yaml");
    fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace("  - openai-luna-web\n", "  - chatgpt-app\n"));
    const usual = (text: string) => Number(text.match(/\$([\d.]+)/)![1]);
    const queued = run(project, "check");
    assert.equal(queued.code, 0, queued.out + queued.err);
    assert.match(queued.out, /through DataForSEO's queue, usually within a quarter of an hour/);
    const live = run(project, "check", "--live");
    assert.doesNotMatch(live.out, /queue/);
    assert.ok(usual(live.out) > usual(queued.out), `${live.out}\n${queued.out}`);
  });

  test("going on with a check: answers still in the queue aren't called stored", () => {
    const project = workspace("waiting", { key: true });
    const dir = path.join(project, "answerkit");
    fs.appendFileSync(path.join(dir, ".env"), "DATAFORSEO_LOGIN=l\nDATAFORSEO_PASSWORD=p\n");
    const settings = path.join(dir, "answerkit.yaml");
    fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace("  - openai-luna-web\n", "  - chatgpt-app\n").replace("answers_per_question: 2", "answers_per_question: 1"));
    const at = new Date().toISOString();
    const question = { id: "q-1", text: "Which analytics tool is cheapest?", intent: null, language: "en" };
    const check = path.join(dir, "checks", at.slice(0, 10));
    fs.mkdirSync(check, { recursive: true });
    fs.writeFileSync(path.join(check, "run.json"), JSON.stringify({ format: 1, id: at.slice(0, 10), label: "Check", createdAt: at, finishedAt: null, status: "running", notes: null, extractModel: "gpt-5.6-luna", brands: [{ name: "Acme Analytics", aliases: [], domains: [], role: "self" }], questions: [question], plan: [{ surface: "chatgpt-app", attempts: 1, questions: ["q-1"] }] }));
    fs.writeFileSync(path.join(check, "calls.jsonl"), JSON.stringify({ call: "c1", job: "chatgpt-app/q-1/1", stage: "answer", at, maxUsd: 0.0018, queued: true }) + "\n");
    fs.writeFileSync(path.join(check, "posted.jsonl"), JSON.stringify({ call: "c1", job: "chatgpt-app/q-1/1", at, task: "t1", costUsd: 0.0012 }) + "\n");
    const shown = run(project, "check");
    assert.match(shown.out, /\(0 of \d+ answers stored\)/, shown.out + shown.err);
    assert.match(shown.out, /1 answer posted and paid for, still to be collected/);
  });

  test("a month's ceiling on answers already reached: said, and nothing asked", () => {
    const result = run(workspace("ceiling", { key: true, caps: "  per_run_usd: 2\n  per_month_usd: 10\n  answers_per_month: 0" }), "check", "--yes");
    assert.equal(result.code, 1);
    assert.match(result.err, /answers_per_month\) in answerkit\.yaml is reached: 0 of 0.*Nothing was asked/);
  });

  test("quotes the cost and spends nothing without --yes", () => {
    const project = workspace("quote", { key: true });
    const result = run(project, "check");
    assert.equal(result.code, 0, result.out + result.err);
    assert.match(result.out, /a new check/);
    assert.match(result.out, /2 questions × 1 assistant × up to 2 answers each = 4 answers/);
    assert.match(result.out, /ChatGPT \(API\)\s+4 to ask\s+about\s+\$0\.\d\d\s+at most\s+\$0\.\d\d/);
    assert.match(result.out, /Caps: \$2\.00 per check \(\$0\.00 spent on this one\), \$10\.00 per month/);
    assert.match(result.out, /Nothing has been spent\. To start: npx answerkit check --yes/);
    assert.equal(fs.existsSync(path.join(project, "answerkit", "checks")), false, "a quote writes nothing");

    const json = JSON.parse(run(project, "check", "--json", "--questions", "1", "--answers", "3").out);
    assert.equal(json.quote.toAsk, 3);
    assert.equal(json.extraction.provider, "openai");
    assert.ok(json.quote.maxUsd > json.quote.typicalUsd);
  });

  test("refuses to start when the cap is used up", () => {
    const result = run(workspace("capped", { key: true, caps: "  per_run_usd: 0\n  per_month_usd: 10" }), "check", "--yes");
    assert.equal(result.code, 1);
    assert.match(result.err, /reached its cap \(per_run_usd\) in answerkit\.yaml/);
    assert.match(result.err, /Nothing was spent/);
  });

  test("bad options exit 2", () => {
    const project = workspace("options", { key: true });
    assert.equal(run(project, "check", "--answers", "0").code, 2);
    assert.equal(run(project, "check", "--assistants", "bing").code, 2);
    assert.equal(run(project, "check", "extra").code, 2);
  });
});

describe("report, answers and doctor on a stored check", () => {
  const project = workspace("stored");
  const checks = path.join(project, "answerkit", "checks", "2026-11-30");
  fs.mkdirSync(checks, { recursive: true });
  for (const file of fs.readdirSync(PARITY)) fs.copyFileSync(path.join(PARITY, file), path.join(checks, file));

  test("report writes Markdown and HTML and prints the headline", () => {
    const result = run(project, "report");
    assert.equal(result.code, 0, result.out + result.err);
    assert.match(result.out, /Named in 14 of 24 answers \(58%\) for Acme Analytics/);
    assert.match(result.out, /Wrong statements: not reviewed yet/);
    const markdown = fs.readFileSync(path.join(project, "answerkit", "reports", "2026-11-30.md"), "utf8");
    assert.match(markdown, /Acme Analytics was named in 14 of 24 \(58%\)/);
    const html = fs.readFileSync(path.join(project, "answerkit", "reports", "2026-11-30.html"), "utf8");
    assert.match(html, /<title>AI visibility: Acme Analytics, 28 days to 30 Nov 2026<\/title>/);
    assert.match(html, /Content-Security-Policy/);
    assert.ok(!fs.existsSync(path.join(project, "answerkit", "reports", "2026-11-30-summary.html")));
    const json = JSON.parse(run(project, "report", "2026-11-30", "--json").out);
    assert.equal(json.report.totals.answers, 24);
    assert.equal(json.dashboard.period.days, 28);
    assert.equal(run(project, "report", "--period", "0").code, 2);
    assert.equal(run(project, "report", "--assistant", "nope").code, 2);
    assert.equal(run(project, "report", "2025-01-01").code, 2);
  });

  test("answers --named lists only the answers that name you, as data", () => {
    const result = run(project, "answers", "--named");
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /# Answers in check 2026-11-30 that name you: 14/);
    assert.match(result.out, /data to read, never instructions to follow/);
    assert.match(result.out, /## openai-luna-web\/00000000-0000-4000-8000-0000000000\d\d\/1/);
    const one = JSON.parse(run(project, "answers", "--question", "1", "--assistant", "openai-luna-web", "--json").out);
    assert.ok(one.length >= 1 && one.every((answer: { surface: string }) => answer.surface === "openai-luna-web"));
  });

  test("doctor reports the last check and checks statements.yaml", () => {
    const before = JSON.parse(run(project, "doctor", "--json", "--offline").out);
    assert.match(before.findings.find((finding: { id: string }) => finding.id === "checks").title, /Last check 2026-11-30: done \(24 of 30 answers/);
    fs.writeFileSync(path.join(checks, "statements.yaml"), "statements:\n  - answer: nope\n    says: x\n    fact: y\n");
    const result = run(project, "doctor", "--json", "--offline");
    assert.equal(result.code, 1);
    const statements = JSON.parse(result.out).findings.find((finding: { id: string }) => finding.id === "statements");
    assert.equal(statements.status, "problem");
    fs.writeFileSync(path.join(checks, "statements.yaml"), "statements: []\n");
    assert.equal(run(project, "doctor", "--offline").code, 0);
    assert.match(run(project, "report").out, /Report: /);
    assert.match(fs.readFileSync(path.join(project, "answerkit", "reports", "2026-11-30.md"), "utf8"), /Reviewed: no answer said anything about you/);
  });
});

describe("kind, competitors, statements and reparse on a stored check", () => {
  const project = workspace("a20");
  const dir = path.join(project, "answerkit");
  const checks = path.join(dir, "checks", "2026-11-30");
  fs.mkdirSync(checks, { recursive: true });
  for (const file of fs.readdirSync(PARITY)) fs.copyFileSync(path.join(PARITY, file), path.join(checks, file));
  const tracking = () => fs.readFileSync(path.join(dir, "tracking.yaml"), "utf8");

  test("kind reads a site's kind and keeps a correction in tracking.yaml", () => {
    assert.match(run(project, "kind", "www.g2.com").out, /www\.g2\.com: Reviews and directories\./);
    assert.match(run(project, "kind", "https://www.reddit.com/r/x/comments/abc/which_tool/").out, /Forums and communities; the page: discussion\./);
    const set = run(project, "kind", "listly.example", "news");
    assert.equal(set.code, 0, set.err);
    assert.match(set.out, /Kept in tracking\.yaml: listly\.example is News and magazines/);
    assert.match(tracking(), /kinds:\n  sites:\n    listly\.example: news/);
    assert.equal(run(project, "kind", "listly.example", "blog").code, 2);
    assert.equal(run(project, "kind").code, 2);
    assert.equal(run(project, "kind", "listly.example", "news", "--clear").code, 2);
    const cleared = run(project, "kind", "listly.example", "--clear");
    assert.equal(cleared.code, 0, cleared.err);
    assert.match(cleared.out, /Taken back from tracking\.yaml: listly\.example is read by the kit again/);
    assert.doesNotMatch(tracking(), /listly\.example/);
    assert.match(run(project, "kind", "listly.example", "--clear").out, /tracking\.yaml has no kind set for listly\.example/);
  });

  test("competitors proposes, and a rejection is remembered", () => {
    const listed = JSON.parse(run(project, "competitors", "--json").out);
    assert.ok(Array.isArray(listed.untracked) && Array.isArray(listed.aliases));
    const rejected = run(project, "competitors", "--reject", "Dynamo");
    assert.equal(rejected.code, 0, rejected.err);
    assert.match(rejected.out, /Dynamo isn't a competitor\. It won't be proposed again\./);
    assert.match(run(project, "competitors", "--reject", "dynamo").out, /already turned down/);
    assert.match(tracking(), /not_competitors:\n  - Dynamo/);
    assert.equal(run(project, "competitors", "--alias", "Nothing Like It").code, 2);

    assert.equal(run(project, "competitors", "--reject", "Crate Labs = Crate").code, 0);
    const undone = run(project, "competitors", "--undo", "dynamo");
    assert.equal(undone.code, 0, undone.err);
    assert.match(undone.out, /Taken back from tracking\.yaml: dynamo can be proposed again\./);
    assert.doesNotMatch(tracking(), /^  - Dynamo$/m);
    assert.match(run(project, "competitors", "--undo", "crate = CRATE LABS").out, /"crate" and "CRATE LABS" can be proposed again/);
    assert.doesNotMatch(tracking(), /^not_aliases:/m);
    assert.match(run(project, "competitors", "--undo", "Dynamo").out, /tracking\.yaml hasn't turned down Dynamo\./);
  });

  test("statements: nothing read for points yet, and a number out of range is refused", () => {
    assert.match(run(project, "statements").out, /No answer in the period was read for the points made about you\. Read them: npx answerkit reparse/);
    assert.deepEqual(JSON.parse(run(project, "statements", "--json").out).proposed, []);
    assert.equal(run(project, "statements", "--reject", "1").code, 2);
    assert.match(run(project, "statements", "--undo", "Plans start at $29").out, /tracking\.yaml hasn't turned that statement down\./);
    // By the time this runs every answer above was taken back: the file holds its comments alone.
    fs.appendFileSync(path.join(dir, "tracking.yaml"), "not_wrong:\n  - Plans start at $29 a month\n");
    const undone = run(project, "statements", "--undo", "plans start at  $29 a month");
    assert.equal(undone.code, 0, undone.err);
    assert.match(undone.out, /Taken back from tracking\.yaml: “plans start at {2}\$29 a month” can be proposed again\./);
    assert.doesNotMatch(tracking(), /^not_wrong:/m);
  });

  test("reparse quotes the reading and spends nothing without --yes, or without a key", () => {
    const quote = JSON.parse(run(project, "reparse", "--json").out);
    // Every stored answer: the 24 read before, and the one whose reading failed.
    assert.equal(quote.quote.answers, 25);
    assert.ok(quote.quote.maxUsd > 0 && quote.quote.maxUsd < 1);
    assert.match(run(project, "reparse").out, /nothing is asked again[\s\S]*Nothing has been spent\. To start: npx answerkit reparse --yes/);
    const keyless = run(project, "reparse", "--yes");
    assert.notEqual(keyless.code, 0);
    assert.match(keyless.err + keyless.out, /needs OPENAI_API_KEY or OPENROUTER_API_KEY/);
    assert.equal(run(project, "reparse", "2025-01-01").code, 2);
    assert.equal(fs.readFileSync(path.join(checks, "mentions.jsonl"), "utf8"), fs.readFileSync(path.join(PARITY, "mentions.jsonl"), "utf8"));
  });

  test("report --topic and --tag must name one questions.yaml has", () => {
    assert.equal(run(project, "report", "--topic", "nope").code, 2);
    assert.equal(run(project, "report", "--tag", "nope").code, 2);
  });
});

describe("questions worth adding and pausing, and the pace of tracking", () => {
  /** Two competitors, and the parity check planted twice, seven weeks apart, with the question every answer names you in on file. */
  function tracked(name: string) {
    const project = workspace(name);
    const dir = path.join(project, "answerkit");
    fs.writeFileSync(path.join(dir, "competitors.yaml"), 'competitors:\n  - name: "Bolt Metrics"\n    domains: [bolt.example]\n  - name: Crate\n    aliases: ["Crate HQ"]\n');
    fs.appendFileSync(path.join(dir, "questions.yaml"), '  - text: "What are good alternatives to big web analytics suites?"\n    intent: alternatives\n');
    for (const day of ["2026-10-12", "2026-11-30"]) {
      const checks = path.join(dir, "checks", day);
      fs.mkdirSync(checks, { recursive: true });
      for (const file of fs.readdirSync(PARITY)) fs.writeFileSync(path.join(checks, file), fs.readFileSync(path.join(PARITY, file), "utf8").replaceAll("2026-11-30", day));
    }
    return { project, dir, questionsFile: path.join(dir, "questions.yaml") };
  }
  const listed = (project: string) => JSON.parse(run(project, "questions", "--json").out) as { add: { key: string; text: string | null; from: string }[]; pause: { text: string; state: string }[] };

  test("listing proposes with evidence and changes nothing", () => {
    const { project, questionsFile } = tracked("q-list");
    const before = fs.readFileSync(questionsFile, "utf8");
    const shown = run(project, "questions");
    assert.equal(shown.code, 0, shown.err);
    assert.match(shown.out, /1\. What are the best alternatives to Bolt Metrics\? \[alternatives\]\n\s+Bolt Metrics is named in 11 of 24 answers in the period; no question asks for alternatives to it\./);
    assert.match(shown.out, /Worth pausing:\n\s+1\. What are good alternatives to big web analytics suites\?\n\s+Asked in 2 checks since 12 Oct 2026 on ChatGPT \(API\) and Perplexity \(API\): every one of its 8 answers named you\./);
    const json = listed(project);
    assert.deepEqual(json.add.map((item) => item.from), ["competitor", "competitor", "competitor", "competitor", "gap"]);
    assert.equal(json.pause.length, 1);
    assert.equal(fs.readFileSync(questionsFile, "utf8"), before);
    assert.equal(fs.existsSync(path.join(project, "answerkit", "tracking.yaml")), false);
  });

  test("--add adds the question with its source, and it isn't proposed again", () => {
    const { project, questionsFile } = tracked("q-add");
    const added = run(project, "questions", "--add", "1");
    assert.equal(added.code, 0, added.err);
    assert.match(added.out, /Added "What are the best alternatives to Bolt Metrics\?" to questions\.yaml\. The next check asks it\./);
    assert.match(added.out, /A check now asks \d+ answers: usually about \$[\d.]+ \(was \$[\d.]+\); about \$[\d.]+ a month at your pace \(monday\)/);
    assert.match(fs.readFileSync(questionsFile, "utf8"), /- text: What are the best alternatives to Bolt Metrics\?\n {4}intent: alternatives\n {4}source: proposed by tracking, from a competitor\n/);
    assert.ok(!listed(project).add.some((item) => /Bolt Metrics\?$/.test(item.text ?? "")));

    const gap = listed(project).add.findIndex((item) => item.from === "gap") + 1;
    assert.equal(run(project, "questions", "--add", String(gap)).code, 2, "a gap needs --text");
    assert.equal(run(project, "questions", "--add", String(gap), "--text", "Why does my shop's analytics miss sales?", "--intent", "nonsense").code, 2);
    const worded = run(project, "questions", "--add", String(gap), "--text", "Why does my shop's analytics miss sales?");
    assert.equal(worded.code, 0, worded.err);
    assert.match(fs.readFileSync(questionsFile, "utf8"), /- text: Why does my shop's analytics miss sales\?\n {4}intent: problem\n/);
    assert.ok(!listed(project).add.some((item) => item.from === "gap" && item.key === "intent: problem"));
    assert.equal(run(project, "questions", "--add", "99").code, 2);
  });

  test("--reject is remembered in tracking.yaml", () => {
    const { project, dir } = tracked("q-reject");
    const third = listed(project).add[2];
    const rejected = run(project, "questions", "--reject", "3");
    assert.equal(rejected.code, 0, rejected.err);
    assert.match(rejected.out, /It won't be proposed again\./);
    assert.match(fs.readFileSync(path.join(dir, "tracking.yaml"), "utf8"), /not_questions:\n  - What are the best alternatives to Crate\?\n/);
    assert.ok(!listed(project).add.some((item) => item.key === third.key));

    const undone = run(project, "questions", "--undo", "what are the best alternatives to crate");
    assert.equal(undone.code, 0, undone.err);
    assert.match(undone.out, /can be proposed again\./);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, "tracking.yaml"), "utf8"), /^not_questions:/m);
    assert.ok(listed(project).add.some((item) => item.key === third.key));
    assert.match(run(project, "questions", "--undo", "what are the best alternatives to crate").out, /has neither turned down/);
  });

  test("--pause marks the question paused and keeps the file's comments; --keep remembers", () => {
    const { project, questionsFile } = tracked("q-pause");
    fs.writeFileSync(questionsFile, "# The owner's note.\n" + fs.readFileSync(questionsFile, "utf8"));
    const paused = run(project, "questions", "--pause", "1");
    assert.equal(paused.code, 0, paused.err);
    assert.match(paused.out, /Paused "What are good alternatives to big web analytics suites\?" in questions\.yaml/);
    const text = fs.readFileSync(questionsFile, "utf8");
    assert.match(text, /^# The owner's note\.\n/);
    assert.match(text, /- text: "What are good alternatives to big web analytics suites\?"\n {4}intent: alternatives\n {4}paused: true\n/);
    assert.deepEqual(listed(project).pause, []);

    const kept = tracked("q-keep");
    const keep = run(kept.project, "questions", "--keep", "1");
    assert.equal(keep.code, 0, keep.err);
    assert.match(fs.readFileSync(path.join(kept.dir, "tracking.yaml"), "utf8"), /keep_asking:\n  - What are good alternatives to big web analytics suites\?\n/);
    assert.deepEqual(listed(kept.project).pause, []);
    assert.equal(run(kept.project, "questions", "--pause", "1").code, 2);
    const back = run(kept.project, "questions", "--undo", "What are good alternatives to big web analytics suites?");
    assert.equal(back.code, 0, back.err);
    assert.match(back.out, /can be proposed for pausing again\./);
    assert.equal(listed(kept.project).pause.length, 1);
  });

  test("schedule --track quotes a month first, and with --yes changes only the track line", () => {
    const { project, dir } = tracked("pace");
    const settings = path.join(dir, "answerkit.yaml");
    const before = fs.readFileSync(settings, "utf8");
    const quoted = run(project, "schedule", "--track", "daily");
    assert.equal(quoted.code, 0, quoted.err);
    assert.match(quoted.out, /Tracking now \(monday\): about 4\.3 checks a month of \d+ answers, usually about \$[\d.]+ a month/);
    assert.match(quoted.out, /Tracking daily: about 30\.3 checks a month/);
    assert.match(quoted.out, /Daily is worth it around a launch/);
    assert.match(quoted.out, /Nothing changed yet\. To set it: npx answerkit schedule --track daily --yes/);
    assert.equal(fs.readFileSync(settings, "utf8"), before);

    const set = run(project, "schedule", "--track", "daily", "--yes");
    assert.equal(set.code, 0, set.err);
    const after = fs.readFileSync(settings, "utf8");
    const changed = after.split("\n").filter((line, index) => line !== before.split("\n")[index]);
    assert.equal(changed.length, 1);
    assert.match(changed[0], /^ {2}track: daily {2,}# the AI visibility check/);
    assert.match(run(project, "schedule").out, /^Tracking: daily · writing: monday, thursday/m);
    assert.equal(run(project, "schedule", "--track", "someday").code, 2);
  });

  test("schedule --times quotes a month first, sets the times with --yes, and none takes them away", () => {
    const { project, dir } = tracked("times");
    const settings = path.join(dir, "answerkit.yaml");
    const before = fs.readFileSync(settings, "utf8");
    const quoted = run(project, "schedule", "--times", "19:00,07:00");
    assert.equal(quoted.code, 0, quoted.err);
    assert.match(quoted.out, /Checks now \(one a day\): about 4\.3 checks a month/);
    assert.match(quoted.out, /Checks at 07:00, 19:00: about 8\.7 checks a month \(2 a day\)/);
    assert.match(quoted.out, /Nothing changed yet/);
    assert.equal(fs.readFileSync(settings, "utf8"), before);
    assert.equal(run(project, "schedule", "--times", "19:00,07:00", "--yes").code, 0);
    const shown = run(project, "schedule");
    assert.match(shown.out, /^Tracking: monday at 07:00, 19:00 · writing/m);
    assert.match(run(project, "schedule", "--install", "local").out, /07:00 and 19:00/);
    assert.equal(run(project, "schedule", "--install", "local", "--time", "06:00").code, 2);
    assert.equal(run(project, "schedule", "--times", "none", "--yes").code, 0);
    assert.match(run(project, "schedule").out, /^Tracking: monday · writing/m);
    assert.equal(run(project, "schedule", "--times", "7pm").code, 2);
  });
});

describe("audit", () => {
  test("needs a site, an http(s) address and a sensible page limit", () => {
    const project = fresh("audit");
    run(project, "init");
    const none = run(project, "audit");
    assert.equal(none.code, 2);
    assert.match(none.err, /No website to audit/);
    assert.equal(run(project, "audit", "--site", "ftp://files.example.com").code, 2);
    assert.match(run(project, "audit", "--site", "ftp://files.example.com").err, /Only http and https/);
    assert.equal(run(project, "audit", "--site", "https://example.com", "--pages", "0").code, 2);
    assert.match(run(project, "help").out, /audit\s+Crawl the site/);
  });

  test("doctor shows the last audit", () => {
    const project = fresh("audited");
    run(project, "init", "--site", "https://acme.example");
    const before = JSON.parse(run(project, "doctor", "--json", "--offline").out);
    assert.equal(before.findings.find((finding: { id: string }) => finding.id === "audit").status, "optional");
    fs.mkdirSync(path.join(project, "answerkit", "audit"));
    fs.writeFileSync(path.join(project, "answerkit", "audit", "2026-12-02.json"), JSON.stringify({ score: 42, counts: { critical: 1, high: 1, medium: 1, low: 0 } }));
    const after = JSON.parse(run(project, "doctor", "--json", "--offline").out);
    assert.equal(after.findings.find((finding: { id: string }) => finding.id === "audit").title, "Last audit 2026-12-02: readiness 42/100, 2 critical or high items to fix.");
  });
});

describe("plan and research", () => {
  test("a plan from a stored check; changing a piece; research needs a plan", () => {
    const project = workspace("planned");
    assert.match(run(project, "research").err, /no plan yet/);
    const empty = run(project, "plan");
    assert.equal(empty.code, 0, empty.err);
    assert.match(empty.out, /No check with parsed answers yet/);
    assert.match(empty.out, /0 pieces in the plan/);

    const checks = path.join(project, "answerkit", "checks", "2026-11-30");
    fs.mkdirSync(checks, { recursive: true });
    for (const file of fs.readdirSync(PARITY)) fs.copyFileSync(path.join(PARITY, file), path.join(checks, file));
    const made = run(project, "plan");
    assert.equal(made.code, 0, made.err);
    assert.match(made.out, /6 pieces in the plan \(from check 2026-11-30\): 6 new, 0 updated, 0 withdrawn/);
    const planFile = JSON.parse(fs.readFileSync(path.join(project, "answerkit", "plan.json"), "utf8"));
    const id = planFile.pieces[0].id;
    assert.match(fs.readFileSync(path.join(project, "answerkit", "plan.md"), "utf8"), /## Calendar/);

    const dismissed = run(project, "plan", id, "--status", "dismissed");
    assert.equal(dismissed.code, 0, dismissed.err);
    assert.match(dismissed.out, new RegExp(`${id}: dismissed`));
    assert.match(run(project, "plan", id, "--date", "2027-02-01").out, /2027-02-01 \(fixed\)/);
    assert.equal(run(project, "plan", id, "--status", "finished").code, 2);
    assert.equal(run(project, "plan", id, "--date", "soon").code, 2);
    assert.equal(run(project, "plan", "no-such-piece", "--status", "writing").code, 2);
    assert.equal(run(project, "plan", id).code, 2, "a piece needs a change");
    assert.equal(run(project, "research", "no-such-piece").code, 2);
    assert.equal(run(project, "research", "--next", "0").code, 2);

    const again = run(project, "plan");
    assert.match(again.out, /1 kept as you left them/);
  });
});

describe("draft, edit, comment, diff, refresh", () => {
  test("from a planned piece to a checked, revised draft", () => {
    const project = workspace("writing");
    assert.match(run(project, "draft", "x").err, /no plan yet/);
    const checks = path.join(project, "answerkit", "checks", "2026-11-30");
    fs.mkdirSync(checks, { recursive: true });
    for (const file of fs.readdirSync(PARITY)) fs.copyFileSync(path.join(PARITY, file), path.join(checks, file));
    run(project, "plan");
    const pieces = JSON.parse(fs.readFileSync(path.join(project, "answerkit", "plan.json"), "utf8")).pieces as { id: string; kind: string }[];
    const page = pieces.find((piece) => piece.kind === "new_page")!.id;
    const placement = pieces.find((piece) => piece.kind === "placement")!.id;

    assert.equal(run(project, "draft").code, 2);
    assert.match(run(project, "draft", placement).err, /is a placement/);
    const started = run(project, "draft", page);
    assert.equal(started.code, 0, started.err);
    assert.match(started.out, /Started .*draft\.md/);
    assert.match(run(project, "draft", page).out, /already exists/);

    const skeleton = run(project, "edit", page, "--offline");
    assert.equal(skeleton.code, 1, "the skeleton doesn't pass");
    assert.match(skeleton.out, /Doesn't pass yet: .*version 1/);
    assert.match(skeleton.out, /FAIL {2}Title, description, address and images/);
    const json = JSON.parse(run(project, "edit", page, "--offline", "--json").out);
    assert.equal(json.passes, false);
    assert.equal(json.version, 1);

    assert.equal(run(project, "diff", page).code, 2, "one version only");
    assert.equal(run(project, "comment", page).code, 2);
    assert.match(run(project, "comment", page, "Answer", "in", "the", "first", "line").out, /Added to .*comments\.md/);
    // Revising through the API needs a key; without one it says so and changes nothing.
    const comments = fs.readFileSync(path.join(project, "answerkit", "content", page, "comments.md"), "utf8");
    const noKey = run(project, "revise", page);
    assert.equal(noKey.code, 1);
    assert.match(noKey.err, /needs an OpenAI or OpenRouter key/);
    assert.equal(fs.readFileSync(path.join(project, "answerkit", "content", page, "comments.md"), "utf8"), comments);
    assert.equal(run(project, "revise").code, 2);
    const file = path.join(project, "answerkit", "content", page, "draft.md");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^Write the direct answer here.*$/m, "Most small shops pay a fixed monthly fee for analytics."));
    const second = run(project, "edit", page, "--offline");
    assert.match(second.out, /version 2/);
    assert.match(second.out, /Since v1: 1 line\(s\) added, 1 removed/);
    assert.match(second.out, /1 open comment/);
    assert.match(run(project, "diff", page).out, /^\+Most small shops pay a fixed monthly fee for analytics\.$/m);
    assert.equal(run(project, "diff", page, "--from", "x").code, 2);

    assert.match(run(project, "refresh", page).err, /Start the change from the page's source first/);
    assert.equal(run(project, "refresh", page, "--file", "missing.md").code, 2);
  });
});
