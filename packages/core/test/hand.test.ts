import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { makePlan } from "../src/planning/make.ts";
import { addTopic, nextWritingDay, OWNER_SCORE, PlanChangeError, setPace, writeNext } from "../src/planning/owner.ts";
import { loadPlan } from "../src/planning/plan.ts";
import type { Asker, Extractor } from "../src/tracking/run.ts";
import { runScheduled } from "../src/unattended/run.ts";
import { FILES } from "../src/workspace/files.ts";
import { parseLog, parseSettings } from "../src/workspace/formats.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { setSettingText, SettingsTextError } from "../src/workspace/settings-text.ts";
import type { Writer } from "../src/writing/api-writer.ts";
import { PieceError } from "../src/writing/edit.ts";
import { answerComment, editedDraft, saveEdit } from "../src/writing/hand.ts";
import { DRAFT_FILE, listVersions, pieceDir, readComments } from "../src/writing/pieces.ts";
import { changePiece, commentPiece } from "../src/writing/revise.ts";

/* The owner's own hand on the work: a draft changed by hand, a comment
   ticked by hand, a topic of their own, a piece written next, and the
   pace. The commands and a hosted service's screens both call these. */

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-hand-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const QUESTION = "How much does bookkeeping cost for a small online shop?";
/** December 2026: the 7th and 14th are Mondays, the 10th a Thursday. */
const at = (day: number, hour = 7, minute = 0) => new Date(2026, 11, day, hour, minute);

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

const FEES = "Fees stay the same each month, which makes cash flow easier to plan.";

/** A pretend writer: drafts a page that passes the editor, for whichever piece it's asked; records which. */
function writer(written: string[] = []): Writer {
  return async ({ kind, input }) => {
    if (kind === "revise") {
      const current = input.slice(input.indexOf("CURRENT DRAFT:\n") + 15, input.indexOf("\nMATERIAL:\n")).trim();
      return { draft: `${current}\n\n${FEES}\n`, changes: ["Added how fees work"], costUsd: 0.05, model: "gpt-5.6-terra" };
    }
    const piece = /^PIECE: (.+)$/m.exec(input)![1];
    written.push(piece);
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
const settingsOf = (dir: string) => fs.readFileSync(path.join(dir, FILES.settings), "utf8");
const draftOf = (dir: string, id: string) => path.join(pieceDir(dir, id), DRAFT_FILE);

/** A workspace whose first piece was drafted on Thursday the 10th and waits for the owner. */
let base = "";
let piece = "";
before(async () => {
  base = workspace("base");
  await runScheduled(base, { ask, extract, writer: writer(), fetcher, now: at(7) });
  await runScheduled(base, { ask, extract, writer: writer(), fetcher, now: at(10) });
  const review = loadPlan(base)!.pieces.find((item) => item.status === "review");
  assert.ok(review, JSON.stringify(loadPlan(base)!.pieces.map((item) => [item.id, item.kind, item.status, item.date, item.score])));
  piece = review.id;
});
const copy = (name: string) => {
  const dir = path.join(temp, name);
  fs.cpSync(base, dir, { recursive: true });
  return dir;
};

describe("a draft changed by hand", () => {
  const SAMPLE = '---\r\npiece: p\r\ntitle: "Old title" # kept short\r\ndescription: Old description\r\nslug: /guides/p\r\n---\r\n\r\n# Old title\r\n\r\nThe body.\r\n';

  test("editedDraft writes only what changed, and keeps the line endings and header comments", () => {
    assert.equal(editedDraft(SAMPLE, {}), SAMPLE);
    assert.equal(editedDraft(SAMPLE, { title: "Old title", description: "Old   description" }), SAMPLE);
    const retitled = editedDraft(SAMPLE, { title: "New  title\nhere" });
    assert.match(retitled, /^---\r\npiece: p\r\ntitle: "New title here" # kept short\r\ndescription: Old description\r\nslug: \/guides\/p\r\n---\r\n/);
    assert.ok(!/[^\r]\n/.test(retitled), "every line ends as the file's did");
    assert.ok(retitled.endsWith("\r\n\r\n# Old title\r\n\r\nThe body.\r\n"));
    const rebodied = editedDraft(SAMPLE, { body: "\n\n# New\n\nA new body.\n\n\n" });
    assert.ok(rebodied.endsWith("---\r\n\r\n# New\r\n\r\nA new body.\r\n"), JSON.stringify(rebodied));
    assert.equal(editedDraft(SAMPLE, { text: "# Whole file\nwithout a header" }), "# Whole file\r\nwithout a header\r\n");
  });

  test("editedDraft refuses to retitle a header it can't read", () => {
    const broken = "---\ntitle: [unclosed\n---\n\n# Body\n";
    assert.throws(() => editedDraft(broken, { title: "New" }), PieceError);
    assert.equal(editedDraft(broken, { body: "# Changed\n" }), "---\ntitle: [unclosed\n---\n\n# Changed\n");
  });

  test("saveEdit keeps a person's version, marked as theirs, and it waits for review when it passes", async () => {
    const dir = copy("edit-passes");
    const before = fs.readFileSync(draftOf(dir, piece), "utf8");
    const versions = listVersions(dir, piece).length;
    const change = { title: "What bookkeeping costs a small online shop | Acme Books", body: `${before.slice(before.indexOf("\n# ") + 1).trimEnd()}\n\n${FEES}\n` };
    const saved = await saveEdit(dir, piece, change, { offline: true, now: at(11, 9) });
    assert.equal(saved.changed, true);
    assert.equal(fs.readFileSync(draftOf(dir, piece), "utf8"), editedDraft(before, change));
    assert.equal(saved.version.n, versions + 1);
    assert.equal(saved.version.by, "person");
    assert.equal(listVersions(dir, piece).at(-1)!.by, "person");
    assert.equal(saved.scorecard.passes, true, JSON.stringify(saved.scorecard.checks.filter((check) => check.status === "fail")));
    assert.equal(saved.status, "review");
    assert.equal(loadPlan(dir)!.pieces.find((item) => item.id === piece)!.status, "review");
    const entry = log(dir).at(-1)!;
    assert.equal(entry.command, "edit");
    assert.equal(entry.by, "person");
    assert.equal(entry.version, saved.version.n);

    // Saving the same text again keeps no new version.
    const again = await saveEdit(dir, piece, change, { offline: true, now: at(11, 10) });
    assert.equal(again.changed, false);
    assert.equal(again.version.n, saved.version.n);
  });

  test("saveEdit ticks the comments the change answers", async () => {
    const dir = copy("edit-answers");
    commentPiece(dir, piece, "Say how the fees work", at(11, 8));
    commentPiece(dir, piece, "Mention the free trial", at(11, 8, 5));
    const current = fs.readFileSync(draftOf(dir, piece), "utf8");
    const saved = await saveEdit(dir, piece, { text: `${current.trimEnd()}\n\n${FEES}\n` }, { answers: [1], offline: true, now: at(11, 9) });
    assert.equal(saved.answered, 1);
    const comments = readComments(dir, piece);
    assert.equal(comments[0].open, false);
    assert.match(comments[0].text, new RegExp(`→ v${saved.version.n}: changed by hand$`));
    assert.equal(comments[1].open, true);
    assert.equal(log(dir).at(-1)!.answered, 1);
    await assert.rejects(saveEdit(dir, piece, {}, { answers: [1], offline: true }), /already answered/);
    await assert.rejects(saveEdit(dir, piece, {}, { answers: [7], offline: true }), /has no comment 7 \(it has 2\)/);

    // A change that names a comment it can't answer is refused before anything is written.
    const kept = { draft: fs.readFileSync(draftOf(dir, piece), "utf8"), versions: listVersions(dir, piece).length, log: log(dir).length };
    await assert.rejects(saveEdit(dir, piece, { body: "A different body, written by hand.\n" }, { answers: [1], offline: true, now: at(11, 10) }), /already answered/);
    assert.equal(fs.readFileSync(draftOf(dir, piece), "utf8"), kept.draft);
    assert.equal(listVersions(dir, piece).length, kept.versions);
    assert.equal(log(dir).length, kept.log);
  });

  test("a change that doesn't pass is kept, and the piece stays being written", async () => {
    const dir = copy("edit-fails");
    const saved = await saveEdit(dir, piece, { body: `# ${QUESTION}\n\nToo short to pass.\n` }, { offline: true, now: at(11, 9) });
    assert.equal(saved.changed, true);
    assert.equal(saved.scorecard.passes, false);
    assert.equal(saved.status, "writing");
    assert.match(fs.readFileSync(draftOf(dir, piece), "utf8"), /Too short to pass\./);
    assert.equal(loadPlan(dir)!.pieces.find((item) => item.id === piece)!.status, "writing");
    // The next run doesn't write over it: no open comments, so nothing to revise.
    const written: string[] = [];
    await runScheduled(dir, { ask, extract, writer: writer(written), fetcher, now: at(14) });
    assert.ok(!written.includes(piece));
    assert.match(fs.readFileSync(draftOf(dir, piece), "utf8"), /Too short to pass\./);
  });

  test("saveEdit refuses an empty draft, and a piece that isn't a draft in progress", async () => {
    const dir = copy("edit-refused");
    await assert.rejects(saveEdit(dir, piece, { body: "   \n" }, { offline: true }), /would have nothing in it/);
    const planned = addTopic(dir, "What a bookkeeper does each month", at(10, 9)).piece;
    await assert.rejects(saveEdit(dir, planned.id, { body: "# Hi\n" }, { offline: true }), /is planned; only a draft being written or waiting for review/);
    await assert.rejects(saveEdit(dir, "no-such-piece", {}, { offline: true }), /no piece called no-such-piece/);
    changePiece(dir, piece, { status: "approved" }, at(11));
    await assert.rejects(saveEdit(dir, piece, { body: "# Hi\n" }, { offline: true }), /is approved/);
  });

  test("answerComment ticks one comment by hand against the latest version", () => {
    const dir = copy("answer-comment");
    commentPiece(dir, piece, "Is the $99 price still right?", at(11, 8));
    const latest = listVersions(dir, piece).at(-1)!.n;
    const answered = answerComment(dir, piece, 1, "  Yes, checked with   the pricing page ", at(11, 9));
    assert.equal(answered.version, latest);
    assert.equal(answered.comment.open, false);
    assert.match(readComments(dir, piece)[0].text, new RegExp(`→ v${latest}: Yes, checked with the pricing page$`));
    const entry = log(dir).at(-1)!;
    assert.equal(entry.command, "comment");
    assert.equal(entry.done, 1);
    assert.throws(() => answerComment(dir, piece, 1), /already answered/);
    assert.throws(() => answerComment(dir, piece, 2), /has no comment 2/);
  });
});

describe("settings changed on their own", () => {
  const TEXT = "format: 1\r\n# The pace\r\ncontent:\r\n  per_week: 2       # a limit\r\n  days:\r\n    - monday\r\n    - thursday\r\n\r\nschedule:\r\n  track: [monday]\r\n";

  test("setSettingText changes one line and keeps its comment, the line endings and the rest", () => {
    const paced = setSettingText(TEXT, "content", "per_week", 3);
    assert.equal(paced, TEXT.replace("  per_week: 2       # a limit", "  per_week: 3       # a limit"));
    const dayed = setSettingText(paced, "content", "days", ["tuesday", "friday"]);
    assert.equal(dayed, "format: 1\r\n# The pace\r\ncontent:\r\n  per_week: 3       # a limit\r\n  days: [tuesday, friday]\r\n\r\nschedule:\r\n  track: [monday]\r\n");
    assert.deepEqual(parseSettings(dayed).value.content, { perWeek: 3, days: ["tuesday", "friday"] });
  });

  test("a missing key or section is added", () => {
    assert.equal(setSettingText("format: 1\nschedule:\n  track: [monday]\n", "schedule", "write", ["friday"]), "format: 1\nschedule:\n  write: [friday]\n  track: [monday]\n");
    assert.equal(setSettingText("format: 1\n\n", "content", "per_week", 4), "format: 1\n\ncontent:\n  per_week: 4\n");
  });

  test("refuses a section not written as a block, and a value that would bring a problem", () => {
    assert.throws(() => setSettingText("format: 1\ncontent: {per_week: 2}\n", "content", "per_week", 3), SettingsTextError);
    assert.throws(() => setSettingText(TEXT, "content", "per_week", 40), /would have a problem/);
  });
});

describe("the owner steering the plan", () => {
  test("nextWritingDay: the first writing day after today", () => {
    const pace = { perWeek: 2, days: ["monday", "thursday"] };
    assert.equal(nextWritingDay(pace, at(10, 23)), "2026-12-14");
    assert.equal(nextWritingDay(pace, at(13)), "2026-12-14");
    assert.equal(nextWritingDay(pace, at(14)), "2026-12-17");
    assert.equal(nextWritingDay({ perWeek: 0, days: ["monday"] }, at(10)), null);
    assert.equal(nextWritingDay({ perWeek: 2, days: [] }, at(10)), null);
  });

  test("a topic of the owner's own is written first, once, and kept when the plan is refreshed", async () => {
    const dir = copy("topic");
    const { piece: added, added: isNew } = addTopic(dir, "  how to choose a bookkeeper for an Etsy shop ", at(10, 9));
    assert.equal(isNew, true);
    assert.equal(added.source, "owner");
    assert.equal(added.kind, "new_page");
    assert.equal(added.score, OWNER_SCORE);
    assert.equal(added.title, "How to choose a bookkeeper for an Etsy shop");
    assert.deepEqual(added.targetQuestions, [{ id: null, text: added.title }]);
    assert.equal(added.status, "planned");
    assert.equal(added.date, "2026-12-14", "the next writing day with room");
    assert.deepEqual(log(dir).at(-1), { ...log(dir).at(-1), command: "plan", added: added.id, by: "owner" });
    assert.match(fs.readFileSync(path.join(dir, "plan.md"), "utf8"), /added by you/);

    // The same topic again isn't added twice.
    const again = addTopic(dir, "How to choose a bookkeeper for an Etsy shop?", at(10, 10));
    assert.equal(again.added, false);
    assert.equal(again.piece.id, added.id);
    assert.throws(() => addTopic(dir, " ?! ", at(10)), PlanChangeError);
    assert.throws(() => addTopic(dir, "x".repeat(201), at(10)), /under 200 characters/);

    // A refresh from the evidence keeps it.
    await makePlan(dir, { now: at(11) });
    const kept = loadPlan(dir)!.pieces.find((item) => item.id === added.id)!;
    assert.equal(kept.status, "planned");
    assert.equal(kept.date, "2026-12-14");

    // And the next writing day's run writes it.
    const written: string[] = [];
    await runScheduled(dir, { ask, extract, writer: writer(written), fetcher, now: at(14) });
    assert.deepEqual(written, [added.id]);
    assert.ok(fs.existsSync(draftOf(dir, added.id)));
  });

  test("a topic can be added before there's a plan", () => {
    const dir = workspace("topic-no-plan");
    const { piece: added } = addTopic(dir, "What a bookkeeper does each month", at(10, 9));
    const plan = loadPlan(dir)!;
    assert.deepEqual(plan.pieces.map((item) => item.id), [added.id]);
    assert.equal(added.date, "2026-12-14");
  });

  test("write this next: pinned to the next writing day, and that run writes it", async () => {
    const dir = copy("next");
    const first = addTopic(dir, "What a bookkeeper does each month", at(10, 9)).piece;
    const later = addTopic(dir, "Year-end tasks for a small online shop", at(10, 9)).piece;
    const dates = new Map(loadPlan(dir)!.pieces.map((item) => [item.id, item.date]));
    const [sooner, after] = [first, later].sort((a, b) => dates.get(a.id)!.localeCompare(dates.get(b.id)!));
    assert.equal(dates.get(sooner.id), "2026-12-14");
    assert.equal(dates.get(after.id), "2026-12-21");
    const moved = writeNext(dir, after.id, at(10, 9));
    assert.equal(moved.date, "2026-12-14");
    assert.equal(moved.pinned, true);
    // The one it displaced moves along.
    assert.equal(loadPlan(dir)!.pieces.find((item) => item.id === sooner.id)!.date, "2026-12-21");

    assert.throws(() => writeNext(dir, piece, at(10, 9)), /is review: only a piece not started yet/);
    assert.throws(() => writeNext(dir, "no-such-piece", at(10, 9)), /no piece called/);

    const written: string[] = [];
    await runScheduled(dir, { ask, extract, writer: writer(written), fetcher, now: at(14) });
    assert.deepEqual(written, [after.id]);
  });

  test("the pace: written into answerkit.yaml with the rest kept, and the plan re-dated", () => {
    const dir = copy("pace");
    addTopic(dir, "What a bookkeeper does each month", at(10, 9));
    addTopic(dir, "Year-end tasks for a small online shop", at(10, 9));
    const before = settingsOf(dir);
    const { pace, plan } = setPace(dir, { perWeek: 2, days: ["Thursday", "tuesday"] }, at(10, 9));
    assert.deepEqual(pace, { perWeek: 2, days: ["tuesday", "thursday"] });
    assert.equal(settingsOf(dir), before.replace("  per_week: 1\n", "  per_week: 2\n").replace("  days: [monday, thursday]\n", "  days: [tuesday, thursday]\n"));
    assert.match(settingsOf(dir), /# The content plan's pace/);
    assert.deepEqual(plan!.pace, pace);
    const dated = plan!.pieces.filter((item) => item.kind === "new_page" && item.status === "planned" && item.date);
    assert.ok(dated.length);
    for (const item of dated) assert.ok([2, 4].includes(new Date(`${item.date}T12:00:00`).getDay()), `${item.id} on ${item.date}`);
    assert.deepEqual(log(dir).at(-1), { ...log(dir).at(-1), command: "plan", pace: { perWeek: 2, days: ["tuesday", "thursday"] } });

    // Only what's given changes.
    setPace(dir, { perWeek: 3 }, at(10, 10));
    assert.deepEqual(loadPlan(dir)!.pace, { perWeek: 3, days: ["tuesday", "thursday"] });
  });

  test("the pace refuses what it can't be, and leaves the file as it was", () => {
    const dir = copy("pace-refused");
    const before = settingsOf(dir);
    assert.throws(() => setPace(dir, {}, at(10)), /Say what to change/);
    assert.throws(() => setPace(dir, { perWeek: 22 }, at(10)), /0 to 21/);
    assert.throws(() => setPace(dir, { perWeek: 1.5 }, at(10)), PlanChangeError);
    assert.throws(() => setPace(dir, { days: ["funday"] }, at(10)), /"funday" isn't a day of the week/);
    assert.throws(() => setPace(dir, { days: [" "] }, at(10)), /at least one writing day/);
    fs.writeFileSync(path.join(dir, FILES.settings), before.replace(/^content:\n  per_week: 1\n  days: \[monday, thursday\]\n/m, "content: {per_week: 1, days: [monday, thursday]}\n"));
    const flow = settingsOf(dir);
    assert.throws(() => setPace(dir, { perWeek: 2 }, at(10)), /isn't written as a block/);
    assert.equal(settingsOf(dir), flow);
  });
});
