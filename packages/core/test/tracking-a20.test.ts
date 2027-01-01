// Tracking that reads the whole answer (A20): tone, the points made, the kinds
// of sites and pages, gaps, the searches' states, proposed wrong statements,
// competitors to track, reading past answers again, the market, topics.
// Every count below was worked out by hand from the planted answers first.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import { ask as askOpenAI } from "../src/providers/openai.ts";
import { ask as askOpenRouter, takesMarket } from "../src/providers/openrouter.ts";
import { NO_AI_OVERVIEW } from "../src/providers/dataforseo.ts";
import { userLocation } from "../src/providers/types.ts";
import { marketTaken, SURFACES } from "../src/surfaces.ts";
import { citedFile, loadCited, namesOn, pagesToRead, pruneCited, readCitedPages, type CitedPageRecord } from "../src/tracking/cited-pages.ts";
import { claimedNumbers, claimedPrices, claimedProducts, claimsOf, indexFacts, statementYaml } from "../src/tracking/claims.ts";
import { answerRows, buildDashboard, looksAlike, type DashboardCheck, type DashboardInput } from "../src/tracking/dashboard.ts";
import { dashboardHtml } from "../src/tracking/dashboard-html.ts";
import { loadTracking, parseTracking, rejectAlias, rejectCompetitor, rejectStatement, setKind, TRACKING_FILE } from "../src/tracking/decisions.ts";
import { dashboardCsv } from "../src/tracking/exports.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { kindReader, moveFor, pageKindOf, placeable } from "../src/tracking/kinds.ts";
import { nameKey, READING, type Point, type Tone, type TrackedBrand } from "../src/tracking/mentions.ts";
import { reportMarkdown } from "../src/tracking/render.ts";
import { quoteReparse, reparse, reparseJobs } from "../src/tracking/reparse.ts";
import { createRun, processCheck, type Asker, type Extractor } from "../src/tracking/run.ts";
import { searchJoiner } from "../src/tracking/search-states.ts";
import type { SearchConsoleData } from "../src/tracking/search-console.ts";
import { recordsByJob, type AnswerRecord, type CheckRun, type ExtractionRecord, type MentionRecord } from "../src/tracking/store.ts";
import { loadView } from "../src/tracking/view.ts";
import { parseQuestions, parseSettings, type Fact } from "../src/workspace/formats.ts";
import { placementsFromGaps, searchesForPlan, withPlacements, type Gap } from "../src/planning/gaps.ts";
import { makePlan } from "../src/planning/make.ts";
import { refreshPlan } from "../src/planning/plan.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-a20-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
let counter = 0;
const freshDir = () => fs.mkdtempSync(path.join(temp, `ws${++counter}-`));

const S1 = "openai-luna-web"; // ChatGPT
const S2 = "or-perplexity-sonar"; // Perplexity
const BRANDS: TrackedBrand[] = [
  { name: "Acme", aliases: [], domains: ["acme.example"], role: "self" },
  { name: "Bolt", aliases: [], domains: ["bolt.example"], role: "competitor" },
  { name: "Crate", aliases: [], domains: [], role: "competitor" },
];
const Q = {
  q1: { id: "q-1", text: "Which quote tool should I use?", intent: "recommendation", language: "en", topic: "choosing", tags: ["shortlist"] },
  // Names you: counted apart.
  q2: { id: "q-2", text: "Is Acme any good?", intent: "evaluation", language: "en", topic: "choosing" },
  q3: { id: "q-3", text: "Best quote tool for small teams?", intent: "recommendation", language: "en", topic: "teams" },
  q4: { id: "q-4", text: "How much does a quote tool cost?", intent: "pricing", language: "en", topic: "pricing", tags: ["shortlist", "price"] },
};

const LIST = "https://listly.example/best-quote-tools";
const THREAD = "https://www.reddit.com/r/smallbusiness/comments/abc123/which_quote_tool/";
const RIVAL_BLOG = "https://bolt.example/blog/best-quote-tools-for-teams";
const PRICE_PAGE = "https://pricecheck.example/acme-review";
const G2 = "https://www.g2.com/products/acme/reviews";
const APP = "https://apps.apple.com/us/app/bolt-quotes/id123";
const OWN_PRICING = "https://acme.example/pricing";

type Said = [name: string, recommended: boolean, tone?: Tone | null, points?: Point[], kind?: MentionRecord["kind"]];
type Spec = {
  q: keyof typeof Q;
  s: string;
  named: boolean;
  mentions: Said[];
  text: string;
  cites?: (string | [string, string])[];
  searches?: string[];
  reading?: number;
};

const TRUE_PRICE: Point = { point: "plans start at $49 a month", theme: "price", tone: "neutral", quote: "Acme plans start at $49 a month" };
const EASY: Point = { point: "easy to set up", theme: "ease", tone: "favourable", quote: "Acme is easy to set up" };
const FALSE_PRICE: Point = { point: "costs $99 a month", theme: "price", tone: "unfavourable", quote: "Acme costs $99 a month" };
// The answers' words are data: planted markup must come out as text.
const PLANTED = 'makes "quotes" <b>fast</b> & <script>alert(1)</script>';
const FAST: Point = { point: PLANTED, theme: "features", tone: "favourable", quote: `Bolt ${PLANTED}` };

// One check of seven answers. Acme is named in A1, A4, A5 and A6 (and in the branded A7).
const SPECS: Spec[] = [
  // A1: true price, favourable; cites the list and your pricing page; its search is "cited".
  {
    q: "q1",
    s: S1,
    named: true,
    mentions: [["Acme", true, "favourable", [TRUE_PRICE, EASY]], ["Bolt", true, "neutral"]],
    text: "Acme plans start at $49 a month. Acme is easy to set up. Bolt also works.",
    cites: [[LIST, "Best quote tools for 2026"], OWN_PRICING],
    searches: ["best quote tool"],
  },
  // A2: not you; Bolt favourable with a planted quote, Crate neutral, Dynamo untracked.
  {
    q: "q1",
    s: S2,
    named: false,
    mentions: [["Bolt", true, "favourable", [FAST]], ["Crate", true, "neutral"], ["Dynamo", true, null]],
    text: "Bolt makes quotes fast. Crate is fine. Dynamo is new.",
    cites: [[LIST, "Best quote tools for 2026"], THREAD],
    searches: ["quote tool pricing"],
  },
  // A3: not you; Bolt mixed, Crate unfavourable, Dynamo again (recommended twice now).
  {
    q: "q3",
    s: S1,
    named: false,
    mentions: [["Bolt", true, "mixed"], ["Crate", true, "unfavourable"], ["Dynamo", true, null]],
    text: "Bolt, Crate or Dynamo.",
    cites: [[LIST, "Best quote tools for 2026"], RIVAL_BLOG],
    searches: ["quote software for small teams", "free invoice generator"],
  },
  // A4: the false price, unfavourable; it came from the price page; Ezra recommended once.
  {
    q: "q4",
    s: S1,
    named: true,
    mentions: [["Acme", true, "unfavourable", [FALSE_PRICE, { ...EASY, quote: "it is still easy to set up" }]], ["Bolt", true], ["Ezra", true, null]],
    text: "Acme costs $99 a month, but it is still easy to set up. Bolt is cheaper. Ezra too.",
    cites: [[LIST, "Best quote tools for 2026"], PRICE_PAGE],
    searches: ["quote software for small teams"],
  },
  // A5: neutral; a review site that refuses to be read.
  {
    q: "q3",
    s: S2,
    named: true,
    mentions: [["Acme", true, "neutral"], ["Crate", true]],
    text: "Acme or Crate.",
    cites: [G2],
    searches: ["free invoice generator"],
  },
  // A6: mixed; another spelling of Dynamo, and one of Crate's.
  {
    q: "q4",
    s: S2,
    named: true,
    mentions: [["Acme", true, "mixed"], ["Bolt", true], ["Dynamo App", false, null], ["Crate App", false, null]],
    text: "Acme has good and bad sides. Bolt too. Dynamo App and Crate App exist.",
    cites: [APP],
  },
  // A7: branded, favourable: counted apart, so not in the sentiment.
  { q: "q2", s: S1, named: true, mentions: [["Acme", true, "favourable"]], text: "Acme is good." },
];

function makeCheck(id: string, createdAt: string, specs: Spec[], options: { brands?: TrackedBrand[]; topics?: boolean } = {}): DashboardCheck {
  const brands = options.brands ?? BRANDS;
  const questions = Object.values(Q).map((question) => (options.topics === false ? { id: question.id, text: question.text, intent: question.intent, language: question.language } : question));
  const run: CheckRun = { format: 1, id, label: id, createdAt, finishedAt: createdAt, status: "done", notes: null, extractModel: "gpt-5.6-luna", brands, questions, plan: [] };
  const answers: AnswerRecord[] = [];
  const extractions: ExtractionRecord[] = [];
  specs.forEach((spec, index) => {
    const question = Q[spec.q];
    const job = `${spec.s}/${question.id}/${index + 1}`;
    answers.push({
      call: `a-${id}-${index}`,
      job,
      question: question.id,
      surface: spec.s,
      attempt: index + 1,
      at: createdAt,
      model: spec.s === S1 ? "gpt-5.6-luna" : "perplexity/sonar",
      text: spec.text,
      citations: (spec.cites ?? []).map((cite) => {
        const [url, title] = typeof cite === "string" ? [cite, null] : cite;
        return { url, domain: new URL(url).hostname, title };
      }),
      usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      searchCalls: 0,
      costUsd: 0.01,
      costSource: "estimate",
      latencyMs: 1,
      ...(spec.searches ? { raw: { provider: "openai", searches: [{ queries: spec.searches, sources: [] }] } } : {}),
    });
    const mentions: MentionRecord[] = spec.mentions.map(([name, recommended, tone, points, kind]) => {
      const brand = brands.find((item) => nameKey(item.name) === nameKey(name));
      return {
        name,
        key: nameKey(name),
        kind: kind ?? "software",
        recommended,
        brand: brand?.name ?? null,
        role: brand?.role ?? null,
        snippet: "",
        ...(brand && tone !== undefined ? { tone, points: points ?? [] } : {}),
      };
    });
    extractions.push({ call: `x-${id}-${index}`, job, at: createdAt, model: "gpt-5.6-luna", costUsd: 0.001, reading: spec.reading ?? READING, named: spec.named, position: null, mentions });
  });
  return { run, records: { calls: [], answers, extractions, failures: [], damaged: 0 }, statements: null };
}

const NOW = new Date("2026-12-01T10:00:00.000Z");
const check = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", SPECS);

const page = (url: string, text: string, status: CitedPageRecord["status"] = "read"): CitedPageRecord => ({
  url,
  finalUrl: status === "read" ? url : null,
  fetchedAt: "2026-12-01T09:30:00.000Z",
  status,
  error: status === "read" ? null : "HTTP 403",
  title: null,
  text: status === "read" ? text : "",
});
// What the cited pages say, as read: the list and the thread name Bolt and Crate, not you.
const CITED = new Map<string, CitedPageRecord>([
  [LIST, page(LIST, "Best quote tools for 2026. 1. Bolt: quick quotes. 2. Crate: cheap.")],
  [THREAD, page(THREAD, "Which quote tool? I use Bolt and like it.")],
  [RIVAL_BLOG, page(RIVAL_BLOG, "The best quote tools for teams: Bolt first, then Crate.")],
  [PRICE_PAGE, page(PRICE_PAGE, "Acme review. Acme costs $99 a month. Bolt is cheaper.")],
  [G2, page(G2, "", "refused")],
]);

const FACTS: Fact[] = [
  { line: 3, section: "Prices", text: "Acme costs $49 a month", status: "sourced", source: "https://acme.example/pricing" },
  { line: 4, section: "Proof", text: "Used by 150 studios", status: "sourced", source: "https://acme.example/customers" },
];

const CONSOLE: SearchConsoleData = {
  property: "sc-domain:acme.example",
  fetchedAt: "2026-12-01T09:00:00.000Z",
  range: { start: "2026-11-01", end: "2026-11-28" },
  totals: { clicks: 3, impressions: 120, ctr: 0.025, position: 8.2 },
  pages: [],
  queries: [{ key: "quote tool pricing", clicks: 3, impressions: 120, ctr: 0.025, position: 8.2 }],
  pairs: [{ query: "quote tool pricing", page: OWN_PRICING, clicks: 3, impressions: 120, position: 8.2 }],
};

const input = (more: Partial<DashboardInput> = {}): DashboardInput => ({
  id: "2026-12-01",
  checks: [check],
  now: NOW,
  cited: CITED,
  factBase: FACTS,
  sitePages: [
    { url: "https://acme.example/", title: "Acme: quotes for studios" },
    { url: "https://acme.example/teams", title: "Quote software for small teams" },
  ],
  search: { now: CONSOLE, before: null },
  ...more,
});
const d = buildDashboard(input());

describe("tone and the points made, matching a hand count", () => {
  test("sentiment counts favourable among the answers that judge you; neutral is left out; the branded answer is apart", () => {
    // Counted answers naming Acme: A1 favourable, A4 unfavourable, A5 neutral, A6 mixed. Judged 3, favourable 1.
    const sentiment = d.figures.find((figure) => figure.key === "sentiment")!;
    assert.deepEqual(sentiment.tally, { n: 1, of: 3 });
    assert.equal(sentiment.value, "33");
    assert.equal(sentiment.detail, "favourable in 1 of 3 answers that judge you");
    // Branded A7 is counted apart: six answers in the figures, seven in all.
    assert.deepEqual(d.totals.branded, { questions: 1, answers: 1, named: 1, counted: false });
    assert.equal(d.totals.answers, 6);
    assert.deepEqual(d.reading, { answers: 7, toned: 7 });

    const byName = Object.fromEntries(d.brands.map((brand) => [brand.name, brand.sentiment]));
    assert.deepEqual(byName.Acme, { score: 33, favourable: 1, judged: 3 });
    // Bolt: A1 neutral, A2 favourable, A3 mixed, A4 and A6 not judged.
    assert.deepEqual(byName.Bolt, { score: 50, favourable: 1, judged: 2 });
    // Crate: A2 neutral, A3 unfavourable.
    assert.deepEqual(byName.Crate, { score: 0, favourable: 0, judged: 1 });
  });

  test("the points made, by brand, the repeated one first and the unfavourable before the rest", () => {
    const acme = d.said.find((item) => item.you)!;
    assert.equal(acme.brand, "Acme");
    assert.deepEqual([acme.favourable, acme.judged], [1, 3]);
    assert.deepEqual(
      acme.points.map((point) => [point.point, point.theme, point.tone, point.n]),
      [
        ["easy to set up", "ease", "favourable", 2],
        ["costs $99 a month", "price", "unfavourable", 1],
        ["plans start at $49 a month", "price", "neutral", 1],
      ],
    );
    assert.deepEqual(acme.points[0].quotes.map((quote) => [quote.quote, quote.assistant]), [["Acme is easy to set up", "ChatGPT (API)"], ["it is still easy to set up", "ChatGPT (API)"]]);
    const bolt = d.said.find((item) => item.brand === "Bolt")!;
    assert.deepEqual(bolt.points.map((point) => [point.point, point.n]), [[PLANTED, 1]]);
  });

  test("without a reading 2, there's no sentiment figure and no proposals", () => {
    const old = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", SPECS.map((spec) => ({ ...spec, reading: 1 })));
    const plain = buildDashboard(input({ checks: [old] }));
    assert.ok(!plain.figures.some((figure) => figure.key === "sentiment"));
    assert.equal(plain.proposed, null);
    assert.deepEqual(plain.said, []);
    assert.deepEqual(plain.reading, { answers: 7, toned: 0 });
  });

  test("a tracked brand marked 'none' by hand isn't counted as judged", () => {
    const odd = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", [{ q: "q1", s: S1, named: true, mentions: [["Acme", true, "none" as Tone]], text: "Acme." }]);
    const view = buildDashboard(input({ checks: [odd] }));
    assert.deepEqual(view.figures.find((figure) => figure.key === "sentiment")!.tally, { n: 0, of: 0 });
  });
});

describe("wrong statements proposed by rules", () => {
  test("a false price is proposed as wrong, with the page it came from; the true one isn't", () => {
    assert.equal(d.proposed!.length, 1);
    const [item] = d.proposed!;
    assert.equal(item.kind, "wrong");
    assert.equal(item.value.key, "USD:99");
    assert.equal(item.says, "Acme costs $99 a month, but it is still easy to set up.");
    assert.equal(item.why, "facts.md gives $49");
    assert.equal(item.fact, "Acme costs $49 a month");
    assert.equal(item.source, PRICE_PAGE);
    assert.equal(item.assistant, "ChatGPT (API)");
    assert.equal(item.question, Q.q4.text);
    assert.equal(statementYaml(item), `- answer: ${S1}/q-4/4\n  says: "Acme costs $99 a month, but it is still easy to set up."\n  fact: "Acme costs $49 a month"\n  kind: wrong`);
    const todo = d.todo.find((entry) => entry.title.startsWith("Check:"))!;
    assert.equal(todo.title, "Check: “Acme costs $99 a month, but it is still easy to set up.”");
    assert.match(todo.evidence, /It probably comes from https:\/\/pricecheck\.example\/acme-review\./);
    assert.equal(todo.command, "npx answerkit statements");
  });

  test("one turned down isn't proposed again", () => {
    const view = buildDashboard(input({ decisions: { corrections: { sites: {}, pages: {} }, notCompetitors: [], notAliases: [], notWrong: ["Acme costs $99 a month,  but it is still easy to set up."], notQuestions: [], keepAsking: [], notTopics: [], leaveAlone: [] } }));
    assert.deepEqual(view.proposed, []);
  });

  test("numbers and product names: wrong when facts.md counts the same thing differently, unsupported when it doesn't have them", () => {
    const facts = indexFacts(FACTS, "name: Acme\nsummary: Acme Studio makes quotes.");
    const points: Point[] = [
      { point: "used by 200 studios", theme: "trust", tone: "favourable", quote: "Acme is used by 200 studios" },
      { point: "a 14-day trial", theme: "price", tone: "neutral", quote: "Acme has a 14-day trial" },
      { point: "Acme Quotes Pro", theme: "features", tone: "neutral", quote: "Acme Quotes Pro adds e-signatures" },
      { point: "Acme Studio", theme: "features", tone: "neutral", quote: "Acme Studio is its app" },
      { point: "the $49 plan", theme: "price", tone: "neutral", quote: "Acme's plan is $49" },
    ];
    const text = "Acme is used by 200 studios. Acme has a 14-day trial! Acme Quotes Pro adds e-signatures. Acme Studio is its app. Acme's plan is $49.";
    const found = claimsOf({ check: "c", answer: "a", assistant: "ChatGPT", question: "Q?", day: "2026-12-01", text, points, pages: [] }, BRANDS[0], facts, new Set());
    assert.deepEqual(
      found.map((item) => [item.value.kind, item.value.text, item.kind, item.says]),
      [
        ["number", "200 studios", "wrong", "Acme is used by 200 studios."],
        ["number", "14-day", "unsupported", "Acme has a 14-day trial!"],
        ["name", "Acme Quotes Pro", "unsupported", "Acme Quotes Pro adds e-signatures."],
      ],
    );
    assert.equal(found[0].why, "facts.md: Used by 150 studios");
    assert.deepEqual(claimedPrices("From US$ 1.5k, or 29 euros, or £12.50").map((value) => value.key), ["USD:1500", "EUR:29", "GBP:12.5"]);
    // A list marker, a year and a price aren't counts.
    assert.deepEqual(claimedNumbers("1. Bolt is 40% faster for 12 teams in 2026, from $29."), [{ kind: "number", text: "40%", key: "40" }, { kind: "number", text: "12 teams", key: "12" }]);
    assert.deepEqual(claimedProducts("Acme Plus is new; Acme offers more; Acme's Pro Plan too.", BRANDS[0]).map((value) => value.text), ["Acme Plus", "Acme Pro Plan"]);
  });
});

describe("the kinds of sites and pages", () => {
  const reader = kindReader({ own: ["acme.example"], competitors: BRANDS.filter((brand) => brand.role === "competitor"), companies: ["Dynamo"] });
  const both = (url: string, title: string | null = null) => [reader.site(url), reader.page(url, title)];

  test("planted sites and pages get the right kinds", () => {
    assert.deepEqual(both(G2), ["reviews", "review"]);
    assert.deepEqual(both(THREAD), ["forums", "discussion"]);
    assert.deepEqual(both("https://en.wikipedia.org/wiki/Quote_software"), ["reference", "article"]);
    assert.deepEqual(both("https://techcrunch.com/2026/01/02/the-best-quote-tools/"), ["news", "best-of"]);
    assert.deepEqual(both(RIVAL_BLOG), ["competitor", "best-of"]);
    assert.deepEqual(both("https://bolt.example/vs/acme"), ["competitor", "comparison"]);
    assert.deepEqual(both(OWN_PRICING), ["yours", "pricing"]);
    assert.deepEqual(both(LIST, "Best quote tools for 2026"), ["other", "best-of"]);
    assert.deepEqual(both("https://dynamo.example/features"), ["company", "product"]);
    assert.deepEqual(both("https://help.openai.com/en/articles/123-web-search"), ["other", "documentation"]);
    assert.deepEqual(both(APP), ["reviews", "product"]);
    assert.deepEqual(both("https://www.cs.ox.ac.uk/teaching/quotes"), ["edu", "article"]);
    assert.deepEqual(both("https://community.example.org/t/quote-tools/42"), ["forums", "discussion"]);
    assert.deepEqual(both("https://www.youtube.com/watch?v=abc"), ["social", "article"]);
    assert.equal(pageKindOf("https://blog.example/acme-alternatives", null, "other"), "alternatives");
    assert.equal(pageKindOf("https://blog.example/how-to-send-a-quote", null, "other"), "how-to");
    // A page for one audience is a product page, not an article to pitch.
    assert.equal(pageKindOf("https://gnosari.example/for/photography", null, "other"), "product");
  });

  test("where getting named is a move, and which move", () => {
    assert.equal(placeable("other", "best-of", LIST), true);
    assert.equal(placeable("reviews", "product", APP), false);
    assert.equal(placeable("reviews", "review", G2), true);
    assert.equal(placeable("other", "documentation"), false);
    assert.equal(placeable("other", "how-to"), false);
    assert.equal(placeable("competitor", "best-of"), false);
    assert.equal(moveFor("other", "best-of").short, "Get listed");
    assert.equal(moveFor("forums", "discussion").short, "Answer in the thread");
    assert.equal(moveFor("reviews", "review").short, "Get listed");
    assert.equal(moveFor("reference", "article").short, "Correct the entry");
    assert.equal(moveFor("news", "best-of").short, "Pitch the writer");
    assert.equal(moveFor("competitor", "comparison").move, "write the better page: your own comparison, fair to both");
  });

  test("a correction holds: tracking.yaml's kinds win, for the site and for one page", () => {
    const dir = freshDir();
    assert.deepEqual(setKind(dir, "https://www.listly.example/", "news"), { part: "sites", key: "listly.example", kind: "news" });
    assert.deepEqual(setKind(dir, RIVAL_BLOG, "comparison"), { part: "pages", key: "bolt.example/blog/best-quote-tools-for-teams", kind: "comparison" });
    assert.throws(() => setKind(dir, "listly.example", "blog"), /isn't a kind of site/);
    assert.throws(() => setKind(dir, LIST, "news"), /isn't a kind of page/);
    const decisions = loadTracking(dir).value;
    const view = buildDashboard(input({ decisions }));
    const list = view.sources.gaps.find((gap) => gap.url === LIST)!;
    assert.deepEqual([list.site, list.kind, list.short], ["news", "best-of", "Pitch the writer"]);
    const blog = view.sources.gaps.find((gap) => gap.url === RIVAL_BLOG)!;
    assert.deepEqual([blog.site, blog.kind, blog.move], ["competitor", "comparison", "write the better page: your own comparison, fair to both"]);
    assert.equal(view.sources.sites.find((site) => site.domain === "listly.example")!.kind, "news");
  });
});

describe("gaps: pages that name competitors and not you", () => {
  test("the page cited for three questions that names two competitors leads, with the move for its kind", () => {
    assert.deepEqual(
      d.sources.gaps.map((gap) => [gap.url, gap.site, gap.kind, gap.answers, gap.questions, gap.names, gap.score, gap.missed, gap.short]),
      [
        // Cited by A1 to A4 (three questions); A2 and A3 don't name you and each name Bolt and Crate: 2 + 2.
        [LIST, "other", "best-of", 4, 3, ["Bolt", "Crate"], 4, 2, "Get listed"],
        [RIVAL_BLOG, "competitor", "best-of", 1, 1, ["Bolt", "Crate"], 2, 1, "Write the better page"],
        [THREAD, "forums", "discussion", 1, 1, ["Bolt"], 2, 1, "Answer in the thread"],
      ],
    );
    assert.deepEqual(d.sources.gaps[0].questionTexts, [Q.q1.text, Q.q3.text, Q.q4.text]);
    // The page that names you, the refused one and the unread app page are not gaps.
    assert.deepEqual(d.sources.read, { read: 4, refused: 1, failed: 0, unread: 1 });
    const rows = Object.fromEntries(d.sources.pages.map((row) => [row.url, row]));
    assert.deepEqual([rows[PRICE_PAGE].names, rows[PRICE_PAGE].move], [["Acme", "Bolt"], null]);
    assert.deepEqual([rows[G2].names, rows[G2].status], [null, "refused"]);
    assert.equal(rows[APP].status, null);
  });

  test("the gaps lead the things to do, each with its move", () => {
    const titles = d.todo.map((item) => item.title);
    assert.ok(titles.includes("Get listed on listly.example: “Best quote tools for 2026”"), titles.join("\n"));
    const listed = d.todo.find((item) => item.title.startsWith("Get listed on listly.example"))!;
    assert.equal(listed.group, "elsewhere");
    assert.match(listed.evidence, /Cited in 4 answers to 3 questions; the page names Bolt and Crate, not you\. Gap score 4/);
    assert.equal(listed.how, "Get listed: ask the editor to add you.");
    assert.ok(titles.includes(`Write a better page than ${RIVAL_BLOG}`), titles.join("\n"));
    assert.ok(titles.includes(`Answer in the thread on ${THREAD}`), titles.join("\n"));
    // The app store's one-app page isn't a place to be named.
    assert.ok(!titles.some((title) => title.includes("apps.apple.com")), titles.join("\n"));
  });

  test("the CSV carries the kinds, the gap score and the move", () => {
    const csv = dashboardCsv(d, answerRows(input())).sources.split(/\r?\n/);
    const header = csv[0].replace(/^\uFEFF/, "").split(",");
    for (const column of ["site_kind", "page_kind", "page_names", "gap_score", "the_move"]) assert.ok(header.includes(column), csv[0]);
    const listRow = csv.find((line) => line.includes(LIST) && line.includes(",4,"))!;
    assert.match(listRow, /other,best-of,"?Bolt; Crate"?,4,/);
  });
});

describe("the searches the assistants ran, joined to your site", () => {
  test("cited, shown, a page only, and nothing", () => {
    assert.deepEqual(
      d.searches.rows.map((row) => [row.query, row.times, row.state, row.detail]),
      [
        ["free invoice generator", 2, "none", "no page of yours on it"],
        ["quote software for small teams", 2, "page", "you have /teams; Google doesn't show it for this"],
        ["best quote tool", 1, "cited", "cited in the one answer that ran it"],
        ["quote tool pricing", 1, "shown", "Google: position 8.2 for /pricing, 120 impressions"],
      ],
    );
    const titles = d.todo.map((item) => item.title);
    assert.ok(titles.includes("Make /teams answer “quote software for small teams”") || titles.includes("Write a page for “free invoice generator”"), titles.join("\n"));
  });

  test("without a crawl, it says the pages aren't known", () => {
    const join = searchJoiner({ console: null, pages: [] });
    assert.deepEqual(join("anything", 3, 0).detail, "your site's pages aren't known yet (npx answerkit audit)");
    assert.equal(join("best quote tool", 3, 2).detail, "cited in 2 of the 3 answers that ran it");
    // For a service's clients, who have no terminal: no command, in the searches or in what to do.
    assert.equal(searchJoiner({ console: null, pages: [], commands: false })("anything", 3, 0).detail, "your site's pages aren't known yet");
    const hosted = buildDashboard(input({ sitePages: [], commands: false }));
    assert.ok(hosted.searches.rows.length > 0);
    assert.doesNotMatch(JSON.stringify(hosted), /npx answerkit/);
    assert.doesNotMatch(dashboardHtml(hosted), /npx answerkit/);
  });
});

describe("competitors to track", () => {
  test("a brand recommended twice and not tracked is proposed, with its other spelling; once isn't enough", () => {
    assert.deepEqual(d.untracked, [{ name: "Dynamo", recommended: 2, named: 3, questions: 3, aliases: ["Dynamo App"], line: "- name: Dynamo\n  aliases: [Dynamo App]" }]);
    // "Crate App" looks like Crate: proposed as its alias.
    assert.deepEqual(d.aliases, [{ brand: "Crate", alias: "Crate App", answers: 1 }]);
    assert.equal(looksAlike("HoneyBook", "Honey Book"), true);
    assert.equal(looksAlike("Bolt", "Bolt App"), false);
    assert.equal(looksAlike("Dubsado", "Dubsadoo"), true);
  });

  test("a competitor added since the check counts in its answers, and isn't proposed again", () => {
    const now = [...BRANDS, { name: "Dynamo", aliases: ["Dynamo App"], domains: ["dynamo.example"], role: "competitor" as const }];
    const view = buildDashboard(input({ brands: now }));
    assert.deepEqual(view.untracked, []);
    // Recommended in A2 and A3, named (as "Dynamo App") in A6.
    assert.deepEqual(view.brands.find((brand) => brand.name === "Dynamo")!.visibility, { n: 3, of: 6 });
    // Without the brands as they are now, the check's own are used.
    assert.ok(buildDashboard(input({ brands: [] })).untracked.some((item) => item.name === "Dynamo"));
  });

  test("one turned down doesn't return, nor do spellings turned down", () => {
    const view = buildDashboard(input({ decisions: { corrections: { sites: {}, pages: {} }, notCompetitors: ["dynamo"], notAliases: [["Crate", "Crate App"]], notWrong: [], notQuestions: [], keepAsking: [], notTopics: [], leaveAlone: [] } }));
    assert.deepEqual(view.untracked, []);
    assert.deepEqual(view.aliases, []);
  });
});

describe("tracking.yaml", () => {
  test("is read, checked and edited without losing the owner's comments", () => {
    const dir = freshDir();
    fs.writeFileSync(path.join(dir, TRACKING_FILE), "# mine: keep this\nnot_competitors:\n  - Notion # a tool, not a rival\nextra: 1\n");
    assert.deepEqual(rejectCompetitor(dir, "Dynamo"), true);
    assert.deepEqual(rejectCompetitor(dir, "dynamo"), false);
    assert.equal(rejectAlias(dir, "Crate", "Crate App"), true);
    assert.equal(rejectAlias(dir, "Crate App", "Crate"), false);
    assert.equal(rejectStatement(dir, "Acme costs $99 a month."), true);
    setKind(dir, "g2.com", "reviews");
    const text = fs.readFileSync(path.join(dir, TRACKING_FILE), "utf8");
    assert.match(text, /^# mine: keep this/);
    assert.match(text, /- Notion # a tool, not a rival/);
    const parsed = parseTracking(text);
    assert.deepEqual(parsed.value.notCompetitors, ["Notion", "Dynamo"]);
    assert.deepEqual(parsed.value.notAliases, [["Crate", "Crate App"]]);
    assert.deepEqual(parsed.value.notWrong, ["Acme costs $99 a month."]);
    assert.deepEqual(parsed.value.corrections.sites, { "g2.com": "reviews" });
    assert.ok(parsed.issues.some((issue) => issue.level === "warn" && /`extra`/.test(issue.message)));
    assert.ok(parseTracking("kinds:\n  sites:\n    g2.com: blog\n").issues.some((issue) => issue.level === "problem"));
    assert.ok(parseTracking("not_competitors: [\n").issues.some((issue) => issue.level === "problem"));
  });
});

describe("reading past answers again", () => {
  async function stored() {
    const store = new FileCheckStore(freshDir());
    const run = createRun({ id: "2026-11-20", brands: BRANDS, questions: [Q.q1, Q.q3].map(({ id, text, intent, language }) => ({ id, text, intent, language })), plan: [], now: new Date("2026-11-20T09:00:00.000Z") });
    await store.saveCheck({ ...run, status: "done" });
    const answer = (job: string, question: string, text: string): AnswerRecord => ({
      call: `a-${job}`,
      job,
      question,
      surface: job.split("/")[0],
      attempt: 1,
      at: run.createdAt,
      model: "m",
      text,
      citations: [],
      usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      searchCalls: 0,
      costUsd: 0.01,
      costSource: "estimate",
      latencyMs: 1,
    });
    await store.addAnswer(run.id, answer(`${S1}/q-1/1`, "q-1", "Acme is great but pricey. Bolt is fine."));
    await store.addAnswer(run.id, answer(`${S2}/q-3/1`, "q-3", "Bolt, then Crate."));
    await store.addAnswer(run.id, answer(`dfs-google-aio/q-3/1`, "q-3", NO_AI_OVERVIEW));
    for (const job of [`${S1}/q-1/1`, `${S2}/q-3/1`, `dfs-google-aio/q-3/1`]) {
      await store.addExtraction(run.id, { call: `x-${job}`, job, at: run.createdAt, model: "m", costUsd: 0.001, named: job.startsWith(S1), position: null, mentions: [] });
    }
    return { store, run };
  }

  test("only the reading is paid for; nothing is asked again; the newest reading counts", async () => {
    const { store, run } = await stored();
    const jobs = reparseJobs(run, await store.records(run.id));
    assert.deepEqual(jobs.map((job) => [job.job, job.free]), [[`${S1}/q-1/1`, false], [`${S2}/q-3/1`, false], ["dfs-google-aio/q-3/1", true]]);
    const quote = quoteReparse(jobs, run.extractModel, 0.0004);
    assert.deepEqual([quote.answers, quote.paid], [3, 2]);
    assert.equal(Math.round(quote.typicalUsd * 1e6), 800);

    const seen: { question: string; brands: string[] }[] = [];
    const extract: Extractor = async ({ question, answer, brands }) => {
      seen.push({ question, brands: brands.map((brand) => brand.name) });
      return {
        costUsd: 0.0004,
        mentions: answer.startsWith("Acme")
          ? [
              { name: "Acme", kind: "software", recommended: true, snippet: "", tone: "mixed", points: [{ point: "pricey", theme: "price", tone: "unfavourable", quote: "Acme is great but pricey" }] },
              { name: "Bolt", kind: "software", recommended: true, snippet: "", tone: "neutral", points: [] },
            ]
          : [{ name: "Bolt", kind: "software", recommended: true, snippet: "", tone: "favourable", points: [] }, { name: "Crate", kind: "software", recommended: false, snippet: "", tone: "none" }],
      };
    };
    const result = await reparse(store, jobs, { budgetUsd: 1, extract, now: () => NOW });
    assert.deepEqual(result, { read: 3, failed: 0, spentUsd: 0.0008, left: 0, stopped: null });
    assert.deepEqual(seen.map((item) => item.brands), [["Acme", "Bolt", "Crate"], ["Acme", "Bolt", "Crate"]]);

    const records = await store.records(run.id);
    assert.equal(records.answers.length, 3);
    assert.ok(records.calls.every((call) => call.stage === "extract"));
    assert.equal(records.extractions.length, 6);
    const newest = recordsByJob(records).extractions;
    assert.equal(newest.get(`${S1}/q-1/1`)!.reading, READING);
    const acme = newest.get(`${S1}/q-1/1`)!.mentions.find((mention) => mention.brand === "Acme")!;
    assert.equal(acme.tone, "mixed");
    assert.deepEqual(acme.points?.map((point) => point.point), ["pricey"]);
    // Tracked Crate marked "none": kept as not judged.
    assert.equal(newest.get(`${S2}/q-3/1`)!.mentions.find((mention) => mention.brand === "Crate")!.tone, null);
    assert.equal(newest.get("dfs-google-aio/q-3/1")!.costUsd, 0);
    // Done once: nothing left, unless asked for all again.
    assert.deepEqual(reparseJobs(run, records), []);
    assert.equal(reparseJobs(run, records, { all: true }).length, 3);
  });

  test("it stops at the budget before spending, and keeps nothing half-done", async () => {
    const { store, run } = await stored();
    const jobs = reparseJobs(run, await store.records(run.id)).filter((job) => !job.free);
    let asked = 0;
    const result = await reparse(store, jobs, { budgetUsd: 0.000001, extract: async () => ((asked += 1), { costUsd: 0, mentions: [] }) });
    assert.equal(result.stopped, "budget");
    assert.equal(result.read, 0);
    assert.equal(asked, 0);
    assert.equal((await store.records(run.id)).calls.length, 0);
  });
});

describe("reading the cited pages", () => {
  const html = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${body}</p></main></body></html>`;

  test("reads a few at a time, keeps each, and leaves refusals alone", async () => {
    const dir = freshDir();
    const asked: string[] = [];
    const fetcher = async (url: string) => {
      asked.push(url);
      if (url.includes("g2.com")) throw new Error("HTTP 403 Forbidden");
      if (url.includes("broken")) throw new Error("timed out");
      return { url, html: html("Best quote tools", "Bolt and Crate are both good.") };
    };
    const urls = [LIST, G2, "https://broken.example/x", THREAD];
    const first = await readCitedPages({ workspace: dir, urls, limit: 3, fetcher, gapMs: 0, now: () => NOW });
    assert.deepEqual([first.read, first.refused, first.failed, first.kept, first.skipped], [1, 1, 1, 0, 1]);
    assert.ok(fs.existsSync(citedFile(dir, LIST)));
    const kept = loadCited(dir, NOW);
    assert.equal(kept.get(LIST)!.status, "read");
    assert.match(kept.get(LIST)!.text, /Bolt and Crate/);
    assert.deepEqual(namesOn(kept.get(LIST)!, BRANDS)!.map((brand) => brand.name), ["Bolt", "Crate"]);
    assert.equal(namesOn(kept.get(G2)!, BRANDS), null);

    // The next day: the read and refused pages are kept; the failed one is tried again, and the one left over is read.
    asked.length = 0;
    const nextDay = new Date(NOW.getTime() + 25 * 3_600_000);
    const second = await readCitedPages({ workspace: dir, urls, limit: 3, fetcher, gapMs: 0, now: () => nextDay });
    assert.deepEqual([second.read, second.failed, second.kept], [1, 1, 2]);
    assert.deepEqual(asked.sort(), ["https://broken.example/x", THREAD].sort());

    // A month after the last read, everything is removed.
    assert.equal(pruneCited(dir, new Date(nextDay.getTime() + 31 * 86_400_000)), 4);
    assert.equal(loadCited(dir, NOW).size, 0);
  });

  test("the pages a check cites most come first; your own are left out", () => {
    const order = pagesToRead(check.records, ["acme.example"]);
    assert.deepEqual(order[0], { url: LIST, answers: 4, questions: 3 });
    assert.ok(!order.some((item) => item.url.startsWith("https://acme.example")));
  });
});

describe("the market", () => {
  test("answerkit.yaml takes one market, checked", () => {
    const ok = parseSettings("format: 1\nassistants: [openai-luna-web]\nmarket: { country: gb, city: London, language: en }\n");
    assert.deepEqual(ok.value.market, { country: "GB", region: null, city: "London", language: "en" });
    assert.ok(parseSettings("format: 1\nassistants: [openai-luna-web]\nmarket: { country: GBR }\n").issues.some((issue) => issue.level === "problem" && /two-letter/.test(issue.message)));
    assert.ok(parseSettings("format: 1\nassistants: [openai-luna-web]\nmarket: { country: GB, language: english }\n").issues.some((issue) => issue.level === "problem"));
    assert.equal(parseSettings("format: 1\nassistants: [openai-luna-web]\n").value.market, undefined);
    assert.deepEqual(userLocation({ country: "GB", region: null, city: "London", language: "en" }), { type: "approximate", country: "GB", city: "London" });
  });

  test("which assistants take it", () => {
    assert.equal(marketTaken(SURFACES["openai-luna-web"]), true);
    assert.equal(marketTaken(SURFACES["or-perplexity-sonar"]), true);
    assert.equal(marketTaken(SURFACES["or-claude-web"]), true);
    assert.equal(marketTaken(SURFACES["or-gemini-web"]), false);
    assert.equal(takesMarket({ model: "perplexity/sonar", web: "none" }), false);
  });

  describe("is sent with the question", () => {
    const original = globalThis.fetch;
    const keys = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY };
    const bodies: Record<string, unknown>[] = [];
    const responses = fileURLToPath(new URL("./fixtures/responses/", import.meta.url));
    before(() => {
      process.env.OPENAI_API_KEY = "test-openai-key";
      process.env.OPENROUTER_API_KEY = "test-openrouter-key";
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? "{}")));
        const file = String(url).includes("openai.com") ? "openai-ask-web.json" : "openrouter-ask.json";
        return new Response(fs.readFileSync(path.join(responses, file), "utf8"), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch;
    });
    after(() => {
      globalThis.fetch = original;
      for (const [name, value] of Object.entries(keys)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    test("as ChatGPT's search location, and Perplexity's and Claude's; not Gemini's", async () => {
      const market = { country: "DE", region: "Berlin", city: "Berlin", language: "de" };
      const location = { type: "approximate", country: "DE", region: "Berlin", city: "Berlin" };
      const surface = (key: string) => SURFACES[key] as { model: string; web: "tool" | "plugin" | "builtin" | "none" };
      bodies.length = 0;
      await askOpenAI({ model: surface("openai-luna-web").model, question: "Q?", web: surface("openai-luna-web").web, market });
      await askOpenRouter({ model: surface("or-perplexity-sonar").model, question: "Q?", web: surface("or-perplexity-sonar").web, market });
      await askOpenRouter({ model: surface("or-claude-web").model, question: "Q?", web: surface("or-claude-web").web, market });
      await askOpenRouter({ model: surface("or-gemini-web").model, question: "Q?", web: surface("or-gemini-web").web, market });
      await askOpenAI({ model: surface("openai-luna-web").model, question: "Q?", web: surface("openai-luna-web").web });
      const [openai, perplexity, claude, gemini, none] = bodies as { tools?: { user_location?: unknown }[]; web_search_options?: { user_location?: unknown }; plugins?: { user_location?: unknown }[] }[];
      assert.deepEqual(openai.tools![0].user_location, location);
      assert.deepEqual(perplexity.web_search_options!.user_location, location);
      assert.deepEqual(claude.plugins![0].user_location, location);
      assert.equal(JSON.stringify(gemini).includes("user_location"), false);
      assert.equal(JSON.stringify(none).includes("user_location"), false);
    });
  });

  test("a check keeps it, and each answer that was asked with it", async () => {
    const store = new FileCheckStore(freshDir());
    const market = { country: "GB", region: null, city: null, language: "en" };
    const questions = [{ id: "q-1", text: Q.q1.text, intent: "recommendation", language: "en" }];
    const run = createRun({ id: "2026-12-01", brands: BRANDS, questions, market, plan: ["openai-luna-web", "or-gemini-web"].map((surface) => ({ surface, attempts: 1, questions: ["q-1"] })), now: NOW });
    await store.saveCheck(run);
    const ask: Asker = async (surface) => ({
      model: surface.model,
      text: "Acme.",
      citations: [],
      usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, reasoningTokens: 0 },
      searchCalls: 0,
      costUsd: 0.001,
      costSource: "estimate",
      latencyMs: 1,
      raw: {},
    });
    await processCheck(store, run.id, { budgetUsd: 2, concurrency: 1, ask, extract: async () => ({ costUsd: 0, mentions: [] }), now: () => NOW });
    assert.deepEqual((await store.loadCheck(run.id))!.market, market);
    const answers = Object.fromEntries((await store.records(run.id)).answers.map((answer) => [answer.surface, answer.market ?? null]));
    assert.deepEqual(answers, { "openai-luna-web": market, "or-gemini-web": null });
    const extraction = (await store.records(run.id)).extractions[0];
    assert.equal(extraction.reading, READING);
  });
});

describe("topics and tags", () => {
  test("questions.yaml gives each question a topic and tags", () => {
    const { value, issues } = parseQuestions('questions:\n  - text: "A?"\n    topic: Pricing\n    tags: [price, shortlist, price]\n  - text: "B?"\n');
    assert.ok(!issues.some((issue) => issue.level === "problem"));
    assert.deepEqual(value.map((question) => [question.topic ?? null, question.tags ?? []]), [["Pricing", ["price", "shortlist"]], [null, []]]);
  });

  test("the report by topic: each topic's rate, the grid grouped, and a filter", () => {
    assert.deepEqual(d.topics, [
      { name: "choosing", questions: 1, you: { n: 1, of: 2 } },
      { name: "pricing", questions: 1, you: { n: 2, of: 2 } },
      { name: "teams", questions: 1, you: { n: 1, of: 2 } },
    ]);
    // Each topic's rows together; the branded question last, whatever its topic.
    assert.equal(d.grid.rows.at(-1)!.branded, true);
    const topics = d.grid.rows.filter((row) => !row.branded).map((row) => row.topic);
    const blocks = topics.filter((topic, index) => topic !== topics[index - 1]);
    assert.equal(new Set(blocks).size, blocks.length, topics.join(","));

    const pricing = buildDashboard(input({ topic: "Pricing" }));
    assert.deepEqual(pricing.filter.topic, "Pricing");
    assert.deepEqual(pricing.figures[0].tally, { n: 2, of: 2 });
    const shortlist = buildDashboard(input({ tag: "shortlist" }));
    assert.deepEqual(shortlist.figures[0].tally, { n: 3, of: 4 });
    // A report drawn for a topic or a tag says so, on the page and in how it was measured.
    assert.match(dashboardHtml(pricing), /topic: Pricing/);
    assert.ok(pricing.method.notes.some((note) => note.includes('questions on the topic "Pricing"')), pricing.method.notes.join("\n"));
    assert.match(dashboardHtml(shortlist), /tag: shortlist/);
    const none = buildDashboard(input({ topic: "nothing like it" }));
    assert.match(none.headline, /for this filter/);
  });

  test("past checks gain the topics questions.yaml has now, by the question's text", () => {
    const old = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", SPECS, { topics: false });
    assert.deepEqual(buildDashboard(input({ checks: [old] })).topics, []);
    const view = buildDashboard(input({ checks: [old], questionTags: [{ text: "  how much does a QUOTE tool cost? ", topic: "pricing", tags: ["price"] }] }));
    assert.deepEqual(view.topics, [{ name: "pricing", questions: 1, you: { n: 2, of: 2 } }]);
    assert.deepEqual(buildDashboard(input({ checks: [old], questionTags: [{ text: Q.q4.text, topic: "pricing", tags: ["price"] }], tag: "price" })).figures[0].tally, { n: 2, of: 2 });
  });
});

describe("the page and the Markdown", () => {
  test("the HTML shows it all, with the answers' words escaped, and no NaN", () => {
    const html = dashboardHtml(d);
    // The page's own text: fonts and images are base64, where any letters can come up.
    const odd = /\bNaN\b|\bundefined\b/.exec(html.replace(/data:[^"')\s]+/g, ""));
    assert.equal(odd, null, odd ? odd.input.slice(Math.max(0, odd.index - 200), odd.index + 100) : "");
    assert.doesNotMatch(html, /<script>alert|<b>fast/);
    assert.ok(html.includes("makes &quot;quotes&quot; &lt;b&gt;fast&lt;/b&gt; &amp; &lt;script&gt;alert(1)&lt;/script&gt;"));
    for (const text of ["Sentiment", "Get listed", "listly.example", "you have a page, not shown", "Acme costs $99 a month", "Dynamo", "pricing"]) assert.ok(html.includes(text), text);
  });

  test("a workspace's files feed the report: facts.md, tracking.yaml, the cited pages, the crawl and questions.yaml", async () => {
    const dir = freshDir();
    const store = new FileCheckStore(dir);
    // A5 says something planted about you: the Markdown must quote it as text.
    const specs = SPECS.map((spec, index): Spec => (index === 4 ? { ...spec, mentions: [["Acme", true, "neutral", [{ point: PLANTED, theme: "other", tone: "neutral", quote: `[click](javascript:alert(2)) ${PLANTED}` }]], ["Crate", true]] } : spec));
    const plain = makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", specs, { topics: false });
    await store.saveCheck(plain.run);
    for (const answer of plain.records.answers) await store.addAnswer(plain.run.id, answer);
    for (const extraction of plain.records.extractions) await store.addExtraction(plain.run.id, extraction);
    fs.writeFileSync(path.join(dir, "facts.md"), "# Facts\n\n## Prices\n\n- Acme costs $49 a month [source: https://acme.example/pricing]\n");
    fs.writeFileSync(path.join(dir, "questions.yaml"), `questions:\n  - text: "${Q.q4.text}"\n    topic: pricing\n`);
    fs.writeFileSync(path.join(dir, TRACKING_FILE), "not_competitors:\n  - Ezra\n");
    fs.mkdirSync(path.join(dir, "sources", "cited"), { recursive: true });
    for (const record of CITED.values()) fs.writeFileSync(citedFile(dir, record.url), JSON.stringify(record));

    const view = (await loadView(store, "2026-12-01", NOW))!;
    assert.equal(view.dashboard.proposed!.length, 1);
    assert.equal(view.dashboard.sources.gaps[0].url, LIST);
    assert.deepEqual(view.dashboard.topics.map((topic) => topic.name), ["pricing"]);
    const markdown = reportMarkdown(view);
    for (const pattern of [
      /\| Sentiment \|/,
      /What the answers say about you/,
      /Where competitors are named and you aren't/,
      /listly\.example\/best-quote-tools/,
      /Wrong statements proposed, to check/,
      /Acme costs \$99 a month, but it is still easy to set up\./,
      /\[pricing\] How much does a quote tool cost\?/,
    ]) assert.match(markdown, pattern);
    assert.doesNotMatch(markdown, /<script>|<b>fast|(?<!\\)\]\(javascript/);
    assert.ok(markdown.includes("makes \"quotes\" &lt;b&gt;fast&lt;/b&gt; & &lt;script&gt;alert(1)&lt;/script&gt;"), markdown);
  });
});

describe("the plan gains what tracking found", () => {
  const context = { runId: "2026-12-01", runAt: "2026-12-01T09:00:00.000Z", brand: "Acme" };

  test("gaps where getting named is a move become placement briefs, one per site", () => {
    const placements = placementsFromGaps(d.sources.gaps, context);
    // The competitor's own page isn't a placement: writing the better page is.
    assert.deepEqual(placements.map((gap) => [gap.fingerprint, gap.title]), [
      ["site:listly.example", "Get listed on listly.example"],
      ["site:reddit.com", "Answer in the thread on reddit.com"],
    ]);
    assert.equal(placements[0].rationale, `${LIST} is cited in 4 answers to 3 of your questions and names Bolt and Crate, not Acme (gap score 4). The move: get listed: ask the editor to add you.`);
    assert.deepEqual(placements[0].evidence.questions!.map((question) => question.id), ["q-1", "q-3", "q-4"]);

    // The report's own placement for the same site gives way to the page-level reading, keeping its fingerprint and the higher score.
    const old: Gap = { kind: "get_listed", fingerprint: "site:www.reddit.com", questionId: null, title: "Get featured on www.reddit.com", rationale: "old", score: 90, evidence: { runId: "x", runAt: "x", brand: "Acme", competitors: [], pages: [] } };
    const merged = withPlacements([old], placements);
    assert.equal(merged.length, 2);
    assert.deepEqual([merged[0].fingerprint, merged[0].title, merged[0].score], ["site:www.reddit.com", "Answer in the thread on reddit.com", 90]);
  });

  test("searches with nothing of yours become pages to write or improve, never a second page on one topic", () => {
    const searches = searchesForPlan(d.searches.rows, ["Acme", "acme"]);
    assert.deepEqual(searches.map((item) => [item.query, item.state]), [["free invoice generator", "none"], ["quote software for small teams", "page"]]);
    for (const query of ["acme login", "bolt quote tool official", "site:bolt.example quotes"]) assert.deepEqual(searchesForPlan([{ query, times: 3, questions: [], state: "none", detail: "", page: null }], ["Acme"]), [], query);

    const plan = refreshPlan(null, { gaps: [], search: [], facts: [], searches }, { pace: { perWeek: 2, days: ["monday", "thursday"] }, check: "2026-12-01", facts: [], now: NOW }).plan;
    const pieces = Object.fromEntries(plan.pieces.map((piece) => [piece.title, piece]));
    const improve = pieces["Make /teams answer “quote software for small teams”"];
    assert.deepEqual([improve.kind, improve.source, improve.page], ["refresh", "ai-search", "https://acme.example/teams"]);
    assert.equal(improve.reason, "AI assistants searched “quote software for small teams” in 2 answers, answering “Best quote tool for small teams?”; you have /teams; Google doesn't show it for this.");
    assert.equal(pieces["Free invoice generator"].kind, "new_page");

    // A keyword topic already on the same subject keeps it.
    const topic = { keyword: "free invoice generator", sources: ["suggest" as const], evidence: "Google suggests it", impressions: null, own: null, intent: "commercial", volume: null, difficulty: null, cpc: null, serp: [], location: "United States", language: "en", foundAt: "2026-12-01" };
    const both = refreshPlan(null, { gaps: [], search: [], facts: [], topics: [topic], searches }, { pace: { perWeek: 2, days: ["monday", "thursday"] }, check: "2026-12-01", facts: [], now: NOW }).plan;
    assert.equal(both.pieces.filter((piece) => /invoice generator/i.test(piece.title)).length, 1);
  });

  test("answerkit plan, on a workspace, takes them in", async () => {
    const dir = freshDir();
    const store = new FileCheckStore(dir);
    await store.saveCheck(check.run);
    for (const answer of check.records.answers) await store.addAnswer(check.run.id, answer);
    for (const extraction of check.records.extractions) await store.addExtraction(check.run.id, extraction);
    fs.writeFileSync(path.join(dir, "profile.yaml"), 'name: "Acme"\ndomains: [acme.example]\n');
    fs.writeFileSync(path.join(dir, "competitors.yaml"), "competitors:\n  - name: Bolt\n    domains: [bolt.example]\n  - name: Crate\n");
    fs.mkdirSync(path.join(dir, "sources", "cited"), { recursive: true });
    for (const record of CITED.values()) fs.writeFileSync(citedFile(dir, record.url), JSON.stringify(record));
    const { plan } = await makePlan(dir, { now: NOW });
    const titles = plan.pieces.map((piece) => piece.title);
    assert.ok(titles.includes("Get listed on listly.example"), titles.join("\n"));
    assert.ok(titles.includes("Answer in the thread on reddit.com"), titles.join("\n"));
    assert.ok(titles.includes("Free invoice generator"), titles.join("\n"));
  });
});
