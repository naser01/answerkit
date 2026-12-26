// facts.md changed from code: a fact added to its section with its
// source, corrected, and taken out. Everything else in the file stays as
// it was, a refusal writes nothing, and a fact is only changed while it
// is still where it was read.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { addFact, changeFact, FactError, removeFact } from "../src/workspace/facts.ts";
import { parseFacts } from "../src/workspace/formats.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { readTemplate } from "../src/workspace/load.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-facts-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
let counter = 0;

function workspace(facts?: string) {
  const dir = path.join(temp, `ws${++counter}`);
  initWorkspace(dir, { site: "https://acme.example" });
  if (facts !== undefined) fs.writeFileSync(path.join(dir, "facts.md"), facts);
  return dir;
}
const read = (dir: string) => fs.readFileSync(path.join(dir, "facts.md"), "utf8");
const facts = (dir: string) => parseFacts(read(dir)).value;
const unchanged = (dir: string, work: () => unknown) => {
  const before = read(dir);
  assert.throws(work, FactError);
  assert.equal(read(dir), before, "facts.md is as it was");
};
const logged = (dir: string) => fs.readFileSync(path.join(dir, "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((entry) => entry.command === "facts");

describe("adding a fact", () => {
  test("goes at the end of its section, after the explanation and the facts there, with its source", () => {
    const dir = workspace();
    const first = addFact(dir, "Prices", { text: "  Plans start at $49   a month. ", source: "https://acme.example/pricing" });
    assert.deepEqual(first, { line: first.line, section: "Prices", text: "Plans start at $49 a month.", source: "https://acme.example/pricing", status: "sourced" });
    const second = addFact(dir, "prices", { text: "Yearly billing saves two months.", status: "to-confirm" });
    assert.equal(second.section, "Prices", "the section as facts.md spells it");
    assert.equal(second.line, first.line + 1, "right after the first");
    const text = read(dir);
    assert.match(text, /## Prices\n\n- Plans start at \$49 a month\. \[source: https:\/\/acme\.example\/pricing\]\n- Yearly billing saves two months\. \[to confirm\]\n\n## Proof/);
    // The explanation of From the owner stays above its facts.
    addFact(dir, "From the owner", { text: "Customers stay because we answer the phone.", source: "owner interview, 26 December 2026" });
    assert.match(read(dir), /Source them as \[source: owner interview, <date>\]\.\n\n- Customers stay because we answer the phone\. \[source: owner interview, 26 December 2026\]\n\n## Never claim/);
    assert.deepEqual(
      facts(dir).map((fact) => [fact.section, fact.status]),
      [["Prices", "sourced"], ["Prices", "to-confirm"], ["From the owner", "sourced"]],
    );
    assert.equal(read(dir).endsWith("\n"), true, "the file still ends with a line break");
    assert.deepEqual(logged(dir).map((entry) => entry.added), ["Prices", "Prices", "From the owner"]);
  });

  test("Never claim needs no source; a section that isn't there is made at the end", () => {
    const dir = workspace();
    assert.equal(addFact(dir, "never claim", { text: "the cheapest" }).status, "never-claim");
    assert.match(read(dir), /No source needed here\.\n\n- the cheapest\n$/);
    const made = addFact(dir, "Awards", { text: "Shop of the year 2025.", source: "https://awards.example/2025" });
    assert.equal(made.section, "Awards");
    assert.match(read(dir), /- the cheapest\n\n## Awards\n\n- Shop of the year 2025\. \[source: https:\/\/awards\.example\/2025\]\n$/);
  });

  test("keeps a file's Windows line endings", () => {
    const dir = workspace(readTemplate("facts.md").replace(/\n/g, "\r\n"));
    addFact(dir, "Proof", { text: "Used by 300 shops.", source: "https://acme.example/customers" });
    const text = read(dir);
    assert.equal(/[^\r]\n/.test(text), false, "no bare line break");
    assert.match(text, /## Proof\r\n\r\n- Used by 300 shops\. \[source: https:\/\/acme\.example\/customers\]\r\n\r\n## From the owner/);
  });

  test("refuses what it can't write as said, writing nothing", () => {
    const dir = workspace();
    addFact(dir, "Prices", { text: "Plans start at $49 a month.", source: "https://acme.example/pricing" });
    unchanged(dir, () => addFact(dir, "Prices", { text: "Free forever." }));
    unchanged(dir, () => addFact(dir, "Prices", { text: "plans start at $49 a month.", source: "the owner" }));
    unchanged(dir, () => addFact(dir, "Prices", { text: "Example: a price.", source: "the owner" }));
    unchanged(dir, () => addFact(dir, "Prices", { text: "A price.", source: "a [bracketed] source" }));
    unchanged(dir, () => addFact(dir, "Prices", { text: "x", source: "the owner" }));
    unchanged(dir, () => addFact(dir, "", { text: "A fact.", source: "the owner" }));
    unchanged(dir, () => addFact(dir, "Proof", { text: "y".repeat(501), source: "the owner" }));
  });
});

describe("correcting and taking out a fact", () => {
  test("its words, its source, or both; whatever isn't given stays", () => {
    const dir = workspace();
    const fact = addFact(dir, "Prices", { text: "Plans start at $49 a month.", source: "https://acme.example/pricing" });
    const worded = changeFact(dir, fact, { text: "Plans start at $59 a month." });
    assert.equal(worded.changed, true);
    assert.deepEqual(worded.fact, { ...fact, text: "Plans start at $59 a month." });
    const sourced = changeFact(dir, worded.fact, { source: "the owner, 26 December 2026" });
    assert.equal(sourced.fact.source, "the owner, 26 December 2026");
    assert.equal(sourced.fact.text, "Plans start at $59 a month.");
    assert.equal(changeFact(dir, sourced.fact, { text: "Plans start at $59 a month." }).changed, false, "the same words change nothing");
    const unknown = changeFact(dir, sourced.fact, { status: "unknown" });
    assert.equal(unknown.fact.status, "unknown");
    assert.match(read(dir), /^- Plans start at \$59 a month\. \[unknown\]$/m);
    assert.deepEqual(logged(dir).map((entry) => entry.changed ?? entry.added), ["Prices", "Prices", "Prices", "Prices"]);
  });

  test("an indented or starred item keeps its bullet; an unsourced fact must be given a source", () => {
    const dir = workspace("# Facts\n\n## Proof\n\n  * Used by 300 shops.\n");
    const [fact] = facts(dir);
    unchanged(dir, () => changeFact(dir, fact, { text: "Used by 320 shops." }));
    changeFact(dir, fact, { text: "Used by 320 shops.", source: "https://acme.example/customers" });
    assert.equal(read(dir), "# Facts\n\n## Proof\n\n  * Used by 320 shops. [source: https://acme.example/customers]\n");
  });

  test("only while it is still where it was read", () => {
    const dir = workspace();
    const fact = addFact(dir, "Prices", { text: "Plans start at $49 a month.", source: "https://acme.example/pricing" });
    unchanged(dir, () => changeFact(dir, { line: fact.line, text: "Something else." }, { text: "New words." }));
    unchanged(dir, () => changeFact(dir, { line: fact.line + 1, text: fact.text }, { text: "New words." }));
    unchanged(dir, () => removeFact(dir, { line: fact.line - 1, text: fact.text }));
  });

  test("taking one out leaves the rest, and no doubled blank line", () => {
    const dir = workspace();
    const before = read(dir);
    const only = addFact(dir, "Proof", { text: "Used by 300 shops.", source: "https://acme.example/customers" });
    assert.deepEqual(removeFact(dir, only), only);
    assert.equal(read(dir), before, "the file is as it was before the fact went in");
    const a = addFact(dir, "Prices", { text: "A.", source: "s" });
    addFact(dir, "Prices", { text: "B.", source: "s" });
    removeFact(dir, a);
    assert.match(read(dir), /## Prices\n\n- B\. \[source: s\]\n\n## Proof/);
    assert.deepEqual(logged(dir).filter((entry) => entry.removed).map((entry) => entry.removed), ["Proof", "Prices"]);
  });
});
