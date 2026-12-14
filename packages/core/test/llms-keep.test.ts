// llms.txt kept current (A17): the live file checked by the audit
// (missing, malformed, dead links, out of date, prices that disagree with
// facts.md); the file sent to the site's repository as a draft pull
// request the kit keeps up to date, or committed with `send: auto`, and
// never over someone else's work; left alone where the site makes its
// own; and rebuilt by the daily run after a crawl or once a published
// piece is live. Repositories are real git repositories in a temporary
// folder, pushed only to a bare repository beside them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { readinessScore, type AuditChecks, type AuditFinding } from "../src/audit/checks.ts";
import type { CrawledPage, CrawlResult } from "../src/audit/crawl.ts";
import type { AuditFetcher, HttpResult } from "../src/audit/http.ts";
import { readPage } from "../src/audit/page.ts";
import { saveCrawl } from "../src/audit/store.ts";
import { answerTestQuote, latestAnswerTest, reportAnswerTest, runAnswerTest, saveAnswerTest, scoreAnswer, type AnswerTestAsk } from "../src/llms/answer-test.ts";
import { buildLlms, LLMS_DIR } from "../src/llms/build.ts";
import { liveLlmsFindings } from "../src/llms/live.ts";
import { LLMS_BRANCH, llmsDue, llmsPlace, refreshLlms } from "../src/llms/send.ts";
import { KEPT_CURRENT, repoSnapshot, updateFilesInRepo } from "../src/publishing/repo.ts";
import { runScheduled } from "../src/unattended/run.ts";
import { initWorkspace } from "../src/workspace/init.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-llms-keep-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const hasGit = spawnSync("git", ["--version"]).status === 0;
const S = "https://acme.example";
let counter = 0;

const page = (title: string, text = `${title}: invoices for small studios, sent on time and paid on time, every month of the year.`, head = "") =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="${title} for small studios.">${head}</head><body><main><h1>${title.split(" | ")[0]}</h1><p>${text}</p></main></body></html>`;

type Spec = { html?: string; status?: number; to?: string };

/** A crawl of these addresses: each a page, or an address that redirects (`to`) or fails (`status`). */
function crawlOf(pages: Record<string, Spec | string>, startedAt = "2026-12-01T08:00:00.000Z"): CrawlResult {
  const crawled: CrawledPage[] = Object.entries(pages).map(([pathname, value]) => {
    const spec: Spec = typeof value === "string" ? { html: value } : value;
    const finalUrl = S + (spec.to ?? pathname);
    const status = spec.status ?? 200;
    const html = spec.html ?? (spec.to ? (typeof pages[spec.to] === "string" ? (pages[spec.to] as string) : undefined) : undefined);
    return {
      url: S + pathname,
      finalUrl,
      status,
      redirects: spec.to ? [{ url: S + pathname, status: 301 }] : [],
      contentType: "text/html",
      ...(status === 200 && html ? { facts: readPage(html, finalUrl) } : {}),
      depth: pathname === "/" ? 0 : 1,
      inSitemap: true,
    };
  });
  return { site: `${S}/`, local: false, startedAt, robots: { state: "present", status: 200, text: "User-agent: *\nAllow: /\n" }, sitemaps: [], sitemapPages: [], pages: crawled, linkedFrom: {}, notFetched: 0, probes: { browser: { token: "browser", status: 200, challenge: false, words: 10 }, crawlers: [] }, httpRedirect: null } as unknown as CrawlResult;
}

/** Answers from a table of addresses; everything else is a 404. Records what was asked. */
function fetcher(pages: Record<string, string>, asked: string[] = []): AuditFetcher {
  return async (url) => {
    asked.push(url);
    const body = pages[url];
    const result: HttpResult = { url, finalUrl: url, status: body === undefined ? 404 : 200, headers: { "content-type": url.endsWith(".txt") ? "text/plain" : "text/html" }, body: body ?? "Not found", redirects: [] };
    return result;
  };
}

function gitRepo(files: Record<string, string>) {
  const repo = path.join(temp, `site${++counter}`);
  fs.mkdirSync(repo);
  const git = (...args: string[]) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  for (const [key, value] of [["user.email", "t@example.com"], ["user.name", "T"], ["core.autocrlf", "false"]]) git("config", key, value);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "site");
  return { repo, git };
}

/** A repository with a bare remote it has pushed main to. */
function withRemote(files: Record<string, string>) {
  const made = gitRepo(files);
  const bare = path.join(temp, `remote${++counter}.git`);
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  made.git("remote", "add", "origin", bare);
  made.git("push", "-q", "origin", "main");
  made.git("fetch", "-q", "origin");
  const remote = (...args: string[]) => spawnSync("git", ["--git-dir", bare, ...args], { encoding: "utf8" });
  return { ...made, bare, remote };
}

const PR = { title: "llms.txt", body: "The file." };

describe("the live llms.txt, checked by the audit", () => {
  const pages = {
    "/": page("Acme | Invoices for small studios"),
    "/pricing": page("Pricing | Acme", "Plans from $29 a month, with a free trial for every studio that signs up this year."),
    "/old-pricing": { to: "/pricing" },
    "/gone": { status: 404 },
    "/hidden": page("Hidden | Acme", undefined, '<meta name="robots" content="noindex">'),
    "/guides/cost": page("What invoicing costs | Acme"),
  };

  test("no file: a suggestion, not a fault (it doesn't count towards the score)", async () => {
    const crawl = crawlOf(pages);
    const missing = await liveLlmsFindings({ llms: { url: `${S}/llms.txt`, status: 404, text: null } }, crawl);
    assert.deepEqual(missing.map((finding) => finding.id), ["llms-missing"]);
    assert.equal(missing[0].severity, "low");
    const page200 = await liveLlmsFindings({ llms: { url: `${S}/llms.txt`, status: 200, text: null } }, crawl);
    assert.match(page200[0].title, /answers with a page/);

    const crawlers = ["Googlebot", "Bingbot", "OAI-SearchBot", "PerplexityBot", "Claude-SearchBot"].map((token) => ({ token, robots: "allowed", live: "ok" }));
    const score = (findings: AuditFinding[]) => readinessScore({ findings, crawlers, pages: [] } as unknown as AuditChecks);
    const finding = (id: string, severity: AuditFinding["severity"]): AuditFinding => ({ id, severity, scope: "site", title: id, why: "", fix: "", pages: [] });
    assert.equal(score([finding("llms-missing", "low"), finding("llms-format", "low")]), score([]), "a missing or malformed file costs nothing");
    assert.ok(score([finding("llms-dead-links", "medium")]) < score([]), "a file that sends readers nowhere does");
  });

  test("dead links, addresses that moved or are hidden, key pages left out, prices facts.md doesn't have", async () => {
    const text = [
      "# Acme",
      "",
      "> Invoices for small studios. Plans from $49 a month.",
      "",
      "## Pages",
      "",
      `- [Home](${S}/)`,
      `- [Pricing](${S}/old-pricing): what it costs`,
      `- [Gone](${S}/gone)`,
      `- [Hidden](${S}/hidden)`,
      `- [Not crawled](${S}/unknown)`,
      "- [Docs](https://docs.elsewhere.example/): another site's",
      "",
    ].join("\n");
    const asked: string[] = [];
    const found = await liveLlmsFindings({ llms: { url: `${S}/llms.txt`, status: 200, text } }, crawlOf(pages), {
      fetch: fetcher({}, asked),
      factPrices: ["$29"],
      published: [`${S}/guides/cost`],
    });
    const by = new Map(found.map((finding) => [finding.id, finding]));
    assert.deepEqual([...by.keys()].sort(), ["llms-dead-links", "llms-disagrees", "llms-stale"]);
    assert.deepEqual(asked, [`${S}/unknown`], "only the site's own link the crawl didn't read is fetched");
    assert.deepEqual(by.get("llms-dead-links")!.pages.map((item) => [item.url, item.detail]), [
      [`${S}/gone`, "answers 404"],
      [`${S}/unknown`, "answers 404"],
    ]);
    const stale = new Map(by.get("llms-stale")!.pages.map((item) => [item.url, item.detail]));
    assert.equal(stale.get(`${S}/old-pricing`), `moved to ${S}/pricing`);
    assert.equal(stale.get(`${S}/hidden`), "the page is marked noindex");
    assert.match(stale.get(`${S}/pricing`) ?? "", /key page \(pricing\), not listed/);
    assert.equal(stale.get(`${S}/guides/cost`), "published with Answerkit, not listed");
    assert.ok(!stale.has(`${S}/`), "the home page is listed");
    assert.match(by.get("llms-disagrees")!.pages[0].detail ?? "", /the file says \$49; facts\.md says \$29/);

    // The same prices as facts.md, and a file that keeps the rules: nothing to say about either.
    const agreeing = await liveLlmsFindings({ llms: { url: `${S}/llms.txt`, status: 200, text: text.replace("$49", "$29") } }, crawlOf(pages), { factPrices: ["$29"] });
    assert.ok(!agreeing.some((finding) => finding.id === "llms-disagrees" || finding.id === "llms-format"));
    const twoTitles = await liveLlmsFindings({ llms: { url: `${S}/llms.txt`, status: 200, text: `${text}\n# Another title\n` } }, crawlOf(pages));
    assert.ok(twoTitles.some((finding) => finding.id === "llms-format"));
    assert.ok(twoTitles.every((finding) => !/makes this file/.test(finding.fix)), "a file of the site's own names no plugin");

    // A file an SEO plugin makes: changed in its settings, or handed to the plugin that makes it from live content.
    const yoast = await liveLlmsFindings({ llms: { url: `${S}/llms.txt`, status: 200, text: `${text}\nGenerated by Yoast SEO v26.5, this is an llms.txt file, meant for consumption by LLMs.\n` } }, crawlOf(pages), { fetch: fetcher({}, []) });
    const staleFix = yoast.find((finding) => finding.id === "llms-stale")!.fix;
    assert.match(staleFix, /Yoast SEO makes this file, so it's changed in Yoast SEO → Settings → Site features → llms\.txt/);
    assert.match(staleFix, /turn Yoast SEO's llms\.txt off and use the Answerkit llms\.txt plugin/);
  });
});

describe("where the file goes in the site's repository", { skip: !hasGit }, () => {
  test("the served folder by framework; a site that makes its own is left to it; robots.txt only as a file there", () => {
    const place = (files: Record<string, string>, repo: { format?: "markdown" | "html"; contentDir?: string } = {}) =>
      llmsPlace(repoSnapshot(gitRepo(files).repo), { path: ".", contentDir: repo.contentDir ?? null, base: null, format: repo.format ?? "markdown" });

    const next = place({ "package.json": '{"dependencies":{"next":"16.0.0"}}', "app/llms.txt/route.ts": "export function GET() {}\n", "app/robots.ts": "export default function robots() {}\n", "public/logo.svg": "<svg/>\n" });
    assert.equal(next.kind, "own");
    assert.deepEqual(next.own, ["app/llms.txt/route.ts"]);
    assert.equal(next.robotsOwn, "app/robots.ts");
    assert.equal(next.robots, null);

    const astro = place({ "package.json": '{"dependencies":{"astro":"5.0.0"}}', "public/robots.txt": "User-agent: *\nAllow: /\n", "src/content/blog/a.md": "---\ntitle: A\n---\nA.\n" });
    assert.equal(astro.kind, "repo");
    assert.equal(astro.folder, "public");
    assert.deepEqual(astro.robots, { path: "public/robots.txt", text: "User-agent: *\nAllow: /\n" });

    assert.equal(place({ "site/index.html": "<p>Hi</p>\n" }, { format: "html", contentDir: "site" }).folder, "site");
    const jekyll = place({ "_config.yml": "title: Acme\n", "_posts/2026-12-01-a.md": "---\ntitle: A\n---\nA.\n" });
    assert.equal(jekyll.folder, "");
    assert.equal(jekyll.folderGuessed, false);
    const plugin = place({ "package.json": '{"devDependencies":{"astro-llms-txt":"1.0.0"}}' });
    assert.deepEqual(plugin.own, ["package.json (astro-llms-txt)"]);
    const bare = place({ "package.json": '{"dependencies":{"vite":"7.0.0"}}', "src/main.ts": "\n" });
    assert.equal(bare.folder, "public");
    assert.equal(bare.folderGuessed, true);
  });
});

describe("sending it, and keeping it current", { skip: !hasGit }, () => {
  test("a draft pull request's branch: sent once, left as it is when nothing changed, rebuilt when the site did", async () => {
    const { repo, git, remote } = withRemote({ "public/index.html": "<p>Hi</p>\n" });
    const send = (text: string) => updateFilesInRepo({ repoPath: repo, branch: LLMS_BRANCH, files: [{ path: "public/llms.txt", text }], message: "Update llms.txt", push: true, pullRequest: PR });

    const first = await send("# Acme\n\n> One.\n");
    assert.equal(first.mode, "branch");
    assert.equal(first.pushed, true);
    assert.deepEqual(first.files, ["public/llms.txt"]);
    assert.equal(remote("show", `${LLMS_BRANCH}:public/llms.txt`).stdout, "# Acme\n\n> One.\n");
    assert.match(remote("log", "-1", "--format=%B", LLMS_BRANCH).stdout, new RegExp(KEPT_CURRENT.replace(".", "\\.")));
    assert.equal(git("status", "--porcelain").stdout, "", "the owner's checkout isn't touched");
    assert.equal(git("branch", "--show-current").stdout.trim(), "main");

    const again = await send("# Acme\n\n> One.\n");
    assert.equal(again.commit, first.commit);
    assert.match(again.note ?? "", /already has this version/);

    const changed = await send("# Acme\n\n> Two.\n");
    assert.notEqual(changed.commit, first.commit);
    assert.equal(remote("show", `${LLMS_BRANCH}:public/llms.txt`).stdout, "# Acme\n\n> Two.\n");
    assert.equal(remote("rev-list", "--count", `main..${LLMS_BRANCH}`).stdout.trim(), "1", "one commit, the latest version");

    // Someone edits the pull request's branch: the kit leaves it alone.
    const other = path.join(temp, `clone${++counter}`);
    spawnSync("git", ["clone", "-q", "-b", LLMS_BRANCH, remote("rev-parse", "--absolute-git-dir").stdout.trim(), other]);
    const inOther = (...args: string[]) => spawnSync("git", ["-C", other, ...args], { encoding: "utf8" });
    for (const [key, value] of [["user.email", "o@example.com"], ["user.name", "O"]]) inOther("config", key, value);
    fs.writeFileSync(path.join(other, "public/llms.txt"), "# Acme\n\n> Two, edited by hand.\n");
    inOther("commit", "-q", "-am", "A light edit");
    inOther("push", "-q", "origin", LLMS_BRANCH);
    const held = await send("# Acme\n\n> Three.\n");
    assert.equal(held.mode, "held");
    assert.match(held.note ?? "", /Someone else has committed/);
    assert.equal(remote("show", `${LLMS_BRANCH}:public/llms.txt`).stdout, "# Acme\n\n> Two, edited by hand.\n");

    // Merged: the base has the file as written, so there's nothing to send.
    git("checkout", "-q", "-b", "work");
    fs.writeFileSync(path.join(repo, "public/llms.txt"), "# Acme\n\n> Four.\n");
    git("add", "-A");
    git("commit", "-q", "-m", "llms");
    git("push", "-q", "origin", "work:main");
    git("checkout", "-q", "main");
    const merged = await updateFilesInRepo({ repoPath: repo, branch: "answerkit/llms-2", files: [{ path: "public/llms.txt", text: "# Acme\n\n> Four.\n" }], message: "Update", push: true, pullRequest: PR });
    assert.equal(merged.mode, "none");
    assert.deepEqual(merged.unchanged, ["public/llms.txt"]);
  });

  test("send: auto commits onto the base branch and pushes; without pushing it goes as a branch", async () => {
    const { repo, git, remote } = withRemote({ "public/index.html": "<p>Hi</p>\n" });
    const before = git("rev-parse", "main").stdout.trim();
    const direct = await updateFilesInRepo({ repoPath: repo, branch: LLMS_BRANCH, files: [{ path: "public/llms.txt", text: "# Acme\n" }], message: "Add llms.txt", direct: true, push: true, pullRequest: PR });
    assert.equal(direct.mode, "base");
    assert.equal(remote("show", "main:public/llms.txt").stdout, "# Acme\n");
    assert.equal(git("rev-parse", "main").stdout.trim(), before, "the owner's own main moves when they pull, not before");
    assert.equal(git("status", "--porcelain").stdout, "");

    const local = gitRepo({ "public/index.html": "<p>Hi</p>\n" });
    const unpushed = await updateFilesInRepo({ repoPath: local.repo, branch: LLMS_BRANCH, files: [{ path: "public/llms.txt", text: "# Acme\n" }], message: "Add llms.txt", direct: true, push: false, pullRequest: PR });
    assert.equal(unpushed.mode, "branch");
    assert.equal(unpushed.pushed, false);
    assert.match(unpushed.note ?? "", /only when it can be pushed/);
    assert.equal(local.git("show", `${LLMS_BRANCH}:public/llms.txt`).stdout, "# Acme\n");
  });

  test("refreshLlms: written to the workspace, sent with llms-full.txt and robots.txt's pointers; held where it should be", async () => {
    const pages: Record<string, string> = {
      "/": page("Acme | Invoices for small studios"),
      "/pricing": page("Pricing | Acme", "Plans from $29 a month, with a free trial for every studio that signs up this year."),
      "/about": page("About | Acme", "Acme is made by two people in Leeds who ran a studio for ten years and hated chasing invoices."),
    };
    const live = Object.fromEntries(Object.entries(pages).map(([pathname, html]) => [S + pathname, html]));
    const { repo, git } = gitRepo({ "package.json": '{"dependencies":{"astro":"5.0.0"}}', "public/robots.txt": "User-agent: *\nAllow: /\n" });
    const dir = path.join(temp, `ws${++counter}`);
    initWorkspace(dir, { site: S });
    const profile = path.join(dir, "profile.yaml");
    fs.writeFileSync(profile, fs.readFileSync(profile, "utf8").replace(/^name: ""$/m, 'name: "Acme"'));
    fs.appendFileSync(path.join(dir, "answerkit.yaml"), `\npublish:\n  repo:\n    path: ${JSON.stringify(repo)}\n`);
    saveCrawl(dir, crawlOf(pages), new Date("2026-12-01T08:00:00Z"));

    const done = await refreshLlms(dir, { fetch: fetcher(live), send: true, push: false, now: new Date("2026-12-02T08:00:00Z") });
    assert.equal(done.held, null);
    assert.equal(done.sent?.mode, "branch");
    assert.deepEqual(done.sent?.files, ["public/llms.txt", "public/llms-full.txt", "public/robots.txt"]);
    const written = fs.readFileSync(path.join(dir, LLMS_DIR, "llms.txt"), "utf8");
    assert.equal(git("show", `${LLMS_BRANCH}:public/llms.txt`).stdout, written);
    assert.match(git("show", `${LLMS_BRANCH}:public/robots.txt`).stdout, /^User-agent: \*\nAllow: \/\n[\s\S]*llms\.txt/);
    const report = fs.readFileSync(path.join(dir, LLMS_DIR, "report.md"), "utf8");
    assert.match(report, /## Where they go\n\n- llms\.txt and llms-full\.txt: in the repository at public\/llms\.txt and public\/llms-full\.txt\.\n- robots\.txt: public\/robots\.txt/);
    assert.match(report, /- Sent: the branch answerkit\/llms \(not pushed\)/);

    // send: off holds it; offline holds it.
    const settings = path.join(dir, "answerkit.yaml");
    fs.appendFileSync(settings, "llms:\n  send: off\n");
    assert.match((await refreshLlms(dir, { fetch: fetcher(live), send: true })).held ?? "", /send: off/);
    fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace("llms:\n  send: off\n", ""));
    assert.match((await refreshLlms(dir, { offline: true, send: true })).held ?? "", /offline/);

    // A site that makes its own: never sent, and the report says to change it there.
    const own = gitRepo({ "package.json": '{"dependencies":{"next":"16.0.0"}}', "app/llms.txt/route.ts": "export function GET() {}\n" });
    fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace(JSON.stringify(repo), JSON.stringify(own.repo)));
    const left = await refreshLlms(dir, { fetch: fetcher(live), send: true });
    assert.match(left.held ?? "", /makes its own llms\.txt \(app\/llms\.txt\/route\.ts\)/);
    assert.equal(own.git("branch", "--list", LLMS_BRANCH).stdout, "");
    assert.match(fs.readFileSync(path.join(dir, LLMS_DIR, "report.md"), "utf8"), /The site makes its own llms\.txt \(app\/llms\.txt\/route\.ts\), so the kit doesn't send one/);

    // No repository: the report says where to put it, by platform.
    fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace(/\npublish:\n  repo:\n    path: .*\n/, "\n"));
    const nowhere = await refreshLlms(dir, { fetch: fetcher(live) });
    assert.equal(nowhere.sent, null);
    assert.match(fs.readFileSync(path.join(dir, LLMS_DIR, "report.md"), "utf8"), /Webflow: Site settings → SEO → LLMs\.txt[\s\S]*Shopify: a theme template named llms\.txt\.liquid/);
  });
});

describe("what the file says of each page", () => {
  test("a legal page without a description of its own gets no note: its opening is small print", async () => {
    const dir = path.join(temp, `ws${++counter}`);
    initWorkspace(dir, { site: S });
    const bare = (title: string, text: string) => `<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;
    saveCrawl(dir, crawlOf({ "/": page("Acme | Invoices for small studios"), "/imprint": bare("Imprint", "Acme Ltd, 1 High Street, Leeds. Registered number 0123456. Represented by: Jo Bloggs. Email address:"), "/terms": page("Terms | Acme") }), new Date("2026-12-01T08:00:00Z"));
    const text = (await buildLlms(dir)).text;
    assert.match(text, /- \[Imprint\]\(https:\/\/acme\.example\/imprint\)\n/);
    assert.doesNotMatch(text, /Registered number/);
    assert.match(text, /- \[Terms\]\(https:\/\/acme\.example\/terms\): Terms \| Acme for small studios\./, "its own description stays");
  });
});

describe("the answer test: what a model says from the file alone", () => {
  const context = { file: "# Acme\n\n> Invoices for small studios. Plans from $29 a month, founded in 2019.\n", names: ["Acme", "Acme Invoices"], prices: ["$29"] };

  test("each answer scored by rules: from the file, naming the business, numbers in the file, prices as facts.md has them", () => {
    const good = scoreAnswer("What does Acme cost?", { answer: "Acme's plans start at $29 a month.", inFile: true }, context);
    assert.deepEqual([good.verdict, good.names, good.unsupported, good.wrongPrices], ["answered", true, [], []]);
    assert.equal(scoreAnswer("Who has the best reviews?", { answer: "The document doesn't say.", inFile: false }, context).verdict, "not in the file");
    const invented = scoreAnswer("How many customers?", { answer: "Acme has 500 customers and started in 2019.", inFile: true }, context);
    assert.equal(invented.verdict, "says something the file doesn't");
    assert.deepEqual(invented.unsupported, ["500 customers"], "2019 is in the file");
    const price = scoreAnswer("Price?", { answer: "It costs $49 a month.", inFile: true }, { ...context, file: `${context.file}Old plan: $49 a month.\n` });
    assert.deepEqual([price.verdict, price.unsupported, price.wrongPrices], ["says something the file doesn't", [], ["$49"]]);
    assert.equal(scoreAnswer("q", { answer: "Acmeville is nice.", inFile: true }, context).names, false, "a whole name, not part of a word");
    assert.ok(answerTestQuote(10, 10_000) < 0.1, "ten questions on a 10 kB file cost cents");
  });

  test("run with only the file: summary, the questions it doesn't answer, the report's line, stale once the file changes", async () => {
    const dir = path.join(temp, `ws${++counter}`);
    initWorkspace(dir, { site: S });
    const profile = path.join(dir, "profile.yaml");
    fs.writeFileSync(profile, fs.readFileSync(profile, "utf8").replace(/^name: ""$/m, 'name: "Acme"'));
    const questionsFile = path.join(dir, "questions.yaml");
    const questions = ["How much does Acme cost?", "Which invoicing tool is best for small studios?", "Does Acme work with Xero?"];
    fs.writeFileSync(questionsFile, fs.readFileSync(questionsFile, "utf8").replace(/^questions: \[\]$/m, `questions:\n${questions.map((question) => `  - text: "${question}"`).join("\n")}`));
    const factsFile = path.join(dir, "facts.md");
    const addFact = (line: string) => fs.writeFileSync(factsFile, fs.readFileSync(factsFile, "utf8").replace("## Proof\n", () => `## Proof\n\n- ${line}\n`));
    addFact("Plans start at $29 a month. [source: https://acme.example/pricing]");
    const pages = { "/": page("Acme | Invoices for small studios"), "/pricing": page("Pricing | Acme", "Plans from $29 a month, with a free trial for every studio that signs up.") };
    saveCrawl(dir, crawlOf(pages), new Date("2026-12-01T08:00:00Z"));
    await refreshLlms(dir, { offline: true });
    const file = fs.readFileSync(path.join(dir, LLMS_DIR, "llms.txt"), "utf8");

    const inputs: string[] = [];
    const ask: AnswerTestAsk = async ({ instructions, input }) => {
      inputs.push(input);
      assert.match(instructions, /All you know about the business is DOCUMENT/);
      const question = input.split("QUESTION: ")[1];
      if (/cost/.test(question)) return { answer: "Acme's plans start at $29 a month.", inFile: true, costUsd: 0.001, model: "test-model" };
      if (/best/.test(question)) return { answer: "Acme makes invoices for small studios, so it's one to look at; it has 1,200 customers.", inFile: true, costUsd: 0.001, model: "test-model" };
      return { answer: "The document doesn't say whether it works with Xero.", inFile: false, costUsd: 0.001, model: "test-model" };
    };
    const tested = await runAnswerTest(dir, { ask, now: new Date("2026-12-03T09:00:00Z") });
    assert.equal(inputs.length, 3);
    assert.ok(inputs.every((input) => input.startsWith(`DOCUMENT:\n${file}\n\nQUESTION: `)), "the model gets the file and the question, nothing else");
    assert.deepEqual(tested.summary, { answered: 1, named: 2, notInFile: 1, unsupported: 1 });
    assert.equal(tested.costUsd, 0.003);
    assert.deepEqual(tested.items[1].unsupported, ["1,200 customers"]);

    saveAnswerTest(dir, tested);
    const markdown = fs.readFileSync(path.join(dir, LLMS_DIR, "answer-test.md"), "utf8");
    assert.match(markdown, /## Questions the file doesn't answer\n\n[^\n]+\n\n- Does Acme work with Xero\?/);
    assert.match(markdown, /## Answers that said what the file doesn't hold\n\n- Which invoicing tool is best for small studios\?: "1,200 customers"/);
    assert.ok(reportAnswerTest(dir, tested));
    const report = () => fs.readFileSync(path.join(dir, LLMS_DIR, "report.md"), "utf8");
    assert.match(report(), /## Answer test\n\nGiven only the llms\.txt, test-model answered 1 of 3 buyer questions from it and named the business in 2; 1 the file doesn't answer; 1 said something the file doesn't hold\. Tested 2026-12-03 for \$0\.003\. Every answer: llms\/answer-test\.md\.\n/);
    assert.equal(latestAnswerTest(dir)?.fileHash, tested.fileHash);

    // The file changes: the report says the test was for an earlier version.
    addFact("Founded in 2019. [source: https://acme.example/about]");
    await refreshLlms(dir, { offline: true });
    assert.match(report(), /## Answer test\n\nGiven only the llms\.txt[^\n]*\(for an earlier version of the file: run it again to test this one\)\.\n/);
  });
});

describe("the daily run keeps it current", () => {
  test("rebuilt when there's a crawl and no file, after a newer crawl, and once a published piece is live, which it then lists", async () => {
    const pages: Record<string, string> = { "/": page("Acme | Invoices for small studios"), "/pricing": page("Pricing | Acme", "Plans from $29 a month, with a free trial for every studio that signs up.") };
    const live = Object.fromEntries(Object.entries(pages).map(([pathname, html]) => [S + pathname, html]));
    const dir = path.join(temp, `ws${++counter}`);
    initWorkspace(dir, { site: S });
    const profile = path.join(dir, "profile.yaml");
    fs.writeFileSync(profile, fs.readFileSync(profile, "utf8").replace(/^name: ""$/m, 'name: "Acme"'));
    assert.equal(llmsDue(dir), null, "no crawl, nothing to write from");
    saveCrawl(dir, crawlOf(pages), new Date("2026-12-01T08:00:00Z"));
    assert.match(llmsDue(dir) ?? "", /no llms\.txt yet/);

    const tuesday = new Date("2026-12-15T09:00:00Z");
    const run = await runScheduled(dir, { now: tuesday, envFile: null, auditFetch: fetcher(live) });
    const step = run.steps.find((item) => item.job === "llms");
    assert.equal(step?.outcome, "done");
    assert.match(step?.detail ?? "", /no llms\.txt yet: \d+ link\(s\), written/);
    assert.equal(llmsDue(dir), null);
    assert.ok(!(await runScheduled(dir, { now: tuesday, envFile: null, auditFetch: fetcher(live) })).steps.some((item) => item.job === "llms"), "nothing new, nothing done");

    // A piece goes live: the next run lists it, unasked.
    const piece = path.join(dir, "content", "invoice-costs");
    fs.mkdirSync(piece, { recursive: true });
    fs.writeFileSync(path.join(piece, "draft.md"), "---\ntitle: What invoicing costs a studio\ndescription: The real cost of sending invoices.\n---\n\nIt costs less than you think.\n");
    fs.writeFileSync(path.join(piece, "publish.json"), JSON.stringify({ piece: "invoice-costs", publishDate: "2026-12-15", targets: {}, baseline: null, rechecks: [], live: { url: `${S}/guides/invoice-costs`, date: "2026-12-15", indexnow: null } }));
    assert.match(llmsDue(dir) ?? "", /guides\/invoice-costs went live/);
    const next = await runScheduled(dir, { now: new Date("2026-12-16T09:00:00Z"), envFile: null, auditFetch: fetcher(live) });
    assert.equal(next.steps.find((item) => item.job === "llms")?.outcome, "done");
    assert.match(fs.readFileSync(path.join(dir, LLMS_DIR, "llms.txt"), "utf8"), /\[What invoicing costs a studio\]\(https:\/\/acme\.example\/guides\/invoice-costs\)/);
    assert.equal(llmsDue(dir), null);

    // A newer crawl.
    saveCrawl(dir, crawlOf(pages, "2026-12-20T08:00:00.000Z"), new Date("2026-12-20T08:00:00Z"));
    assert.match(llmsDue(dir) ?? "", /newer/);
  });
});
