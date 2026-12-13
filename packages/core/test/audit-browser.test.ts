// What a browser sees, when it differs (A16): pages that look drawn by
// JavaScript are read again as a browser draws them, so the finding says
// how many words crawlers get and how many a person sees. Offline: the
// browser here is a function returning the drawn HTML.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { auditMarkdown, runAudit } from "../src/audit/audit.ts";
import { differs, findBrowser } from "../src/audit/browser.ts";
import type { AuditFetcher, HttpResult } from "../src/audit/http.ts";

const S = "https://drawn.test";
const words = (count: number, seed: string) => Array.from({ length: count }, (_, index) => `${seed}${index % 9}`).join(" ");
const page = (title: string, body: string, head = "") =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="About ${title}."><meta property="og:image" content="https://cdn.example/x.png"><link rel="canonical" href="${S}/${title === "Home" ? "" : title.toLowerCase()}">${head}</head><body>${body}</body></html>`;
const shell = (title: string) => page(title, '<div id="root"></div><script src="/app.js"></script>');
const ORG = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Drawn","url":"${S}/","sameAs":["https://www.linkedin.com/company/drawn"]}</script>`;

const ROUTES: Record<string, string> = {
  [`${S}/`]: page("Home", `<main><h1>Drawn</h1><p>${words(320, "home")}</p><a href="/pricing">Pricing</a> <a href="/services">Services</a> <a href="/about">About</a></main>`, ORG),
  // Pricing: a shell in the HTML; the browser draws 900 words.
  [`${S}/pricing`]: shell("Pricing"),
  // Services: 120 words in the HTML, 1,000 in the browser (partly drawn by JavaScript).
  [`${S}/services`]: page("Services", `<main><h1>Services</h1><p>${words(120, "service")}</p><a href="/">Home</a></main>`),
  // About: a shell in the HTML, and the browser shows hardly more (a short page, not one drawn by JavaScript).
  [`${S}/about`]: shell("About"),
  [`${S}/robots.txt`]: `User-agent: *\nAllow: /\nSitemap: ${S}/sitemap.xml\n`,
  [`${S}/sitemap.xml`]: `<urlset>${["/", "/pricing", "/services", "/about"].map((path) => `<url><loc>${S}${path}</loc></url>`).join("")}</urlset>`,
};
const DRAWN: Record<string, string> = {
  [`${S}/pricing`]: page("Pricing", `<main><h1>Pricing</h1><p>${words(900, "price")}</p></main>`),
  [`${S}/services`]: page("Services", `<main><h1>Services</h1><p>${words(1000, "service")}</p></main>`),
  [`${S}/about`]: page("About", `<main><h1>About</h1><p>${words(30, "about")}</p></main>`),
};

const fetch: AuditFetcher = async (url): Promise<HttpResult> => {
  const body = ROUTES[url];
  const type = url.endsWith(".txt") ? "text/plain" : url.endsWith(".xml") ? "application/xml" : "text/html; charset=utf-8";
  return body === undefined ? { url, finalUrl: url, status: 404, headers: { "content-type": "text/html" }, body: "<title>Not found</title>", redirects: [] } : { url, finalUrl: url, status: 200, headers: { "content-type": type }, body, redirects: [] };
};

describe("what a browser sees, when it differs", () => {
  test("pages that look drawn by JavaScript are read in the browser: both counts where they differ, and a short page is no longer called drawn", async () => {
    const asked: string[] = [];
    const result = await runAudit(`${S}/`, { fetch, render: async (url) => (asked.push(url), DRAWN[url] ?? ROUTES[url]), browserName: "Chrome" });
    assert.deepEqual(asked.sort(), [`${S}/about`, `${S}/pricing`, `${S}/services`], "the shells and the key page with few words; not the home page, which has plenty");
    const finding = result.findings.find((item) => item.id === "needs-javascript")!;
    assert.deepEqual(finding.pages.map((item) => [item.url, item.detail]).sort(), [
      [`${S}/pricing`, "AI crawlers get 0 words of this page; a person gets 901 (read in Chrome)"],
      [`${S}/services`, "AI crawlers get 122 words of this page; a person gets 1,001 (read in Chrome)"],
    ]);
    const about = result.pages.find((item) => item.url === `${S}/about`)!;
    assert.ok(!about.labels.includes("Needs JavaScript to show its content"), about.labels.join(", "));
    assert.ok(result.pages.find((item) => item.url === `${S}/services`)!.labels.includes("Needs JavaScript to show its content"));
    assert.deepEqual(result.browser?.pages.map((item) => [item.url, item.html, item.browser]).sort(), [
      [`${S}/about`, 0, 31],
      [`${S}/pricing`, 0, 901],
      [`${S}/services`, 122, 1001],
    ]);
    const report = auditMarkdown(result);
    assert.match(report, /## What a browser sees\n\nPages whose HTML holds few words, read again in Chrome/);
    assert.match(report, /\| \/services \| 122 \| 1001 \|/);
  });

  test("a page the browser can't read keeps what the HTML said; with no browser, the HTML alone", async () => {
    const failing = await runAudit(`${S}/`, { fetch, render: async () => { throw new Error("the browser took too long"); }, browserName: "Edge" });
    assert.deepEqual(failing.findings.find((item) => item.id === "needs-javascript")!.pages.map((item) => [item.url, item.detail]).sort(), [
      [`${S}/about`, "0 words in the HTML"],
      [`${S}/pricing`, "0 words in the HTML"],
    ]);
    assert.match(auditMarkdown(failing), /\| \/pricing \| 0 \| couldn't read it \(the browser took too long\) \|/);
    const none = await runAudit(`${S}/`, { fetch });
    assert.equal(none.browser, null, "a fake web: no browser unless one is given");
  });

  test("the browser on the computer: the one named, none, or the usual places", () => {
    const has = (files: string[]) => (file: string) => files.includes(file);
    assert.equal(findBrowser({ env: { ANSWERKIT_BROWSER: "none" }, exists: () => true }), null);
    assert.deepEqual(findBrowser({ env: { ANSWERKIT_BROWSER: "/opt/brave/brave" }, exists: has(["/opt/brave/brave"]) }), { name: "brave", path: "/opt/brave/brave" });
    const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
    assert.deepEqual(findBrowser({ platform: "win32", env: { PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)" }, exists: has([edge]) }), { name: "Edge", path: edge });
    assert.equal(findBrowser({ platform: "linux", env: { PATH: "/usr/bin" }, exists: has(["/usr/bin/chromium"]) })?.name, "Chromium");
    assert.equal(findBrowser({ platform: "linux", env: { PATH: "/usr/bin" }, exists: () => false }), null);
  });

  test("a difference counts when a person sees at least twice the words, and 150 more", () => {
    assert.equal(differs(0, 901), true);
    assert.equal(differs(122, 1001), true);
    assert.equal(differs(0, 31), false);
    assert.equal(differs(400, 700), false);
  });
});
