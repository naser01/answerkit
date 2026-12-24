// More fixes made as pull requests (A16): a page's title or description
// in its own file (a Markdown header, a static HTML head), structured
// data in a static page's head, and redirects for addresses that no
// longer work in the redirects file the site has. Each repository here
// is a real git repository in a temporary folder; nothing is pushed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import type { CrawledPage, CrawlResult } from "../src/audit/crawl.ts";
import { readPage } from "../src/audit/page.ts";
import { saveCrawl } from "../src/audit/store.ts";
import { headerTitle, loadFixes, makeFix } from "../src/fixes/fixes.ts";
import { breadcrumbJsonLd, faqFrom, pageFile, redirectFor, redirectsChange, setHead, setHeader } from "../src/fixes/site-files.ts";
import { repoSnapshot } from "../src/publishing/repo.ts";
import { initWorkspace } from "../src/workspace/init.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-fixes-repo-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const hasGit = spawnSync("git", ["--version"]).status === 0;
const S = "https://acme.example";
let counter = 0;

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
  return { repo, git, show: (branch: string, file: string) => git("show", `${branch}:${file}`).stdout, branches: () => git("branch", "--list", "answerkit/*").stdout.split("\n").map((line) => line.replace(/^[*+ ]+/, "").trim()).filter(Boolean) };
}

type Finding = { id: string; severity: string; scope: "site" | "pages"; title: string; pages?: { url: string; detail?: string }[] };

/** A workspace with the site's repository set up, an audit with these findings, and a crawl of these pages. */
function workspace(repo: string, format: "markdown" | "html", findings: Finding[], pages: Record<string, string>) {
  const dir = path.join(temp, `ws${++counter}`);
  initWorkspace(dir, { site: S });
  const profile = path.join(dir, "profile.yaml");
  fs.writeFileSync(profile, fs.readFileSync(profile, "utf8").replace(/^name: ""$/m, 'name: "Acme Books"'));
  fs.appendFileSync(path.join(dir, "answerkit.yaml"), `\nkeywords:\n  research: false\npublish:\n  repo:\n    path: ${JSON.stringify(repo)}\n    format: ${format}\n`);
  fs.mkdirSync(path.join(dir, "audit"), { recursive: true });
  const audit = {
    format: 1,
    site: `${S}/`,
    startedAt: "2026-12-01T08:00:00.000Z",
    score: 70,
    counts: {},
    pages: Object.keys(pages).map((pathname) => ({ url: S + pathname, status: 200, labels: [] })),
    findings: findings.map((finding) => ({ why: `Why ${finding.id}.`, fix: `Fix ${finding.id}.`, pages: [], ...finding })),
  };
  fs.writeFileSync(path.join(dir, "audit", "2026-12-01.json"), JSON.stringify(audit));
  const crawled: CrawledPage[] = Object.entries(pages).map(([pathname, html]) => ({
    url: S + pathname,
    finalUrl: S + pathname,
    status: 200,
    redirects: [],
    contentType: "text/html",
    facts: readPage(html, S + pathname),
    depth: pathname === "/" ? 0 : 1,
    inSitemap: true,
  }));
  const crawl = { site: `${S}/`, local: false, startedAt: "2026-12-01T08:00:00.000Z", robots: { state: "missing", status: 404 }, sitemaps: [], sitemapPages: [], pages: crawled, linkedFrom: {}, notFetched: 0, probes: { browser: { token: "browser", status: 200, challenge: false, words: 10 }, crawlers: [] }, httpRedirect: null } as CrawlResult;
  saveCrawl(dir, crawl, new Date("2026-12-01T08:00:00Z"));
  return dir;
}

const htmlPage = (title: string, body: string, head = "") => `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <title>${title}</title>\n${head}</head>\n<body>\n<main>\n${body}\n</main>\n</body>\n</html>\n`;
const NOW = (day: number) => new Date(`2026-12-${String(day).padStart(2, "0")}T07:00:00Z`);

describe("changing a site's files, carefully", () => {
  test("a Markdown header: one-line values changed, a missing key added, line endings kept, values over several lines left alone", () => {
    const text = "---\r\ntitle: Old title\r\ndate: 2026-01-02\r\n---\r\n\r\n# Old title\r\n";
    assert.equal(setHeader(text, { title: "New: a title" }), '---\r\ntitle: "New: a title"\r\ndate: 2026-01-02\r\n---\r\n\r\n# Old title\r\n');
    assert.equal(setHeader("---\ntitle: A\n---\nBody\n", { description: "Plain words." }), '---\ntitle: A\ndescription: "Plain words."\n---\nBody\n');
    assert.equal(setHeader("---\ndescription: >\n  folded\n  text\n---\n", { description: "x" }), null);
    assert.equal(setHeader("No header here.\n", { title: "x" }), null);
  });

  test("an HTML head: the title replaced, a description added after it, structured data before </head>", () => {
    const html = htmlPage("Old & long", "<h1>Hi</h1>");
    const changed = setHead(html, { title: 'Pricing "plans" & more', description: "What it costs." })!;
    assert.match(changed, /<title>Pricing &quot;plans&quot; &amp; more<\/title>\n {2}<meta name="description" content="What it costs.">/);
    const withData = setHead(html, { jsonLd: { "@type": "Thing", name: "</script>" } })!;
    assert.match(withData, / {2}<script type="application\/ld\+json">\n {2}\{\n {4}"@type": "Thing",\n {4}"name": "<\\\/script>"\n {2}\}\n {2}<\/script>\n<\/head>/);
    assert.equal(setHead("<p>no head</p>", { title: "x" }), null);
  });

  test("a title for a header the template adds to: the page's own part, the whole within 60 characters", () => {
    assert.equal(headerTitle("Bookkeeping for online shops that sell in many countries | Acme Books", "Bookkeeping for online shops that sell in many countries", "VAT bookkeeping for online shops | Acme Books", "Acme Books"), "VAT bookkeeping for online shops");
    assert.equal(headerTitle("A short title", "A short title", "A short title", "Acme Books"), null, "nothing to change");
    assert.equal(headerTitle("Pricing | Acme Books, bookkeeping for every online shop in Europe and beyond", "Pricing", "Bookkeeping prices", "Acme Books"), null, "the template's own words leave no room");
  });

  test("questions and answers as the page shows them; breadcrumbs named by each level's page", () => {
    const html = htmlPage("VAT", "<h1>VAT for shops</h1><h2>Do you file VAT returns?</h2><p>Yes, <b>every quarter</b>.</p><h2>Pricing</h2><p>From $49.</p><h3>Can I switch?</h3><p>Any time.</p><script>var x = 1;</script>");
    assert.deepEqual(faqFrom(html), [
      { question: "Do you file VAT returns?", answer: "Yes, every quarter ." },
      { question: "Can I switch?", answer: "Any time." },
    ]);
    const names: Record<string, string> = { [`${S}/guides`]: "Guides", [`${S}/guides/vat`]: "VAT for shops" };
    const crumbs = breadcrumbJsonLd(`${S}/guides/vat`, (url) => names[url] ?? null, "Acme Books")!;
    assert.deepEqual(crumbs.itemListElement.map((item) => [item.position, item.name, item.item]), [
      [1, "Acme Books", `${S}/`],
      [2, "Guides", `${S}/guides`],
      [3, "VAT for shops", `${S}/guides/vat`],
    ]);
    assert.equal(breadcrumbJsonLd(`${S}/unknown`, () => null, "Acme Books"), null, "a page the crawl doesn't know isn't named");
  });

  test("a redirect only where a live page fits", () => {
    const live = ["/", "/pricing", "/guides", "/guides/vat-for-online-shops", "/blog/new-post", "/blog"];
    assert.equal(redirectFor("/pricing-2023", live), "/pricing");
    assert.equal(redirectFor("/guides/vat-online-shops", live), "/guides/vat-for-online-shops");
    assert.equal(redirectFor("/blog/old-post", live), "/blog", "sharing 'post' isn't enough: the folder instead");
    assert.equal(redirectFor("/careers/designer", live), null, "nothing fits: better a 404");
  });
});

describe("fixes sent as draft pull requests", { skip: !hasGit && "git isn't installed" }, () => {
  test("a Markdown page's title and description, in its header; the owner's checkout untouched", async () => {
    const post = "---\ntitle: Bookkeeping for online shops that sell in many countries\ndescription: A guide to bookkeeping for online shops that sell in many countries, with every step explained, the tools we use and what it costs, from the first sale.\ndate: 2026-03-01\n---\n\nShops selling abroad need VAT records in each country.\n";
    const site = gitRepo({ "src/content/blog/selling-abroad.md": post, "src/content/blog/other.md": "---\ntitle: Other\n---\n\nOther.\n", "README.md": "# Site\n" });
    const title = "Bookkeeping for online shops that sell in many countries | Acme Books";
    const dir = workspace(site.repo, "markdown", [
      { id: "title-long", severity: "low", scope: "pages", title: "Some titles are long.", pages: [{ url: `${S}/blog/selling-abroad`, detail: "70 characters" }] },
      { id: "description-long", severity: "low", scope: "pages", title: "Some descriptions are long.", pages: [{ url: `${S}/blog/selling-abroad`, detail: "171 characters" }] },
    ], {
      "/": htmlPage("Acme Books", "<h1>Acme Books</h1>"),
      "/blog/selling-abroad": htmlPage(title, "<h1>Selling abroad: VAT bookkeeping</h1><p>Shops selling abroad need VAT records in each country. We keep them for you every month, in one place.</p>", '  <meta name="description" content="A guide to bookkeeping for online shops that sell in many countries, with every step explained, the tools we use and what it costs, from the first sale.">\n'),
    });
    const titled = await makeFix(dir, { suggest: null, now: NOW(2) });
    assert.equal(titled!.record.delivery?.kind, "pull request");
    assert.equal(titled!.record.delivery?.branch, "answerkit/fix-title-long-blog-selling-abroad");
    const header = site.show("answerkit/fix-title-long-blog-selling-abroad", "src/content/blog/selling-abroad.md");
    assert.match(header, /^title: "Selling abroad: VAT bookkeeping"$/m, "the page's own part: the template adds the brand");
    assert.match(header, /^date: 2026-03-01$/m);
    assert.match(fs.readFileSync(titled!.file, "utf8"), /the header's title, "Bookkeeping for online shops that sell in many countries" → "Selling abroad: VAT bookkeeping"/);
    assert.equal(fs.readFileSync(path.join(site.repo, "src/content/blog/selling-abroad.md"), "utf8"), post, "the checkout is as it was");

    const described = await makeFix(dir, { suggest: null, now: NOW(3) });
    const changed = site.show("answerkit/fix-description-long-blog-selling-abroad", "src/content/blog/selling-abroad.md");
    assert.match(changed, /^description: "Shops selling abroad need VAT records in each country\. We keep them for you every month, in one place\."$/m);
    assert.equal(described!.record.delivery?.kind, "pull request");
  });

  test("a service's own checkout, given to makeFix, is the one changed, for the fix named", async () => {
    const files = { "src/content/blog/pricing.md": "---\ntitle: Pricing\n---\n\nPlans for every shop.\n", "README.md": "# Site\n" };
    const configured = gitRepo(files);
    const checkout = gitRepo(files);
    const dir = workspace(configured.repo, "markdown", [
      { id: "title-long", severity: "low", scope: "pages", title: "Some titles are long.", pages: [{ url: `${S}/blog/pricing`, detail: "70 characters" }] },
      { id: "description-missing", severity: "medium", scope: "pages", title: "No description.", pages: [{ url: `${S}/blog/pricing` }] },
    ], {
      "/blog/pricing": htmlPage("Pricing", "<h1>Pricing for online shops</h1><p>Plans start at $49 a month for online shops of every size, with VAT records kept for you.</p>"),
    });
    const named = `description-missing:${S}/blog/pricing`;
    const made = await makeFix(dir, { id: named, suggest: null, now: NOW(2), repo: { path: checkout.repo, format: "markdown", base: "main" } });
    assert.equal(made!.record.id, named, "the fix named, not the next in the queue");
    assert.equal(made!.record.delivery?.kind, "pull request");
    assert.deepEqual(checkout.branches(), ["answerkit/fix-description-missing-blog-pricing"]);
    assert.deepEqual(configured.branches(), [], "answerkit.yaml's repository is left alone");
    assert.match(checkout.show("answerkit/fix-description-missing-blog-pricing", "src/content/blog/pricing.md"), /^description: "Plans start at \$49 a month/m);
    assert.equal(loadFixes(dir).fixes.find((item) => item.id === `title-long:${S}/blog/pricing`)!.status, "open");
  });

  test("a page whose file can't be told apart goes as steps, saying why", async () => {
    const site = gitRepo({ "content/en/pricing.md": "---\ntitle: Pricing\n---\n", "content/fr/pricing.md": "---\ntitle: Pricing\n---\n" });
    const dir = workspace(site.repo, "markdown", [{ id: "description-missing", severity: "medium", scope: "pages", title: "No description.", pages: [{ url: `${S}/pricing` }] }], {
      "/pricing": htmlPage("Pricing", "<h1>Pricing</h1><p>Plans start at $49 a month for online shops of every size.</p>"),
    });
    const made = await makeFix(dir, { suggest: null, now: NOW(2) });
    assert.equal(made!.record.delivery?.kind, "steps");
    assert.match(fs.readFileSync(made!.file, "utf8"), /<meta name="description" content="Plans start at \$49 a month for online shops of every size\.">[\s\S]*The page's own file wasn't found for sure in the repository/);
    assert.deepEqual(site.branches(), []);
  });

  test("a static site: the title in its HTML file, FAQ markup from the page's own questions, breadcrumbs, the organisation", async () => {
    const guide = htmlPage("VAT guide", "<h1>VAT for shops</h1>\n<h2>Do you file VAT returns?</h2><p>Yes, every quarter.</p>\n<h2>Can I switch plans?</h2><p>Any time, from your account.</p>\n<h2>Is there a contract?</h2><p>No, it's monthly.</p>");
    const site = gitRepo({
      "public/index.html": htmlPage("Acme Books", "<h1>Acme Books</h1>"),
      "public/guides/index.html": htmlPage("Guides", "<h1>Guides</h1>"),
      "public/guides/vat.html": guide,
    });
    const dir = workspace(site.repo, "html", [
      { id: "faq-markup-missing", severity: "low", scope: "pages", title: "Question headings without FAQ markup.", pages: [{ url: `${S}/guides/vat` }] },
      { id: "breadcrumbs-missing", severity: "low", scope: "pages", title: "No breadcrumbs.", pages: [{ url: `${S}/guides/vat` }] },
      { id: "structured-data-none", severity: "low", scope: "pages", title: "No structured data.", pages: [{ url: `${S}/` }] },
      { id: "title-duplicate", severity: "low", scope: "pages", title: "Titles shared.", pages: [{ url: `${S}/guides/vat`, detail: "the same as /guides/vat-old" }] },
    ], {
      "/": htmlPage("Acme Books", "<h1>Acme Books</h1>"),
      "/guides": htmlPage("Guides", "<h1>Guides</h1>"),
      "/guides/vat": guide,
    });
    const order = ["faq-markup-missing", "breadcrumbs-missing", "structured-data-none", "title-duplicate"];
    for (const [index, finding] of order.entries()) {
      const made = await makeFix(dir, { suggest: null, now: NOW(2 + index) });
      assert.equal(made!.record.finding, finding);
      assert.equal(made!.record.delivery?.kind, "pull request", fs.readFileSync(made!.file, "utf8"));
    }
    const faq = site.show("answerkit/fix-faq-markup-missing-guides-vat", "public/guides/vat.html");
    assert.match(faq, /"@type": "FAQPage"/);
    assert.match(faq, /"name": "Can I switch plans\?",\n\s+"acceptedAnswer": \{\n\s+"@type": "Answer",\n\s+"text": "Any time, from your account\."/);
    const crumbs = site.show("answerkit/fix-breadcrumbs-missing-guides-vat", "public/guides/vat.html");
    assert.match(crumbs, /"name": "Guides",\n\s+"item": "https:\/\/acme\.example\/guides"/);
    assert.match(site.show("answerkit/fix-structured-data-none-home", "public/index.html"), /"@type": "Organization",\n\s+"name": "Acme Books"/);
    assert.match(site.show("answerkit/fix-title-duplicate-guides-vat", "public/guides/vat.html"), /<title>VAT for shops \| Acme Books<\/title>/);
    assert.equal(fs.readFileSync(path.join(site.repo, "public/guides/vat.html"), "utf8"), guide);
  });

  test("addresses that no longer work: one pull request adds every redirect to the site's _redirects, before its catch-all", async () => {
    const site = gitRepo({ "public/_redirects": "# Single-page app\n/* /index.html 200\n", "public/index.html": htmlPage("Acme Books", "<h1>Acme Books</h1>") });
    const dir = workspace(site.repo, "html", [
      {
        id: "broken-pages",
        severity: "high",
        scope: "pages",
        title: "3 pages on the site are broken.",
        pages: [{ url: `${S}/pricing-2023`, detail: "status 404; linked from 2 pages" }, { url: `${S}/guides/vat-online-shops`, detail: "status 404; in the sitemap" }, { url: `${S}/careers/designer`, detail: "status 410" }],
      },
    ], {
      "/": htmlPage("Acme Books", "<h1>Acme Books</h1>"),
      "/pricing": htmlPage("Pricing", "<h1>Pricing</h1>"),
      "/guides/vat-for-online-shops": htmlPage("VAT for online shops", "<h1>VAT for online shops</h1>"),
    });
    const made = await makeFix(dir, { suggest: null, now: NOW(2) });
    assert.equal(made!.record.delivery?.kind, "pull request");
    assert.equal(site.show(made!.record.delivery!.branch!, "public/_redirects"), "# Single-page app\n# Addresses that no longer work, sent to the page that replaced them (Answerkit)\n/pricing-2023 /pricing 301\n/guides/vat-online-shops /guides/vat-for-online-shops 301\n\n/* /index.html 200\n");
    const steps = fs.readFileSync(made!.file, "utf8");
    assert.match(steps, /No live page fits these[\s\S]*careers\/designer \(status 410\)/);
    const fixes = loadFixes(dir).fixes;
    assert.equal(fixes.find((item) => item.id === `broken-pages:${S}/guides/vat-online-shops`)?.status, "sent", "one pull request covers both redirects");
    assert.equal(fixes.find((item) => item.id === `broken-pages:${S}/careers/designer`)?.status, "open", "the one with no redirect stays to do");
  });

  test("the other redirects files: netlify.toml, vercel.json, .htaccess; none, and the steps give each host's lines", () => {
    const redirects = [{ from: "/old", to: "/new" }];
    const netlify = gitRepo({ "netlify.toml": '[build]\n  publish = "dist"\n\n[[redirects]]\n  from = "/*"\n  to = "/index.html"\n  status = 200\n' });
    assert.match(redirectsChange(repoSnapshot(netlify.repo), redirects, null)!.text, /\[build\][\s\S]*\[\[redirects\]\]\n {2}from = "\/old"\n {2}to = "\/new"\n {2}status = 301\n\n\[\[redirects\]\]\n {2}from = "\/\*"/);
    const vercel = gitRepo({ "vercel.json": '{\n  "cleanUrls": true,\n  "redirects": [{ "source": "/a", "destination": "/b", "permanent": true }]\n}\n' });
    assert.deepEqual(JSON.parse(redirectsChange(repoSnapshot(vercel.repo), redirects, null)!.text).redirects, [{ source: "/old", destination: "/new", permanent: true }, { source: "/a", destination: "/b", permanent: true }]);
    const routes = gitRepo({ "vercel.json": '{ "routes": [] }\n' });
    assert.equal(redirectsChange(repoSnapshot(routes.repo), redirects, null), null, "Vercel's older routes can't take redirects beside them");
    const apache = gitRepo({ "public/.htaccess": "RewriteEngine On\n" });
    assert.equal(redirectsChange(repoSnapshot(apache.repo), redirects, "public")!.text, "RewriteEngine On\n\n# Addresses that no longer work, sent to the page that replaced them (Answerkit)\nRedirect 301 /old /new\n");
    const none = gitRepo({ "index.html": "<html></html>" });
    assert.equal(redirectsChange(repoSnapshot(none.repo), redirects, null), null);
    // A file that names the page another way: the Markdown file found by its header's slug.
    const slugged = gitRepo({ "posts/2026-03-01-anything.md": "---\ntitle: VAT for shops\nslug: vat-guide\n---\n" });
    const found = pageFile(repoSnapshot(slugged.repo), `${S}/blog/vat-guide`, { title: "VAT for shops | Acme Books", h1: "VAT for shops" }, { format: "markdown", contentDir: null });
    assert.equal(found?.file, "posts/2026-03-01-anything.md");
  });
});
