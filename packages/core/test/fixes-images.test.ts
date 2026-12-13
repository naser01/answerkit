import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { loadFixes, makeFix, plainSuggestion, setFixStatus, syncFixes } from "../src/fixes/fixes.ts";
import { cellNumber, chartsInMarkdown, coverSvg, figureHtml, imageMarkdown, loadImages, makeImages, markdownTables, siteColors, wrap } from "../src/images/images.ts";
import { markdownToHtml } from "../src/publishing/markdown.ts";
import { runScheduled } from "../src/unattended/run.ts";
import { FILES } from "../src/workspace/files.ts";
import { parseLog } from "../src/workspace/formats.ts";
import { initWorkspace } from "../src/workspace/init.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-fixes-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
let counter = 0;
const hasGit = spawnSync("git", ["--version"]).status === 0;

function workspace(settings = "") {
  const dir = path.join(temp, `ws${++counter}`);
  initWorkspace(dir, { site: "https://acme.example" });
  const edit = (file: string, change: (text: string) => string) => fs.writeFileSync(path.join(dir, file), change(fs.readFileSync(path.join(dir, file), "utf8")));
  edit("profile.yaml", (text) => text.replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^summary: ""$/m, 'summary: "Bookkeeping for online shops."'));
  if (settings) edit("answerkit.yaml", (text) => `${text.replace(/^schedule:\n(?:  .*\n)+/m, "")}\n${settings}`);
  // Topic finding asks Google; these tests stay offline.
  if (!settings.includes("keywords:")) fs.appendFileSync(path.join(dir, "answerkit.yaml"), "\nkeywords:\n  research: false\n");
  return dir;
}

function audit(dir: string, day: string, findings: { id: string; severity: string; scope: "site" | "pages"; title: string; pages?: { url: string; detail?: string }[] }[]) {
  fs.mkdirSync(path.join(dir, "audit"), { recursive: true });
  const result = {
    format: 1,
    site: "https://acme.example/",
    startedAt: `${day}T08:00:00.000Z`,
    score: 70,
    counts: {},
    pages: [
      { url: "https://acme.example/", status: 200, labels: [] },
      { url: "https://acme.example/pricing", status: 200, labels: [] },
      { url: "https://acme.example/old", status: 200, labels: ["noindex"] },
    ],
    findings: findings.map((finding) => ({ why: `Why ${finding.id}.`, fix: `Fix ${finding.id}.`, pages: [], ...finding })),
  };
  fs.writeFileSync(path.join(dir, "audit", `${day}.json`), JSON.stringify(result));
}

const FINDINGS = [
  { id: "title-long", severity: "low", scope: "pages" as const, title: "Some titles are long.", pages: [{ url: "https://acme.example/pricing", detail: "82 characters" }] },
  { id: "robots-html", severity: "medium", scope: "site" as const, title: "robots.txt returns a web page." },
  { id: "sitemap-missing", severity: "high", scope: "site" as const, title: "There's no sitemap." },
  { id: "structured-data-none", severity: "low", scope: "pages" as const, title: "No structured data.", pages: [{ url: "https://acme.example/" }] },
];

describe("a fix a day", () => {
  test("the queue: most urgent first, one page at a time; a later audit marks fixed ones done", () => {
    const dir = workspace();
    audit(dir, "2026-12-01", FINDINGS);
    const first = syncFixes(dir, new Date("2026-12-01T09:00:00Z"));
    assert.deepEqual(first.data.fixes.map((item) => item.id), ["sitemap-missing", "robots-html", "title-long:https://acme.example/pricing", "structured-data-none:https://acme.example/"]);
    assert.equal(first.added, 4);
    audit(dir, "2026-12-08", FINDINGS.filter((finding) => finding.id !== "robots-html"));
    const second = syncFixes(dir, new Date("2026-12-08T09:00:00Z"));
    assert.equal(second.done, 1);
    const robots = loadFixes(dir).fixes.find((item) => item.id === "robots-html");
    assert.deepEqual([robots?.status, robots?.doneAt], ["done", "2026-12-08"]);
  });

  test("plain steps with the exact change: a suggested title, the structured data to paste", async () => {
    const dir = workspace();
    audit(dir, "2026-12-01", FINDINGS);
    syncFixes(dir);
    for (const id of ["sitemap-missing", "robots-html"]) setFixStatus(dir, id, "dismissed");
    const fetcher = async (url: string) => ({
      url,
      html: "<html><head><title>Pricing - Acme Books - bookkeeping for online shops and stores of every size</title></head><body><h1>Pricing</h1><p>Plans start at $49 a month for online shops. Every plan includes monthly reports and a named bookkeeper.</p></body></html>",
    });
    const titled = await makeFix(dir, { fetcher, suggest: async () => ({ title: "Bookkeeping prices for online shops | Acme Books", description: "x", costUsd: 0.0004 }), now: new Date("2026-12-02T07:00:00Z") });
    assert.equal(titled!.record.id, "title-long:https://acme.example/pricing");
    const steps = fs.readFileSync(titled!.file, "utf8");
    assert.match(steps, /Its title now: "Pricing - Acme Books - bookkeeping for online shops and stores of every size" \(82 characters\)\./);
    assert.match(steps, /<title>Bookkeeping prices for online shops \| Acme Books<\/title>/);
    assert.equal(titled!.costUsd, 0.0004);
    assert.equal(loadFixes(dir).fixes.find((item) => item.id === titled!.record.id)?.status, "sent");

    const structured = await makeFix(dir, { fetcher, suggest: null, now: new Date("2026-12-03T07:00:00Z") });
    assert.match(fs.readFileSync(structured!.file, "utf8"), /"@type": "Organization",\n {2}"name": "Acme Books",\n {2}"url": "https:\/\/acme\.example/);
    assert.equal(await makeFix(dir, { fetcher }), null, "nothing left");
    assert.equal(parseLog(fs.readFileSync(path.join(dir, FILES.log), "utf8")).value.filter((entry) => entry.command === "fix").length, 2);
  });

  test("without a model, the title comes from the page itself", () => {
    const made = plainSuggestion({ title: "", headings: ["Bookkeeping prices"], text: "Short. Plans start at $49 a month for online shops of every size. Each plan includes monthly reports." }, "Acme Books");
    assert.equal(made.title, "Bookkeeping prices | Acme Books");
    assert.equal(made.description, "Plans start at $49 a month for online shops of every size. Each plan includes monthly reports.");
  });

  test("robots.txt and sitemap.xml go to a static site's repository as a draft pull request", { skip: !hasGit && "git isn't installed" }, async () => {
    const repo = fs.mkdtempSync(path.join(temp, "site-"));
    const git = (...args: string[]) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    for (const [key, value] of [["user.email", "t@example.com"], ["user.name", "T"], ["core.autocrlf", "false"]]) git("config", key, value);
    fs.mkdirSync(path.join(repo, "public"));
    fs.writeFileSync(path.join(repo, "public", "_redirects"), "/* /index.html 200\n");
    git("add", "-A");
    git("commit", "-q", "-m", "site");
    const dir = workspace();
    fs.appendFileSync(path.join(dir, "answerkit.yaml"), `\npublish:\n  repo:\n    path: ${JSON.stringify(repo)}\n    format: html\n`);
    audit(dir, "2026-12-01", FINDINGS);
    const sitemap = await makeFix(dir, { now: new Date("2026-12-02T07:00:00Z") });
    assert.equal(sitemap!.record.delivery?.kind, "pull request");
    const xml = git("show", "answerkit/fix-sitemap-missing:public/sitemap.xml").stdout;
    assert.match(xml, /<loc>https:\/\/acme\.example\/<\/loc>/);
    assert.match(xml, /<loc>https:\/\/acme\.example\/pricing<\/loc>/);
    assert.doesNotMatch(xml, /\/old/, "noindex pages aren't listed");
    const robots = await makeFix(dir, { now: new Date("2026-12-03T07:00:00Z") });
    assert.equal(git("show", "answerkit/fix-robots-html:public/robots.txt").stdout, "User-agent: *\nAllow: /\n\nSitemap: https://acme.example/sitemap.xml\n");
    assert.match(fs.readFileSync(robots!.file, "utf8"), /Sent as a draft pull request: branch answerkit\/fix-robots-html \(not pushed\)/);
  });

  test("on fix days the scheduled run sends the next one, once a day", async () => {
    const dir = workspace("schedule:\n  track: []\n  write: []\n  fix: daily\n");
    const none = await runScheduled(dir, { now: new Date(2026, 11, 2, 7) });
    assert.match(none.steps.find((step) => step.job === "fix")!.detail, /no audit yet/);
    audit(dir, "2026-12-02", FINDINGS);
    const report = await runScheduled(dir, { now: new Date(2026, 11, 3, 7), suggest: null, pageFetcher: async (url) => ({ url, html: "<title>x</title>" }) });
    const step = report.steps.find((item) => item.job === "fix")!;
    assert.equal(step.outcome, "done", step.detail);
    assert.equal(step.detail, "There's no sitemap.: fixes/2026-12-03-sitemap-missing.md");
    const again = await runScheduled(dir, { now: new Date(2026, 11, 3, 18) });
    assert.ok(!again.steps.some((item) => item.job === "fix"), "one a day");
  });
});

describe("images in the site's colours", () => {
  test("the site's colours: theme-color, brand properties, then the most used", () => {
    assert.deepEqual(siteColors('<meta name="theme-color" content="#5850EC">', ":root{--color-primary:#0e7490} a{color:#0e7490} p{color:#333333;background:#ffffff} .x{color:#f59e0b}"), ["#5850ec", "#0e7490", "#f59e0b"]);
    assert.deepEqual(siteColors("<p style='color:#222'>", "body{color:#111;background:#fafafa}"), [], "greys, black and white aren't brand colours");
  });

  test("a cover with the title, escaped and wrapped, the same every time", () => {
    const svg = coverSvg({ title: 'Bookkeeping costs <for> "online" shops & stores in 2026: what to expect', brand: "Acme Books", colors: ["#5850ec"] });
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1200" height="630"/);
    assert.match(svg, /&lt;for&gt; &quot;online&quot;/);
    assert.ok((svg.match(/font-weight="700"/g) ?? []).length >= 2, "wrapped onto several lines");
    assert.equal(coverSvg({ title: "Same", brand: "B", colors: [] }), coverSvg({ title: "Same", brand: "B", colors: [] }));
    assert.deepEqual(wrap("one two three four five six seven", 9, 2), ["one two", "three…"]);
  });

  test("charts only from tables of single numbers, with alt text, placed after their table", () => {
    assert.equal(cellNumber("$49"), 49);
    assert.equal(cellNumber("1,200 a month"), 1200);
    assert.equal(cellNumber("35%"), 35);
    assert.equal(cellNumber("$0–$40"), null);
    assert.equal(cellNumber("Yes"), null);
    const dir = workspace();
    const id = "prices";
    fs.mkdirSync(path.join(dir, "content", id), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "content", id, "draft.md"),
      '---\npiece: prices\ntitle: "Prices"\n---\n# What bookkeeping costs\n\n| Situation | Typical cost |\n|---|---|\n| Solo | $0–$40 |\n| Team | $40–$80 |\n\n| Plan | Price |\n|---|---|\n| Starter | $49 |\n| **Growth** | $99 |\n| Scale | $199 |\n',
    );
    const made = makeImages(dir, id, { brand: "Acme Books", colors: ["#5850ec"], covers: true, charts: true });
    assert.deepEqual(made.images.map((image) => [image.file, image.table ?? null]), [["cover.svg", null], ["chart-1.svg", 1]]);
    assert.equal(made.images[1].alt, "Bar chart of price by plan: Starter $49; Growth $99; Scale $199.");
    assert.ok(fs.existsSync(path.join(made.dir, "chart-1.svg")));
    assert.equal(loadImages(dir, id).length, 2);
    assert.equal(figureHtml(made.images[0], "cover.svg"), '<figure><img src="cover.svg" alt="What bookkeeping costs: Acme Books" width="1200" height="630"></figure>');
    const body = fs.readFileSync(path.join(dir, "content", id, "draft.md"), "utf8").replace(/^---[\s\S]*?---\n/, "");
    const { html } = markdownToHtml(body, { afterTable: (index) => (index === 1 ? figureHtml(made.images[1], "chart-1.svg", { lazy: true }) : null) });
    assert.match(html, /<\/table>\n<table>[\s\S]*<\/table>\n<figure><img src="chart-1\.svg" alt="Bar chart of price by plan[^"]*" width="960" height="222" loading="lazy"><\/figure>$/, "the chart follows the table it draws");
    const markdown = chartsInMarkdown(body, [{ table: 1, markdown: imageMarkdown(made.images[1].alt, "/images/prices/chart-1.png") }]);
    assert.match(markdown, /\| Scale \| \$199 \|\n\n!\[Bar chart of price by plan: Starter \$49; Growth \$99; Scale \$199\.\]\(\/images\/prices\/chart-1\.png\)\n$/);
  });

  test("tables are numbered the same everywhere, and code never holds one", () => {
    const body = "Intro\n\n```\n| a | b |\n|---|---|\n| x | 1 |\n```\n\n| Plan | Price |\n|---|---|\n| One | $1 |\n| Two | $2 |\nRight after the table.\n\n| no divider |\n| here |\n";
    assert.deepEqual(markdownTables(body).map((table) => [table.line, table.lines, table.head]), [[9, 4, ["Plan", "Price"]]]);
    const seen: number[] = [];
    markdownToHtml(body, { afterTable: (index) => (seen.push(index), null) });
    assert.deepEqual(seen, [0], "the HTML counts the same tables");
    const markdown = chartsInMarkdown(body, [{ table: 0, markdown: "![Chart](chart.png)" }]);
    assert.match(markdown, /\| Two \| \$2 \|\n\n!\[Chart\]\(chart\.png\)\n\nRight after the table\./, "a line straight after the table stays apart from the image");
    assert.equal(imageMarkdown("A [bracket] and\nline", "my images/a.png"), "![A \\[bracket\\] and line](<my images/a.png>)");
  });
});
