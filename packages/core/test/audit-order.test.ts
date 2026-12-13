import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { auditMarkdown, auditSite, saveAudit, type AuditResult } from "../src/audit/audit.ts";
import type { AuditFetcher, HttpResult } from "../src/audit/http.ts";
import { matchKey, orderFindings, templateOf } from "../src/audit/order.ts";
import type { SearchAuditPost } from "../src/audit/search.ts";
import { fixQueue, loadFixes, syncFixes } from "../src/fixes/fixes.ts";

/*
 * The fix list in order of what is at stake (A16): a site with planted
 * faults and planted Search Console data.
 *
 *   /about              noindex: a key page with few visits
 *   /guides/big-guide   noindex while still in the sitemap: most of the
 *                       site's visits from Google
 *   /services           no main heading
 *   /blog/post-1 .. 8   no main heading: one template
 */

const S = "https://order.test";
const POSTS = Array.from({ length: 8 }, (_, index) => `/blog/post-${index + 1}`);
const words = (count: number, seed: string) => Array.from({ length: count }, (_, index) => `${seed}${index % 7 === 0 ? "." : ""}`).join(" ");
function page(options: { title: string; h1?: string | null; robots?: string; links?: string[]; extra?: string }) {
  const h1 = options.h1 === null ? "" : `<h1>${options.h1 ?? options.title}</h1>`;
  const robots = options.robots ? `<meta name="robots" content="${options.robots}">` : "";
  const links = (options.links ?? ["/"]).map((href) => `<a href="${href}">link</a>`).join(" ");
  return `<!doctype html><html lang="en"><head><title>${options.title}</title><meta name="description" content="What ${options.title} offers.">${robots}</head><body><nav>${links}</nav><main>${h1}<p>${words(300, options.title.replace(/\W/g, "").toLowerCase())}${options.extra ?? ""}</p></main></body></html>`;
}

function site(options: { blogHeadings?: boolean } = {}): Record<string, string | { location: string } | { type: string; body: string }> {
  const all = ["/", "/about", "/pricing", "/services", "/guides/big-guide", ...POSTS];
  return {
    [`${S}/robots.txt`]: { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${S}/sitemap.xml\n` },
    [`${S}/sitemap.xml`]: { type: "application/xml", body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${all.map((p) => `<url><loc>${S}${p}</loc></url>`).join("")}</urlset>` },
    "http://order.test/": { location: `${S}/` },
    [`${S}/`]: page({ title: "Order test home", links: ["/about", "/pricing", "/services", "/guides/big-guide", ...POSTS] }),
    [`${S}/about`]: page({ title: "About Order", robots: "noindex" }),
    [`${S}/pricing`]: page({ title: "Pricing", extra: " Plans from $29 a month." }),
    [`${S}/services`]: page({ title: "Services", h1: null }),
    [`${S}/guides/big-guide`]: page({ title: "The big guide", robots: "noindex" }),
    ...Object.fromEntries(POSTS.map((p, index) => [`${S}${p}`, page({ title: `Post number ${index + 1}`, h1: options.blogHeadings ? undefined : null })])),
  };
}

function fetcher(routes: ReturnType<typeof site>): AuditFetcher {
  return async (input: string): Promise<HttpResult> => {
    const redirects: HttpResult["redirects"] = [];
    let url = input;
    for (let hop = 0; hop < 5; hop++) {
      const route = routes[url];
      if (route && typeof route === "object" && "location" in route) {
        redirects.push({ url, status: 301 });
        url = route.location;
        continue;
      }
      if (route === undefined) return { url: input, finalUrl: url, status: 404, headers: { "content-type": "text/html" }, body: "<title>Not found</title>", redirects };
      const body = typeof route === "string" ? route : route.body;
      const type = typeof route === "string" ? "text/html; charset=utf-8" : route.type;
      return { url: input, finalUrl: url, status: 200, headers: { "content-type": type }, body, redirects };
    }
    return { url: input, finalUrl: url, status: 0, headers: {}, body: "", redirects, error: "too many redirects" };
  };
}

/** Search Console for the last 28 days (and the 28 before): the guide brings most visits. */
const SEARCH_NOW: Record<string, [number, number]> = { "/": [300, 10_000], "/guides/big-guide": [900, 30_000], "/about": [2, 100], "/blog/post-1": [5, 400] };
const searchPost: SearchAuditPost = async (url, body) => {
  const request = body as { dimensions?: string[]; startDate?: string };
  if (url.includes("urlInspection")) return { inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed" } } };
  const dimensions = request.dimensions?.join(",");
  if (dimensions === "page") return { rows: Object.entries(SEARCH_NOW).map(([p, [clicks, impressions]]) => ({ keys: [`${S}${p}`], clicks, impressions, position: 4 })) };
  if (dimensions === "page,query") return { rows: [{ keys: [`${S}/guides/big-guide`, "how to order"], clicks: 500, impressions: 12_000, position: 3 }] };
  return { rows: [] };
};

const NOW = new Date("2026-12-10T12:00:00Z");
const audit = (options: { search?: boolean; blogHeadings?: boolean; now?: Date } = {}) =>
  auditSite(S, { fetch: fetcher(site(options)), now: options.now ?? NOW, ...(options.search === false ? {} : { searchConsole: "sc-domain:order.test", searchPost }) }).then((done) => done.result);

describe("the fix list in order of what is at stake", () => {
  test("it opens with the fault that has the most visits at stake, with its numbers", async () => {
    const result = await audit();
    const order = result.order!;
    assert.equal(order.basis, "search");
    assert.match(order.explanation, /visits from Google in the last 28 days/);
    const [first, second] = order.items;
    // The guide outweighs a key page: 900 visits and 30,000 showings against 2 and 100.
    assert.equal(first.finding, "noindex-in-sitemap");
    assert.deepEqual(first.pages.map((item) => item.url), [`${S}/guides/big-guide`]);
    assert.equal(first.stake.text, "This page was shown 30,000 times in Google Search and visited 900 times in the last 28 days.");
    assert.equal(first.stake.clicks, 900);
    assert.equal(first.badness, "unfindable");
    assert.equal(second.finding, "noindex-key-pages");
    assert.equal(second.stake.text, "The about page was shown 100 times in Google Search and visited 2 times in the last 28 days.");
    assert.ok(first.score > second.score);
    // Every item says what is at stake, how bad it is, who can fix it and how to confirm the fix.
    for (const item of order.items) {
      assert.ok(item.stake.text.length > 20, item.id);
      assert.ok(item.confirm && item.fix && item.effort, item.id);
    }
    const scores = order.items.map((item) => item.score);
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  });

  test("a template fault is one item, the other pages with it another", async () => {
    const result = await audit();
    const h1 = result.order!.items.filter((item) => item.finding === "h1-missing");
    assert.deepEqual(h1.map((item) => item.scope).sort(), ["pages", "template"]);
    const template = h1.find((item) => item.scope === "template")!;
    assert.equal(template.id, "h1-missing:template:/blog/*");
    assert.equal(template.pages.length, 8);
    assert.match(template.title, /All 8 pages under \/blog\/ share a template: fix it there once\.$/);
    assert.match(template.stake.text, /^These 8 pages were shown 400 times in Google Search and visited 5 times/);
    assert.deepEqual(h1.find((item) => item.scope === "pages")!.pages.map((item) => item.url), [`${S}/services`]);
    // In the fix queue the template is one fix, not eight.
    const queue = fixQueue(result);
    const blog = queue.filter((item) => item.finding === "h1-missing");
    assert.deepEqual(blog.map((item) => item.id).sort(), [`h1-missing:${S}/services`, "h1-missing:template:/blog/*"].sort());
    assert.equal(blog.find((item) => item.url === null)!.detail, "8 pages under /blog/, sharing a template");
    assert.equal(queue[0].id, `noindex-in-sitemap:${S}/guides/big-guide`);
  });

  test("with no search data the list follows the site's shape, and the report says so", async () => {
    const result = await audit({ search: false });
    const order = result.order!;
    assert.equal(order.basis, "site");
    assert.match(order.explanation, /as there is no search data/);
    assert.match(order.explanation, /search_console in answerkit\.yaml/);
    // Now the key page leads: nothing says the guide matters more.
    assert.equal(order.items[0].finding, "noindex-key-pages");
    assert.equal(order.items[0].stake.text, "The about page is linked from 1 other page.");
    assert.equal(order.items[0].stake.clicks, null);
  });

  test("Search Console connected but no visits yet: the order says so, and a group's links count its own pages", async () => {
    const empty: SearchAuditPost = async (url) => (url.includes("urlInspection") ? { inspectionResult: { indexStatusResult: { verdict: "NEUTRAL", coverageState: "URL is unknown to Google" } } } : { rows: [] });
    const result = (await auditSite(S, { fetch: fetcher(site()), now: NOW, searchConsole: "sc-domain:order.test", searchPost: empty })).result;
    assert.equal(result.order!.basis, "site");
    assert.match(result.order!.explanation, /as Search Console has no visits or showings for the site in the last 28 days/);
    assert.doesNotMatch(result.order!.explanation, /search_console in answerkit\.yaml/);
    // Every page unknown to Google: the group is most of the site, and its pages link to each other.
    const unindexed = result.order!.items.find((item) => item.finding === "not-indexed")!;
    assert.match(unindexed.stake.text, /^These \d+ pages \(with the home, pricing, service pages\) are linked from \d+ pages on the site\.$/);
    // Pages the site itself marks noindex aren't asked about: they aren't missing from Google.
    const listed = result.findings.find((finding) => finding.id === "not-indexed")!.pages.map((page) => page.url);
    assert.ok(!listed.includes(`${S}/about`) && !listed.includes(`${S}/guides/big-guide`), listed.join(" "));
  });

  test("the report opens with what to fix first, the rest after", async () => {
    const result = await audit();
    const markdown = auditMarkdown(result, "audit/2026-12-10.json");
    const first = markdown.indexOf("## What to fix first");
    assert.ok(first > 0);
    assert.ok(first < markdown.indexOf("## Readiness"), "what to fix first comes before the scores");
    assert.ok(markdown.includes("**At stake:** This page was shown 30,000 times in Google Search and visited 900 times in the last 28 days."));
    assert.ok(markdown.includes("**To confirm:** In Search Console, inspect the address"));
    assert.ok(markdown.includes(result.order!.explanation));
    if (result.order!.items.length > 5) assert.ok(markdown.indexOf("## The rest of the fix list") > first);
    assert.ok(!markdown.includes("## Fix list"));
    // An audit saved before the order existed still reads.
    const older = auditMarkdown({ ...result, order: undefined } as AuditResult, "audit/x.json");
    assert.ok(older.includes("## Fix list") && !older.includes("## What to fix first"));
  });

  test("AI citations add to what is at stake", () => {
    const pages = [`${S}/`, `${S}/a/x`, `${S}/a/y`].map((url, index) => ({ url, status: 200, kind: index ? "other" : "home", words: 300 }));
    const finding = { id: "title-missing", severity: "medium", title: "No title.", why: "", fix: "", pages: [{ url: `${S}/a/x` }, { url: `${S}/a/y` }] };
    const crawl = { site: `${S}/`, linkedFrom: {}, pages: pages.map((item, depth) => ({ url: item.url, finalUrl: item.url, depth: depth ? 1 : 0 })) };
    const plain = orderFindings({ findings: [finding], pages, crawl, search: null } as never);
    const cited = orderFindings({ findings: [finding], pages, crawl, search: null, cited: new Map([[matchKey(`${S}/a/y/`), 3]]) } as never);
    assert.ok(cited.items[0].stake.points > plain.items[0].stake.points);
    assert.match(cited.items[0].stake.text, /cited 3 times by AI answers in the last check/);
    assert.match(cited.explanation, /the times AI answers cited it/);
    assert.deepEqual(cited.items[0].pages.map((item) => item.url), [`${S}/a/y`, `${S}/a/x`], "the cited page first");
    assert.equal(templateOf(`${S}/pricing`), null);
    assert.equal(matchKey("https://www.Order.test/a/"), "order.test/a");
  });
});

describe("the fix queue follows the order", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-order-"));
  after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const day = (date: string) => new Date(`${date}T12:00:00Z`);

  test("a page's fix moves into its template's without being called done; done when the fault is gone", async () => {
    // An audit from before the order: one fix per blog page, most severe first.
    const before = await audit({ now: day("2026-12-01") });
    saveAudit(workspace, { ...before, order: undefined }, day("2026-12-01"));
    syncFixes(workspace, day("2026-12-01"));
    let data = loadFixes(workspace);
    const post = `h1-missing:${S}/blog/post-2`;
    assert.ok(data.fixes.some((record) => record.id === post));
    data.fixes.find((record) => record.id === post)!.status = "sent";
    fs.writeFileSync(path.join(workspace, "fixes", "fixes.json"), JSON.stringify(data));

    // The next audit has the order: the blog is one template fix.
    saveAudit(workspace, await audit({ now: day("2026-12-08") }), day("2026-12-08"));
    const second = syncFixes(workspace, day("2026-12-08"));
    data = loadFixes(workspace);
    assert.equal(second.done, 0, "nothing was fixed");
    assert.equal(data.fixes.find((record) => record.id === post)!.status, "sent", "the page sent still waits");
    assert.ok(!data.fixes.some((record) => record.status === "open" && record.id.startsWith(`h1-missing:${S}/blog/`)), "the pages' open fixes gave way to the template's");
    assert.equal(data.fixes.filter((record) => record.id === "h1-missing:template:/blog/*").length, 1);
    assert.equal(data.fixes.find((record) => record.status === "open")!.id, `noindex-in-sitemap:${S}/guides/big-guide`, "the next fix is the one with most at stake");

    // The blog gets its headings: the page sent and the template are done.
    saveAudit(workspace, await audit({ blogHeadings: true, now: day("2026-12-15") }), day("2026-12-15"));
    const third = syncFixes(workspace, day("2026-12-15"));
    data = loadFixes(workspace);
    assert.equal(data.fixes.find((record) => record.id === post)!.status, "done");
    assert.equal(data.fixes.find((record) => record.id === "h1-missing:template:/blog/*")!.status, "done");
    assert.equal(data.fixes.find((record) => record.id === `h1-missing:${S}/services`)!.status, "open", "/services still has no heading");
    assert.ok(third.done >= 2);
  });
});
