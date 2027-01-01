import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { choosePages,
  withoutCopies, classify, htmlLanguages, learnSite, mainHeadings, mainText, pageLinks, sitemapUrls, type Fetcher } from "../src/site.ts";

const page = (title: string, body: string, lang = "en") =>
  `<!doctype html><html lang="${lang}"><head><title>${title}</title><meta name="description" content="${title} description"></head>` +
  `<body><nav><a href="/">Home</a> <a href="/login">Log in</a></nav><main>${body}</main><footer>Copyright Acme. <a href="/privacy">Privacy</a></footer></body></html>`;

/** A small fake site: a home page, robots.txt, a sitemap index, and pages. */
const SITE: Record<string, string> = {
  "https://acme.test/": page(
    "Acme Bookkeeping",
    `<h1>Bookkeeping for online shops</h1><p>We keep your books.</p>
     <a href="/about-us">About</a> <a href="/pricing">Pricing</a> <a href="https://other.test/">Partner</a>
     <a href="/services/bookkeeping">Bookkeeping</a> <a href="mailto:hi@acme.test">Email</a> <a href="/brochure.pdf">PDF</a>`,
  ).replace("<head>", '<head><link rel="alternate" hreflang="ar" href="https://acme.test/ar/">'),
  "https://acme.test/robots.txt": "User-agent: *\nAllow: /\nSitemap: https://acme.test/sitemap-index.xml\n",
  "https://acme.test/sitemap-index.xml":
    '<?xml version="1.0"?><sitemapindex><sitemap><loc>https://acme.test/sitemap-pages.xml</loc></sitemap></sitemapindex>',
  "https://acme.test/sitemap-pages.xml":
    "<urlset>" +
    ["/", "/pricing", "/faq", "/customers", "/blog/how-to-close-your-books", "/terms", "/ar/pricing", "/careers", "/services/payroll"]
      .map((path) => `<url><loc>https://acme.test${path}</loc></url>`)
      .join("") +
    "</urlset>",
  "https://acme.test/about-us": page("About Acme", "<h2>Our story</h2><p>Founded in 2019 in Dubai.</p>"),
  "https://acme.test/pricing": page("Pricing", "<p>Starter: AED 499 a month.</p><ul><li>Monthly books</li><li>VAT returns</li></ul>"),
  "https://acme.test/faq": page("FAQ", "<p>Do you file VAT? Yes.</p>"),
  "https://acme.test/customers": page("Customers", "<p>120 shops trust us.</p>"),
  "https://acme.test/services/bookkeeping": page("Bookkeeping", "<p>Monthly bookkeeping.</p>"),
  "https://acme.test/services/payroll": page("Payroll", "<p>Payroll for small teams.</p>"),
  "https://acme.test/blog/how-to-close-your-books": page("How to close your books", "<p>Step one.</p>"),
};

function fakeFetcher(site: Record<string, string>, requested: string[] = []): Fetcher {
  return async (url) => {
    requested.push(url);
    const body = site[url];
    if (body === undefined) throw new Error("The site answered 404");
    return { url, html: body };
  };
}

describe("reading pages", () => {
  test("links stay on the site and drop fragments, mail and other hosts", () => {
    const links = pageLinks(
      '<a href="/a#top">A</a><a href="https://www.acme.test/b">B</a><a href="https://shop.acme.test/c">C</a><a href="https://other.test/">X</a><a href="mailto:x@acme.test">M</a><a href="#only">F</a>',
      "https://acme.test/",
      new URL("https://acme.test/"),
    );
    assert.deepEqual(links, ["https://acme.test/a", "https://www.acme.test/b", "https://shop.acme.test/c"]);
  });

  test("sitemaps: pages and nested sitemaps", () => {
    assert.deepEqual(sitemapUrls("<urlset><url><loc> https://a.test/x?y=1&amp;z=2 </loc></url></urlset>").pages, ["https://a.test/x?y=1&z=2"]);
    assert.deepEqual(sitemapUrls("<sitemapindex><sitemap><loc>https://a.test/s.xml</loc></sitemap></sitemapindex>").sitemaps, ["https://a.test/s.xml"]);
  });

  test("languages from the html tag and hreflang links", () => {
    assert.deepEqual(htmlLanguages('<html lang="en-GB"><link rel="alternate" hreflang="ar-AE"><link hreflang="x-default">'), {
      lang: "en",
      alternates: ["ar"],
    });
    assert.deepEqual(htmlLanguages("<html>"), { lang: null, alternates: [] });
  });

  test("main text leaves out navigation and footers and keeps list items", () => {
    const text = mainText(SITE["https://acme.test/pricing"]);
    assert.match(text, /Starter: AED 499 a month\./);
    assert.match(text, /- Monthly books/);
    assert.doesNotMatch(text, /Log in|Copyright|Privacy/);
    const noMain = mainText("<body><header>Menu</header><p>Hello &amp; welcome</p><footer>Foot</footer></body>");
    assert.equal(noMain, "Hello & welcome");
  });

  test("headings come from the main content; script attributes don't leak into text", () => {
    assert.deepEqual(mainHeadings(page("T", "<h2>Plans</h2>").replace("<nav>", "<nav><h3>Menu</h3>")), ["Plans"]);
    assert.equal(mainText(`<main><div x-data="{ load() { fetch(u).then(r => r.json()) } }">Price</div></main>`), "Price");
  });

  test("page kinds from the address", () => {
    const languages = { main: "en", others: ["ar"] };
    assert.equal(classify("https://acme.test/"), "home");
    assert.equal(classify("https://acme.test/en/", languages), "home");
    assert.equal(classify("https://acme.test/ar/pricing", languages), "pricing");
    // A two-letter folder is only a language when the site declares that language.
    assert.equal(classify("https://acme.test/it/", languages), "other");
    assert.equal(classify("https://acme.test/it/services", languages), "offer");
    assert.equal(classify("https://acme.test/about-us"), "about");
    assert.equal(classify("https://acme.test/plans"), "pricing");
    assert.equal(classify("https://acme.test/case-studies/x"), "proof");
    assert.equal(classify("https://acme.test/random"), "other");
    assert.equal(classify("https://acme.test/vs-globex"), "compare");
    assert.equal(classify("https://acme.test/blog/things-i-hate-about-x"), "blog");
    assert.equal(classify("https://acme.test/ad-cost-calculator"), "other");
  });

  test("choosing pages: one of each kind first, nothing legal, no other languages", () => {
    const chosen = choosePages(
      [
        "https://acme.test/pricing",
        "https://acme.test/ar/pricing",
        "https://acme.test/terms",
        "https://acme.test/about",
        "https://acme.test/services/a",
        "https://acme.test/services/b",
        "https://acme.test/blog/a/b/c",
        "https://acme.test/search?q=x",
      ],
      4,
      { main: "en", others: ["ar"] },
    );
    assert.deepEqual(chosen.slice(0, 3).sort(), ["https://acme.test/about", "https://acme.test/pricing", "https://acme.test/services/a"].sort());
    assert.equal(chosen.length, 4);
    assert.ok(!chosen.some((url) => /terms|search|\/ar\//.test(url)));
  });
});

describe("learnSite", () => {
  test("reads the home page, the sitemap and the key pages", async () => {
    const requested: string[] = [];
    const result = await learnSite("acme.test", { fetcher: fakeFetcher(SITE, requested), now: new Date("2026-12-01T10:00:00Z") });
    const kinds = Object.fromEntries(result.pages.map((p) => [new URL(p.url).pathname, p.kind]));
    assert.equal(result.pages[0].kind, "home");
    assert.equal(kinds["/about-us"], "about");
    assert.equal(kinds["/pricing"], "pricing");
    assert.equal(kinds["/faq"], "faq");
    assert.equal(kinds["/customers"], "proof");
    assert.ok(!Object.keys(kinds).some((path) => /terms|careers|login|privacy|\/ar\//.test(path)), Object.keys(kinds).join(" "));
    assert.ok(!requested.some((url) => url.includes("other.test") || url.endsWith(".pdf")));
    assert.deepEqual(result.languages, ["en", "ar"]);
    assert.equal(result.pages[0].fetchedAt, "2026-12-01T10:00:00.000Z");
    assert.deepEqual(result.failed, []);
  });

  test("respects the page limit and reports pages it couldn't read", async () => {
    const site = { ...SITE };
    delete site["https://acme.test/pricing"];
    const result = await learnSite("https://acme.test", { fetcher: fakeFetcher(site), maxPages: 3 });
    assert.equal(result.pages.length + result.failed.length, 3);
    assert.deepEqual(result.failed.map((failure) => failure.url), ["https://acme.test/pricing"]);
  });

  test("works with no robots.txt or sitemap", async () => {
    const site = { "https://acme.test/": SITE["https://acme.test/"], "https://acme.test/about-us": SITE["https://acme.test/about-us"] };
    const result = await learnSite("acme.test", { fetcher: fakeFetcher(site) });
    assert.deepEqual(
      result.pages.map((p) => p.url),
      ["https://acme.test/", "https://acme.test/about-us"],
    );
  });

  test("pages the audit already found are chosen from, without reading robots.txt or the sitemaps again", async () => {
    const requested: string[] = [];
    const known = ["https://acme.test/faq", "https://acme.test/customers", "https://other.test/faq", "not an address"];
    const result = await learnSite("acme.test", { fetcher: fakeFetcher(SITE, requested), known });
    assert.ok(!requested.some((url) => /robots\.txt|sitemap/.test(url)), requested.join(" "));
    const paths = result.pages.map((p) => new URL(p.url).pathname);
    assert.ok(paths.includes("/faq") && paths.includes("/customers"), "known pages the home page doesn't link to");
    assert.ok(paths.includes("/pricing"), "and the home page's links");
    assert.ok(!requested.some((url) => url.includes("other.test")), "only the site's own");
  });

  test("a site that can't be reached is an error", async () => {
    await assert.rejects(learnSite("acme.test", { fetcher: fakeFetcher({}) }), /404/);
  });
});

describe("copies of a page in other languages", () => {
  test("a home page at /ar/ that calls itself English: only the Arabic pages", () => {
    const urls = ["https://a.example/ar/pricing/", "https://a.example/en/pricing/", "https://a.example/en/about/", "https://a.example/blog/one"];
    assert.deepEqual(withoutCopies(urls, "https://a.example/ar/"), ["https://a.example/ar/pricing/", "https://a.example/blog/one"]);
  });
  test("a copy on a language's subdomain, and a folder that only looks like a language", () => {
    const urls = ["https://a.example/about", "https://de.a.example/about", "https://a.example/de/about", "https://a.example/it/support", "https://docs.a.example/about"];
    assert.deepEqual(withoutCopies(urls, "https://a.example/"), ["https://a.example/about", "https://a.example/it/support", "https://docs.a.example/about"]);
  });
});
