// After the fix list (A16): a rewrite of a page's text goes to the content
// plan as a refresh, never to the fix list; and a fix marked done is
// followed in the search data for 28 days, with proof saying what moved.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import type { AuditResult } from "../src/audit/audit.ts";
import type { OrderedItem } from "../src/audit/order.ts";
import type { SearchAudit } from "../src/audit/search.ts";
import { fixQueue, loadFixes, syncFixes } from "../src/fixes/fixes.ts";
import { clearChange, fixWatches, watchLine } from "../src/fixes/watch.ts";
import { auditRefreshes } from "../src/planning/gaps.ts";
import { candidates } from "../src/planning/plan.ts";
import { buildProof, proofMarkdown } from "../src/proof/proof.ts";
import { initWorkspace } from "../src/workspace/init.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-afterwards-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const S = "https://acme.example";

const item = (finding: string, effort: OrderedItem["effort"], pages: string[], extra: Partial<OrderedItem> = {}): OrderedItem => ({
  id: finding,
  finding,
  scope: "pages",
  template: null,
  title: `Found ${finding}.`,
  why: "Why.",
  fix: "Fix.",
  confirm: "Confirm.",
  badness: "weakened",
  effort,
  sure: 1,
  pages: pages.map((url) => ({ url: S + url, detail: `${finding} detail` })),
  stake: { pages: pages.length, clicks: null, impressions: null, cited: null, points: 1, text: "" },
  score: 1,
  ...extra,
});

describe("a rewrite goes to the content plan, never to the fix list", () => {
  const order = {
    basis: "site" as const,
    explanation: "",
    items: [item("title-long", "site editor", ["/pricing"]), item("thin-pages", "rewrite", ["/blog", "/guides/vat"]), item("opening-preamble", "rewrite", ["/guides/vat"]), item("price-differs", "rewrite", ["/pricing"])],
  };
  const audit = { startedAt: "2026-12-01T08:00:00.000Z", order, findings: order.items.map((entry) => ({ id: entry.finding, severity: "medium", scope: "pages", title: entry.title, why: "", fix: "", pages: entry.pages })) } as unknown as AuditResult;

  test("the fix queue leaves rewrites out", () => {
    assert.deepEqual(fixQueue(audit).map((entry) => entry.finding), ["title-long"]);
    // An older audit without an order: by the check's rule.
    assert.deepEqual(fixQueue({ findings: audit.findings }).map((entry) => entry.finding), ["title-long"]);
  });

  test("the plan gets one refresh per page, wrong prices first, joined to a search refresh of the same page", () => {
    const refreshes = auditRefreshes(audit);
    assert.deepEqual(refreshes.map((entry) => [entry.url, entry.findings.map((finding) => finding.id), entry.score]), [
      [`${S}/pricing`, ["price-differs"], 85],
      [`${S}/blog`, ["thin-pages"], 65],
      [`${S}/guides/vat`, ["thin-pages", "opening-preamble"], 65],
    ]);
    const planned = candidates({
      gaps: [],
      facts: [],
      search: [{ fingerprint: `page:${S}/blog`, kind: "slipping_page", title: `Refresh ${S}/blog: it is losing Google clicks`, rationale: "40 clicks then, 10 now.", score: 70, page: `${S}/blog`, evidence: { range: "", clicks: 10, impressions: 100, before: 40 } }],
      audit: refreshes,
    });
    assert.equal(planned.length, 3, "the blog page once, not twice");
    const blog = planned.find((piece) => piece.page === `${S}/blog`)!;
    assert.equal(blog.source, "search");
    assert.match(blog.reason, /40 clicks then, 10 now\. The site audit of 2026-12-01 found: Found thin-pages \(thin-pages detail\)\./);
    const guide = planned.find((piece) => piece.page === `${S}/guides/vat`)!;
    assert.deepEqual([guide.source, guide.kind, guide.fingerprint], ["audit", "refresh", `page:${S}/guides/vat`]);
    assert.equal(guide.title, "Refresh /guides/vat: too little on it to answer anything; it opens with a preamble, not the answer");
  });
});

/* ---------------------------------------------------------------
   The 28-day watch
   --------------------------------------------------------------- */

function searchFor(day: string, clicks: Record<string, number>): SearchAudit {
  const end = new Date(Date.parse(`${day}T00:00:00Z`) - 3 * 86_400_000);
  const start = new Date(end.getTime() - 27 * 86_400_000);
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  return {
    property: "sc-domain:acme.example",
    current: { start: iso(start), end: iso(end) },
    previous: { start: "", end: "" },
    inspections: [],
    losingPages: [],
    unclicked: [],
    pages: Object.entries(clicks).map(([pathname, count]) => ({ url: S + pathname, clicks: count, impressions: count * 20, position: 8, clicksBefore: 0, impressionsBefore: 0, queries: [] })),
  };
}

function writeAudit(dir: string, day: string, findings: { id: string; pages?: string[] }[], search: SearchAudit | null) {
  fs.mkdirSync(path.join(dir, "audit"), { recursive: true });
  const result = {
    format: 1,
    site: `${S}/`,
    startedAt: `${day}T08:00:00.000Z`,
    score: 70,
    counts: {},
    pages: [],
    search,
    findings: findings.map((finding) => ({ id: finding.id, severity: "high", scope: finding.pages ? "pages" : "site", title: `Found ${finding.id}.`, why: "", fix: "", pages: (finding.pages ?? []).map((url) => ({ url: S + url })) })),
  };
  fs.writeFileSync(path.join(dir, "audit", `${day}.json`), JSON.stringify(result));
}

describe("a fix marked done is followed in the search data for 28 days", () => {
  test("before the fix, after it landed, what moved; watching until the 28 days after are in", async () => {
    const dir = path.join(temp, "watch");
    initWorkspace(dir, { site: S });
    fs.appendFileSync(path.join(dir, "answerkit.yaml"), "\nkeywords:\n  research: false\n");
    // 1 October: two faults found, with the pages' visits in the 28 days before.
    writeAudit(dir, "2026-10-01", [{ id: "noindex-key-pages", pages: ["/pricing"] }, { id: "title-long", pages: ["/about"] }], searchFor("2026-10-01", { "/pricing": 40, "/about": 30, "/": 500 }));
    syncFixes(dir, new Date("2026-10-01T09:00:00Z"));
    const data = loadFixes(dir);
    for (const record of data.fixes) record.sentAt = "2026-10-02";
    fs.writeFileSync(path.join(dir, "fixes", "fixes.json"), JSON.stringify(data));
    // 15 October: both gone, so both done.
    writeAudit(dir, "2026-10-15", [], searchFor("2026-10-15", { "/pricing": 45, "/about": 30, "/": 510 }));
    syncFixes(dir, new Date("2026-10-15T09:00:00Z"));
    assert.deepEqual(loadFixes(dir).fixes.map((record) => [record.status, record.doneAt]), [["done", "2026-10-15"], ["done", "2026-10-15"]]);

    const waiting = fixWatches(dir);
    assert.deepEqual(waiting.map((watch) => [watch.state, watch.readyOn, watch.before?.clicks]), [["watching", "2026-11-14", 40], ["watching", "2026-11-14", 30]]);
    assert.match(watchLine(waiting[0]), /watching; the 28 days after it are in the search data from 2026-11-14/);

    // 20 November: its 28 days (from 21 October) are all after the fix.
    writeAudit(dir, "2026-11-20", [], searchFor("2026-11-20", { "/pricing": 160, "/about": 33, "/": 505 }));
    const watched = fixWatches(dir);
    const pricing = watched.find((watch) => watch.where === `${S}/pricing`)!;
    assert.deepEqual([pricing.state, pricing.before, pricing.after?.start, pricing.after?.clicks, pricing.change], ["done", { start: "2026-09-01", end: "2026-09-28", clicks: 40, impressions: 800 }, "2026-10-21", 160, { clicks: 120, impressions: 2400, clear: true }]);
    assert.equal(watchLine(pricing), "Found noindex-key-pages (https://acme.example/pricing), done by 2026-10-15: visits from Google 40 → 160 (+300%), shown 800 → 3,200 times (+300%) (2026-09-01 to 2026-09-28, then 2026-10-21 to 2026-11-17): more visits, beyond chance.");
    assert.match(watchLine(watched.find((watch) => watch.where === `${S}/about`)!), /30 → 33 \(\+10%\).*: no clear change in visits\./);

    const proof = await buildProof(dir, new Date("2026-11-21T09:00:00Z"));
    const markdown = proofMarkdown(proof);
    assert.match(markdown, /## Fixes and what moved\n\n- Found noindex-key-pages \(https:\/\/acme\.example\/pricing\), done by 2026-10-15: visits from Google 40 → 160/);
    assert.match(markdown, /not what the fix caused/);
  });

  test("a site-wide fix counts every page; a drop beyond chance is among what didn't work; no search data says so", async () => {
    const dir = path.join(temp, "site-wide");
    initWorkspace(dir, { site: S });
    fs.appendFileSync(path.join(dir, "answerkit.yaml"), "\nkeywords:\n  research: false\n");
    writeAudit(dir, "2026-10-01", [{ id: "sitemap-missing" }], searchFor("2026-10-01", { "/": 300, "/pricing": 100 }));
    syncFixes(dir, new Date("2026-10-01T09:00:00Z"));
    writeAudit(dir, "2026-10-08", [], searchFor("2026-10-08", { "/": 300, "/pricing": 100 }));
    syncFixes(dir, new Date("2026-10-08T09:00:00Z"));
    writeAudit(dir, "2026-11-10", [], searchFor("2026-11-10", { "/": 200, "/pricing": 90 }));
    const [watch] = fixWatches(dir);
    assert.deepEqual([watch.scope, watch.before?.clicks, watch.after?.clicks, watch.change?.clear], ["site", 400, 290, true]);
    const proof = await buildProof(dir, new Date("2026-11-11T09:00:00Z"));
    assert.ok(proof.didntWork.some((line) => /After "Found sitemap-missing" was fixed \(the whole site\), its visits from Google fell from 400 to 290 in the 28 days after; the fix may not be the cause\./.test(line)), proof.didntWork.join("\n"));

    const quiet = path.join(temp, "quiet");
    initWorkspace(quiet, { site: S });
    writeAudit(quiet, "2026-10-01", [{ id: "sitemap-missing" }], null);
    syncFixes(quiet, new Date("2026-10-01T09:00:00Z"));
    writeAudit(quiet, "2026-10-08", [], null);
    syncFixes(quiet, new Date("2026-10-08T09:00:00Z"));
    assert.match(watchLine(fixWatches(quiet)[0]), /no search data from before it was made/);
  });

  test("a change counts only beyond chance", () => {
    assert.equal(clearChange(40, 160), true);
    assert.equal(clearChange(30, 33), false);
    assert.equal(clearChange(1, 4), false, "too few to say");
  });
});
