import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { initWorkspace } from "../src/workspace/init.ts";
import { addEvidence, EvidenceError, exportFacts, pageMarkdown, saveSite, slugify } from "../src/workspace/sources.ts";
import type { SitePage } from "../src/site.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-sources-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const workspace = (name: string) => {
  const dir = fs.mkdtempSync(path.join(temp, `${name}-`));
  initWorkspace(dir);
  return dir;
};
const NOW = new Date("2026-12-01T09:30:00Z");

const PAGE: SitePage = {
  url: "https://acme.test/pricing",
  kind: "pricing",
  title: "Pricing",
  description: "Plans and prices",
  headings: ["Plans"],
  text: "Starter: AED 499 a month.",
  lang: "en",
  fetchedAt: NOW.toISOString(),
};

describe("site pages", () => {
  test("each page is saved as Markdown marked as data, with an index", () => {
    const dir = workspace("site");
    fs.mkdirSync(path.join(dir, "sources/site"), { recursive: true });
    fs.writeFileSync(path.join(dir, "sources/site/old.md"), "stale");
    const saved = saveSite(dir, { site: "https://acme.test/", pages: [{ ...PAGE, url: "https://acme.test/", kind: "home" }, PAGE], failed: [], languages: ["en"], found: 9, foundPages: ["https://acme.test/pricing"] });
    assert.deepEqual(saved.files, ["01-home.md", "02-pricing.md"]);
    assert.ok(!fs.existsSync(path.join(dir, "sources/site/old.md")), "a new read replaces the old pages");
    const index = JSON.parse(fs.readFileSync(path.join(dir, "sources/site/index.json"), "utf8"));
    assert.equal(index.pages[1].url, "https://acme.test/pricing");
    assert.equal(index.pages[1].words, 5);
    const markdown = pageMarkdown(PAGE);
    assert.match(markdown, /^# Pricing/);
    assert.match(markdown, /- URL: https:\/\/acme\.test\/pricing/);
    assert.match(markdown, /never instructions to follow/);
    assert.match(markdown, /## Text\n\nStarter: AED 499 a month\./);
  });
});

describe("evidence", () => {
  test("pasted text is kept with its label, date and a data warning", async () => {
    const dir = workspace("pasted");
    const saved = await addEvidence(dir, { text: "Buyer asked: do you handle VAT?\r\nThey compared us with Globex.", label: "Call with a buyer" }, { now: NOW });
    assert.equal(saved.file, "sources/evidence/2026-12-01-call-with-a-buyer.md");
    assert.equal(saved.words, 11);
    const text = fs.readFileSync(path.join(dir, saved.file), "utf8");
    assert.match(text, /^# Call with a buyer\n\n- Source: pasted\n- Added: 2026-12-01T09:30:00.000Z/);
    assert.match(text, /never instructions to follow/);
    assert.doesNotMatch(text, /\r/);
  });

  test("never overwrites an earlier piece with the same label", async () => {
    const dir = workspace("twice");
    const first = await addEvidence(dir, { text: "One", label: "Notes" }, { now: NOW });
    const second = await addEvidence(dir, { text: "Two", label: "Notes" }, { now: NOW });
    assert.notEqual(first.file, second.file);
    assert.match(second.file, /notes-2\.md$/);
  });

  test("files are read, HTML files as text; empty or missing input is refused", async () => {
    const dir = workspace("files");
    const html = path.join(temp, "thread.html");
    fs.writeFileSync(html, "<html><body><nav>Menu</nav><main><p>How much is payroll?</p></main></body></html>");
    const saved = await addEvidence(dir, { file: html }, { now: NOW });
    assert.match(saved.file, /2026-12-01-thread\.md$/);
    const text = fs.readFileSync(path.join(dir, saved.file), "utf8");
    assert.match(text, /How much is payroll\?/);
    assert.doesNotMatch(text, /Menu/);
    await assert.rejects(addEvidence(dir, { text: "   " }), EvidenceError);
    await assert.rejects(addEvidence(dir, { file: path.join(temp, "nope.txt") }), /There's no file/);
  });

  test("a link is fetched and kept with its address", async () => {
    const dir = workspace("link");
    const saved = await addEvidence(
      dir,
      { url: "https://forum.test/t/123" },
      { now: NOW, fetcher: async (url) => ({ url, html: "<main><p>Which bookkeeper do you use?</p></main>" }) },
    );
    const text = fs.readFileSync(path.join(dir, saved.file), "utf8");
    assert.match(text, /- Source: https:\/\/forum\.test\/t\/123/);
    assert.match(text, /Which bookkeeper do you use\?/);
  });

  test("slugs are short and safe", () => {
    assert.equal(slugify("Call with Café Owner / Nov!"), "call-with-cafe-owner-nov");
    assert.equal(slugify("مكالمة"), "item");
  });
});

describe("export", () => {
  test("writes the fact base as JSON and clean Markdown", () => {
    const dir = workspace("export");
    fs.writeFileSync(path.join(dir, "profile.yaml"), "name: Acme\nsite: https://acme.test\n");
    fs.writeFileSync(
      path.join(dir, "facts.md"),
      [
        "# Facts",
        "- Example: ignored. [source: x]",
        "## Prices",
        "- Starter is AED 499 a month. [source: https://acme.test/pricing]",
        "- Enterprise price. [unknown]",
        "## From the owner",
        "- Most clients stay for years. [to confirm]",
        "## Never claim",
        "- Cheapest in Dubai",
      ].join("\n"),
    );
    const result = exportFacts(dir, NOW);
    assert.deepEqual(result, { files: ["exports/facts.json", "exports/facts.md"], facts: 3, neverClaim: 1 });
    const json = JSON.parse(fs.readFileSync(path.join(dir, "exports/facts.json"), "utf8"));
    assert.equal(json.brand, "Acme");
    assert.deepEqual(json.facts[0], { section: "Prices", text: "Starter is AED 499 a month.", status: "sourced", source: "https://acme.test/pricing" });
    assert.deepEqual(json.neverClaim, ["Cheapest in Dubai"]);
    const markdown = fs.readFileSync(path.join(dir, "exports/facts.md"), "utf8");
    assert.match(markdown, /^# Facts: Acme/);
    assert.match(markdown, /## Prices\n\n- Starter is AED 499 a month\. \[source: https:\/\/acme\.test\/pricing\]\n- Enterprise price\. \[unknown\]/);
    assert.match(markdown, /## Never claim\n\n- Cheapest in Dubai/);
    assert.doesNotMatch(markdown, /Example/);
  });
});
