import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { auditHistory, auditSite, latestAudit, saveAudit } from "../src/audit/audit.ts";
import type { AuditFetcher, HttpResult } from "../src/audit/http.ts";
import type { SearchAuditPost } from "../src/audit/search.ts";
import { fixesMatching, loadFixes, REPOSITORY_FIXES, setFixStatus, syncFixes } from "../src/fixes/fixes.ts";
import { LLMS_DIR, LLMS_FILES } from "../src/llms/build.ts";
import { llmsStatus } from "../src/llms/send.ts";
import { CmsError, removeFromWebflow, removeFromWordPress } from "../src/publishing/cms.ts";
import { runScheduled } from "../src/unattended/run.ts";
import { initWorkspace } from "../src/workspace/init.ts";

/*
 * What a site-health screen needs from the kit (hosted's C5): a fix
 * marked done by hand that only a newer audit confirms or opens again,
 * fixes named by their exact id, the score over past audits, the crawl's
 * progress, where llms.txt stands without rebuilding it, taking a test
 * draft back out of WordPress or Webflow, and Search Console read by the
 * run's audit as `answerkit audit` reads it.
 *
 *   /services   no main heading, until the second site gets one
 *   /blog/1..3  no main heading
 */

const S = "https://health.test";
const POSTS = ["/blog/post-1", "/blog/post-2", "/blog/post-3"];
const words = (count: number, seed: string) => Array.from({ length: count }, (_, index) => `${seed}${index % 7 === 0 ? "." : ""}`).join(" ");
const page = (title: string, h1: boolean, links: string[] = ["/"]) =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="What ${title} offers."></head><body><nav>${links.map((href) => `<a href="${href}">link</a>`).join(" ")}</nav><main>${h1 ? `<h1>${title}</h1>` : ""}<p>${words(300, title.replace(/\W/g, "").toLowerCase())}</p></main></body></html>`;

function site(options: { servicesHeading?: boolean } = {}): Record<string, { type: string; body: string }> {
  const all = ["/", "/services", ...POSTS];
  const html = (body: string) => ({ type: "text/html; charset=utf-8", body });
  return {
    [`${S}/robots.txt`]: { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${S}/sitemap.xml\n` },
    [`${S}/sitemap.xml`]: { type: "application/xml", body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${all.map((p) => `<url><loc>${S}${p}</loc></url>`).join("")}</urlset>` },
    [`${S}/`]: html(page("Health test home", true, ["/services", ...POSTS])),
    [`${S}/services`]: html(page("Services", Boolean(options.servicesHeading))),
    ...Object.fromEntries(POSTS.map((p, index) => [`${S}${p}`, html(page(`Post number ${index + 1}`, false))])),
  };
}

function fetcher(routes: ReturnType<typeof site>): AuditFetcher {
  return async (url: string): Promise<HttpResult> => {
    const route = routes[url];
    if (!route) return { url, finalUrl: url, status: 404, headers: { "content-type": "text/html" }, body: "<title>Not found</title>", redirects: [] };
    return { url, finalUrl: url, status: 200, headers: { "content-type": route.type }, body: route.body, redirects: [] };
  };
}

const day = (date: string) => new Date(`${date}T12:00:00Z`);
const audit = (date: string, options: { servicesHeading?: boolean; onPage?: (pages: number) => void } = {}) =>
  auditSite(S, { fetch: fetcher(site(options)), now: day(date), onPage: options.onPage }).then((done) => done.result);

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-health-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
let counter = 0;
const workspace = () => {
  const dir = path.join(temp, `ws${++counter}`);
  fs.mkdirSync(dir);
  return dir;
};
const SERVICES = `h1-missing:${S}/services`;
const record = (dir: string, id: string) => loadFixes(dir).fixes.find((item) => item.id === id);

describe("a fix marked done by hand", () => {
  test("stays done while the audit is the same one, and a newer audit that no longer finds it confirms it", async () => {
    const dir = workspace();
    saveAudit(dir, await audit("2026-12-01"), day("2026-12-01"));
    syncFixes(dir, day("2026-12-01"));
    assert.equal(record(dir, SERVICES)?.status, "open");

    assert.equal(setFixStatus(dir, SERVICES, "done", day("2026-12-02"))?.status, "done");
    // The daily run, a fix made, the command's list: each brings the queue up to date with the same audit.
    syncFixes(dir, day("2026-12-03"));
    syncFixes(dir, day("2026-12-04"));
    assert.equal(record(dir, SERVICES)?.status, "done", "the same audit doesn't open it again");
    assert.equal(record(dir, SERVICES)?.doneAt, "2026-12-02");
    assert.equal(record(dir, SERVICES)?.confirmedAt, undefined, "nothing has confirmed it yet");

    saveAudit(dir, await audit("2026-12-08", { servicesHeading: true }), day("2026-12-08"));
    const synced = syncFixes(dir, day("2026-12-08"));
    assert.equal(record(dir, SERVICES)?.status, "done");
    assert.equal(record(dir, SERVICES)?.confirmedAt, "2026-12-08", "the newer audit no longer finds it");
    assert.equal(record(dir, SERVICES)?.doneAt, "2026-12-02", "still the day it was marked");
    assert.equal(synced.done, 0, "it was done already: the count is of fixes the audit found done");
  });

  test("a newer audit that still finds it opens it again, and says when", async () => {
    const dir = workspace();
    saveAudit(dir, await audit("2026-12-01"), day("2026-12-01"));
    syncFixes(dir, day("2026-12-01"));
    setFixStatus(dir, SERVICES, "done", day("2026-12-02"));
    saveAudit(dir, await audit("2026-12-08"), day("2026-12-08"));
    syncFixes(dir, day("2026-12-08"));
    const reopened = record(dir, SERVICES)!;
    assert.equal(reopened.status, "open");
    assert.equal(reopened.reopenedAt, "2026-12-08");
    assert.equal(reopened.doneAt, undefined);
    assert.equal(reopened.confirmedAt, undefined);

    // Marked done again: what the last audit said is cleared until the next one.
    setFixStatus(dir, SERVICES, "done", day("2026-12-09"));
    assert.equal(record(dir, SERVICES)?.reopenedAt, undefined);
  });

  test("one sent that a newer audit no longer finds is done and confirmed the same day", async () => {
    const dir = workspace();
    saveAudit(dir, await audit("2026-12-01"), day("2026-12-01"));
    syncFixes(dir, day("2026-12-01"));
    const data = loadFixes(dir);
    data.fixes.find((item) => item.id === SERVICES)!.status = "sent";
    fs.writeFileSync(path.join(dir, "fixes", "fixes.json"), JSON.stringify(data));
    saveAudit(dir, await audit("2026-12-08", { servicesHeading: true }), day("2026-12-08"));
    assert.equal(syncFixes(dir, day("2026-12-08")).done, 1);
    assert.deepEqual([record(dir, SERVICES)?.status, record(dir, SERVICES)?.doneAt, record(dir, SERVICES)?.confirmedAt], ["done", "2026-12-08", "2026-12-08"]);
  });

  test("dismissed, then brought back: open, with nothing left of being done", async () => {
    const dir = workspace();
    saveAudit(dir, await audit("2026-12-01"), day("2026-12-01"));
    syncFixes(dir, day("2026-12-01"));
    setFixStatus(dir, SERVICES, "done", day("2026-12-02"));
    setFixStatus(dir, SERVICES, "dismissed", day("2026-12-02"));
    syncFixes(dir, day("2026-12-03"));
    assert.equal(record(dir, SERVICES)?.status, "dismissed", "a dismissed fix stays dismissed");
    setFixStatus(dir, SERVICES, "open", day("2026-12-04"));
    assert.equal(record(dir, SERVICES)?.status, "open");
    assert.equal(record(dir, SERVICES)?.doneAt, undefined);
  });
});

describe("fixes are named by their exact id", () => {
  test("a prefix names nothing; fixesMatching gives a command line the choices", async () => {
    const dir = workspace();
    saveAudit(dir, await audit("2026-12-01"), day("2026-12-01"));
    syncFixes(dir, day("2026-12-01"));
    const ids = loadFixes(dir).fixes.map((item) => item.id);
    assert.ok(ids.includes(SERVICES) && ids.includes(`h1-missing:${S}/blog/post-1`), ids.join(", "));
    assert.equal(setFixStatus(dir, "h1-missing", "done"), null, "the start of several ids isn't any of them");
    assert.equal(setFixStatus(dir, "structured-data-none", "done"), null, "nor the start of only one");
    assert.ok(loadFixes(dir).fixes.every((item) => item.status === "open"), "nothing was changed");
    assert.deepEqual(fixesMatching(dir, `h1-missing:${S}/blog/post-`).map((item) => item.id), POSTS.map((p) => `h1-missing:${S}${p}`));
    assert.deepEqual(fixesMatching(dir, SERVICES).map((item) => item.id), [SERVICES]);
    assert.deepEqual(fixesMatching(dir, "structured-data-none").map((item) => item.id), [`structured-data-none:${S}/`]);
    assert.deepEqual(fixesMatching(dir, ""), []);
  });

  test("the findings a repository can take as a pull request are the ones makeFix changes there", () => {
    for (const id of ["robots-missing", "sitemap-missing", "title-long", "description-missing", "broken-pages", "structured-data-none"]) assert.ok(REPOSITORY_FIXES.has(id), id);
    for (const id of ["h1-missing", "noindex-in-sitemap", "llms-missing", "thin-content"]) assert.ok(!REPOSITORY_FIXES.has(id), id);
  });
});

describe("the score over past audits", () => {
  test("every audit on file, oldest first, with its score and counts; a broken file is left out", async () => {
    const dir = workspace();
    assert.deepEqual(auditHistory(dir), [], "no audits yet");
    saveAudit(dir, await audit("2026-12-01"), day("2026-12-01"));
    saveAudit(dir, await audit("2026-12-15", { servicesHeading: true }), day("2026-12-15"));
    saveAudit(dir, await audit("2026-12-08"), day("2026-12-08"));
    fs.writeFileSync(path.join(dir, "audit", "2026-12-20.json"), "{ not json");
    const history = auditHistory(dir);
    assert.deepEqual(history.map((item) => item.day), ["2026-12-01", "2026-12-08", "2026-12-15"]);
    assert.ok(history.every((item) => item.site === `${S}/` && item.pagesAudited === 5 && typeof item.counts.high === "number"));
    assert.ok(history[2].score >= history[1].score, `the heading added doesn't lower the score (${history.map((item) => item.score).join(", ")})`);
    assert.ok(history[2].findings <= history[1].findings);
  });
});

describe("the crawl says how far it has got", () => {
  test("after each page, a count that only goes up; a callback that throws doesn't stop the audit", async () => {
    const counts: number[] = [];
    const result = await audit("2026-12-01", { onPage: (pages) => counts.push(pages) });
    assert.ok(counts.length >= 5, counts.join(","));
    assert.ok(counts.every((count, index) => index === 0 || count >= counts[index - 1]), counts.join(","));
    assert.equal(counts.at(-1), result.pagesAudited);
    const thrown = await audit("2026-12-01", { onPage: () => { throw new Error("the display is gone"); } });
    assert.equal(thrown.pagesAudited, result.pagesAudited);
  });
});

describe("where llms.txt stands, from the files on hand", () => {
  const TEXT = `# Health test\n\n> A test.\n\n## Pages\n\n- [Services](${S}/services): what we do\n- [Post one](${S}/blog/post-1): the first post\n`;
  const withAudit = (dir: string, llms: { status: number; text: string | null }) => {
    fs.mkdirSync(path.join(dir, "audit"), { recursive: true });
    fs.writeFileSync(path.join(dir, "audit", "2026-12-08.json"), JSON.stringify({ format: 1, site: `${S}/`, score: 80, counts: {}, findings: [], agents: { llms: { url: `${S}/llms.txt`, ...llms }, llmsFull: { url: `${S}/llms-full.txt`, status: 404 }, doors: [], inRepository: [], requests: 2 } }));
  };

  test("nothing written and no audit: nothing to say", () => {
    assert.deepEqual(llmsStatus(workspace()), { writtenAt: null, due: null, links: 0, onSite: null });
  });

  test("written: when, its links, and whether the site serves this very file", () => {
    const dir = workspace();
    fs.mkdirSync(path.join(dir, LLMS_DIR), { recursive: true });
    fs.writeFileSync(path.join(dir, LLMS_DIR, LLMS_FILES.text), TEXT);
    fs.writeFileSync(path.join(dir, LLMS_DIR, LLMS_FILES.sources), JSON.stringify({ writtenAt: "2026-12-07T09:00:00.000Z", sources: [] }));
    withAudit(dir, { status: 200, text: `${TEXT}\n` });
    assert.deepEqual(llmsStatus(dir), { writtenAt: "2026-12-07T09:00:00.000Z", due: null, links: 2, onSite: { url: `${S}/llms.txt`, day: "2026-12-08", found: true, same: true } });
    withAudit(dir, { status: 200, text: "# Someone else's file\n" });
    assert.deepEqual(llmsStatus(dir).onSite, { url: `${S}/llms.txt`, day: "2026-12-08", found: true, same: false });
    withAudit(dir, { status: 404, text: null });
    assert.deepEqual(llmsStatus(dir).onSite, { url: `${S}/llms.txt`, day: "2026-12-08", found: false, same: false });
  });
});

describe("a test draft taken back out", () => {
  type Call = { url: string; method: string; auth: string | null };
  const recorder = (answers: Response[]) => {
    const calls: Call[] = [];
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? "GET", auth: new Headers(init?.headers).get("authorization") });
      return answers.shift() ?? new Response("{}", { status: 500 });
    }) as typeof fetch;
    return { calls, fetcher };
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  test("WordPress: deleted for good, past the bin; one already gone is no error; a refusal says to delete it by hand", async () => {
    const done = recorder([json(200, { deleted: true, previous: { id: 41 } })]);
    assert.deepEqual(await removeFromWordPress({ siteUrl: "https://wp.test/", user: "editor", password: "abcd efgh", id: 41, fetcher: done.fetcher }), { removed: true });
    assert.deepEqual(done.calls, [{ url: "https://wp.test/wp-json/wp/v2/posts/41?force=true", method: "DELETE", auth: `Basic ${Buffer.from("editor:abcdefgh").toString("base64")}` }]);
    const gone = recorder([json(404, { code: "rest_post_invalid_id" })]);
    assert.deepEqual(await removeFromWordPress({ siteUrl: "https://wp.test", user: "editor", password: "x", id: 41, fetcher: gone.fetcher }), { removed: false });
    const refused = recorder([json(403, { message: "Sorry, you are not allowed to delete this post." })]);
    await assert.rejects(removeFromWordPress({ siteUrl: "https://wp.test", user: "editor", password: "x", id: 41, fetcher: refused.fetcher }), (error: Error) => error instanceof CmsError && /Delete it by hand/.test(error.message));
  });

  test("Webflow: the item deleted from its collection; one already gone is no error", async () => {
    const done = recorder([new Response(null, { status: 204 })]);
    assert.deepEqual(await removeFromWebflow({ token: "wf-token", collectionId: "col1", itemId: "item9", fetcher: done.fetcher }), { removed: true });
    assert.deepEqual(done.calls, [{ url: "https://api.webflow.com/v2/collections/col1/items/item9", method: "DELETE", auth: "Bearer wf-token" }]);
    const gone = recorder([json(404, { message: "not found" })]);
    assert.deepEqual(await removeFromWebflow({ token: "t", collectionId: "col1", itemId: "item9", fetcher: gone.fetcher }), { removed: false });
    const refused = recorder([json(403, { message: "missing scope" })]);
    await assert.rejects(removeFromWebflow({ token: "t", collectionId: "col1", itemId: "item9", fetcher: refused.fetcher }), CmsError);
  });
});

describe("the run's audit reads Search Console, as `answerkit audit` does", () => {
  // Google, for the last 28 days: /services had 120 clicks.
  const searchPost: SearchAuditPost = async (url, body) => {
    if (url.includes("urlInspection")) return { inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed" } } };
    if ((body as { dimensions?: string[] }).dimensions?.join(",") === "page") return { rows: [{ keys: [`${S}/services`], clicks: 120, impressions: 3000, position: 5 }] };
    return { rows: [] };
  };
  const sunday = new Date(2026, 11, 13, 9);
  /** A workspace for the test site that audits on Sundays and names its Search Console property. */
  const named = () => {
    const dir = path.join(temp, `run${++counter}`);
    initWorkspace(dir, { site: S });
    const settings = path.join(dir, "answerkit.yaml");
    fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace("  # audit: [sunday]", "  audit: [sunday]") + 'search_console: "sc-domain:health.test"\n');
    return dir;
  };

  test("with a way to read it, the audit has each page's clicks (what a fix's before and after are drawn from)", async () => {
    const dir = named();
    const run = await runScheduled(dir, { now: sunday, envFile: null, auditFetch: fetcher(site()), only: ["audit"], searchPost });
    assert.equal(run.steps.map((step) => `${step.job} ${step.outcome}`).join(), "audit done");
    const search = latestAudit(dir)!.result.search;
    assert.ok(search, "the audit read Search Console");
    assert.equal(search.pages.find((item) => item.url === `${S}/services`)?.clicks, 120);
  });

  test("with no service account, it's left out and the run says so", async () => {
    const saved = { file: process.env.GOOGLE_SERVICE_ACCOUNT_FILE, json: process.env.GOOGLE_SERVICE_ACCOUNT_JSON };
    delete process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
    delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    try {
      const dir = named();
      const run = await runScheduled(dir, { now: sunday, envFile: null, auditFetch: fetcher(site()), only: ["audit"] });
      assert.match(run.steps[0]?.detail ?? "", /Search Console left out: no Google service account/);
      assert.equal(latestAudit(dir)!.result.search, null);
    } finally {
      if (saved.file !== undefined) process.env.GOOGLE_SERVICE_ACCOUNT_FILE = saved.file;
      if (saved.json !== undefined) process.env.GOOGLE_SERVICE_ACCOUNT_JSON = saved.json;
    }
  });
});
