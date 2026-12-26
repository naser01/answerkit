// The owner taking up or turning down what tracking proposes: the writers
// the commands and a hosted service's screens share, and taking an answer
// back. Each keeps the owner's comments and refuses what it can't do
// without writing anything.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { clearKind, keepAsking, loadTracking, rejectAlias, rejectCompetitor, rejectQuestion, rejectStatement, setKind, takeBack, TRACKING_FILE } from "../src/tracking/decisions.ts";
import { addAlias, addCompetitor, addQuestion, confirmStatement, pauseQuestion, ProposalError, removeCompetitor, resumeQuestion, rewordQuestion } from "../src/tracking/proposals.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { loadWorkspace } from "../src/workspace/load.ts";

const PARITY = path.join(import.meta.dirname, "fixtures", "portal-parity", "checks", "2026-11-30");
const ANSWER = "or-perplexity-sonar/00000000-0000-4000-8000-000000000001/1";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-proposals-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
let counter = 0;

function workspace() {
  const dir = path.join(temp, `ws${++counter}`);
  initWorkspace(dir, { site: "https://acme.example" });
  const edit = (file: string, change: (text: string) => string) => fs.writeFileSync(path.join(dir, file), change(fs.readFileSync(path.join(dir, file), "utf8")));
  edit("profile.yaml", (text) => text.replace(/^name: ""$/m, 'name: "Acme Analytics"'));
  fs.writeFileSync(path.join(dir, "competitors.yaml"), '# Who we watch.\ncompetitors:\n  - name: "Bolt Metrics"\n    domains: [bolt.example]\n  - name: Crate\n    aliases: ["Crate HQ"]\n');
  fs.writeFileSync(path.join(dir, "questions.yaml"), '# The owner\'s note.\nquestions:\n  - text: "Which analytics tools suit a small online shop?"\n    intent: recommendation\n  - text: "Which analytics tool is cheapest?"\n    intent: pricing\n');
  const checks = path.join(dir, "checks", "2026-11-30");
  fs.mkdirSync(checks, { recursive: true });
  for (const file of fs.readdirSync(PARITY)) fs.copyFileSync(path.join(PARITY, file), path.join(checks, file));
  return dir;
}
const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), "utf8");
const unchanged = (dir: string, file: string, work: () => unknown) => {
  const before = fs.existsSync(path.join(dir, file)) ? read(dir, file) : null;
  assert.throws(work, ProposalError);
  assert.equal(fs.existsSync(path.join(dir, file)) ? read(dir, file) : null, before, `${file} is as it was`);
};

describe("taking up a proposal", () => {
  test("a competitor: tracked with the spellings that looked like it, the file's comments kept", () => {
    const dir = workspace();
    assert.deepEqual(addCompetitor(dir, "  Dynamo   Stats ", { aliases: ["Dynamo", "dynamo stats", ""] }), { name: "Dynamo Stats", aliases: ["Dynamo"] });
    const text = read(dir, "competitors.yaml");
    assert.match(text, /^# Who we watch\.\n/);
    assert.match(text, /- name: Dynamo Stats\n {4}aliases:\n {6}- Dynamo\n {4}source: proposed by tracking\n/);
    assert.deepEqual(loadWorkspace(dir).competitors.map((brand) => brand.name), ["Bolt Metrics", "Crate", "Dynamo Stats"]);
    unchanged(dir, "competitors.yaml", () => addCompetitor(dir, "crate hq"));
    unchanged(dir, "competitors.yaml", () => addCompetitor(dir, "Acme Analytics"));
    unchanged(dir, "competitors.yaml", () => addCompetitor(dir, "x"));
    addCompetitor(dir, "Echo Charts", { source: "added by the owner" });
    assert.match(read(dir, "competitors.yaml"), /- name: Echo Charts\n {4}source: added by the owner\n/);
    addCompetitor(dir, "Fox Data", { source: null });
    assert.match(read(dir, "competitors.yaml"), /- name: Fox Data\n$/);
  });

  test("a spelling: yours in profile.yaml, a competitor's in competitors.yaml, once", () => {
    const dir = workspace();
    assert.deepEqual(addAlias(dir, "Acme Analytics", "Acme"), { added: true, self: true, file: "profile.yaml" });
    assert.deepEqual(loadWorkspace(dir).profile.aliases, ["Acme"]);
    assert.deepEqual(addAlias(dir, "Bolt Metrics", "Bolt"), { added: true, self: false, file: "competitors.yaml" });
    assert.deepEqual(addAlias(dir, "Bolt Metrics", "bolt"), { added: false, self: false, file: "competitors.yaml" });
    assert.deepEqual(addAlias(dir, "Crate", "Crate HQ").added, false);
    assert.deepEqual(loadWorkspace(dir).competitors.find((brand) => brand.name === "Bolt Metrics")!.aliases, ["Bolt"]);
    assert.match(read(dir, "competitors.yaml"), /^# Who we watch\.\n/);
    unchanged(dir, "competitors.yaml", () => addAlias(dir, "Nobody", "Nobod"));
  });

  test("a question: added with its intent, topic and where it came from; one already asked is refused", () => {
    const dir = workspace();
    assert.deepEqual(addQuestion(dir, { text: " What are the best alternatives to  Bolt Metrics? ", intent: "Alternatives", topic: "switching", from: "competitor" }), { text: "What are the best alternatives to Bolt Metrics?", intent: "alternatives", topic: "switching" });
    const text = read(dir, "questions.yaml");
    assert.match(text, /^# The owner's note\.\n/);
    assert.match(text, /- text: What are the best alternatives to Bolt Metrics\?\n {4}intent: alternatives\n {4}topic: switching\n {4}source: proposed by tracking, from a competitor\n/);
    assert.deepEqual(addQuestion(dir, { text: "Why does my shop's analytics miss sales?" }), { text: "Why does my shop's analytics miss sales?", intent: null, topic: null });
    assert.match(read(dir, "questions.yaml"), /- text: Why does my shop's analytics miss sales\?\n$/);
    unchanged(dir, "questions.yaml", () => addQuestion(dir, { text: "which analytics tool is cheapest" }));
    unchanged(dir, "questions.yaml", () => addQuestion(dir, { text: "Which analytics tool lasts longest?", intent: "nonsense" }));
    unchanged(dir, "questions.yaml", () => addQuestion(dir, { text: "Why?" }));
  });

  test("a pause: the question is marked paused, once; one not on file is refused", () => {
    const dir = workspace();
    assert.equal(pauseQuestion(dir, "which analytics tool is cheapest"), true);
    assert.match(read(dir, "questions.yaml"), /- text: "Which analytics tool is cheapest\?"\n {4}intent: pricing\n {4}paused: true\n/);
    assert.match(read(dir, "questions.yaml"), /^# The owner's note\.\n/);
    assert.equal(pauseQuestion(dir, "Which analytics tool is cheapest?"), false);
    assert.deepEqual(loadWorkspace(dir).questions.map((question) => question.paused), [false, true]);
    unchanged(dir, "questions.yaml", () => pauseQuestion(dir, "A question nobody asked?"));
  });

  test("a paused question asked again; one worded differently, keeping its intent; refusals write nothing", () => {
    const dir = workspace();
    assert.equal(resumeQuestion(dir, "Which analytics tool is cheapest?"), false, "it wasn't paused");
    pauseQuestion(dir, "Which analytics tool is cheapest?");
    assert.equal(resumeQuestion(dir, "which analytics tool is cheapest"), true);
    assert.doesNotMatch(read(dir, "questions.yaml"), /paused/);
    assert.deepEqual(loadWorkspace(dir).questions.map((question) => question.paused), [false, false]);
    assert.equal(rewordQuestion(dir, "Which analytics tool is cheapest?", "  Which analytics tool costs the least   for a shop? "), true);
    const text = read(dir, "questions.yaml");
    assert.match(text, /^# The owner's note\.\n/);
    assert.match(text, /- text: "Which analytics tool costs the least for a shop\?"\n {4}intent: pricing\n/, "its quotes, as the owner wrote them, and its intent");
    assert.equal(rewordQuestion(dir, "Which analytics tool costs the least for a shop?", "Which analytics tool costs the least for a shop?"), false);
    unchanged(dir, "questions.yaml", () => rewordQuestion(dir, "Which analytics tool costs the least for a shop?", "Which analytics tools suit a small online shop?"));
    unchanged(dir, "questions.yaml", () => rewordQuestion(dir, "A question nobody asked?", "Which tool is best for a bakery?"));
    unchanged(dir, "questions.yaml", () => rewordQuestion(dir, "Which analytics tool costs the least for a shop?", "Cheap?"));
    unchanged(dir, "questions.yaml", () => resumeQuestion(dir, "A question nobody asked?"));
  });

  test("a competitor no longer tracked: out of competitors.yaml with its spellings, the comments kept", () => {
    const dir = workspace();
    assert.equal(removeCompetitor(dir, "crate"), true);
    const text = read(dir, "competitors.yaml");
    assert.match(text, /^# Who we watch\.\n/);
    assert.doesNotMatch(text, /Crate/);
    assert.deepEqual(loadWorkspace(dir).competitors.map((brand) => brand.name), ["Bolt Metrics"]);
    unchanged(dir, "competitors.yaml", () => removeCompetitor(dir, "Crate"));
    removeCompetitor(dir, "Bolt Metrics");
    assert.deepEqual(loadWorkspace(dir).competitors, []);
  });

  test("a wrong statement: confirmed in its check's statements.yaml, once; a refusal leaves no file", async () => {
    const dir = workspace();
    const file = path.join("checks", "2026-11-30", "statements.yaml");
    const item = { check: "2026-11-30", answer: ANSWER, says: "Bolt Metrics", fact: null, why: "facts.md doesn't say it", kind: "unsupported" as const };
    await assert.rejects(confirmStatement(dir, { ...item, answer: "or-perplexity-sonar/nope/1" }), ProposalError);
    assert.equal(fs.existsSync(path.join(dir, file)), false, "a refusal leaves no file");
    await assert.rejects(confirmStatement(dir, { ...item, check: "2025-01-01" }), ProposalError);
    assert.equal(await confirmStatement(dir, item), true);
    const text = read(dir, file);
    assert.match(text, /^# Wrong statements about you/);
    assert.match(text, /- answer: or-perplexity-sonar\/00000000-0000-4000-8000-000000000001\/1\n {4}says: Bolt Metrics\n {4}fact: facts.md doesn't say it\n {4}kind: unsupported\n/);
    assert.equal(await confirmStatement(dir, { ...item, says: " bolt  metrics " }), false);
    assert.equal(read(dir, file), text);
  });
});

describe("taking an answer back", () => {
  test("each list: the answer goes, the others stay, and an empty list goes with it", () => {
    const dir = workspace();
    rejectCompetitor(dir, "Dynamo");
    rejectCompetitor(dir, "Zeta");
    rejectAlias(dir, "Crate", "Crate Labs");
    rejectStatement(dir, "Plans start at $29 a month");
    rejectQuestion(dir, "intent: pricing");
    keepAsking(dir, "Which analytics tool is cheapest?");
    fs.writeFileSync(path.join(dir, TRACKING_FILE), read(dir, TRACKING_FILE).replace(/^not_competitors:/m, "# Not ours.\nnot_competitors:"));

    assert.equal(takeBack(dir, "not_competitors", "dynamo"), true);
    assert.equal(takeBack(dir, "not_competitors", "Dynamo"), false);
    assert.equal(takeBack(dir, "not_aliases", "crate labs = CRATE"), true);
    assert.equal(takeBack(dir, "not_wrong", "plans start at  $29 a month"), true);
    assert.equal(takeBack(dir, "not_questions", "Intent: pricing"), true);
    assert.equal(takeBack(dir, "keep_asking", "which analytics tool is cheapest"), true);
    const kept = loadTracking(dir);
    assert.deepEqual(kept.issues, []);
    assert.deepEqual([kept.value.notCompetitors, kept.value.notAliases, kept.value.notWrong, kept.value.notQuestions, kept.value.keepAsking], [["Zeta"], [], [], [], []]);
    const text = read(dir, TRACKING_FILE);
    assert.match(text, /# Not ours\.\nnot_competitors:\n  - Zeta\n/);
    assert.doesNotMatch(text, /^(not_aliases|not_wrong|not_questions|keep_asking):/m);
    assert.match(text, /^# Your answers to what tracking reads and proposes/);
  });

  test("with every answer taken back, the file keeps its comments, and the next answer is written as a list again", () => {
    const dir = workspace();
    setKind(dir, "g2.com", "reviews");
    rejectCompetitor(dir, "Dynamo");
    assert.equal(clearKind(dir, "g2.com"), true);
    assert.equal(takeBack(dir, "not_competitors", "Dynamo"), true);
    const emptied = read(dir, TRACKING_FILE);
    assert.match(emptied, /^# Your answers to what tracking reads and proposes/);
    assert.doesNotMatch(emptied, /\{\}/);
    assert.deepEqual(loadTracking(dir).issues, []);
    rejectCompetitor(dir, "Zeta");
    assert.match(read(dir, TRACKING_FILE), /\nnot_competitors:\n  - Zeta\n$/);
    // A file someone emptied to "{}" by hand takes answers the same way.
    fs.writeFileSync(path.join(dir, TRACKING_FILE), "{}\n");
    rejectStatement(dir, "Plans start at $29 a month");
    assert.match(read(dir, TRACKING_FILE), /\nnot_wrong:\n  - Plans start at \$29 a month\n$/);
  });

  test("nothing to take back writes nothing", () => {
    const dir = workspace();
    assert.equal(takeBack(dir, "not_competitors", "Dynamo"), false);
    assert.equal(clearKind(dir, "g2.com"), false);
    assert.equal(fs.existsSync(path.join(dir, TRACKING_FILE)), false);
    assert.throws(() => takeBack(dir, "kinds" as never, "x"));
  });

  test("a kind: the kit's own reading holds again", () => {
    const dir = workspace();
    setKind(dir, "www.listly.example", "news");
    setKind(dir, "https://listly.example/best-tools", "best-of");
    assert.equal(clearKind(dir, "listly.example"), true);
    assert.deepEqual(loadTracking(dir).value.corrections, { sites: {}, pages: { "listly.example/best-tools": "best-of" } });
    assert.equal(clearKind(dir, "listly.example"), false);
    assert.equal(clearKind(dir, "https://listly.example/best-tools/"), true);
    assert.doesNotMatch(read(dir, TRACKING_FILE), /^kinds:/m);
    assert.throws(() => clearKind(dir, "not a web address at all"));
  });
});
