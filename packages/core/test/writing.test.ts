import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { brandSpelling, refreshPlan } from "../src/planning/plan.ts";
import { savePlan } from "../src/planning/plan.ts";
import { unifiedDiff } from "../src/writing/diff.ts";
import { claimMarkers, normaliseMarker, runEditor, type EditorInput, type Scorecard } from "../src/writing/editor.ts";
import { editPiece } from "../src/writing/edit.ts";
import { loadFormats } from "../src/writing/formats.ts";
import { addComment, prepareRefresh, readComments, refreshDiff, startDraft, versionDiff } from "../src/writing/pieces.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { parseFacts } from "../src/workspace/formats.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-write-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const hasGit = spawnSync("git", ["--version"]).status === 0;

const FACTS = parseFacts(
  [
    "# Facts",
    "",
    "## Prices",
    "",
    "- Acme Books starts at $49 a month for online shops [source: pricing page]",
    "- The Pro plan is $99 a month [to confirm]",
    "",
    "## Proof",
    "",
    "- Over 120 customers use Acme Books [source: owner interview]",
    "- Acme Books was founded in 2019 [source: about page]",
    '- A customer said: "We closed our books in two days instead of two weeks" [source: owner, with permission]',
    "",
    "## Never claim",
    "",
    "- That we are the cheapest",
  ].join("\n"),
).value;

const PROFILE = { name: "Acme Books", aliases: ["Acme"], site: "https://acme.example/", domains: ["acme.example"], languages: ["en"] };
const { formats } = loadFormats();

const filler = (count: number) =>
  Array.from({ length: count }, (_, index) => `Shops that sell online need their books kept every month so they can see cash, stock and tax at a glance, point ${index + 1}.`).join(" ");

/** A draft that should pass: true claims, the format's parts, links, a header and matching structured data. */
function goodDraft(extra = "") {
  return `---
piece: bookkeeping-cost
title: "What bookkeeping costs an online shop | Acme Books"
description: "Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books starts at $49 a month; here is what drives the price."
slug: /guides/bookkeeping-cost
language: en
format: pricing-explainer
target_questions:
  - "How much does bookkeeping cost for a small online shop?"
images:
  - description: "A table of monthly prices by plan"
    alt: "Monthly bookkeeping prices by plan"
schema: |
  {"@context": "https://schema.org", "@type": "Article", "headline": "How much does bookkeeping cost for a small online shop?"}
---

# How much does bookkeeping cost for a small online shop?

Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books starts at $49 a month for online shops, and you can see what is included on our [pricing page](/pricing).

## What drives the price

${filler(14)}

## What you get

| Plan | Price | For |
|---|---|---|
| Starter | $49 a month | Shops with one sales channel |
| Pro | $99 a month [to confirm] | Shops on several channels |

## How other options compare

Hiring a part-time bookkeeper costs about $30 an hour, according to [this survey](https://stats.example/bookkeeping-rates). ${filler(10)}

## Who we work with

Over 120 customers use Acme Books, and we have kept books for shops since 2019. ${filler(10)}
${extra}
`;
}

function input(text: string, overrides: Partial<EditorInput> = {}): EditorInput {
  return { text, profile: PROFILE, facts: FACTS, formats, knownPages: ["https://acme.example/pricing"], ...overrides };
}
const check = (scorecard: Scorecard, id: string) => scorecard.checks.find((item) => item.id === id)!;
const details = (scorecard: Scorecard, id: string) => check(scorecard, id)?.details.map((item) => item.text).join("\n") ?? "";

describe("the automatic editor", () => {
  test("a true, complete draft passes", async () => {
    const scorecard = await runEditor(input(goodDraft()));
    assert.equal(scorecard.passes, true, JSON.stringify(scorecard.checks.filter((item) => item.status === "fail"), null, 2));
    assert.equal(check(scorecard, "claims").status, "pass", "prices in the fact base need no other source");
    assert.equal(scorecard.toConfirm, 1);
    assert.match(details(scorecard, "to-confirm"), /Pro \$99 a month \[to confirm\]/);
  });

  test("a planted false claim is caught, with the fact it contradicts", async () => {
    const planted = goodDraft().replace("Acme Books starts at $49 a month for online shops", "Acme Books starts at $39 a month for online shops");
    const scorecard = await runEditor(input(planted));
    assert.equal(scorecard.passes, false);
    const claims = check(scorecard, "claims");
    assert.equal(claims.status, "fail");
    assert.match(claims.details[0].text, /"\$39" isn't in the fact base \(it has \$49 on line 5; \$99 on line 6\)/);
    assert.equal(claims.details[0].line, 19, "the line in the file, header included");
  });

  test("invented superlatives, customers, quotes and never-claims fail", async () => {
    const scorecard = await runEditor(
      input(
        goodDraft(
          [
            "",
            "Acme Books is the leading bookkeeping service for shops.",
            "We are trusted by Shopwell and Northwind Traders.",
            'One owner told us: "Acme saved our business and our sanity in a single month."',
            "We are the cheapest bookkeepers you will find.",
            'A customer said: "We closed our books in two days instead of two weeks".',
            "Acme Books is best for shops with one sales channel.",
          ].join("\n"),
        ),
      ),
    );
    const text = details(scorecard, "claims");
    assert.match(text, /"leading" is a claim the fact base doesn't support/);
    assert.match(text, /names "Shopwell" as a customer/);
    assert.match(text, /names "Northwind Traders" as a customer/);
    assert.match(text, /a quote the fact base doesn't hold.*"Acme saved our business/);
    assert.match(text, /makes a claim facts\.md says never to make \("That we are the cheapest"/);
    assert.doesNotMatch(text, /two days instead of two weeks/, "a quote in the fact base is fine");
    assert.doesNotMatch(text, /best for shops/, '"best for" is a recommendation, not a superlative');
  });

  test("what a never-claim line itself allows, or a fact says, can be said", async () => {
    const never = { ...input("").facts.find((fact) => fact.status === "never-claim")!, text: "That Acme Books is free (it has a free trial, then paid plans)." };
    const base = input(goodDraft("\nStart a free trial of Acme Books, then choose from its paid plans.\n"));
    assert.doesNotMatch(details(await runEditor({ ...base, facts: [...base.facts, never] }), "claims"), /never to make \("That Acme Books is free/);
    const paid = input(goodDraft("\nAcme Books is paid after the trial: its plans start once the trial ends.\n"));
    assert.doesNotMatch(details(await runEditor({ ...paid, facts: [...paid.facts, never] }), "claims"), /never to make \("That Acme Books is free/);
    const broken = input(goodDraft("\nAcme Books is free: there are no plans, paid or otherwise, and no trial.\n"));
    assert.match(details(await runEditor({ ...broken, facts: [...broken.facts, never] }), "claims"), /never to make \("That Acme Books is free/);
  });

  test("saying the opposite of a never-claim line is for a person to look at; counting isn't boasting", async () => {
    const never = { ...input("").facts.find((fact) => fact.status === "never-claim")!, text: "That it tracks individual visitors or builds visitor profiles." };
    const claims = async (line: string) => {
      const base = input(goodDraft(`\n${line}\n`));
      return (await runEditor({ ...base, facts: [...base.facts, never] })).checks.find((check) => check.id === "claims")!;
    };
    const denied = await claims("Acme Books counts visits without tracking individual visitors or building visitor profiles.");
    assert.notEqual(denied.status, "fail");
    assert.match(denied.details.map((detail) => detail.text).join("\n"), /seems to say the opposite/);
    assert.equal((await claims("Acme Books tracks individual visitors and builds visitor profiles.")).status, "fail");
    assert.equal((await claims("Acme Books tracks individual visitors and builds visitor profiles, without cookies.")).status, "fail");
    assert.notEqual((await claims("Acme Books shows the price on the first page.")).status, "fail");
    assert.equal((await claims("Acme Books is the first bookkeeping service for shops.")).status, "fail");
  });

  test("a price in a paragraph about the business is the business's claim, even when the sentence doesn't name it", async () => {
    const scorecard = await runEditor(input(goodDraft("\nAcme Books keeps your books. Plans start at $29 a month.\n")));
    assert.match(details(scorecard, "claims"), /"\$29" isn't in the fact base/);
    assert.equal(check(scorecard, "claims").status, "fail");
  });

  test("numbers about others need a source in the same paragraph", async () => {
    const scorecard = await runEditor(input(goodDraft("\nAn in-house bookkeeper costs about $45,000 a year.\n")));
    assert.match(details(scorecard, "claims"), /"\$45,000" has no source/);
    assert.doesNotMatch(details(scorecard, "claims"), /\$30/, "the sourced $30 an hour is fine");
  });

  test("the format's parts, the header, language and structured data", async () => {
    const noTable = goodDraft().replace(/\| Plan[\s\S]*?Shops on several channels \|\n/, "");
    assert.match(details(await runEditor(input(noTable)), "structure"), /a Pricing explainer needs a table/);

    const broken = goodDraft()
      .replace(/^title: .*$/m, 'title: ""')
      .replace(/^slug: .*$/m, "slug: Guides/Bookkeeping Cost")
      .replace(/^language: en$/m, "language: fr")
      .replace('    alt: "Monthly bookkeeping prices by plan"', "    alt: \"\"");
    const header = await runEditor(input(broken));
    assert.match(details(header, "header"), /no `title`/);
    assert.match(details(header, "header"), /the slug "Guides\/Bookkeeping Cost"/);
    assert.match(details(header, "header"), /image 1 has no alt text/);
    assert.match(details(header, "language"), /"fr" isn't one of the site's languages/);

    const translation = await runEditor(input(goodDraft().replace("language: en", "language: en\ntranslation_of: bookkeeping-cost-ar")));
    assert.equal(translation.humanReview, true);
    assert.match(details(translation, "language"), /must review it before publishing/);

    const faq = goodDraft().replace(
      '{"@context": "https://schema.org", "@type": "Article", "headline": "How much does bookkeeping cost for a small online shop?"}',
      '{"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": "Do you offer refunds?", "acceptedAnswer": {"@type": "Answer", "text": "Yes."}}]}',
    );
    assert.match(details(await runEditor(input(faq)), "structured-data"), /FAQ question "Do you offer refunds\?" isn't on the page/);
    assert.match(details(await runEditor(input(goodDraft().replace(/schema: \|\n  \{.*\}\n/, 'schema: "{not json"\n'))), "structured-data"), /isn't valid JSON/);
  });

  test("clichés, overlap with your own pages, the opening, length", async () => {
    const cliches = await runEditor(input(goodDraft("\nIn today's fast-paced world, our seamless service will unlock the potential of your shop.\n")));
    assert.match(details(cliches, "cliches"), /"in today's fast-paced world"/);
    assert.match(details(cliches, "cliches"), /"seamless"/);
    const copied = await runEditor(input(goodDraft(), { ownPages: [{ url: "https://acme.example/old-guide", text: filler(30) }] }));
    assert.match(details(copied, "overlap"), /repeats https:\/\/acme\.example\/old-guide/);
    const vague = await runEditor(input(goodDraft().replace(/^Bookkeeping for a small online shop usually costs.*$/m, "We love helping people every day, and we hope you enjoy reading this.")));
    // In the question's own words, never their stems.
    assert.match(details(vague, "opening"), /doesn't use the question's own words \(it leaves out "bookkeeping", "cost", "online" and "shop"\)/);
    assert.doesNotMatch(details(vague, "opening"), /\b(bookkeep|onlin)\b/);
    const short = await runEditor(input("---\ntitle: x\n---\n# Short\n\nToo short.\n"));
    assert.equal(check(short, "length").status, "fail");
  });

  test("a page that compares presents the business from its facts", async () => {
    const comparison = (body: string) => `---
title: "Acme Books or Ledgerly for an online shop's bookkeeping"
description: "Acme Books and Ledgerly both keep the books of online shops. How they differ on price, setup and who they suit, so you can choose."
slug: /compare/acme-books-vs-ledgerly
language: en
format: comparison
target_questions:
  - "Acme Books or Ledgerly for an online shop?"
---

# Acme Books or Ledgerly for an online shop?

Both keep the books of online shops; they differ on price and setup.

${body}
`;
    const presented = comparison(`## Acme Books\n\nAcme Books starts at $49 a month for online shops, and over 120 customers use Acme Books.\n\n## Ledgerly\n\nLedgerly is another bookkeeping service for shops.\n`);
    assert.equal(check(await runEditor(input(presented)), "brand").status, "pass");
    // With no sourced facts, it can't present the business: it fails, and says what to add.
    const bare = await runEditor(input(presented, { facts: [] }));
    assert.equal(check(bare, "brand").status, "fail");
    assert.match(details(bare, "brand"), /the fact base has 0 sourced facts; a comparison page needs at least 3 about Acme Books \(what it sells, its prices, why customers choose it\)/);
    assert.equal(bare.passes, false);
    // A draft that says the business can't be judged fails, whatever the fact base holds.
    const disclaims = await runEditor(input(comparison(`## Ledgerly\n\nLedgerly is a bookkeeping service.\n\n## What about Acme Books?\n\nAcme Books cannot be assessed or recommended in this guide because no verified product facts were supplied.\n`)));
    assert.match(details(disclaims, "brand"), /it says Acme Books can't be presented/);
    // Left out altogether: it fails too.
    const left = await runEditor(input(comparison(`## Ledgerly\n\nLedgerly is a bookkeeping service for shops.\n`)));
    assert.match(details(left, "brand"), /Acme Books isn't presented: give it a section of its own/);
    // Only for the formats that compare: a pricing explainer has no such check.
    assert.equal(check(await runEditor(input(goodDraft())), "brand"), undefined);
    assert.deepEqual([...formats.values()].filter((format) => format.compares).map((format) => format.id).sort(), ["alternatives", "best-for", "comparison"]);
  });

  test("plan titles write brand names as their owners do", () => {
    const names = ["SavvyCal", "Cal.com", "Calendly", "Acuity Scheduling", "Acuity"];
    assert.equal(brandSpelling("Savvycal vs cal.com", names), "SavvyCal vs Cal.com");
    // An alias spelled in lower case doesn't undo the name's own spelling.
    assert.equal(brandSpelling("savvycal vs cal.com", ["SavvyCal", "savvycal", "Cal.com"]), "SavvyCal vs Cal.com");
    assert.equal(brandSpelling("Savvycal vs acuity scheduling", names), "SavvyCal vs Acuity Scheduling");
    assert.equal(brandSpelling("Calendly alternative for apple calendar", names), "Calendly alternative for apple calendar");
    // A name inside another word is left alone.
    assert.equal(brandSpelling("Recalendlyfy your week", names), "Recalendlyfy your week");
    assert.equal(brandSpelling("Best client booking software", []), "Best client booking software");
  });

  test("a change to an existing page isn't checked for repeating itself", async () => {
    const page = `---\ntitle: Guide\n---\n# Guide\n\n${filler(20)}\n`;
    const scorecard = await runEditor(input(page, { mode: "refresh", otherDrafts: [{ id: "the-draft-it-came-from", text: page }] }));
    assert.equal(check(scorecard, "overlap"), undefined);
    assert.equal(check(scorecard, "header"), undefined, "the site's own header isn't ours to check");
    assert.equal(scorecard.passes, true);
  });

  test("links: broken ones fail; ones that refuse a check are warnings", async () => {
    const seen: string[] = [];
    const scorecard = await runEditor(
      input(goodDraft("\nSee [the old guide](https://acme.example/gone) and [a review](https://reviews.example/acme).\n"), {
        checkLink: async (url) => {
          seen.push(url);
          return url.includes("gone") ? { status: 404 } : url.includes("reviews") ? { status: 403 } : { status: 200 };
        },
      }),
    );
    assert.match(details(scorecard, "links"), /https:\/\/acme\.example\/gone is broken \(404\)/);
    assert.match(details(scorecard, "links"), /https:\/\/reviews\.example\/acme couldn't be checked \(403\)/);
    assert.ok(!seen.includes("https://acme.example/pricing"), "pages already known aren't fetched again");
  });

  test("claim markers in one form", () => {
    assert.deepEqual(claimMarkers("From $1,299.00 a year; 120+ customers; 3x faster; 15% off", false), ["$1,299.00", "15%", "120+ customers", "3x faster"]);
    assert.equal(normaliseMarker("$1,299.00"), "$1299");
    assert.equal(normaliseMarker("120+ customers"), "120customers");
    assert.deepEqual(claimMarkers("founded in 2019", true), ["2019"]);
    assert.deepEqual(claimMarkers("founded in 2019", false), []);
  });

  test("formats: eleven built in; a workspace can add or replace one", () => {
    assert.equal(formats.size, 11);
    const workspace = fs.mkdtempSync(path.join(temp, "formats-"));
    fs.mkdirSync(path.join(workspace, "formats"));
    fs.writeFileSync(path.join(workspace, "formats", "comparison.md"), "---\nname: Our comparison\nwords: [500, 900]\nrequires: [table]\n---\nOurs.\n");
    fs.writeFileSync(path.join(workspace, "formats", "broken.md"), "---\nwords: [1]\n---\n");
    const loaded = loadFormats(workspace);
    assert.equal(loaded.formats.get("comparison")!.name, "Our comparison");
    assert.equal(loaded.formats.get("comparison")!.custom, true);
    assert.match(loaded.problems[0].error, /needs `words: \[least, most\]`/);
  });
});

describe("versions, comments and revisions", () => {
  test("each edit keeps a version; a comment, a revision, the diff", async () => {
    const workspace = path.join(temp, "acme");
    initWorkspace(workspace, { site: "https://acme.example" });
    fs.writeFileSync(path.join(workspace, "profile.yaml"), fs.readFileSync(path.join(workspace, "profile.yaml"), "utf8").replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^languages: \[\]$/m, "languages: [en]"));
    fs.writeFileSync(path.join(workspace, "facts.md"), FACTS.map((fact) => `## ${fact.section}\n\n- ${fact.text}${fact.status === "sourced" ? ` [source: ${fact.source}]` : fact.status === "to-confirm" ? " [to confirm]" : ""}\n`).join("\n"));
    const plan = refreshPlan(
      null,
      {
        gaps: [
          {
            kind: "new_article",
            fingerprint: "question:q1",
            questionId: "q1",
            title: "How much does bookkeeping cost for a small online shop?",
            rationale: "AI named Acme Books in 0 of 2 answers.",
            score: 90,
            evidence: { runId: "c", runAt: "2026-12-01T00:00:00.000Z", brand: "Acme Books", intent: "pricing", competitors: [], pages: [] },
          },
        ],
        search: [],
        facts: [],
      },
      { pace: { perWeek: 2, days: ["monday", "thursday"] }, check: "c", facts: [], now: new Date(2026, 11, 2, 12) },
    ).plan;
    savePlan(workspace, plan, "");
    const piece = plan.pieces[0];
    const started = startDraft(workspace, piece, formats.get("pricing-explainer")!, "en");
    assert.equal(started.created, true);
    assert.match(fs.readFileSync(started.file, "utf8"), /format: pricing-explainer\ntarget_questions:\n {2}- "How much does bookkeeping cost for a small online shop\?"/);
    assert.equal(startDraft(workspace, piece, null, "en").created, false, "never overwrites a draft");

    fs.writeFileSync(started.file, goodDraft().replace("piece: bookkeeping-cost", `piece: ${piece.id}`));
    const first = await editPiece(workspace, piece.id, { offline: true });
    assert.equal(first.version.n, 1);
    assert.equal(first.scorecard.passes, true, JSON.stringify(first.scorecard.checks.filter((item) => item.status === "fail")));
    assert.equal(JSON.parse(fs.readFileSync(path.join(workspace, "plan.json"), "utf8")).pieces[0].status, "writing");
    const again = await editPiece(workspace, piece.id, { offline: true });
    assert.equal(again.newVersion, false, "an unchanged draft isn't a new version");

    addComment(workspace, piece.id, "Mention that the first month is free.", new Date("2026-12-02T10:00:00.000Z"));
    const open = await editPiece(workspace, piece.id, { offline: true });
    assert.match(details(open.scorecard, "comments"), /1 open comment/);
    // The revision answers the comment, and ticks it.
    fs.writeFileSync(path.join(workspace, "facts.md"), `${fs.readFileSync(path.join(workspace, "facts.md"), "utf8")}\n## Offers\n\n- The first month is free [source: owner, 2026-12-02]\n`);
    fs.writeFileSync(started.file, fs.readFileSync(started.file, "utf8").replace("and you can see what is included", "the first month is free, and you can see what is included"));
    const comments = path.join(workspace, "content", piece.id, "comments.md");
    fs.writeFileSync(comments, fs.readFileSync(comments, "utf8").replace("- [ ]", "- [x]").replace(/\n$/, " → v2: added the free first month to the opening\n"));
    const revised = await editPiece(workspace, piece.id, { offline: true });
    assert.equal(revised.version.n, 2);
    assert.equal(revised.scorecard.passes, true);
    assert.equal(check(revised.scorecard, "comments"), undefined);
    assert.deepEqual(revised.diff!.stats, { added: 1, removed: 1 });
    const shownDiff = versionDiff(workspace, piece.id)!;
    assert.match(shownDiff.patch, /^-Bookkeeping for a small online shop.*and you can see/m);
    assert.match(shownDiff.patch, /^\+Bookkeeping for a small online shop.*the first month is free, and you can see/m);
    assert.deepEqual(readComments(workspace, piece.id).map((item) => item.open), [false]);
    assert.ok(fs.existsSync(path.join(workspace, "content", piece.id, "versions", "v1.md")));
  });
});

describe("patches", () => {
  function gitRepo(name: string, files: Record<string, string>) {
    const repo = fs.mkdtempSync(path.join(temp, `${name}-`));
    const git = (...args: string[]) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    git("init", "-q");
    git("config", "core.autocrlf", "false");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), text);
    }
    git("add", "-A");
    git("commit", "-q", "-m", "site");
    return { repo, git };
  }

  test("a change to an existing page becomes a patch that applies cleanly", { skip: !hasGit }, () => {
    const workspace = fs.mkdtempSync(path.join(temp, "refresh-"));
    const original = "---\ntitle: Pricing\n---\n\n# Pricing\n\nStarter is $39 a month.\n\nWe help online shops.\n\n## FAQ\n\nAsk us anything.\n";
    const { repo, git } = gitRepo("site", { "src/content/pricing.md": original, "src/other.md": "x\n" });
    const info = prepareRefresh(workspace, "pricing-update", path.join(repo, "src", "content", "pricing.md"));
    assert.equal(info.path, "src/content/pricing.md");
    const page = path.join(workspace, "content", "pricing-update", "page.md");
    const changed = original.replace("Starter is $39 a month.", "Starter is $49 a month.").replace("## FAQ", "## Who it's for\n\nShops on one sales channel.\n\n## FAQ");
    fs.writeFileSync(page, changed);
    const result = refreshDiff(workspace, "pricing-update")!;
    assert.equal(result.applies, true, result.problem ?? "");
    assert.deepEqual(result.stats, { added: 5, removed: 1 });
    assert.match(result.patch, /^diff --git a\/src\/content\/pricing\.md b\/src\/content\/pricing\.md$/m);
    assert.equal(git("apply", result.file).status, 0);
    assert.equal(fs.readFileSync(path.join(repo, "src", "content", "pricing.md"), "utf8"), changed);
    // Once applied, the same patch no longer applies, and the source has changed.
    const again = refreshDiff(workspace, "pricing-update")!;
    assert.equal(again.applies, false);
    assert.equal(again.sourceChanged, true);
  });

  test("a source reached through a linked folder still patches from the repository's root", { skip: !hasGit }, () => {
    const workspace = fs.mkdtempSync(path.join(temp, "linked-"));
    const { repo } = gitRepo("linked-site", { "src/page.md": "hello\n" });
    const link = path.join(temp, `link-${path.basename(repo)}`);
    fs.symlinkSync(repo, link, process.platform === "win32" ? "junction" : "dir");
    const info = prepareRefresh(workspace, "linked", path.join(link, "src", "page.md"));
    assert.equal(info.path, "src/page.md");
    fs.writeFileSync(path.join(workspace, "content", "linked", "page.md"), "hello\nworld\n");
    assert.equal(refreshDiff(workspace, "linked")!.applies, true);
  });

  test("files without a final newline, and with Windows line endings, round-trip through git apply", { skip: !hasGit }, () => {
    const cases: [string, string][] = [
      ["one\ntwo\nthree", "one\ntwo\nthree\nfour"],
      ["one\ntwo\nthree\n", "one\ntwo\nthree"],
      ["a\r\nb\r\nc\r\n", "a\r\nB\r\nc\r\n"],
      ["", "new file\n"],
      [Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n") + "\n", Array.from({ length: 40 }, (_, index) => (index % 13 === 5 ? `changed ${index}` : `line ${index}`)).join("\n") + "\n"],
    ];
    cases.forEach(([before, afterText], index) => {
      const { repo, git } = gitRepo(`case${index}`, { "page.md": before });
      const { patch } = unifiedDiff(before, afterText, { path: "page.md" });
      const file = path.join(repo, "..", `case${index}.diff`);
      fs.writeFileSync(file, patch);
      const applied = git("apply", "--whitespace=nowarn", file);
      assert.equal(applied.status, 0, `case ${index}: ${applied.stderr}\n${patch}`);
      assert.equal(fs.readFileSync(path.join(repo, "page.md"), "utf8"), afterText, `case ${index}`);
    });
  });

  test("an unchanged text has no diff", () => {
    assert.equal(unifiedDiff("same\n", "same\n").patch, "");
  });
});
