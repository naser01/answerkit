import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, test } from "node:test";
import { changedFacts, factMarkers, gapsFromReport, searchOpportunities } from "../src/planning/gaps.ts";
import { makePlan, pagesStating, planMarkdown, updatePiece } from "../src/planning/make.ts";
import { formatFor, refreshPlan, schedule, weekOf, type Pace, type Piece, type PlanInputs } from "../src/planning/plan.ts";
import { buildResearch, crawledPages, keywords, linkTargets, overlappingPages, sitePages, type OwnPage } from "../src/planning/research.ts";
import type { CrawledPage, CrawlResult } from "../src/audit/crawl.ts";
import { readPage } from "../src/audit/page.ts";
import { saveCrawl } from "../src/audit/store.ts";
import type { Fetcher } from "../src/site.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { buildReport } from "../src/tracking/report.ts";
import type { SearchConsoleData } from "../src/tracking/search-console.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { parseFacts, parseSettings } from "../src/workspace/formats.ts";

const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-plan-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

async function parityReport() {
  const store = new FileCheckStore(path.join(FIXTURES, "portal-parity"));
  const run = (await store.loadCheck("2026-11-30"))!;
  return buildReport(run, await store.records("2026-11-30"));
}

describe("gaps rank the same as the Growth Avenue portal", () => {
  test("the same report gives the same gaps, scores and evidence", async () => {
    const gaps = gapsFromReport(await parityReport());
    const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, "portal-parity", "expected-gaps.json"), "utf8")).gaps;
    const comparable = JSON.parse(JSON.stringify(gaps.map((gap) => ({ ...gap, evidence: { ...gap.evidence, runId: undefined } }))));
    assert.deepStrictEqual(comparable, expected);
    assert.equal(gaps[0].evidence.runId, "2026-11-30");
  });
});

describe("other sources of work", () => {
  const search = (queries: [string, number, number][], pages: [string, number][], end: string): SearchConsoleData => ({
    property: "sc-domain:shop.test",
    fetchedAt: `${end}T00:00:00.000Z`,
    range: { start: "x", end },
    totals: { clicks: 0, impressions: 0, ctr: 0, position: 0 },
    queries: queries.map(([key, impressions, position]) => ({ key, clicks: 1, impressions, ctr: 0.01, position })),
    pages: pages.map(([key, clicks]) => ({ key, clicks, impressions: 100, ctr: 0.1, position: 5 })),
  });

  test("searches just off Google's first page, and pages losing clicks", () => {
    const now = search([["shop analytics", 400, 11.2], ["ranked already", 900, 3], ["too far", 500, 35], ["too few", 20, 12]], [["https://shop.test/a", 4]], "2026-11-29");
    const before = search([], [["https://shop.test/a", 30], ["https://shop.test/b", 8]], "2026-11-22");
    const found = searchOpportunities(now, before);
    assert.deepEqual(
      found.map((item) => item.fingerprint),
      ["query:shop analytics", "page:https://shop.test/a"],
    );
    assert.equal(found[0].score, 55);
    assert.match(found[1].rationale, /30 clicks in the 28 days to 2026-11-22, 4 in the 28 days to 2026-11-29/);
    assert.deepEqual(searchOpportunities(null, before), []);
  });

  test("facts that changed, and the pages that still state the old ones", () => {
    assert.deepEqual(factMarkers("Plans start at $49 a month; 120 customers since 2019."), ["$49", "120 customers", "2019"]);
    const changes = changedFacts(
      [
        { section: "Prices", text: "Plans start at $49 a month." },
        { section: "Proof", text: "Trusted by 120 customers." },
        { section: "About", text: "We are friendly." },
      ],
      [
        { section: "Prices", text: "Plans start at $59 a month." },
        { section: "Proof", text: "Trusted by 120 customers." },
      ],
    );
    assert.deepEqual(changes, [{ before: "Plans start at $49 a month.", after: "Plans start at $59 a month.", markers: ["$49"] }]);
    const pages: OwnPage[] = [
      { url: "https://shop.test/pricing", title: "Pricing", headings: [], text: "Starter: $49 a month.", file: "" },
      { url: "https://shop.test/about", title: "About", headings: [], text: "We started in 2019.", file: "" },
    ];
    assert.deepEqual(pagesStating(changes[0].markers, pages), [{ url: "https://shop.test/pricing", marker: "$49" }]);
  });

  test("a format for each kind of question", () => {
    assert.equal(formatFor("alternatives", ""), "Alternatives page");
    assert.equal(formatFor("comparison", ""), "Comparison page");
    assert.equal(formatFor("pricing", ""), "Pricing explainer");
    assert.equal(formatFor("recommendation", ""), '"Best for" guide');
    assert.equal(formatFor("problem", ""), "How-to guide");
    assert.equal(formatFor(null, "Acme vs Bolt: which is better?"), "Comparison page");
    assert.equal(formatFor(null, "What is bookkeeping?"), "Answer page");
  });
});

/* ---------- The queue and the calendar ---------- */

const PACE: Pace = { perWeek: 2, days: ["monday", "thursday"] };
// Wednesday 2 December 2026, at noon local time.
const WEDNESDAY = new Date(2026, 11, 2, 12);

function gap(id: string, score: number, kind: "new_article" | "get_listed" = "new_article") {
  return {
    kind,
    fingerprint: kind === "new_article" ? `question:${id}` : `site:${id}`,
    questionId: kind === "new_article" ? id : null,
    title: kind === "new_article" ? `Question ${id}?` : `Get featured on ${id}`,
    rationale: `Reason ${id}.`,
    score,
    evidence: { runId: "c", runAt: "2026-12-01T00:00:00.000Z", brand: "Acme", intent: "pricing", competitors: [], pages: [] },
  };
}
const inputs = (gaps: ReturnType<typeof gap>[]): PlanInputs => ({ gaps, search: [], facts: [] });

describe("the content plan", () => {
  test("ranked pieces, dated at the owner's pace: two a week, one a day, placements in their own lane", () => {
    const { plan, added } = refreshPlan(null, inputs([gap("a", 90), gap("b", 80), gap("c", 70), gap("d", 60), gap("x.test", 95, "get_listed"), gap("y.test", 85, "get_listed")]), {
      pace: PACE,
      check: "c",
      facts: [],
      now: WEDNESDAY,
    });
    assert.equal(added.length, 6);
    const date = (title: string) => plan.pieces.find((piece) => piece.title === title)!.date;
    // Thursday this week has room for one; next week Monday and Thursday.
    assert.equal(date("Question a?"), "2026-12-03");
    assert.equal(date("Question b?"), "2026-12-07");
    assert.equal(date("Question c?"), "2026-12-10");
    assert.equal(date("Question d?"), "2026-12-14");
    assert.equal(date("Get featured on x.test"), "2026-12-03");
    assert.equal(date("Get featured on y.test"), "2026-12-07");
    const piece = plan.pieces.find((item) => item.title === "Question a?")!;
    assert.equal(piece.kind, "new_page");
    assert.equal(piece.format, "Pricing explainer");
    assert.deepEqual(piece.targetQuestions, [{ id: "a", text: "Question a?" }]);
    assert.equal(piece.id, "question-a");
    assert.equal(plan.pieces.find((item) => item.title === "Get featured on x.test")!.format, "Placement brief");
  });

  test("refreshing keeps the owner's decisions, updates the rest and withdraws what's no longer a gap", () => {
    const first = refreshPlan(null, inputs([gap("a", 90), gap("b", 80), gap("c", 70), gap("d", 60)]), { pace: PACE, check: "c1", facts: [], now: WEDNESDAY }).plan;
    const mark = (id: string, change: Partial<Piece>) => ({ ...first, pieces: first.pieces.map((piece) => (piece.id === id ? { ...piece, ...change } : piece)) });
    let edited = mark("question-b", { status: "writing" });
    edited = { ...edited, pieces: edited.pieces.map((piece) => (piece.id === "question-c" ? { ...piece, status: "dismissed" as const } : piece.id === "question-d" ? { ...piece, date: "2026-12-31", pinned: true } : piece)) };
    // The next check: a is still a gap (lower score), b, c and d no longer are, e is new.
    const second = refreshPlan(edited, inputs([gap("a", 50), gap("e", 99)]), { pace: PACE, check: "c2", facts: [], now: WEDNESDAY });
    assert.deepEqual(second.added.map((piece) => piece.id), ["question-e"]);
    assert.deepEqual(second.updated.map((piece) => [piece.id, piece.score]), [["question-a", 50]]);
    assert.deepEqual(second.kept.map((piece) => piece.id).sort(), ["question-b", "question-c", "question-d"]);
    assert.deepEqual(second.withdrawn, []);
    const third = refreshPlan(second.plan, inputs([gap("e", 99)]), { pace: PACE, check: "c3", facts: [], now: WEDNESDAY });
    assert.deepEqual(third.withdrawn.map((piece) => piece.id), ["question-a"]);
    const byId = new Map(third.plan.pieces.map((piece) => [piece.id, piece]));
    assert.equal(byId.get("question-b")!.status, "writing");
    assert.equal(byId.get("question-c")!.status, "dismissed");
    assert.equal(byId.get("question-c")!.date, first.pieces.find((piece) => piece.id === "question-c")!.date, "a dismissed piece isn't re-dated");
    assert.equal(byId.get("question-d")!.date, "2026-12-31");
    assert.equal(third.plan.basedOn.check, "c3");
  });

  test("pieces in progress and pinned dates use up their week's room", () => {
    const base = refreshPlan(null, inputs([gap("a", 90), gap("b", 80), gap("c", 70)]), { pace: PACE, check: "c", facts: [], now: WEDNESDAY }).plan.pieces;
    const pinned = base.map((piece) => (piece.id === "question-c" ? { ...piece, date: "2026-12-07", pinned: true } : piece.id === "question-b" ? { ...piece, status: "review" as const, date: "2026-12-10" } : piece));
    const dated = schedule(pinned, PACE, WEDNESDAY);
    // Next week is full (c pinned on Monday, b in review on Thursday): a goes this Thursday.
    assert.equal(dated.find((piece) => piece.id === "question-a")!.date, "2026-12-03");
    const crowded = schedule([...pinned, ...refreshPlan(null, inputs([gap("z", 100)]), { pace: PACE, check: "c", facts: [], now: WEDNESDAY }).plan.pieces], PACE, WEDNESDAY);
    assert.equal(crowded.find((piece) => piece.id === "question-z")!.date, "2026-12-03");
    assert.equal(crowded.find((piece) => piece.id === "question-a")!.date, "2026-12-14");
    assert.equal(weekOf("2026-12-06"), "2026-11-30");
    assert.equal(weekOf("2026-12-07"), "2026-12-07");
  });

  test("the pace comes from answerkit.yaml", () => {
    const parsed = parseSettings("format: 1\nassistants: [openai-luna-web]\ncontent:\n  per_week: 3\n  days: [Tuesday, friday]\n");
    assert.deepEqual(parsed.value.content, { perWeek: 3, days: ["tuesday", "friday"] });
    const bad = parseSettings("format: 1\nassistants: [openai-luna-web]\ncontent:\n  days: [someday]\n");
    assert.match(bad.issues[0].message, /"someday", which isn't a day of the week/);
    assert.deepEqual(parseSettings("format: 1\nassistants: [openai-luna-web]\n").value.content, { perWeek: 2, days: ["monday", "thursday"] });
  });
});

/* ---------- The whole flow in a workspace ---------- */

describe("the crawl on file, read by planning", () => {
  const workspace = path.join(temp, "crawled");
  initWorkspace(workspace, { site: "https://acme.example" });
  // One page learned in full; the rest only from the audit's crawl.
  const site = path.join(workspace, "sources", "site");
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(path.join(site, "index.json"), JSON.stringify({ site: "https://acme.example/", pages: [{ file: "01-pricing.md", url: "https://acme.example/pricing", kind: "pricing", title: "Analytics pricing for online shops" }] }));
  fs.writeFileSync(path.join(site, "01-pricing.md"), "# Analytics pricing for online shops\n\n## Headings\n\n- Plans\n\n## Text\n\nStarter is $49 a month for small online shops.\n");
  const S = "https://acme.example";
  const crawled = (pathname: string, body: string, extra: Partial<CrawledPage> = {}): CrawledPage => ({
    url: S + pathname,
    finalUrl: S + pathname,
    status: 200,
    redirects: [],
    contentType: "text/html",
    facts: readPage(`<!doctype html><html><head>${body}</head></html>`, S + pathname),
    depth: pathname === "/" ? 0 : 1,
    inSitemap: true,
    ...extra,
  });
  const pages = [
    crawled("/", "<title>Acme Analytics</title><body><main><h1>Analytics for online shops</h1><p>Shop analytics without the setup.</p></main></body>"),
    crawled("/pricing", "<title>Pricing</title><body><main><h1>Pricing</h1></main></body>"),
    crawled("/services", '<title>Our services</title><meta name="description" content="Setup and monthly reports."><body><main><h1>Our services</h1><p>We set it up and send reports.</p></main></body>'),
    crawled("/blog/shop-analytics", '<title>Analytics for a small online shop: a guide</title><body><main><h1>Analytics for a small online shop</h1><h2>Which tools suit a shop?</h2><p>Start with what you sell.</p></main></body>'),
    crawled("/blog/old-guide", '<title>Online shop analytics tools (old)</title><meta name="robots" content="noindex"><body><main><h1>Old guide</h1></main></body>'),
    crawled("/blog/copy", `<title>Analytics tools for online shops</title><link rel="canonical" href="${S}/blog/shop-analytics"><body><main><h1>Copy</h1></main></body>`),
    { ...crawled("/gone", "<title>x</title>"), status: 404, facts: undefined },
  ];
  const crawl = { site: `${S}/`, local: false, startedAt: "2026-12-01T09:00:00.000Z", robots: { state: "missing", status: 404 }, sitemaps: [], sitemapPages: [], pages, linkedFrom: {}, notFetched: 0, probes: { browser: { token: "browser", status: 200, challenge: false, words: 10 }, crawlers: [] }, httpRedirect: null } as CrawlResult;
  saveCrawl(workspace, crawl, new Date("2026-12-01T09:00:00Z"));

  test("every page search engines may index, from the latest crawl", () => {
    const found = crawledPages(workspace);
    assert.deepEqual(
      found.map((page) => page.url),
      [`${S}/`, `${S}/pricing`, `${S}/services`, `${S}/blog/shop-analytics`],
      "not the noindex page, the copy pointing elsewhere or the broken page",
    );
    assert.ok(found.every((page) => page.fromCrawl && page.file === "crawl/2026-12-01.jsonl"));
    assert.deepEqual(found.map((page) => page.kind), ["home", "pricing", "offer", "blog"]);
    assert.match(found[2].text, /Setup and monthly reports\./);
    assert.deepEqual(found[3].headings, ["Analytics for a small online shop", "Which tools suit a shop?"]);
  });

  test("the pages learned in full come first, the crawl adds the rest once", () => {
    const all = sitePages(workspace);
    assert.deepEqual(
      all.map((page) => [page.url, page.file]),
      [
        [`${S}/pricing`, "sources/site/01-pricing.md"],
        [`${S}/`, "crawl/2026-12-01.jsonl"],
        [`${S}/services`, "crawl/2026-12-01.jsonl"],
        [`${S}/blog/shop-analytics`, "crawl/2026-12-01.jsonl"],
      ],
    );
    // A workspace with neither: nothing, without an error.
    const bare = path.join(temp, "bare");
    initWorkspace(bare, { site: "https://bare.example" });
    assert.deepEqual(sitePages(bare), []);
  });

  test("pages to link to: those on the topic first, then the pricing and services pages, never the home page", () => {
    const targets = linkTargets(keywords("Which analytics tools suit a small online shop?"), sitePages(workspace));
    assert.equal(targets[0].page.url, `${S}/blog/shop-analytics`);
    assert.ok(targets.some((item) => item.page.url === `${S}/pricing` && item.shared.length));
    assert.deepEqual(targets.find((item) => item.page.url === `${S}/services`)?.shared, [], "the services page is added as a next step, not for its words");
    assert.ok(!targets.some((item) => item.page.kind === "home"));
    assert.deepEqual(linkTargets(keywords("How do I hire a plumber?"), sitePages(workspace)).map((item) => item.page.url), [`${S}/pricing`, `${S}/services`], "off-topic: only the next steps");
  });

  test("the research pack lists the site's own pages from the crawl, and the pages to link to", async () => {
    const piece: Piece = { id: "shop-analytics-tools", fingerprint: "question:q1", kind: "new_page", source: "ai-gap", title: "Which analytics tools suit a small online shop?", targetQuestions: [{ id: null, text: "Which analytics tools suit a small online shop?" }], format: "guide", reason: "Not named.", score: 1, intent: null, page: null, evidence: {}, status: "planned", date: "2026-12-07", pinned: false, addedAt: "2026-12-01", updatedAt: "2026-12-01", research: null };
    const result = await buildResearch({ workspace, piece, brand: { name: "Acme Analytics", aliases: [] }, report: null, facts: [], pages: sitePages(workspace), fetcher: async () => { throw new Error("offline"); }, now: WEDNESDAY });
    const pack = fs.readFileSync(path.join(workspace, result.file), "utf8");
    assert.match(pack, /## Your own pages on this topic\n\n- Analytics for a small online shop: a guide: https:\/\/acme\.example\/blog\/shop-analytics/);
    assert.match(pack, /## Pages to link to\n\n- Analytics for a small online shop: a guide: https:\/\/acme\.example\/blog\/shop-analytics \(shares [^)]+\)/);
    assert.match(pack, /- Our services: https:\/\/acme\.example\/services \(your services page\)/);
    assert.doesNotMatch(pack.split("## Pages to link to")[1].split("\n## ")[0], /acme\.example\/ /, "not the home page");
    // A refresh changes a page already there: no list of pages to link to.
    const refresh = await buildResearch({ workspace, piece: { ...piece, id: "refresh-guide", kind: "refresh", page: `${S}/blog/shop-analytics` }, brand: { name: "Acme Analytics", aliases: [] }, report: null, facts: [], pages: sitePages(workspace), fetcher: async () => { throw new Error("offline"); }, now: WEDNESDAY });
    assert.doesNotMatch(fs.readFileSync(path.join(workspace, refresh.file), "utf8"), /## Pages to link to/);
    // Nothing known about the site: the pack says how to get it.
    const empty = await buildResearch({ workspace, piece: { ...piece, id: "no-pages" }, brand: { name: "Acme Analytics", aliases: [] }, report: null, facts: [], pages: [], fetcher: async () => { throw new Error("offline"); }, now: WEDNESDAY });
    assert.match(fs.readFileSync(path.join(workspace, empty.file), "utf8"), /None read yet\. Run `npx answerkit audit`/);
  });
});

describe("plan and research in a workspace", async () => {
  const workspace = path.join(temp, "acme");
  initWorkspace(workspace, { site: "https://acme.example" });
  fs.writeFileSync(path.join(workspace, "profile.yaml"), fs.readFileSync(path.join(workspace, "profile.yaml"), "utf8").replace(/^name: ""$/m, 'name: "Acme Analytics"'));
  fs.writeFileSync(
    path.join(workspace, "facts.md"),
    "# Facts\n\n## Prices\n\n- Plans for online shops start at $49 a month [source: pricing page]\n- Analytics for shops with up to 10,000 visits [to confirm]\n\n## Never claim\n\n- That we are the cheapest\n",
  );
  fs.cpSync(path.join(FIXTURES, "portal-parity", "checks"), path.join(workspace, "checks"), { recursive: true });
  // A page learned from the site.
  const site = path.join(workspace, "sources", "site");
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(
    path.join(site, "index.json"),
    JSON.stringify({ site: "https://acme.example/", pages: [{ file: "01-pricing.md", url: "https://acme.example/pricing", kind: "pricing", title: "Analytics pricing for online shops" }] }),
  );
  fs.writeFileSync(path.join(site, "01-pricing.md"), "# Analytics pricing for online shops\n\n## Headings\n\n- Plans for small online shops\n\n## Text\n\nStarter is $49 a month for small online shops.\n");
  const evidence = path.join(workspace, "sources", "evidence");
  fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(path.join(evidence, "2026-11-01-call.md"), "# Call\n\nJane Customer said analytics for her small online shop was too expensive.\n");

  const made = await makePlan(workspace, { now: WEDNESDAY });

  test("the plan holds the check's gaps, dated, with evidence", () => {
    assert.equal(made.plan.basedOn.check, "2026-11-30");
    assert.equal(made.plan.pieces.length, 6);
    assert.ok(made.plan.pieces.every((piece) => piece.date && piece.reason && piece.evidence));
    const markdown = fs.readFileSync(path.join(workspace, "plan.md"), "utf8");
    assert.match(markdown, /# Content plan: Acme Analytics/);
    assert.match(markdown, /Pace: 2 pieces of writing a week, on Monday and Thursday; placement briefs one a week/);
    assert.match(markdown, /### Week of 30 November 2026/);
    assert.match(markdown, /\| 1 \| .* \| New page \|/);
  });

  test("a research pack: answers, cited pages, own pages, facts, evidence paths only", async () => {
    const piece = made.plan.pieces.find((item) => item.kind === "new_page")!;
    const requested: string[] = [];
    const fetcher: Fetcher = async (url) => {
      requested.push(url);
      if (url.includes("review-site")) throw new Error("The site answered 403");
      return { url, html: `<html><head><title>Page ${url}</title></head><body><main><h1>Top analytics tools</h1><h2>Bolt Metrics</h2><p>Bolt Metrics is popular with online shops. ${"words ".repeat(200)}</p></main></body></html>` };
    };
    const report = await parityReport();
    const loaded = parseFacts(fs.readFileSync(path.join(workspace, "facts.md"), "utf8")).value;
    const { learnedPages } = await import("../src/planning/research.ts");
    const result = await buildResearch({ workspace, piece, brand: { name: "Acme Analytics", aliases: ["Acme"] }, report, facts: loaded, pages: learnedPages(workspace), fetcher, now: WEDNESDAY });
    const pack = fs.readFileSync(path.join(workspace, result.file), "utf8");
    assert.equal(result.file, `content/${piece.id}/research.md`);
    assert.match(pack, new RegExp(`# Research: ${piece.title.replace(/[?.]/g, "\\$&")}`));
    assert.match(pack, /## What AI answers today/);
    assert.match(pack, /\*\*(ChatGPT|Perplexity|Gemini) \(API\), answer 1\*\*/);
    assert.match(pack, /## Pages AI cites/);
    assert.match(pack, /Couldn't be read: The site answered 403/);
    assert.match(pack, /names Bolt Metrics/);
    assert.match(pack, /Saved copy: sources\/research\//);
    assert.match(pack, /- Plans for online shops start at \$49 a month \[source: pricing page\]/);
    assert.match(pack, /Never claim:\n\n- That we are the cheapest/);
    assert.match(pack, /sources\/evidence\/2026-11-01-call\.md/);
    assert.doesNotMatch(pack, /Jane Customer/, "evidence stays private");
    assert.ok(requested.length >= 1);

    // Gathering again keeps the agent's notes and reuses the copies fetched this week.
    const url = pack.match(/^- (https?:\/\/\S+) \(cited[^\n]*\n(?:- (?!What it covers)[^\n]*\n)*- What it covers and misses: _to write_/m)![1];
    const withNotes = pack.replace(/(- What it covers and misses: )_to write_/, "$1Lists tools, no prices.").replace("_To write: see the answerkit-plan skill._", "1. Open with the answer.");
    fs.writeFileSync(path.join(workspace, result.file), withNotes);
    const before = requested.length;
    await buildResearch({ workspace, piece, brand: { name: "Acme Analytics", aliases: [] }, report, facts: loaded, pages: [], fetcher, now: WEDNESDAY });
    const again = fs.readFileSync(path.join(workspace, result.file), "utf8");
    assert.match(again, new RegExp(`- ${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^\\n]*\\n(- [^\\n]*\\n)*- What it covers and misses: Lists tools, no prices\\.`));
    assert.match(again, /## Outline and what the page must do\n\n1\. Open with the answer\./);
    assert.equal(requested.length - before, requested.filter((item) => item.includes("review-site")).length / 2, "only pages that failed are fetched again");
  });

  test("own pages on the topic are found", () => {
    const pages: OwnPage[] = [{ url: "https://acme.example/pricing", title: "Analytics pricing for online shops", headings: ["Plans"], text: "Starter for small online shops.", file: "" }];
    assert.deepEqual(keywords("Which analytics tools suit a small online shop?"), ["analytic", "tool", "suit", "online", "shop"]);
    assert.equal(overlappingPages(keywords("Which analytics tools suit a small online shop?"), pages)[0].page.url, "https://acme.example/pricing");
    assert.deepEqual(overlappingPages(keywords("How do I hire a plumber?"), pages), []);
  });

  test("changing a piece: dismiss, pin a date, let the calendar place it again", () => {
    const piece = made.plan.pieces[0];
    const dismissed = updatePiece(workspace, piece.id, { status: "dismissed" }, WEDNESDAY)!;
    assert.equal(dismissed.piece!.status, "dismissed");
    const pinned = updatePiece(workspace, made.plan.pieces[1].id, { date: "2027-01-15" }, WEDNESDAY)!;
    assert.deepEqual([pinned.piece!.date, pinned.piece!.pinned], ["2027-01-15", true]);
    const unpinned = updatePiece(workspace, made.plan.pieces[1].id, { date: null }, WEDNESDAY)!;
    assert.equal(unpinned.piece!.pinned, false);
    assert.ok(unpinned.piece!.date && unpinned.piece!.date < "2027-01-15");
    assert.equal(updatePiece(workspace, "no-such-piece", { status: "writing" }, WEDNESDAY)!.piece, null);
    assert.match(planMarkdown(unpinned.plan, "Acme"), /## Done or dismissed\n\n- dismissed: /);
  });
});
