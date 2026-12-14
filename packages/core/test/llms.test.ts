// llms.txt that keeps itself current (A17): written from what the kit
// knows (the profile, facts.md, the crawl, search data and the pieces it
// published), checked against the format's rules, every link answering
// and every number traced to its page or facts.md.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { auditSite, saveAudit } from "../src/audit/audit.ts";
import type { AuditFetcher, HttpResult } from "../src/audit/http.ts";
import type { SearchAuditPost } from "../src/audit/search.ts";
import { saveCrawl } from "../src/audit/store.ts";
import { brandFromTitles, buildLlms, checkLlmsLinks, cleanOpening, llmsKind, LLMS_DIR, pageName, saveLlms, statedFacts, traceLlms } from "../src/llms/build.ts";
import { clip, llmsLinks, parseLlms } from "../src/llms/format.ts";
import { buildLlmsFull, pageAsMarkdown } from "../src/llms/full.ts";
import { robotsForAi, withoutBlock } from "../src/llms/robots.ts";
import { markdownCopy } from "../src/publishing/publish.ts";
import { staticPage } from "../src/publishing/static.ts";
import { parseFacts, parseSettings } from "../src/workspace/formats.ts";
import { initWorkspace } from "../src/workspace/init.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-llms-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const S = "https://llms.test";
const NOW = new Date("2026-12-14T09:00:00Z");

function page(options: { title: string; description?: string; robots?: string; links?: string[]; text?: string; h1?: string }) {
  const description = options.description ? `<meta name="description" content="${options.description}">` : "";
  const robots = options.robots ? `<meta name="robots" content="${options.robots}">` : "";
  const links = (options.links ?? ["/"]).map((href) => `<a href="${href}">link</a>`).join(" ");
  const text = options.text ?? `${options.title} explained in plain words for small studios that send invoices every month and want them paid on time.`;
  return `<!doctype html><html lang="en"><head><title>${options.title}</title>${description}${robots}</head><body><nav>${links}</nav><main><h1>${options.h1 ?? options.title.split(" | ")[0]}</h1><p>${text}</p></main></body></html>`;
}

const POSTS = ["/blog/late-payments", "/blog/invoice-numbers", "/blog/vat-basics"];
const TEMPLATES = ["/templates/design", "/templates/photo", "/templates/video"];
const ALL = ["/", "/pricing", "/features", "/customers", "/about", "/vs/ledgerly", "/help/getting-started", "/blog", ...POSTS, ...TEMPLATES, "/privacy", "/terms", "/login", "/old-offer", "/press"];
const SHARED = "Acme helps studios get paid.";

function site(): Record<string, string | { type: string; body: string }> {
  return {
    [`${S}/robots.txt`]: { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${S}/sitemap.xml\n` },
    [`${S}/sitemap.xml`]: { type: "application/xml", body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${ALL.map((p) => `<url><loc>${S}${p}</loc></url>`).join("")}</urlset>` },
    [`${S}/`]: page({ title: "Acme | Invoices for small studios", description: "Acme sends invoices for small design studios and chases late payments.", links: ALL }),
    [`${S}/pricing`]: page({ title: "Pricing | Acme", description: "Plans from $29 a month, with a 14-day free trial.", text: "Plans from $29 a month. Every plan has a 14-day free trial and no setup fee, for studios of any size." }),
    [`${S}/features`]: page({ title: "Features | Acme", description: SHARED, text: "Invoices in your studio's colours, reminders that go out on their own, and payments by card or bank transfer." }),
    [`${S}/customers`]: page({ title: "Customers | Acme", description: SHARED, text: "Studios in twelve cities send their invoices with Acme, from two-person teams to agencies of forty." }),
    [`${S}/about`]: page({ title: "About | Acme", description: "Who makes Acme, and why." }),
    [`${S}/vs/ledgerly`]: page({ title: "Acme vs Ledgerly", description: "How Acme and Ledgerly differ for studios." }),
    [`${S}/help/getting-started`]: page({ title: "Getting started | Acme", description: "Send your first invoice in five minutes." }),
    [`${S}/blog`]: page({ title: "Blog | Acme", description: "Notes on getting paid.", links: POSTS }),
    ...Object.fromEntries(POSTS.map((p, index) => [`${S}${p}`, page({ title: `${["Late payments", "Invoice numbers", "VAT basics"][index]} | Acme`, description: `What studios should know about ${["late payments", "invoice numbers", "VAT"][index]}.` })])),
    ...Object.fromEntries(TEMPLATES.map((p) => [`${S}${p}`, page({ title: `${p.split("/")[2]} invoice template | Acme`, description: `An invoice template for ${p.split("/")[2]} studios.` })])),
    [`${S}/privacy`]: page({ title: "Privacy | Acme", description: "How Acme handles your data." }),
    [`${S}/terms`]: page({ title: "Terms | Acme", description: "The terms of using Acme." }),
    [`${S}/login`]: page({ title: "Log in | Acme", description: "Log in to Acme." }),
    [`${S}/old-offer`]: page({ title: "Old offer | Acme", description: "An offer that ended.", robots: "noindex" }),
    [`${S}/press`]: page({ title: "Press | Acme", description: "News coverage of Acme." }),
  };
}

function fetcher(routes: ReturnType<typeof site>): AuditFetcher {
  return async (url: string): Promise<HttpResult> => {
    const route = routes[url];
    if (route === undefined) return { url, finalUrl: url, status: 404, headers: { "content-type": "text/html" }, body: "<title>Not found</title>", redirects: [] };
    const body = typeof route === "string" ? route : route.body;
    return { url, finalUrl: url, status: 200, headers: { "content-type": typeof route === "string" ? "text/html; charset=utf-8" : route.type }, body, redirects: [] };
  };
}

/** Search Console: the VAT post brings the most visits of the articles. */
const searchPost: SearchAuditPost = async (url, body) => {
  const request = body as { dimensions?: string[] };
  if (url.includes("urlInspection")) return { inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed" } } };
  if (request.dimensions?.join(",") === "page") return { rows: [[`${S}/`, 200, 5000], [`${S}/blog/vat-basics`, 120, 4000], [`${S}/blog/late-payments`, 3, 200]].map(([page, clicks, impressions]) => ({ keys: [page], clicks, impressions, position: 5 })) };
  return { rows: [] };
};

const FACTS = `# Facts

## What we sell

- Acme sends invoices for small design studios. [source: ${S}/]
- Plans start at $29 a month. [source: ${S}/pricing]
- Every plan has a 14-day free trial. [source: ${S}/pricing]
- Number of customers. [unknown]
- Payments by card in more countries. [to confirm]

## Never claim

- the cheapest
`;

async function workspace(name: string, options: { summary?: string; search?: boolean } = {}) {
  const dir = path.join(temp, name);
  initWorkspace(dir, { site: S });
  const profile = fs.readFileSync(path.join(dir, "profile.yaml"), "utf8").replace(/^name: .*$/m, 'name: "Acme"').replace(/^summary: .*$/m, `summary: ${JSON.stringify(options.summary ?? "Invoicing for small design studios: invoices out, payments in.")}`);
  fs.writeFileSync(path.join(dir, "profile.yaml"), profile);
  fs.writeFileSync(path.join(dir, "facts.md"), FACTS);
  const { result, crawl } = await auditSite(S, { fetch: fetcher(site()), now: NOW, searchConsole: options.search ? "sc-domain:llms.test" : null, searchPost });
  saveCrawl(dir, crawl, NOW);
  saveAudit(dir, result, NOW);
  return dir;
}

describe("llms.txt written from what the kit knows", () => {
  test("the format's rules, sections by purpose, most visited first, and nothing that isn't for a reader", async () => {
    const dir = await workspace("site", { search: true });
    const build = await buildLlms(dir, { cited: new Map() });
    const parsed = parseLlms(build.text);
    assert.deepEqual(parsed.issues, [], build.text);
    assert.equal(parsed.title, "Acme");
    assert.equal(parsed.summary, "Invoicing for small design studios: invoices out, payments in.");
    // Sourced facts only: nothing unknown, to confirm, or a rule.
    assert.deepEqual(build.facts.map((fact) => fact.text), ["Acme sends invoices for small design studios.", "Plans start at $29 a month.", "Every plan has a 14-day free trial."]);
    assert.match(parsed.notes, /^- Acme sends invoices/m);
    assert.doesNotMatch(build.text, /cheapest|Number of customers|more countries/);

    const titles = parsed.sections.map((section) => section.title);
    assert.deepEqual(titles, ["Products and services", "Pricing", "Customers and results", "Comparisons", "About", "Help and documentation", "Articles", "Templates", "More pages", "Optional"]);
    const links = Object.fromEntries(parsed.sections.map((section) => [section.title, section.links.map((link) => link.url.replace(S, ""))]));
    assert.equal(links.About[0], "/", "the home page leads About");
    assert.deepEqual(links.Articles, ["/blog/vat-basics", "/blog/late-payments", "/blog/invoice-numbers", "/blog"], "the most visited first, then by links in");
    assert.deepEqual(links.Templates.sort(), TEMPLATES);
    assert.deepEqual(links["More pages"], ["/press"]);
    assert.deepEqual(links.Optional.sort(), ["/privacy", "/terms"]);
    assert.ok(!build.text.includes("/login") && !build.text.includes("/old-offer"), "sign-in and noindex pages are left out");

    // Each link is described by its own page; a description shared by several pages gives way to the page's opening.
    const pricing = parsed.sections[1].links[0];
    assert.equal(pricing.name, "Pricing");
    assert.equal(pricing.note, "Plans from $29 a month, with a 14-day free trial.");
    const features = parsed.sections[0].links[0];
    assert.match(features.note, /^Invoices in your studio's colours/);

    // Every statement has its source; nothing fails to trace.
    assert.deepEqual(build.issues, []);
    assert.ok(build.sources.some((item) => item.source.kind === "fact" && item.text.includes("$29")));
    assert.equal(build.basis.search, true);
  });

  test("a number that its page and facts.md don't have is caught", async () => {
    const dir = await workspace("untraced", { summary: "Invoicing for studios, from $19 a month." });
    const build = await buildLlms(dir, { cited: new Map() });
    assert.equal(build.issues.length, 1);
    assert.equal(build.issues[0].level, "warn", "the summary is the owner's own words");
    assert.match(build.issues[0].message, /"\$19"/);
    const facts = parseFacts(FACTS).value;
    const issues = traceLlms({ sources: [{ line: 9, text: `- [Pricing](${S}/pricing): From $19 a month.`, source: { kind: "page", url: `${S}/pricing`, field: "description" } }] }, facts, null, dir);
    assert.equal(issues[0].level, "problem");
    assert.match(issues[0].message, /Line 9 says "\$19"/);
  });

  test("a page the kit published is listed in the next file, before any crawl reads it", async () => {
    const dir = await workspace("published");
    const piece = path.join(dir, "content", "2026-w50-reminders");
    fs.mkdirSync(piece, { recursive: true });
    fs.writeFileSync(path.join(piece, "draft.md"), `---\ntitle: How to word a payment reminder\ndescription: Three reminder emails studios can send, and when.\n---\n\n# How to word a payment reminder\n\nText.\n`);
    fs.writeFileSync(path.join(piece, "publish.json"), JSON.stringify({ piece: "2026-w50-reminders", publishDate: "2026-12-13", targets: {}, baseline: [], rechecks: [], live: { url: `${S}/blog/payment-reminders`, date: "2026-12-13", indexnow: null } }));
    const build = await buildLlms(dir, { cited: new Map() });
    const articles = build.sections.find((section) => section.title === "Articles")!;
    const listed = articles.links.find((link) => link.url === `${S}/blog/payment-reminders`);
    assert.ok(listed, build.text);
    assert.equal(listed.name, "How to word a payment reminder");
    assert.equal(listed.note, "Three reminder emails studios can send, and when.");
    assert.deepEqual(listed.source, { kind: "draft", piece: "2026-w50-reminders" });
    assert.equal(build.basis.published, 1);
  });

  test("the owner's notes go in as written, below the headings the format keeps for itself", async () => {
    const dir = await workspace("notes");
    fs.mkdirSync(path.join(dir, LLMS_DIR), { recursive: true });
    fs.writeFileSync(path.join(dir, LLMS_DIR, "notes.md"), "<!-- What to tell AI about Acme, in your own words. -->\n## Naming\n\nAcme is one word; the old name Acme Invoicer is no longer used.\n");
    const build = await buildLlms(dir, { cited: new Map() });
    assert.match(build.text, /\n### Naming\n\nAcme is one word; the old name Acme Invoicer is no longer used\.\n/);
    assert.doesNotMatch(build.text, /<!--/);
    assert.deepEqual(parseLlms(build.text).issues, []);
  });

  test("saved with its sources and report; the next time says what changed", async () => {
    const dir = await workspace("saved");
    const first = saveLlms(dir, await buildLlms(dir, { cited: new Map() }), null, NOW);
    assert.equal(first.changes.first, true);
    fs.mkdirSync(path.join(dir, "content", "p1"), { recursive: true });
    fs.writeFileSync(path.join(dir, "content", "p1", "draft.md"), "---\ntitle: A new post\ndescription: About something new.\n---\n\nText.\n");
    fs.writeFileSync(path.join(dir, "content", "p1", "publish.json"), JSON.stringify({ piece: "p1", publishDate: "2026-12-14", targets: {}, baseline: [], rechecks: [], live: { url: `${S}/blog/new-post`, date: "2026-12-14", indexnow: null } }));
    const second = saveLlms(dir, await buildLlms(dir, { cited: new Map() }), null, NOW);
    assert.deepEqual(second.changes, { added: [`${S}/blog/new-post`], removed: [], first: false });
    const report = fs.readFileSync(path.join(dir, LLMS_DIR, "report.md"), "utf8");
    assert.match(report, /- Added: https:\/\/llms\.test\/blog\/new-post/);
    assert.match(report, /Line \d+: facts\.md, line \d+/);
    assert.match(report, /Line \d+: content\/p1\/draft\.md/);
    const sources = JSON.parse(fs.readFileSync(path.join(dir, LLMS_DIR, "sources.json"), "utf8"));
    assert.ok(sources.sources.length > 10);
  });
});

describe("the format and the links", () => {
  test("its rules: a title first and only once, link lines in sections, full addresses, no repeats", () => {
    assert.equal(parseLlms("Acme\n\n> What it is.\n").issues[0].level, "problem");
    const broken = parseLlms(`# Acme\n\n## Pages\n\n- [Home](${S}/)\nJust a line\n- [Pricing](/pricing)\n- [Home again](${S}/)\n\n# Again\n\n## Empty\n`);
    const messages = broken.issues.map((issue) => `${issue.level}: ${issue.message}`);
    assert.ok(messages.some((message) => /^warn: There's no summary/.test(message)));
    assert.ok(messages.some((message) => /^warn: Line 6 in "Pages" isn't a link line/.test(message)));
    assert.ok(messages.some((message) => /^warn: Line 7 links to "\/pricing", which isn't a full address/.test(message)));
    assert.ok(messages.some((message) => /^warn: Line 8 repeats the link on line 5/.test(message)));
    assert.ok(messages.some((message) => /^problem: Line 10 is a second title line/.test(message)));
    assert.ok(messages.some((message) => /^warn: The section "Empty"/.test(message)));
    // With a Base URL line, short addresses are fine and resolve against it.
    const based = parseLlms(`# Acme\n\n> What it is.\n\nBase URL: ${S}\n\n## Pages\n\n- [Pricing](pricing): Plans.\n`);
    assert.deepEqual(based.issues, []);
    assert.equal(llmsLinks(based)[0].absolute, `${S}/pricing`);
  });

  test("every link answers: pages the crawl read count, the rest are asked", async () => {
    const text = `# Acme\n\n> What it is.\n\n## Pages\n\n- [Pricing](${S}/pricing)\n- [Gone](${S}/gone)\n- [Docs](https://docs.llms.test/)\n`;
    const asked: string[] = [];
    const crawl = { pages: [{ url: `${S}/pricing`, finalUrl: `${S}/pricing`, status: 200 }] } as Parameters<typeof checkLlmsLinks>[1]["crawl"];
    const links = await checkLlmsLinks(text, {
      crawl,
      fetch: async (url) => {
        asked.push(url);
        return { url, finalUrl: url, status: url.endsWith("/gone") ? 404 : 200, headers: {}, body: "", redirects: [] };
      },
    });
    assert.deepEqual(asked.sort(), ["https://docs.llms.test/", `${S}/gone`]);
    assert.deepEqual(links.map((link) => [link.url, link.status, link.from]), [[`${S}/pricing`, 200, "crawl"], [`${S}/gone`, 404, "fetched"], ["https://docs.llms.test/", 200, "fetched"]]);
  });

  test("names, kinds, facts AI got wrong first, and notes cut at a sentence", () => {
    assert.equal(pageName({ title: "Pricing | Acme", h1: "Simple plans" }, ["Acme"]), "Pricing");
    assert.equal(pageName({ title: "Acme", h1: "Invoices that get paid" }, ["Acme"]), "Invoices that get paid");
    assert.equal(llmsKind(`${S}/login`, 1), null);
    assert.equal(llmsKind(`${S}/blog/page/2`, 2), null);
    assert.equal(llmsKind(`${S}/privacy-policy`, 1), "legal");
    assert.equal(llmsKind(`${S}/docs/api`, 2), "help");
    assert.equal(llmsKind(`${S}/contact`, 1), "about");
    const facts = parseFacts(FACTS).value;
    assert.deepEqual(statedFacts(facts, ["Every plan has a 14-day free trial."]).map((fact) => [fact.text, fact.correction]), [
      ["Every plan has a 14-day free trial.", true],
      ["Acme sends invoices for small design studios.", false],
      ["Plans start at $29 a month.", false],
    ]);
    assert.equal(clip("One sentence here. Another one that runs on and on past the limit.", 30), "One sentence here.");
    assert.equal(clip("A long run of words without any full stop at all in it", 30), "A long run of words without…");
    // The opening as the crawl keeps it runs headings and dates into the text.
    assert.equal(cleanOpening({ opening: "Last updated 2 December 2026 What Foreword does Foreword helps businesses quote.", headings: [{ level: 2, text: "What Foreword does" }] }), "Foreword helps businesses quote.");
    assert.equal(brandFromTitles(["Pricing - Foreword", "About - Foreword", "Foreword", "Blog - Foreword"]), "Foreword");
    assert.equal(brandFromTitles(["Pricing", "About us"]), null);
  });
});

describe("llms-full.txt, Markdown copies and robots.txt", () => {
  test("a page's main content as Markdown, without its navigation", () => {
    const markdown = pageAsMarkdown("<html><body><nav><a href='/'>Home</a></nav><main><h1>Pricing</h1><p>Plans for teams.</p><h2>Plans</h2><ul><li>Solo: $9</li><li>Team: $29</li></ul><table><tr><th>Plan</th><th>Price</th></tr><tr><td>Solo</td><td>$9</td></tr></table></main><footer>Footer</footer></body></html>");
    assert.equal(markdown, "# Pricing\n\nPlans for teams.\n\n## Plans\n\n- Solo: $9\n- Team: $29\n\nPlan | Price\nSolo | $9");
  });

  test("llms-full.txt holds the listed pages' own text, in the file's order, not the optional ones", async () => {
    const dir = await workspace("full");
    const piece = path.join(dir, "content", "p2");
    fs.mkdirSync(piece, { recursive: true });
    fs.writeFileSync(path.join(piece, "draft.md"), "---\ntitle: Reminders that work\ndescription: When to send them.\n---\n\n# Reminders that work\n\nSend the first reminder a day after the due date, the second a week later, and call after two weeks. Studios that do this get paid sooner.\n\n## The wording\n\nKeep it short.\n");
    fs.writeFileSync(path.join(piece, "publish.json"), JSON.stringify({ piece: "p2", publishDate: "2026-12-14", targets: {}, baseline: [], rechecks: [], live: { url: `${S}/blog/reminders`, date: "2026-12-14", indexnow: null } }));
    const build = await buildLlms(dir, { cited: new Map() });
    const full = await buildLlmsFull(dir, build, { fetch: fetcher(site()) });
    assert.match(full.text, /^# Acme\n\n> Invoicing for small design studios/);
    assert.ok(!full.text.includes("How Acme handles your data"), "Optional pages are left out");
    const order = [...full.text.matchAll(/^Source: (\S+)$/gm)].map((match) => match[1].replace(S, ""));
    assert.deepEqual(order.slice(0, 2), ["/features", "/pricing"]);
    assert.ok(order.includes("/blog/reminders"), "the published piece, from its draft");
    assert.match(full.text, /## Reminders that work\n\nSource: https:\/\/llms\.test\/blog\/reminders\n\nSend the first reminder[^\n]*\n\n### The wording\n\nKeep it short\./);
    assert.match(full.text, /## Pricing\n\nSource: https:\/\/llms\.test\/pricing\n\nPlans from \$29 a month\./, "the page's own heading isn't repeated");
    assert.equal(full.pages.length, order.length);
  });

  test("robots.txt: the owner's choice for AI crawlers in a block of its own, the rest of the file as it was", () => {
    const live = "User-agent: *\nDisallow: /admin\n\nUser-agent: GPTBot\nDisallow: /private\n\nSitemap: https://llms.test/sitemap.xml\n";
    const none = robotsForAi(live, { answers: null, training: null }, S, { llms: true, full: false });
    assert.ok(none.text.startsWith(live.trim()));
    assert.doesNotMatch(none.text, /User-agent: (OAI|Claude|Perplexity|CCBot)/, "no crawler named until the owner chooses");
    assert.match(none.text, /# A summary of the site for AI: https:\/\/llms\.test\/llms\.txt\n# End of Answerkit's lines\n$/);
    assert.ok(none.notes.some((note) => /isn't chosen yet/.test(note)));

    const chosen = robotsForAi(live, { answers: true, training: false }, S, { llms: true, full: true });
    assert.match(chosen.text, /# AI assistants reading pages to answer people: allowed\nUser-agent: OAI-SearchBot\n(User-agent: [^\n]+\n)*Disallow: \/admin\n/, "the site's own rules for everyone, kept for them");
    assert.match(chosen.text, /# AI makers training models: not allowed\nUser-agent: ClaudeBot\n(User-agent: [^\n]+\n)*Disallow: \/\n/);
    assert.ok(!/# AI makers[^#]*User-agent: GPTBot/.test(chosen.text), "a crawler the file already names is left as the owner set it");
    assert.ok(chosen.notes.some((note) => /already names GPTBot/.test(note)));
    assert.match(chosen.text, /Content-Signal: ai-input=yes, ai-train=no/);
    assert.doesNotMatch(chosen.text, /User-agent: (Googlebot|Bingbot)/);
    // Again: the block is replaced, not added twice.
    const again = robotsForAi(chosen.text, { answers: true, training: false }, S, { llms: true, full: true });
    assert.equal(again.text, chosen.text);
    assert.equal(again.changed, false);
    assert.equal(withoutBlock(chosen.text).trim(), live.trim());
    // No robots.txt at all: one that lets everyone in, then the block.
    assert.match(robotsForAi(null, { answers: false, training: false }, S, { llms: true, full: false }).text, /^User-agent: \*\nAllow: \/\n\n# Answerkit/);
  });

  test("answerkit.yaml's llms settings", () => {
    const base = "format: 1\nassistants: [openai-luna-web]\n";
    assert.deepEqual(parseSettings(base).value.llms, { aiAnswers: null, aiTraining: null, send: "ask", live: true });
    assert.deepEqual(parseSettings(`${base}llms:\n  ai_answers: yes\n  ai_training: false\n  send: auto\n  live: no\n`).value.llms, { aiAnswers: true, aiTraining: false, send: "auto", live: false });
    const bad = parseSettings(`${base}llms:\n  ai_answers: maybe\n  send: always\n`);
    assert.equal(bad.value.llms?.aiAnswers, null);
    assert.equal(bad.issues.filter((issue) => issue.level === "problem").length, 2);
  });

  test("a static page the kit publishes has its Markdown copy beside it, named in its head", () => {
    const page = staticPage({ title: "T", heading: "H", description: "D", language: "en", canonical: `${S}/h/`, schema: null, html: "<p>x</p>", home: S, brand: "Acme", markdown: "index.md" });
    assert.match(page, /<link rel="alternate" type="text\/markdown" href="index\.md">/);
    assert.equal(markdownCopy("How it works", "Body text.\n"), "# How it works\n\nBody text.\n");
    assert.equal(markdownCopy("How it works", "# Its own title\n\nBody.\n"), "# Its own title\n\nBody.\n");
  });
});
