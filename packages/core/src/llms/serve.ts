import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import type { CrawlResult } from "../audit/crawl.ts";
import { ROLE_KEYS, type RepoFile, type RepoSnapshot } from "../publishing/repo.ts";
import type { LlmsBuild } from "./build.ts";
import type { LlmsFull } from "./full.ts";

/* ---------------------------------------------------------------
   llms.txt made by the site itself. On a Next.js (app router) or
   Astro site whose posts are Markdown files in its repository, a pull
   request adds a small module and three routes. Every time the site is
   built they make llms.txt, llms-full.txt and a Markdown copy of each
   post from the posts as they are, so a new post is listed the moment
   it's published, with nobody merging anything. The part only the kit
   knows (the summary, the facts, the key pages, the doors for agents)
   stays in answerkit/llms.json, which the kit keeps current.
   --------------------------------------------------------------- */

export const LIVE_TEMPLATES = fileURLToPath(new URL("../../templates/llms-live/", import.meta.url));
export const LIVE_FILES = { module: "answerkit/llms.mjs", types: "answerkit/llms.d.mts", kit: "answerkit/llms.json", full: "answerkit/llms-full.md" } as const;
/** In every file of the kit's that makes the site's llms.txt: how the kit knows the routes are its own. */
export const LIVE_MARK = "answerkit/llms.mjs";
/** Where a Next.js site's Markdown copies are made; next.config sends each post's address with .md added there. */
export const NEXT_COPIES = "answerkit-md";
const ARTICLES = "Articles";
const POST_LIMIT = 15;
const OPTIONAL_LIMIT = 100;

export type LiveFramework =
  | { name: "next"; dir: string; ts: boolean; major: number | null; cacheComponents: boolean; config: string | null; staticExport: boolean }
  | { name: "astro"; dir: string; ts: boolean };

export type LiveCollection = {
  /** The folder of posts, from the repository's root. */
  dir: string;
  /** Each post's address on the site, with {slug} for its name: "/blog/{slug}". */
  url: string;
  /** The llms.txt section its posts go in. */
  section: string;
  limit: number;
  keys: { title: string; description: string | null; date: string | null; slug: string | null; draft: string | null };
  jekyll: boolean;
  /** Names made lower case, the way Astro names a collection's entries. */
  slugify: boolean;
  posts: number;
  /** How the posts' addresses were found: pages of the latest crawl named like the files, or the site's own routes. */
  from: "crawl" | "routes";
};

/** A folder of posts as answerkit/llms.json names it. */
export type KitCollection = Pick<LiveCollection, "dir" | "url" | "section" | "limit" | "keys" | "jekyll" | "slugify">;

export type LiveSetup = {
  framework: LiveFramework | null;
  collections: LiveCollection[];
  /** The kit's version of the module on the base branch, when it's there. */
  moduleVersion: number | null;
  /** Why the site can't make the file itself, when it can't. */
  why: string | null;
};

/** The module the routes use, as this kit writes it, and its version. */
export function liveModule() {
  const text = fs.readFileSync(path.join(LIVE_TEMPLATES, "llms.mjs"), "utf8");
  const types = fs.readFileSync(path.join(LIVE_TEMPLATES, "llms.d.mts"), "utf8");
  return { text, types, version: moduleVersion(text) ?? 0 };
}

export const moduleVersion = (text: string | null) => {
  const found = text?.match(/answerkit-llms version (\d+)/);
  return found ? Number(found[1]) : null;
};

function packageJson(snapshot: RepoSnapshot): { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null {
  try {
    return JSON.parse(snapshot.read("package.json") ?? "null");
  } catch {
    return null;
  }
}

function frameworkOf(snapshot: RepoSnapshot): LiveFramework | null {
  const pkg = packageJson(snapshot);
  const deps = { ...(pkg?.devDependencies ?? {}), ...(pkg?.dependencies ?? {}) };
  const ts = snapshot.files.includes("tsconfig.json");
  const has = (folder: string) => snapshot.files.some((file) => file.startsWith(`${folder}/`));
  if (deps.next) {
    const dir = has("src/app") ? "src/app" : has("app") ? "app" : null;
    if (!dir) return null;
    const config = snapshot.files.find((file) => /^next\.config\.(js|mjs|cjs|ts|mts)$/.test(file)) ?? null;
    const text = config ? (snapshot.read(config) ?? "") : "";
    const major = deps.next.match(/(\d+)/);
    return {
      name: "next",
      dir,
      ts,
      major: major ? Number(major[1]) : null,
      cacheComponents: /\b(cacheComponents|dynamicIO)\s*:\s*true/.test(text),
      config,
      staticExport: /\boutput\s*:\s*["']export["']/.test(text),
    };
  }
  if (deps.astro && has("src/pages")) return { name: "astro", dir: "src/pages", ts };
  return null;
}

/** Markdown files that aren't posts: the repository's own documents, routes, built output. */
const NOT_POSTS = /(^|\/)(node_modules|public|static|dist|build|out|answerkit|docs?|tests?|__tests__|examples?|fixtures?)\/|(^|\/)\.[^/]+\/|^(src\/)?(app|pages)\//i;
const REPO_DOCS = /(^|\/)(README|CHANGELOG|LICENSE|CONTRIBUTING|CODE_OF_CONDUCT|SECURITY|AGENTS|CLAUDE)[^/]*$/i;

type PostFile = { file: string; name: string };

function postFolders(snapshot: RepoSnapshot) {
  const groups = new Map<string, PostFile[]>();
  for (const file of snapshot.files) {
    if (!/\.mdx?$/i.test(file) || NOT_POSTS.test(file) || REPO_DOCS.test(file)) continue;
    const parts = file.split("/");
    const base = parts.pop()!;
    let name = base.replace(/\.mdx?$/i, "");
    if (/^index$/i.test(name) && parts.length >= 2) name = parts.pop()!;
    const dir = parts.join("/");
    if (!dir || name.startsWith("_") || /^index$/i.test(name)) continue;
    groups.set(dir, [...(groups.get(dir) ?? []), { file, name }]);
  }
  return groups;
}

function headerOf(text: string | null): Record<string, unknown> {
  const header = text?.match(/^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!header) return {};
  try {
    const value = parseDocument(header[1]).toJS();
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Where each folder's posts are on the site: the crawl's pages named like its files, by the address most of them share. */
function fromCrawl(posts: { slug: string }[], crawl: CrawlResult | null) {
  if (!crawl) return null;
  const byName = new Map<string, { prefix: string; slash: boolean }[]>();
  for (const page of crawl.pages) {
    if (page.status !== 200) continue;
    let pathname: string;
    try {
      pathname = new URL(page.finalUrl).pathname;
    } catch {
      continue;
    }
    const trimmed = pathname.replace(/\/+$/, "");
    const cut = trimmed.lastIndexOf("/");
    if (cut === -1 || !trimmed) continue;
    let name = trimmed.slice(cut + 1);
    try {
      name = decodeURIComponent(name);
    } catch {
      // Kept as it is.
    }
    const key = name.toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), { prefix: trimmed.slice(0, cut), slash: pathname.endsWith("/") }]);
  }
  const votes = new Map<string, number>();
  let matched = 0;
  for (const post of posts) {
    const found = byName.get(post.slug.toLowerCase());
    if (!found) continue;
    matched++;
    for (const place of new Set(found.map((item) => `${item.prefix}|${item.slash}`))) votes.set(place, (votes.get(place) ?? 0) + 1);
  }
  const [best, count] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  if (!best || count * 2 < matched) return null;
  const [prefix, slash] = best.split("|");
  // Posts at the site's root are taken only when most of the folder's posts are there: a page called "about" is no evidence.
  if (!prefix && count < Math.max(2, Math.ceil(posts.length * 0.6))) return null;
  return `${prefix}/{slug}${slash === "true" ? "/" : ""}`;
}

/** Where the site's routes put a folder's posts: app/blog/[slug]/page.tsx, src/pages/blog/[...slug].astro. */
function routePrefixes(snapshot: RepoSnapshot, framework: LiveFramework) {
  const pattern =
    framework.name === "next"
      ? new RegExp(`^${framework.dir}/(?:(.+)/)?\\[{1,2}(?:\\.\\.\\.)?\\w+\\]{1,2}/page\\.(?:tsx|jsx|ts|js|mdx)$`)
      : /^src\/pages\/(?:(.+)\/)?\[(?:\.\.\.)?\w+\](?:\.astro|\/index\.astro)$/;
  const prefixes = new Set<string>();
  for (const file of snapshot.files) {
    const found = file.match(pattern);
    if (!found) continue;
    const segments = (found[1] ?? "").split("/").filter((segment) => segment && !/^\(.*\)$/.test(segment) && !segment.startsWith("@"));
    if (!segments.length || segments.some((segment) => segment.includes("["))) continue;
    prefixes.add(`/${segments.join("/")}`);
  }
  return [...prefixes];
}

/** Whether, and how, the site can make its llms.txt itself: its framework and its folders of posts. */
export function liveSetup(snapshot: RepoSnapshot, crawl: CrawlResult | null): LiveSetup {
  const framework = frameworkOf(snapshot);
  const installedVersion = moduleVersion(snapshot.files.includes(LIVE_FILES.module) ? snapshot.read(LIVE_FILES.module) : null);
  if (!framework) return { framework: null, collections: [], moduleVersion: installedVersion, why: "only a Next.js site (with the app folder) or an Astro site makes it itself for now" };
  const routes = routePrefixes(snapshot, framework);
  const collections: LiveCollection[] = [];
  const folders = [...postFolders(snapshot)].sort((a, b) => b[1].length - a[1].length);
  for (const [dir, files] of folders) {
    const headers = files.slice(0, 60).map((item) => ({ ...item, header: headerOf(snapshot.read(item.file)) }));
    const keys = new Set(headers.flatMap((item) => Object.keys(item.header)));
    const pick = (names: string[]) => names.find((name) => keys.has(name)) ?? null;
    const slugKey = pick(ROLE_KEYS.slug);
    const jekyll = /(^|\/)_posts$/.test(dir);
    const posts = headers.map((item) => {
      const given = slugKey && typeof item.header[slugKey] === "string" ? String(item.header[slugKey]) : "";
      const name = given ? given.split("/").filter(Boolean).pop() ?? item.name : item.name;
      return { slug: jekyll ? name.replace(/^\d{4}-\d{1,2}-\d{1,2}-/, "") : name };
    });
    let url = fromCrawl(posts, crawl);
    let from: LiveCollection["from"] = "crawl";
    if (!url) {
      const folder = dir.split("/").pop()!.replace(/^_/, "");
      const named = routes.filter((prefix) => prefix.split("/").pop() === folder);
      const only = folders.length === 1 && routes.length === 1 ? routes : [];
      const prefix = named[0] ?? only[0];
      if (prefix) {
        url = `${prefix}/{slug}${framework.name === "astro" ? "/" : ""}`;
        from = "routes";
      }
    }
    if (!url || collections.some((collection) => collection.url === url)) continue;
    collections.push({
      dir,
      url,
      section: ARTICLES,
      limit: POST_LIMIT,
      keys: { title: "title", description: pick(ROLE_KEYS.description), date: pick(ROLE_KEYS.date), slug: slugKey, draft: pick(ROLE_KEYS.draft) },
      jekyll,
      slugify: framework.name === "astro",
      posts: files.length,
      from,
    });
  }
  return {
    framework,
    collections,
    moduleVersion: installedVersion,
    why: collections.length ? null : folders.length ? "the addresses of its posts couldn't be told from the crawl or its routes" : "its posts aren't Markdown files in the repository",
  };
}

/** Whether an address is one of the collections' posts. */
export function postMatcher(collections: Pick<LiveCollection, "url">[]) {
  const escape = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = collections.map((collection) => {
    const [before, after = ""] = collection.url.split("{slug}");
    return new RegExp(`^${escape(before.replace(/\/+$/, ""))}/[^/]+${escape(after.replace(/\/+$/, ""))}/?$`);
  });
  return (url: string) => {
    try {
      const pathname = new URL(url, "https://site.invalid").pathname;
      return patterns.some((pattern) => pattern.test(pathname));
    } catch {
      return false;
    }
  };
}

/**
 * answerkit/llms.json: the file's title, summary, facts and notes, and its
 * sections without the posts (the site lists those from its files), each
 * folder of posts naming the section they go in.
 */
export function liveKitFile(build: KitBuild, collections: KitCollection[]) {
  // Only what the module reads: a count of posts here would change the file with every post.
  const entries = collections.map(({ dir, url, section, limit, keys, jekyll, slugify }) => ({ entry: { dir, url, section, limit, keys, jekyll, slugify }, matches: postMatcher([{ url }]) }));
  return kitFile(build, entries, "answerkit/llms.mjs makes llms.txt from it and the site's posts.");
}

/** The Answerkit WordPress plugin's part: the same, with the site's posts known by their addresses (from its REST API). */
export function wordPressKitFile(build: KitBuild, postUrls: string[]) {
  const known = new Set(postUrls.map((url) => postKey(url)));
  return kitFile(build, [{ entry: { postType: "post", section: ARTICLES, limit: POST_LIMIT }, matches: (url) => known.has(postKey(url)) }], "The Answerkit plugin makes llms.txt from it and the site's posts.");
}

/** An address without its scheme, www., trailing slash or query: posts compare by it. */
const postKey = (url: string) => {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.replace(/^www\./, "").toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return url.replace(/\/+$/, "");
  }
};

type KitBuild = Pick<LlmsBuild, "site" | "name" | "summary" | "facts" | "ownNotes" | "sections">;

function kitFile<T extends { section: string }>(build: KitBuild, collections: { entry: T; matches: (url: string) => boolean }[], maker: string) {
  const isPost = (url: string) => collections.some((collection) => collection.matches(url));
  const placed = collections.map(({ entry, matches }) => {
    const votes = new Map<string, number>();
    for (const section of build.sections) {
      if (section.title === "Optional") continue;
      const count = section.links.filter((link) => matches(link.url)).length;
      if (count) votes.set(section.title, count);
    }
    return { ...entry, section: [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ARTICLES };
  });
  const targets = new Set(placed.map((collection) => collection.section));
  const sections = build.sections
    .map((section) => ({ title: section.title, links: section.links.filter((link) => !isPost(link.url)).map((link) => ({ name: link.name, url: link.url, note: link.note })) }))
    .filter((section) => section.links.length || targets.has(section.title));
  for (const title of targets) {
    if (sections.some((section) => section.title === title)) continue;
    const before = sections.findIndex((section) => section.title === "More pages" || section.title === "Optional");
    sections.splice(before === -1 ? sections.length : before, 0, { title, links: [] });
  }
  const details = [...build.facts.map((fact) => `- ${fact.text}`)];
  if (build.ownNotes) details.push(...(details.length ? [""] : []), ...build.ownNotes.split("\n"));
  const kit = {
    answerkit: `Written by Answerkit, which keeps it current: lines of your own belong in llms/notes.md in the Answerkit workspace. ${maker}`,
    format: 1,
    site: build.site,
    name: build.name,
    summary: build.summary?.text ?? "",
    details,
    sections,
    collections: placed,
    optionalLimit: OPTIONAL_LIMIT,
  };
  return `${JSON.stringify(kit, null, 2)}\n`;
}

/** answerkit/llms-full.md: the key pages' text from the kit's llms-full.txt, without its title and without the posts. */
export function liveKitFull(full: Pick<LlmsFull, "text"> | null, collections: KitCollection[] | ((url: string) => boolean)) {
  if (!full) return null;
  const isPost = typeof collections === "function" ? collections : postMatcher(collections);
  const blocks = full.text.replace(/\r\n/g, "\n").split(/\n(?=## )/).slice(1);
  const kept = blocks.filter((block) => {
    const source = block.match(/^Source: (\S+)$/m)?.[1];
    return !source || !isPost(source);
  });
  return kept.length ? `${kept.map((block) => block.trim()).join("\n\n")}\n` : null;
}

const relative = (from: string, to: string) => {
  const found = path.posix.relative(path.posix.dirname(from), to);
  return found.startsWith(".") ? found : `./${found}`;
};

function nextRoutes(framework: Extract<LiveFramework, { name: "next" }>) {
  const ext = framework.ts ? "ts" : "js";
  const statics = framework.cacheComponents ? "" : 'export const dynamic = "force-static";\n\n';
  const text = (file: string, what: string, fn: "llmsText" | "llmsFull") =>
    [
      `// Answerkit: ${what}, made when the site is built from its posts and answerkit/llms.json.`,
      `import { ${fn} } from "${relative(file, LIVE_FILES.module)}";`,
      "",
      `${statics}export function GET() {`,
      `  return new Response(${fn}(), { headers: { "Content-Type": "text/plain; charset=utf-8" } });`,
      "}",
      "",
    ].join("\n");
  const llms = `${framework.dir}/llms.txt/route.${ext}`;
  const full = `${framework.dir}/llms-full.txt/route.${ext}`;
  const copies = `${framework.dir}/${NEXT_COPIES}/[...path]/route.${ext}`;
  const promised = (framework.major ?? 15) >= 15;
  const context = framework.ts ? (promised ? ": { params: Promise<{ path: string[] }> }" : ": { params: { path: string[] } }") : "";
  const copyText = [
    "// Answerkit: each post's Markdown copy, at the post's address with .md added (next.config sends those addresses here).",
    `import { markdownCopy, markdownPaths } from "${relative(copies, LIVE_FILES.module)}";`,
    "",
    ...(framework.cacheComponents ? [] : ['export const dynamic = "force-static";', "export const dynamicParams = false;", ""]),
    "export function generateStaticParams() {",
    "  return markdownPaths().map((address) => ({ path: address.split(\"/\") }));",
    "}",
    "",
    `export async function GET(_request${framework.ts ? ": Request" : ""}, context${context}) {`,
    `  const { path } = ${promised ? "await " : ""}context.params;`,
    '  const text = markdownCopy(path.join("/"));',
    '  if (text === null) return new Response("Not found", { status: 404 });',
    '  return new Response(text, { headers: { "Content-Type": "text/markdown; charset=utf-8", Vary: "Accept" } });',
    "}",
    "",
  ].join("\n");
  return [
    { path: llms, text: text(llms, "this site's llms.txt", "llmsText") },
    { path: full, text: text(full, "this site's llms-full.txt", "llmsFull") },
    { path: copies, text: copyText },
  ];
}

function astroRoutes(framework: Extract<LiveFramework, { name: "astro" }>) {
  const ext = framework.ts ? "ts" : "js";
  const text = (file: string, what: string, fn: "llmsText" | "llmsFull") =>
    [
      `// Answerkit: ${what}, made when the site is built from its posts and answerkit/llms.json.`,
      `import { ${fn} } from "${relative(file, LIVE_FILES.module)}";`,
      "",
      "export const prerender = true;",
      "",
      "export function GET() {",
      `  return new Response(${fn}(), { headers: { "Content-Type": "text/plain; charset=utf-8" } });`,
      "}",
      "",
    ].join("\n");
  const llms = `${framework.dir}/llms.txt.${ext}`;
  const full = `${framework.dir}/llms-full.txt.${ext}`;
  const copies = `${framework.dir}/[...path].md.${ext}`;
  const copyText = [
    "// Answerkit: each post's Markdown copy, at the post's address with .md added.",
    `import { markdownCopy, markdownPaths } from "${relative(copies, LIVE_FILES.module)}";`,
    "",
    "export const prerender = true;",
    "",
    "export function getStaticPaths() {",
    "  return markdownPaths().map((address) => ({ params: { path: address } }));",
    "}",
    "",
    `export function GET({ params }${framework.ts ? ": { params: { path?: string } }" : ""}) {`,
    '  const text = markdownCopy(params.path ?? "");',
    '  if (text === null) return new Response("Not found", { status: 404 });',
    '  return new Response(text, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });',
    "}",
    "",
  ].join("\n");
  return [
    { path: llms, text: text(llms, "this site's llms.txt", "llmsText") },
    { path: full, text: text(full, "this site's llms-full.txt", "llmsFull") },
    { path: copies, text: copyText },
  ];
}

/** The rewrites a Next.js site needs: a post's address with .md added, and its own address when a request asks for Markdown. */
export function nextRewrites(collections: Pick<LiveCollection, "url">[]) {
  return collections.map((collection) => {
    const [before, after = ""] = collection.url.split("{slug}");
    const prefix = before.replace(/\/+$/, "");
    return { copy: { source: `${prefix}/:slug.md`, destination: `/${NEXT_COPIES}${prefix}/:slug` }, asked: { source: `${prefix}/:slug${after.endsWith("/") ? "/" : ""}`, destination: `/${NEXT_COPIES}${prefix}/:slug` } };
  });
}

/** next.config with the rewrites added to its config object; null when it already has rewrites of its own or its shape isn't one the kit knows. */
export function withNextRewrites(text: string, collections: Pick<LiveCollection, "url">[], ts: boolean) {
  if (/\brewrites\b/.test(text)) return null;
  const block = rewritesBlock(collections, ts);
  const insertAt = (index: number) => `${text.slice(0, index)}\n${block}${text.slice(index)}`;
  const direct = text.match(/(module\.exports\s*=\s*\{|export\s+default\s*\{)/);
  if (direct) return insertAt(direct.index! + direct[0].length);
  const exported = text.match(/(?:export\s+default|module\.exports\s*=)\s+(?:[\w.]+\(\s*)*([A-Za-z_$][\w$]*)\s*\)*\s*;?/);
  if (!exported) return null;
  const declared = text.match(new RegExp(`(?:const|let|var)\\s+${exported[1].replace(/\$/g, "\\$")}\\s*(?::\\s*[\\w.<>]+\\s*)?=\\s*\\{`));
  return declared ? insertAt(declared.index! + declared[0].length) : null;
}

/** The rewrites as next.config's lines. */
export function rewritesBlock(collections: Pick<LiveCollection, "url">[], ts: boolean) {
  const rules = nextRewrites(collections);
  const header = ts ? '"header" as const' : '"header"';
  return [
    "  // Answerkit: each post's Markdown copy, at its address with .md added, or at its own address when a request asks for Markdown.",
    "  async rewrites() {",
    "    return {",
    "      beforeFiles: [",
    ...rules.map((rule) => `        { source: "${rule.asked.source}", has: [{ type: ${header}, key: "accept", value: "(.*)text/markdown(.*)" }], destination: "${rule.asked.destination}" },`),
    "      ],",
    `      afterFiles: [${rules.map((rule) => `{ source: "${rule.copy.source}", destination: "${rule.copy.destination}" }`).join(", ")}],`,
    "      fallback: [],",
    "    };",
    "  },",
  ].join("\n");
}

export type LiveInstall = {
  files: RepoFile[];
  /** The routes that make the files. */
  routes: string[];
  /** Whether next.config got the rewrites for the Markdown copies. */
  rewrites: "added" | "not needed" | "by hand" | "static export";
  /** The lines to add to next.config by hand, when the kit couldn't. */
  rewriteLines: string | null;
};

/** Everything the pull request adds (and the static llms.txt it takes out, which would clash with the route). */
export function liveInstall(snapshot: RepoSnapshot, setup: LiveSetup, kitText: string, fullText: string | null): LiveInstall | null {
  const framework = setup.framework;
  if (!framework || !setup.collections.length) return null;
  const module = liveModule();
  const routes = framework.name === "next" ? nextRoutes(framework) : astroRoutes(framework);
  const files: RepoFile[] = [{ path: LIVE_FILES.module, text: module.text }];
  if (framework.ts) files.push({ path: LIVE_FILES.types, text: module.types });
  files.push({ path: LIVE_FILES.kit, text: kitText });
  if (fullText) files.push({ path: LIVE_FILES.full, text: fullText });
  files.push(...routes);
  let rewrites: LiveInstall["rewrites"] = "not needed";
  let rewriteLines: string | null = null;
  if (framework.name === "next") {
    if (framework.staticExport) rewrites = "static export";
    else {
      const configPath = framework.config ?? (framework.ts ? "next.config.ts" : "next.config.mjs");
      const current = framework.config ? (snapshot.read(framework.config) ?? "") : framework.ts ? 'import type { NextConfig } from "next";\n\nconst nextConfig: NextConfig = {};\n\nexport default nextConfig;\n' : "const nextConfig = {};\n\nexport default nextConfig;\n";
      const updated = withNextRewrites(current, setup.collections, /\.m?ts$/.test(configPath));
      if (updated) {
        files.push({ path: configPath, text: updated });
        rewrites = "added";
      } else {
        rewrites = "by hand";
        rewriteLines = rewritesBlock(setup.collections, /\.m?ts$/.test(configPath));
      }
    }
  }
  for (const name of ["llms.txt", "llms-full.txt"]) if (snapshot.files.includes(`public/${name}`)) files.push({ path: `public/${name}`, text: "", remove: true });
  return { files, routes: routes.map((route) => route.path), rewrites, rewriteLines };
}

/** The kit's files once the routes are on the base branch: llms.json and llms-full.md, and the module when this kit's is newer. */
export function liveUpdate(setup: LiveSetup, kitText: string, fullText: string | null): RepoFile[] {
  const files: RepoFile[] = [{ path: LIVE_FILES.kit, text: kitText }];
  if (fullText) files.push({ path: LIVE_FILES.full, text: fullText });
  const module = liveModule();
  if ((setup.moduleVersion ?? 0) < module.version) {
    files.push({ path: LIVE_FILES.module, text: module.text });
    if (setup.framework?.ts) files.push({ path: LIVE_FILES.types, text: module.types });
  }
  return files;
}
