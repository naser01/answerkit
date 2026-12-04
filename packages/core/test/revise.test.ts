import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { loadPlan } from "../src/planning/plan.ts";
import type { Asker, Extractor } from "../src/tracking/run.ts";
import { runScheduled } from "../src/unattended/run.ts";
import { FILES } from "../src/workspace/files.ts";
import { parseLog } from "../src/workspace/formats.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import type { Writer } from "../src/writing/api-writer.ts";
import { PieceError } from "../src/writing/edit.ts";
import { listVersions, readComments } from "../src/writing/pieces.ts";
import { changePiece, commentPiece, commentText, openComments, revisePiece } from "../src/writing/revise.ts";

/* The owner's side of a draft: comments, revisions that answer them, and
   decisions, as the commands and a hosted service's screens make them. */

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-revise-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const QUESTION = "How much does bookkeeping cost for a small online shop?";
const at = (day: number, hour = 7, minute = 0) => new Date(2026, 11, day, hour, minute);
/** How a comment is dated: UTC, to the minute. */
const stamp = (date: Date) => date.toISOString().slice(0, 16).replace("T", " ");

function workspace(name: string) {
  const dir = path.join(temp, name);
  initWorkspace(dir, { site: "https://acme.example" });
  const edit = (file: string, change: (text: string) => string) => fs.writeFileSync(path.join(dir, file), change(fs.readFileSync(path.join(dir, file), "utf8")));
  edit("profile.yaml", (text) => text.replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^languages: \[\]$/m, "languages: [en]"));
  edit("questions.yaml", (text) => text.replace(/^questions: \[\]$/m, `questions:\n  - text: "${QUESTION}"\n    intent: pricing`));
  edit("answerkit.yaml", (text) => `${text.replace(/^answers_per_question: 2$/m, "answers_per_question: 1").replace(/^assistants:\n(?:  - .*\n)+/m, "assistants:\n  - openai-luna-web\n").replace(/^  per_week: 2$/m, "  per_week: 1")}\nkeywords:\n  research: false\n`);
  fs.writeFileSync(path.join(dir, "facts.md"), "# Facts\n\n## Prices\n\n- Acme Books keeps the books of online shops from $49 a month [source: pricing page]\n- The Growth plan is $99 a month [source: pricing page]\n");
  return dir;
}

const ask: Asker = async (surface) => ({
  model: surface.model,
  text: "Bolt Ledger is a common choice for online shops.",
  citations: [{ url: "https://bolt.example/pricing", domain: "bolt.example", title: "Bolt pricing" }],
  usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, reasoningTokens: 0 },
  searchCalls: 1,
  costUsd: 0.02,
  costSource: "estimate",
  latencyMs: 1,
  raw: {},
});
const extract: Extractor = async () => ({ costUsd: 0.001, mentions: [{ name: "Bolt Ledger", kind: "software", recommended: true, snippet: "" }] });
const fetcher = async (url: string) => ({ url, html: "<html><head><title>Bolt pricing</title></head><body><main><h1>Bolt pricing</h1><p>Bolt Ledger costs $59 a month.</p></main></body></html>" });

/** A pretend writer: drafts a page that passes the editor; a revision adds a sentence. Keeps what it was asked. */
function writer(inputs: string[] = []): Writer {
  return async ({ kind, input }) => {
    inputs.push(input);
    if (kind === "revise") {
      const current = input.slice(input.indexOf("CURRENT DRAFT:\n") + 15, input.indexOf("\nMATERIAL:\n")).trim();
      return { draft: `${current}\n\nFees stay the same each month, which makes cash flow easier to plan.\n`, changes: ["Added how fees work"], costUsd: 0.05, model: "gpt-5.6-terra" };
    }
    const piece = /^PIECE: (.+)$/m.exec(input)![1];
    const draft = `---
piece: ${piece}
title: "What bookkeeping costs an online shop | Acme Books"
description: "Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books starts at $49 a month."
slug: /guides/${piece}
language: en
format: pricing-explainer
target_questions:
  - "${QUESTION}"
images:
  - description: "A table of prices"
    alt: "Monthly bookkeeping prices"
schema: |
  {"@context": "https://schema.org", "@type": "Article", "headline": "${QUESTION}"}
---

# ${QUESTION}

Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books keeps the books of online shops from $49 a month; see our [pricing](/pricing) and the [full guide](https://acme.example/guides/full).

## What you get

| Plan | Price |
|---|---|
| Starter | $49 a month |
| Growth | $99 a month |

${Array.from({ length: 40 }, (_, index) => `Shops need their books kept so they see cash, stock and tax clearly, item ${index}.`).join(" ")}
`;
    return { draft, changes: [], costUsd: 0.12, model: "gpt-5.6-terra" };
  };
}

const log = (dir: string) => parseLog(fs.readFileSync(path.join(dir, FILES.log), "utf8")).value;

/** A workspace whose first piece was drafted on Thursday and waits for the owner. */
let base = "";
let piece = "";
before(async () => {
  base = workspace("base");
  await runScheduled(base, { ask, extract, writer: writer(), fetcher, now: at(7) });
  await runScheduled(base, { ask, extract, writer: writer(), fetcher, now: at(10) });
  piece = loadPlan(base)!.pieces.find((item) => item.status === "review")!.id;
});
const copy = (name: string) => {
  const dir = path.join(temp, name);
  fs.cpSync(base, dir, { recursive: true });
  return dir;
};

describe("comments", () => {
  test("what a comment asks, without when it was written", () => {
    assert.equal(commentText({ text: "2026-12-04 10:30, on v2: Shorten the opening" }), "Shorten the opening");
    assert.equal(commentText({ text: "2026-12-04 10:30: Shorten the opening" }), "Shorten the opening");
    assert.equal(commentText({ text: "2026-12-15: say how the fees work" }), "say how the fees work");
    assert.equal(commentText({ text: "Keep it: 10:30 is fine" }), "Keep it: 10:30 is fine");
  });

  test("commentPiece adds the comment against the latest version and logs it", () => {
    const dir = copy("comment");
    const version = listVersions(dir, piece).at(-1)!.n;
    const added = commentPiece(dir, piece, "  Say how   the fees work ", at(11, 9, 5));
    assert.equal(added.line, `- [ ] ${stamp(at(11, 9, 5))}, on v${version}: Say how the fees work`);
    assert.deepEqual(openComments(dir, piece), ["Say how the fees work"]);
    assert.deepEqual(log(dir).at(-1), { at: at(11, 9, 5).toISOString(), command: "comment", piece });
    assert.throws(() => commentPiece(dir, "no-such-piece", "x"), PieceError);
    assert.throws(() => commentPiece(dir, piece, "   "), PieceError);
  });

  test("changePiece changes the plan and logs it, as `plan <piece> --status` does", () => {
    const dir = copy("approve");
    const changed = changePiece(dir, piece, { status: "approved" }, at(11, 9));
    assert.equal(changed.status, "approved");
    assert.equal(loadPlan(dir)!.pieces.find((item) => item.id === piece)!.status, "approved");
    assert.deepEqual(log(dir).at(-1), { at: at(11, 9).toISOString(), command: "plan", piece, status: "approved", date: changed.date });
    assert.throws(() => changePiece(dir, "no-such-piece", { status: "approved" }), PieceError);
  });
});

describe("revisePiece", () => {
  test("answers the open comments: a new version, the comments ticked, and the draft waits for the owner again", async () => {
    const dir = copy("revise");
    const before = listVersions(dir, piece).at(-1)!.n;
    commentPiece(dir, piece, "say how the fees work", at(11, 9));
    const inputs: string[] = [];
    const result = await revisePiece(dir, piece, { writer: writer(inputs), model: "gpt-5.6-terra", now: at(11, 10) });

    assert.equal(result.outcome, "done");
    assert.equal(result.version, before + 1);
    assert.equal(result.passes, true);
    assert.equal(result.answered, 1);
    assert.equal(result.spentUsd, 0.05);
    // The writer is given what the comment asks, not when it was written.
    assert.match(inputs[0], /^OWNER COMMENTS:\n1\. say how the fees work$/m);
    assert.equal(readComments(dir, piece).filter((comment) => comment.open).length, 0);
    assert.match(fs.readFileSync(path.join(dir, "content", piece, "comments.md"), "utf8"), new RegExp(`- \\[x\\] ${stamp(at(11, 9))}, on v${before}: say how the fees work → v${before + 1}: Added how fees work`));
    assert.match(fs.readFileSync(path.join(dir, "content", piece, "draft.md"), "utf8"), /Fees stay the same each month/);
    assert.equal(loadPlan(dir)!.pieces.find((item) => item.id === piece)!.status, "review");
    const entries = log(dir).slice(-2);
    assert.deepEqual(entries.map((entry) => [entry.command, entry.kind ?? entry.outcome]), [["write", "revise"], ["revise", "done"]]);
    assert.equal(entries[0].spentUsd, 0.05);
  });

  test("without open comments there is nothing to revise, and nothing is spent", async () => {
    const dir = copy("nothing");
    const inputs: string[] = [];
    const result = await revisePiece(dir, piece, { writer: writer(inputs), model: "gpt-5.6-terra", now: at(11) });
    assert.equal(result.outcome, "skipped");
    assert.deepEqual(inputs, []);
  });

  test("a revision that could go over the cap waits: nothing is spent and the comment stays open", async () => {
    const dir = copy("capped");
    const settings = path.join(dir, FILES.settings);
    fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace(/per_run_usd: [\d.]+/, "per_run_usd: 0.05"));
    commentPiece(dir, piece, "say how the fees work", at(11, 9));
    const inputs: string[] = [];
    const result = await revisePiece(dir, piece, { writer: writer(inputs), model: "gpt-5.6-terra", now: at(11, 10) });
    assert.equal(result.outcome, "stopped");
    assert.match(result.detail, /spending cap/);
    assert.deepEqual(inputs, []);
    assert.deepEqual(openComments(dir, piece), ["say how the fees work"]);
  });

  test("only a draft being written or waiting for review is revised", async () => {
    const dir = copy("approved");
    commentPiece(dir, piece, "say how the fees work", at(11, 9));
    changePiece(dir, piece, { status: "approved" }, at(11, 9));
    await assert.rejects(revisePiece(dir, piece, { writer: writer(), model: "gpt-5.6-terra", now: at(11, 10) }), PieceError);
    const other = loadPlan(dir)!.pieces.find((item) => item.id !== piece && item.kind === "new_page");
    if (other) await assert.rejects(revisePiece(dir, other.id, { writer: writer(), model: "gpt-5.6-terra", now: at(11, 10) }), /no draft/);
    await assert.rejects(revisePiece(dir, "no-such-piece", { writer: writer(), model: "gpt-5.6-terra" }), PieceError);
  });

  test("writes the same files as a scheduled run answering the same comment", async () => {
    const standalone = copy("standalone");
    const scheduled = copy("scheduled");
    for (const dir of [standalone, scheduled]) commentPiece(dir, piece, "say how the fees work", at(13, 9));
    await revisePiece(standalone, piece, { writer: writer(), model: "gpt-5.6-terra", now: at(14) });
    const report = await runScheduled(scheduled, { ask, extract, writer: writer(), fetcher, now: at(14) });
    assert.ok(report.steps.some((step) => step.job === "revise" && step.piece === piece && step.outcome === "done"), JSON.stringify(report.steps));

    const files = (dir: string) => {
      const root = path.join(dir, "content", piece);
      return (fs.readdirSync(root, { recursive: true }) as string[]).filter((name) => fs.statSync(path.join(root, name)).isFile()).sort();
    };
    assert.deepEqual(files(standalone), files(scheduled));
    for (const name of files(standalone)) {
      assert.equal(fs.readFileSync(path.join(standalone, "content", piece, name), "utf8"), fs.readFileSync(path.join(scheduled, "content", piece, name), "utf8"), name);
    }
  });
});
