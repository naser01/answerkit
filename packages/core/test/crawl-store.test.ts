// The crawl kept on file (A16): a second crawl of an unchanged site
// fetches almost nothing, a page turned noindex leads "what changed",
// a 1,000-page site is crawled within its pace and time limits, the
// crawl slows down when the server asks, fetches the pages that matter
// most first when the site is over the limit, and is kept on file the
// way it was crawled. Every site here runs on this computer.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { auditMarkdown, auditSite, latestAudit } from "../src/audit/audit.ts";
import { crawlSite, type CrawlClock } from "../src/audit/crawl.ts";
import { httpFetcher, type AuditFetcher, type HttpResult } from "../src/audit/http.ts";
import { FACTS_VERSION } from "../src/audit/page.ts";
import { crawlChanges, crawlLines, latestCrawl, parseCrawl, saveCrawl } from "../src/audit/store.ts";
import { bundleFiles } from "../src/hosted/bundle.ts";
import { refreshLlms } from "../src/llms/send.ts";
import { isPrivateAddress } from "../src/safe-fetch.ts";
import { runScheduled } from "../src/unattended/run.ts";
import { initWorkspace } from "../src/workspace/init.ts";

/* ---------------------------------------------------------------
   A test site: pages by path, each with ETag and Last-Modified, a
   sitemap, and a log of every request with its time and bytes.
   --------------------------------------------------------------- */

type TestPage = { title?: string; links?: string[]; noindex?: boolean; status?: number; words?: number; jsonLd?: boolean; noValidators?: boolean };
type Hit = { path: string; at: number; status: number; bytes: number; agent: string };

function html(path: string, page: TestPage) {
  const words = Array.from({ length: page.words ?? 150 }, (_, index) => `word${index % 40}`).join(" ");
  const ld = page.jsonLd ? `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Test Co","url":"/"}</script>` : "";
  return `<!doctype html><html lang="en"><head><title>${page.title ?? `Page ${path}`}</title><meta name="description" content="About ${path}.">${page.noindex ? '<meta name="robots" content="noindex">' : ""}${ld}</head><body><main><h1>${page.title ?? path}</h1><p>${words} Test Co</p>${(page.links ?? []).map((href) => `<a href="${href}">${href}</a>`).join(" ")}</main></body></html>`;
}

async function testSite(pages: Record<string, TestPage>, options: { tooFast?: (path: string, count: number) => number | null } = {}) {
  const hits: Hit[] = [];
  const counts = new Map<string, number>();
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const agent = String(request.headers["user-agent"] ?? "");
    const count = (counts.get(url.pathname) ?? 0) + 1;
    counts.set(url.pathname, count);
    const send = (status: number, body: string, headers: Record<string, string> = {}) => {
      hits.push({ path: url.pathname, at: Date.now(), status, bytes: Buffer.byteLength(body), agent });
      response.writeHead(status, headers);
      response.end(body);
    };
    const wait = options.tooFast?.(url.pathname, count);
    if (wait !== null && wait !== undefined) return send(429, "slow down", { "retry-after": String(wait) });
    if (url.pathname === "/robots.txt") return send(200, `User-agent: *\nAllow: /\n\nSitemap: http://${request.headers.host}/sitemap.xml\n`, { "content-type": "text/plain" });
    if (url.pathname === "/sitemap.xml") {
      const listed = Object.keys(pages).filter((key) => (pages[key].status ?? 200) === 200);
      const body = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${listed.map((key) => `<url><loc>http://${request.headers.host}${key}</loc></url>`).join("")}</urlset>`;
      const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
      if (request.headers["if-none-match"] === etag) return send(304, "", { etag });
      return send(200, body, { "content-type": "application/xml", etag });
    }
    const page = pages[url.pathname];
    if (!page || (page.status && page.status !== 200)) return send(page?.status ?? 404, "<html><title>Not found</title></html>", { "content-type": "text/html" });
    const body = html(url.pathname, page);
    const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
    const validators: Record<string, string> = page.noValidators ? {} : { etag, "last-modified": "Mon, 01 Dec 2026 10:00:00 GMT" };
    if (!page.noValidators && request.headers["if-none-match"] === etag) return send(304, "", validators);
    send(200, body, { "content-type": "text/html; charset=utf-8", ...validators });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return {
    address,
    hits,
    pageHits: () => hits.filter((hit) => hit.path !== "/robots.txt" && hit.path !== "/sitemap.xml"),
    reset: () => hits.splice(0),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** A site of n pages: the home page links to the first ten, each page to the next few. */
function manyPages(n: number, extra: Record<string, TestPage> = {}): Record<string, TestPage> {
  const pages: Record<string, TestPage> = { "/": { title: "Home", links: Array.from({ length: Math.min(10, n) }, (_, index) => `/p/${index}`), jsonLd: true } };
  for (let index = 0; index < n; index++) pages[`/p/${index}`] = { links: [1, 2, 3].map((step) => `/p/${(index * 3 + step) % n}`) };
  return { ...pages, ...extra };
}

const real = httpFetcher({ allowLocal: true });
const work = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-crawl-"));
after(() => fs.rmSync(work, { recursive: true, force: true }));

describe("a crawl kept on file", () => {
  test("a second crawl of an unchanged site fetches almost nothing", async () => {
    const site = await testSite(manyPages(60));
    try {
      const first = await crawlSite(site.address, { fetch: real, local: true });
      assert.equal(first.pages.filter((page) => page.status === 200).length, 61);
      const firstBytes = site.hits.reduce((sum, hit) => sum + hit.bytes, 0);
      site.reset();
      const second = await crawlSite(site.address, { fetch: real, local: true, previous: parseCrawl(crawlLines(first).join("\n")) });
      const secondBytes = site.hits.reduce((sum, hit) => sum + hit.bytes, 0);
      assert.equal(second.pages.length, first.pages.length);
      // Every page but the home page (always read in full) answers "not modified".
      assert.equal(second.pages.filter((page) => page.unchanged).length, 60);
      assert.ok(secondBytes < firstBytes * 0.05, `second crawl sent ${secondBytes} bytes, the first ${firstBytes}`);
      assert.equal(second.requests!.notModified, 60);
      // The crawlers' checks of the home page reuse this crawl's copy: not "unchanged since the last crawl".
      assert.equal(first.requests!.notModified, 0);
      // What was read before is kept: the same titles, links and fingerprints.
      for (const page of second.pages) {
        const earlier = first.pages.find((item) => item.url === page.url)!;
        assert.deepEqual(page.facts?.titles, earlier.facts?.titles);
        assert.equal(page.facts?.fingerprint, earlier.facts?.fingerprint);
      }
      assert.deepEqual(second.linkedFrom, first.linkedFrom);
      assert.deepEqual(crawlChanges(first, second).changes, []);
    } finally {
      await site.close();
    }
  });

  test("pages read by an older version of the kit are read again in full", async () => {
    const site = await testSite(manyPages(10));
    try {
      const first = await crawlSite(site.address, { fetch: real, local: true });
      const older = parseCrawl(crawlLines(first).join("\n"));
      for (const page of older.pages) if (page.facts) page.facts.version = FACTS_VERSION - 1;
      const second = await crawlSite(site.address, { fetch: real, local: true, previous: older });
      assert.equal(second.pages.filter((page) => page.unchanged).length, 0);
      assert.equal(second.requests!.notModified, 0);
      assert.ok(second.pages.every((page) => !page.facts || page.facts.version === FACTS_VERSION));
    } finally {
      await site.close();
    }
  });

  test("a page turned noindex leads what changed; a page gone, one broken and one new follow", async () => {
    const pages = manyPages(30);
    const site = await testSite(pages);
    try {
      const first = await auditSite(site.address, {});
      const previous = parseCrawl(crawlLines(first.crawl).join("\n"));
      pages["/p/7"] = { ...pages["/p/7"], noindex: true };
      pages["/p/12"] = { status: 404 };
      pages["/p/13"] = { ...pages["/p/13"], status: 500 };
      pages["/p/0"] = { ...pages["/p/0"], links: [...(pages["/p/0"].links ?? []), "/fresh"] };
      pages["/fresh"] = { title: "Fresh" };
      const second = await auditSite(site.address, { previous });
      const changes = second.result.changes!;
      assert.deepEqual(changes.changes[0], { kind: "hidden", url: `${site.address}p/7`, detail: "now tells search engines not to index it (noindex)" });
      assert.deepEqual(
        changes.changes.map((change) => [change.kind, change.url.replace(site.address, "/")]).filter(([kind]) => kind !== "changed"),
        [["hidden", "/p/7"], ["broken", "/p/13"], ["gone", "/p/12"], ["new", "/fresh"]],
      );
      const report = auditMarkdown(second.result);
      assert.ok(report.indexOf("## What changed since") < report.indexOf("## Readiness"), "what changed opens the report");
      assert.match(report, /Now hidden from search engines: 1\*\*\n {2}- \/p\/7: now tells search engines not to index it/);
      // And back again: the next crawl says it's fixed.
      pages["/p/7"] = { ...pages["/p/7"], noindex: false };
      const third = await auditSite(site.address, { previous: second.crawl });
      assert.ok(third.result.changes!.changes.some((change) => change.kind === "back" && change.url.endsWith("/p/7")));
    } finally {
      await site.close();
    }
  });

  test("pages the last crawl found are checked again, even when nothing links to them now", async () => {
    const pages = manyPages(5, { "/old": { title: "Old" } });
    pages["/"].links!.push("/old");
    const site = await testSite(pages);
    try {
      const first = await crawlSite(site.address, { fetch: real, local: true });
      pages["/"].links = pages["/"].links!.filter((href) => href !== "/old");
      delete pages["/old"];
      const second = await crawlSite(site.address, { fetch: real, local: true, previous: first });
      const old = second.pages.find((page) => page.url.endsWith("/old"))!;
      assert.equal(old.source, "earlier crawl");
      assert.equal(old.status, 404);
      // The home page lost its link, so its content changed too.
      assert.deepEqual(crawlChanges(first, second).changes.map((change) => [change.kind, new URL(change.url).pathname]), [["gone", "/old"], ["changed", "/"]]);
    } finally {
      await site.close();
    }
  });
});

describe("bigger sites, politely", () => {
  test("a 1,000-page site, within its pace: never faster than the requests a second it's given", async () => {
    const site = await testSite(manyPages(999));
    try {
      const perSecond = 250;
      const started = Date.now();
      const crawl = await crawlSite(site.address, { fetch: real, local: true, maxPages: 1000, perSecond });
      const seconds = (Date.now() - started) / 1000;
      assert.equal(crawl.pages.length, 1000);
      assert.equal(crawl.notFetched, 0);
      assert.equal(crawl.requests!.stopped, null);
      // ~1,010 requests at 250 a second take at least 4 seconds; in any one second, no more than the pace (and the four already on their way).
      assert.ok(seconds >= 3.9, `took ${seconds} s`);
      const times = site.hits.map((hit) => hit.at).sort((a, b) => a - b);
      let most = 0;
      for (let start = 0, end = 0; end < times.length; end++) {
        while (times[end] - times[start] >= 1000) start++;
        most = Math.max(most, end - start + 1);
      }
      assert.ok(most <= perSecond + 8, `${most} requests in one second`);
    } finally {
      await site.close();
    }
  });

  test("it stops at its time limit and says so", async () => {
    const site = await testSite(manyPages(400));
    try {
      const result = await auditSite(site.address, { maxPages: 400, perSecond: 100, timeLimitMs: 1000 });
      assert.equal(result.crawl.requests!.stopped, "time");
      assert.ok(result.crawl.pages.length < 200, `${result.crawl.pages.length} pages`);
      assert.ok(result.result.notes.some((note) => /stopped at its time limit/.test(note)));
    } finally {
      await site.close();
    }
  });

  test("when the server asks it to slow down, it waits as told and goes on at half the pace", async () => {
    const site = await testSite(manyPages(20), { tooFast: (where, count) => (where === "/p/5" && count === 1 ? 1 : null) });
    try {
      const crawl = await crawlSite(site.address, { fetch: real, local: true, perSecond: 50 });
      const tries = site.hits.filter((hit) => hit.path === "/p/5");
      assert.deepEqual(tries.map((hit) => hit.status), [429, 200]);
      assert.ok(tries[1].at - tries[0].at >= 950, "waited the second Retry-After asked for");
      assert.equal(crawl.pages.find((page) => page.url.endsWith("/p/5"))!.status, 200);
      assert.equal(crawl.requests!.slowDowns, 1);
      assert.equal(crawl.requests!.perSecond, 25);
    } finally {
      await site.close();
    }
  });

  test("a server that keeps refusing stops the crawl, rather than hammering it", async () => {
    let time = 0;
    const clock: CrawlClock = { now: () => time, sleep: async (ms) => void (time += ms) };
    const fetcher: AuditFetcher = async (url) => {
      const home = new URL(url).pathname === "/";
      const result: HttpResult = { url, finalUrl: url, status: home ? 200 : 429, headers: { "content-type": "text/html", "retry-after": "2" }, body: home ? html("/", { links: Array.from({ length: 10 }, (_, index) => `/p/${index}`) }) : "", redirects: [] };
      return result;
    };
    let made = 0;
    const counted: AuditFetcher = async (url, options) => (made++, fetcher(url, options));
    const crawl = await crawlSite("https://example.com/", { fetch: counted, clock, perSecond: 4, concurrency: 1 });
    assert.equal(crawl.requests!.stopped, "server");
    // robots.txt, the sitemap and five pages, each asked twice (once after waiting); then nothing more, not even the crawlers' check.
    assert.equal(crawl.requests!.slowDowns, 7);
    assert.equal(made, 1 + 6 * 2 + 1);
    assert.deepEqual(crawl.probes.crawlers, []);
  });

  test("over the limit, the pages that matter most come first", async () => {
    const pages = manyPages(40, { "/pricing": { title: "Pricing" }, "/about": { title: "About" } });
    pages["/"].links = [...Array.from({ length: 40 }, (_, index) => `/p/${index}`), "/pricing", "/about"];
    const site = await testSite(pages);
    try {
      const crawl = await crawlSite(site.address, { fetch: real, local: true, maxPages: 6 });
      const fetched = crawl.pages.map((page) => new URL(page.url).pathname);
      assert.ok(fetched.includes("/pricing") && fetched.includes("/about"), fetched.join(" "));
      assert.ok(crawl.notFetched > 30);
    } finally {
      await site.close();
    }
  });
});

describe("the file", () => {
  test("is read back as it was crawled, without the text the checks don't read", async () => {
    const site = await testSite(manyPages(8, { "/pricing": { title: "Pricing", words: 60 } }));
    try {
      const crawl = await crawlSite(site.address, { fetch: real, local: true });
      const workspace = path.join(work, "roundtrip");
      const file = saveCrawl(workspace, crawl, new Date(2026, 11, 13));
      assert.equal(path.basename(file), "2026-12-13.jsonl");
      const lines = fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
      assert.equal(lines[0].kind, "crawl");
      const home = lines.find((line) => line.url === site.address);
      assert.deepEqual(home.facts.links.slice(0, 2), ["/p/0", "/p/1"], "links to the site's own pages are stored as paths");
      const loaded = latestCrawl(workspace)!;
      assert.equal(loaded.name, "2026-12-13");
      assert.deepEqual(loaded.crawl.linkedFrom, crawl.linkedFrom);
      assert.deepEqual(loaded.crawl.sitemapPages.sort(), [...crawl.sitemapPages].sort());
      for (const page of loaded.crawl.pages) {
        const original = crawl.pages.find((item) => item.url === page.url)!;
        assert.deepEqual(page.facts?.links, original.facts?.links);
        const keeps = /\/(pricing)?$/.test(new URL(page.url).pathname);
        assert.equal(Boolean(page.facts?.visibleText), keeps, page.url);
      }
    } finally {
      await site.close();
    }
  });

  test("keeps the last three crawls; a bundle takes only the latest", () => {
    const workspace = path.join(work, "keep");
    const crawl = parseCrawl(JSON.stringify({ kind: "crawl", format: 1, site: "https://example.com/", local: false, startedAt: "2026-12-01T00:00:00Z", robots: { state: "missing", status: 404 }, sitemaps: [], notFetched: 0, probes: { browser: { token: "browser", status: 200, challenge: false, words: 10 }, crawlers: [] }, httpRedirect: null }));
    for (const day of [1, 2, 3, 4, 5]) saveCrawl(workspace, crawl, new Date(2026, 11, day));
    assert.deepEqual(fs.readdirSync(path.join(workspace, "crawl")).sort(), ["2026-12-03.jsonl", "2026-12-04.jsonl", "2026-12-05.jsonl"]);
    assert.deepEqual(bundleFiles(workspace).files, ["crawl/2026-12-05.jsonl"]);
    assert.equal(latestCrawl(workspace, { before: "2026-12-05" })!.name, "2026-12-04");
  });
});

/** A workspace for the test site, with the audit on Sundays and the given answerkit.yaml lines added. */
function auditedWorkspace(name: string, site: string, extra = "") {
  const dir = path.join(work, name);
  initWorkspace(dir, { site });
  const settings = path.join(dir, "answerkit.yaml");
  fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace("  # audit: [sunday]", "  audit: [sunday]") + extra);
  return dir;
}
const sunday = new Date(2026, 11, 13, 9);

describe("the crawl's size and reach, as answerkit.yaml and the run give them", () => {
  test("audit: pages: sets how many pages the run's crawl reads", async () => {
    const site = await testSite(manyPages(40));
    try {
      const dir = auditedWorkspace("size", site.address, "audit:\n  pages: 6\n");
      const run = await runScheduled(dir, { now: sunday, envFile: null, auditFetch: real });
      assert.equal(run.steps.find((step) => step.job === "audit")?.outcome, "done");
      assert.equal(latestCrawl(dir)!.crawl.pages.length, 6);
    } finally {
      await site.close();
    }
  });

  test("only: the audit alone (a service's \"check again\"), its crawl saying how far it has got; the rest of the day's run waits", async () => {
    const site = await testSite(manyPages(12));
    try {
      const dir = auditedWorkspace("only", site.address, "audit:\n  pages: 6\n");
      const counts: number[] = [];
      const run = await runScheduled(dir, { now: sunday, envFile: null, auditFetch: real, only: ["audit"], onAuditPage: (pages) => counts.push(pages) });
      assert.deepEqual(run.steps.map((step) => `${step.job} ${step.outcome}`), ["audit done"], "no pages looked for live, no llms.txt");
      assert.equal(counts.at(-1), latestCrawl(dir)!.crawl.pages.length);
      assert.ok(counts.length >= 6);
      // The audit is done for the day; what it made due (llms.txt) comes with the rest.
      assert.deepEqual((await runScheduled(dir, { now: sunday, envFile: null, auditFetch: real, only: ["audit"] })).steps, [], "audited today already");
      const again = await runScheduled(dir, { now: sunday, envFile: null, auditFetch: real, only: ["audit"], auditNow: true });
      assert.deepEqual(again.steps.map((step) => step.job), ["audit"], "asked for, it audits again");
      const rest = await runScheduled(dir, { now: sunday, envFile: null, auditFetch: real, only: ["llms"] });
      assert.deepEqual(rest.steps.map((step) => step.job), ["llms"]);
    } finally {
      await site.close();
    }
  });

  test("a crawl stopped at its time limit is carried on: what it read isn't asked for again", async () => {
    const site = await testSite(manyPages(120));
    try {
      let time = 0;
      const clock: CrawlClock = { now: () => time, sleep: async (ms) => void (time += ms) };
      const slow: AuditFetcher = async (url, options) => {
        time += 1000;
        return real(url, options);
      };
      const first = await crawlSite(site.address, { fetch: slow, local: true, clock, timeLimitMs: 40_000 });
      assert.equal(first.requests!.stopped, "time");
      const read = first.pages.filter((page) => page.url !== site.address).map((page) => new URL(page.url).pathname);
      assert.ok(read.length > 10 && first.pages.length < 121, `${first.pages.length} pages`);
      site.reset();
      const second = await crawlSite(site.address, { fetch: real, local: true, carryOn: parseCrawl(crawlLines(first).join("\n")) });
      assert.equal(second.requests!.stopped, null);
      assert.equal(second.pages.filter((page) => page.status === 200).length, 121);
      assert.equal(second.requests!.carried, read.length);
      const asked = new Set(site.pageHits().map((hit) => hit.path));
      for (const pathname of read) assert.ok(!asked.has(pathname), `${pathname} asked for again`);
      // Only a crawl of the same site is carried on.
      const other = await crawlSite(site.address, { fetch: real, local: true, carryOn: { ...first, site: "https://example.com/" } });
      assert.equal(other.requests!.carried ?? 0, 0);
    } finally {
      await site.close();
    }
  });

  test("a run with a deadline stops its crawl in time; the next run, whatever its day, carries on and makes the audit", async () => {
    const site = await testSite(manyPages(80));
    try {
      const dir = auditedWorkspace("carry-on", site.address);
      const unfinished = path.join(dir, "crawl", "unfinished.jsonl");
      let time = 0;
      const clock: CrawlClock = { now: () => time, sleep: async (ms) => void (time += ms) };
      const slow: AuditFetcher = async (url, options) => {
        time += 1000;
        return real(url, options);
      };
      // 45 seconds are kept for the rest of the run; the crawl gets about 40 on its clock.
      const first = await runScheduled(dir, { now: sunday, envFile: null, auditFetch: slow, crawlClock: clock, deadline: new Date(Date.now() + 85_000) });
      const stopped = first.steps.find((step) => step.job === "audit");
      assert.equal(stopped?.outcome, "stopped");
      assert.match(stopped?.detail ?? "", /reached this run's time limit after \d+ page\(s\); the next run carries on/);
      assert.ok(fs.existsSync(unfinished));
      assert.equal(latestCrawl(dir), null, "no crawl of record until it's whole");
      assert.equal(latestAudit(dir), null);
      assert.deepEqual(bundleFiles(dir).files.filter((file) => file.startsWith("crawl/")), [], "nor in a bundle");
      const read = new Set(parseCrawl(fs.readFileSync(unfinished, "utf8")).pages.map((page) => new URL(page.url).pathname).filter((pathname) => pathname !== "/"));
      assert.ok(read.size > 10, `${read.size} pages read`);

      // Too little time left: the audit waits for the next run.
      const late = await runScheduled(dir, { now: sunday, envFile: null, auditFetch: real, deadline: new Date(Date.now() + 50_000) });
      assert.match(late.steps.find((step) => step.job === "audit")?.detail ?? "", /no time left in this run; the next run audits/);

      // Tuesday isn't an audit day, but the unfinished crawl is carried on and the audit made.
      site.reset();
      const tuesday = new Date(2026, 11, 15, 9);
      const next = await runScheduled(dir, { now: tuesday, envFile: null, auditFetch: real });
      const done = next.steps.find((step) => step.job === "audit");
      assert.equal(done?.outcome, "done");
      assert.match(done?.detail ?? "", /\d+ page\(s\) carried on from an earlier run/);
      assert.equal(latestCrawl(dir)!.crawl.pages.filter((page) => page.status === 200).length, 81);
      assert.ok(latestAudit(dir)!.result.notes.some((note) => /read by an earlier run, which stopped at its time limit/.test(note)));
      assert.ok(!fs.existsSync(unfinished));
      // Every page the stopped run read is taken as read (llms.txt, rebuilt after the audit, reads some pages itself).
      assert.equal(latestCrawl(dir)!.crawl.requests!.carried, read.size);

      // With nothing unfinished, a day that isn't an audit day has none.
      const wednesday = new Date(2026, 11, 16, 9);
      assert.ok(!(await runScheduled(dir, { now: wednesday, envFile: null, auditFetch: real })).steps.some((step) => step.job === "audit"));
    } finally {
      await site.close();
    }
  });

  test("a service crawling other people's sites (publicOnly): one on this computer is refused before any request reaches it", async () => {
    const site = await testSite(manyPages(10));
    try {
      // The audit, even with a fetcher that could reach it.
      await assert.rejects(auditSite(site.address, { publicOnly: true }), /is on this computer, which this audit doesn't reach/);
      await assert.rejects(auditSite(site.address, { publicOnly: true, fetch: real }), /is on this computer/);
      await assert.rejects(auditSite("https://example.com:8443/", { publicOnly: true, fetch: real }), /isn't on the usual port/);
      assert.equal(site.hits.length, 0);

      // The run: the audit step fails and says why; nothing reaches the site.
      const dir = auditedWorkspace("public-only", site.address);
      const run = await runScheduled(dir, { now: sunday, envFile: null, publicOnly: true });
      const step = run.steps.find((item) => item.job === "audit");
      assert.equal(step?.outcome, "failed");
      assert.match(step?.detail ?? "", /is on this computer/);
      assert.equal(site.hits.length, 0);

      // llms.txt, from a crawl already on file: its links and pages aren't fetched either.
      saveCrawl(dir, await crawlSite(site.address, { fetch: real, local: true }), sunday);
      site.reset();
      await refreshLlms(dir, { now: sunday, publicOnly: true });
      assert.equal(site.hits.length, 0, "publicOnly: nothing fetched");
      await refreshLlms(dir, { now: sunday });
      assert.ok(site.hits.length > 0, "without it, a site on this computer is read");
    } finally {
      await site.close();
    }
  });

  test("an address written as numbers is checked before the request; another port is refused with usualPort", async () => {
    const site = await testSite(manyPages(2));
    try {
      const port = new URL(site.address).port;
      for (const address of [site.address, `http://[::ffff:127.0.0.1]:${port}/`, `http://2130706433:${port}/`]) {
        const result = await httpFetcher()(address);
        assert.equal(result.status, 0, address);
        assert.equal(result.error, "a private or local address", address);
      }
      const other = await httpFetcher({ allowLocal: true, usualPort: true })(site.address);
      assert.equal(other.error, "not on the usual port");
      assert.equal(site.hits.length, 0);
    } finally {
      await site.close();
    }
  });

  test("private addresses, as names resolve to them and as web addresses write them", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.0.1", "::1", "::", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "::7f00:1", "64:ff9b::7f00:1", "fc00::1", "fd12::1", "fe80::1", "ff02::1"]) {
      assert.equal(isPrivateAddress(address), true, address);
    }
    for (const address of ["93.184.215.14", "2606:4700::6810:84e5", "2a00:1450:4001:80b::200e", "::ffff:5db8:d70e"]) {
      assert.equal(isPrivateAddress(address), false, address);
    }
  });
});
