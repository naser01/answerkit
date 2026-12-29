/**
 * The content API's examples, built for real: a Next.js site
 * and an Astro site made from exactly the files the docs page shows
 * (content/content-api), on this computer.
 *
 * - Installed from npm (free) into a temporary folder: next 16.4.6 with
 *   react 19.2.8, and astro 6 (astro 7 needs Node 22.23 or later).
 * - The API is served here, over HTTP, by the functions its routes call,
 *   on a database transaction that is rolled back.
 * - The build hook: a receiver here checks each call with the docs'
 *   verify-hook, then builds both sites with their own build command; a
 *   call not signed with the secret builds nothing.
 * - Each article page has the article in its HTML, read with no scripts,
 *   as AI crawlers read it: its title, description, canonical address,
 *   structured data, and its images served from the site's own folder.
 * - The daily run finds it live at each site's article address.
 * - Changed: the hook is called, the sites rebuilt, the change on their
 *   pages. Withdrawn: its page is gone, and its images.
 * - A page in a browser can't read the API with the key: headless Chrome
 *   or Edge loads a page that tries, and is refused at the preflight.
 *   Skipped, and said, when there's no browser.
 *
 * No AI is used. The temporary folder is deleted (--keep keeps it).
 *
 *   npm run test:content-sites [-- --keep]
 */
import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { instance } from "../../instance.config.ts";

const { values: args } = parseArgs({ options: { keep: { type: "boolean", default: false } } });
const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "content-sites-test-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);
process.env.CONNECTIONS_KEY = randomBytes(32).toString("base64");
delete process.env.CONNECTIONS_KEY_PREVIOUS;
process.env.CONNECTIONS_ALLOW_LOCAL = "1";

const VERSIONS = { next: "16.4.6", react: "19.2.8", typescript: "5.9.3", typesReact: "19.2.18", typesReactDom: "19.2.4", typesNode: "20.19.43", astro: "6.4.8" };
const ROOT = path.join(import.meta.dirname, "..", "..");

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${(typeof detail === "string" ? detail : JSON.stringify(detail, null, 2)).slice(0, 3000).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
class Done extends Error {}
const listen = async (server: http.Server) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
};
const freePort = async () => {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as { port: number };
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
};
const portOpen = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("error", () => resolve(false));
  });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs a command, its output kept to show when it fails. */
function run(command: string, cwd: string, env: NodeJS.ProcessEnv = process.env, timeoutMs = 600_000) {
  return new Promise<{ code: number | null; output: string }>((resolve) => {
    const child = spawn(command, { cwd, env, shell: true, windowsHide: true });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

/* ---------- The API, served here; the hook's receiver; the Astro site's host ---------- */

// Set first: image addresses in the API's answers point here.
const apiServer = http.createServer();
const apiAt = await listen(apiServer);
process.env.SITE_URL = apiAt;
const API = `${apiAt}/api/content/v1`;

const kit = await import("@answerkit/core");
type Writer = import("@answerkit/core").Writer;
type Asker = import("@answerkit/core").Asker;
type Extractor = import("@answerkit/core").Extractor;
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const api = await import("../content-api.ts");
const { EXAMPLES, exampleCode } = await import("../../content/content-api.ts");
const drafts = await import("../drafts.ts");
const siteFetching = await import("../site-fetch.ts");
const { workspacesRoot } = await import("../workspaces.ts");

const verifyFile = path.join(temp, "verify-hook.mjs");
fs.writeFileSync(verifyFile, fs.readFileSync(path.join(ROOT, "content", "content-api", "shared", "verify-hook.mjs.example")));
const { fromContentApi } = (await import(pathToFileURL(verifyFile).href)) as { fromContentApi: (headers: Record<string, string | undefined>, body: string, secret: string) => boolean };

/** Requests the API got: from a page in a browser (an Origin), with a key, or neither. */
const apiRequests: { method: string; url: string; origin: string | null; key: boolean; status: number }[] = [];
let database: Sql | null = null;
apiServer.on("request", (incoming: http.IncomingMessage, outgoing: http.ServerResponse) => {
  void (async () => {
    const url = new URL(String(incoming.url), apiAt);
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) if (typeof value === "string") headers.set(name, value);
    const request = new Request(url, { method: incoming.method, headers });
    const parts = url.pathname.replace(/^\/api\/content\/v1\/articles\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
    let response: Response;
    try {
      if (!url.pathname.startsWith("/api/content/v1/articles") || !database) response = new Response("Not found", { status: 404 });
      else if (incoming.method === "OPTIONS") response = api.refusedFromBrowser();
      else if (parts.length === 0) response = await api.listResponse(database, request);
      else if (parts.length === 1) response = await api.articleResponse(database, request, parts[0]);
      else if (parts.length === 3 && parts[1] === "images") response = await api.imageResponse(database, request, parts[0], parts[2]);
      else response = new Response("Not found", { status: 404 });
    } catch (error) {
      response = api.failed(error);
    }
    apiRequests.push({ method: String(incoming.method), url: url.pathname, origin: incoming.headers.origin ?? null, key: Boolean(incoming.headers.authorization), status: response.status });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  })();
});

const SITES = {
  next: path.join(temp, "next-site"),
  astro: path.join(temp, "astro-site"),
};
let signing = "";
let siteEnv: NodeJS.ProcessEnv = { ...process.env };
const builds: { at: string; next: { code: number | null; output: string }; astro: { code: number | null; output: string } }[] = [];
let building: Promise<void> | null = null;
const hookCalls: { verified: boolean; type: string }[] = [];
const buildBoth = async (why: string) => {
  const next = await run("npm run build", SITES.next, siteEnv);
  const astro = await run("npm run build", SITES.astro, siteEnv);
  builds.push({ at: why, next, astro });
};
// The customer's own endpoint: checks the call came from this server, then builds (as a host's build hook would).
const receiver = http.createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    const verified = fromContentApi(request.headers as Record<string, string | undefined>, body, signing);
    let type = "?";
    try {
      type = (JSON.parse(body) as { type: string }).type;
    } catch {
      // not JSON: refused below
    }
    hookCalls.push({ verified, type });
    if (!verified) return void response.writeHead(401).end(`not from ${instance.name}`);
    response.writeHead(202).end();
    building = buildBoth(type);
  });
});
const receiverAt = await listen(receiver);

// The Astro site's host: its built folder, as a static host serves it.
const browserPage = { html: "" };
const astroHost = http.createServer((request, response) => {
  const url = new URL(String(request.url), "http://localhost");
  if (url.pathname === "/browser-test.html") return void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(browserPage.html);
  const dist = path.join(SITES.astro, "dist");
  let file = path.join(dist, decodeURIComponent(url.pathname));
  if (!file.startsWith(dist)) return void response.writeHead(400).end();
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  if (!fs.existsSync(file)) return void response.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>");
  const type = file.endsWith(".html") ? "text/html; charset=utf-8" : file.endsWith(".png") ? "image/png" : "application/octet-stream";
  response.writeHead(200, { "content-type": type }).end(fs.readFileSync(file));
});
const astroAt = await listen(astroHost);
const nextPort = await freePort();
const nextAt = `http://127.0.0.1:${nextPort}`;

/* ---------- The two sites, from the docs' files ---------- */

function writeFile(folder: string, file: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
  fs.writeFileSync(path.join(folder, file), text);
}

function makeSites() {
  writeFile(
    SITES.next,
    "package.json",
    JSON.stringify(
      {
        name: "next-site",
        private: true,
        scripts: { build: EXAMPLES.next.build, start: "next start" },
        dependencies: { next: VERSIONS.next, react: VERSIONS.react, "react-dom": VERSIONS.react },
        devDependencies: { typescript: VERSIONS.typescript, "@types/react": VERSIONS.typesReact, "@types/react-dom": VERSIONS.typesReactDom, "@types/node": VERSIONS.typesNode },
      },
      null,
      2,
    ),
  );
  writeFile(
    SITES.next,
    "tsconfig.json",
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2017",
          lib: ["dom", "dom.iterable", "esnext"],
          allowJs: true,
          skipLibCheck: true,
          strict: true,
          noEmit: true,
          esModuleInterop: true,
          module: "esnext",
          moduleResolution: "bundler",
          resolveJsonModule: true,
          isolatedModules: true,
          jsx: "react-jsx",
          incremental: true,
          plugins: [{ name: "next" }],
          paths: { "@/*": ["./*"] },
        },
        include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
        exclude: ["node_modules"],
      },
      null,
      2,
    ),
  );
  writeFile(SITES.next, "app/layout.tsx", 'import type { ReactNode } from "react";\n\nexport default function RootLayout({ children }: { children: ReactNode }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n');
  writeFile(SITES.astro, "package.json", JSON.stringify({ name: "astro-site", private: true, type: "module", scripts: { build: EXAMPLES.astro.build }, dependencies: { astro: VERSIONS.astro } }, null, 2));
  writeFile(SITES.astro, "astro.config.mjs", 'import { defineConfig } from "astro/config";\n\nexport default defineConfig({});\n');
  writeFile(SITES.astro, "tsconfig.json", JSON.stringify({ extends: "astro/tsconfigs/strict", include: [".astro/types.d.ts", "**/*"], exclude: ["dist"] }, null, 2));
  for (const framework of ["next", "astro"] as const) {
    for (const file of EXAMPLES[framework].files) writeFile(SITES[framework], file.path, exampleCode(file, API));
  }
}

/* ---------- A brand with a draft (no AI: pretend assistants and writer) ---------- */

const QUESTION = "How much does bookkeeping cost for a small online shop?";
const at = (day: number, hour = 7, minute = 0) => new Date(2026, 11, day, hour, minute);
function prepare(dir: string, site: string) {
  kit.initWorkspace(dir, { site });
  const edit = (file: string, change: (text: string) => string) => fs.writeFileSync(path.join(dir, file), change(fs.readFileSync(path.join(dir, file), "utf8")));
  edit("profile.yaml", (text) => text.replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^languages: \[\]$/m, "languages: [en]"));
  edit("questions.yaml", (text) => text.replace(/^questions: \[\]$/m, `questions:\n  - text: "${QUESTION}"\n    intent: pricing`));
  edit("answerkit.yaml", (text) =>
    `${text.replace(/^answers_per_question: 2$/m, "answers_per_question: 1").replace(/^assistants:\n(?:  - .*\n)+/m, "assistants:\n  - openai-luna-web\n").replace(/^  per_week: 2$/m, "  per_week: 3")}\nkeywords:\n  research: false\n`);
  fs.writeFileSync(path.join(dir, "facts.md"), "# Facts\n\n## Prices\n\n- Acme Books keeps the books of online shops from $49 a month [source: pricing page]\n- The Growth plan is $99 a month [source: pricing page]\n");
}
const assistant: Asker = async (surface) => ({
  model: surface.model,
  text: "Ledgerly is a common choice for online shops.",
  citations: [{ url: "https://ledgerly.example/pricing", domain: "ledgerly.example", title: "Ledgerly pricing" }],
  usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, reasoningTokens: 0 },
  searchCalls: 1,
  costUsd: 0.02,
  costSource: "estimate",
  latencyMs: 1,
  raw: {},
});
const extract: Extractor = async () => ({ costUsd: 0.001, mentions: [{ name: "Ledgerly", kind: "software", recommended: true, snippet: "" }] });
const pageFetcher = async (url: string) => ({ url, html: "<html><head><title>Ledgerly pricing</title></head><body><main><h1>Ledgerly pricing</h1><p>Ledgerly costs $59 a month.</p></main></body></html>" });
const writer: Writer = async ({ input }) => {
  const piece = /^PIECE: (.+)$/m.exec(input)![1];
  const draft = `---
piece: ${piece}
title: "What bookkeeping costs an online shop | Acme Books"
description: "Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books starts at $49 a month."
slug: /guides/${piece}
language: en
format: pricing-explainer
target_questions:
  - "${QUESTION}"
schema: |
  {"@context":"https://schema.org","@type":"Article","headline":"${QUESTION}"}
---

# ${QUESTION}

Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books keeps the books of online shops from $49 a month; see our [pricing](/pricing).

## What you get

| Plan | Price |
|---|---|
| Starter | $49 a month |
| Growth | $99 a month |

${Array.from({ length: 40 }, (_, index) => `Shops need their books kept so they see cash, stock and tax clearly, item ${index}.`).join(" ")}
`;
  return { draft, changes: [], costUsd: 0.12, model: "gpt-5.6-terra" };
};

/* ---------- Next.js, served as `next start` serves it ---------- */

let nextServer: ChildProcess | null = null;
let nextLog = "";
async function startNext() {
  // node itself, not npx or npm, so stopping it stops the server (nothing is left holding the port).
  nextServer = spawn(process.execPath, [path.join(SITES.next, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(nextPort), "-H", "127.0.0.1"], { cwd: SITES.next, env: siteEnv, windowsHide: true });
  nextServer.stdout?.on("data", (chunk: Buffer) => (nextLog += chunk.toString()));
  nextServer.stderr?.on("data", (chunk: Buffer) => (nextLog += chunk.toString()));
  for (let waited = 0; waited < 60_000; waited += 250) {
    if (await portOpen(nextPort)) return;
    await sleep(250);
  }
  throw new Error(`next start didn't open its port:\n${nextLog}`);
}
async function stopNext() {
  if (!nextServer) return;
  const server = nextServer;
  nextServer = null;
  await new Promise<void>((resolve) => {
    server.once("exit", () => resolve());
    server.kill();
  });
  for (let waited = 0; waited < 10_000 && (await portOpen(nextPort)); waited += 250) await sleep(250);
}

const page = async (url: string) => {
  const response = await fetch(url, { redirect: "follow" });
  return { status: response.status, html: await response.text(), type: response.headers.get("content-type") ?? "" };
};

/* ---------- The test ---------- */

let sql: Sql | null = null;
try {
  section("The two sites, from the docs' files, installed from npm");
  makeSites();
  const installs = await Promise.all(["next", "astro"].map((framework) => run("npm install --no-audit --no-fund --loglevel=error", SITES[framework as "next" | "astro"])));
  check(installs.every((result) => result.code === 0), `Next.js ${VERSIONS.next} and Astro ${VERSIONS.astro} installed`, installs.map((result) => result.output.slice(-1500)));
  if (installs.some((result) => result.code !== 0)) throw new Error("npm install failed");

  sql = await connectReady();
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    database = tx;
    const tag = randomBytes(4).toString("hex");
    const [org] = await tx`insert into organizations (slug, name, kind, website) values (${`content-sites-${tag}`}, 'Acme Books (content sites test)', 'client', ${nextAt}) returning id`;
    await tx`insert into workspaces (organization_id, plan) values (${org.id}, 'starter')`;
    const [user] = await tx`insert into auth.users (id, aud, role, email) values (gen_random_uuid(), 'authenticated', 'authenticated', ${`admin-${tag}@content-sites-test.invalid`}) returning id`;
    await tx`insert into organization_members (organization_id, user_id, role) values (${org.id}, ${user.id}, 'client_admin')`;
    const actor = { userId: user.id as string, byAgency: false };
    const dir = path.join(workspacesRoot(), org.id);
    prepare(dir, `${nextAt}/`);
    await kit.runScheduled(dir, { ask: assistant, extract, writer, fetcher: pageFetcher, now: at(7), envFile: null });
    await kit.runScheduled(dir, { ask: assistant, extract, writer, fetcher: pageFetcher, now: at(10), envFile: null });
    const piece = kit.loadPlan(dir)!.pieces.find((item) => item.status === "review" && item.kind === "new_page")?.id;
    if (!piece) throw new Error("No draft waiting for review");
    const slug = kit.addressName(`/guides/${piece}`);
    console.log(`\nA brand whose site is the Next.js one (${nextAt}), with a draft waiting for review (${piece}).`);

    section("Set up on the Website page");
    const { key } = await api.makeApiKey(tx, org.id, actor);
    const saved = await api.saveContentApi(tx, org.id, { articleAddress: `${nextAt}/blog/{slug}`, hook: `${receiverAt}/build` }, actor);
    signing = saved.signing!;
    siteEnv = { ...process.env, CONTENT_API_KEY: key, CONTENT_API_URL: API, NEXT_TELEMETRY_DISABLED: "1", ASTRO_TELEMETRY_DISABLED: "1" };
    check(Boolean(key && signing), "a key, the article address and the build hook (its secret given to the receiver, as the customer would)");
    const forged = await fetch(`${receiverAt}/build`, { method: "POST", headers: { "content-type": "application/json", "webhook-id": "msg_x", "webhook-timestamp": String(Math.floor(Date.now() / 1000)), "webhook-signature": "v1,bm90IHNpZ25lZA==" }, body: '{"type":"articles.changed"}' });
    check(forged.status === 401 && builds.length === 0, "a call not signed with the secret is refused by the receiver, and builds nothing");

    section("Approved: the hook is called, and both sites build");
    await drafts.approvePiece(tx, org.id, piece, actor, at(10, 9));
    const first = await api.syncContentApi(tx, org.id);
    check(Boolean(first?.called && first.ok) && first!.added.join(",") === slug && hookCalls.filter((call) => call.verified).length === 1, "the hook is called once, and the receiver's check (the docs' verify-hook) accepts it", { first, hookCalls });
    await building;
    const built = builds.at(-1);
    check(built?.next.code === 0, "the Next.js site builds (its own build: the images script, then next build)", built?.next.output.slice(-3000));
    check(built?.astro.code === 0, "the Astro site builds (the images script, then astro build)", built?.astro.output.slice(-3000));
    const article = (await (await fetch(`${API}/articles/${slug}`, { headers: { authorization: `Bearer ${key}` } })).json()) as import("../content-api.ts").ApiArticle;
    const kept = (folder: string) => (fs.existsSync(folder) ? fs.readdirSync(folder).sort() : []);
    check(
      JSON.stringify(kept(path.join(SITES.next, "public", "article-images"))) === JSON.stringify([`${slug}-chart-1.png`, `${slug}-cover.png`]) &&
        JSON.stringify(kept(path.join(SITES.astro, "dist", "article-images"))) === JSON.stringify([`${slug}-chart-1.png`, `${slug}-cover.png`]),
      "each site keeps its own copy of the cover and the chart",
      { next: kept(path.join(SITES.next, "public", "article-images")), astro: kept(path.join(SITES.astro, "dist", "article-images")) },
    );

    const fetchCache = path.join(SITES.next, ".next", "cache", "fetch-cache");
    const cachedAnswers = () => (fs.existsSync(fetchCache) ? fs.readdirSync(fetchCache).filter((name) => fs.readFileSync(path.join(fetchCache, name), "utf8").includes(API)) : []);
    check(cachedAnswers().length === 0, "Next.js keeps none of the API's answers in .next/cache (hosts keep that folder between builds, so the next build would show old articles)", cachedAnswers());
    await startNext();
    const asked = apiRequests.length;
    const sites = [
      { name: "Next.js", url: `${nextAt}/blog/${slug}`, index: `${nextAt}/blog`, image: `${nextAt}/article-images/${slug}-cover.png` },
      { name: "Astro", url: `${astroAt}/blog/${slug}/`, index: `${astroAt}/blog/`, image: `${astroAt}/article-images/${slug}-cover.png` },
    ];
    const pageArticle = kit.articleOf(dir, piece);
    for (const site of sites) {
      section(`${site.name}: the article in the page's HTML`);
      const got = await page(site.url);
      const found = kit.articleInPage(got.html, pageArticle);
      check(got.status === 200 && found.shows && found.readable && found.passages === found.sampled, `${site.url} answers with the article in its HTML, all ${found.sampled} passages sampled (no script needed)`, { status: got.status, found, html: got.html.slice(0, 1500) });
      const ld = /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(got.html)?.[1];
      let schema: Record<string, unknown> | null = null;
      try {
        schema = ld ? (JSON.parse(ld) as Record<string, unknown>) : null;
      } catch {
        schema = null;
      }
      check(schema?.["@type"] === "Article" && schema.headline === QUESTION && schema.datePublished === article.published && schema.mainEntityOfPage === `${nextAt}/blog/${slug}`, "its structured data, as JSON-LD in the page", ld?.slice(0, 500));
      check(
        new RegExp(`<title>${article.metaTitle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</title>`).test(got.html) &&
          got.html.includes(`content="${article.description}"`) &&
          new RegExp(`<link rel="canonical" href="${`${nextAt}/blog/${slug}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).test(got.html),
        "its title, description and canonical address",
      );
      check(got.html.includes(`src="/article-images/${slug}-cover.png"`) && got.html.includes(`src="/article-images/${slug}-chart-1.png"`), "the cover and chart point at the site's own copies");
      const image = await fetch(site.image);
      check(image.status === 200 && image.headers.get("content-type") === "image/png" && Buffer.from(await image.arrayBuffer()).subarray(1, 4).toString() === "PNG", "which the site serves");
      const index = await page(site.index);
      check(index.status === 200 && index.html.includes(`/blog/${slug}`) && index.html.includes(QUESTION), "the blog's index lists it");
      check(!got.html.includes(key) && !index.html.includes(key) && !/gak_[A-Za-z0-9_-]{43}/.test(got.html + index.html), "and no page holds the key");
    }
    check(apiRequests.length === asked, "both sites serve the pages they built: visiting them asks the API nothing (they keep working whatever happens to the account)", apiRequests.slice(asked));

    section("The daily run finds it live at each site's article address");
    {
      const address = (await api.articleAddressOf(tx, org.id))!;
      const copy = path.join(temp, "astro-brand");
      fs.cpSync(dir, copy, { recursive: true });
      const profile = path.join(copy, "profile.yaml");
      fs.writeFileSync(profile, fs.readFileSync(profile, "utf8").replace(/^site: .*$/m, `site: "${astroAt}/"`));
      for (const [name, folder, pattern, url] of [
        ["Next.js", dir, address, `${nextAt}/blog/${slug}`],
        ["Astro", copy, `${astroAt}/blog/{slug}/`, `${astroAt}/blog/${slug}/`],
      ] as const) {
        const report = await kit.runScheduled(folder, { now: at(15), envFile: null, writer: null, pageFetcher: siteFetching.sitePageFetch, articleAddress: pattern });
        const live = report.steps.filter((step) => step.job === "live");
        check(live.length === 1 && live[0].outcome === "done" && live[0].detail === `live at ${url}` && kit.loadPublish(folder, piece)?.live?.url === url, `${name}: live at ${url}, its words readable in the HTML`, report.steps);
      }
    }

    section("A page in a browser can't read the API with the key");
    {
      const browser = kit.findBrowser();
      if (!browser) {
        console.log("  skipped: no Chrome, Chromium or Edge on this computer (set ANSWERKIT_BROWSER to one)");
      } else {
        browserPage.html = `<!doctype html><html><body><p id="out">waiting</p><script>
fetch(${JSON.stringify(`${API}/articles?include=content`)}, { headers: { Authorization: ${JSON.stringify(`Bearer ${key}`)} } })
  .then(function (response) { document.getElementById("out").textContent = "answered " + response.status; })
  .catch(function (error) { document.getElementById("out").textContent = "refused: " + error.name; });
</script></body></html>`;
        const before = apiRequests.length;
        const dom = await kit.browserRenderer(browser)(`${astroAt}/browser-test.html`);
        const seen = apiRequests.slice(before);
        check(/<p id="out">refused: TypeError<\/p>/.test(dom), `${browser.name}: the page's request is refused by the browser`, dom.slice(0, 800));
        check(
          seen.length >= 1 && seen.every((item) => item.origin === astroAt && item.status === 403) && !seen.some((item) => item.method === "GET" && item.key),
          "the preflight is answered 403 with no permission, so the request with the key is never sent",
          seen,
        );
      }
    }

    section("Changed: called again, both sites rebuilt");
    {
      await stopNext();
      const draftFile = path.join(dir, "content", piece, "draft.md");
      fs.writeFileSync(draftFile, `${fs.readFileSync(draftFile, "utf8").trimEnd()}\n\nSince January, Acme Books also reconciles marketplace payouts for every shop it keeps the books of.\n`);
      const before = builds.length;
      const changed = await api.syncContentApi(tx, org.id);
      await building;
      check(Boolean(changed?.called && changed.ok) && changed!.updated.join(",") === slug && builds.length === before + 1 && builds.at(-1)!.next.code === 0 && builds.at(-1)!.astro.code === 0, "the hook is called, and both sites build again", { changed, output: builds.at(-1)?.next.output.slice(-1500) });
      await startNext();
      for (const url of [`${nextAt}/blog/${slug}`, `${astroAt}/blog/${slug}/`]) {
        check((await page(url)).html.includes("reconciles marketplace payouts"), `${url} shows the change`);
      }
      const same = await api.syncContentApi(tx, org.id);
      check(same !== null && !same.called && builds.length === before + 1, "compared again: nothing changed, no build");
    }

    section("Withdrawn: its page and images are gone");
    {
      await stopNext();
      const file = path.join(dir, "plan.json");
      const plan = JSON.parse(fs.readFileSync(file, "utf8")) as { pieces: { id: string; status: string }[] };
      plan.pieces.find((item) => item.id === piece)!.status = "dismissed";
      fs.writeFileSync(file, JSON.stringify(plan, null, 2));
      const removed = await api.syncContentApi(tx, org.id);
      await building;
      const last = builds.at(-1)!;
      check(Boolean(removed?.called) && removed!.removed.join(",") === slug && last.next.code === 0 && last.astro.code === 0, "the hook is called, and both sites build with no article (Next.js and Astro both take an empty list)", { removed, next: last.next.output.slice(-1500), astro: last.astro.output.slice(-1500) });
      await startNext();
      const nextGone = await page(`${nextAt}/blog/${slug}`);
      const astroGone = await page(`${astroAt}/blog/${slug}/`);
      check(nextGone.status === 404 && astroGone.status === 404, "its page is gone from both (404)", { next: nextGone.status, astro: astroGone.status });
      check(kept(path.join(SITES.next, "public", "article-images")).length === 0 && kept(path.join(SITES.astro, "dist", "article-images")).length === 0, "and so are its images");
    }

    database = null;
    throw new Done();
  });
} catch (error) {
  if (!(error instanceof Done)) {
    console.error(error instanceof Error ? error.stack : error);
    failures++;
  }
} finally {
  database = null;
  await stopNext();
  check(!(await portOpen(nextPort)), "next start is stopped, its port free");
  await sql?.end();
  for (const server of [apiServer, receiver, astroHost]) server.close();
  if (args.keep) console.log(`\nKept: ${temp}`);
  else fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nThe docs' Next.js and Astro examples build the article into each page's HTML, rebuilt by the hook; a browser can't read the API. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
