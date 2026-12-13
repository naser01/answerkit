import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { after, describe, test } from "node:test";
import { assistantForSource, classifySession } from "../src/addons/ai-referrers.ts";
import { analyticsFrom, analyticsRange, fetchAnalytics, pagePath } from "../src/addons/analytics.ts";
import { bingDate, bingRows, BingError, fetchBing } from "../src/addons/bing.ts";
import { agentFileOf, crawlerFor, crawlerMarkdown, crawlerReport, inRanges, ipValue, LogReader, parseRange, requesterOf } from "../src/addons/crawlers.ts";
import { fetchExtras } from "../src/addons/extras.ts";
import { cleanTerms, fetchKeywords, KeywordError, keywordsForTopic, loadKeywords, quoteKeywords, saveKeywords } from "../src/addons/keywords.ts";
import { keywords as topicWords } from "../src/planning/research.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { reportMarkdown } from "../src/tracking/render.ts";
import { createRun, questionId } from "../src/tracking/run.ts";
import { loadView } from "../src/tracking/view.ts";
import { loggedSpend } from "../src/unattended/run.ts";
import { appendLog } from "../src/workspace/files.ts";
import { parseSettings } from "../src/workspace/formats.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-addons-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
let counter = 0;
const fresh = () => fs.mkdtempSync(path.join(temp, `ws${++counter}-`));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** A fetch that fails the test if anything is fetched. */
const noNetwork = (async (url: string) => {
  throw new Error(`Unexpected fetch: ${url}`);
}) as unknown as typeof fetch;

describe("add-on settings", () => {
  test("off by default; set, they're checked", () => {
    const none = parseSettings("format: 1\n").value;
    assert.equal(none.analytics, null);
    assert.equal(none.bing, null);
    assert.deepEqual(none.keywords, { location: "United States", language: null, research: true, maxDifficulty: 60, minVolume: 10 });
    const set = parseSettings('format: 1\nanalytics: "properties/123456789"\nbing: https://www.acme.example\nkeywords:\n  location: Germany\n  language: de\n');
    assert.equal(set.value.analytics, "123456789");
    assert.equal(set.value.bing, "https://www.acme.example/");
    assert.deepEqual(set.value.keywords, { location: "Germany", language: "de", research: true, maxDifficulty: 60, minVolume: 10 });
    assert.equal(set.issues.filter((issue) => issue.level === "problem").length, 0);
    const wrong = parseSettings("format: 1\nanalytics: G-ABC123\nbing: acme\nkeywords:\n  language: german!\n");
    assert.equal(wrong.value.analytics, null);
    assert.equal(wrong.value.bing, null);
    assert.equal(wrong.issues.filter((issue) => issue.level === "problem").length, 3, JSON.stringify(wrong.issues));
  });
});

describe("AI visits (Google Analytics)", () => {
  test("which sessions came from an AI assistant", () => {
    assert.equal(assistantForSource("chatgpt.com"), "ChatGPT");
    assert.equal(assistantForSource("https://www.perplexity.ai/search"), "Perplexity");
    assert.equal(assistantForSource("google"), null);
    assert.equal(classifySession("newassistant.example", "AI Assistant"), "newassistant.example");
    assert.equal(classifySession("(direct)", "Direct"), null);
  });

  const views = {
    rows: [
      { dimensionValues: [{ value: "/pricing" }], metricValues: [{ value: "120" }] },
      { dimensionValues: [{ value: "/pricing/" }], metricValues: [{ value: "30" }] },
      { dimensionValues: [{ value: "/guides/cost?utm=x" }], metricValues: [{ value: "40" }] },
    ],
    totals: [{ metricValues: [{ value: "900" }] }],
  };
  const visits = {
    rows: [
      { dimensionValues: [{ value: "/pricing" }, { value: "google" }, { value: "Organic Search" }], metricValues: [{ value: "60" }] },
      { dimensionValues: [{ value: "/guides/cost" }, { value: "chatgpt.com" }, { value: "Referral" }], metricValues: [{ value: "12" }] },
      { dimensionValues: [{ value: "/guides/cost" }, { value: "perplexity.ai" }, { value: "AI Assistant" }], metricValues: [{ value: "3" }] },
      { dimensionValues: [{ value: "/pricing/" }, { value: "chat.openai.com" }, { value: "Referral" }], metricValues: [{ value: "2" }] },
    ],
    totals: [{ metricValues: [{ value: "400" }] }],
  };

  test("pages, with /x and /x/ counted as one, and AI visits by assistant", () => {
    const data = analyticsFrom(views, visits, "123456789", { start: "2026-11-04", end: "2026-12-01" }, new Date("2026-12-02T08:00:00Z"));
    assert.deepEqual(data.totals, { views: 900, sessions: 400, aiSessions: 17, aiSources: { ChatGPT: 14, Perplexity: 3 } });
    assert.deepEqual(data.pages[0], { path: "/guides/cost", views: 40, sessions: 15, aiSessions: 15, aiSources: { ChatGPT: 12, Perplexity: 3 } });
    assert.deepEqual(data.pages[1], { path: "/pricing", views: 150, sessions: 62, aiSessions: 2, aiSources: { ChatGPT: 2 } });
    assert.equal(pagePath("Blog/X/"), "/blog/x");
  });

  test("asks for the 28 days to yesterday", async () => {
    const bodies: { dateRanges: { startDate: string; endDate: string }[]; dimensions: { name: string }[] }[] = [];
    const urls: string[] = [];
    await fetchAnalytics("123456789", {
      now: new Date("2026-12-02T08:00:00Z"),
      post: async (url, body) => {
        urls.push(url);
        bodies.push(body as never);
        return bodies.length === 1 ? views : visits;
      },
    });
    assert.deepEqual(analyticsRange(new Date("2026-12-02T08:00:00Z")), { start: "2026-11-04", end: "2026-12-01" });
    assert.ok(urls.every((url) => url === "https://analyticsdata.googleapis.com/v1beta/properties/123456789:runReport"));
    assert.deepEqual(bodies[0].dateRanges, [{ startDate: "2026-11-04", endDate: "2026-12-01" }]);
    assert.deepEqual(bodies[1].dimensions.map((dimension) => dimension.name), ["landingPage", "sessionSource", "sessionDefaultChannelGroup"]);
  });
});

describe("Bing Webmaster Tools", () => {
  const range = { start: "2026-11-05", end: "2026-12-02" };
  const day = (iso: string) => `/Date(${Date.parse(`${iso}T08:00:00Z`)}-0800)/`;
  const queries = [
    { Query: "bookkeeping cost", Clicks: 5, Impressions: 100, AvgImpressionPosition: 4, Date: day("2026-11-10") },
    { Query: "bookkeeping cost", Clicks: 3, Impressions: 300, AvgImpressionPosition: 8, Date: day("2026-11-24") },
    { Query: "acme books", Clicks: 9, Impressions: 20, AvgImpressionPosition: 1, Date: day("2026-11-24") },
    { Query: "old search", Clicks: 50, Impressions: 500, AvgImpressionPosition: 2, Date: day("2026-09-01") },
  ];

  test("weekly rows summed over the range, position weighted by impressions", () => {
    assert.equal(bingDate("/Date(1764547200000-0800)/")?.toISOString(), "2025-12-01T00:00:00.000Z");
    assert.deepEqual(bingRows(queries, range), [
      { key: "acme books", clicks: 9, impressions: 20, position: 1 },
      { key: "bookkeeping cost", clicks: 8, impressions: 400, position: 7 },
    ]);
  });

  test("calls the API with the site and key; a refused key says what to do", async () => {
    const asked: string[] = [];
    const data = await fetchBing("https://www.acme.example/", "test-key", {
      now: new Date("2026-12-02T09:00:00Z"),
      fetcher: (async (url: string) => {
        asked.push(url);
        return json({ d: url.includes("GetQueryStats") ? queries : [{ Query: "https://www.acme.example/pricing", Clicks: 4, Impressions: 80, AvgImpressionPosition: 3, Date: day("2026-11-24") }] });
      }) as typeof fetch,
    });
    assert.ok(asked.every((url) => url.startsWith("https://ssl.bing.com/webmaster/api.svc/json/Get") && url.includes("siteUrl=https%3A%2F%2Fwww.acme.example%2F") && url.includes("apikey=test-key")));
    assert.deepEqual(data.totals, { clicks: 17, impressions: 420 });
    assert.equal(data.pages[0].key, "https://www.acme.example/pricing");
    await assert.rejects(
      fetchBing("https://www.acme.example/", "bad", { fetcher: (async () => json({ ErrorCode: 3, Message: "InvalidApiKey" }, 400)) as unknown as typeof fetch }),
      (error: Error) => error instanceof BingError && /BING_WEBMASTER_API_KEY/.test(error.message),
    );
  });
});

describe("the check with add-ons, and without", () => {
  async function check(dir: string) {
    const store = new FileCheckStore(dir);
    const text = "Which bookkeeping service suits an online shop?";
    const run = createRun({
      id: "2026-12-07",
      brands: [{ name: "Acme Books", aliases: [], domains: ["acme.example"], role: "self" }],
      questions: [{ id: questionId(text), text, intent: "recommendation", language: "en" }],
      plan: [{ surface: "openai-luna-web", attempts: 1, questions: [questionId(text)] }],
      now: new Date("2026-12-07T07:00:00Z"),
    });
    await store.saveCheck(run);
    return { store, run };
  }

  test("nothing set up: nothing fetched, and the report has no add-on sections", async () => {
    const { store, run } = await check(fresh());
    const lines = await fetchExtras(store, run.id, { searchConsole: null, analytics: null, bing: null }, { bingFetcher: noNetwork, searchPost: noNetwork as never, analyticsPost: noNetwork as never });
    assert.deepEqual(lines, []);
    assert.deepEqual(fs.readdirSync(path.dirname(store.file(run.id, "run.json"))).sort(), ["run.json"]);
    const view = (await loadView(store, run.id))!;
    assert.equal(view.analytics, undefined);
    assert.equal(view.bing, undefined);
    const markdown = reportMarkdown(view);
    assert.doesNotMatch(markdown, /## AI visits|## Bing/);
  });

  test("set up: fetched once into the check, and shown in the report", async () => {
    const { store, run } = await check(fresh());
    process.env.BING_WEBMASTER_API_KEY = "test-key";
    let calls = 0;
    const options = {
      now: new Date("2026-12-07T07:00:00Z"),
      analyticsPost: (async (_url: string, body: { dimensions: unknown[] }) => {
        calls++;
        return body.dimensions.length === 1
          ? { rows: [{ dimensionValues: [{ value: "/guide" }], metricValues: [{ value: "9" }] }], totals: [{ metricValues: [{ value: "120" }] }] }
          : { rows: [{ dimensionValues: [{ value: "/guide" }, { value: "chatgpt.com" }, { value: "Referral" }], metricValues: [{ value: "4" }] }], totals: [{ metricValues: [{ value: "50" }] }] };
      }) as never,
      bingFetcher: (async () => {
        calls++;
        return json({ d: [{ Query: "acme books", Clicks: 2, Impressions: 10, AvgImpressionPosition: 1, Date: `/Date(${Date.parse("2026-12-01T00:00:00Z")})/` }] });
      }) as unknown as typeof fetch,
    };
    try {
      const lines = await fetchExtras(store, run.id, { searchConsole: null, analytics: "123456789", bing: "https://www.acme.example/" }, options);
      assert.deepEqual(lines, ["AI visits (Google Analytics): 4 of 50 visits came from AI assistants (2026-11-09 to 2026-12-06)", "Bing: 2 clicks, 10 impressions (2026-11-10 to 2026-12-07)"]);
      const before = calls;
      await fetchExtras(store, run.id, { searchConsole: null, analytics: "123456789", bing: "https://www.acme.example/" }, options);
      assert.equal(calls, before, "fetched once per check");
    } finally {
      delete process.env.BING_WEBMASTER_API_KEY;
    }
    const markdown = reportMarkdown((await loadView(store, run.id))!);
    assert.match(markdown, /## AI visits \(Google Analytics\)\n\n2026-11-09 to 2026-12-06 \(property 123456789\): 4 of 50 visits came from AI assistants \(ChatGPT 4\); 120 page views in all\./);
    assert.match(markdown, /\| \/guide \| 9 \| 4 \| 4 \| ChatGPT 4 \| – \|/);
    assert.match(markdown, /## Bing\n\n2026-11-10 to 2026-12-07 \(https:\/\/www\.acme\.example\/\): 2 clicks, 10 impressions\./);
  });

  test("a missing key leaves that add-on out and says why", async () => {
    const { store, run } = await check(fresh());
    delete process.env.BING_WEBMASTER_API_KEY;
    const lines = await fetchExtras(store, run.id, { searchConsole: null, analytics: null, bing: "https://www.acme.example/" }, { bingFetcher: noNetwork });
    assert.deepEqual(lines, ["Bing left out: no BING_WEBMASTER_API_KEY in .env (Bing Webmaster Tools > Settings > API access)"]);
  });
});

describe("keyword data (DataForSEO)", () => {
  test("terms Google takes, and the quote", () => {
    assert.deepEqual(cleanTerms(["  Bookkeeping  Cost ", "bookkeeping cost", "a, b", "x".repeat(81), ""]), { ok: ["bookkeeping cost"], refused: ["a, b", "x".repeat(81)] });
    const quote = quoteKeywords(10, true);
    assert.ok(Math.abs(quote.total - (0.075 + 0.01 + 0.001 + 0.02)) < 1e-9);
    assert.equal(quoteKeywords(10, false).serp, 0);
  });

  const respond = (url: string) => {
    if (url.endsWith("keywords_data/google_ads/search_volume/live")) {
      return json({ status_code: 20000, cost: 0.075, tasks: [{ status_code: 20000, result: [{ keyword: "bookkeeping cost", search_volume: 880, cpc: 6.4, competition: "MEDIUM", monthly_searches: [{ year: 2026, month: 11, search_volume: 900 }, { year: 2026, month: 10, search_volume: 860 }] }, { keyword: "acme books", search_volume: null, cpc: null, competition: null, monthly_searches: null }] }] });
    }
    if (url.endsWith("dataforseo_labs/google/bulk_keyword_difficulty/live")) {
      return json({ status_code: 20000, cost: 0.0102, tasks: [{ status_code: 20000, result: [{ items: [{ keyword: "bookkeeping cost", keyword_difficulty: 34 }] }] }] });
    }
    if (url.endsWith("serp/google/organic/live/regular")) {
      return json({ status_code: 20000, cost: 0.002, tasks: [{ status_code: 20000, result: [{ items: [{ type: "paid", rank_group: 1, url: "https://ads.example/", domain: "ads.example", title: "Ad" }, { type: "organic", rank_group: 1, url: "https://bolt.example/cost", domain: "bolt.example", title: "What bookkeeping costs" }] }] }] });
    }
    throw new Error(url);
  };

  test("volume, difficulty and live results, with what DataForSEO says it cost", async () => {
    const requests: { url: string; auth: string; body: unknown }[] = [];
    const result = await fetchKeywords({
      terms: ["bookkeeping cost", "acme books"],
      location: "United States",
      language: "en",
      serp: true,
      login: "me@example.com",
      password: "secret",
      now: new Date("2026-12-02T10:00:00Z"),
      fetcher: (async (url: string, init: RequestInit) => {
        requests.push({ url, auth: String((init.headers as Record<string, string>).Authorization), body: JSON.parse(String(init.body)) });
        return respond(url);
      }) as typeof fetch,
    });
    assert.equal(requests.length, 4, "volume, difficulty, and one results page per term");
    assert.equal(requests[0].auth, `Basic ${Buffer.from("me@example.com:secret").toString("base64")}`);
    assert.deepEqual(requests[0].body, [{ keywords: ["bookkeeping cost", "acme books"], location_name: "United States", language_code: "en" }]);
    assert.ok(Math.abs(result.costUsd - (0.075 + 0.0102 + 0.004)) < 1e-9);
    assert.deepEqual(result.records[0], {
      keyword: "bookkeeping cost",
      location: "United States",
      language: "en",
      volume: 880,
      cpc: 6.4,
      competition: "MEDIUM",
      monthly: [{ month: "2026-10", volume: 860 }, { month: "2026-11", volume: 900 }],
      difficulty: 34,
      serp: [{ rank: 1, url: "https://bolt.example/cost", domain: "bolt.example", title: "What bookkeeping costs" }],
      fetchedAt: "2026-12-02T10:00:00.000Z",
    });
    assert.equal(result.records[1].volume, null);
  });

  test("a refused login or an empty account says what to do", async () => {
    const input = { terms: ["x"], location: "United States", language: "en", serp: false, login: "a", password: "b" };
    await assert.rejects(fetchKeywords({ ...input, fetcher: (async () => json({ status_code: 40100, status_message: "You are not authorized" }, 401)) as unknown as typeof fetch }), (error: Error) => error instanceof KeywordError && /DATAFORSEO_LOGIN/.test(error.message));
    await assert.rejects(fetchKeywords({ ...input, fetcher: (async () => json({ status_code: 40200, status_message: "Payment Required" }, 402)) as unknown as typeof fetch }), /isn't enough money/);
  });

  test("stored per term, newest kept, and matched to a piece's topic", () => {
    const dir = fresh();
    const base = { location: "United States", language: "en", cpc: null, competition: null, monthly: [], fetchedAt: "2026-12-01T00:00:00.000Z" };
    saveKeywords(dir, [{ ...base, keyword: "bookkeeping cost", volume: 800, difficulty: 30, serp: [{ rank: 1, url: "https://bolt.example/", domain: "bolt.example", title: "Bolt" }] }]);
    saveKeywords(dir, [{ ...base, keyword: "bookkeeping cost", volume: 880, difficulty: 34, serp: null, fetchedAt: "2026-12-02T00:00:00.000Z" }, { ...base, keyword: "payroll software", volume: 5000, difficulty: 70, serp: null }]);
    const stored = loadKeywords(dir);
    assert.deepEqual(stored.map((record) => [record.keyword, record.volume, record.serp?.length ?? 0]), [["payroll software", 5000, 0], ["bookkeeping cost", 880, 1]]);
    assert.match(fs.readFileSync(path.join(dir, "keywords", "keywords.md"), "utf8"), /\| bookkeeping cost \| 880 \| – \| 34 \|/);
    const topic = new Set(topicWords("How much does bookkeeping cost for a small online shop?"));
    assert.deepEqual(keywordsForTopic(stored, topic, topicWords).map((record) => record.keyword), ["bookkeeping cost"]);
  });

  test("its spending counts against the monthly cap with writing, not checks or runs", () => {
    const dir = fresh();
    const at = new Date("2026-12-02T10:00:00Z");
    appendLog(dir, { command: "keywords", spentUsd: 0.09 }, at);
    appendLog(dir, { command: "write", spentUsd: 0.04 }, at);
    appendLog(dir, { command: "check", spentUsd: 1 }, at);
    appendLog(dir, { command: "run", spentUsd: 1 }, at);
    appendLog(dir, { command: "keywords", spentUsd: 5 }, new Date("2026-11-30T10:00:00Z"));
    assert.ok(Math.abs(loggedSpend(dir, new Date("2026-12-01T00:00:00Z")) - 0.13) < 1e-9);
  });
});

describe("the AI crawler report", () => {
  const OPENAI = "20.171.207.";
  const lists: Record<string, unknown> = {
    "https://openai.com/gptbot.json": { prefixes: [{ ipv4Prefix: `${OPENAI}0/24` }] },
    "https://openai.com/chatgpt-user.json": { prefixes: [{ ipv4Prefix: "23.98.142.176/28" }] },
    "https://developers.google.com/static/search/apis/ipranges/googlebot.json": { prefixes: [{ ipv6Prefix: "2001:4860:4801:10::/64" }, { ipv4Prefix: "66.249.64.0/27" }] },
  };
  const fetcher = (async (url: string) => (lists[url] ? json(lists[url]) : new Response("not found", { status: 404 }))) as typeof fetch;
  const ua = {
    gpt: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)",
    chatgptUser: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
    google: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    claude: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
    person: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  };
  const combined = (ip: string, time: string, pathPart: string, status: number, agent: string) => `${ip} - - [${time}] "GET ${pathPart} HTTP/1.1" ${status} 512 "-" "${agent}"`;

  test("addresses, IPv4 and IPv6, against published ranges", () => {
    assert.equal(ipValue("1.2.3.256"), null);
    assert.equal(ipValue("2001:db8::1")?.bits, 128);
    const ranges = [parseRange("66.249.64.0/27")!, parseRange("2001:4860:4801:10::/64")!];
    assert.ok(inRanges("66.249.64.31", ranges));
    assert.ok(!inRanges("66.249.64.32", ranges));
    assert.ok(inRanges("2001:4860:4801:10::abcd", ranges));
    assert.ok(inRanges("::ffff:66.249.64.1", ranges));
    assert.ok(!inRanges("2001:4860:4801:11::1", ranges));
  });

  test("crawlers by name; visitors and look-alikes aren't crawlers", () => {
    assert.equal(crawlerFor(ua.gpt)?.token, "GPTBot");
    assert.equal(crawlerFor(ua.chatgptUser)?.token, "ChatGPT-User");
    assert.equal(crawlerFor(ua.google)?.token, "Googlebot");
    assert.equal(crawlerFor(ua.person), null);
    assert.equal(crawlerFor("Googlebot-Image/1.0"), null);
    assert.equal(crawlerFor("Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)")?.token, "bingbot");
  });

  test("reads combined, W3C (CloudFront) and JSON (Cloudflare, Vercel) lines", () => {
    const reader = new LogReader();
    assert.deepEqual(reader.line(combined("66.249.64.1", "02/Dec/2026:10:00:00 +0100", "/pricing?x=1", 200, ua.google)), { ip: "66.249.64.1", time: "2026-12-02T09:00:00.000Z", path: "/pricing", status: 200, userAgent: ua.google });
    assert.equal(reader.line("#Fields: date time x-edge-location sc-bytes c-ip cs-method cs(Host) cs-uri-stem sc-status cs(Referer) cs(User-Agent)"), null);
    const cloudfront = reader.line(`2026-12-02\t10:00:00\tFRA56\t512\t${OPENAI}9\tGET\td1.cloudfront.net\t/guide\t200\t-\t${encodeURIComponent(encodeURIComponent(ua.gpt))}`);
    assert.deepEqual(cloudfront, { ip: `${OPENAI}9`, time: "2026-12-02T10:00:00.000Z", path: "/guide", status: 200, userAgent: ua.gpt });
    const json1 = new LogReader().line(JSON.stringify({ ClientIP: "1.1.1.1", ClientRequestUserAgent: ua.claude, ClientRequestURI: "/a?b=c", EdgeResponseStatus: 403, EdgeStartTimestamp: 1764669600000000000 }));
    assert.deepEqual(json1, { ip: "1.1.1.1", time: "2025-12-02T10:00:00.000Z", path: "/a", status: 403, userAgent: ua.claude });
    const vercel = new LogReader().line(JSON.stringify({ timestamp: 1764669600000, proxy: { clientIp: "2.2.2.2", userAgent: [ua.chatgptUser], path: "/b", statusCode: 200 } }));
    assert.equal(vercel?.userAgent, ua.chatgptUser);
    assert.equal(vercel?.path, "/b");
  });

  test("a report from plain and gzipped logs: verified, not from its addresses, by name only", async () => {
    const dir = fresh();
    const plain = path.join(dir, "access.log");
    fs.writeFileSync(
      plain,
      [
        combined(`${OPENAI}10`, "01/Dec/2026:08:00:00 +0000", "/guide", 200, ua.gpt),
        combined(`${OPENAI}11`, "01/Dec/2026:09:00:00 +0000", "/guide", 200, ua.gpt),
        combined("203.0.113.5", "01/Dec/2026:10:00:00 +0000", "/pricing", 200, ua.gpt),
        combined("198.51.100.7", "01/Dec/2026:11:00:00 +0000", "/", 200, ua.person),
        combined("198.51.100.8", "01/Dec/2026:11:30:00 +0000", "/blocked", 403, ua.claude),
        "garbage line",
      ].join("\n"),
    );
    const zipped = path.join(dir, "access.log.1.gz");
    fs.writeFileSync(zipped, gzipSync(`${combined("66.249.64.2", "30/Nov/2026:23:00:00 +0000", "/pricing", 301, ua.google)}\n`));

    const report = await crawlerReport(dir, [plain, zipped], { fetcher, now: new Date("2026-12-02T12:00:00Z") });
    assert.equal(report.lines, 7);
    assert.equal(report.understood, 6);
    assert.equal(report.crawlerRequests, 5, "the person's visit isn't counted");
    assert.equal(report.from, "2026-11-30T23:00:00.000Z");
    const row = (token: string) => report.crawlers.find((item) => item.token === token)!;
    assert.deepEqual([row("GPTBot").requests, row("GPTBot").verified, row("GPTBot").notFromItsAddresses, row("GPTBot").byNameOnly], [3, 2, 1, 0]);
    assert.deepEqual([row("ClaudeBot").byNameOnly, row("ClaudeBot").status.clientError], [1, 1]);
    assert.deepEqual([row("Googlebot").verified, row("Googlebot").status.redirect], [1, 1]);
    assert.deepEqual(report.crawlers.map((item) => item.kind), ["search", "training", "training"], "search first, then training");
    assert.deepEqual(row("GPTBot").pages[0], { path: "/guide", requests: 2, errors: 0 });
    assert.ok(report.listsMissing.length > 0, "lists the fake fetcher doesn't have");
    const markdown = crawlerMarkdown(report);
    assert.match(markdown, /\| GPTBot \(OpenAI model training\) \| OpenAI \| Training \| 3 \| 2 \| 1 \| 0 \|/);
    assert.match(markdown, /## Errors crawlers got\n\n- ClaudeBot: 1 client errors, 0 server errors \(\/blocked 1\)/);

    // Offline, with the lists kept from the run above.
    const offline = await crawlerReport(dir, [plain], { fetcher: noNetwork, offline: true, now: new Date("2026-12-03T12:00:00Z") });
    assert.equal(offline.crawlers.find((item) => item.token === "GPTBot")!.verified, 2);
    assert.deepEqual(offline.agentFiles, []);
    assert.match(crawlerMarkdown(offline), /Nothing fetched \/llms\.txt, \/llms-full\.txt or a Markdown copy/);
  });

  test("who fetched llms.txt, llms-full.txt and the Markdown copies: anyone, by name", async () => {
    assert.equal(agentFileOf("/llms.txt?v=2"), "/llms.txt");
    assert.equal(agentFileOf("/LLMS-FULL.TXT"), "/llms-full.txt");
    assert.equal(agentFileOf("/guides/cost/index.md"), "Markdown copies (*.md)");
    assert.equal(agentFileOf("/llms.txt.bak"), null);
    assert.equal(requesterOf(ua.gpt), "GPTBot");
    assert.equal(requesterOf("curl/8.4.0"), "curl");
    assert.equal(requesterOf("python-requests/2.32.3"), "python-requests");
    assert.equal(requesterOf("Mozilla/5.0 (compatible; SiteAgent/1.0; +https://agent.example)"), "SiteAgent");
    assert.equal(requesterOf(ua.person), "browsers and others");
    assert.equal(requesterOf(""), "no user agent");

    const dir = fresh();
    const log = path.join(dir, "access.log");
    fs.writeFileSync(
      log,
      [
        combined(`${OPENAI}10`, "01/Dec/2026:08:00:00 +0000", "/llms.txt", 200, ua.gpt),
        combined("203.0.113.9", "01/Dec/2026:08:10:00 +0000", "/llms.txt", 200, "curl/8.4.0"),
        combined("203.0.113.9", "01/Dec/2026:08:11:00 +0000", "/llms.txt", 304, "curl/8.4.0"),
        combined("198.51.100.7", "01/Dec/2026:09:00:00 +0000", "/llms.txt", 200, ua.person),
        combined("198.51.100.8", "01/Dec/2026:10:00:00 +0000", "/llms-full.txt", 404, ua.claude),
        combined("203.0.113.10", "01/Dec/2026:11:00:00 +0000", "/guides/cost/index.md", 200, "python-requests/2.32.3"),
        combined("203.0.113.10", "01/Dec/2026:11:00:01 +0000", "/guides/cost", 200, "python-requests/2.32.3"),
      ].join("\n"),
    );
    const report = await crawlerReport(dir, [log], { fetcher: noNetwork, offline: true, now: new Date("2026-12-02T12:00:00Z") });
    assert.deepEqual(report.agentFiles, [
      { file: "/llms.txt", requests: 4, ok: 3, who: [{ name: "curl", requests: 2 }, { name: "browsers and others", requests: 1 }, { name: "GPTBot", requests: 1 }] },
      { file: "/llms-full.txt", requests: 1, ok: 0, who: [{ name: "ClaudeBot", requests: 1 }] },
      { file: "Markdown copies (*.md)", requests: 1, ok: 1, who: [{ name: "python-requests", requests: 1 }] },
    ]);
    assert.match(crawlerMarkdown(report), /## Files for AI and agents[\s\S]*\| \/llms\.txt \| 4 \| 3 \| curl 2, browsers and others 1, GPTBot 1 \|/);
  });
});
