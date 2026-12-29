import fs from "node:fs";
import path from "node:path";

/* ---------------------------------------------------------------
   The content API's examples, kept as files in
   content/content-api/ (each ending .example, so this project neither
   builds nor checks them). The docs page shows them, and
   hosted/tests/content-sites.ts builds a Next.js site and an Astro site
   from exactly these files: what the docs show is what was tested.
   {{API}} becomes the API's address.
   --------------------------------------------------------------- */

export type ExampleFile = { path: string; from: string; language: string };

/** Requests a key may make in a minute (a build reads the list and each image). */
export const PER_MINUTE = 240;

const SHARED = {
  articles: "shared/lib/articles.ts.example",
  images: "shared/scripts/article-images.mjs.example",
};

export const EXAMPLES: Record<"next" | "astro", { name: string; files: ExampleFile[]; build: string; note: string }> = {
  next: {
    name: "Next.js",
    files: [
      { path: "lib/articles.ts", from: SHARED.articles, language: "ts" },
      { path: "app/blog/page.tsx", from: "next/app/blog/page.tsx.example", language: "tsx" },
      { path: "app/blog/[slug]/page.tsx", from: "next/app/blog/[slug]/page.tsx.example", language: "tsx" },
      { path: "scripts/article-images.mjs", from: SHARED.images, language: "js" },
    ],
    build: "node scripts/article-images.mjs && next build",
    note: "The App Router, as Next.js sets it up (without Cache Components). Each article is a page made when the site is built (generateStaticParams), with its title, description, canonical address and structured data.",
  },
  astro: {
    name: "Astro",
    files: [
      { path: "src/lib/articles.ts", from: SHARED.articles, language: "ts" },
      { path: "src/pages/blog/index.astro", from: "astro/src/pages/blog/index.astro.example", language: "astro" },
      { path: "src/pages/blog/[slug].astro", from: "astro/src/pages/blog/[slug].astro.example", language: "astro" },
      { path: "scripts/article-images.mjs", from: SHARED.images, language: "js" },
    ],
    build: "node scripts/article-images.mjs && astro build",
    note: "A static Astro site. Each article is a page made when the site is built (getStaticPaths).",
  },
};

export const VERIFY_HOOK: ExampleFile = { path: "verify-hook.mjs", from: "shared/verify-hook.mjs.example", language: "js" };

const FOLDER = path.join(process.cwd(), "content", "content-api");

/** An example's code, with the API's address in it. */
export function exampleCode(file: ExampleFile, api: string) {
  return fs.readFileSync(path.join(FOLDER, file.from), "utf8").split("{{API}}").join(api);
}

/** The API's address on a site (https://portal.example/api/content/v1). */
export const apiAddress = (site: string) => `${site.replace(/\/+$/, "")}/api/content/v1`;
