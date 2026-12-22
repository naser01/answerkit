import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { after, describe, test } from "node:test";
import { refreshPlan, savePlan, loadPlan } from "../src/planning/plan.ts";
import { CmsError, publishToWebflow, publishToWordPress } from "../src/publishing/cms.ts";
import { crc32, draftDocx } from "../src/publishing/docx.ts";
import { markdownToHtml, inlineHtml } from "../src/publishing/markdown.ts";
import { firstHandFacts, loadPublish, markPublished, publishPiece, PublishBlocked, recheckDates, recheckStatus } from "../src/publishing/publish.ts";
import { publishToRepo, repoConventions, RepoError, repoHost, repoTokens } from "../src/publishing/repo.ts";
import { canonicalFor, staticPage, staticPagePath } from "../src/publishing/static.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { parseFacts, parseSettings } from "../src/workspace/formats.ts";
import { parseDraft } from "../src/writing/draft.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-publish-test-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const hasGit = spawnSync("git", ["--version"]).status === 0;

/* ---------- A tiny zip reader, to read the .docx back ---------- */

function unzip(buffer: Buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const files = new Map<string, string>();
  for (let index = 0; index < count; index++) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
    const crc = buffer.readUInt32LE(offset + 16);
    const packed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const data = inflateRawSync(buffer.subarray(start, start + packed));
    assert.equal(crc32(data), crc, `${name} checksum`);
    files.set(name, data.toString("utf8"));
    offset += 46 + nameLength;
  }
  return files;
}

const DRAFT = `---
piece: bookkeeping-cost
title: "What bookkeeping costs an online shop | Acme Books"
description: "Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books starts at $49 a month."
slug: /guides/bookkeeping-cost
language: en
format: pricing-explainer
target_questions:
  - "How much does bookkeeping cost for a small online shop?"
images:
  - description: "A table of prices"
    alt: "Monthly bookkeeping prices"
schema: |
  {"@context": "https://schema.org", "@type": "Article", "headline": "How much does bookkeeping cost for a small online shop?"}
---

# How much does bookkeeping cost for a small online shop?

Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books keeps the books of online shops from $49 a month; see our [pricing](/pricing) and the [full guide](https://acme.example/guides/full).

## What you get

| Plan | Price |
|---|---|
| Starter | $49 a month |
| Growth | $99 a month |

1. **Send** your sales data.
2. We *reconcile* it.
3. You get \`monthly\` reports.

- [x] Done for you
- [ ] Nothing to install

> Books closed in days, not weeks.

${Array.from({ length: 40 }, (_, index) => `Shops need their books kept so they see cash, stock and tax clearly, item ${index}.`).join(" ")}
`;

describe("Markdown to HTML", () => {
  test("blocks and inline marks, escaped, the title taken out", () => {
    const { html, heading } = markdownToHtml(parseDraft(DRAFT).body, { dropTitle: true });
    assert.equal(heading, "How much does bookkeeping cost for a small online shop?");
    assert.doesNotMatch(html, /<h1>/);
    assert.match(html, /<h2>What you get<\/h2>/);
    assert.match(html, /<table><thead><tr><th>Plan<\/th><th>Price<\/th><\/tr><\/thead><tbody><tr><td>Starter<\/td><td>\$49 a month<\/td><\/tr>/);
    assert.match(html, /<ol><li><strong>Send<\/strong> your sales data\.<\/li><li>We <em>reconcile<\/em> it\.<\/li><li>You get <code>monthly<\/code> reports\.<\/li><\/ol>/);
    assert.match(html, /<ul><li><input type="checkbox" disabled checked> Done for you<\/li>/);
    assert.match(html, /<blockquote><p>Books closed in days, not weeks\.<\/p><\/blockquote>/);
    assert.match(html, /<a href="\/pricing">pricing<\/a>/);
  });

  test("nothing unsafe gets through", () => {
    assert.equal(inlineHtml('<script>alert(1)</script> & "x"'), "&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;");
    assert.equal(inlineHtml("[click](javascript:alert(1))"), '<a href="#">click</a>');
    assert.equal(inlineHtml("`<b>` and **bold**"), "<code>&lt;b&gt;</code> and <strong>bold</strong>");
  });
});

describe("the document target", () => {
  test("a .docx Word can open: the page, then its publishing details", () => {
    const draft = parseDraft(DRAFT);
    const files = unzip(draftDocx(draft.meta, draft.body, { piece: "bookkeeping-cost", now: new Date("2026-12-02T10:00:00.000Z") }));
    assert.deepEqual([...files.keys()], ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/_rels/document.xml.rels", "word/styles.xml", "docProps/core.xml"]);
    const document = files.get("word/document.xml")!;
    assert.match(document, /<w:pStyle w:val="Title"\/><\/w:pPr><w:r><w:t xml:space="preserve">How much does bookkeeping cost for a small online shop\?<\/w:t>/);
    assert.match(document, /<w:pStyle w:val="Heading1"\/><\/w:pPr><w:r><w:t xml:space="preserve">What you get/);
    assert.match(document, /<w:tbl>/);
    assert.match(document, /<w:hyperlink r:id="rIdLink1"/);
    assert.match(document, /☑ /);
    assert.match(document, /For publishing/);
    assert.match(document, /Monthly bookkeeping prices/);
    assert.match(files.get("word/_rels/document.xml.rels")!, /Id="rIdLink1" [^>]*Target="https:\/\/acme\.example\/guides\/full" TargetMode="External"/);
    assert.doesNotMatch(files.get("word/_rels/document.xml.rels")!, /\/pricing/, "links within the site can't be followed from Word");
    assert.match(files.get("docProps/core.xml")!, /<dc:title>What bookkeeping costs an online shop \| Acme Books<\/dc:title>/);
  });
});

/* ---------- The repository target ---------- */

function gitRepo(name: string, files: Record<string, string>) {
  const repo = fs.mkdtempSync(path.join(temp, `${name}-`));
  const git = (...args: string[]) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  for (const [key, value] of [["user.email", "test@example.com"], ["user.name", "Test"], ["core.autocrlf", "false"]]) git("config", key, value);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "site");
  return { repo, git };
}

const PAGE = { title: "How much does bookkeeping cost?", description: "A fixed monthly fee.", slug: "/guides/bookkeeping-cost", date: "2026-12-07", body: "# How much does bookkeeping cost?\n\nA fixed monthly fee.\n", heading: "How much does bookkeeping cost?" };

describe("the repository target", { skip: !hasGit }, () => {
  test("matches the existing posts, and never touches the owner's checkout", async () => {
    const post = (title: string) => `---\ntitle: "${title}"\nexcerpt: "x"\npubDate: 2026-01-01\ndraft: false\n---\n\nBody text.\n`;
    const { repo, git } = gitRepo("site", { "src/content/blog/one.md": post("One"), "src/content/blog/two.md": post("Two"), "README.md": "# Site\n" });
    // The owner is mid-work on another branch, with uncommitted changes.
    git("checkout", "-q", "-b", "owner-work");
    fs.writeFileSync(path.join(repo, "notes.txt"), "unsaved\n");
    assert.deepEqual(repoConventions(repo).keys, { title: "title", description: "excerpt", date: "pubDate", slug: null, draft: "draft" });

    const result = await publishToRepo({ repoPath: repo, base: "main", branch: "answerkit/bookkeeping-cost", page: PAGE, push: false, pullRequest: { title: "Draft", body: "x" } });
    assert.equal(result.file, "src/content/blog/bookkeeping-cost.md");
    assert.equal(result.pushed, false);
    assert.match(result.note!, /not pushed/);
    const file = git("show", `answerkit/bookkeeping-cost:${result.file}`).stdout;
    assert.equal(file, '---\ntitle: "How much does bookkeeping cost?"\nexcerpt: "A fixed monthly fee."\npubDate: 2026-12-07\ndraft: true\n---\n\nA fixed monthly fee.\n');
    assert.equal(git("branch", "--show-current").stdout.trim(), "owner-work");
    assert.equal(fs.readFileSync(path.join(repo, "notes.txt"), "utf8"), "unsaved\n");
    assert.equal(git("worktree", "list").stdout.trim().split("\n").length, 1, "the temporary worktree is gone");
    await assert.rejects(publishToRepo({ repoPath: repo, base: "main", branch: "answerkit/bookkeeping-cost", page: PAGE, push: false, pullRequest: { title: "Draft", body: "x" } }), /already exists/);
    // Sent before: the branch is reused as it is.
    const again = await publishToRepo({ repoPath: repo, base: "main", branch: "answerkit/bookkeeping-cost", page: PAGE, push: false, pullRequest: { title: "Draft", body: "x" }, reuse: true });
    assert.equal(again.commit, result.commit);
  });

  test("a pull request already open for the branch is found, not duplicated", async () => {
    const remote = fs.mkdtempSync(path.join(temp, "remote2-"));
    spawnSync("git", ["init", "-q", "--bare", remote]);
    const { repo, git } = gitRepo("again", { "index.html": "x\n" });
    git("remote", "add", "origin", remote);
    git("config", "remote.origin.url", "https://github.com/acme/site.git");
    git("config", "remote.origin.pushurl", remote);
    const fetcher = (async (url: string, init: RequestInit = {}) =>
      init.method === "POST"
        ? new Response(JSON.stringify({ message: "Validation Failed", errors: [{ message: "A pull request already exists for acme:answerkit/z." }] }), { status: 422 })
        : new Response(JSON.stringify([{ html_url: "https://github.com/acme/site/pull/3", draft: true }]), { status: 200 })) as typeof fetch;
    const result = await publishToRepo({ repoPath: repo, base: "main", branch: "answerkit/z", page: PAGE, push: true, pullRequest: { title: "t", body: "b" }, token: "t", fetcher });
    assert.deepEqual(result.pullRequest, { url: "https://github.com/acme/site/pull/3", draft: true });
  });

  test("where a repository lives: GitHub, GitLab (nested groups, its own server) or Bitbucket; any other isn't asked", () => {
    assert.deepEqual(repoHost("https://github.com/acme/site.git"), { host: "github", origin: "https://github.com", path: "acme/site" });
    assert.deepEqual(repoHost("git@github.com:acme/site.git"), { host: "github", origin: "https://github.com", path: "acme/site" });
    assert.deepEqual(repoHost("https://oauth2@gitlab.com/acme/web/site.git"), { host: "gitlab", origin: "https://gitlab.com", path: "acme/web/site" });
    assert.deepEqual(repoHost("ssh://git@gitlab.acme.example:2222/team/site.git"), { host: "gitlab", origin: "https://gitlab.acme.example", path: "team/site" });
    assert.deepEqual(repoHost("https://x-token-auth@bitbucket.org/acme/site"), { host: "bitbucket", origin: "https://bitbucket.org", path: "acme/site" });
    for (const other of ["/srv/git/site.git", "C:\\repos\\site", "https://codeberg.org/acme/site.git", "https://github.com/acme/site/extra", "https://gitlab.com/acme/../site.git", "https://bitbucket.org/acme"]) {
      assert.equal(repoHost(other), null, other);
    }
  });

  test("GitLab: a draft merge request, found again if one is open; Bitbucket: a draft pull request; each with its own token", async () => {
    const remote = fs.mkdtempSync(path.join(temp, "remote-hosts-"));
    spawnSync("git", ["init", "-q", "--bare", remote]);
    const hosted = (name: string, url: string) => {
      const made = gitRepo(name, { "index.html": "x\n" });
      made.git("remote", "add", "origin", remote);
      made.git("config", "remote.origin.url", url);
      made.git("config", "remote.origin.pushurl", remote);
      return made.repo;
    };
    const calls: { url: string; method: string; authorization: string | null; body: Record<string, unknown> | null }[] = [];
    const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const fetcher = (async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? "GET";
      calls.push({ url, method, authorization: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : null });
      const project = "https://gitlab.com/api/v4/projects/acme%2Fweb%2Fsite/merge_requests";
      if (url === project && method === "POST") {
        return calls.filter((call) => call.url === project && call.method === "POST").length === 1
          ? respond(201, { iid: 4, web_url: "https://gitlab.com/acme/web/site/-/merge_requests/4", draft: true })
          : respond(409, { message: ["Another open merge request already exists for this source branch: !4"] });
      }
      if (url === `${project}?state=opened&source_branch=${encodeURIComponent("answerkit/lab-again")}`) return respond(200, [{ iid: 4, web_url: "https://gitlab.com/acme/web/site/-/merge_requests/4", draft: true }]);
      if (url === "https://api.bitbucket.org/2.0/repositories/acme/site/pullrequests" && method === "POST") return respond(201, { id: 9, draft: true, links: { html: { href: "https://bitbucket.org/acme/site/pull-requests/9" } } });
      return respond(404, { message: "not here" });
    }) as typeof fetch;
    const tokens = { github: "site-github", gitlab: "site-gitlab", bitbucket: "site-bitbucket" };

    const lab = hosted("lab", "https://gitlab.com/acme/web/site.git");
    const merge = await publishToRepo({ repoPath: lab, base: "main", branch: "answerkit/lab", page: PAGE, push: true, pullRequest: { title: "Draft: Pricing", body: "For review." }, token: tokens, fetcher });
    assert.deepEqual(merge.pullRequest, { url: "https://gitlab.com/acme/web/site/-/merge_requests/4", draft: true });
    assert.deepEqual(calls[0].body, { source_branch: "answerkit/lab", target_branch: "main", title: "Draft: Pricing", description: "For review.", remove_source_branch: true });
    assert.equal(calls[0].authorization, "Bearer site-gitlab");
    assert.match(merge.compareUrl!, /^https:\/\/gitlab\.com\/acme\/web\/site\/-\/merge_requests\/new\?merge_request%5Bsource_branch%5D=answerkit%2Flab/);
    // A fix's title gets GitLab's draft mark; sent again, the open one is pointed at.
    const again = await publishToRepo({ repoPath: lab, base: "main", branch: "answerkit/lab-again", page: PAGE, push: true, pullRequest: { title: "Fix: titles", body: "b" }, token: tokens, fetcher });
    assert.equal(calls.filter((call) => call.method === "POST").at(-1)!.body!.title, "Draft: Fix: titles");
    assert.deepEqual(again.pullRequest, { url: "https://gitlab.com/acme/web/site/-/merge_requests/4", draft: true });

    const bucket = hosted("bucket", "https://bitbucket.org/acme/site.git");
    const pull = await publishToRepo({ repoPath: bucket, base: "main", branch: "answerkit/bucket", page: PAGE, push: true, pullRequest: { title: "Draft: Pricing", body: "For review." }, token: tokens, fetcher });
    assert.deepEqual(pull.pullRequest, { url: "https://bitbucket.org/acme/site/pull-requests/9", draft: true });
    const sentToBucket = calls.at(-1)!;
    assert.deepEqual(sentToBucket.body, { title: "Draft: Pricing", description: "For review.", source: { branch: { name: "answerkit/bucket" } }, destination: { branch: { name: "main" } }, draft: true, close_source_branch: true });
    assert.equal(sentToBucket.authorization, "Bearer site-bitbucket");
    assert.ok(!calls.some((call) => call.url.includes("api.github.com")), "GitHub's API isn't asked");

    // Without a token: pushed, with the link that opens it.
    const bare = await publishToRepo({ repoPath: bucket, base: "main", branch: "answerkit/bucket-link", page: PAGE, push: true, pullRequest: { title: "t", body: "b" }, token: { github: "site-github" }, fetcher });
    assert.equal(bare.pullRequest, null);
    assert.match(bare.note!, /^Open the draft pull request from https:\/\/bitbucket\.org\/acme\/site\/pull-requests\/new\?source=answerkit%2Fbucket-link&dest=main \(or set BITBUCKET_TOKEN/);
    // Refused: said, with the link.
    const refusing = (async () => respond(403, { error: { message: "Your credentials lack one or more required privilege scopes." } })) as typeof fetch;
    const refused = await publishToRepo({ repoPath: lab, base: "main", branch: "answerkit/lab-refused", page: PAGE, push: true, pullRequest: { title: "t", body: "b" }, token: tokens, fetcher: refusing });
    assert.match(refused.note!, /^GitLab didn't open the merge request \(403: .*\)\. The token can't open merge requests here: it needs the api scope.*Open it from https:\/\/gitlab\.com\//);
  });

  test("each host's token: those given are the only ones used, else the environment's", () => {
    Object.assign(process.env, { GITHUB_TOKEN: "env-github", GITLAB_TOKEN: "env-gitlab", BITBUCKET_TOKEN: "env-bitbucket", BITBUCKET_EMAIL: "owner@acme.example" });
    try {
      assert.deepEqual(repoTokens(), { github: "env-github", gitlab: "env-gitlab", bitbucket: "env-bitbucket", bitbucketEmail: "owner@acme.example" });
      assert.deepEqual(repoTokens({ gitlab: { token: "site-gitlab" } }), { github: undefined, gitlab: "site-gitlab", bitbucket: undefined });
    } finally {
      for (const name of ["GITHUB_TOKEN", "GITLAB_TOKEN", "BITBUCKET_TOKEN", "BITBUCKET_EMAIL"]) delete process.env[name];
    }
  });

  test("pushes, and opens a draft pull request (or an ordinary one where drafts aren't allowed)", async () => {
    const remote = fs.mkdtempSync(path.join(temp, "remote-"));
    spawnSync("git", ["init", "-q", "--bare", remote]);
    const { repo, git } = gitRepo("pushed", { "index.html": "<h1>Site</h1>\n" });
    git("remote", "add", "origin", remote);
    git("push", "-q", "origin", "main");
    const result = await publishToRepo({ repoPath: repo, branch: "answerkit/x", page: PAGE, push: true, pullRequest: { title: "Draft", body: "x" } });
    assert.equal(result.pushed, true);
    assert.equal(result.file, "content/answerkit/bookkeeping-cost.md", "no posts yet: a content folder of its own, with the heading kept");
    assert.match(spawnSync("git", ["-C", remote, "branch"], { encoding: "utf8" }).stdout, /answerkit\/x/);
    assert.match(result.note!, /isn't on GitHub/);

    // On GitHub, with a token.
    const { repo: hub, git: hubGit } = gitRepo("hub", { "index.html": "x\n" });
    hubGit("remote", "add", "origin", remote);
    hubGit("config", "remote.origin.pushurl", remote);
    hubGit("config", "remote.origin.url", "https://github.com/acme/site.git");
    hubGit("config", "remote.origin.pushurl", remote);
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url, body });
      return body.draft
        ? new Response(JSON.stringify({ message: "Validation Failed", errors: [{ message: "Draft pull requests are not supported in this repository." }] }), { status: 422 })
        : new Response(JSON.stringify({ html_url: "https://github.com/acme/site/pull/7" }), { status: 201 });
    }) as typeof fetch;
    const opened = await publishToRepo({ repoPath: hub, base: "main", branch: "answerkit/y", page: PAGE, push: true, pullRequest: { title: "Draft: Pricing", body: "x" }, token: "test-token", fetcher });
    assert.deepEqual(opened.pullRequest, { url: "https://github.com/acme/site/pull/7", draft: false });
    assert.match(opened.note!, /doesn't support draft pull requests/);
    assert.equal(calls[0].url, "https://api.github.com/repos/acme/site/pulls");
    assert.equal(calls[0].body.draft, true);
    assert.equal(calls[1].body.title, "Draft: Draft: Pricing");
  });

  test("a static page for a site without a Markdown blog: crawlable without JavaScript", async () => {
    const { repo, git } = gitRepo("spa", { "index.html": "<div id=root></div>\n", "public/_redirects": "/* /index.html 200\n" });
    const document = staticPage({
      title: "What bookkeeping costs | Acme Books",
      heading: "How much does bookkeeping cost?",
      description: 'A fixed monthly fee, from $49 <a "month">.',
      language: "en",
      canonical: canonicalFor("https://acme.example/", "/guides/Bookkeeping Cost"),
      schema: '{"@context":"https://schema.org","@type":"Article","headline":"</script><b>x"}',
      html: "<p>A fixed monthly fee.</p>",
      home: "https://acme.example/",
      brand: "Acme Books",
    });
    const result = await publishToRepo({
      repoPath: repo,
      base: "main",
      branch: "answerkit/static",
      page: PAGE,
      push: false,
      pullRequest: { title: "Draft", body: "x" },
      file: { path: staticPagePath("public", "/guides/Bookkeeping Cost"), text: document },
    });
    assert.equal(result.file, "public/guides/bookkeeping-cost/index.html");
    const page = git("show", `answerkit/static:${result.file}`).stdout;
    assert.match(page, /^<!doctype html>\n<html lang="en">/);
    assert.match(page, /<title>What bookkeeping costs \| Acme Books<\/title>/);
    assert.match(page, /<meta name="description" content="A fixed monthly fee, from \$49 &lt;a &quot;month&quot;&gt;\.">/);
    assert.match(page, /<link rel="canonical" href="https:\/\/acme\.example\/guides\/bookkeeping-cost\/">/);
    assert.match(page, /"mainEntityOfPage":"https:\/\/acme\.example\/guides\/bookkeeping-cost\/"/);
    assert.doesNotMatch(page, /<\/script><b>/, "nothing in the structured data can close its script element");
    assert.match(page, /<h1>How much does bookkeeping cost\?<\/h1>\n<p>A fixed monthly fee\.<\/p>/);
    assert.doesNotMatch(page, /<script(?! type="application\/ld\+json")/, "no scripts to run");
  });

  test("not a repository", async () => {
    await assert.rejects(publishToRepo({ repoPath: fs.mkdtempSync(path.join(temp, "plain-")), branch: "b", page: PAGE, push: false, pullRequest: { title: "t", body: "b" } }), RepoError);
  });
});

/* ---------- WordPress and Webflow, on saved responses ---------- */

const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("WordPress", () => {
  test("a draft post, through ?rest_route= when pretty permalinks are off; then updated, not duplicated", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("/wp-json/")) return respond(404, { code: "rest_no_route" });
      return respond(url.includes("/posts/12") ? 200 : 201, { id: 12, status: "draft", link: "http://localhost:8080/?p=12" });
    }) as typeof fetch;
    const page = { title: "T", description: "D", slug: "/guides/bookkeeping-cost", html: "<p>x</p>" };
    const result = await publishToWordPress({ siteUrl: "http://localhost:8080/", user: "admin", password: "abcd efgh ijkl", page, fetcher });
    assert.deepEqual(result, { id: 12, status: "draft", link: "http://localhost:8080/?p=12", editUrl: "http://localhost:8080/wp-admin/post.php?post=12&action=edit", updated: false });
    assert.equal(calls[1].url, "http://localhost:8080/?rest_route=/wp/v2/posts");
    const sent = JSON.parse(String(calls[1].init.body));
    assert.deepEqual(sent, { title: "T", content: "<p>x</p>", excerpt: "D", slug: "bookkeeping-cost", status: "draft" });
    assert.equal((calls[1].init.headers as Record<string, string>).Authorization, `Basic ${Buffer.from("admin:abcdefghijkl").toString("base64")}`);
    const updated = await publishToWordPress({ siteUrl: "http://localhost:8080", user: "admin", password: "x", page, existingId: 12, fetcher });
    assert.equal(updated.updated, true);
    assert.equal(calls.at(-1)!.url, "http://localhost:8080/?rest_route=/wp/v2/posts/12");
    await assert.rejects(publishToWordPress({ siteUrl: "http://x.test", user: "a", password: "b", page, fetcher: (async () => respond(401, { message: "Invalid" })) as typeof fetch }), /refused the user or application password/);
    // A fresh install with plain permalinks answers /wp-json/ with its home page.
    const homePage = (async (url: string) =>
      url.includes("/wp-json/") ? new Response("<!DOCTYPE html><html></html>", { status: 200, headers: { "content-type": "text/html" } }) : respond(201, { id: 3, status: "draft" })) as typeof fetch;
    assert.equal((await publishToWordPress({ siteUrl: "http://x.test", user: "a", password: "b", page, fetcher: homePage })).id, 3);
  });
});

describe("Webflow", () => {
  const collection = {
    id: "col1",
    displayName: "Blog Posts",
    fields: [
      { slug: "name", type: "PlainText", isRequired: true },
      { slug: "slug", type: "PlainText", isRequired: true },
      { slug: "post-body", displayName: "Post Body", type: "RichText", isRequired: false },
      { slug: "post-summary", displayName: "Post Summary", type: "PlainText", isRequired: false },
      { slug: "main-image", type: "Image", isRequired: false },
    ],
  };
  const api = (overrides: Record<string, unknown> = {}) => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null });
      const route = url.replace("https://api.webflow.com/v2", "");
      if (route in overrides) return respond(200, overrides[route]);
      if (route === "/sites") return respond(200, { sites: [{ id: "site1", displayName: "Acme" }] });
      if (route === "/sites/site1/collections") return respond(200, { collections: [{ id: "col0", displayName: "Team" }, { id: "col1", displayName: "Blog Posts" }] });
      if (route === "/collections/col1") return respond(200, collection);
      if (route === "/collections/col1/items") return respond(202, { id: "item9" });
      return respond(404, { message: "not found" });
    }) as typeof fetch;
    return { calls, fetcher };
  };
  const page = { title: "T", description: "D", slug: "/guides/bookkeeping-cost", html: "<p>x</p>" };

  test("finds the blog collection and its fields; the item is a draft", async () => {
    const { calls, fetcher } = api();
    const result = await publishToWebflow({ token: "t", page, fetcher });
    assert.deepEqual(result, { itemId: "item9", collectionId: "col1", collection: "Blog Posts", fields: { body: "post-body", summary: "post-summary" }, updated: false });
    const create = calls.find((call) => call.method === "POST")!;
    assert.deepEqual(create.body, { isArchived: false, isDraft: true, fieldData: { name: "T", slug: "bookkeeping-cost", "post-body": "<p>x</p>", "post-summary": "D" } });
  });

  test("asks which collection when it can't tell, and refuses fields it can't fill", async () => {
    const { fetcher } = api({ "/sites/site1/collections": { collections: [{ id: "a", displayName: "Posts" }, { id: "b", displayName: "News" }] } });
    await assert.rejects(publishToWebflow({ token: "t", page, fetcher }), /set publish\.webflow\.collection_id in answerkit\.yaml to one of a \(Posts, Acme\); b \(News, Acme\)/);
    const strict = api({ "/collections/col1": { ...collection, fields: [...collection.fields, { slug: "author", displayName: "Author", type: "Reference", isRequired: true }] } });
    await assert.rejects(publishToWebflow({ token: "t", collectionId: "col1", page, fetcher: strict.fetcher }), /requires Author/);
    await assert.rejects(publishToWebflow({ token: "bad", page, fetcher: (async () => respond(401, { message: "Unauthorized" })) as typeof fetch }), CmsError);
  });
});

/* ---------- The gates, the record and the re-checks ---------- */

describe("publishing a piece", async () => {
  const workspace = path.join(temp, "acme");
  initWorkspace(workspace, { site: "https://acme.example" });
  fs.writeFileSync(path.join(workspace, "profile.yaml"), fs.readFileSync(path.join(workspace, "profile.yaml"), "utf8").replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^languages: \[\]$/m, "languages: [en]"));
  fs.writeFileSync(
    path.join(workspace, "facts.md"),
    "# Facts\n\n## Prices\n\n- Acme Books keeps the books of online shops from $49 a month [source: pricing page]\n- The Growth plan is $99 a month [source: pricing page]\n",
  );
  const wednesday = new Date(2026, 11, 2, 12);
  const gap = (id: string, title: string) => ({
    kind: "new_article" as const,
    fingerprint: `question:${id}`,
    questionId: id,
    title,
    rationale: "AI named Acme Books in 0 of 2 answers.",
    score: 90,
    evidence: { runId: "c", runAt: "2026-12-01T00:00:00.000Z", brand: "Acme Books", intent: "pricing", competitors: [], pages: [] },
  });
  const plan = refreshPlan(null, { gaps: [gap("q1", "How much does bookkeeping cost for a small online shop?"), gap("q2", "Second question?")], search: [], facts: [] }, {
    pace: { perWeek: 1, days: ["monday", "thursday"] },
    check: "c",
    facts: [],
    now: wednesday,
  }).plan;
  savePlan(workspace, plan, "");
  const [piece, other] = plan.pieces;
  const draftFile = path.join(workspace, "content", piece.id, "draft.md");
  fs.mkdirSync(path.dirname(draftFile), { recursive: true });
  fs.writeFileSync(draftFile, DRAFT.replace("piece: bookkeeping-cost", `piece: ${piece.id}`));
  const setStatus = (id: string, status: string) => {
    const current = loadPlan(workspace)!;
    savePlan(workspace, { ...current, pieces: current.pieces.map((item) => (item.id === id ? { ...item, status: status as never } : item)) }, "");
  };
  const blocked = async (id: string) => {
    try {
      await publishPiece(workspace, id, "document", { now: wednesday });
      return [];
    } catch (error) {
      if (error instanceof PublishBlocked) return error.reasons;
      throw error;
    }
  };

  test("not until the owner approves it", async () => {
    const reasons = await blocked(piece.id);
    assert.deepEqual(reasons.length, 1, reasons.join("\n"));
    assert.match(reasons[0], /hasn't approved it \(it's "planned"\)/);
  });

  test("not with [to confirm], an open comment or none of the business's facts", async () => {
    setStatus(piece.id, "approved");
    fs.writeFileSync(draftFile, fs.readFileSync(draftFile, "utf8").replace("| Growth | $99 a month |", "| Growth | $99 a month [to confirm] |"));
    fs.writeFileSync(path.join(workspace, "content", piece.id, "comments.md"), "- [ ] 2026-12-02: shorter\n");
    const reasons = await blocked(piece.id);
    assert.ok(reasons.some((reason) => /1 sentence is still marked \[to confirm\]/.test(reason)), reasons.join("\n"));
    assert.ok(reasons.some((reason) => /1 comment is still open/.test(reason)));
    fs.writeFileSync(draftFile, fs.readFileSync(draftFile, "utf8").replace(" [to confirm]", ""));
    fs.rmSync(path.join(workspace, "content", piece.id, "comments.md"));
    assert.deepEqual(firstHandFacts(fs.readFileSync(draftFile, "utf8"), parseFacts("- Something else entirely about tax returns [source: x]").value, { name: "Acme Books", aliases: [] }), []);
  });

  test("an approved piece goes out, its re-checks scheduled from its date, with the before numbers", async () => {
    const { record, result } = await publishPiece(workspace, piece.id, "document", { now: wednesday });
    assert.equal(result.file, `content/${piece.id}/bookkeeping-cost.docx`);
    assert.ok(fs.existsSync(path.join(workspace, String(result.file))));
    assert.equal(record.publishDate, piece.date);
    assert.deepEqual(record.rechecks.map((recheck) => [recheck.weeks, recheck.due]), recheckDates(piece.date!).map((recheck) => [recheck.weeks, recheck.due]));
    assert.deepEqual(record.baseline, [{ question: piece.title, questionId: "q1", named: null, total: null, check: null }], "no check yet asked it");
    assert.equal(loadPublish(workspace, piece.id)!.targets.document!.file, result.file);
  });

  test("the weekly limit", async () => {
    setStatus(other.id, "approved");
    const otherDraft = path.join(workspace, "content", other.id, "draft.md");
    fs.mkdirSync(path.dirname(otherDraft), { recursive: true });
    fs.writeFileSync(
      otherDraft,
      DRAFT.replace("piece: bookkeeping-cost", `piece: ${other.id}`)
        .replace(/slug: .*/, "slug: /guides/second")
        .replace(/Shops need their books kept so they see cash, stock and tax clearly, item (\d+)\./g, "A second page answers a different question, part $1."),
    );
    const reasons = await blocked(other.id);
    assert.ok(reasons.some((reason) => /1 piece has already gone out this week, the limit in answerkit\.yaml \(content: per_week: 1\)/.test(reason)), reasons.join("\n"));
    // The same piece can go to another target the same week.
    assert.deepEqual(await blocked(piece.id), []);
  });

  test("sign-ins given by whoever runs the kit are the only ones used", { skip: !hasGit }, async () => {
    // The environment holds other sign-ins: none of them may be used once the caller gives its own.
    const fromEnvironment = { WORDPRESS_USER: "env-user", WORDPRESS_APP_PASSWORD: "env-password", WEBFLOW_API_TOKEN: "env-webflow", GITHUB_TOKEN: "env-github" };
    Object.assign(process.env, fromEnvironment);
    const sent: { url: string; authorization: string }[] = [];
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      sent.push({ url, authorization: String((init.headers as Record<string, string> | undefined)?.Authorization ?? "") });
      if (url === "https://api.webflow.com/v2/collections/col1") {
        return respond(200, { id: "col1", displayName: "Blog", fields: [{ slug: "name", type: "PlainText" }, { slug: "slug", type: "PlainText" }, { slug: "post-body", type: "RichText" }] });
      }
      if (url === "https://api.webflow.com/v2/collections/col1/items") return respond(202, { id: "item1" });
      if (url === "https://api.github.com/repos/acme/site/pulls") return respond(201, { html_url: "https://github.com/acme/site/pull/1" });
      return respond(201, { id: 5, status: "draft" });
    }) as typeof fetch;
    try {
      const wordpress = await publishPiece(workspace, piece.id, "wordpress", {
        wordpressUrl: "https://blog.acme.example",
        credentials: { wordpress: { user: "site-user", password: "abcd efgh" } },
        fetcher,
        now: wednesday,
      });
      assert.equal(wordpress.result.id, 5);
      assert.equal(sent.at(-1)!.authorization, `Basic ${Buffer.from("site-user:abcdefgh").toString("base64")}`);

      const webflow = await publishPiece(workspace, piece.id, "webflow", { webflowCollection: "col1", credentials: { webflow: { token: "site-webflow" } }, fetcher, now: wednesday });
      assert.equal(webflow.result.itemId, "item1");
      assert.ok(sent.filter((call) => call.url.startsWith("https://api.webflow.com")).every((call) => call.authorization === "Bearer site-webflow"));

      // A repository given by the caller, as a static page, with the caller's token for the pull request.
      const remote = fs.mkdtempSync(path.join(temp, "given-remote-"));
      spawnSync("git", ["init", "-q", "--bare", remote]);
      const { repo, git } = gitRepo("given", { "index.html": "<div id=root></div>\n" });
      git("remote", "add", "origin", "https://github.com/acme/site.git");
      git("config", "remote.origin.pushurl", remote);
      const repository = await publishPiece(workspace, piece.id, "repo", { repo: { path: repo, base: "main", format: "html" }, push: true, credentials: { github: { token: "site-github" } }, fetcher, now: wednesday });
      assert.equal(repository.result.file, "public/guides/bookkeeping-cost/index.html");
      assert.deepEqual(repository.result.pullRequest, { url: "https://github.com/acme/site/pull/1", draft: true });
      assert.equal(sent.at(-1)!.authorization, "Bearer site-github");

      // Given, but not for this target: the environment's aren't used in their place.
      await assert.rejects(
        publishPiece(workspace, piece.id, "wordpress", { wordpressUrl: "https://blog.acme.example", credentials: { webflow: { token: "x" } }, fetcher, now: wednesday }),
        /WordPress needs a user and an application password in this site's connection/,
      );
      await assert.rejects(publishPiece(workspace, piece.id, "webflow", { webflowCollection: "col1", credentials: {}, fetcher, now: wednesday }), /Webflow needs a site API token in this site's connection/);
      const environment = [`Basic ${Buffer.from("env-user:env-password").toString("base64")}`, "Bearer env-webflow", "Bearer env-github"];
      assert.ok(sent.every((call) => !environment.includes(call.authorization)), JSON.stringify(sent));
      assert.deepEqual(Object.keys(loadPublish(workspace, piece.id)!.targets).sort(), ["document", "repo", "webflow", "wordpress"]);
      assert.doesNotMatch(fs.readFileSync(path.join(workspace, "content", piece.id, "publish.json"), "utf8"), /site-user|abcd|site-webflow|site-github/, "no sign-in is written into the workspace");
    } finally {
      for (const name of Object.keys(fromEnvironment)) delete process.env[name];
    }
  });

  test("live: published in the plan, re-checks from that day, IndexNow told", async () => {
    fs.writeFileSync(path.join(workspace, "answerkit.yaml"), `${fs.readFileSync(path.join(workspace, "answerkit.yaml"), "utf8")}\npublish:\n  indexnow: true\n`);
    process.env.INDEXNOW_KEY = "0123456789abcdef";
    const calls: { url: string; body: unknown }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response("", { status: 202 });
    }) as typeof fetch;
    try {
      const record = await markPublished(workspace, piece.id, "https://acme.example/guides/bookkeeping-cost", { date: "2026-12-10", fetcher, now: wednesday });
      assert.deepEqual(record.live, { url: "https://acme.example/guides/bookkeeping-cost", date: "2026-12-10", indexnow: "accepted (202)" });
      assert.deepEqual(record.rechecks.map((recheck) => recheck.due), ["2026-12-24", "2027-01-07", "2027-02-04"]);
      assert.deepEqual(calls[0], {
        url: "https://api.indexnow.org/indexnow",
        body: { host: "acme.example", key: "0123456789abcdef", keyLocation: "https://acme.example/0123456789abcdef.txt", urlList: ["https://acme.example/guides/bookkeeping-cost"] },
      });
      assert.equal(loadPlan(workspace)!.pieces.find((item) => item.id === piece.id)!.status, "published");
    } finally {
      delete process.env.INDEXNOW_KEY;
    }
  });

  test("a re-check is done by the first check on or after its date that asks the question", async () => {
    const store = new FileCheckStore(workspace);
    const run = {
      format: 1,
      id: "2026-12-24",
      label: "2026-12-24",
      createdAt: new Date(2026, 11, 24, 9).toISOString(),
      finishedAt: null,
      status: "done" as const,
      notes: null,
      extractModel: "gpt-5.6-luna",
      brands: [{ name: "Acme Books", aliases: [], domains: [], role: "self" as const }],
      questions: [{ id: "q1", text: piece.title, intent: "pricing", language: "en" }],
      plan: [{ surface: "openai-luna-web", attempts: 1, questions: ["q1"] }],
    };
    await store.saveCheck(run);
    await store.addAnswer(run.id, { call: "a", job: "openai-luna-web/q1/1", question: "q1", surface: "openai-luna-web", attempt: 1, at: run.createdAt, model: "m", text: "Acme Books", citations: [], usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 }, searchCalls: 0, costUsd: 0, costSource: "estimate", latencyMs: 0 });
    await store.addExtraction(run.id, { call: "x", job: "openai-luna-web/q1/1", at: run.createdAt, model: "m", costUsd: 0, named: true, position: 1, mentions: [] });
    const status = await recheckStatus(workspace, new Date(2026, 11, 28, 12));
    assert.deepEqual(status.map((item) => [item.weeks, item.state]), [[2, "done"], [4, "upcoming"], [8, "upcoming"]]);
    assert.deepEqual(status[0].after, [{ question: piece.title, named: 1, total: 1 }]);
    assert.equal(loadPublish(workspace, piece.id)!.rechecks[0].check, "2026-12-24");
  });

  test("publish settings", () => {
    const parsed = parseSettings("format: 1\nassistants: [openai-luna-web]\npublish:\n  repo:\n    path: ../site\n    content_dir: src/content/blog\n  wordpress:\n    url: http://localhost:8080/\n  webflow:\n    collection_id: abc\n  indexnow: true\n");
    assert.deepEqual(parsed.value.publish, { repo: { path: "../site", contentDir: "src/content/blog", base: null, format: "markdown" }, wordpress: { url: "http://localhost:8080" }, webflow: { collectionId: "abc", siteId: null, imageField: null }, indexnow: true });
    assert.deepEqual(parsed.issues, []);
    const bad = parseSettings("format: 1\nassistants: [openai-luna-web]\npublish:\n  repo:\n    content_dir: x\n  wordpress:\n    url: example\n");
    assert.deepEqual(bad.issues.map((issue) => issue.message), ["publish: repo: `path` is missing.", "publish: wordpress: `url` should be the site's address, such as https://example.com"]);
  });
});
