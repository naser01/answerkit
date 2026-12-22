import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { PLAN_FILE, PLAN_MARKDOWN, loadPlan, refreshPlan, savePlan } from "../src/planning/plan.ts";
import { addressName, articleAddressFor, articleInPage, articleOf, checkLivePage, confirmLive, findLive, onSite } from "../src/publishing/live.ts";
import { markdownToHtml } from "../src/publishing/markdown.ts";
import { loadPublish, markPublished, publishPiece, PublishError, recheckDates, type PublishRecord } from "../src/publishing/publish.ts";
import type { Fetcher } from "../src/site.ts";
import { runScheduled } from "../src/unattended/run.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { parseDraft } from "../src/writing/draft.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-live-test-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

// Tuesday 22 December 2026: no check, no writing, no audit, so a run only looks for live pages.
const tuesday = new Date(2026, 11, 22, 9);
const SITE = "https://acme.example";

const BODY = `Bookkeeping for a small online shop usually costs a fixed monthly fee that covers sales and payouts.

Acme Books keeps the books of online shops from $49 a month, with reports every month.

Most shops spend about two hours a month on bookkeeping once the bank feeds are connected.

Bank feeds keep the shop's books current without any typing at all.

A shop selling in several countries needs its sales tax recorded for each one of them.

Switching from spreadsheets takes a week and the old records come across with the balances.
`;

const draftText = (id: string, title: string, slug: string) => `---
piece: ${id}
title: "${title} | Acme Books"
slug: ${slug}
language: en
---

# ${title}

## What it costs

${BODY}`;

/** A workspace with approved pieces, each with a draft, as if sent on 15 December. */
function workspace(name: string, titles: string[]) {
  const dir = path.join(temp, name);
  initWorkspace(dir, { site: SITE });
  const gap = (id: string, title: string) => ({
    kind: "new_article" as const,
    fingerprint: `question:${id}`,
    questionId: id,
    title,
    rationale: "AI named Acme Books in 0 of 2 answers.",
    score: 90,
    evidence: { runId: "c", runAt: "2026-12-01T00:00:00.000Z", brand: "Acme Books", intent: "pricing", competitors: [], pages: [] },
  });
  const plan = refreshPlan(null, { gaps: titles.map((title, index) => gap(`q${index}`, title)), search: [], facts: [] }, { pace: { perWeek: 5, days: ["monday", "thursday"] }, check: "c", facts: [], now: new Date(2026, 11, 1, 12) }).plan;
  savePlan(dir, { ...plan, pieces: plan.pieces.map((piece) => ({ ...piece, status: "approved" as const })) }, "");
  const pieces = titles.map((title, index) => plan.pieces.find((piece) => piece.targetQuestions.some((question) => question.id === `q${index}`))!);
  for (const [index, piece] of pieces.entries()) {
    const file = path.join(dir, "content", piece.id, "draft.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, draftText(piece.id, titles[index], `/guides/piece-${index}`));
  }
  return { dir, pieces };
}

function sent(dir: string, id: string, targets: PublishRecord["targets"]) {
  const record: PublishRecord = { piece: id, publishDate: "2026-12-15", targets, baseline: [], rechecks: recheckDates("2026-12-15"), live: null };
  fs.writeFileSync(path.join(dir, "content", id, "publish.json"), `${JSON.stringify(record, null, 2)}\n`);
}

/** The article's page as a server-made page has it: the words in the HTML, WordPress's curly apostrophe included. */
function articlePage(title: string) {
  const { html } = markdownToHtml(parseDraft(draftText("x", title, "/x")).body, { dropTitle: false });
  return `<!doctype html><html><head><title>${title} | Acme Books</title><script>window.x = 1</script></head><body><nav>Home Pricing</nav><article>${html.replace(/'|&#39;/g, "&#8217;")}</article></body></html>`;
}
/** The same page made in the visitor's browser: the title only, in the head. */
const shellPage = (title: string) => `<!doctype html><html><head><title>${title} | Acme Books</title></head><body><div id="root"></div><script src="/assets/app.js"></script></body></html>`;

/** Pages by address; anything else fails as a missing page does. */
function pages(map: Record<string, string>, fetched: string[] = []): Fetcher {
  return async (url) => {
    fetched.push(url);
    if (url in map) return { url, html: map[url] };
    throw new Error("the page answered 404");
  };
}

type Call = { url: string; authorization: string | null };
/** WordPress, Webflow and GitHub, by route; anything else answers 404 as JSON. */
function apis(routes: Record<string, unknown>, calls: Call[] = []) {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, authorization: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null });
    const key = Object.keys(routes).find((route) => url.startsWith(route));
    if (key === undefined) return new Response(JSON.stringify({ code: "rest_post_invalid_id" }), { status: 404, headers: { "content-type": "application/json" } });
    const body = routes[key];
    if (typeof body === "number") return new Response(JSON.stringify({ message: "x" }), { status: body, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

const TITLE = "How much does bookkeeping cost for a small online shop?";
const WP_POST = `${SITE}/wp-json/wp/v2/posts/42`;
const wordpressSent = { at: "2026-12-15T10:00:00.000Z", site: SITE, id: 42, status: "draft", link: `${SITE}/?p=42`, editUrl: `${SITE}/wp-admin/post.php?post=42&action=edit`, updated: false };
const credentials = { wordpress: { user: "site-user", password: "abcd efgh" }, webflow: { token: "site-webflow" }, github: { token: "site-github" } };

describe("is the article in the page?", () => {
  test("its passages and title, however the page writes quotes and entities", () => {
    const { dir, pieces } = workspace("article", [TITLE]);
    const article = articleOf(dir, pieces[0].id);
    assert.equal(article.title, TITLE);
    assert.equal(article.slug, "/guides/piece-0");
    assert.equal(article.passages.length, 6);
    // From the middle of each sentence; the apostrophe dropped, so a curly one in the page still matches.
    assert.ok(article.passages.includes("the shops books current without any"), article.passages.join(" | "));
    assert.match(articlePage(TITLE), /shop&#8217;s books/);
    assert.deepEqual(articleInPage(articlePage(TITLE), article), { title: true, passages: 6, sampled: 6, shows: true, readable: true });
    // Built in the browser: the title in the head, none of the words.
    assert.deepEqual(articleInPage(shellPage(TITLE), article), { title: true, passages: 0, sampled: 6, shows: true, readable: false });
    // Another page of the site: neither.
    const other = articleInPage("<html><head><title>Pricing | Acme Books</title></head><body><p>Plans from $49 a month for every shop.</p></body></html>", article);
    assert.equal(other.shows, false);
    // The blog's list of posts names the article in a link, which doesn't make it the article.
    const list = `<html><head><title>Blog | Acme Books</title></head><body><h1>Blog</h1><h2><a href="/blog/cost">${TITLE}</a></h2><p>Bookkeeping for a small online shop usually costs...</p></body></html>`;
    assert.deepEqual([articleInPage(list, article).title, articleInPage(list, article).shows], [false, false]);
    // A page whose share title names it does.
    assert.equal(articleInPage(`<html><head><meta property="og:title" content="${TITLE}"></head><body><div id="app"></div></body></html>`, article).title, true);
    // Words in a script don't count: a crawler that runs none doesn't see them.
    assert.equal(articleInPage(`<html><body><script>${JSON.stringify(BODY)}</script></body></html>`, article).passages, 0);
  });

  test("the brand's own site: its host with or without www, a subdomain, the same port", () => {
    assert.ok(onSite("https://www.acme.example/guides/x", SITE));
    assert.ok(onSite("https://blog.acme.example/x", "https://www.acme.example"));
    assert.ok(!onSite("https://acme.example.evil.test/x", SITE));
    assert.ok(!onSite("https://notacme.example/x", SITE));
    assert.ok(!onSite("https://acme.example:8443/x", SITE));
    assert.ok(!onSite("javascript:alert(1)", SITE));
  });

  test("a page is checked before it counts", async () => {
    const { dir, pieces } = workspace("check", [TITLE]);
    const article = articleOf(dir, pieces[0].id);
    const fetcher = pages({ [`${SITE}/guides/cost`]: articlePage(TITLE), [`${SITE}/shell`]: shellPage(TITLE), [`${SITE}/pricing`]: "<html><body>Pricing</body></html>" });
    assert.equal((await checkLivePage(`${SITE}/guides/cost`, { site: SITE, article, fetcher })).shows, true);
    const shell = await checkLivePage(`${SITE}/shell`, { site: SITE, article, fetcher });
    assert.deepEqual([shell.shows, shell.readable], [true, false]);
    assert.match(shell.note, /title in its HTML but not its words.*AI crawlers read none of it/);
    assert.match((await checkLivePage("https://elsewhere.example/guides/cost", { site: SITE, article, fetcher })).note, /isn't on acme\.example, the site in profile\.yaml/);
    assert.match((await checkLivePage(`${SITE}/pricing`, { site: SITE, article, fetcher })).note, /doesn't show "How much does bookkeeping cost/);
    assert.match((await checkLivePage(`${SITE}/gone`, { site: SITE, article, fetcher })).note, /didn't open \(the page answered 404\)/);
    // Sent on, off the site.
    const away: Fetcher = async () => ({ url: "https://elsewhere.example/x", html: articlePage(TITLE) });
    assert.match((await checkLivePage(`${SITE}/moved`, { site: SITE, article, fetcher: away })).note, /sends visitors on to https:\/\/elsewhere\.example\/x, off the site/);
  });
});

describe("finding live pages", () => {
  test("WordPress: published is recorded at its link, from the day it was published; scheduled and drafts wait", async () => {
    const { dir, pieces } = workspace("wordpress", [TITLE, "What does a bookkeeper do for a shop?", "Do I need a bookkeeper for Etsy?"]);
    const [published, scheduled, draft] = pieces;
    sent(dir, published.id, { wordpress: wordpressSent });
    sent(dir, scheduled.id, { wordpress: { ...wordpressSent, id: 43 } });
    sent(dir, draft.id, { wordpress: { ...wordpressSent, id: 44 } });
    const calls: Call[] = [];
    const apiFetcher = apis(
      {
        [WP_POST]: { status: "publish", link: `${SITE}/bookkeeping-cost/`, date_gmt: "2026-12-18T08:30:00" },
        [`${SITE}/wp-json/wp/v2/posts/43`]: { status: "future", link: `${SITE}/?p=43`, date_gmt: "2026-12-30T08:00:00" },
        [`${SITE}/wp-json/wp/v2/posts/44`]: { status: "draft", link: `${SITE}/?p=44`, date_gmt: null },
      },
      calls,
    );
    const fetcher = pages({ [`${SITE}/bookkeeping-cost/`]: articlePage(TITLE) });
    const found = await findLive(dir, { credentials, apiFetcher, fetcher, now: tuesday });
    const byPiece = Object.fromEntries(found.map((item) => [item.piece, item]));
    assert.deepEqual([byPiece[published.id].outcome, byPiece[published.id].url], ["live", `${SITE}/bookkeeping-cost/`]);
    assert.equal(byPiece[scheduled.id].outcome, "waiting");
    assert.match(byPiece[scheduled.id].note, /scheduled for 2026-12-30/);
    assert.deepEqual([byPiece[draft.id].outcome, byPiece[draft.id].note], ["waiting", "WordPress: still a draft"]);
    assert.match(calls[0].url, /\/wp-json\/wp\/v2\/posts\/\d+\?context=edit&_fields=status,link,date_gmt$/);
    assert.ok(calls.every((call) => call.authorization === `Basic ${Buffer.from("site-user:abcdefgh").toString("base64")}`));

    const record = loadPublish(dir, published.id)!;
    assert.deepEqual(record.live, { url: `${SITE}/bookkeeping-cost/`, date: "2026-12-18", indexnow: null });
    assert.equal(record.publishDate, "2026-12-18");
    assert.deepEqual(record.rechecks.map((recheck) => recheck.due), ["2027-01-01", "2027-01-15", "2027-02-12"]);
    assert.equal(record.liveCheck, undefined);
    assert.equal(loadPlan(dir)!.pieces.find((piece) => piece.id === published.id)!.status, "published");
    // Live, it isn't sent to WordPress again: the update would make the post a draft.
    await assert.rejects(publishPiece(dir, published.id, "wordpress", { credentials, fetcher: apiFetcher, now: tuesday }), (error: Error) => error instanceof PublishError && /is live at .*would turn the post back into a draft.*answerkit refresh/.test(error.message));
    // What stands in the way is kept, and said again only when it changes.
    assert.equal(loadPublish(dir, draft.id)!.liveCheck?.outcome, "waiting");
    const again = await findLive(dir, { credentials, apiFetcher, fetcher, now: tuesday });
    assert.deepEqual(again.map((item) => [item.outcome, item.changed]), [["waiting", false], ["waiting", false]]);
  });

  test("the sign-ins come from the environment when none are given, and a refusal is said", async () => {
    const { dir, pieces } = workspace("wordpress-env", [TITLE]);
    sent(dir, pieces[0].id, { wordpress: wordpressSent });
    const found = await findLive(dir, { credentials: {}, apiFetcher: apis({}), fetcher: pages({}), now: tuesday });
    assert.deepEqual([found[0].outcome, found[0].note], ["unknown", "WordPress: no sign-in to ask it with"]);
    process.env.WORDPRESS_USER = "env-user";
    process.env.WORDPRESS_APP_PASSWORD = "env-password";
    try {
      const calls: Call[] = [];
      const refused = await findLive(dir, { apiFetcher: apis({ [WP_POST]: 401 }, calls), fetcher: pages({}), now: tuesday });
      assert.match(refused[0].note, /WordPress refused the sign-in \(401\)/);
      assert.equal(calls[0].authorization, `Basic ${Buffer.from("env-user:env-password").toString("base64")}`);
    } finally {
      delete process.env.WORDPRESS_USER;
      delete process.env.WORDPRESS_APP_PASSWORD;
    }
  });

  test("Webflow: the live item, at the collection's address", async () => {
    const { dir, pieces } = workspace("webflow", [TITLE]);
    sent(dir, pieces[0].id, { webflow: { at: "2026-12-15T10:00:00.000Z", itemId: "item1", collectionId: "col1", collection: "Posts", fields: {}, updated: false } });
    const calls: Call[] = [];
    const apiFetcher = apis(
      {
        "https://api.webflow.com/v2/collections/col1/items/item1/live": { id: "item1", lastPublished: "2026-12-19T14:00:00.000Z", fieldData: { slug: "bookkeeping-cost", name: TITLE } },
        "https://api.webflow.com/v2/collections/col1": { id: "col1", slug: "blog" },
      },
      calls,
    );
    const found = await findLive(dir, { credentials, apiFetcher, fetcher: pages({ [`${SITE}/blog/bookkeeping-cost`]: articlePage(TITLE) }), now: tuesday });
    assert.deepEqual([found[0].outcome, found[0].url], ["live", `${SITE}/blog/bookkeeping-cost`]);
    assert.equal(loadPublish(dir, pieces[0].id)!.live!.date, "2026-12-19");
    assert.ok(calls.every((call) => call.authorization === "Bearer site-webflow"));
  });

  test("a repository: a merged pull request's static page, at its own address", async () => {
    const { dir, pieces } = workspace("repo-static", [TITLE, "What does a bookkeeper do for a shop?"]);
    const [merged, open] = pieces;
    const repo = (id: string, number: number, file: string) => ({ at: "2026-12-15T10:00:00.000Z", branch: `answerkit/${id}`, base: "main", file, commit: "abc123", pushed: true, pullRequest: { url: `https://github.com/acme/site/pull/${number}`, draft: true }, compareUrl: `https://github.com/acme/site/compare/main...answerkit/${id}`, note: null });
    sent(dir, merged.id, { repo: repo(merged.id, 7, "public/guides/piece-0/index.html") });
    sent(dir, open.id, { repo: repo(open.id, 8, "public/guides/piece-1/index.html") });
    const calls: Call[] = [];
    const apiFetcher = apis(
      {
        "https://api.github.com/repos/acme/site/pulls/7": { number: 7, state: "closed", merged_at: "2026-12-20T16:00:00Z" },
        "https://api.github.com/repos/acme/site/pulls/8": { number: 8, state: "open", merged_at: null },
      },
      calls,
    );
    const found = await findLive(dir, { credentials, apiFetcher, fetcher: pages({ [`${SITE}/guides/piece-0/`]: articlePage(TITLE) }), now: tuesday });
    const byPiece = Object.fromEntries(found.map((item) => [item.piece, item]));
    assert.deepEqual([byPiece[merged.id].outcome, byPiece[merged.id].url], ["live", `${SITE}/guides/piece-0/`]);
    assert.equal(loadPublish(dir, merged.id)!.live!.date, "2026-12-20");
    assert.deepEqual([byPiece[open.id].outcome, byPiece[open.id].note], ["waiting", "the pull request isn't merged yet"]);
    assert.ok(calls.every((call) => call.authorization === "Bearer site-github"));
  });

  test("GitLab and Bitbucket: a merged request's page is live from the day it was merged; open, closed and declined ones wait", async () => {
    const titles = [TITLE, "What does a bookkeeper do for a shop?", "Do I need a bookkeeper for Etsy?", "Is bookkeeping software enough?", "When should a shop hire an accountant?"];
    const { dir, pieces } = workspace("repo-hosts", titles);
    const [mergedLab, closedLab, mergedBucket, declined, branchOnly] = pieces;
    const record = (id: string, file: string, pullRequest: string | null, compareUrl: string) => ({ at: "2026-12-15T10:00:00.000Z", branch: `answerkit/${id}`, base: "main", file, commit: "abc123", pushed: true, pullRequest: pullRequest ? { url: pullRequest, draft: true } : null, compareUrl, note: null });
    const labNew = "https://gitlab.com/acme/web/site/-/merge_requests/new?merge_request%5Bsource_branch%5D=x&merge_request%5Btarget_branch%5D=main";
    const bucketNew = "https://bitbucket.org/acme/site/pull-requests/new?source=x&dest=main";
    sent(dir, mergedLab.id, { repo: record(mergedLab.id, "public/guides/piece-0/index.html", "https://gitlab.com/acme/web/site/-/merge_requests/4", labNew) });
    sent(dir, closedLab.id, { repo: record(closedLab.id, "public/guides/piece-1/index.html", "https://gitlab.com/acme/web/site/-/merge_requests/5", labNew) });
    sent(dir, mergedBucket.id, { repo: record(mergedBucket.id, "public/guides/piece-2/index.html", "https://bitbucket.org/acme/site/pull-requests/9", bucketNew) });
    sent(dir, declined.id, { repo: record(declined.id, "public/guides/piece-3/index.html", "https://bitbucket.org/acme/site/pull-requests/10", bucketNew) });
    // Pushed without a request (no token then): merged once its file is on the base branch.
    sent(dir, branchOnly.id, { repo: record(branchOnly.id, "public/guides/piece-4/index.html", null, bucketNew) });
    const calls: Call[] = [];
    const apiFetcher = apis(
      {
        "https://gitlab.com/api/v4/projects/acme%2Fweb%2Fsite/merge_requests/4": { iid: 4, state: "merged", merged_at: "2026-12-19T09:00:00.000Z" },
        "https://gitlab.com/api/v4/projects/acme%2Fweb%2Fsite/merge_requests/5": { iid: 5, state: "closed", merged_at: null },
        "https://api.bitbucket.org/2.0/repositories/acme/site/pullrequests/9": { id: 9, state: "MERGED", closed_on: "2026-12-20T11:00:00.000000+00:00", updated_on: "2026-12-21T08:00:00.000000+00:00" },
        "https://api.bitbucket.org/2.0/repositories/acme/site/pullrequests/10": { id: 10, state: "DECLINED", closed_on: "2026-12-20T11:00:00.000000+00:00" },
        "https://api.bitbucket.org/2.0/repositories/acme/site/src/main/public/guides/piece-4/index.html": { path: "public/guides/piece-4/index.html" },
      },
      calls,
    );
    const given = { gitlab: { token: "site-gitlab" }, bitbucket: { token: "site-bitbucket" } };
    const fetcher = pages(Object.fromEntries([0, 2, 4].map((index) => [`${SITE}/guides/piece-${index}/`, articlePage(titles[index])])));
    const found = await findLive(dir, { credentials: given, apiFetcher, fetcher, now: tuesday });
    const byPiece = Object.fromEntries(found.map((item) => [item.piece, item]));
    assert.deepEqual([byPiece[mergedLab.id].outcome, byPiece[mergedLab.id].url, loadPublish(dir, mergedLab.id)!.live!.date], ["live", `${SITE}/guides/piece-0/`, "2026-12-19"]);
    assert.deepEqual([byPiece[closedLab.id].outcome, byPiece[closedLab.id].note], ["waiting", "the merge request was closed without merging"]);
    assert.deepEqual([byPiece[mergedBucket.id].outcome, loadPublish(dir, mergedBucket.id)!.live!.date], ["live", "2026-12-20"], "merged on the day it closed, not when it was last touched");
    assert.deepEqual([byPiece[declined.id].outcome, byPiece[declined.id].note], ["waiting", "the pull request was closed without merging"]);
    assert.equal(byPiece[branchOnly.id].outcome, "live");
    assert.ok(calls.filter((call) => call.url.startsWith("https://gitlab.com/")).every((call) => call.authorization === "Bearer site-gitlab"));
    assert.ok(calls.filter((call) => call.url.startsWith("https://api.bitbucket.org/")).every((call) => call.authorization === "Bearer site-bitbucket"));
    assert.ok(calls.every((call) => /^https:\/\/(gitlab\.com|api\.bitbucket\.org)\//.test(call.url)), "GitHub isn't asked about them");

    // From the environment when none are given; an Atlassian API token signs in with the account's email.
    const { dir: other, pieces: more } = workspace("repo-hosts-env", [TITLE]);
    sent(other, more[0].id, { repo: record(more[0].id, "public/guides/piece-0/index.html", "https://bitbucket.org/acme/site/pull-requests/11", bucketNew) });
    Object.assign(process.env, { BITBUCKET_TOKEN: "env-bitbucket", BITBUCKET_EMAIL: "owner@acme.example" });
    try {
      const envCalls: Call[] = [];
      const waiting = await findLive(other, { apiFetcher: apis({ "https://api.bitbucket.org/2.0/repositories/acme/site/pullrequests/11": { id: 11, state: "OPEN" } }, envCalls), fetcher: pages({}), now: tuesday });
      assert.deepEqual([waiting[0].outcome, waiting[0].note], ["waiting", "the pull request isn't merged yet"]);
      assert.equal(envCalls[0].authorization, `Basic ${Buffer.from("owner@acme.example:env-bitbucket").toString("base64")}`);
    } finally {
      delete process.env.BITBUCKET_TOKEN;
      delete process.env.BITBUCKET_EMAIL;
    }
  });

  test("a repository's Markdown post: found in the sitemap, or where the crawl's other posts are", async () => {
    const { dir, pieces } = workspace("repo-markdown", [TITLE, "What does a bookkeeper do for a shop?"]);
    const [inSitemap, inCrawl] = pieces;
    const repo = (id: string, file: string) => ({ at: "2026-12-15T10:00:00.000Z", branch: `answerkit/${id}`, base: "main", file, commit: "abc123", pushed: true, pullRequest: null, compareUrl: `https://github.com/acme/site/compare/main...answerkit/${id}`, note: null });
    sent(dir, inSitemap.id, { repo: repo(inSitemap.id, "src/content/blog/piece-0.md") });
    sent(dir, inCrawl.id, { repo: repo(inCrawl.id, "src/content/blog/piece-1.md") });
    // The last crawl: the site's posts live under /articles/, with a trailing slash.
    const crawlPage = (url: string) => ({ kind: "page", url, finalUrl: url, status: 200, redirects: [], contentType: "text/html", depth: 1, inSitemap: false });
    fs.mkdirSync(path.join(dir, "crawl"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "crawl", "2026-12-13.jsonl"),
      `${[{ kind: "crawl", format: 1, site: SITE, startedAt: "2026-12-13T05:00:00.000Z", sitemaps: [] }, crawlPage(`${SITE}/`), crawlPage(`${SITE}/articles/first-post/`), crawlPage(`${SITE}/articles/second-post/`), crawlPage(`${SITE}/about`)].map((line) => JSON.stringify(line)).join("\n")}\n`,
    );
    const apiFetcher = apis({ "https://api.github.com/repos/acme/site/contents/src/content/blog/": { type: "file" } });
    const fetched: string[] = [];
    const fetcher = pages(
      {
        [`${SITE}/sitemap.xml`]: `<?xml version="1.0"?><sitemapindex><sitemap><loc>${SITE}/sitemap-pages.xml</loc></sitemap><sitemap><loc>${SITE}/sitemap-posts.xml</loc></sitemap></sitemapindex>`,
        [`${SITE}/sitemap-posts.xml`]: `<urlset><url><loc>${SITE}/writing/2026/piece-0</loc></url></urlset>`,
        [`${SITE}/sitemap-pages.xml`]: `<urlset><url><loc>${SITE}/about</loc></url></urlset>`,
        [`${SITE}/writing/2026/piece-0`]: articlePage(TITLE),
        [`${SITE}/articles/piece-1/`]: articlePage("What does a bookkeeper do for a shop?"),
      },
      fetched,
    );
    const found = await findLive(dir, { credentials, apiFetcher, fetcher, now: tuesday });
    const byPiece = Object.fromEntries(found.map((item) => [item.piece, item]));
    assert.deepEqual([byPiece[inSitemap.id].outcome, byPiece[inSitemap.id].url], ["live", `${SITE}/writing/2026/piece-0`]);
    assert.deepEqual([byPiece[inCrawl.id].outcome, byPiece[inCrawl.id].url], ["live", `${SITE}/articles/piece-1/`]);
    // Merged without a pull request: no date from GitHub, so today.
    assert.equal(loadPublish(dir, inCrawl.id)!.live!.date, "2026-12-22");
    // The posts' sitemap is read before the pages'.
    assert.ok(fetched.indexOf(`${SITE}/sitemap-posts.xml`) < fetched.indexOf(`${SITE}/sitemap-pages.xml`), fetched.join("\n"));
  });

  test("published there, but no page shows it: said, with what to do", async () => {
    const { dir, pieces } = workspace("not-found", [TITLE]);
    sent(dir, pieces[0].id, { wordpress: wordpressSent });
    const apiFetcher = apis({ [WP_POST]: { status: "publish", link: `${SITE}/bookkeeping-cost/`, date_gmt: "2026-12-18T08:30:00" } });
    const found = await findLive(dir, { credentials, apiFetcher, fetcher: pages({ [`${SITE}/bookkeeping-cost/`]: "<html><body><h1>Page not found</h1></body></html>" }), now: tuesday });
    assert.equal(found[0].outcome, "not-found");
    assert.match(found[0].note, /^published in WordPress, but .*answers, but its HTML doesn't show .*Give the address it's live at$/);
    assert.equal(loadPublish(dir, pieces[0].id)!.live, null);
    assert.equal(loadPublish(dir, pieces[0].id)!.liveCheck?.outcome, "not-found");
    assert.equal(loadPlan(dir)!.pieces[0].status, "approved");
  });

  test("a page built in the visitor's browser is recorded live, and said", async () => {
    const { dir, pieces } = workspace("shell", [TITLE]);
    sent(dir, pieces[0].id, { wordpress: wordpressSent });
    const apiFetcher = apis({ [WP_POST]: { status: "publish", link: `${SITE}/bookkeeping-cost/`, date_gmt: "2026-12-18T08:30:00" } });
    const found = await findLive(dir, { credentials, apiFetcher, fetcher: pages({ [`${SITE}/bookkeeping-cost/`]: shellPage(TITLE) }), now: tuesday });
    assert.equal(found[0].outcome, "unreadable");
    const record = loadPublish(dir, pieces[0].id)!;
    assert.equal(record.live!.url, `${SITE}/bookkeeping-cost/`);
    assert.deepEqual([record.liveCheck?.outcome, record.liveCheck?.url], ["unreadable", `${SITE}/bookkeeping-cost/`]);
  });

  test("only pieces sent in the last 120 days, not dismissed, not live; the document target is never looked for", async () => {
    const { dir, pieces } = workspace("which", [TITLE, "Old one?", "Dismissed one?", "Document one?"]);
    const [, old, dismissed, document] = pieces;
    sent(dir, old.id, { wordpress: { ...wordpressSent, at: "2026-08-01T10:00:00.000Z" } });
    sent(dir, dismissed.id, { wordpress: wordpressSent });
    sent(dir, document.id, { document: { at: "2026-12-15T10:00:00.000Z", file: "x.docx" } });
    const plan = loadPlan(dir)!;
    savePlan(dir, { ...plan, pieces: plan.pieces.map((piece) => (piece.id === dismissed.id ? { ...piece, status: "dismissed" as const } : piece)) }, "");
    const calls: Call[] = [];
    assert.deepEqual(await findLive(dir, { credentials, apiFetcher: apis({}, calls), fetcher: pages({}), now: tuesday }), []);
    assert.equal(calls.length, 0);
  });
});

describe("an address given by hand", () => {
  test("kept only when it's on the site and shows the article", async () => {
    const { dir, pieces } = workspace("by-hand", [TITLE]);
    const id = pieces[0].id;
    const fetcher = pages({ [`${SITE}/guides/cost`]: articlePage(TITLE), [`${SITE}/pricing`]: "<html><body>Pricing</body></html>" });
    await assert.rejects(confirmLive(dir, id, "https://elsewhere.example/guides/cost", { fetcher, now: tuesday }), (error: Error) => error instanceof PublishError && /isn't on acme\.example/.test(error.message));
    await assert.rejects(confirmLive(dir, id, `${SITE}/pricing`, { fetcher, now: tuesday }), /doesn't show/);
    assert.equal(loadPublish(dir, id), null, "nothing is written for an address refused");
    const kept = await confirmLive(dir, id, `${SITE}/guides/cost`, { fetcher, now: tuesday });
    assert.deepEqual([kept.outcome, kept.url], ["live", `${SITE}/guides/cost`]);
    assert.deepEqual(loadPublish(dir, id)!.live, { url: `${SITE}/guides/cost`, date: "2026-12-22", indexnow: null });
    // A piece not approved can't be live.
    const plan = loadPlan(dir)!;
    savePlan(dir, { ...plan, pieces: plan.pieces.map((piece) => ({ ...piece, status: "review" as const })) }, "");
    await assert.rejects(confirmLive(dir, id, `${SITE}/guides/cost`, { fetcher, now: tuesday }), /Only an approved piece can be live/);
  });
});

describe("the daily run", () => {
  test("records exactly what `answerkit published` would have written", async () => {
    const found = workspace("run-found", [TITLE]);
    const typed = workspace("run-typed", [TITLE]);
    for (const { dir, pieces } of [found, typed]) sent(dir, pieces[0].id, { wordpress: wordpressSent });
    const apiFetcher = apis({ [WP_POST]: { status: "publish", link: `${SITE}/bookkeeping-cost/`, date_gmt: "2026-12-18T08:30:00" } });
    const report = await runScheduled(found.dir, { now: tuesday, writer: null, publish: { credentials }, publishFetcher: apiFetcher, pageFetcher: pages({ [`${SITE}/bookkeeping-cost/`]: articlePage(TITLE) }), envFile: null });
    assert.deepEqual(
      report.steps.map(({ job, piece, outcome, detail }) => ({ job, piece, outcome, detail })),
      [{ job: "live", piece: found.pieces[0].id, outcome: "done", detail: `live at ${SITE}/bookkeeping-cost/` }],
    );
    await markPublished(typed.dir, typed.pieces[0].id, `${SITE}/bookkeeping-cost/`, { date: "2026-12-18", now: tuesday });
    const file = (dir: string, name: string) => fs.readFileSync(path.join(dir, name), "utf8");
    const publishJson = (dir: string, id: string) => file(dir, path.join("content", id, "publish.json"));
    assert.equal(publishJson(found.dir, found.pieces[0].id), publishJson(typed.dir, typed.pieces[0].id));
    assert.equal(file(found.dir, PLAN_FILE), file(typed.dir, PLAN_FILE));
    assert.equal(file(found.dir, PLAN_MARKDOWN), file(typed.dir, PLAN_MARKDOWN));

    // The next run finds nothing more to do, and says nothing.
    const next = await runScheduled(found.dir, { now: tuesday, writer: null, publish: { credentials }, publishFetcher: apis({}), pageFetcher: pages({}), envFile: null });
    assert.deepEqual(next.steps, []);
  });

  test("a piece still waiting adds no step; one published but not found does, once", async () => {
    const { dir, pieces } = workspace("run-waiting", [TITLE, "What does a bookkeeper do for a shop?"]);
    sent(dir, pieces[0].id, { wordpress: wordpressSent });
    sent(dir, pieces[1].id, { wordpress: { ...wordpressSent, id: 43 } });
    const apiFetcher = apis({ [WP_POST]: { status: "draft", link: `${SITE}/?p=42` }, [`${SITE}/wp-json/wp/v2/posts/43`]: { status: "publish", link: `${SITE}/gone/`, date_gmt: "2026-12-18T08:30:00" } });
    const options = { now: tuesday, writer: null, publish: { credentials }, publishFetcher: apiFetcher, pageFetcher: pages({}), envFile: null };
    const first = await runScheduled(dir, options);
    assert.deepEqual(first.steps.map((step) => [step.job, step.piece, step.outcome]), [["live", pieces[1].id, "skipped"]]);
    assert.match(first.steps[0].detail, /published in WordPress, but https:\/\/acme\.example\/gone\/ didn't open/);
    assert.deepEqual((await runScheduled(dir, options)).steps, []);
  });
});

describe("the site's article address (a site whose own code reads approved articles)", () => {
  const ADDRESS = `${SITE}/blog/{slug}`;

  test("the address name: the slug's last part, in lowercase letters, digits and hyphens", () => {
    assert.equal(addressName("/guides/Bookkeeping Cost/"), "bookkeeping-cost");
    assert.equal(addressName("what's-new"), "what-s-new");
    assert.equal(addressName("///", "piece-id"), "piece-id");
    assert.equal(articleAddressFor(ADDRESS, "/guides/piece-0", "x"), `${SITE}/blog/piece-0`);
  });

  test("an approved piece sent nowhere is found there and recorded as `answerkit published` would; one not there yet waits, with nothing written", async () => {
    const found = workspace("address-found", [TITLE, "What does a bookkeeper do for a shop?"]);
    const typed = workspace("address-typed", [TITLE]);
    const [there, notYet] = found.pieces;
    const fetched: string[] = [];
    const fetcher = pages({ [`${SITE}/blog/piece-0`]: articlePage(TITLE) }, fetched);
    const findings = await findLive(found.dir, { articleAddress: ADDRESS, fetcher, apiFetcher: apis({}), now: tuesday });
    const of = (id: string) => findings.find((item) => item.piece === id)!;
    assert.equal(findings.length, 2);
    assert.deepEqual([of(there.id).outcome, of(there.id).url, of(there.id).changed], ["live", `${SITE}/blog/piece-0`, true]);
    assert.deepEqual([of(notYet.id).outcome, of(notYet.id).url, of(notYet.id).changed], ["waiting", null, false]);
    assert.match(of(notYet.id).note, /^not on the site yet: https:\/\/acme\.example\/blog\/piece-1 didn't open/);
    assert.deepEqual(fetched.sort(), [`${SITE}/blog/piece-0`, `${SITE}/blog/piece-1`]);
    assert.equal(loadPublish(found.dir, notYet.id), null, "nothing is written for a piece still waiting");
    // Byte for byte what `answerkit published <piece> --url` writes, dated the day it was found.
    await markPublished(typed.dir, typed.pieces[0].id, `${SITE}/blog/piece-0`, { date: "2026-12-22", now: tuesday });
    const file = (dir: string, name: string) => fs.readFileSync(path.join(dir, name), "utf8");
    assert.equal(file(found.dir, path.join("content", there.id, "publish.json")), file(typed.dir, path.join("content", typed.pieces[0].id, "publish.json")));
    // The live one isn't looked for again; the other is, and still says nothing new.
    const again = await findLive(found.dir, { articleAddress: ADDRESS, fetcher: pages({}), apiFetcher: apis({}), now: tuesday });
    assert.deepEqual(again.map(({ piece, outcome, changed }) => [piece, outcome, changed]), [[notYet.id, "waiting", false]]);
  });

  test("only approved pieces, not sent elsewhere, approved in the last 120 days; nothing without an address", async () => {
    const { dir, pieces } = workspace("address-which", [TITLE, "Sent to WordPress?", "In review?", "Approved long ago?", "Made a Word document?"]);
    const [, toWordPress, inReview, old, document] = pieces;
    sent(dir, toWordPress.id, { wordpress: wordpressSent });
    sent(dir, document.id, { document: { at: "2026-12-15T10:00:00.000Z", file: "x.docx" } });
    const plan = loadPlan(dir)!;
    savePlan(
      dir,
      {
        ...plan,
        pieces: plan.pieces.map((piece) => (piece.id === inReview.id ? { ...piece, status: "review" as const } : piece.id === old.id ? { ...piece, updatedAt: "2026-07-01T09:00:00.000Z" } : piece)),
      },
      "",
    );
    const fetched: string[] = [];
    assert.deepEqual(await findLive(dir, { fetcher: pages({}, fetched), apiFetcher: apis({ [WP_POST]: { status: "draft" } }), credentials, now: tuesday }).then((items) => items.map((item) => item.piece)), [toWordPress.id]);
    assert.deepEqual(fetched, [], "without an address, no approved piece is looked for on the site");
    const calls: Call[] = [];
    const findings = await findLive(dir, { articleAddress: ADDRESS, fetcher: pages({}, fetched), apiFetcher: apis({ [WP_POST]: { status: "draft" } }, calls), credentials, now: tuesday });
    assert.deepEqual(findings.map((item) => item.piece).sort(), [pieces[0].id, toWordPress.id, document.id].sort());
    assert.deepEqual(fetched.sort(), [`${SITE}/blog/piece-0`, `${SITE}/blog/piece-4`], "WordPress's piece is asked of WordPress, not looked for at the address");
    assert.deepEqual(calls.map((call) => call.url), [`${WP_POST}?context=edit&_fields=status,link,date_gmt`]);
    // A piece with a Word document has a record, so what the look found is kept there (and said only when it changes).
    assert.equal(loadPublish(dir, document.id)!.liveCheck?.outcome, "waiting");
  });

  test("the daily run records it, with a step; a piece still waiting adds none", async () => {
    const { dir, pieces } = workspace("address-run", [TITLE, "What does a bookkeeper do for a shop?"]);
    const options = { now: tuesday, writer: null, articleAddress: ADDRESS, publishFetcher: apis({}), pageFetcher: pages({ [`${SITE}/blog/piece-0`]: articlePage(TITLE) }), envFile: null };
    const report = await runScheduled(dir, options);
    assert.deepEqual(
      report.steps.map(({ job, piece, outcome, detail }) => ({ job, piece, outcome, detail })),
      [{ job: "live", piece: pieces[0].id, outcome: "done", detail: `live at ${SITE}/blog/piece-0` }],
    );
    assert.deepEqual((await runScheduled(dir, options)).steps, []);
    // Built in the visitor's browser: recorded, and said.
    const shell = workspace("address-shell", [TITLE]);
    const shellRun = await runScheduled(shell.dir, { ...options, pageFetcher: pages({ [`${SITE}/blog/piece-0`]: shellPage(TITLE) }) });
    assert.match(shellRun.steps[0].detail, /^live at https:\/\/acme\.example\/blog\/piece-0, but .*AI crawlers read none of it/);
    assert.equal(loadPublish(shell.dir, shell.pieces[0].id)!.liveCheck?.outcome, "unreadable");
  });
});
