import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { makePlan } from "../src/planning/make.ts";
import { addTopic } from "../src/planning/owner.ts";
import { loadPlan, type Piece } from "../src/planning/plan.ts";
import { parseDraft } from "../src/writing/draft.ts";
import { improvementInfo, improvementsWritten, kindOf, pageBefore } from "../src/writing/improve.ts";
import { pageText } from "../src/writing/page-markdown.ts";
import { DRAFT_FILE, pieceDir } from "../src/writing/pieces.ts";
import { changePiece, commentPiece } from "../src/writing/revise.ts";
import { analyst, ANSWER, at, draftOf, due, FOUND, NEW_TITLE, PAGE, pageHtml, run, site, statusOf, workspace, writer } from "./fixtures/improving.ts";

/* Improvements of live pages, written by the run with no agent there:
   the diagnosis, the new page, the editor, the owner's answer, and how
   each kind of site is given the change while its page stays live.
   Every model and every site here is a stand-in. */

describe("the run improves live pages, with no agent", () => {
  test("a page due is read, diagnosed, rewritten, and passes the editor; the day's article is written too", async () => {
    const dir = workspace("rewrite");
    await makePlan(dir, { now: at(1) });
    addTopic(dir, "What bookkeeping costs a shop each month", at(1));
    const id = await due(dir);
    const article = loadPlan(dir)!.pieces.find((piece) => piece.kind === "new_page")!;
    const file = path.join(dir, "plan.json");
    const plan = JSON.parse(fs.readFileSync(file, "utf8"));
    plan.pieces.find((piece: Piece) => piece.id === article.id).date = "2026-12-07";
    fs.writeFileSync(file, JSON.stringify(plan));
    const calls: { kind: string; asked: string; input: string }[] = [];
    const inputs: string[] = [];
    const report = await run(dir, { writer: writer(calls), analyst: analyst({}, inputs) });
    const step = report.steps.find((item) => item.job === "improve")!;
    assert.equal(step.outcome, "done", JSON.stringify(report.steps, null, 1));
    assert.ok(fs.existsSync(path.join(pieceDir(dir, article.id), DRAFT_FILE)), "an improvement takes no article's day");
    assert.equal(statusOf(dir, id), "review");

    const info = improvementInfo(dir, id)!;
    assert.equal(info.kind, "rewrite");
    assert.equal(info.from, "page");
    assert.deepEqual(info.diagnosis!.missing, FOUND.missing);
    assert.equal(info.changes.length, 3);
    const draft = parseDraft(draftOf(dir, id));
    assert.equal(draft.meta.slug, "/guides/bookkeeping-cost", "the page's own address, whatever the writer wrote");
    assert.equal(draft.meta.language, "en");
    assert.match(pageBefore(dir, id), /Every online shop needs someone/);
    assert.match(pageBefore(dir, id), /!\[A tidy desk\]\(\/img\/desk\.jpg\)/);
    // The writer had the diagnosis, the page and the facts.
    const asked = calls.find((call) => call.asked === "rewrite")!.input;
    assert.match(asked, /what a shop pays each month/);
    assert.match(asked, /OUR PAGE NOW:[\s\S]*Every online shop needs/);
    assert.match(asked, /from \$49 a month/);
    assert.ok(inputs.some((input) => /OUR PAGE NOW:/.test(input)));
    assert.equal(improvementsWritten(dir, at(1)).rewrite, 1);

    // The article's pack: its outline, and what each cited page covers and misses.
    const pack = fs.readFileSync(path.join(pieceDir(dir, article.id), "research.md"), "utf8");
    assert.match(pack, /The answer: what it costs a month/);
    assert.doesNotMatch(pack, /_To write/);
  });

  test("shown often and clicked rarely: a new title and description, and the page as it was", async () => {
    const dir = workspace("title");
    const id = await due(dir, { evidence: { query: "bookkeeping cost", impressions: 4000, clicks: 12, position: 4 } } as never);
    const report = await run(dir);
    assert.equal(report.steps.find((item) => item.job === "improve")!.outcome, "done", JSON.stringify(report.steps));
    assert.equal(improvementInfo(dir, id)!.kind, "title");
    const [draft, before] = [parseDraft(draftOf(dir, id)), parseDraft(pageBefore(dir, id))];
    assert.equal(draft.meta.title, NEW_TITLE);
    assert.equal(draft.body.trim(), before.body.trim());

    commentPiece(dir, id, "Say prices in the title.", at(7, 9));
    await run(dir, {}, at(10));
    assert.equal(parseDraft(draftOf(dir, id)).meta.title, "Bookkeeping prices for online shops");
    assert.equal(parseDraft(draftOf(dir, id)).body.trim(), before.body.trim(), "a small change stays small");
  });

  test("only a summary missing: one is added under the heading", async () => {
    const dir = workspace("summary");
    const id = await due(dir);
    await run(dir, { analyst: analyst({ missing: [], lacks: [] }), rewrites: 0 });
    assert.equal(improvementInfo(dir, id)!.kind, "summary");
    assert.equal(statusOf(dir, id), "review");
    const draft = draftOf(dir, id);
    assert.match(draft, /# Bookkeeping cost\n\nBookkeeping for a small online shop usually costs/);
    assert.equal(draft.replace(`${ANSWER}\n\n`, "").trim(), pageBefore(dir, id).trim());
  });

  test("a comment revises it, and a skip ends it", async () => {
    const dir = workspace("comment");
    const id = await due(dir);
    await run(dir);
    commentPiece(dir, id, "Say how refunds are handled.", at(7, 9));
    const report = await run(dir, {}, at(10));
    assert.ok(report.steps.some((step) => step.job === "revise" && step.outcome === "done"), JSON.stringify(report.steps));
    assert.match(draftOf(dir, id), /Refunds are sorted with your sales/);
    assert.ok(improvementInfo(dir, id)!.changes.some((change) => /After your comment: Added a line about refunds/.test(change)));
    changePiece(dir, id, { status: "dismissed" }, at(10, 9));
    const later = await run(dir, {}, at(14));
    assert.ok(!later.steps.some((step) => step.job === "improve" && step.piece === id));
  });

  test("limits: no rewrites left, it waits and nothing is spent on writing; no improvements, none is tried", async () => {
    const dir = workspace("limits");
    const id = await due(dir);
    const calls: { kind: string; asked: string; input: string }[] = [];
    const report = await run(dir, { writer: writer(calls), rewrites: 0, newPieces: 0 });
    const step = report.steps.find((item) => item.job === "improve")!;
    assert.equal(step.outcome, "skipped");
    assert.match(step.detail, /full rewrite/);
    assert.equal(calls.length, 0);
    assert.equal(statusOf(dir, id), "researched");
    const none = workspace("none");
    await due(none);
    assert.ok(!(await run(none, { improvements: 0 })).steps.some((item) => item.job === "improve"));
  });

  test("a page whose text isn't in its HTML waits, and says why", async () => {
    const dir = workspace("app");
    await due(dir);
    const empty = site(() => pageHtml("<div id='app'></div>"));
    const step = (await run(dir, { pageFetcher: empty, fetcher: empty })).steps.find((item) => item.job === "improve")!;
    assert.equal(step.outcome, "skipped");
    assert.match(step.detail, /visitor's browser/);
  });

  test("a workspace with no pace for improvements is run as before", async () => {
    const dir = workspace("before", "", null);
    await due(dir);
    assert.ok(!(await run(dir)).steps.some((item) => item.job === "improve"));
  });

  test("a changed fact is never answered with a summary alone", () => {
    const fine = { at: "", model: "", missing: [], outdated: [], lacks: [], summary: false };
    assert.equal(kindOf({ source: "fact", evidence: {} } as unknown as Piece, fine).kind, "rewrite");
    assert.equal(kindOf({ source: "search", evidence: {} } as unknown as Piece, fine).kind, "summary");
  });

  test("a page is rewritten only when its text lacks something", () => {
    const piece = { source: "search", evidence: {} } as unknown as Piece;
    const found = { at: "", model: "", missing: [] as string[], outdated: [] as string[], lacks: [] as string[], summary: false };
    assert.equal(kindOf(piece, { ...found, summary: true }).kind, "title", "nothing wrong with its text");
    assert.equal(kindOf(piece, { ...found, lacks: ["The direct answer does not appear in the first two or three sentences."] }).kind, "summary", "a late answer is what a summary settles");
    assert.equal(kindOf(piece, { ...found, lacks: ["The direct answer is not given in the first two or three sentences.", "A table of prices."] }).kind, "rewrite");
    assert.equal(kindOf(piece, { ...found, summary: true, missing: ["What it costs"] }).kind, "rewrite");
    assert.equal(kindOf(piece, null).kind, "rewrite", "with no diagnosis, nothing is assumed");
  });
});

test("a page's HTML as Markdown: its text, lists, tables, pictures and links; what it can't carry is named", () => {
  const read = pageText(pageHtml(`<p>One <strong>bold</strong> <a href="/x">link</a>.</p><ul><li>First</li><li>Second</li></ul><table><tr><th>Plan</th><th>Price</th></tr><tr><td>Basic</td><td>$49</td></tr></table><form><input></form>`), PAGE);
  assert.match(read.markdown, /One \*\*bold\*\* \[link\]\(\/x\)\./);
  assert.match(read.markdown, /- First\n- Second/);
  assert.match(read.markdown, /\| Plan \| Price \|/);
  assert.ok(read.lost.length, "the form");
});

