// llms.txt made by the site itself (A18): on a Next.js or Astro site
// whose posts are Markdown files, a pull request adds a small module and
// its routes, which make llms.txt, llms-full.txt and each post's Markdown
// copy from the posts as they are whenever the site is built; the kit
// then keeps only its own part (answerkit/llms.json) current. The module
// is run here against folders of posts; the repositories are real git
// repositories in a temporary folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import type { CrawledPage, CrawlResult } from "../src/audit/crawl.ts";
import type { AuditFetcher, HttpResult } from "../src/audit/http.ts";
import { readPage } from "../src/audit/page.ts";
import { saveCrawl } from "../src/audit/store.ts";
import { LLMS_DIR, type LlmsBuild } from "../src/llms/build.ts";
import { parseLlms } from "../src/llms/format.ts";
import { LLMS_BRANCH, refreshLlms } from "../src/llms/send.ts";
import { LIVE_FILES, LIVE_TEMPLATES, liveInstall, liveKitFile, liveKitFull, liveSetup, withNextRewrites, type LiveCollection } from "../src/llms/serve.ts";
import { repoSnapshot } from "../src/publishing/repo.ts";
import { initWorkspace } from "../src/workspace/init.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-llms-serve-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const hasGit = spawnSync("git", ["--version"]).status === 0;
const S = "https://acme.example";
let counter = 0;

type LiveModule = {
  llmsText(root?: string): string;
  llmsFull(root?: string): string;
  markdownPaths(root?: string): string[];
  markdownCopy(address: string, root?: string): string | null;
};
const liveModule = async () => (await import(pathToFileURL(path.join(LIVE_TEMPLATES, "llms.mjs")).href)) as LiveModule;

function folder(files: Record<string, string>) {
  const root = path.join(temp, `site${++counter}`);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

function gitRepo(files: Record<string, string>) {
  const repo = folder(files);
  const git = (...args: string[]) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  for (const [key, value] of [["user.email", "t@example.com"], ["user.name", "T"], ["core.autocrlf", "false"]]) git("config", key, value);
  git("add", "-A");
  git("commit", "-q", "-m", "site");
  return { repo, git };
}

const page = (title: string, text = `${title}: invoices for small studios, sent on time and paid on time, every month of the year.`) =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="${title.split(" | ")[0]} for small studios."></head><body><main><h1>${title.split(" | ")[0]}</h1><p>${text}</p></main></body></html>`;

function crawlOf(pages: Record<string, string>, startedAt = "2026-12-01T08:00:00.000Z"): CrawlResult {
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
  return { site: `${S}/`, local: false, startedAt, robots: { state: "present", status: 200, text: "User-agent: *\nAllow: /\n" }, sitemaps: [], sitemapPages: [], pages: crawled, linkedFrom: {}, notFetched: 0, probes: { browser: { token: "browser", status: 200, challenge: false, words: 10 }, crawlers: [] }, httpRedirect: null } as unknown as CrawlResult;
}

function fetcher(pages: Record<string, string>): AuditFetcher {
  return async (url) => {
    const body = pages[url];
    const result: HttpResult = { url, finalUrl: url, status: body === undefined ? 404 : 200, headers: { "content-type": "text/html" }, body: body ?? "Not found", redirects: [] };
    return result;
  };
}

const post = (title: string, date: string, body: string, extra = "") => `---\ntitle: ${JSON.stringify(title)}\ndate: ${date}\n${extra}---\n\n${body}\n`;

const KIT = {
  format: 1,
  site: S,
  name: "Acme",
  summary: "Invoices for small studios.",
  details: ["- Plans start at $29 a month."],
  sections: [
    { title: "Pricing", links: [{ name: "Pricing", url: `${S}/pricing`, note: "Plans and prices." }] },
    {
      title: "Articles",
      links: [
        { name: "Old post", url: `${S}/blog/gone`, note: "" },
        { name: "Guide", url: `${S}/guides/x`, note: "A guide." },
      ],
    },
    { title: "Optional", links: [{ name: "Terms", url: `${S}/terms`, note: "" }] },
  ],
  collections: [{ dir: "content/blog", url: "/blog/{slug}", section: "Articles", limit: 2, keys: { title: "title", description: "description", date: "date", slug: null, draft: "draft" }, jekyll: false, slugify: false }],
  optionalLimit: 100,
};

describe("the module the site runs when it's built", () => {
  test("llms.txt from the kit's part and the posts as they are; a new post is listed with nothing else run", async () => {
    const live = await liveModule();
    const root = folder({
      "answerkit/llms.json": JSON.stringify(KIT, null, 2),
      "content/blog/first.md": post("First post", "2026-01-01", "The first one, in full.", 'description: "The first one."\n'),
      "content/blog/second.mdx": `---\ntitle: Second post\ndate: 2026-02-01\n---\nimport Chart from "../components/Chart";\n\n# Second post\n\nText **bold**.\n\n<Chart />\n`,
      "content/blog/draft.md": post("Not yet", "2026-05-01", "Unfinished.", "draft: true\n"),
      "content/blog/third/index.md": post("Third: a post [with] brackets", "2026-03-01", "## A heading\n\nThird text."),
      "content/blog/_partial.md": "Not a post.",
    });
    const text = live.llmsText(root);
    assert.equal(
      text,
      [
        "# Acme",
        "",
        "> Invoices for small studios.",
        "",
        "- Plans start at $29 a month.",
        "",
        "## Pricing",
        "",
        `- [Pricing](${S}/pricing): Plans and prices.`,
        "",
        "## Articles",
        "",
        `- [Guide](${S}/guides/x): A guide.`,
        `- [Third: a post (with) brackets](${S}/blog/third)`,
        `- [Second post](${S}/blog/second)`,
        "",
        "## Optional",
        "",
        `- [Terms](${S}/terms)`,
        `- [First post](${S}/blog/first): The first one.`,
        "",
      ].join("\n"),
    );
    assert.deepEqual(parseLlms(text).issues.filter((issue) => issue.level === "problem"), []);

    // A post published after the kit last ran: listed the next time the site is built.
    fs.writeFileSync(path.join(root, "content/blog/fourth.md"), post("Fourth post", "2026-04-01", "Brand new."));
    const again = live.llmsText(root);
    assert.match(again, /## Articles\n\n- \[Guide\][^\n]*\n- \[Fourth post\]\(https:\/\/acme\.example\/blog\/fourth\)\n- \[Third/);
    assert.match(again, /## Optional\n\n- \[Terms\][^\n]*\n- \[Second post\][^\n]*\n- \[First post\]/);
    assert.deepEqual(live.markdownPaths(root), ["blog/fourth", "blog/third", "blog/second", "blog/first"]);

    // Each post's Markdown copy: what the post says, without the MDX imports or a repeated title.
    assert.equal(live.markdownCopy("blog/second.md", root), "# Second post\n\nText **bold**.\n\n<Chart />\n");
    assert.equal(live.markdownCopy("/blog/first/", root), "# First post\n\n> The first one.\n\nThe first one, in full.\n");
    assert.equal(live.markdownCopy("blog/draft", root), null);
    assert.equal(live.markdownCopy("blog/nothing.md", root), null);

    // llms-full.txt: the key pages' text the kit keeps, then every post, its headings under the post's.
    fs.writeFileSync(path.join(root, "answerkit/llms-full.md"), `## Pricing\n\nSource: ${S}/pricing\n\nPlans from $29 a month.\n`);
    const full = live.llmsFull(root);
    assert.match(full, /^# Acme\n\n> Invoices for small studios\.\n\n## Pricing\n\nSource: https:\/\/acme\.example\/pricing\n\nPlans from \$29 a month\.\n\n## Fourth post\n\nSource: https:\/\/acme\.example\/blog\/fourth\n\nBrand new\./);
    assert.match(full, /## Third: a post \[with\] brackets\n\nSource: https:\/\/acme\.example\/blog\/third\n\n### A heading\n\nThird text\./);
    assert.doesNotMatch(full, /Unfinished/);

    // No kit file yet: a file from the posts alone, not a failed build.
    assert.equal(live.llmsText(folder({ "README.md": "x" })), "# This site\n");
  });

  test("a Jekyll folder's dates and a slug in the header make the addresses; Astro's names are lower case", async () => {
    const live = await liveModule();
    const root = folder({
      "answerkit/llms.json": JSON.stringify({
        ...KIT,
        sections: [],
        collections: [
          { dir: "_posts", url: "/notes/{slug}/", section: "Notes", limit: 15, keys: { title: "title", description: null, date: "date", slug: "slug", draft: null }, jekyll: true, slugify: false },
          { dir: "src/content/blog", url: "/blog/{slug}/", section: "Articles", limit: 15, keys: { title: "title", description: null, date: "pubDate", slug: null, draft: null }, jekyll: false, slugify: true },
        ],
      }),
      "_posts/2026-01-02-hello-there.md": post("Hello", "2026-01-02", "Hi."),
      "_posts/2026-01-03-ignored-name.md": post("Named", "2026-01-03", "Hi.", "slug: chosen-name\n"),
      "src/content/blog/My Post.md": `---\ntitle: Mine\npubDate: 2026-02-02\n---\n\nText.\n`,
    });
    const text = live.llmsText(root);
    assert.match(text, /## Notes\n\n- \[Named\]\(https:\/\/acme\.example\/notes\/chosen-name\/\)\n- \[Hello\]\(https:\/\/acme\.example\/notes\/hello-there\/\)/);
    assert.match(text, /## Articles\n\n- \[Mine\]\(https:\/\/acme\.example\/blog\/my-post\/\)/);
    assert.equal(live.markdownCopy("notes/hello-there.md", root), "# Hello\n\nHi.\n");
  });
});

describe("whether the site can make it itself", { skip: !hasGit && "git isn't installed" }, () => {
  const blog = {
    "content/blog/invoice-reminders.md": post("Invoice reminders that work", "2026-01-01", "Text.", "description: Send reminders on time.\n"),
    "content/blog/late-payments.md": post("Late payments", "2026-02-01", "Text."),
    "docs/setup.md": "# Not a post\n",
    "README.md": "# The site\n",
  };
  const next = {
    "package.json": '{"dependencies":{"next":"^16.1.0","react":"19.0.0"}}',
    "tsconfig.json": "{}",
    "next.config.ts": 'import type { NextConfig } from "next";\n\nconst nextConfig: NextConfig = {\n  reactStrictMode: true,\n};\n\nexport default nextConfig;\n',
    "app/layout.tsx": "export default function Layout() {}\n",
    "app/(site)/blog/[slug]/page.tsx": "export default function Post() {}\n",
    ...blog,
  };

  test("a Next.js site's posts, their addresses from the crawl or else from its routes", () => {
    const { repo } = gitRepo(next);
    const snapshot = repoSnapshot(repo);
    const crawled = liveSetup(snapshot, crawlOf({ "/": page("Acme"), "/blog/invoice-reminders": page("Invoice reminders"), "/blog/late-payments": page("Late payments") }));
    assert.deepEqual(crawled.framework, { name: "next", dir: "app", ts: true, major: 16, cacheComponents: false, config: "next.config.ts", staticExport: false });
    assert.equal(crawled.collections.length, 1);
    assert.deepEqual({ ...crawled.collections[0] }, {
      dir: "content/blog",
      url: "/blog/{slug}",
      section: "Articles",
      limit: 15,
      keys: { title: "title", description: "description", date: "date", slug: null, draft: null },
      jekyll: false,
      slugify: false,
      posts: 2,
      from: "crawl",
    });
    const routed = liveSetup(snapshot, null);
    assert.equal(routed.collections[0].url, "/blog/{slug}");
    assert.equal(routed.collections[0].from, "routes");
    // The crawl wins: posts served under another address, with a slash at the end.
    const elsewhere = liveSetup(snapshot, crawlOf({ "/journal/invoice-reminders/": page("Invoice reminders"), "/journal/late-payments/": page("Late payments") }));
    assert.equal(elsewhere.collections[0].url, "/journal/{slug}/");
  });

  test("an Astro site's collection; a site it can't do, and why", () => {
    const astro = gitRepo({ "package.json": '{"dependencies":{"astro":"5.2.0"}}', "src/pages/index.astro": "---\n---\n", "src/pages/blog/[...slug].astro": "---\n---\n", "src/content/blog/first-post.md": post("First", "2026-01-01", "x"), "src/content/blog/second-post.md": post("Second", "2026-01-02", "x") });
    const setup = liveSetup(repoSnapshot(astro.repo), null);
    assert.equal(setup.framework?.name, "astro");
    assert.equal(setup.collections[0].dir, "src/content/blog");
    assert.equal(setup.collections[0].url, "/blog/{slug}/");
    assert.equal(setup.collections[0].slugify, true);

    const hugo = gitRepo({ "config.toml": 'title = "x"\n', ...blog });
    assert.match(liveSetup(repoSnapshot(hugo.repo), null).why ?? "", /only a Next\.js site/);
    const noPosts = gitRepo({ "package.json": '{"dependencies":{"next":"16.0.0"}}', "app/page.tsx": "export default function Home() {}\n" });
    assert.match(liveSetup(repoSnapshot(noPosts.repo), null).why ?? "", /aren't Markdown files/);
    const unknown = gitRepo({ "package.json": '{"dependencies":{"next":"16.0.0"}}', "app/page.tsx": "x\n", ...blog });
    assert.match(liveSetup(repoSnapshot(unknown.repo), crawlOf({ "/": page("Acme") })).why ?? "", /couldn't be told/);
  });

  test("next.config gets the rewrites for the copies, only where its shape is one the kit knows", () => {
    const blogAt: Pick<LiveCollection, "url">[] = [{ url: "/blog/{slug}" }];
    const typed = withNextRewrites(next["next.config.ts"], blogAt, true)!;
    assert.match(typed, /const nextConfig: NextConfig = \{\n {2}\/\/ Answerkit: [^\n]*\n {2}async rewrites\(\) \{/);
    assert.match(typed, /\{ source: "\/blog\/:slug", has: \[\{ type: "header" as const, key: "accept", value: "\(\.\*\)text\/markdown\(\.\*\)" \}\], destination: "\/answerkit-md\/blog\/:slug" \}/);
    assert.match(typed, /afterFiles: \[\{ source: "\/blog\/:slug\.md", destination: "\/answerkit-md\/blog\/:slug" \}\]/);
    assert.match(typed, / {2}reactStrictMode: true,\n\};\n\nexport default nextConfig;\n$/);
    assert.match(withNextRewrites("module.exports = {\n  images: {},\n};\n", blogAt, false)!, /^module\.exports = \{\n {2}\/\/ Answerkit[\s\S]*type: "header", key/);
    assert.match(withNextRewrites("const nextConfig = {};\nexport default withMDX(nextConfig);\n", blogAt, false)!, /^const nextConfig = \{\n {2}\/\/ Answerkit/);
    assert.equal(withNextRewrites("module.exports = {\n  async rewrites() { return []; },\n};\n", blogAt, false), null);
    assert.equal(withNextRewrites("export default (phase) => ({});\n", blogAt, false), null);
    assert.match(withNextRewrites("export default {}\n", [{ url: "/blog/{slug}/" }], false)!, /source: "\/blog\/:slug\/", has/);
  });

  test("what the pull request adds: the module, the kit's part, the routes, and the static file out of the way", () => {
    const { repo } = gitRepo({ ...next, "public/llms.txt": "# Old\n" });
    const snapshot = repoSnapshot(repo);
    const setup = liveSetup(snapshot, null);
    const install = liveInstall(snapshot, setup, "{}\n", "## Pricing\n")!;
    assert.deepEqual(
      install.files.map((file) => `${file.remove ? "-" : "+"}${file.path}`),
      ["+answerkit/llms.mjs", "+answerkit/llms.d.mts", "+answerkit/llms.json", "+answerkit/llms-full.md", "+app/llms.txt/route.ts", "+app/llms-full.txt/route.ts", "+app/answerkit-md/[...path]/route.ts", "+next.config.ts", "-public/llms.txt"],
    );
    const text = (name: string) => install.files.find((file) => file.path === name)!.text;
    assert.match(text("app/llms.txt/route.ts"), /^\/\/ Answerkit: this site's llms\.txt[^\n]*\nimport \{ llmsText \} from "\.\.\/\.\.\/answerkit\/llms\.mjs";\n\nexport const dynamic = "force-static";\n\nexport function GET\(\) \{/);
    assert.match(text("app/answerkit-md/[...path]/route.ts"), /from "\.\.\/\.\.\/\.\.\/answerkit\/llms\.mjs";[\s\S]*export const dynamicParams = false;[\s\S]*context: \{ params: Promise<\{ path: string\[\] \}> \}\) \{\n {2}const \{ path \} = await context\.params;/);
    assert.equal(install.rewrites, "added");

    // Cache Components: no route segment config; an older Next.js: params aren't a promise; JavaScript: no types.
    const cached = gitRepo({ ...next, "package.json": '{"dependencies":{"next":"14.2.0"}}', "tsconfig.json": "", "next.config.mjs": "const nextConfig = { experimental: { cacheComponents: true } };\nexport default nextConfig;\n" });
    fs.rmSync(path.join(cached.repo, "tsconfig.json"));
    fs.rmSync(path.join(cached.repo, "next.config.ts"));
    cached.git("add", "-A");
    cached.git("commit", "-q", "-m", "js");
    const plain = repoSnapshot(cached.repo);
    const older = liveInstall(plain, liveSetup(plain, null), "{}\n", null)!;
    const copies = older.files.find((file) => file.path === "app/answerkit-md/[...path]/route.js")!.text;
    assert.doesNotMatch(copies, /dynamic|Promise|: Request/);
    assert.match(copies, /const \{ path \} = context\.params;/);
    assert.ok(!older.files.some((file) => file.path === LIVE_FILES.types));

    const astro = gitRepo({ "package.json": '{"dependencies":{"astro":"5.2.0"}}', "tsconfig.json": "{}", "src/pages/blog/[slug].astro": "---\n---\n", "src/content/blog/one.md": post("One", "2026-01-01", "x") });
    const astroSnapshot = repoSnapshot(astro.repo);
    const astroInstall = liveInstall(astroSnapshot, liveSetup(astroSnapshot, null), "{}\n", null)!;
    assert.deepEqual(astroInstall.routes, ["src/pages/llms.txt.ts", "src/pages/llms-full.txt.ts", "src/pages/[...path].md.ts"]);
    assert.equal(astroInstall.rewrites, "not needed");
    assert.match(astroInstall.files.find((file) => file.path === "src/pages/[...path].md.ts")!.text, /from "\.\.\/\.\.\/answerkit\/llms\.mjs";\n\nexport const prerender = true;\n\nexport function getStaticPaths\(\)/);
  });

  test("the kit's part leaves the posts out and says which section they go in", () => {
    const link = (name: string, pathname: string) => ({ name, url: S + pathname, note: "", source: { kind: "page" as const, url: S + pathname, field: "none" as const }, score: 0 });
    const build = {
      site: S,
      name: "Acme",
      summary: { text: "Invoices.", source: { kind: "profile" as const, field: "summary" as const } },
      facts: [{ text: "Plans start at $29 a month.", line: 3, correction: false }],
      ownNotes: "Answers in English.",
      sections: [
        { title: "Pricing", links: [link("Pricing", "/pricing")] },
        { title: "Blog", links: [link("A", "/blog/a"), link("B", "/blog/b")] },
        { title: "Optional", links: [link("C", "/blog/c"), link("Terms", "/terms")] },
      ],
    } as unknown as LlmsBuild;
    const collection = { dir: "content/blog", url: "/blog/{slug}", section: "Articles", limit: 15, keys: { title: "title", description: null, date: null, slug: null, draft: null }, jekyll: false, slugify: false };
    const kit = JSON.parse(liveKitFile(build, [collection]));
    assert.deepEqual(kit.details, ["- Plans start at $29 a month.", "", "Answers in English."]);
    assert.deepEqual(kit.sections.map((section: { title: string; links: unknown[] }) => [section.title, section.links.length]), [["Pricing", 1], ["Blog", 0], ["Optional", 1]]);
    assert.equal(kit.collections[0].section, "Blog");
    const full = liveKitFull({ text: `# Acme\n\n> Invoices.\n\n## Pricing\n\nSource: ${S}/pricing\n\nPlans.\n\n## A\n\nSource: ${S}/blog/a\n\nPost text.\n` }, [collection]);
    assert.equal(full, `## Pricing\n\nSource: ${S}/pricing\n\nPlans.\n`);
  });
});

describe("sent, merged, and kept current", { skip: !hasGit && "git isn't installed" }, () => {
  test("a pull request installs it; once merged a new post is listed without the kit, and the kit sends only its part", async () => {
    const live = await liveModule();
    const pages: Record<string, string> = {
      "/": page("Acme | Invoices for small studios"),
      "/pricing": page("Pricing | Acme", "Plans from $29 a month, with a free trial for every studio that signs up this year."),
      "/blog/invoice-reminders": page("Invoice reminders that work | Acme"),
      "/blog/late-payments": page("Late payments | Acme"),
    };
    const served = Object.fromEntries(Object.entries(pages).map(([pathname, html]) => [S + pathname, html]));
    const { repo, git } = gitRepo({
      "package.json": '{"dependencies":{"next":"16.1.0"}}',
      "tsconfig.json": "{}",
      "next.config.ts": 'import type { NextConfig } from "next";\n\nconst nextConfig: NextConfig = {};\n\nexport default nextConfig;\n',
      "app/blog/[slug]/page.tsx": "export default function Post() {}\n",
      "content/blog/invoice-reminders.md": post("Invoice reminders that work", "2026-01-01", "Send them on the day.", "description: Send reminders on time.\n"),
      "content/blog/late-payments.md": post("Late payments", "2026-02-01", "Charge interest."),
      "public/llms.txt": "# Acme\n",
    });
    const dir = path.join(temp, `ws${++counter}`);
    initWorkspace(dir, { site: S });
    const profile = path.join(dir, "profile.yaml");
    fs.writeFileSync(profile, fs.readFileSync(profile, "utf8").replace(/^name: ""$/m, 'name: "Acme"'));
    const settings = path.join(dir, "answerkit.yaml");
    fs.appendFileSync(settings, `\npublish:\n  repo:\n    path: ${JSON.stringify(repo)}\n`);
    saveCrawl(dir, crawlOf(pages), new Date("2026-12-01T08:00:00Z"));

    const installed = await refreshLlms(dir, { fetch: fetcher(served), send: true, push: false, now: new Date("2026-12-02T08:00:00Z") });
    assert.equal(installed.held, null);
    assert.equal(installed.live?.mode, "install");
    assert.equal(installed.sent?.mode, "branch");
    assert.match(git("log", "-1", "--format=%s", LLMS_BRANCH).stdout, /^Make llms\.txt from the site's own posts/);
    assert.match(git("show", `${LLMS_BRANCH}:next.config.ts`).stdout, /afterFiles: \[\{ source: "\/blog\/:slug\.md"/);
    assert.notEqual(git("cat-file", "-e", `${LLMS_BRANCH}:public/llms.txt`).status, 0, "the static file is taken out");
    const kit = JSON.parse(git("show", `${LLMS_BRANCH}:${LIVE_FILES.kit}`).stdout);
    assert.equal(kit.collections[0].url, "/blog/{slug}");
    assert.ok(!JSON.stringify(kit.sections).includes("/blog/late-payments"), "the posts come from the files");
    const report = fs.readFileSync(path.join(dir, LLMS_DIR, "report.md"), "utf8");
    assert.match(report, /- The site can make them itself, from its posts in content\/blog \(\/blog\/\{slug\}\) \(their addresses from the crawl\): the pull request adds answerkit\/llms\.mjs/);

    // `send: auto` doesn't put code on the base branch: the routes still go by pull request.
    fs.appendFileSync(settings, "llms:\n  send: auto\n");
    const auto = await refreshLlms(dir, { fetch: fetcher(served), send: true, push: false });
    assert.equal(auto.sent?.mode, "branch");
    assert.equal(git("rev-parse", "main").stdout, git("rev-parse", "main~0").stdout);
    assert.equal(git("log", "--format=%s", "main").stdout.trim(), "site");
    fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace("llms:\n  send: auto\n", ""));

    // Merged: the checkout makes llms.txt from its posts; a post added afterwards is listed, with its copy, and the kit never ran.
    git("merge", "-q", "--ff-only", LLMS_BRANCH);
    git("branch", "-q", "-D", LLMS_BRANCH);
    assert.match(live.llmsText(repo), /## Articles\n\n- \[Late payments\]\(https:\/\/acme\.example\/blog\/late-payments\)\n- \[Invoice reminders that work\]\(https:\/\/acme\.example\/blog\/invoice-reminders\): Send reminders on time\./);
    fs.writeFileSync(path.join(repo, "content/blog/deposits.md"), post("Ask for a deposit", "2026-03-01", "Half up front."));
    assert.match(live.llmsText(repo), /## Articles\n\n- \[Ask for a deposit\]\(https:\/\/acme\.example\/blog\/deposits\)/);
    assert.equal(live.markdownCopy("blog/deposits.md", repo), "# Ask for a deposit\n\nHalf up front.\n");
    fs.rmSync(path.join(repo, "content/blog/deposits.md"));

    // From then on only the kit's part goes, and only when it changes.
    const same = await refreshLlms(dir, { fetch: fetcher(served), send: true, push: false });
    assert.equal(same.place?.kind, "live");
    assert.equal(same.live?.mode, "update");
    assert.equal(same.sent?.mode, "none");
    assert.match(fs.readFileSync(path.join(dir, LLMS_DIR, "report.md"), "utf8"), /- llms\.txt, llms-full\.txt and each post's Markdown copy: made by the site when it's built \(app\/llms\.txt\/route\.ts\)/);
    const facts = path.join(dir, "facts.md");
    fs.writeFileSync(facts, fs.readFileSync(facts, "utf8").replace(/## Proof\n/, "## Proof\n\n- Every plan includes a 30-day free trial. [source: https://acme.example/pricing]\n"));
    const changed = await refreshLlms(dir, { fetch: fetcher(served), send: true, push: false });
    assert.equal(changed.sent?.mode, "branch");
    assert.deepEqual(changed.sent?.files, [LIVE_FILES.kit]);
    assert.match(git("show", `${LLMS_BRANCH}:${LIVE_FILES.kit}`).stdout, /30-day free trial/);

    // `live: no` with the routes in place: held, never a static copy that would clash with them.
    fs.appendFileSync(settings, "llms:\n  live: no\n");
    assert.match((await refreshLlms(dir, { fetch: fetcher(served), send: true, push: false })).held ?? "", /live: no/);
  });
});
