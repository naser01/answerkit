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
import { auditMarkdown, auditSite } from "../src/audit/audit.ts";
import { crawlSite, type CrawlClock } from "../src/audit/crawl.ts";
import { httpFetcher, type AuditFetcher, type HttpResult } from "../src/audit/http.ts";
import { FACTS_VERSION } from "../src/audit/page.ts";
import { crawlChanges, crawlLines, latestCrawl, parseCrawl, saveCrawl } from "../src/audit/store.ts";
import { bundleFiles } from "../src/hosted/bundle.ts";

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
