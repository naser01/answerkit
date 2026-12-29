/**
 * The content API and the build hook: a site whose own code
 * builds its pages reads the brand's approved articles with a key, and
 * its host's build hook is called when they change.
 *
 * - Keys: shown once, kept only as a hash, two a brand at most (also when
 *   several are made at the same moment), withdrawn at once. Portal users
 *   read only their hints, for their own brand, as client admins or
 *   managers; nobody writes from the portal.
 * - Reading: approved (and published) articles only, each brand's own;
 *   what a page needs (HTML and Markdown without the heading, each chart
 *   after its table, the cover, structured data with its dates); images
 *   as PNGs with the key; 304 when nothing changed; a request from a page
 *   in a browser refused; the per-minute limit.
 * - Settings: the article address on the brand's own site, with {slug};
 *   the build hook https and public (in production), kept sealed; its
 *   signing secret shown once.
 * - The hook: called once per change (approved, changed, removed), signed
 *   so the docs' own check (verify-hook) accepts it; a failed call is
 *   tried again by the daily run, not before. Three comparisons at the
 *   same moment call it once.
 * - Found live: the daily run finds an approved article at the article
 *   address, records it as `answerkit published` would, in the piece's
 *   history; the API then dates it from that day.
 * - A newer article with the same name, and an approved refresh of an
 *   article's page, take its place.
 *
 * Everything in the database is rolled back, except the race, which runs
 * on a test brand of its own, deleted at the end. Workspaces are deleted.
 * No AI is used.
 *
 *   npm run test:content-api
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "content-api-test-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);
// This test's own key (the server's stays out of it), and sites on this computer allowed.
process.env.CONNECTIONS_KEY = randomBytes(32).toString("base64");
delete process.env.CONNECTIONS_KEY_PREVIOUS;
process.env.CONNECTIONS_ALLOW_LOCAL = "1";

const kit = await import("@answerkit/core");
type Writer = import("@answerkit/core").Writer;
type Asker = import("@answerkit/core").Asker;
type Extractor = import("@answerkit/core").Extractor;
const { actAs } = await import("../lib/access.ts");
const { connect, connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const api = await import("../content-api.ts");
type Article = import("../content-api.ts").ApiArticle;
type HookPayload = import("../content-api.ts").HookPayload;
type Actor = import("../drafts.ts").Actor;
const drafts = await import("../drafts.ts");
const siteFetching = await import("../site-fetch.ts");
const { recordFoundLive } = await import("../runner.ts");
const { workspacesRoot } = await import("../workspaces.ts");

// The docs' own check for a hook that is the customer's endpoint, exactly as the docs give it.
const verifyFile = path.join(temp, "verify-hook.mjs");
fs.copyFileSync(path.join(import.meta.dirname, "..", "..", "content", "content-api", "shared", "verify-hook.mjs.example"), verifyFile);
const { fromContentApi } = (await import(pathToFileURL(verifyFile).href)) as { fromContentApi: (headers: Record<string, string | undefined>, body: string, secret: string) => boolean };

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2000).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
class Done extends Error {}
const outcome = (work: () => Promise<unknown> | unknown) =>
  Promise.resolve()
    .then(work)
    .then(
      () => "done",
      (error) => (error instanceof drafts.DraftRefused ? `refused: ${error.message}` : error instanceof Error ? `${error.constructor.name}: ${error.message}` : String(error)),
    );
const listen = async (server: http.Server) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
};
const production = () => {
  const was = process.env.NODE_ENV;
  (process.env as Record<string, string>).NODE_ENV = "production";
  return () => ((process.env as Record<string, string | undefined>).NODE_ENV = was);
};

/* ---------- Two brands, each with a draft (no AI: pretend assistants and writer) ---------- */

type Brand = { name: string; site: string; question: string; metaTitle: string; description: string; facts: string; table: string; marker: string };
const at = (day: number, hour = 7, minute = 0) => new Date(2026, 11, day, hour, minute);

function prepare(dir: string, brand: Brand) {
  kit.initWorkspace(dir, { site: brand.site });
  const edit = (file: string, change: (text: string) => string) => fs.writeFileSync(path.join(dir, file), change(fs.readFileSync(path.join(dir, file), "utf8")));
  edit("profile.yaml", (text) => text.replace(/^name: ""$/m, `name: "${brand.name}"`).replace(/^languages: \[\]$/m, "languages: [en]"));
  edit("questions.yaml", (text) => text.replace(/^questions: \[\]$/m, `questions:\n  - text: "${brand.question}"\n    intent: pricing`));
  edit("answerkit.yaml", (text) =>
    `${text.replace(/^answers_per_question: 2$/m, "answers_per_question: 1").replace(/^assistants:\n(?:  - .*\n)+/m, "assistants:\n  - openai-luna-web\n").replace(/^  per_week: 2$/m, "  per_week: 3")}\nkeywords:\n  research: false\n`);
  fs.writeFileSync(path.join(dir, "facts.md"), `# Facts\n\n## Prices\n\n${brand.facts}\n`);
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
const writerFor = (brand: Brand): Writer => async ({ input }) => {
  const piece = /^PIECE: (.+)$/m.exec(input)![1];
  const draft = `---
piece: ${piece}
title: "${brand.metaTitle}"
description: "${brand.description}"
slug: /guides/${piece}
language: en
format: pricing-explainer
target_questions:
  - "${brand.question}"
schema: |
  {"@context":"https://schema.org","@type":"Article","headline":"${brand.question}"}
---

# ${brand.question}

${brand.description} See our [pricing](/pricing).

## What you get

| Plan | Price |
|---|---|
${brand.table}

${Array.from({ length: 40 }, (_, index) => `${brand.marker} keeps the numbers of small shops clear for owners who sell online, item ${index}.`).join(" ")}
`;
  return { draft, changes: [], costUsd: 0.12, model: "gpt-5.6-terra" };
};

/* ---------- Stand-ins: the brand's site, and its host's build hook ---------- */

const pages = new Map<string, string>();
const siteServer = http.createServer((request, response) => {
  const page = pages.get(String(request.url));
  if (page) response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
  else response.writeHead(404, { "content-type": "text/html; charset=utf-8" }).end("<h1>Not found</h1>");
});
type HookCall = { path: string; headers: Record<string, string | undefined>; body: string; payload: HookPayload };
const calls: HookCall[] = [];
let hookStatus = 204;
const receiver = http.createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    calls.push({ path: String(request.url), headers: request.headers as Record<string, string | undefined>, body, payload: JSON.parse(body) as HookPayload });
    response.writeHead(hookStatus).end();
  });
});
const siteAt = await listen(siteServer);
const receiverAt = await listen(receiver);

/** The page a site's build makes from an article (as the examples do): all of it in the HTML. */
const pageHtml = (article: Article) =>
  `<!doctype html><html lang="${article.language}"><head><title>${article.metaTitle}</title><meta name="description" content="${article.description}">` +
  `<script type="application/ld+json">${JSON.stringify(article.schema).replace(/</g, "\\u003c")}</script></head>` +
  `<body><article><h1>${article.title}</h1>${article.cover ? `<img src="${article.cover.src}" alt="${article.cover.alt}">` : ""}${article.html}</article></body></html>`;

const ACME: Brand = {
  name: "Acme Books",
  site: `${siteAt}/`,
  question: "How much does bookkeeping cost for a small online shop?",
  metaTitle: "What bookkeeping costs an online shop | Acme Books",
  description: "Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books starts at $49 a month.",
  facts: "- Acme Books keeps the books of online shops from $49 a month [source: pricing page]\n- The Growth plan is $99 a month [source: pricing page]",
  table: "| Starter | $49 a month |\n| Growth | $99 a month |",
  marker: "Acmebooks",
};
const BOLT: Brand = {
  name: "Bolt Payroll",
  site: "https://bolt.example",
  question: "What does payroll cost for a shop with five people?",
  metaTitle: "What payroll costs a five-person shop | Bolt Payroll",
  description: "Payroll for a shop with five people usually costs a monthly fee per person. Bolt Payroll starts at $6 a person a month.",
  facts: "- Bolt Payroll runs payroll from $6 a person a month [source: pricing page]\n- The Plus plan is $9 a person a month [source: pricing page]",
  table: "| Basic | $6 a person |\n| Plus | $9 a person |",
  marker: "Boltpayroll",
};

/* ---------- The test ---------- */

const sql = await connectReady();
const today = kit.localDay(new Date());
const BASE = "http://localhost:3100/api/content/v1/articles";
let acmeDir: string | null = null;
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const tag = randomBytes(4).toString("hex");
    const person = async (label: string, organizationId: string, role: string) => {
      const [user] = await tx`insert into auth.users (id, aud, role, email) values (gen_random_uuid(), 'authenticated', 'authenticated', ${`${label}-${tag}@content-api-test.invalid`}) returning id`;
      await tx`insert into organization_members (organization_id, user_id, role) values (${organizationId}, ${user.id}, ${role})`;
      return user.id as string;
    };
    const brand = async (label: string, about: Brand) => {
      const [org] = await tx`insert into organizations (slug, name, kind, website) values (${`content-api-${label}-${tag}`}, ${`${about.name} (content API test)`}, 'client', ${about.site}) returning id, slug`;
      await tx`insert into workspaces (organization_id, plan) values (${org.id}, 'starter')`;
      const dir = path.join(workspacesRoot(), org.id);
      prepare(dir, about);
      await kit.runScheduled(dir, { ask: assistant, extract, writer: writerFor(about), fetcher: pageFetcher, now: at(7), envFile: null });
      await kit.runScheduled(dir, { ask: assistant, extract, writer: writerFor(about), fetcher: pageFetcher, now: at(10), envFile: null });
      const ready = kit.loadPlan(dir)!.pieces.filter((item) => item.status === "review" && item.kind === "new_page");
      if (!ready.length) throw new Error(`No draft waiting for ${about.name}: ${kit.loadPlan(dir)!.pieces.map((item) => `${item.id} ${item.kind} ${item.status}`).join(", ")}`);
      const admin = await person(`${label}-admin`, org.id, "client_admin");
      const piece = ready[0].id;
      return { id: org.id as string, slug: org.slug as string, dir, about, admin, actor: { userId: admin, byAgency: false } as Actor, piece, article: kit.addressName(`/guides/${piece}`) };
    };
    const A = await brand("acme", ACME);
    const B = await brand("bolt", BOLT);
    acmeDir = A.dir;
    const viewer = await person("acme-viewer", A.id, "client_viewer");
    console.log(`Two Starter brands, each with a draft waiting for review (${A.piece}, ${B.piece}); Acme's site is on this computer.`);

    /** Runs `work` as a signed-in portal user, then undoes everything it did. */
    const asUser = async <T>(userId: string, work: (db: Sql) => Promise<T>): Promise<T | Error> => {
      let result: T | Error = new Error("not run");
      await (tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> })
        .savepoint(async (sp) => {
          const db = sp as Sql;
          await actAs(db, { role: "authenticated", sub: userId });
          try {
            result = await work(db);
          } catch (error) {
            result = error as Error;
          }
          throw new Done();
        })
        .catch((error) => {
          if (!(error instanceof Done)) throw error;
        });
      return result;
    };
    const request = (suffix: string, key: string | null, headers: Record<string, string> = {}) =>
      new Request(`${BASE}${suffix}`, { headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers } });
    const list = (key: string | null, query = "", headers: Record<string, string> = {}) => api.listResponse(tx, request(query, key, headers));
    const one = (key: string | null, slug: string, query = "", headers: Record<string, string> = {}) => api.articleResponse(tx, request(`/${slug}${query}`, key, headers), slug);
    const image = (key: string | null, slug: string, file: string, headers: Record<string, string> = {}) => api.imageResponse(tx, request(`/${slug}/images/${file}`, key, headers), slug, file);
    const json = async <T>(response: Response) => (await response.json()) as T;
    type Listed = { brand: { name: string; site: string }; articles: Article[] };

    section("Keys");
    const k1 = await api.makeApiKey(tx, A.id, A.actor);
    const k2 = await api.makeApiKey(tx, A.id, A.actor);
    const kB = await api.makeApiKey(tx, B.id, B.actor);
    check(/^gak_[A-Za-z0-9_-]{43}$/.test(k1.key) && k1.key !== k2.key && k1.hint === k1.key.slice(-4), "a key is gak_ and 43 random characters; its hint is its last four");
    check((await outcome(() => api.makeApiKey(tx, A.id, A.actor))).includes("two keys at most"), "a third is refused: two a brand at most, so one can replace the other");
    const stored = await tx`select key_hash, key_hint from content_api_keys where organization_id = ${A.id}`;
    check(
      stored.length === 2 && stored.some((row) => row.key_hash === api.keyHash(k1.key)) && ![k1.key, k2.key].some((key) => JSON.stringify(stored).includes(key.slice(4, -4))),
      "only each key's hash is kept, never the key",
    );
    const keyEvents = await tx`select action, piece, detail from workspace_events where organization_id = ${A.id} and detail->>'kind' = 'api-key'`;
    check(keyEvents.length === 2 && keyEvents.every((row) => row.action === "connect" && row.piece === null) && !JSON.stringify(keyEvents).includes(k1.key.slice(4, -4)), "each key made is in the history, by its hint", keyEvents);
    const [row] = await tx`select version, articles from content_api where organization_id = ${A.id}`;
    check(row?.version === 1 && JSON.stringify(row.articles) === "{}", "the first key sets the API up: what it gives now (nothing approved yet) is the starting point", row);

    section("Who sees what");
    {
      const seen = await asUser(A.admin, (db) => db`select id, organization_id, key_hint, created_at, used_at from content_api_keys`);
      check(!(seen instanceof Error) && seen.length === 2 && seen.every((item) => item.organization_id === A.id), "Acme's client admin sees Acme's two keys, by their hints, and not Bolt's", seen instanceof Error ? seen.message : seen);
      const hashes = await asUser(A.admin, (db) => db`select key_hash from content_api_keys`);
      check(hashes instanceof Error && /permission denied/.test(hashes.message), "but never a key's hash");
      const sealed = await asUser(A.admin, (db) => db`select hook, signing, articles from content_api`);
      check(sealed instanceof Error && /permission denied/.test(sealed.message), "nor the sealed hook, its signing secret or the article fingerprints");
      const viewerSees = await asUser(viewer, (db) => db`select id from content_api_keys`);
      const viewerApi = await asUser(viewer, (db) => db`select organization_id from content_api`);
      check(!(viewerSees instanceof Error) && viewerSees.length === 0 && !(viewerApi instanceof Error) && viewerApi.length === 0, "Acme's client viewer sees no key and no settings");
      const outsider = await asUser(B.admin, (db) => db`select organization_id from content_api_keys`);
      check(!(outsider instanceof Error) && outsider.length === 1 && outsider[0].organization_id === B.id, "Bolt's admin sees only Bolt's key");
      const wrong: string[] = [];
      for (const [label, userId] of [["Acme's admin", A.admin], ["Acme's viewer", viewer], ["Bolt's admin", B.admin]] as const) {
        for (const [what, attempt] of [
          ["adds a key", (db: Sql) => db`insert into content_api_keys (organization_id, key_hash, key_hint) values (${A.id}, ${"0".repeat(64)}, 'x')`],
          ["withdraws a key", (db: Sql) => db`delete from content_api_keys where organization_id = ${A.id}`],
          ["moves a key's minute", (db: Sql) => db`update content_api_keys set minute_count = 0 where organization_id = ${A.id}`],
          ["changes the article address", (db: Sql) => db`update content_api set article_address = 'https://elsewhere.example/{slug}' where organization_id = ${A.id}`],
          ["removes the API", (db: Sql) => db`delete from content_api where organization_id = ${A.id}`],
        ] as const) {
          const result = await asUser(userId, (db) => attempt(db) as Promise<unknown>);
          const count = result instanceof Error ? 0 : ((result as { count?: number }).count ?? 1);
          if (count > 0) wrong.push(`${label} ${what}`);
        }
      }
      check(!wrong.length, "nobody writes either table from the portal: not the brand's admin, its viewer or another brand's admin", wrong);
      const view = await asUser(A.admin, (db) => api.contentApiView(db, A.id));
      check(!(view instanceof Error) && view.keys.length === 2 && view.settings?.version === 1 && view.suggestion === `${siteAt}/blog/{slug}`, "the Website page shows the admin the keys, the settings and a likely article address", view);
      const viewerView = await asUser(viewer, (db) => api.contentApiView(db, A.id));
      check(!(viewerView instanceof Error) && viewerView.settings === null && viewerView.keys.length === 0, "and shows the viewer nothing of it");
    }

    section("Reading the articles");
    {
      const before = await list(k1.key);
      check(before.status === 200 && (await json<Listed>(before)).articles.length === 0, "with only a draft waiting for review, the list is empty");
      check((await one(k1.key, A.article)).status === 404, "and the draft can't be read by its name");
      await drafts.approvePiece(tx, A.id, A.piece, A.actor, at(10, 9));

      const listed = await list(k1.key);
      const body = await json<Listed>(listed);
      const entry = body.articles[0];
      check(listed.status === 200 && body.brand.name === "Acme Books" && body.articles.length === 1 && entry.slug === A.article && !("html" in entry) && !("markdown" in entry), "approved, it is in the list: its name, title, description and dates (the rest with ?include=content)", body);
      check(
        listed.headers.get("content-type") === "application/json; charset=utf-8" && listed.headers.get("cache-control") === "private, no-cache" && listed.headers.get("vary") === "Authorization" &&
          listed.headers.get("x-robots-tag") === "noindex, nofollow" && listed.headers.get("access-control-allow-origin") === null && Boolean(listed.headers.get("etag")),
        "kept private: not cached for others, never indexed, no permission for pages in a browser, with an ETag",
        Object.fromEntries(listed.headers),
      );
      const full = await json<Listed>(await list(k1.key, "?include=content"));
      check(typeof full.articles[0]?.html === "string" && full.articles[0].html.length > 500, "?include=content gives each article in full");
      const [used] = await tx`select used_at, minute_count from content_api_keys where key_hash = ${api.keyHash(k1.key)}`;
      check(used.used_at !== null && used.minute_count === 4, "each request is counted against the key's minute, and the key shows when it was last used", used);

      const article = await json<Article>(await one(k1.key, A.article));
      const chart = `/article-images/${A.article}-chart-1.png`;
      check(article.title === ACME.question && article.metaTitle === ACME.metaTitle && article.description === ACME.description && article.language === "en" && article.url === null, "the article: its heading, its SEO title, description and language; no address until one is set", article);
      check(!/<h1/i.test(article.html) && /<table/.test(article.html) && article.html.includes(`<figure><img src="${chart}"`) && article.html.indexOf(chart) > article.html.indexOf("</table>"), "its HTML without the heading (the page shows it), the chart after its table", article.html.slice(0, 600));
      check(!article.markdown.startsWith("# ") && article.markdown.includes(`](${chart})`), "the same as Markdown");
      check(
        article.cover?.name === `${A.article}-cover.png` && article.cover.src === `/article-images/${A.article}-cover.png` && article.cover.url === `${api.apiBase()}/api/content/v1/articles/${A.article}/images/cover.png` &&
          article.images.map((item) => item.kind).join(",") === "cover,chart" && article.images.every((item) => item.alt.length > 0 && item.width > 0 && item.height > 0),
        "its cover and chart: the name to keep each under, where the HTML points, where to fetch it, its alt text and size",
        article.images,
      );
      check(
        article.published === today && article.modified === today && article.schema?.["@type"] === "Article" && article.schema.headline === ACME.question && article.schema.datePublished === today && article.schema.mainEntityOfPage === undefined,
        "its structured data, with the dates it left out filled in",
        { published: article.published, modified: article.modified, schema: article.schema },
      );

      const etag = listed.headers.get("etag")!;
      const unchanged = await list(k1.key, "", { "if-none-match": etag });
      check(unchanged.status === 304 && (await unchanged.text()) === "", "asked again with its ETag, nothing changed: 304, no body");
      const cdn = await json<Article>(await one(k1.key, A.article, "?images=https://cdn.acme.example/media/"));
      const atRoot = await json<Article>(await one(k1.key, A.article, "?images=/"));
      check(
        cdn.cover?.src === `https://cdn.acme.example/media/${A.article}-cover.png` && cdn.html.includes(`https://cdn.acme.example/media/${A.article}-chart-1.png`) && atRoot.cover?.src === `/${A.article}-cover.png`,
        "?images= says where the site keeps them (a folder of the site, or an https address)",
      );
      for (const bad of ["javascript:alert(1)", "/no-slash", "http://cdn.acme.example/", "//evil.example/"]) {
        check((await one(k1.key, A.article, `?images=${encodeURIComponent(bad)}`)).status === 400, `?images=${bad} is refused`);
      }

      const png = await image(k1.key, A.article, "cover.png");
      const bytes = Buffer.from(await png.arrayBuffer());
      check(png.status === 200 && png.headers.get("content-type") === "image/png" && bytes.subarray(1, 4).toString() === "PNG" && Number(png.headers.get("content-length")) === bytes.length, "the cover as a PNG, with the key");
      check((await image(k1.key, A.article, "chart-1.png")).status === 200, "and the chart");
      check((await image(k1.key, A.article, "cover.png", { "if-none-match": png.headers.get("etag")! })).status === 304, "an image already kept: 304");
      check((await image(null, A.article, "cover.png")).status === 401, "without the key, no image");
      for (const file of ["cover.svg", "chart-9.png", "../plan.json", "..%2Fplan.json", "profile.yaml"]) check((await image(k1.key, A.article, file)).status === 404, `${file}: 404`);

      const noKey = await list(null);
      check(noKey.status === 401 && /Bearer realm="articles"/.test(noKey.headers.get("www-authenticate") ?? ""), "no key: 401, saying how to send one");
      check((await list("not-a-key")).status === 401 && (await list(`gak_${randomBytes(32).toString("base64url")}`)).status === 401, "a made-up key, of any shape: 401");
      check((await api.listResponse(tx, new Request(BASE, { headers: { authorization: `Basic ${k1.key}` } }))).status === 401, "a key sent any other way than as a bearer token: 401");
      const fromPage = await list(k1.key, "", { origin: "https://acme.example" });
      check(fromPage.status === 403 && fromPage.headers.get("access-control-allow-origin") === null && (await fromPage.text()).includes("not for pages in a browser"), "a request from a page in a browser (it carries an Origin): 403, with no permission given, even with a good key");
      const preflight = api.refusedFromBrowser();
      check(preflight.status === 403 && preflight.headers.get("access-control-allow-origin") === null && preflight.headers.get("access-control-allow-headers") === null, "a browser's preflight: 403, nothing allowed");
    }

    section("Each brand's own");
    {
      const waiting = await json<Listed>(await list(kB.key));
      check(waiting.brand.name === "Bolt Payroll" && waiting.articles.length === 0, "Bolt's key: Bolt's list, empty while its draft waits");
      await drafts.approvePiece(tx, B.id, B.piece, B.actor, at(10, 9));
      const bolt = await json<Listed>(await list(kB.key, "?include=content"));
      check(bolt.articles.length === 1 && bolt.articles[0].slug === B.article && bolt.articles[0].html.includes(BOLT.marker) && !JSON.stringify(bolt).includes(ACME.marker), "approved, Bolt's key reads Bolt's article, nothing of Acme's");
      const acme = await json<Listed>(await list(k1.key, "?include=content"));
      check(acme.articles.length === 1 && !JSON.stringify(acme).includes(BOLT.marker), "and Acme's key nothing of Bolt's");
      check(
        (await one(kB.key, A.article)).status === 404 && (await one(k1.key, B.article)).status === 404 && (await image(kB.key, A.article, "cover.png")).status === 404,
        "another brand's article or image, asked for by name: 404",
      );
    }

    section("The per-minute limit, and withdrawing a key");
    {
      await tx`update content_api_keys set minute = date_trunc('minute', now()), minute_count = ${api.PER_MINUTE} where key_hash = ${api.keyHash(k2.key)}`;
      const limited = await list(k2.key);
      const wait = Number(limited.headers.get("retry-after"));
      check(limited.status === 429 && wait >= 1 && wait <= 60, `over ${api.PER_MINUTE} requests in a minute: 429, saying when to try again`, { status: limited.status, wait });
      check((await list(k1.key)).status === 200, "the brand's other key is counted on its own");
      await tx`update content_api_keys set minute_count = 0 where key_hash = ${api.keyHash(k2.key)}`;

      const [first] = await tx`select id from content_api_keys where key_hash = ${api.keyHash(k1.key)}`;
      check((await outcome(() => api.withdrawApiKey(tx, B.id, first.id, B.actor))).includes("no such key"), "another brand can't withdraw Acme's key, even by its id");
      await api.withdrawApiKey(tx, A.id, first.id, A.actor);
      check((await list(k1.key)).status === 401 && (await image(k1.key, A.article, "cover.png")).status === 401, "withdrawn, the key is refused at once");
      check((await list(k2.key)).status === 200, "the other key still reads");
      check((await outcome(() => api.withdrawApiKey(tx, A.id, first.id, A.actor))).includes("no such key"), "withdrawing it twice says so");
      const replaced = await api.makeApiKey(tx, A.id, A.actor);
      check((await list(replaced.key)).status === 200, "and one can be made in its place");
      const withdrawn = await tx`select detail from workspace_events where organization_id = ${A.id} and action = 'disconnect' and detail->>'kind' = 'api-key'`;
      check(withdrawn.length === 1 && withdrawn[0].detail.hint === k1.hint, "in the history, by its hint");
    }

    section("Where the articles live, and the build hook");
    let signing = "";
    {
      const refused = async (input: { articleAddress: string; hook?: string }, expected: RegExp, why: string) => {
        const result = await outcome(() => api.saveContentApi(tx, A.id, { hook: "", ...input }, A.actor));
        check(result.startsWith("refused") && expected.test(result), `refused: ${why}`, result);
      };
      await refused({ articleAddress: "https://elsewhere.example/blog/{slug}" }, /isn't on 127\.0\.0\.1, your brand's website/, "an article address on another site");
      await refused({ articleAddress: `${siteAt}/blog/` }, /Put \{slug\} once/, "one without {slug}");
      await refused({ articleAddress: `${siteAt}/{slug}/{slug}` }, /Put \{slug\} once/, "one with {slug} twice");
      await refused({ articleAddress: `${siteAt}/blog?p={slug}` }, /Leave out user names, \? and #/, "{slug} in the query");
      await refused({ articleAddress: "{slug}" }, /full address/, "one that isn't an address");
      const restore = production();
      try {
        for (const [address, expected, why] of [
          ["http://api.netlify.com/build_hooks/abc", /must start with https/, "a hook that isn't https"],
          ["https://169.254.169.254/latest/meta-data", /domain name/, "an IP address (the cloud's metadata service)"],
          ["https://api.netlify.com:8443/build_hooks/abc", /without a port/, "another port"],
          ["https://user:pass@api.netlify.com/build_hooks/abc", /user name and password/, "a sign-in in the address"],
          ["https://api.netlify.com/build_hooks/abc#x", /Leave out the #/, "a #"],
          ["https://localtest.me/build", /private network|doesn't resolve/, "a name that points inside a private network"],
          ["not an address", /full address/, "not an address"],
        ] as const) {
          const result = await outcome(() => api.checkHookAddress(address));
          check(result.startsWith("refused") && expected.test(result), `in production, refused: ${why}`, result);
        }
      } finally {
        restore();
      }
      check((await tx`select hook from content_api where organization_id = ${A.id}`)[0].hook === null, "nothing refused was saved");

      const hookUrl = `${receiverAt}/hook`;
      const saved = await api.saveContentApi(tx, A.id, { articleAddress: `${siteAt}/blog/{slug}`, hook: hookUrl }, A.actor);
      signing = saved.signing!;
      check(/^whsec_[A-Za-z0-9+/]{43}=$/.test(signing) && saved.address === `${siteAt}/blog/{slug}` && saved.hookHint === `${new URL(receiverAt).host} …hook`, "saved: the address, the hook's hint, and its signing secret (shown this once)", saved);
      const [raw] = await tx`select hook, signing, hook_hint from content_api where organization_id = ${A.id}`;
      check(/^v1\./.test(raw.hook) && /^v1\./.test(raw.signing) && !raw.hook.includes(receiverAt) && !raw.signing.includes(signing.slice(6, 30)), "the hook and its secret are kept sealed");
      const events = await tx`select detail from workspace_events where organization_id = ${A.id} and detail->>'kind' = 'api'`;
      check(events.length === 1 && !JSON.stringify(events).includes(hookUrl) && !JSON.stringify(events).includes(signing.slice(6, 30)), "in the history, without the hook's address or secret", events);
      const view = await asUser(A.admin, (db) => api.contentApiView(db, A.id));
      check(!(view instanceof Error) && view.settings?.articleAddress === `${siteAt}/blog/{slug}` && view.settings.hookHint === saved.hookHint && !JSON.stringify(view).includes(hookUrl), "the Website page shows the address and the hook's hint, never the hook");

      const kept = await api.saveContentApi(tx, A.id, { articleAddress: `${siteAt}/blog/{slug}`, hook: "" }, A.actor);
      const [after] = await tx`select hook, signing from content_api where organization_id = ${A.id}`;
      check(kept.signing === null && kept.hookHint === saved.hookHint && after.hook === raw.hook && after.signing === raw.signing, "saved again with the hook left blank: kept, its secret not shown again");
      const same = await api.saveContentApi(tx, A.id, { articleAddress: `${siteAt}/blog/{slug}`, hook: hookUrl }, A.actor);
      check(same.signing === null, "the same hook entered again keeps its secret (the endpoint needn't change)");
      check((await outcome(() => api.testHook(tx, B.id))).includes("Save a build hook first"), "a brand with no hook has nothing to test");
    }

    section("The hook is called once per change");
    {
      const sync = (options: { retry?: boolean } = {}) => api.syncContentApi(tx, A.id, options);
      const first = await sync();
      const call = calls[0];
      check(
        Boolean(first?.changed && first.called && first.ok) && first!.added.join(",") === A.article && calls.length === 1 && call.path === "/hook" && call.payload.type === "articles.changed" && call.payload.version === 2 &&
          call.payload.added.join(",") === A.article && call.payload.api === `${api.apiBase()}/api/content/v1/articles`,
        "the approved article is new: the hook is called, once, saying what was added",
        { first, payload: call?.payload },
      );
      check(
        fromContentApi(call.headers, call.body, signing) && /^msg_/.test(call.headers["webhook-id"] ?? "") && Math.abs(Number(call.headers["webhook-timestamp"]) - Date.now() / 1000) < 60 && call.headers["webhook-signature"]?.startsWith("v1,") === true,
        "signed the Standard Webhooks way: the docs' own check accepts it",
        call.headers,
      );
      const otherSecret = `whsec_${randomBytes(32).toString("base64")}`;
      check(
        !fromContentApi(call.headers, call.body.replace(A.article, "something-else"), signing) && !fromContentApi(call.headers, call.body, otherSecret) &&
          !fromContentApi({ ...call.headers, "webhook-timestamp": String(Math.floor(Date.now() / 1000) - 600) }, call.body, signing),
        "and refuses an altered body, another secret, or a call ten minutes old",
      );
      const again = await sync();
      check(again !== null && !again.changed && !again.called && calls.length === 1, "compared again with nothing changed: not called");
      const daily = await sync({ retry: true });
      check(daily !== null && !daily.called && calls.length === 1, "nor by the daily run, while its last call worked");

      const draftFile = path.join(A.dir, "content", A.piece, "draft.md");
      const original = fs.readFileSync(draftFile, "utf8");
      fs.writeFileSync(draftFile, `${original.trimEnd()}\n\nA closing line, added after approval.\n`);
      const edited = await sync();
      check(edited?.updated.join(",") === A.article && edited.called && calls.length === 2 && calls[1].payload.updated.join(",") === A.article && calls[1].payload.version === 3, "its text changed: called again, saying what was updated", edited);
      const changed = await json<Article>(await one(k2.key, A.article));
      check(changed.markdown.includes("A closing line") && changed.modified === today, "the API gives the new text, modified today");

      const setStatus = (id: string, status: string) => {
        const file = path.join(A.dir, "plan.json");
        const plan = JSON.parse(fs.readFileSync(file, "utf8")) as { pieces: { id: string; status: string }[] };
        plan.pieces.find((item) => item.id === id)!.status = status;
        fs.writeFileSync(file, JSON.stringify(plan, null, 2));
      };
      setStatus(A.piece, "dismissed");
      const gone = await sync();
      check(gone?.removed.join(",") === A.article && calls.length === 3 && calls[2].payload.removed.join(",") === A.article, "no longer given (dismissed in the kit): called, saying what was removed", gone);
      check((await one(k2.key, A.article)).status === 404, "and the API no longer gives it");
      setStatus(A.piece, "approved");
      const back = await sync();
      check(back?.added.join(",") === A.article && calls.length === 4, "approved again: added again");

      hookStatus = 500;
      fs.writeFileSync(draftFile, `${fs.readFileSync(draftFile, "utf8").trimEnd()}\n\nOne more line.\n`);
      const failed = await sync();
      check(Boolean(failed?.called) && failed!.ok === false && /answered 500/.test(failed!.detail ?? "") && calls.length === 5, "the host answers 500: the call failed, and says so", failed);
      const view = await asUser(A.admin, (db) => api.contentApiView(db, A.id));
      check(!(view instanceof Error) && view.settings?.hookOk === false && /500/.test(view.settings.hookDetail ?? "") && view.settings.hookCalledAt !== null, "the Website page shows the failed call");
      const notYet = await sync();
      check(notYet !== null && !notYet.called && calls.length === 5, "compared again after an approval, it isn't called again");
      const retried = await sync({ retry: true });
      check(
        Boolean(retried?.called) && !retried!.changed && retried!.ok === false && calls.length === 6 && calls[5].payload.version === failed!.version && calls[5].payload.added.length + calls[5].payload.updated.length + calls[5].payload.removed.length === 0,
        "the daily run calls it again (the same version, no lists)",
        retried,
      );
      hookStatus = 204;
      const recovered = await sync({ retry: true });
      check(Boolean(recovered?.called && recovered.ok) && calls.length === 7, "the next day the host answers: called, and it worked");
      const settled = await sync({ retry: true });
      check(settled !== null && !settled.called && calls.length === 7, "after which the daily run calls it no more");

      const tested = await api.testHook(tx, A.id);
      check(tested.ok && calls.length === 8 && calls[7].payload.type === "test" && fromContentApi(calls[7].headers, calls[7].body, signing), "a test call: type test, signed the same way");
      const renewed = await api.newSigningSecret(tx, A.id, A.actor);
      await api.testHook(tx, A.id);
      check(renewed !== signing && fromContentApi(calls[8].headers, calls[8].body, renewed) && !fromContentApi(calls[8].headers, calls[8].body, signing), "a new signing secret signs from then on; the old one no longer checks");
      signing = renewed;
    }

    section("Found live at the article address (the daily run)");
    {
      const url = `${siteAt}/blog/${A.article}`;
      const article = await json<Article>(await one(k2.key, A.article));
      check(article.url === url && article.schema?.mainEntityOfPage === url, "with the address set, each article has its address, in its structured data too");
      check((await api.articleAddressOf(tx, A.id)) === `${siteAt}/blog/{slug}`, "and the daily run is given the pattern");
      pages.set(`/blog/${A.article}`, pageHtml(article));
      const address = (await api.articleAddressOf(tx, A.id))!;
      const tuesday = await kit.runScheduled(A.dir, { now: at(15), envFile: null, writer: null, pageFetcher: siteFetching.sitePageFetch, articleAddress: address });
      const live = tuesday.steps.filter((step) => step.job === "live").map(({ job, piece, outcome: result, detail }) => ({ job, piece, outcome: result, detail }));
      check(JSON.stringify(live) === JSON.stringify([{ job: "live", piece: A.piece, outcome: "done", detail: `live at ${url}` }]), "the run opens the article's address, finds it there and records it as live", tuesday.steps);
      const record = kit.loadPublish(A.dir, A.piece);
      check(record?.live?.url === url && record.live.date === "2026-12-15" && record.rechecks.length === 3 && kit.loadPlan(A.dir)!.pieces.find((item) => item.id === A.piece)!.status === "published", "dated that day, its re-checks from then, the plan saying published", record);
      await recordFoundLive(tx, A.id, A.dir, tuesday.steps);
      const history = await tx`select actor, action, piece, detail from workspace_events where organization_id = ${A.id} and action = 'live'`;
      check(history.length === 1 && history[0].actor === null && history[0].piece === A.piece && history[0].detail.by === "run" && history[0].detail.url === url, "in the piece's history, by the daily run", history);
      const dated = await json<Article>(await one(k2.key, A.article));
      check(dated.published === "2026-12-15" && dated.schema?.datePublished === "2026-12-15", "the API now dates it from the day it went live", { published: dated.published, schema: dated.schema });
      const quiet = await api.syncContentApi(tx, A.id);
      check(quiet !== null && !quiet.changed && !quiet.called, "published, it's the same article: the hook isn't called");
      const wednesday = await kit.runScheduled(A.dir, { now: at(16), envFile: null, writer: null, pageFetcher: siteFetching.sitePageFetch, articleAddress: address });
      check(!wednesday.steps.some((step) => step.job === "live"), "a page found isn't looked for again");
      const screen = await asUser(A.admin, (db) => drafts.loadPieceScreen(db, A.slug, A.piece, null));
      check(!(screen instanceof Error) && screen?.site.api?.url === url && screen.site.live?.url === url, "the piece's page shows its address on the site, and that it's live", screen instanceof Error ? screen.message : screen?.site);
      const viewerScreen = await asUser(viewer, (db) => drafts.loadPieceScreen(db, A.slug, A.piece, null));
      check(!(viewerScreen instanceof Error) && viewerScreen !== null && viewerScreen.site.api === null, "the viewer's page says nothing of the API");
    }

    section("A newer article with the same name, and a refresh of an article's page");
    {
      const planFile = path.join(A.dir, "plan.json");
      const planBefore = fs.readFileSync(planFile, "utf8");
      const plan = JSON.parse(planBefore) as { pieces: (import("@answerkit/core").Piece)[] };
      const base = plan.pieces.find((item) => item.id === A.piece)!;
      const later = (minutes: number) => new Date(Date.parse(base.updatedAt) + minutes * 60_000).toISOString();
      const copy = (id: string, heading: string) => {
        fs.cpSync(path.join(A.dir, "content", A.piece), path.join(A.dir, "content", id), { recursive: true });
        const file = path.join(A.dir, "content", id, "draft.md");
        fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(`# ${ACME.question}`, `# ${heading}`));
      };
      copy("second-take", `${ACME.question} (a second take)`);
      plan.pieces.push({ ...base, id: "second-take", fingerprint: `${base.fingerprint}:2`, status: "approved", updatedAt: later(1) });
      fs.writeFileSync(planFile, JSON.stringify(plan, null, 2));
      const twice = await json<Listed>(await list(k2.key));
      check(twice.articles.length === 1 && twice.articles[0].slug === A.article && twice.articles[0].title.endsWith("(a second take)"), "two approved articles with the same name: the newer is given", twice.articles);
      copy("refresh-it", `${ACME.question} (refreshed)`);
      copy("refresh-other", "Our pricing, refreshed");
      plan.pieces.push({ ...base, id: "refresh-it", kind: "refresh", fingerprint: `page:${siteAt}/blog/${A.article}/`, page: `${siteAt}/blog/${A.article}/`, status: "approved", updatedAt: later(2) });
      plan.pieces.push({ ...base, id: "refresh-other", kind: "refresh", fingerprint: `page:${siteAt}/pricing`, page: `${siteAt}/pricing`, status: "approved", updatedAt: later(3) });
      fs.writeFileSync(planFile, JSON.stringify(plan, null, 2));
      const refreshed = await json<Listed>(await list(k2.key));
      check(refreshed.articles.length === 1 && refreshed.articles[0].slug === A.article && refreshed.articles[0].title.endsWith("(refreshed)"), "an approved refresh of the article's page takes its place, under its name; a refresh of another page isn't an article", refreshed.articles);
      fs.writeFileSync(planFile, planBefore);
      for (const id of ["second-take", "refresh-it", "refresh-other"]) fs.rmSync(path.join(A.dir, "content", id), { recursive: true });
    }

    section("Removing the hook, then the API");
    {
      const before = calls.length;
      const unhooked = await api.saveContentApi(tx, A.id, { articleAddress: `${siteAt}/blog/{slug}`, hook: "", removeHook: true }, A.actor);
      const [raw] = await tx`select hook, signing, hook_hint, hook_ok from content_api where organization_id = ${A.id}`;
      check(unhooked.hookHint === null && raw.hook === null && raw.signing === null && raw.hook_hint === null && raw.hook_ok === null, "the hook removed: its address and secret are gone");
      const draftFile = path.join(A.dir, "content", A.piece, "draft.md");
      fs.writeFileSync(draftFile, `${fs.readFileSync(draftFile, "utf8").trimEnd()}\n\nA last line.\n`);
      const quiet = await api.syncContentApi(tx, A.id, { retry: true });
      check(quiet?.changed === true && !quiet.called && calls.length === before, "a change is still kept, and nothing is called");

      await api.removeContentApi(tx, A.id, A.actor);
      const [{ settings, keys }] = await tx`select (select count(*)::int from content_api where organization_id = ${A.id}) as settings, (select count(*)::int from content_api_keys where organization_id = ${A.id}) as keys`;
      check(settings === 0 && keys === 0, "removed: its settings and every key are deleted");
      check((await list(k2.key)).status === 401 && (await list(kB.key)).status === 200, "Acme's key is refused at once; Bolt's still reads");
      const removed = await tx`select detail from workspace_events where organization_id = ${A.id} and action = 'disconnect' and detail->>'kind' = 'api'`;
      check(removed.length === 1 && removed[0].detail.keys === 2, "in the history, with the number of keys it ended");
      check((await outcome(() => api.removeContentApi(tx, A.id, A.actor))).includes("isn't set up") && (await api.syncContentApi(tx, A.id)) === null, "removing it again says so, and nothing is compared for it");
      check((await api.articleAddressOf(tx, A.id)) === null, "and the daily run no longer looks for its articles");
    }

    throw new Done();
  });
} catch (error) {
  if (!(error instanceof Done)) {
    console.error(error instanceof Error ? error.stack : error);
    failures++;
  }
}

/* ---------- At the same moment: committed, on a test brand of its own, deleted after ---------- */

const pool = connect({ max: 4 });
let raceId: string | null = null;
try {
  section("At the same moment (on a test brand of its own, deleted after)");
  const [org] = await pool`insert into organizations (slug, name, kind, website) values (${`content-api-race-${randomBytes(4).toString("hex")}`}, 'Race (content API test)', 'client', ${siteAt}) returning id`;
  raceId = org.id as string;
  await pool`insert into workspaces (organization_id, plan) values (${raceId}, 'starter')`;
  if (!acmeDir) throw new Error("The brands weren't made, so there's nothing to race with.");
  // Acme's workspace as the test left it: one published article.
  fs.cpSync(acmeDir, path.join(workspacesRoot(), raceId), { recursive: true });
  const robot = drafts.RUN_ACTOR as unknown as Actor;
  const made = await Promise.all(Array.from({ length: 4 }, () => outcome(() => api.makeApiKey(pool, raceId!, robot))));
  const [{ n }] = await pool`select count(*)::int as n from content_api_keys where organization_id = ${raceId}`;
  check(made.filter((result) => result === "done").length === 2 && n === 2 && made.filter((result) => result.includes("two keys at most")).length === 2, "four keys made at the same moment: two kept, two refused", made);
  await api.saveContentApi(pool, raceId, { articleAddress: "", hook: `${receiverAt}/race` }, robot);
  await pool`update content_api set articles = '{}'::jsonb where organization_id = ${raceId}`;
  const before = calls.length;
  const results = await Promise.all([1, 2, 3].map(() => api.syncContentApi(pool, raceId!)));
  check(
    results.filter((result) => result?.called).length === 1 && results.filter((result) => result?.changed).length === 1 && calls.length === before + 1 && calls.at(-1)?.path === "/race",
    "three comparisons at the same moment: the change is kept once, and the hook called once",
    results,
  );
} catch (error) {
  console.error(error instanceof Error ? error.stack : error);
  failures++;
} finally {
  if (raceId) await pool`delete from organizations where id = ${raceId}`;
  await pool.end();
  await sql.end();
  siteServer.close();
  receiver.close();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nThe API gives each brand's approved articles to its own key only, and the build hook is called once per change. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
