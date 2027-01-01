import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { makePlan } from "../src/planning/make.ts";
import { addTopic } from "../src/planning/owner.ts";
import { loadPlan } from "../src/planning/plan.ts";
import { findLive } from "../src/publishing/live.ts";
import { loadPublish, markPublished, PublishBlocked } from "../src/publishing/publish.ts";
import { improvementInfo, putBack } from "../src/writing/improve.ts";
import { DRAFT_FILE, pieceDir } from "../src/writing/pieces.ts";
import { ANSWER, approved, at, due, git, NEW_DESCRIPTION, NEW_TITLE, OLD_BODY, OLD_LINES, PAGE, pageHtml, repository, run, site, statusOf, toRepo, toWebflow, toWordPress, webflow, wordpress, workspace } from "./fixtures/improving.ts";

/* An approved improvement reaches each kind of site while its page stays
   live: WordPress, Webflow and a repository, each a stand-in that behaves
   as its documentation says. */

describe("WordPress: the post stays published, and the change waits", () => {
  test("a rewrite waits as an autosave; the live post isn't touched", async () => {
    const { dir, id } = await approved("wp-rewrite", "rewrite");
    const wp = wordpress(OLD_BODY);
    const { result } = await toWordPress(dir, id, wp);
    assert.equal(result.way, "waiting");
    assert.deepEqual(wp.writes, ["POST /posts/7/autosaves"]);
    assert.equal(wp.post.status, "publish");
    assert.equal(wp.post.content, OLD_BODY);
    assert.equal(wp.autosaves[0].title, "What bookkeeping costs an online shop");
    assert.match(wp.autosaves[0].content, /from \$49 a month/);
    assert.match(wp.autosaves[0].content, /desk\.jpg/);
    assert.ok((result.steps as string[]).length);
  });

  test("a title changes the title and excerpt only; a summary goes in as a block of its own, builder or not", async () => {
    const title = await approved("wp-title", "title");
    const wp = wordpress(OLD_BODY);
    await toWordPress(title.dir, title.id, wp);
    assert.equal(wp.autosaves[0].content, OLD_BODY);
    assert.equal(wp.autosaves[0].title, NEW_TITLE);
    assert.equal(wp.autosaves[0].excerpt, NEW_DESCRIPTION);

    const summary = await approved("wp-summary", "summary");
    const blocks = OLD_BODY.replace(/<p>/g, "<!-- wp:paragraph -->\n<p>").replace(/<\/p>/g, "</p>\n<!-- /wp:paragraph -->\n") + "<!-- wp:acme/calculator /-->";
    const second = wordpress(blocks);
    await toWordPress(summary.dir, summary.id, second);
    assert.ok(second.autosaves[0].content.startsWith(`<!-- wp:paragraph -->\n<p>${ANSWER}</p>`));
    assert.ok(second.autosaves[0].content.endsWith(blocks), "the rest as it was");
  });

  test("what a new text would lose goes as a document with steps, and WordPress isn't written to", async () => {
    for (const [name, wp, why] of [
      ["builder", wordpress(OLD_BODY, { rendered: `<div data-elementor-type="wp-post">${OLD_BODY}</div>` }), /page builder/],
      ["shortcode", wordpress(`${OLD_BODY}<p>[contact-form id="3"]</p>`), /contact-form/],
      ["block", wordpress(`${OLD_BODY}<!-- wp:acme/calculator /-->`), /acme\/calculator/],
      ["elsewhere", wordpress("<p>Edit this page with our own tool.</p>"), /isn't the text the page shows/],
    ] as const) {
      const { dir, id } = await approved(`wp-${name}`, "rewrite");
      const { result } = await toWordPress(dir, id, wp);
      assert.equal(result.way, "document", name);
      assert.match(String(result.reason), why);
      assert.ok(fs.existsSync(path.join(dir, String(result.file))));
      assert.ok((result.steps as string[]).length >= 3);
      assert.deepEqual(wp.writes, []);
    }
  });

  test("someone's unsaved work there is never written over", async () => {
    const { dir, id } = await approved("wp-busy", "rewrite");
    const wp = wordpress(OLD_BODY);
    wp.autosaves.push({ id: 55, modified_gmt: "2026-12-06T00:00:00", title: "x", content: "x", excerpt: "" });
    await assert.rejects(toWordPress(dir, id, wp), (error) => error instanceof PublishBlocked && /hasn't saved/.test(error.message));
    assert.deepEqual(wp.writes, []);
  });

  test("with improvements_live, the approved change goes live at once", async () => {
    const { dir, id } = await approved("wp-live", "rewrite", "live");
    const wp = wordpress(OLD_BODY);
    const { result } = await toWordPress(dir, id, wp);
    assert.equal(result.way, "live");
    assert.equal(wp.post.status, "publish");
    assert.match(wp.post.content, /from \$49 a month/);
  });
});

describe("Webflow: the item stays live, and the change is staged", () => {
  test("a rewrite and a title are staged with every other field kept; the live item is as it was", async () => {
    for (const kind of ["rewrite", "title"] as const) {
      const { dir, id } = await approved(`wf-${kind}`, kind);
      const flow = webflow(OLD_BODY);
      const { result } = await toWebflow(dir, id, flow);
      assert.equal(result.way, "waiting");
      assert.equal(flow.state.staged.isDraft, true);
      assert.equal(flow.state.staged.fieldData.color, "blue");
      assert.equal(flow.state.staged.fieldData.slug, "bookkeeping-cost");
      assert.equal(flow.state.staged.fieldData.name, NEW_TITLE);
      assert.equal(flow.state.live.fieldData["post-body"], OLD_BODY);
      if (kind === "title") assert.equal(flow.state.staged.fieldData["post-body"], OLD_BODY);
      else assert.match(String(flow.state.staged.fieldData["post-body"]), /from \$49 a month/);
      assert.deepEqual(flow.state.writes, ["PATCH /collections/col1/items/item1"]);
    }
  });

  test("changes staged there by someone else wait; an embed goes by hand; improvements_live publishes the item", async () => {
    const { dir, id } = await approved("wf-busy", "rewrite");
    const flow = webflow(OLD_BODY);
    flow.state.staged.fieldData["post-body"] = "<p>Someone's edit</p>";
    await assert.rejects(toWebflow(dir, id, flow), (error) => error instanceof PublishBlocked);
    const embed = webflow(`${OLD_BODY}<figure><div><iframe src="https://video.example"></iframe></div></figure>`);
    assert.equal((await toWebflow(dir, id, embed)).result.way, "document");
    assert.deepEqual(embed.state.writes, []);
    const live = await approved("wf-live", "rewrite", "live");
    const now = webflow(OLD_BODY);
    await toWebflow(live.dir, live.id, now);
    assert.match(String(now.state.live.fieldData["post-body"]), /from \$49 a month/);
  });
});

describe("a repository: a pull request that changes the page's own file", () => {
  const post = `---\ntitle: "Bookkeeping cost"\ndescription: "About bookkeeping."\ndate: 2026-01-05\nauthor: Sam\n---\n\n${OLD_LINES.slice(0, 3).join("\n\n")}\n\n## What changes the price\n\n${OLD_LINES.slice(3).join("\n\n")}\n\n![A tidy desk](../images/desk.jpg)\n`;

  test("a Markdown post: its text, title and description change; its other keys and its picture's link stay", async () => {
    const { dir, id } = await approved("repo-md", "rewrite");
    const repo = repository("repo-md", { "content/guides/bookkeeping-cost.md": post, "content/guides/other.md": post.replace("Bookkeeping cost", "Other") });
    const { result } = await toRepo(dir, id, repo, { contentDir: "content/guides" });
    assert.equal(result.way, "waiting");
    assert.equal(result.file, "content/guides/bookkeeping-cost.md");
    const text = git(repo, "show", `${result.branch}:${result.file}`);
    assert.match(text, /author: Sam/);
    assert.match(text, /title: "What bookkeeping costs an online shop"/);
    assert.match(text, /!\[A tidy desk\]\(\.\.\/images\/desk\.jpg\)/);
    assert.match(text, /from \$49 a month/);
    assert.equal(git(repo, "show", "main:content/guides/bookkeeping-cost.md"), post, "the site's own branch is as it was");
  });

  test("a static page: only its words change; a file that isn't found or holds components goes by hand", async () => {
    const { dir, id } = await approved("repo-html", "rewrite");
    const repo = repository("repo-html", { "public/guides/bookkeeping-cost.html": pageHtml(OLD_BODY) });
    const { result } = await toRepo(dir, id, repo, { format: "html", contentDir: "public" });
    const text = git(repo, "show", `${result.branch}:public/guides/bookkeeping-cost.html`);
    assert.match(text, /<title>What bookkeeping costs an online shop<\/title>/);
    assert.match(text, /<nav><a href="\/">Home<\/a><\/nav>/);
    assert.match(text, /<\/article><\/main><footer>Acme<\/footer>/);
    assert.match(text, /from \$49 a month/);

    const second = await approved("repo-hand", "rewrite");
    const jsx = repository("repo-hand", { "content/guides/bookkeeping-cost.md": `${post}\n<Calculator />\n` });
    const hand = (await toRepo(second.dir, second.id, jsx, { contentDir: "content/guides" })).result;
    assert.equal(hand.way, "document");
    assert.match(String(hand.reason), /Calculator/);
    assert.equal(git(jsx, "branch", "--list").trim(), "* main");
  });

  test("a summary and a title touch only their own lines", async () => {
    const summary = await approved("repo-summary", "summary");
    const repo = repository("repo-summary", { "content/guides/bookkeeping-cost.md": post });
    const { result } = await toRepo(summary.dir, summary.id, repo, { contentDir: "content/guides" });
    assert.equal(git(repo, "show", `${result.branch}:${result.file}`).replace(`${ANSWER}\n\n`, ""), post);
    const title = await approved("repo-title", "title");
    const other = repository("repo-title", { "content/guides/bookkeeping-cost.md": post });
    const sent = (await toRepo(title.dir, title.id, other, { contentDir: "content/guides" })).result;
    const text = git(other, "show", `${sent.branch}:${sent.file}`);
    assert.equal(text.slice(text.indexOf("\n---\n")), post.slice(post.indexOf("\n---\n")));
  });
});

describe("live, and back again", () => {
  test("the page is the new version once its words are there; then its own re-checks count, and the version before can go back", async () => {
    const { dir, id } = await approved("live", "rewrite");
    const wp = wordpress(OLD_BODY);
    await toWordPress(dir, id, wp);
    let html = pageHtml(OLD_BODY);
    const look = () => findLive(dir, { credentials: {}, fetcher: site(() => html), now: at(9) });
    assert.equal((await look())[0].outcome, "waiting");
    assert.equal(statusOf(dir, id), "approved");
    // The owner restores the autosave and updates.
    wp.post.title = wp.autosaves[0].title;
    wp.post.content = wp.autosaves[0].content;
    wp.post.modified_gmt = "2026-12-08T00:00:00";
    html = pageHtml(wp.post.content, `${wp.post.title} | Acme Books`, NEW_DESCRIPTION);
    assert.equal((await look())[0].outcome, "live");
    assert.equal(statusOf(dir, id), "published");
    assert.equal(loadPublish(dir, id)!.live!.url, PAGE);
    assert.equal(loadPublish(dir, id)!.rechecks[0].due, "2026-12-23", "two weeks from the day it's live");

    const back = putBack(dir, id, at(10));
    assert.equal(back.status, "approved");
    assert.throws(() => putBack(dir, id, at(10)), /already on its way back/);
    await toWordPress(dir, back.id, wp);
    assert.equal(wp.autosaves[0].content, OLD_BODY, "exactly what the site held");
    assert.equal(wp.autosaves[0].title, "Bookkeeping cost");
    assert.equal(wp.post.status, "publish");
    html = pageHtml(OLD_BODY);
    assert.equal((await findLive(dir, { credentials: {}, fetcher: site(() => html), now: at(11) }))[0].outcome, "live");
  });

  test("the repository and Webflow get the version before exactly as it was", async () => {
    const { dir, id } = await approved("back-wf", "rewrite");
    const flow = webflow(OLD_BODY);
    await toWebflow(dir, id, flow);
    flow.state.live = structuredClone(flow.state.staged);
    await markPublished(dir, id, PAGE, { now: at(8) });
    const back = putBack(dir, id, at(9));
    await toWebflow(dir, back.id, flow);
    assert.equal(flow.state.staged.fieldData["post-body"], OLD_BODY);
    assert.equal(flow.state.staged.fieldData.name, "Bookkeeping cost");
  });

  test("an article's own page: improved from its draft, and its leftover re-checks end", async () => {
    const dir = workspace("own");
    await makePlan(dir, { now: at(1) });
    addTopic(dir, "Bookkeeping cost", at(1));
    const article = loadPlan(dir)!.pieces.find((piece) => piece.kind === "new_page")!;
    const text = `---\npiece: ${article.id}\ntitle: "Bookkeeping cost"\ndescription: "About bookkeeping."\nslug: /guides/bookkeeping-cost\nlanguage: en\n---\n# Bookkeeping cost\n\n${OLD_LINES.join("\n\n")}\n`;
    fs.mkdirSync(pieceDir(dir, article.id), { recursive: true });
    fs.writeFileSync(path.join(pieceDir(dir, article.id), DRAFT_FILE), text);
    await markPublished(dir, article.id, PAGE, { date: "2026-11-01", now: at(1) });
    const id = await due(dir);
    await run(dir);
    const info = improvementInfo(dir, id)!;
    assert.equal(info.from, "piece");
    assert.equal(info.source, article.id);
    await markPublished(dir, id, PAGE, { now: at(8) });
    const old = loadPublish(dir, article.id)!;
    assert.equal(old.supersededBy, id);
    assert.ok(old.rechecks.every((recheck) => recheck.check));
  });
});

