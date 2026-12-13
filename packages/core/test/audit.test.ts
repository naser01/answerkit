import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { auditMarkdown, auditTarget, runAudit, type AuditResult } from "../src/audit/audit.ts";
import { factPrices } from "../src/audit/checks.ts";
import type { AuditFetcher, HttpResult } from "../src/audit/http.ts";
import { noindexOf, readPage, simhashDistance } from "../src/audit/page.ts";
import { aiUseLines, decidingRule, isAllowed, parseRobots } from "../src/audit/robots.ts";
import { searchAudit, searchFindings } from "../src/audit/search.ts";
import { speedAudit, speedFindings, type SpeedPost } from "../src/audit/speed.ts";
import { showsPrice } from "../src/audit/structured-data.ts";

/* ---------------------------------------------------------------
   A fake web: address → response, optionally by user agent, with
   redirects followed the way the real fetcher follows them.
   --------------------------------------------------------------- */

type Response = { status?: number; body?: string; type?: string; headers?: Record<string, string>; location?: string };
type Route = Response | ((userAgent: string) => Response);

function fakeWeb(routes: Record<string, Route>): AuditFetcher & { requests: string[] } {
  const requests: string[] = [];
  const fetcher = async (input: string, options: { userAgent?: string } = {}): Promise<HttpResult> => {
    requests.push(input);
    const redirects: HttpResult["redirects"] = [];
    let url = input;
    for (let hop = 0; hop < 6; hop++) {
      const route = routes[url] ?? routes["*"];
      const response: Response = typeof route === "function" ? route(options.userAgent ?? "") : (route ?? { status: 404, body: "<html><title>Not found</title></html>" });
      const status = response.status ?? (response.location ? 301 : 200);
      const headers = { "content-type": response.type ?? "text/html; charset=utf-8", ...(response.headers ?? {}) };
      if (response.location) {
        redirects.push({ url, status });
        url = new URL(response.location, url).toString();
        continue;
      }
      return { url: input, finalUrl: url, status, headers, body: response.body ?? "", redirects };
    }
    return { url: input, finalUrl: url, status: 0, headers: {}, body: "", redirects, error: "too many redirects" };
  };
  return Object.assign(fetcher, { requests });
}

const words = (count: number, seed = "buyers") => Array.from({ length: count }, (_, index) => `${seed}${index % 7 === 0 ? "." : ""}`).join(" ");
function page(options: {
  title?: string | null;
  description?: string | null;
  h1?: string | null;
  lang?: string | null;
  canonical?: string | string[];
  robots?: string;
  body?: string;
  head?: string;
  links?: string[];
  text?: number;
  share?: string | null;
}) {
  const title = options.title === null ? "" : `<title>${options.title ?? "A page"}</title>`;
  const description = options.description === null ? "" : `<meta name="description" content="${options.description ?? `What ${options.title ?? "this page"} offers.`}">`;
  const share = options.share === null ? "" : `<meta property="og:image" content="${options.share ?? "https://cdn.example/share.png"}">`;
  const canonicals = (Array.isArray(options.canonical) ? options.canonical : options.canonical ? [options.canonical] : []).map((href) => `<link rel="canonical" href="${href}">`).join("");
  const robots = options.robots ? `<meta name="robots" content="${options.robots}">` : "";
  const lang = options.lang === null ? "" : ` lang="${options.lang ?? "en"}"`;
  const h1 = options.h1 === null ? "" : `<h1>${options.h1 ?? options.title ?? "Main heading"}</h1>`;
  // Each page's own text, from its title, so pages aren't copies of each other.
  const seed = (options.title ?? "buyers").toLowerCase().replace(/[^a-z0-9]+/g, "") || "buyers";
  const links = (options.links ?? []).map((href) => `<a href="${href}">link</a>`).join(" ");
  return `<!doctype html><html${lang}><head>${title}${description}${share}${canonicals}${robots}${options.head ?? ""}</head><body><nav>${links}</nav><main>${h1}<p>${options.body ?? words(options.text ?? 300, seed)}</p></main></body></html>`;
}
const ld = (value: unknown) => `<script type="application/ld+json">${typeof value === "string" ? value : JSON.stringify(value)}</script>`;
const ORG = ld({ "@context": "https://schema.org", "@type": "Organization", name: "Planted", url: "https://planted.test/", sameAs: ["https://www.linkedin.com/company/planted"] });

const S = "https://planted.test";
const CHALLENGE: Response = { status: 403, body: "<html><title>Just a moment...</title><body>cf-chl challenge-platform</body></html>" };

/** A site with a fault planted for every check. */
const PLANTED: Record<string, Route> = {
  [`${S}/`]: (ua) =>
    /Claude-SearchBot|Googlebot/.test(ua)
      ? CHALLENGE
      : {
          body: page({
            title: "Planted analytics for shops",
            head: `${ORG}<link rel="alternate" hreflang="en" href="${S}/"><link rel="alternate" hreflang="es" href="${S}/es/"><link rel="alternate" hreflang="english" href="${S}/en/"><script src="/assets/app.js"></script>`,
            body: `${words(300)} <img src="/hero.png">`,
            links: ["/about", "/pricing", "/blog/post", "/features", "/old-page", "/missing-link", "/app", "/contact", "/faq", "/services", "/brochure.pdf", "/server-error", "/old-offer", "/slow", "/heavy", "/guides", "https://gone.elsewhere.test/study"],
          }),
        },
  "http://planted.test/": { body: page({ title: "Planted analytics for shops" }) },
  [`${S}/robots.txt`]: {
    type: "text/plain",
    body: [
      "User-agent: *",
      "Disallow: /cart",
      "Disallow: /assets/",
      "Content-Signal: search=yes, ai-train=no",
      "",
      "User-agent: OAI-SearchBot",
      "Disallow: /",
      "",
      "User-agent: PerplexityBot",
      "Disallow: /pricing",
      "",
      "User-agent: ChatGPT-User",
      "Disallow: /",
      "",
      "User-agent: GPTBot",
      "Disallow: /",
      "",
      `Sitemap: ${S}/sitemap.xml`,
    ].join("\n"),
  },
  [`${S}/sitemap.xml`]: {
    type: "application/xml",
    body: `<?xml version="1.0"?><urlset>${["/", "/about", "/pricing", "/old-page", "/gone", "/orphan", "/private", "/features", "/app", "/faq", "/contact"].map((path) => `<url><loc>${S}${path}</loc></url>`).join("")}</urlset>`,
  },
  [`${S}/about`]: { body: page({ title: null, h1: null, share: null, head: ld({ "@type": "Organization", url: S }), links: ["/"] }) },
  [`${S}/pricing`]: {
    body: page({
      title: "Pricing",
      description: "Plans and answers.",
      body: `${words(200)} Talk to us about plans.`,
      head: ld({ "@type": "Product", name: "Planted Pro", offers: { "@type": "Offer", price: 49, priceCurrency: "USD" } }),
    }).replace("<main>", "<main><p>Planted Pro</p>"),
  },
  [`${S}/blog/post`]: {
    body: page({
      title: "Questions",
      description: null,
      lang: null,
      canonical: [`${S}/blog/post`, `${S}/blog/post-2`],
      head: `<script type="application/ld+json">{"@type": "Article", "headline": "x",}</script>`,
    }),
  },
  [`${S}/features`]: { body: page({ title: "Same title", canonical: `${S}/product` }) },
  [`${S}/old-page`]: { location: "/interim" },
  [`${S}/interim`]: { location: "/about" },
  [`${S}/gone`]: { status: 404, body: "<html><title>Not found</title></html>" },
  [`${S}/orphan`]: { body: page({ title: "An orphan", text: 60, description: `${words(40, "long")} and more.` }) },
  [`${S}/server-error`]: { status: 500, body: "<html><title>Error</title></html>" },
  [`${S}/old-offer`]: { body: page({ title: "Page not found", text: 20 }) },
  [`${S}/slow`]: () => {
    plantedClock.time += 2500;
    return { body: page({ title: "A slow page" }) };
  },
  [`${S}/heavy`]: { body: page({ title: "A heavy page", head: `<script>window.data = "${"a".repeat(1_100_000)}";</script>` }) },
  // The comparison page is four clicks from the home page.
  [`${S}/guides`]: { body: page({ title: "Guides", links: ["/guides/one"] }) },
  // Guide one opens with a preamble, has no question headings, names no sources, no author or date, and names the
  // comparison page's subject without linking to it. Guide two is a near-copy of it, last dated 2019, with
  // questions as headings and no FAQ markup, and an Article that leaves out its author.
  [`${S}/guides/one`]: {
    body: page({
      title: "Guide one",
      links: ["/guides/two"],
      body: `In this article we look at the steps. ${words(700, "step")} Planted compared with the rest is worth a read.<h2>Part one</h2><h2>Part two</h2><h2>Part three</h2><h2>Part four</h2>`,
    }),
  },
  [`${S}/guides/two`]: {
    body: page({
      title: "Guide two",
      links: ["/compare"],
      head: `<meta property="article:modified_time" content="2019-05-01T09:00:00Z">${ld({ "@type": "Article", headline: "Guide two", datePublished: "2019-05-01" })}`,
      body: `${words(700, "step")}<h2>What is it?</h2><h2>Who is it for?</h2><h2>How much is it?</h2>`,
    }),
  },
  [`${S}/compare`]: { body: page({ title: "Planted compared with the rest" }) },
  [`${S}/private`]: { body: page({ title: "Private", robots: "noindex, follow" }) },
  [`${S}/services`]: { body: page({ title: "Services", robots: "noindex" }) },
  [`${S}/app`]: {
    body: `<!doctype html><html lang="en"><head><title>App</title><meta name="description" content="App"></head><body><div id="root"></div><script src="/a.js"></script><script src="/b.js"></script></body></html>`,
  },
  [`${S}/contact`]: { body: page({ title: "Contact Planted", canonical: "https://staging.planted-old.test/contact" }) },
  [`${S}/faq`]: {
    body: page({
      title: "Questions",
      description: "Plans and answers.",
      body: `${words(200)} Can I cancel anytime? Yes, from your account.<h1>More questions</h1>`,
      head: ld({
        "@type": "FAQPage",
        mainEntity: [
          { "@type": "Question", name: "Can I cancel anytime?", acceptedAnswer: { "@type": "Answer", text: "Yes." } },
          { "@type": "Question", name: "Do you offer refunds?", acceptedAnswer: { "@type": "Answer", text: "Yes, within 30 days." } },
        ],
      }),
    }),
  },
  [`${S}/es/`]: { body: page({ title: "Inicio", lang: "es" }) },
  [`${S}/brochure.pdf`]: { type: "application/pdf", body: "%PDF" },
};

/** What must be found on the planted site: finding id → an address it must name (or "site"). */
const PLANTED_FAULTS: Record<string, string> = {
  "blocked-ai-search": "site",
  "blocked-ai-user": "site",
  "firewall-ai": "site",
  "http-not-redirected": "site",
  "broken-pages": `${S}/missing-link`,
  "redirect-chains": `${S}/old-page`,
  "links-to-redirects": `${S}/old-page`,
  "noindex-key-pages": `${S}/services`,
  "noindex-in-sitemap": `${S}/private`,
  "canonical-other-site": `${S}/contact`,
  "canonical-multiple": `${S}/blog/post`,
  "canonical-broken": `${S}/features`,
  "title-missing": `${S}/about`,
  "title-duplicate": `${S}/blog/post`,
  "description-missing": `${S}/blog/post`,
  "h1-missing": `${S}/about`,
  "needs-javascript": `${S}/app`,
  "thin-pages": `${S}/orphan`,
  "missing-price": `${S}/pricing`,
  "orphan-pages": `${S}/orphan`,
  "not-in-sitemap": `${S}/blog/post`,
  "sitemap-bad-urls": `${S}/gone`,
  "lang-missing": `${S}/blog/post`,
  hreflang: `${S}/`,
  "structured-data-invalid": `${S}/blog/post`,
  "structured-data-mismatch": `${S}/pricing`,
  "structured-data-incomplete": `${S}/about`,
  "server-errors": `${S}/server-error`,
  "soft-404-pages": `${S}/old-offer`,
  "slow-pages": `${S}/slow`,
  "heavy-pages": `${S}/heavy`,
  "robots-blocks-resources": "site",
  "broken-links-out": `${S}/`,
  "deep-key-pages": `${S}/compare`,
  "description-duplicate": `${S}/faq`,
  "description-long": `${S}/orphan`,
  "h1-multiple": `${S}/faq`,
  "images-no-alt": `${S}/`,
  "share-image-missing": `${S}/about`,
  "near-copies": `${S}/guides/two`,
  "article-undated": `${S}/guides/one`,
  "article-old": `${S}/guides/two`,
  "article-no-author": `${S}/guides/one`,
  "opening-preamble": `${S}/guides/one`,
  "headings-not-questions": `${S}/guides/one`,
  "compare-no-table": `${S}/compare`,
  "no-sources": `${S}/guides/one`,
  "unlinked-mentions": `${S}/guides/one`,
  "breadcrumbs-missing": `${S}/guides/one`,
  "faq-markup-missing": `${S}/guides/two`,
  "structured-data-recommended": `${S}/guides/two`,
};
const plantedClock = { time: 0, now: () => plantedClock.time, sleep: async (ms: number) => void (plantedClock.time += ms) };

describe("the audit finds every planted fault", async () => {
  const web = fakeWeb(PLANTED);
  const result = await runAudit(`${S}/`, { fetch: web, now: new Date("2026-12-02T10:00:00.000Z"), outgoing: 10, clock: plantedClock });
  const byId = new Map(result.findings.map((finding) => [finding.id, finding]));

  for (const [id, where] of Object.entries(PLANTED_FAULTS)) {
    test(id, () => {
      const finding = byId.get(id);
      assert.ok(finding, `${id} wasn't found; found: ${[...byId.keys()].join(", ")}`);
      if (where === "site") assert.equal(finding.scope, "site");
      else assert.ok(finding.pages.some((item) => item.url === where), `${id} doesn't name ${where}: ${JSON.stringify(finding.pages)}`);
    });
  }

  test("nothing beyond the planted faults", () => {
    const extra = result.findings.filter((finding) => !(finding.id in PLANTED_FAULTS)).map((finding) => finding.id);
    assert.deepEqual(extra, []);
  });

  test("details: the right crawlers, rules, prices and questions", () => {
    assert.match(byId.get("blocked-ai-search")!.pages.map((item) => item.detail).join(" "), /OAI-SearchBot .*the whole site, by "Disallow: \/".*PerplexityBot .*1 key page/s);
    assert.match(byId.get("firewall-ai")!.title, /Claude-SearchBot/);
    assert.doesNotMatch(byId.get("firewall-ai")!.title, /Googlebot/);
    const mismatches = byId.get("structured-data-mismatch")!.pages.map((item) => item.detail).join("\n");
    assert.match(mismatches, /price is 49 USD, but the page doesn't show that price/);
    assert.match(mismatches, /FAQ question "Do you offer refunds\?" isn't on the page/);
    assert.doesNotMatch(mismatches, /cancel anytime/);
    assert.match(byId.get("redirect-chains")!.pages[0].detail!, /\/old-page \(301\) → \/interim \(301\) → \/about/);
    assert.match(byId.get("broken-pages")!.pages.find((item) => item.url === `${S}/gone`)!.detail!, /status 404; in the sitemap/);
    const hreflang = byId.get("hreflang")!.pages.map((item) => item.detail).join("\n");
    assert.match(hreflang, /"english" isn't a language code/);
    assert.match(hreflang, /es → \/es\/ doesn't link back/);
  });

  test("training crawlers and a refused Googlebot are notes, not faults", () => {
    assert.ok(result.notes.some((note) => /Training crawlers kept out by robots\.txt.*GPTBot/.test(note)));
    assert.ok(result.notes.some((note) => /claimed to be Googlebot were refused/.test(note)));
    const gptbot = result.crawlers.find((crawler) => crawler.token === "GPTBot")!;
    assert.equal(gptbot.robots, "blocked");
    assert.equal(result.crawlers.find((crawler) => crawler.token === "Googlebot")!.robots, "allowed");
  });

  test("readiness per page, and a score that is an assessment", () => {
    const status = (path: string) => result.pages.find((item) => item.url === `${S}${path}`)!;
    assert.deepEqual(status("/services").labels, ["Blocked for AI search", "Not indexable (noindex)"]);
    assert.ok(status("/pricing").labels.includes("Missing price"));
    assert.ok(status("/pricing").labels.includes("Blocked for AI search"));
    assert.ok(status("/app").labels.includes("Needs JavaScript to show its content"));
    assert.equal(status("/es/").ready, false, "blocked for OAI-SearchBot like every page");
    assert.ok(result.score >= 0 && result.score < 40, `score ${result.score}`);
    const markdown = auditMarkdown(result, "audit/2026-12-02.json");
    assert.match(markdown, /## Readiness: \d+\/100/);
    assert.match(markdown, /It is not a prediction of rankings\./);
    assert.match(markdown, /\| OAI-SearchBot \| ChatGPT search \| blocked \(Disallow: \/\) \| got the page \|/);
    assert.match(markdown, /### 1\. robots\.txt keeps AI search crawlers out/);
  });

  test("robots.txt's lines on AI use are reported, not counted as faults", () => {
    assert.deepEqual(result.robots.aiUse, ["Content-Signal: search=yes, ai-train=no"]);
    assert.ok(auditMarkdown(result, "audit/x.json").includes("robots.txt says how AI may use the content (a signal, which crawlers may or may not honour): `Content-Signal: search=yes, ai-train=no`."));
    assert.deepEqual(aiUseLines("User-agent: *\ncontent-usage: train-ai=n # the draft\nDisallow:"), ["content-usage: train-ai=n"]);
  });

  test("only the site's own pages are fetched, and files aren't parsed as pages", () => {
    // Off the site, only the sample of outgoing links asked for is checked, and none becomes a page.
    assert.deepEqual(
      web.requests.filter((url) => !url.startsWith(S) && !url.startsWith("http://planted.test")),
      ["https://gone.elsewhere.test/study"],
    );
    assert.ok(!result.pages.some((item) => item.url.startsWith("https://gone.elsewhere.test")));
    assert.ok(!web.requests.includes(`${S}/cart`));
    const pdf = result.pages.find((item) => item.url === `${S}/brochure.pdf`);
    assert.equal(pdf, undefined, "file links aren't crawled");
  });
});

describe("site-wide faults", () => {
  test("addresses that don't exist answer with a page, or go to the home page", async () => {
    const C = "https://catch.test";
    const base = {
      [`${C}/`]: { body: page({ title: "Catch-all", head: ORG }) },
      [`${C}/robots.txt`]: { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${C}/sitemap.xml\n` },
      [`${C}/sitemap.xml`]: { type: "application/xml", body: `<urlset><url><loc>${C}/</loc></url></urlset>` },
      "http://catch.test/": { location: `${C}/` },
    };
    const toHome = await runAudit(`${C}/`, { fetch: fakeWeb({ ...base, "*": { location: `${C}/` } }) });
    const finding = toHome.findings.find((item) => item.id === "soft-404-site")!;
    assert.equal(finding.title, "Addresses that don't exist redirect to the home page.");
    assert.equal(finding.scope, "site");
    assert.match(finding.pages[0].url, /^https:\/\/catch\.test\/answerkit-check-[a-z0-9]+$/);
    const page200 = await runAudit(`${C}/`, { fetch: fakeWeb({ ...base, "*": { body: page({ title: "Oops", text: 20 }) } }) });
    assert.equal(page200.findings.find((item) => item.id === "soft-404-site")!.title, "Addresses that don't exist answer with a page (status 200), not 404.");
  });

  test("no robots.txt and no sitemap", async () => {
    const result = await runAudit("https://bare.test/", { fetch: fakeWeb({ "https://bare.test/": { body: page({ title: "Bare", head: ORG }) } }) });
    assert.deepEqual(
      result.findings.map((finding) => finding.id),
      ["sitemap-missing", "robots-missing"],
    );
    assert.match(result.findings[1].fix, /User-agent: \*\nAllow: \/\n\nSitemap: https:\/\/bare\.test\/sitemap\.xml/);
    assert.equal(result.crawlers.find((crawler) => crawler.token === "OAI-SearchBot")!.robots, "no rules");
  });

  test("a robots.txt that fails, one that is a web page, a sitemap robots.txt doesn't name", async () => {
    const failing = await runAudit("https://fail.test/", {
      fetch: fakeWeb({ "https://fail.test/": { body: page({ head: ORG }) }, "https://fail.test/robots.txt": { status: 503 }, "https://fail.test/sitemap.xml": { type: "application/xml", body: "<urlset><url><loc>https://fail.test/</loc></url></urlset>" } }),
    });
    assert.equal(failing.findings[0].id, "robots-error");
    assert.equal(failing.findings[0].severity, "critical");
    const html = await runAudit("https://spa.test/", {
      fetch: fakeWeb({
        "https://spa.test/": { body: page({ head: ORG }) },
        "https://spa.test/robots.txt": { body: page({}) },
        "https://spa.test/sitemap.xml": { body: page({}) },
      }),
    });
    assert.deepEqual(
      html.findings.map((finding) => finding.id),
      ["sitemap-missing", "robots-html"],
    );
    const undeclared = await runAudit("https://quiet.test/", {
      fetch: fakeWeb({
        "https://quiet.test/": { body: page({ head: ORG }) },
        "https://quiet.test/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow:\n" },
        "https://quiet.test/sitemap.xml": { type: "application/xml", body: "<urlset><url><loc>https://quiet.test/</loc></url></urlset>" },
      }),
    });
    assert.deepEqual(
      undeclared.findings.map((finding) => finding.id),
      ["sitemap-undeclared"],
    );
  });

  test("search engines kept out, and no structured data on the home page", async () => {
    const result = await runAudit("https://hidden.test/", {
      fetch: fakeWeb({
        "https://hidden.test/": { body: page({}) },
        "https://hidden.test/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /\nSitemap: https://hidden.test/sitemap.xml\n" },
        "https://hidden.test/sitemap.xml": { type: "application/xml", body: "<urlset><url><loc>https://hidden.test/</loc></url></urlset>" },
      }),
    });
    const ids = result.findings.map((finding) => finding.id);
    assert.deepEqual(ids.slice(0, 2), ["blocked-search-engines", "blocked-ai-search"]);
    assert.ok(ids.includes("blocked-ai-user"));
    assert.ok(ids.includes("structured-data-none"));
    assert.ok(result.score <= 25, `score ${result.score}`);
  });
});

describe("pages the kit published", () => {
  test("each is fetched, even past the page limit, and checked live, open to search engines and found from the site", async () => {
    const P = "https://pub.test";
    const web = fakeWeb({
      [`${P}/`]: { body: page({ title: "Published shop", canonical: `${P}/`, head: ORG, links: ["/about", "/blog"] }) },
      [`${P}/robots.txt`]: { type: "text/plain", body: `User-agent: *\nAllow: /\n\nSitemap: ${P}/sitemap.xml\n` },
      [`${P}/sitemap.xml`]: { type: "application/xml", body: `<urlset>${["/", "/about", "/blog", "/blog/live"].map((path) => `<url><loc>${P}${path}</loc></url>`).join("")}</urlset>` },
      [`${P}/about`]: { body: page({ title: "About the shop", canonical: `${P}/about`, links: ["/"] }) },
      [`${P}/blog`]: { body: page({ title: "The shop's blog", canonical: `${P}/blog`, links: ["/", "/blog/live"] }) },
      [`${P}/blog/live`]: { body: page({ title: "A live piece", canonical: `${P}/blog/live`, links: ["/blog"] }) },
      [`${P}/blog/noindexed`]: { body: page({ title: "A piece left noindex", robots: "noindex" }) },
      [`${P}/blog/moved`]: { body: page({ title: "A piece pointing elsewhere", canonical: `${P}/blog/live` }) },
      [`${P}/blog/orphan`]: { body: page({ title: "A piece nothing links to", canonical: `${P}/blog/orphan` }) },
      "http://pub.test/": { location: `${P}/` },
    });
    const published = ["/blog/live", "/blog/draft", "/blog/noindexed", "/blog/moved", "/blog/orphan"].map((path) => P + path);
    const result = await runAudit(`${P}/`, { fetch: web, maxPages: 2, published });
    for (const url of published) assert.ok(web.requests.includes(url), `${url} wasn't fetched`);
    const byId = new Map(result.findings.map((finding) => [finding.id, finding]));
    assert.deepEqual(
      byId.get("published-hidden")?.pages.map((item) => [item.url.slice(P.length), item.detail]).sort(),
      [
        ["/blog/draft", "status 404"],
        ["/blog/moved", "its canonical points to /blog/live"],
        ["/blog/noindexed", "it says noindex"],
      ],
    );
    // Past the page limit, not every link on the site was read: only what the sitemap shows is said.
    assert.deepEqual(byId.get("published-unlinked")?.pages.map((item) => [item.url.slice(P.length), item.detail]), [["/blog/orphan", "it isn't in the sitemap"]]);
    assert.ok(!byId.has("orphan-pages"), "nor are pages called orphans when the crawl stopped at its limit");
    assert.equal(byId.get("published-hidden")!.severity, "high");
    const order = result.order!.items.map((item) => item.finding);
    assert.ok(order.indexOf("published-hidden") < order.indexOf("published-unlinked"), "a piece no one can see comes before one that is hard to find");

    // The whole site read: the piece nothing links to is named for both.
    const whole = await runAudit(`${P}/`, { fetch: web, published });
    assert.deepEqual(whole.findings.find((finding) => finding.id === "published-unlinked")?.pages.map((item) => [item.url.slice(P.length), item.detail]), [["/blog/orphan", "no page on the site links to it; it isn't in the sitemap"]]);
  });
});

describe("no false alarms", () => {
  test("a well-built site gets no findings and 100", async () => {
    const C = "https://clean.test";
    const result = await runAudit(`${C}/`, {
      fetch: fakeWeb({
        [`${C}/`]: { body: page({ title: "Clean bookkeeping for shops", canonical: `${C}/`, head: ORG, links: ["/pricing", "/about", "/contact", "#top", "mailto:hi@clean.test", "https://elsewhere.test/"] }) },
        [`${C}/robots.txt`]: { type: "text/plain", body: `User-agent: *\nAllow: /\nDisallow: /admin\n\nSitemap: ${C}/sitemap.xml\n` },
        [`${C}/sitemap.xml`]: { type: "application/xml", body: `<urlset>${["/", "/pricing", "/about", "/contact"].map((path) => `<url><loc>${C}${path}</loc></url>`).join("")}</urlset>` },
        [`${C}/pricing`]: {
          body: page({
            title: "Pricing: plans from $1,299.00 a year",
            canonical: `${C}/pricing`,
            body: `${words(150)} Starter costs $1,299.00 a year, billed annually.`,
            head: ld({ "@type": "Product", name: "Starter", offers: { "@type": "Offer", price: "1299.00", priceCurrency: "USD" } }),
            links: ["/"],
          }).replace("<main>", "<main><h2>Starter</h2>"),
        },
        [`${C}/about`]: { body: page({ title: "About Clean", canonical: `${C}/about`, links: ["/"] }) },
        // A contact page may be short.
        [`${C}/contact`]: { body: page({ title: "Contact Clean", canonical: `${C}/contact`, text: 30 }) },
        "http://clean.test/": { location: `${C}/` },
      }),
    });
    assert.deepEqual(result.findings, []);
    assert.equal(result.score, 100);
    assert.ok(result.pages.every((item) => item.ready));
    assert.deepEqual(result.notes, []);
  });

  test("a local copy: canonicals naming the live domain aren't a fault", async () => {
    const result = await runAudit("http://localhost:3000/", {
      fetch: fakeWeb({
        "http://localhost:3000/": { body: page({ title: "Local", canonical: "https://live.test/", head: ORG }) },
        "http://localhost:3000/robots.txt": { type: "text/plain", body: "User-agent: *\nAllow: /\nSitemap: http://localhost:3000/sitemap.xml\n" },
        "http://localhost:3000/sitemap.xml": { type: "application/xml", body: "<urlset><url><loc>http://localhost:3000/</loc></url></urlset>" },
      }),
    });
    assert.equal(result.local, true);
    assert.deepEqual(result.findings, []);
  });

  test("a long description several pages share is one fix, not two", async () => {
    const D = "https://same.test";
    const long = words(40, "shared");
    const result = await runAudit(`${D}/`, {
      fetch: fakeWeb({
        [`${D}/`]: { body: page({ title: "Same home", head: ORG, description: long, links: ["/a", "/b"] }) },
        [`${D}/a`]: { body: page({ title: "Page A", description: long, links: ["/"] }) },
        [`${D}/b`]: { body: page({ title: "Page B", description: `${words(40, "own")} too.`, links: ["/"] }) },
        [`${D}/robots.txt`]: { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${D}/sitemap.xml\n` },
        [`${D}/sitemap.xml`]: { type: "application/xml", body: `<urlset>${["/", "/a", "/b"].map((path) => `<url><loc>${D}${path}</loc></url>`).join("")}</urlset>` },
        "http://same.test/": { location: `${D}/` },
      }),
    });
    const shared = result.findings.find((item) => item.id === "description-duplicate")!;
    assert.deepEqual(shared.pages.map((item) => item.detail), [`${long.length} characters, the same as 1 other page`, `${long.length} characters, the same as 1 other page`]);
    assert.deepEqual(result.findings.find((item) => item.id === "description-long")!.pages.map((item) => item.url), [`${D}/b`]);
  });

  test("the address typed redirects to the site's own (shop.test to www.shop.test)", async () => {
    const W = "https://www.shop.test";
    const result = await runAudit("shop.test", {
      fetch: fakeWeb({
        "https://shop.test/": { status: 308, location: `${W}/` },
        "http://shop.test/": { location: `${W}/` },
        "http://www.shop.test/": { location: `${W}/` },
        [`${W}/`]: { body: page({ title: "Shop analytics", canonical: `${W}/`, head: ORG, links: ["/", "/about"] }) },
        [`${W}/about`]: { body: page({ title: "About the shop", canonical: `${W}/about`, links: ["/"] }) },
        [`${W}/robots.txt`]: { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${W}/sitemap.xml\n` },
        [`${W}/sitemap.xml`]: { type: "application/xml", body: `<urlset><url><loc>${W}/</loc></url><url><loc>${W}/about</loc></url></urlset>` },
      }),
    });
    // The sitemap and the links name the final address: nothing redirects.
    assert.deepEqual(result.findings, []);
    assert.ok(result.pages.every((item) => item.ready && !item.labels.some((label) => /redirect/i.test(label))));
  });
});

describe("robots.txt rules (RFC 9309)", () => {
  const robots = parseRobots(
    ["User-agent: *", "Disallow: /private", "Allow: /private/open", "Disallow: /*.pdf$", "", "User-agent: GPTBot", "User-agent: ClaudeBot", "Disallow: /", "# a comment", "Sitemap: https://x.test/s.xml"].join("\n"),
  );
  test("the most specific group, the longest rule, allow on a tie, wildcards", () => {
    assert.equal(isAllowed(robots, "Googlebot", "/"), true);
    assert.equal(isAllowed(robots, "Googlebot", "/private/x"), false);
    assert.equal(isAllowed(robots, "Googlebot", "/private/open/page"), true);
    assert.equal(isAllowed(robots, "Googlebot", "/files/a.pdf"), false);
    assert.equal(isAllowed(robots, "Googlebot", "/files/a.pdf?x=1"), true);
    assert.equal(isAllowed(robots, "gptbot", "/"), false, "names match without regard to case");
    assert.equal(isAllowed(robots, "ClaudeBot", "/robots.txt"), true);
    assert.deepEqual(robots.sitemaps, ["https://x.test/s.xml"]);
    const tie = parseRobots("User-agent: *\nDisallow: /a\nAllow: /a\n");
    assert.equal(isAllowed(tie, "Bingbot", "/a"), true);
    assert.equal(decidingRule(robots, "Googlebot", "/public"), null);
    assert.equal(isAllowed(parseRobots("User-agent: *\nDisallow:\n"), "Googlebot", "/x"), true);
  });
});

describe("reading pages", () => {
  test("noindex from the meta tag or the header, scoped headers respected", () => {
    const facts = readPage('<html><head><meta name="robots" content="index"><meta name="googlebot" content="NOINDEX"></head><body></body></html>', "https://x.test/");
    assert.equal(noindexOf(facts, undefined), true);
    const plain = readPage("<html><head></head><body></body></html>", "https://x.test/");
    assert.equal(noindexOf(plain, "noindex, nofollow"), true);
    assert.equal(noindexOf(plain, "otherbot: noindex"), false);
    assert.equal(noindexOf(plain, "googlebot: noindex"), true);
    assert.equal(noindexOf(plain, "max-snippet: 50"), false);
  });

  test("what else a page says: images, share picture, files, headings, dates, author, prices, opening", () => {
    const html = `<!doctype html><html><head><title>Guide</title><meta property="og:image" content="/share.png"><meta name="author" content="Dana Reyes">
      <meta property="article:modified_time" content="2025-03-04T10:00:00Z"><link rel="stylesheet" href="/css/site.css"><script src="https://cdn.other.test/x.js"></script><script src="/js/app.js?v=2"></script>
      ${ld({ "@type": "Article", headline: "Guide", datePublished: "2024-01-15" })}</head>
      <body><main><h1>Guide</h1><p>Plans start at $29 a month, or 1,299 EUR a year.</p><h2>What does it cost?</h2><h3>Next steps</h3>
      <img src="/a.png" alt="A chart"><img src="/b.png" alt=""><img src="/c.png"><img src="/pixel.gif" width="1" height="1"><table><tr><td>1</td></tr></table></main></body></html>`;
    const facts = readPage(html, "https://x.test/guide");
    assert.deepEqual(facts.images, { count: 3, noAlt: 1, examples: ["https://x.test/c.png"] });
    assert.equal(facts.shareImage, "https://x.test/share.png");
    // The site's own scripts, then its stylesheets; another host's files aren't for this robots.txt.
    assert.deepEqual(facts.resources, ["/js/app.js?v=2", "/css/site.css"]);
    assert.deepEqual(facts.headings, [{ level: 2, text: "What does it cost?" }, { level: 3, text: "Next steps" }]);
    assert.equal(facts.tables, 1);
    assert.deepEqual(facts.dates, { published: "2024-01-15", modified: "2025-03-04" });
    assert.equal(facts.author, "Dana Reyes");
    assert.deepEqual(facts.prices, ["$29", "1,299 EUR"]);
    assert.match(facts.opening!, /^Plans start at \$29 a month/);
    assert.equal(facts.version, 2);
  });

  test("near-copies have close similarity hashes, other pages don't", () => {
    // Words drawn at random from a vocabulary of 300: the same seed, the same text.
    const vocabulary = Array.from({ length: 300 }, (_, index) => `w${index.toString(36)}x`);
    const text = (seed: number) => {
      let state = seed;
      return Array.from({ length: 600 }, () => vocabulary[(state = (state * 1103515245 + 12345) % 2147483648) % 300]);
    };
    const read = (list: string[]) => readPage(`<html><body><main><p>${list.join(" ")}</p></main></body></html>`, "https://x.test/");
    const one = read(text(7));
    const copy = read(text(7).map((word, index) => (index % 100 === 7 ? "changed" : word)));
    const other = read(text(99));
    // One word in a hundred changed: a few bits apart. Different text: about half of the 64.
    assert.equal(simhashDistance(one.simhash!, copy.simhash!), 5);
    assert.equal(simhashDistance(one.simhash!, other.simhash!), 34);
    assert.equal(readPage("<html><body><p>too short</p></body></html>", "https://x.test/d").simhash, "");
  });

  test("links resolve against <base>, skip mail and scripts", () => {
    const facts = readPage('<html><head><base href="https://x.test/docs/"></head><body><a href="intro">a</a><a href="mailto:a@b.c">m</a><a href="javascript:void(0)">j</a><a href="#x">f</a></body></html>', "https://x.test/");
    assert.deepEqual(facts.links, ["https://x.test/docs/intro"]);
  });

  test("prices in the usual formats", () => {
    assert.ok(showsPrice("only $49 a month", 49));
    assert.ok(showsPrice("only $49.00 a month", "49"));
    assert.ok(showsPrice("€1.299,00 per year", 1299));
    assert.ok(showsPrice("aed 1 299", 1299));
    assert.ok(showsPrice("it's free", 0));
    assert.ok(!showsPrice("$149 a month", 49));
    assert.ok(!showsPrice("$49.50", 49));
  });

  test("addresses to audit", () => {
    assert.deepEqual(auditTarget("example.com"), { url: "https://example.com/", local: false });
    assert.deepEqual(auditTarget("localhost:3000"), { url: "http://localhost:3000/", local: true });
    assert.throws(() => auditTarget("ftp://example.com"), /Only http and https/);
  });
});

describe("Search Console in the audit", () => {
  test("pages not indexed, losing clicks, and searches shown but not clicked", async () => {
    const requests: { url: string; body: Record<string, unknown> }[] = [];
    const search = await searchAudit("sc-domain:shop.test", ["https://shop.test/", "https://shop.test/pricing"], {
      now: new Date("2026-12-02T10:00:00.000Z"),
      post: async (url, body) => {
        const request = body as Record<string, unknown>;
        requests.push({ url, body: request });
        if (url.includes("urlInspection")) {
          return request.inspectionUrl === "https://shop.test/"
            ? { inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed", googleCanonical: "https://shop.test/" } } }
            : { inspectionResult: { indexStatusResult: { verdict: "NEUTRAL", coverageState: "Discovered - currently not indexed" } } };
        }
        const dimension = (request.dimensions as string[])[0];
        if (dimension === "query") return { rows: [{ keys: ["shop analytics"], clicks: 1, impressions: 400, ctr: 0.0025, position: 6 }, { keys: ["rare"], clicks: 0, impressions: 20, ctr: 0, position: 3 }] };
        return request.startDate === "2026-11-02"
          ? { rows: [{ keys: ["https://shop.test/blog"], clicks: 5 }] }
          : { rows: [{ keys: ["https://shop.test/blog"], clicks: 40 }, { keys: ["https://shop.test/steady"], clicks: 12 }] };
      },
    });
    assert.deepEqual(search.current, { start: "2026-11-02", end: "2026-11-29" });
    assert.deepEqual(search.previous, { start: "2026-10-05", end: "2026-11-01" });
    const findings = searchFindings(search);
    assert.deepEqual(
      findings.map((finding) => finding.id),
      ["not-indexed", "losing-clicks", "shown-not-clicked"],
    );
    assert.equal(findings[0].pages[0].detail, "Discovered - currently not indexed");
    assert.equal(findings[1].pages[0].detail, "40 → 5 clicks");
    assert.equal(findings[2].pages.length, 1);
    assert.equal(requests.filter((request) => request.url.includes("urlInspection")).length, 2);
  });

  test("two pages competing for one search; the brand's own name with the home page is left out", async () => {
    const search = await searchAudit("sc-domain:shop.test", [], {
      now: new Date("2026-12-02T10:00:00.000Z"),
      post: async (url, body) => {
        if (url.includes("urlInspection")) return { inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed" } } };
        const dimensions = ((body as { dimensions: string[] }).dimensions ?? []).join(",");
        if (dimensions !== "page,query") return { rows: [] };
        return {
          rows: [
            { keys: ["https://shop.test/guide", "shop analytics tools"], clicks: 10, impressions: 300, position: 7.2 },
            { keys: ["https://shop.test/tools", "shop analytics tools"], clicks: 6, impressions: 250, position: 9.8 },
            { keys: ["https://shop.test/other", "shop analytics tools"], clicks: 0, impressions: 10, position: 40 },
            { keys: ["https://shop.test/", "shop"], clicks: 50, impressions: 900, position: 1.2 },
            { keys: ["https://shop.test/about", "shop"], clicks: 5, impressions: 300, position: 2 },
          ],
        };
      },
    });
    assert.deepEqual(search.competing, [
      {
        query: "shop analytics tools",
        pages: [
          { url: "https://shop.test/guide", clicks: 10, impressions: 300, position: 7.2 },
          { url: "https://shop.test/tools", clicks: 6, impressions: 250, position: 9.8 },
        ],
      },
    ]);
    const finding = searchFindings(search).find((item) => item.id === "competing-pages")!;
    assert.deepEqual(finding.pages, [
      { url: "https://shop.test/guide", detail: '"shop analytics tools" at position 7.2, against /tools (position 9.8)' },
      { url: "https://shop.test/tools", detail: '"shop analytics tools" at position 9.8, against /guide (position 7.2)' },
    ]);
  });
});

describe("speed for real visitors (Chrome UX Report)", () => {
  const KEY = "test-key-123";
  const metrics = (lcp: number, inp: number, cls: string) => ({
    record: { metrics: { largest_contentful_paint: { percentiles: { p75: lcp } }, interaction_to_next_paint: { percentiles: { p75: inp } }, cumulative_layout_shift: { percentiles: { p75: cls } } } },
  });
  const post: SpeedPost = async (_url, body) => {
    const target = body as { origin?: string; url?: string };
    if (target.origin) return { status: 200, json: metrics(3000, 150, "0.05") };
    if (target.url === "https://shop.test/pricing") return { status: 200, json: metrics(2100, 620, "0.02") };
    if (target.url === "https://shop.test/") return { status: 200, json: metrics(1800, 120, "0.01") };
    return { status: 404, json: { error: { code: 404, message: "chrome ux report data not found" } } };
  };

  test("the site and its pages, rated as Google rates them; pages with too few visits are said to be", async () => {
    const speed = await speedAudit("https://shop.test/", ["https://shop.test/", "https://shop.test/pricing", "https://shop.test/blog", "https://shop.test/"], { key: KEY, post });
    assert.equal(speed.origin?.rating, "needs improvement");
    assert.deepEqual(speed.pages.map((page) => [page.url, page.rating]), [["https://shop.test/", "good"], ["https://shop.test/pricing", "poor"]]);
    assert.equal(speed.asked, 3);
    const [finding] = speedFindings(speed, "https://shop.test/");
    assert.equal(finding.severity, "medium");
    assert.deepEqual(finding.pages, [
      { url: "https://shop.test/", detail: "the whole site: LCP 3.0 s (needs improvement), INP 150 ms, CLS 0.05" },
      { url: "https://shop.test/pricing", detail: "LCP 2.1 s, INP 620 ms (poor), CLS 0.02" },
    ]);
  });

  test("an error never repeats the key", async () => {
    let sent = "";
    const refused: SpeedPost = async (url) => {
      sent = url;
      return { status: 403, json: null };
    };
    await assert.rejects(speedAudit("https://shop.test/", [], { key: KEY, post: refused }), (error: Error) => !error.message.includes(KEY) && /CRUX_API_KEY/.test(error.message));
    assert.ok(sent.endsWith(`key=${KEY}`));
  });

  test("in the audit: a section of its own, the fix in the list; without a key, nothing is asked", async () => {
    const H = "https://speedy.test";
    const web = () =>
      fakeWeb({
        [`${H}/`]: { body: page({ title: "Speedy home", head: ORG, links: ["/pricing"] }) },
        [`${H}/pricing`]: { body: page({ title: "Speedy pricing", body: `${words(150, "plans")} From $29 a month.`, links: ["/"] }) },
        [`${H}/robots.txt`]: { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${H}/sitemap.xml\n` },
        [`${H}/sitemap.xml`]: { type: "application/xml", body: `<urlset><url><loc>${H}/</loc></url><url><loc>${H}/pricing</loc></url></urlset>` },
        "http://speedy.test/": { location: `${H}/` },
      });
    const asked: string[] = [];
    const speedPost: SpeedPost = async (_url, body) => {
      const target = body as { origin?: string; url?: string };
      asked.push(target.origin ?? target.url ?? "");
      return target.origin ? { status: 200, json: metrics(4600, 150, "0.05") } : { status: 404, json: null };
    };
    const result = await runAudit(`${H}/`, { fetch: web(), cruxKey: KEY, speedPost });
    assert.deepEqual(asked, [H, `${H}/`, `${H}/pricing`]);
    assert.equal(result.speed?.origin?.rating, "poor");
    assert.equal(result.findings.find((item) => item.id === "slow-for-visitors")?.severity, "medium");
    const markdown = auditMarkdown(result, "audit/x.json");
    assert.ok(markdown.includes("## Speed for real visitors"));
    assert.ok(markdown.includes("| The whole site | 4.6 s | 150 ms | 0.05 | poor |"));
    assert.ok(markdown.includes("2 of the 2 pages asked about have too few visits for data."));
    const without = await runAudit(`${H}/`, { fetch: web(), speedPost });
    assert.equal(without.speed, null);
    assert.equal(asked.length, 3);
  });
});

describe("the site against the fact base", () => {
  const P = "https://priced.test";
  const site = (price: string) =>
    fakeWeb({
      [`${P}/`]: { body: page({ title: "Priced home", head: ORG, links: ["/pricing"] }) },
      [`${P}/pricing`]: { body: page({ title: "Plans and prices", body: `${words(150, "plans")} Pro costs ${price} a month, billed monthly.`, links: ["/"] }) },
      [`${P}/robots.txt`]: { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${P}/sitemap.xml\n` },
      [`${P}/sitemap.xml`]: { type: "application/xml", body: `<urlset><url><loc>${P}/</loc></url><url><loc>${P}/pricing</loc></url></urlset>` },
      "http://priced.test/": { location: `${P}/` },
    });
  const facts = [
    { text: "Pro costs $29 a month. [source: https://priced.test/pricing]", status: "sourced" },
    { text: "Team costs $79 a month.", status: "sourced" },
    { text: "Enterprise costs $999 a month.", status: "to-confirm" },
  ];

  test("prices on file are the sourced facts' prices", () => {
    assert.deepEqual(factPrices(facts), ["$29", "$79"]);
  });

  test("a pricing page that shows none of the prices on file", async () => {
    const result = await runAudit(`${P}/`, { fetch: site("$39"), factPrices: factPrices(facts) });
    const finding = result.findings.find((item) => item.id === "price-differs")!;
    assert.deepEqual(finding.pages, [{ url: `${P}/pricing`, detail: "the page says $39; facts.md says $29, $79" }]);
    // The same price written another way agrees.
    const agreeing = await runAudit(`${P}/`, { fetch: site("$29.00"), factPrices: factPrices(facts) });
    assert.equal(agreeing.findings.find((item) => item.id === "price-differs"), undefined);
    // With no prices on file there is nothing to compare.
    const unknown = await runAudit(`${P}/`, { fetch: site("$39") });
    assert.equal(unknown.findings.find((item) => item.id === "price-differs"), undefined);
  });
});

export type { AuditResult };
