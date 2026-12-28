import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { updatePiece } from "../src/planning/make.ts";
import { loadPlan, savePlan } from "../src/planning/plan.ts";
import { loadPublish, markPublished } from "../src/publishing/publish.ts";
import { buildProof, proofMarkdown } from "../src/proof/proof.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import type { Asker, Extractor } from "../src/tracking/run.ts";
import { githubWorkflow, localSchedule, runCommand, scheduleName } from "../src/unattended/scheduler.ts";
import { runScheduled, waitingForOwner, writingSpend, type RunProgress } from "../src/unattended/run.ts";
import { FILES } from "../src/workspace/files.ts";
import { parseLog, parseSettings } from "../src/workspace/formats.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { writeQuestions } from "../src/workspace/write.ts";
import type { Writer } from "../src/writing/api-writer.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-unattended-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const QUESTIONS = ["How much does bookkeeping cost for a small online shop?", "What does monthly bookkeeping cost for an ecommerce store?"];

/** A workspace for Acme Books with two pricing questions, its facts, and the given settings appended. */
function workspace(name: string, settings = "") {
  const dir = path.join(temp, name);
  initWorkspace(dir, { site: "https://acme.example" });
  const edit = (file: string, change: (text: string) => string) => fs.writeFileSync(path.join(dir, file), change(fs.readFileSync(path.join(dir, file), "utf8")));
  edit("profile.yaml", (text) => text.replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^languages: \[\]$/m, "languages: [en]"));
  edit("questions.yaml", (text) => text.replace(/^questions: \[\]$/m, `questions:\n${QUESTIONS.map((question) => `  - text: "${question}"\n    intent: pricing`).join("\n")}`));
  edit("answerkit.yaml", (text) => `${text.replace(/^answers_per_question: 2$/m, "answers_per_question: 1").replace(/^assistants:\n(?:  - .*\n)+/m, "assistants:\n  - openai-luna-web\n").replace(/^  per_week: 2$/m, "  per_week: 1")}\n${settings}${settings.includes("keywords:") ? "" : "\nkeywords:\n  research: false\n"}`);
  fs.writeFileSync(path.join(dir, "facts.md"), "# Facts\n\n## Prices\n\n- Acme Books keeps the books of online shops from $49 a month [source: pricing page]\n- The Growth plan is $99 a month [source: pricing page]\n");
  return dir;
}

/** Assistants that never name Acme Books, so every question is a gap. */
function assistants() {
  const asked: string[] = [];
  const ask: Asker = async (surface, question) => {
    asked.push(question);
    return {
      model: surface.model,
      text: "Bolt Ledger is a common choice for online shops.",
      citations: [{ url: "https://bolt.example/pricing", domain: "bolt.example", title: "Bolt pricing" }],
      usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, reasoningTokens: 0 },
      searchCalls: 1,
      costUsd: 0.02,
      costSource: "estimate",
      latencyMs: 1,
      raw: {},
    };
  };
  const extract: Extractor = async () => ({ costUsd: 0.001, mentions: [{ name: "Bolt Ledger", kind: "software", recommended: true, snippet: "" }] });
  return { ask, extract, asked };
}

const FILLER = [
  ["Shops need their books kept so they see cash, stock and tax clearly", "item"],
  ["Stores selling online reconcile payouts, refunds and platform fees every month", "entry"],
];

/** A pretend writer: a page that passes the editor, for whichever piece it's asked for. */
function writer(calls: { kind: string; piece: string }[], options: { fail?: boolean } = {}): Writer {
  let pieces = 0;
  const seen = new Map<string, number>();
  return async ({ kind, input }) => {
    if (options.fail) throw new Error("The writing model didn't answer (HTTP 503).");
    const piece = /^PIECE: (.+)$/m.exec(input)![1];
    calls.push({ kind, piece });
    if (kind === "revise") {
      const current = input.slice(input.indexOf("CURRENT DRAFT:\n") + 15, input.indexOf("\nMATERIAL:\n")).trim();
      return { draft: `${current}\n\nFees stay the same each month, which makes cash flow easier to plan.\n`, changes: ["Added how fees work"], costUsd: 0.05, model: "gpt-5.6-terra" };
    }
    const question = /^TARGET QUESTION: (.+)$/m.exec(input)![1];
    if (!seen.has(piece)) seen.set(piece, pieces++);
    const [sentence, word] = FILLER[seen.get(piece)! % FILLER.length];
    const draft = `---
piece: ${piece}
title: "What bookkeeping costs an online shop | Acme Books"
description: "Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books starts at $49 a month."
slug: /guides/${piece}
language: en
format: pricing-explainer
target_questions:
  - "${question}"
images:
  - description: "A table of prices"
    alt: "Monthly bookkeeping prices"
schema: |
  {"@context": "https://schema.org", "@type": "Article", "headline": "${question}"}
---

# ${question}

Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books keeps the books of online shops from $49 a month; see our [pricing](/pricing) and the [full guide](https://acme.example/guides/full).

## What you get

| Plan | Price |
|---|---|
| Starter | $49 a month |
| Growth | $99 a month |

${Array.from({ length: 40 }, (_, index) => `${sentence}, ${word} ${index}.`).join(" ")}
`;
    return { draft, changes: [], costUsd: 0.12, model: "gpt-5.6-terra" };
  };
}

const fetcher = async (url: string) => ({ url, html: "<html><head><title>Bolt pricing</title></head><body><main><h1>Bolt pricing</h1><p>Bolt Ledger costs $59 a month for online shops.</p></main></body></html>" });
const at = (day: number, hour = 7) => new Date(2026, 11, day, hour);
const runs = (dir: string) => parseLog(fs.readFileSync(path.join(dir, FILES.log), "utf8")).value.filter((entry) => entry.command === "run");

describe("two weeks of scheduled runs", () => {
  const dir = workspace("two-weeks");
  const { ask, extract, asked } = assistants();
  const calls: { kind: string; piece: string }[] = [];
  const options = { ask, extract, writer: writer(calls), fetcher };
  const reports: Record<number, Awaited<ReturnType<typeof runScheduled>>> = {};
  const done = (day: number, job: string) => reports[day].steps.filter((step) => step.job === job && step.outcome === "done").map((step) => step.piece ?? job);

  test("Monday 7 December to Sunday 20 December: the owner only approves and comments", async () => {
    for (let day = 7; day <= 20; day++) {
      // The owner's part, before the day's run: approve on Fridays, and one comment on Tuesday the 15th.
      for (const piece of loadPlan(dir)?.pieces.filter((item) => item.status === "review") ?? []) {
        if (day === 15) fs.appendFileSync(path.join(dir, "content", piece.id, "comments.md"), "- [ ] 2026-12-15: say how the fees work\n");
        if (day === 11 || day === 18) updatePiece(dir, piece.id, { status: "approved" }, at(day, 6));
      }
      reports[day] = await runScheduled(dir, { ...options, now: at(day) });
    }
    const [first, second] = loadPlan(dir)!.pieces.map((piece) => piece.id);

    // Tracking: a check each Monday, finished the same day; none on other days.
    const store = new FileCheckStore(dir);
    assert.deepEqual(await store.listChecks(), ["2026-12-07", "2026-12-14"]);
    for (const id of await store.listChecks()) assert.equal((await store.loadCheck(id))?.status, "done");
    assert.equal(asked.length, 4, "two questions on one assistant, once each, on two Mondays");
    for (let day = 7; day <= 20; day++) assert.equal(reports[day].steps.some((step) => step.job === "check"), day === 7 || day === 14, `check on the ${day}th`);

    // Writing: Mondays and Thursdays only. The plan made on Monday dates the first piece Thursday;
    // each piece is drafted on its day and passes the editor.
    for (let day = 7; day <= 20; day++) assert.equal(reports[day].steps.some((step) => step.job === "plan"), [7, 10, 14, 17].includes(day), `writing on the ${day}th`);
    assert.deepEqual(done(10, "draft"), [first]);
    assert.deepEqual(done(14, "draft"), [second]);
    assert.deepEqual(Object.values(reports).flatMap((report) => report.steps.filter((step) => step.job === "draft").map((step) => step.outcome)), ["done", "done"]);

    // The comment was answered on Thursday, and ticked with what changed.
    assert.deepEqual(done(17, "revise"), [second]);
    assert.match(fs.readFileSync(path.join(dir, "content", second, "comments.md"), "utf8"), /- \[x\] 2026-12-15: say how the fees work → v\d+: Added how fees work/);
    assert.match(fs.readFileSync(path.join(dir, "content", second, "draft.md"), "utf8"), /Fees stay the same each month/);

    // Publishing: approved on Friday, sent as a document on the next writing day.
    assert.deepEqual(done(14, "publish"), [first]);
    assert.ok(loadPublish(dir, first)?.targets.document);
    assert.equal(loadPublish(dir, second), null, "approved on the 18th: it goes out on Monday the 21st");
    assert.deepEqual(waitingForOwner(dir), []);

    // Every day logged, with what it did and what it spent, all within the caps.
    const log = runs(dir);
    assert.deepEqual(log.map((entry) => entry.day), Array.from({ length: 14 }, (_, index) => `2026-12-${String(7 + index).padStart(2, "0")}`));
    for (const entry of log) assert.equal(typeof entry.spentUsd, "number");
    const writing = writingSpend(dir, new Date(2026, 11, 1));
    assert.ok(Math.abs(writing - (0.12 * 2 + 0.05)) < 1e-9, `writing spend ${writing}`);
    assert.ok(log.reduce((sum, entry) => sum + Number(entry.spentUsd), 0) < 10);
    assert.deepEqual(calls.map((call) => call.kind), ["draft", "draft", "revise"]);
  });

  test("a second run the same day does nothing twice", async () => {
    const again = await runScheduled(dir, { ...options, now: at(14, 18) });
    assert.deepEqual(again.steps, []);
  });

  test("the next writing day sends the second piece", async () => {
    const monday = await runScheduled(dir, { ...options, now: at(21) });
    const second = loadPlan(dir)!.pieces[1].id;
    assert.deepEqual(monday.steps.filter((step) => step.job === "publish").map((step) => [step.piece, step.outcome, step.detail]), [[second, "done", "sent to document as a draft"]]);
  });

  test("approved pieces go where whoever runs the kit says, with its sign-ins", async () => {
    const settings = path.join(dir, "answerkit.yaml");
    fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace(/^  publish: \[document\]/m, "  publish: [document, wordpress]"));
    process.env.WORDPRESS_USER = "env-user";
    process.env.WORDPRESS_APP_PASSWORD = "env-password";
    const sent: { url: string; authorization: string }[] = [];
    const publishFetcher = (async (url: string, init: RequestInit = {}) => {
      sent.push({ url, authorization: String((init.headers as Record<string, string>).Authorization) });
      const media = url.includes("/wp/v2/media") ? { source_url: `https://blog.acme.example/wp-content/uploads/${sent.length}.png` } : {};
      return new Response(JSON.stringify({ id: sent.length, status: "draft", ...media }), { status: 201, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      const thursday = await runScheduled(dir, {
        ...options,
        now: at(24),
        publishFetcher,
        publish: { wordpressUrl: "https://blog.acme.example", credentials: { wordpress: { user: "site-user", password: "site-password" } } },
      });
      const [first, second] = loadPlan(dir)!.pieces.map((piece) => piece.id);
      assert.deepEqual(
        thursday.steps.filter((step) => step.job === "publish").map((step) => [step.piece, step.outcome, step.detail]),
        [
          [first, "done", "sent to wordpress as a draft"],
          [second, "done", "sent to wordpress as a draft"],
        ],
      );
      const posts = sent.filter((call) => call.url.endsWith("/wp/v2/posts"));
      assert.equal(posts.length, 2);
      assert.ok(sent.filter((call) => call.url.endsWith("/wp/v2/media")).length >= 2, "each piece's cover went to the media library");
      assert.ok(sent.every((call) => call.url.startsWith("https://blog.acme.example/wp-json/wp/v2/")));
      for (const call of sent) assert.equal(call.authorization, `Basic ${Buffer.from("site-user:site-password").toString("base64")}`);
    } finally {
      delete process.env.WORDPRESS_USER;
      delete process.env.WORDPRESS_APP_PASSWORD;
    }
  });
});

describe("when writing can't happen", () => {
  test("no agent and no key: the piece is researched and waits for the agent", async () => {
    const dir = workspace("no-writer");
    const { ask, extract } = assistants();
    await runScheduled(dir, { ask, extract, writer: null, fetcher, now: at(7) });
    const report = await runScheduled(dir, { ask, extract, writer: null, fetcher, now: at(10) });
    const draft = report.steps.find((step) => step.job === "draft")!;
    assert.equal(draft.outcome, "skipped");
    assert.match(draft.detail, /waits for the agent/);
    assert.ok(report.steps.some((step) => step.job === "research" && step.outcome === "done"));
    assert.ok(fs.existsSync(path.join(dir, "content", draft.piece!, "research.md")));
    // Still due on the next writing day, not moved later by the plan's refresh.
    const monday = await runScheduled(dir, { ask, extract, writer: null, fetcher, now: at(14) });
    assert.equal(monday.steps.find((step) => step.job === "draft")?.piece, draft.piece);
  });

  test("a page that compares waits for the facts it needs; with them, it's written", async () => {
    const dir = workspace("compares");
    const { ask, extract } = assistants();
    await runScheduled(dir, { ask, extract, writer: null, fetcher, now: at(7) });
    // Every page of the plan a comparison, and the fact base with two sourced facts: none can present the business yet.
    const plan = loadPlan(dir)!;
    savePlan(dir, { ...plan, pieces: plan.pieces.map((piece) => (piece.kind === "new_page" ? { ...piece, format: "Comparison page" } : piece)) }, "");
    const calls: { kind: string; piece: string }[] = [];
    const waiting = await runScheduled(dir, { ask, extract, writer: writer(calls), fetcher, now: at(10) });
    const step = waiting.steps.find((item) => item.job === "draft")!;
    assert.equal(step.outcome, "skipped");
    assert.match(step.detail, /waits? for facts: the fact base has 2 sourced facts about Acme Books, and a comparison needs 3/);
    assert.equal(calls.length, 0, "nothing is written to fail the editor");
    // A third sourced fact: the next writing day writes it.
    fs.appendFileSync(path.join(dir, "facts.md"), "- Over 120 shops use Acme Books [source: owner interview]\n");
    const written = await runScheduled(dir, { ask, extract, writer: writer(calls), fetcher, now: at(14) });
    assert.ok(written.steps.some((item) => item.job === "draft" && item.outcome !== "skipped"), JSON.stringify(written.steps));
    assert.ok(calls.some((call) => call.kind === "draft"));
  });

  test("the cap: writing that could go over it waits, and nothing is spent", async () => {
    const dir = workspace("capped");
    const { ask, extract } = assistants();
    await runScheduled(dir, { ask, extract, writer: null, fetcher, now: at(7) });
    fs.writeFileSync(path.join(dir, "answerkit.yaml"), fs.readFileSync(path.join(dir, "answerkit.yaml"), "utf8").replace(/per_run_usd: 2/, "per_run_usd: 0.1"));
    const calls: { kind: string; piece: string }[] = [];
    const report = await runScheduled(dir, { ask, extract, writer: writer(calls), fetcher, now: at(10) });
    const draft = report.steps.find((step) => step.job === "draft")!;
    assert.equal(draft.outcome, "stopped");
    assert.match(draft.detail, /spending cap/);
    assert.deepEqual(calls, []);
    assert.equal(writingSpend(dir, new Date(2026, 11, 1)), 0);
  });

  test("a failure is logged, and a second run that day tries again", async () => {
    const dir = workspace("failing");
    const { ask, extract } = assistants();
    await runScheduled(dir, { ask, extract, writer: null, fetcher, now: at(7) });
    const first = await runScheduled(dir, { ask, extract, writer: writer([], { fail: true }), fetcher, now: at(10) });
    assert.match(first.steps.find((step) => step.outcome === "failed")?.detail ?? "", /HTTP 503/);
    assert.deepEqual(runs(dir).at(-1)!.jobs, []);
    const second = await runScheduled(dir, { ask, extract, writer: writer([]), fetcher, now: at(10, 12) });
    assert.ok(second.steps.some((step) => step.job === "draft" && step.outcome === "done"), JSON.stringify(second.steps));
  });
});

describe("tracking days", () => {
  test("a new check unless one finished in the last few days; never two in a day", async () => {
    const dir = workspace("tracking");
    const settings = path.join(dir, "answerkit.yaml");
    const track = (days: string) => fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace(/track: .*/, `track: ${days}`).replace("write: [monday, thursday]", "write: []"));
    const { ask, extract } = assistants();
    const steps = async (day: number, hour = 7) => (await runScheduled(dir, { ask, extract, writer: null, fetcher, now: at(day, hour) })).steps.map((step) => `${step.job} ${step.outcome}`);
    // Weekly, with a check run on Friday (here, by making Friday a tracking day for once).
    track("[friday]");
    assert.deepEqual(await steps(4), ["check done"]);
    track("[monday]");
    assert.deepEqual(await steps(7), ["check skipped"], "three days after Friday's");
    assert.deepEqual(await steps(14), ["check done"], "ten days after: a new one");
    // Tracking days closer than four days apart each get their check, as the pace is quoted.
    track("[monday, thursday, saturday]");
    assert.deepEqual(await steps(17), ["check done"], "Thursday, three days after Monday's");
    assert.ok(!(await steps(17, 12)).includes("check done"), "never two in a day");
    assert.deepEqual(await steps(19), ["check done"], "Saturday");
    assert.deepEqual(await new FileCheckStore(dir).listChecks(), ["2026-12-04", "2026-12-14", "2026-12-17", "2026-12-19"]);
  });
});

describe("a service's limit on the cited pages read", () => {
  test("citedPages: 0 reads none after a check; by default the cited page is read", async () => {
    for (const [name, citedPages, expected] of [["cited-none", 0, 0], ["cited-default", undefined, 1]] as const) {
      const dir = workspace(name);
      const settings = path.join(dir, "answerkit.yaml");
      fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace("write: [monday, thursday]", "write: []"));
      const { ask, extract } = assistants();
      const fetched: string[] = [];
      const counting = async (url: string) => (fetched.push(url), fetcher(url));
      const report = await runScheduled(dir, { ask, extract, writer: null, fetcher: counting, now: at(7), ...(citedPages === undefined ? {} : { citedPages }) });
      assert.equal(report.steps.find((step) => step.job === "check")?.outcome, "done");
      assert.equal(fetched.filter((url) => url === "https://bolt.example/pricing").length, expected, name);
      const cited = path.join(dir, "sources", "cited");
      assert.equal(fs.existsSync(cited) ? fs.readdirSync(cited).length : 0, expected, name);
    }
  });
});

describe("re-check days, and the proof", () => {
  test("track: [rechecks] checks only when a published page's re-check is due; proof reads it honestly", async () => {
    const dir = workspace("rechecks");
    const settings = path.join(dir, "answerkit.yaml");
    const { ask, extract } = assistants();
    const calls: { kind: string; piece: string }[] = [];
    const options = { ask, extract, writer: writer(calls), fetcher };
    // A baseline on Monday, then checks only on re-check days.
    await runScheduled(dir, { ...options, now: at(7) });
    fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace("track: [monday]", "track: [rechecks]"));
    await runScheduled(dir, { ...options, now: at(10) });
    const piece = loadPlan(dir)!.pieces.find((item) => item.status === "review")!;
    updatePiece(dir, piece.id, { status: "approved" }, at(11, 9));
    await runScheduled(dir, { ...options, now: at(14) });
    assert.ok(loadPublish(dir, piece.id)?.targets.document, "sent on Monday the 14th");
    await markPublished(dir, piece.id, "https://acme.example/guides/cost", { date: "2026-12-14", fetcher: (async () => new Response("")) as unknown as typeof fetch });

    // The assistants start naming Acme Books.
    const naming: Asker = async (surface, question) => ({ ...(await ask(surface, question)), text: "Acme Books is the one to use." });
    const named: Extractor = async () => ({ costUsd: 0.001, mentions: [{ name: "Acme Books", kind: "software", recommended: true, snippet: "" }] });
    for (let day = 15; day <= 27; day++) {
      const report = await runScheduled(dir, { ...options, ask: naming, extract: named, now: at(day) });
      assert.ok(!report.steps.some((step) => step.job === "check"), `no check on the ${day}th`);
    }
    const due = await runScheduled(dir, { ...options, ask: naming, extract: named, now: at(28) });
    assert.equal(due.steps.find((step) => step.job === "check")?.outcome, "done", "the 2-week re-check falls due on the 28th");
    assert.deepEqual(await new FileCheckStore(dir).listChecks(), ["2026-12-07", "2026-12-28"]);

    const proof = await buildProof(dir, at(28, 12));
    assert.deepEqual([proof.baseline?.id, proof.latest?.id], ["2026-12-07", "2026-12-28"]);
    assert.deepEqual([proof.baseline!.overall, proof.latest!.overall], [{ named: 0, answers: 2 }, { named: 2, answers: 2 }]);
    const published = proof.published[0];
    assert.equal(published.live?.url, "https://acme.example/guides/cost");
    assert.deepEqual(published.rechecks.map((item) => item.state), ["done", "upcoming", "upcoming"]);
    // One question, asked once: 0 of 1 to 1 of 1 is too small a sample to call.
    assert.equal(published.verdict, "no clear change");
    assert.ok(proof.didntWork.some((line) => /no clear change in its questions at the 2-week re-check/.test(line)), proof.didntWork.join("\n"));
    assert.ok(proof.spentUsd.writing > 0 && proof.spentUsd.checks > 0);
    const markdown = proofMarkdown(proof);
    assert.match(markdown, /## What didn't work/);
    assert.match(markdown, /Live at https:\/\/acme\.example\/guides\/cost since 2026-12-14\. Verdict: \*\*no clear change\*\*/);
  });

  test("proof with no checks says so instead of inventing a baseline", async () => {
    const dir = workspace("no-checks");
    const proof = await buildProof(dir, at(7));
    assert.equal(proof.baseline, null);
    assert.ok(proof.didntWork.includes("No check yet, so no baseline."));
    assert.match(proofMarkdown(proof), /No counted check yet\./);
  });
});

describe("the schedule settings and the schedulers", () => {
  test("answerkit.yaml's schedule block, with defaults and mistakes", () => {
    const parsed = parseSettings("format: 1\nschedule:\n  track: [tuesday]\n  write: [monday, friday]\n  writer_model: gpt-5.6-luna\n  publish: [repo, document]\n");
    assert.deepEqual(parsed.value.schedule, { track: ["tuesday"], write: ["monday", "friday"], writerModel: "gpt-5.6-luna", publish: ["repo", "document"], fix: [], audit: [] });
    assert.deepEqual(parseSettings("format: 1\n").value.schedule, { track: ["monday"], write: ["monday", "thursday"], writerModel: "gpt-5.6-terra", publish: ["document"], fix: [], audit: [] });
    const wrong = parseSettings("format: 1\nschedule:\n  track: [someday]\n  publish: [fax]\n");
    assert.ok(wrong.issues.length >= 2, JSON.stringify(wrong.issues));
  });

  test("Windows: a task that catches up when the computer was off, running the workspace's command", () => {
    const dir = path.join(temp, "site", "answerkit");
    const schedule = localSchedule(dir, { program: "C:\\Program Files\\nodejs\\node.exe", args: ["C:\\kit\\index.js", "run", "--dir", dir] }, "06:30", "windows");
    assert.equal(schedule.name, scheduleName(dir));
    assert.match(schedule.name, /^answerkit-site-[0-9a-f]{6}$/);
    const [script, task] = schedule.files;
    assert.match(script.text, /^@echo off\r\ncd \/d "/);
    assert.match(script.text, /"C:\\Program Files\\nodejs\\node\.exe" "C:\\kit\\index\.js" "run" "--dir" ".*answerkit" >> ".*run\.log" 2>&1\r\n$/);
    assert.ok(task.utf16);
    assert.match(task.text, /<StartBoundary>2026-01-01T06:30:00<\/StartBoundary>/);
    assert.match(task.text, /<StartWhenAvailable>true<\/StartWhenAvailable>/);
    assert.match(task.text, /<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/);
    assert.deepEqual(schedule.install[0].slice(0, 4), ["schtasks", "/Create", "/TN", `Answerkit\\${schedule.name}`]);
  });

  test("macOS and Linux: launchd and a marked crontab line", () => {
    const dir = "/home/owner/site/answerkit";
    const command = { program: "/usr/bin/node", args: ["/opt/kit/index.js", "run", "--dir", dir] };
    const mac = localSchedule(dir, command, "07:05", "macos");
    assert.match(mac.files[0].text, /<key>StartCalendarInterval<\/key><dict><key>Hour<\/key><integer>7<\/integer><key>Minute<\/key><integer>5<\/integer>/);
    assert.match(mac.files[0].text, /<string>\/usr\/bin\/node<\/string><string>\/opt\/kit\/index\.js<\/string><string>run<\/string>/);
    const linux = localSchedule(dir, command, "07:05", "linux");
    assert.match(linux.install[0][2], /5 7 \* \* \* cd '.*answerkit' && '\/usr\/bin\/node' '\/opt\/kit\/index\.js' 'run' '--dir' '.*answerkit' >> '.*run\.log' 2>&1 # answerkit:answerkit-site-/);
    assert.match(linux.remove[0][2], /grep -v '# answerkit:answerkit-site-[0-9a-f]{6}'/);
  });

  test("several times of day: a start at each, on every scheduler", () => {
    const dir = "/home/owner/site/answerkit";
    const command = { program: "/usr/bin/node", args: ["run"] };
    const at = ["07:00", "19:30"];
    assert.equal(localSchedule(dir, command, at, "windows").files[1].text.match(/<CalendarTrigger><StartBoundary>2026-01-01T(07:00|19:30):00</g)!.length, 2);
    assert.match(localSchedule(dir, command, at, "macos").files[0].text, /<key>StartCalendarInterval<\/key><array><dict>.*<integer>7<.*<\/dict><dict>.*<integer>19<.*<integer>30<.*<\/dict><\/array>/);
    const lines = localSchedule(dir, command, at, "linux").install[0][2];
    assert.match(lines, /echo "0 7 \* \* \* cd [^"]*"; echo "30 19 \* \* \* cd [^"]*"\) \| crontab -$/);
    const workflow = githubWorkflow("answerkit", "1.0.0", at);
    assert.match(workflow, /- cron: "0 7 \* \* \*".*\n\s+- cron: "30 19 \* \* \*"/);
    assert.match(workflow, /DATAFORSEO_PASSWORD: \$\{\{ secrets\.DATAFORSEO_PASSWORD \}\}/);
  });

  test("times and the ceiling on answers in answerkit.yaml: read, or said to be wrong", () => {
    const read = (text: string) => parseSettings(`format: 1\n${text}`);
    assert.deepEqual(read('schedule:\n  times: ["19:00", 7:00, "07:00"]\n').value.schedule.times, ["07:00", "19:00"]);
    assert.equal("times" in read("schedule:\n  track: daily\n").value.schedule, false);
    const wrong = read('schedule:\n  times: ["25:00", noon]\n');
    assert.equal(wrong.value.schedule.times, undefined);
    assert.equal(wrong.issues.filter((issue) => /isn't a time of day/.test(issue.message)).length, 2);
    assert.equal(read("caps:\n  answers_per_month: 1000\n").value.caps.answersPerMonth, 1000);
    assert.equal("answersPerMonth" in read("caps:\n  per_run_usd: 1\n").value.caps, false);
    const unclear = read("caps:\n  answers_per_month: lots\n");
    assert.equal(unclear.value.caps.answersPerMonth, 0, "a ceiling that can't be read stops rather than lifts");
    assert.ok(unclear.issues.some((issue) => issue.level === "problem"));
  });

  test("the command: npx with a pinned version from the npx cache, otherwise this Node and script", () => {
    assert.deepEqual(runCommand("/w", "0.8.0", "/home/o/.npm/_npx/abc/node_modules/answerkit/dist/index.js", "/usr/bin/node").args.slice(0, 3), ["--yes", "answerkit@0.8.0", "run"]);
    assert.equal(runCommand("/w", "0.8.0", "/usr/lib/node_modules/answerkit/dist/index.js", "/usr/bin/node").program, "/usr/bin/node");
  });

  test("GitHub Actions: daily, pinned version, secrets from the repository, commits what changed", () => {
    const text = githubWorkflow(path.join("marketing", "answerkit"), "0.8.0", "05:15");
    assert.match(text, /- cron: "15 5 \* \* \*"/);
    assert.match(text, /npx --yes answerkit@0\.8\.0 run --dir marketing\/answerkit/);
    assert.match(text, /OPENAI_API_KEY: \$\{\{ secrets\.OPENAI_API_KEY \}\}/);
    assert.match(text, /git add marketing\/answerkit/);
    assert.match(text, /contents: write/);
    assert.doesNotMatch(text, /sk-|ghp_/);
  });
});

describe("running the kit for someone else", () => {
  test("envFile: null reads no .env from the workspace; keys come only from the environment", async () => {
    const dir = workspace("no-env", "");
    fs.writeFileSync(path.join(dir, ".env"), "ANSWERKIT_TEST_PLANTED=from-the-workspace\n");
    const { ask, extract } = assistants();
    delete process.env.ANSWERKIT_TEST_PLANTED;
    try {
      await runScheduled(dir, { ask, extract, writer: null, fetcher, now: at(7), envFile: null });
      assert.equal(process.env.ANSWERKIT_TEST_PLANTED, undefined, "the workspace's .env was not read");
      await runScheduled(workspace("with-env", ""), { ask, extract, writer: null, fetcher, now: at(7) });
      assert.equal(process.env.ANSWERKIT_TEST_PLANTED, undefined, "another workspace's .env stays its own");
      await runScheduled(dir, { ask, extract, writer: null, fetcher, now: at(14) });
      assert.equal(process.env.ANSWERKIT_TEST_PLANTED, "from-the-workspace", "by default the workspace's own .env is read");
    } finally {
      delete process.env.ANSWERKIT_TEST_PLANTED;
    }
  });

  test("questions: n asks only the first n questions not paused", async () => {
    const dir = workspace("limited", "");
    writeQuestions(dir, [
      { text: QUESTIONS[0], intent: "pricing", language: null, source: null, paused: true },
      { text: QUESTIONS[1], intent: "pricing", language: null, source: null, paused: false },
      { text: "Which bookkeeping service suits a Shopify store?", intent: "recommendation", language: null, source: null, paused: false },
      { text: "Who does bookkeeping for Etsy sellers?", intent: "recommendation", language: null, source: null, paused: false },
    ]);
    const { ask, extract, asked } = assistants();
    const report = await runScheduled(dir, { ask, extract, writer: null, fetcher, now: at(7), questions: 2 });
    assert.equal(report.steps[0].outcome, "done", JSON.stringify(report.steps));
    assert.deepEqual(asked, [QUESTIONS[1], "Which bookkeeping service suits a Shopify store?"], "the paused first question and the fourth are left out");
  });

  test("firstPieceToday: a first plan made on a writing day is written that day; later plans keep their days", async () => {
    const drafted = (report: Awaited<ReturnType<typeof runScheduled>>) => report.steps.filter((step) => step.job === "draft" && step.outcome === "done").map((step) => step.piece);

    const usual = workspace("first-usual", "");
    const { ask, extract } = assistants();
    assert.deepEqual(drafted(await runScheduled(usual, { ask, extract, writer: writer([]), fetcher, now: at(7) })), [], "without it, the first plan starts on the next writing day");

    const dir = workspace("first-today", "");
    const calls: { kind: string; piece: string }[] = [];
    const write = writer(calls);
    const first = await runScheduled(dir, { ask, extract, writer: write, fetcher, now: at(7), firstPieceToday: true });
    assert.equal(drafted(first).length, 1, JSON.stringify(first.steps));
    const plan = loadPlan(dir)!;
    const piece = plan.pieces.find((item) => item.id === drafted(first)[0])!;
    assert.equal(piece.id, plan.pieces.filter((item) => item.kind === "new_page")[0].id, "the plan's best piece");
    assert.equal(piece.status, "review");
    assert.equal(piece.date, "2026-12-07");
    assert.equal(piece.pinned, false, "its day isn't pinned as if the owner had chosen it");
    const later = plan.pieces.filter((item) => item.id !== piece.id && item.kind === "new_page" && item.date);
    assert.ok(later.length && later.every((item) => item.date! > "2026-12-10"), `the rest keep the pace (one a week): ${later.map((item) => item.date).join(", ")}`);

    // Once there is a plan the option changes nothing: the next writing day writes only what is due.
    assert.deepEqual(drafted(await runScheduled(dir, { ask, extract, writer: write, fetcher, now: at(10), firstPieceToday: true })), []);
    const next = await runScheduled(dir, { ask, extract, writer: write, fetcher, now: at(14), firstPieceToday: true });
    assert.deepEqual(drafted(next), [later.sort((a, b) => a.date!.localeCompare(b.date!))[0].id]);
  });

  test("newPieces: the most new pieces a run writes; with 0, none is written and nothing is spent finding topics", async () => {
    const drafted = (report: Awaited<ReturnType<typeof runScheduled>>) => report.steps.filter((step) => step.job === "draft" && step.outcome === "done").length;
    const { ask, extract } = assistants();
    const dir = workspace("new-pieces", "");
    const calls: { kind: string; piece: string }[] = [];
    const none = await runScheduled(dir, { ask, extract, writer: writer(calls), fetcher, now: at(7), firstPieceToday: true, newPieces: 0 });
    assert.equal(drafted(none), 0, JSON.stringify(none.steps));
    assert.equal(calls.length, 0, "the writer isn't called");
    assert.ok(!none.steps.some((step) => step.job === "topics"));
    assert.equal(none.steps.find((step) => step.job === "plan")?.outcome, "done", "the plan is still made");
    // A later writing day, with room again: the piece that was due is written, and only one.
    assert.equal(drafted(await runScheduled(dir, { ask, extract, writer: writer(calls), fetcher, now: at(14), newPieces: 5 })), 1, "a limit above the pace changes nothing");
  });

  test("onProgress: each part as it starts, and the check's answers as they come in", async () => {
    const dir = workspace("progress", "");
    const { ask, extract } = assistants();
    const seen: RunProgress[] = [];
    const report = await runScheduled(dir, { ask, extract, writer: writer([]), fetcher, now: at(7), firstPieceToday: true, onProgress: (progress) => seen.push(progress) });
    const piece = report.steps.find((step) => step.job === "draft" && step.outcome === "done")?.piece;
    assert.ok(piece, JSON.stringify(report.steps));
    const check = seen.filter((item) => item.job === "check");
    assert.deepEqual(check.map((item) => [item.done, item.total]), [[0, 2], [1, 2], [2, 2]], "from none of the two answers to both");
    assert.deepEqual(
      seen.filter((item) => item.job !== "check").map((item) => (item.piece ? `${item.job} ${item.piece}` : item.job)),
      ["plan", `research ${piece}`, `draft ${piece}`, "live"],
      "then the writing, in order, with its piece, and the day's look for pages gone live",
    );
  });
});
