/**
 * A piece as a standalone static HTML page, for sites without a Markdown
 * blog: single-page apps whose content needs JavaScript (which most AI
 * crawlers don't run), or plain HTML sites. The page stands on its own:
 * title, description, canonical address and structured data in the head,
 * readable without scripts, in the site's language. Its look is plain on
 * purpose; the site's own stylesheet can be linked in by hand. With a
 * cover, the cover's PNG (by its full address) is the page's share
 * picture, for links to it in social posts and chats.
 */

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The page's path in the repository: <folder>/<slug>/index.html, served at /<slug>/. */
export function staticPagePath(folder: string, slug: string) {
  const parts = slug
    .split("/")
    .map((part) => part.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, ""))
    .filter(Boolean);
  const dir = folder.replace(/\\/g, "/").replace(/^\.?\/|\/$/g, "") || "public";
  return `${dir}/${parts.length ? parts.join("/") : "page"}/index.html`;
}

/** The page's own address on the site, with a trailing slash, as a static folder serves it. */
export function canonicalFor(site: string, slug: string) {
  const path = slug.split("/").filter(Boolean).map((part) => part.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")).filter(Boolean).join("/");
  if (!site) return `/${path}/`;
  return `${site.replace(/\/+$/, "")}/${path}/`;
}

export function staticPage(input: {
  title: string;
  heading: string;
  description: string;
  language: string;
  canonical: string;
  schema: string | null;
  html: string;
  home: string;
  brand: string;
  /** The share picture: a PNG at its full address (https://...). */
  image?: { url: string; alt: string; width: number; height: number } | null;
  /** The page's Markdown copy beside it (index.md), named in the head for agents that prefer Markdown (llmstxt.org). */
  markdown?: string | null;
}) {
  const image = input.image && /^https?:\/\//i.test(input.image.url) ? input.image : null;
  const share = image
    ? `
<meta property="og:image" content="${escape(image.url)}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="${image.width}">
<meta property="og:image:height" content="${image.height}">
<meta property="og:image:alt" content="${escape(image.alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${escape(image.url)}">
<meta name="twitter:image:alt" content="${escape(image.alt)}">`
    : "";
  let schema = "";
  if (input.schema) {
    try {
      // Re-serialised, so nothing in it can close the script element.
      const value = JSON.parse(input.schema) as Record<string, unknown>;
      // The page's address in the structured data is the canonical one, whatever the draft guessed.
      if (input.canonical.startsWith("http") && value && typeof value === "object" && !Array.isArray(value)) value.mainEntityOfPage = input.canonical;
      schema = `\n<script type="application/ld+json">${JSON.stringify(value).replace(/</g, "\\u003c")}</script>`;
    } catch {
      schema = "";
    }
  }
  return `<!doctype html>
<html lang="${escape(input.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(input.title)}</title>
<meta name="description" content="${escape(input.description)}">
<link rel="canonical" href="${escape(input.canonical)}">${input.markdown ? `\n<link rel="alternate" type="text/markdown" href="${escape(input.markdown)}">` : ""}
<meta property="og:type" content="article">
<meta property="og:title" content="${escape(input.title)}">
<meta property="og:description" content="${escape(input.description)}">
<meta property="og:url" content="${escape(input.canonical)}">${share}${schema}
<style>
body{margin:0;font:17px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d1d1f;background:#fff}
main{max-width:46rem;margin:0 auto;padding:2rem 1.25rem 4rem}
h1{font-size:2rem;line-height:1.2;margin:1rem 0 1.5rem}h2{margin-top:2.2rem}
a{color:#1a56db}img{max-width:100%}table{border-collapse:collapse;width:100%;margin:1rem 0}
th,td{border:1px solid #ddd;padding:.45rem .6rem;text-align:left;vertical-align:top}
blockquote{margin:1rem 0;padding:.2rem 1rem;border-left:3px solid #ddd;color:#555}
nav{font-size:.95rem}
</style>
</head>
<body>
<main>
<nav><a href="${escape(input.home)}">${escape(input.brand || "Home")}</a></nav>
<article>
<h1>${escape(input.heading)}</h1>
${input.html}
</article>
</main>
</body>
</html>
`;
}
