/**
 * Website connections: a brand's WordPress, Webflow or GitHub
 * sign-in is kept sealed, can't be read back by anyone, and approved
 * drafts reach the site as drafts.
 *
 * - Sealing: a sealed sign-in opens only with this server's key, for its
 *   own brand and kind of site; an altered one doesn't open; the key can
 *   be changed without losing anything.
 * - Site addresses: only https on the usual port, never a private
 *   address, and redirects aren't followed (the sign-in goes only where
 *   the client said).
 * - Saving: the sign-in is checked with the site first; a wrong one
 *   isn't kept. In the database it is sealed, and portal users can't
 *   read it at all, not even the brand's own admins; only client admins
 *   and managers see the connection's other details.
 * - Sending: an approved draft goes to Webflow (its API stood in for), to
 *   a repository as a pull request (a local repository standing in for
 *   GitHub's, and GitHub's API stood in for) and as a Word document,
 *   through the kit's own publishPiece; the workspace holds no sign-in
 *   afterwards, and the temporary copy of the repository is gone.
 * - A real WordPress on this machine (Docker): connect, send, send again
 *   (the same draft post is updated), check, send a test draft (it arrives
 *   and is taken back out, nothing left), remove. Skipped, and said, when
 *   Docker isn't running. Webflow's test draft against its stand-in.
 * - Scheduled runs send approved drafts to the connected sites too.
 * - Pages found live: a pull request merged (GitHub's API
 *   stood in for), the next day's run finds the post in the site's
 *   sitemap (a site on this computer), opens it and records it exactly as
 *   `answerkit published` would, in the piece's history by the run. An
 *   address given by hand is checked first: another site's, a page that
 *   isn't the article, one that sends visitors elsewhere, are refused.
 *   With Docker: the WordPress post published there is found the same way,
 *   and isn't sent again (it would become a draft).
 * - Images: the draft's cover and chart go with it. WordPress
 *   gets them in its media library with their alt text, the cover as the
 *   featured image; Webflow as site assets (the file to the upload address
 *   Webflow returns, exactly as returned, without the token), the cover in
 *   its main image field; the repository beside the post; the Word
 *   download has them in it. Sending again uploads nothing twice. Uploads
 *   follow the same address rules as every request to a client's site.
 *
 * Everything in the database is rolled back; the workspaces are deleted.
 * No AI is used.
 *
 *   npm run test:connections [-- --keep-wordpress]
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { instance } from "../../instance.config.ts";

const { values: args } = parseArgs({ options: { "keep-wordpress": { type: "boolean", default: false } } });
const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "connections-test-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);
// This test's own key (the server's stays out of it), and a WordPress on this machine allowed.
const testKey = () => randomBytes(32).toString("base64");
process.env.CONNECTIONS_KEY = testKey();
delete process.env.CONNECTIONS_KEY_PREVIOUS;
process.env.CONNECTIONS_ALLOW_LOCAL = "1";

const kit = await import("@answerkit/core");
type Writer = import("@answerkit/core").Writer;
type Asker = import("@answerkit/core").Asker;
type Extractor = import("@answerkit/core").Extractor;
const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const connections = await import("../connections.ts");
const drafts = await import("../drafts.ts");
const secrets = await import("../secrets.ts");
const siteFetching = await import("../site-fetch.ts");
const { hostedSettingsYaml, PLANS } = await import("../plans.ts");
const { crawlRules, recordFoundLive } = await import("../runner.ts");
const { workspacesRoot } = await import("../workspaces.ts");
const wordpress = await import("./wordpress.ts");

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

/* ---------- A workspace with an approved draft (no AI: pretend assistants and writer) ---------- */

const QUESTION = "How much does bookkeeping cost for a small online shop?";
const at = (day: number, hour = 7, minute = 0) => new Date(2026, 11, day, hour, minute);

function prepare(dir: string) {
  kit.initWorkspace(dir, { site: "https://acme.example" });
  const edit = (file: string, change: (text: string) => string) => fs.writeFileSync(path.join(dir, file), change(fs.readFileSync(path.join(dir, file), "utf8")));
  edit("profile.yaml", (text) => text.replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^languages: \[\]$/m, "languages: [en]"));
  edit("questions.yaml", (text) => text.replace(/^questions: \[\]$/m, `questions:\n  - text: "${QUESTION}"\n    intent: pricing`));
  edit("answerkit.yaml", (text) =>
    `${text.replace(/^answers_per_question: 2$/m, "answers_per_question: 1").replace(/^assistants:\n(?:  - .*\n)+/m, "assistants:\n  - openai-luna-web\n").replace(/^  per_week: 2$/m, "  per_week: 3")}\nkeywords:\n  research: false\n`);
  fs.writeFileSync(path.join(dir, "facts.md"), "# Facts\n\n## Prices\n\n- Acme Books keeps the books of online shops from $49 a month [source: pricing page]\n- The Growth plan is $99 a month [source: pricing page]\n");
}
const ask: Asker = async (surface) => ({
  model: surface.model,
  text: "Bolt Ledger is a common choice for online shops.",
  citations: [{ url: "https://bolt.example/pricing", domain: "bolt.example", title: "Bolt pricing" }],
  usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, reasoningTokens: 0 },
  searchCalls: 1,
  costUsd: 0.02,
  costSource: "estimate",
  latencyMs: 1,
  raw: {},
});
const extract: Extractor = async () => ({ costUsd: 0.001, mentions: [{ name: "Bolt Ledger", kind: "software", recommended: true, snippet: "" }] });
const pageFetcher = async (url: string) => ({ url, html: "<html><head><title>Bolt pricing</title></head><body><main><h1>Bolt pricing</h1><p>Bolt Ledger costs $59 a month.</p></main></body></html>" });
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

/** Every file of a workspace, as text, to look for a sign-in in. */
function workspaceText(dir: string) {
  let text = "";
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else text += `\n${full}\n${fs.readFileSync(full).toString("latin1")}`;
    }
  };
  walk(dir);
  return text;
}
const holdsAny = (text: string, secret: string) => [secret, secret.replace(/\s+/g, ""), Buffer.from(secret).toString("base64")].some((form) => text.includes(form));

/* ---------- Stand-ins for Webflow's and GitHub's APIs ---------- */

const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Call = { url: string; method: string; authorization: string; body: unknown };
const UPLOAD_URL = "https://webflow-prod-assets.s3.amazonaws.com/";
function webflowApi(token: string, collections = [{ id: "a".repeat(24), displayName: "Blog Posts" }, { id: "b".repeat(24), displayName: "Team" }], options: { assets?: boolean; uploadUrl?: string } = {}) {
  const calls: Call[] = [];
  const assets = new Map<string, { id: string; hostedUrl: string; fileHash: string; altText?: string }>();
  const fetcher = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const authorization = String(new Headers(init.headers).get("authorization") ?? "");
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, authorization, body });
    if (authorization !== `Bearer ${token}`) return respond(401, { message: "Unauthorized" });
    const route = url.replace("https://api.webflow.com/v2", "");
    if (route === "/sites") return respond(200, { sites: [{ id: "site1", displayName: "Acme" }] });
    if (route === "/sites/site1/collections") return respond(200, { collections });
    // Assets: the token's permission decides; the metadata first, the file to the address returned.
    if (route.startsWith("/sites/site1/assets") || route.startsWith("/assets/")) {
      if (options.assets === false) return respond(403, { message: "missing scopes: assets:read, assets:write" });
      if (route === "/sites/site1/assets?limit=1") return respond(200, { assets: [] });
      if (route === "/sites/site1/assets" && method === "POST") {
        const id = `asset${assets.size + 1}${randomBytes(3).toString("hex")}`;
        const hostedUrl = `https://cdn.prod.website-files.com/site1/${id}_${body.fileName}`;
        assets.set(id, { id, hostedUrl, fileHash: body.fileHash });
        return respond(202, {
          id,
          uploadUrl: options.uploadUrl ?? UPLOAD_URL,
          uploadDetails: { acl: "public-read", bucket: "webflow-prod-assets", key: `site1/${id}_${body.fileName}`, Policy: "cG9saWN5", "X-Amz-Signature": "c2ln", success_action_status: "201", "content-type": "image/png" },
          hostedUrl,
        });
      }
      const asset = assets.get(route.replace("/assets/", ""));
      if (!asset) return respond(404, { message: "Requested resource not found" });
      if (method === "PATCH") asset.altText = body.altText;
      return respond(200, asset);
    }
    const collection = collections.find((item) => route.startsWith(`/collections/${item.id}`));
    if (collection && route === `/collections/${collection.id}`) {
      return respond(200, {
        id: collection.id,
        displayName: collection.displayName,
        fields: [
          { slug: "name", type: "PlainText", isRequired: true },
          { slug: "slug", type: "PlainText", isRequired: true },
          { slug: "post-body", displayName: "Post Body", type: "RichText" },
          { slug: "post-summary", displayName: "Post Summary", type: "PlainText" },
          { slug: "main-image", displayName: "Main Image", type: "Image" },
        ],
      });
    }
    if (collection && route === `/collections/${collection.id}/items`) return respond(202, { id: "item-1" });
    if (collection && route === `/collections/${collection.id}/items/item-1`) return respond(200, { id: "item-1" });
    return respond(404, { message: `no ${route}` });
  }) as typeof fetch;
  return { calls, fetcher, assets };
}

/** Amazon S3 standing in for Webflow's storage: what reached it, field by field. */
function storage() {
  const uploads: { url: string; keys: string[]; file: Buffer; authorization: string | null }[] = [];
  const upload = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const form = init.body as FormData;
    const file = form.get("file") as Blob;
    uploads.push({ url: String(input), keys: [...form.keys()], file: Buffer.from(await file.arrayBuffer()), authorization: new Headers(init.headers).get("authorization") });
    return new Response("", { status: 201 });
  }) as typeof fetch;
  return { uploads, upload };
}

function githubApi(token: string, repository: string) {
  const calls: Call[] = [];
  const fetcher = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const authorization = String(new Headers(init.headers).get("authorization") ?? "");
    calls.push({ url, method: init.method ?? "GET", authorization, body: init.body ? JSON.parse(String(init.body)) : null });
    if (authorization !== `Bearer ${token}`) return respond(401, { message: "Bad credentials" });
    if (url === `https://api.github.com/repos/${repository}`) return respond(200, { full_name: repository, default_branch: "main", private: true, permissions: { push: true } });
    if (url === `https://api.github.com/repos/${repository}/pulls` && init.method === "POST") return respond(201, { html_url: `https://github.com/${repository}/pull/7` });
    return respond(404, { message: "Not Found" });
  }) as typeof fetch;
  return { calls, fetcher };
}

const git = (cwd: string, ...gitArgs: string[]) => spawnSync("git", ["-C", cwd, ...gitArgs], { encoding: "utf8", windowsHide: true });

/** A local repository standing in for the site's on GitHub: two posts on main. */
function siteRepository() {
  const bare = path.join(temp, "site.git");
  const work = path.join(temp, "site-work");
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  spawnSync("git", ["init", "-q", "-b", "main", work]);
  for (const [key, value] of [["user.email", "owner@acme.example"], ["user.name", "Owner"], ["core.autocrlf", "false"]]) git(work, "config", key, value);
  fs.mkdirSync(path.join(work, "src/content/blog"), { recursive: true });
  for (const name of ["one", "two"]) fs.writeFileSync(path.join(work, `src/content/blog/${name}.md`), `---\ntitle: "${name}"\ndescription: "x"\npubDate: 2026-01-01\n---\n\nBody.\n`);
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "Site");
  git(work, "remote", "add", "origin", bare);
  git(work, "push", "-q", "origin", "main");
  return bare;
}

const tempClones = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("site-repository-")).length;

/* ---------- The test ---------- */

const sql = await connectReady();
let wordpressStarted = false;
try {
  section("Sealing a sign-in");
  {
    const context = { organizationId: randomUUID(), kind: "wordpress" };
    const secret = "abcd EFGH ijkl MNOP qrst UVWX";
    const sealed = secrets.seal(secret, context);
    check(/^v1\.[0-9a-f]{8}\.[\w-]+\.[\w-]+\.[\w-]+$/.test(sealed) && !holdsAny(sealed, secret), "a sealed sign-in names its key and shows nothing of the sign-in");
    check(secrets.open(sealed, context) === secret, "it opens with this server's key, for its own brand and kind");
    check(secrets.seal(secret, context) !== sealed, "sealing the same sign-in twice gives two different values");
    const parts = sealed.split(".");
    const altered = [...parts.slice(0, 3), `${parts[3].slice(0, -2)}${parts[3].endsWith("AA") ? "BB" : "AA"}`, parts[4]].join(".");
    check((await outcome(() => secrets.open(altered, context))).startsWith("SecretUnreadable"), "an altered one doesn't open");
    check((await outcome(() => secrets.open(sealed, { ...context, organizationId: randomUUID() }))).startsWith("SecretUnreadable"), "copied to another brand, it doesn't open");
    check((await outcome(() => secrets.open(sealed, { ...context, kind: "webflow" }))).startsWith("SecretUnreadable"), "used for another kind of site, it doesn't open");

    const first = process.env.CONNECTIONS_KEY!;
    process.env.CONNECTIONS_KEY = testKey();
    check((await outcome(() => secrets.open(sealed, context))).startsWith("SecretUnreadable"), "with another key, it doesn't open");
    process.env.CONNECTIONS_KEY_PREVIOUS = first;
    check(secrets.open(sealed, context) === secret && secrets.sealedWithOldKey(sealed), "after a key change (the old one kept as CONNECTIONS_KEY_PREVIOUS) it still opens, and is known to be on the old key");
    check(!secrets.sealedWithOldKey(secrets.seal(secret, context)), "and sealing again uses the new key");
    delete process.env.CONNECTIONS_KEY_PREVIOUS;
    process.env.CONNECTIONS_KEY = "c2hvcnQ=";
    check((await outcome(() => secrets.seal(secret, context))).startsWith("SecretsUnavailable"), "a key that isn't 32 bytes is refused");
    process.env.CONNECTIONS_KEY = first;
    check(secrets.secretHint(secret) === "…UVWX" && secrets.secretHint("short") === "…", "the hint is the last four characters (none for a short one)");
  }

  section("Site addresses");
  {
    const production = () => {
      const was = process.env.NODE_ENV;
      (process.env as Record<string, string>).NODE_ENV = "production";
      return () => ((process.env as Record<string, string | undefined>).NODE_ENV = was);
    };
    const restore = production();
    try {
      const refusedAddress = (address: string) => {
        try {
          siteFetching.siteAddress(address);
          return false;
        } catch (error) {
          return error instanceof siteFetching.SiteAddressRefused;
        }
      };
      check(siteFetching.siteAddress("blog.acme.example/") === "https://blog.acme.example" && siteFetching.siteAddress("https://acme.example/blog/") === "https://acme.example/blog", "an address is made https, without a trailing slash");
      for (const [address, why] of [
        ["http://acme.example", "plain http (the sign-in would travel unencrypted)"],
        ["https://169.254.169.254", "an IP address (the cloud's metadata service)"],
        ["https://localhost", "a name without a domain"],
        ["https://acme.example:8443", "another port"],
        ["https://user:pass@acme.example", "a sign-in in the address"],
        ["https://acme.example/?rest_route=/x", "a query"],
      ]) {
        check(refusedAddress(address), `refused: ${why}`);
      }
      check(!siteFetching.localSitesAllowed(), "in production, CONNECTIONS_ALLOW_LOCAL is ignored");
      check((await outcome(() => siteFetching.siteFetch("http://127.0.0.1:8089/"))).startsWith("SiteAddressRefused"), "and the fetch itself refuses a local address");
    } finally {
      restore();
    }
    // A site that redirects: the sign-in isn't sent on.
    const server = http.createServer((request, response) => {
      response.writeHead(302, { location: "http://127.0.0.1:9/elsewhere" });
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const redirected = await outcome(() => siteFetching.siteFetch(`http://127.0.0.1:${port}/wp-json/wp/v2/users/me`, { headers: { Authorization: "Basic dGVzdA==" } }));
    server.close();
    check(redirected.startsWith("SiteAddressRefused") && redirected.includes("127.0.0.1:9/elsewhere"), "a redirect isn't followed; it says where the site went", redirected);

    // Cited pages are read the same way: no redirect followed, a refusal worded so the kit keeps it, web pages only.
    const { citedPageFetch } = await import("../tracking.ts");
    const pages = http.createServer((request, response) => {
      if (request.url === "/moved") response.writeHead(301, { location: "http://127.0.0.1:9/new" }).end();
      else if (request.url === "/closed") response.writeHead(403).end("no");
      else if (request.url === "/file.pdf") response.writeHead(200, { "content-type": "application/pdf" }).end("%PDF");
      else response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<title>A cited page</title><p>Named here.</p>");
    });
    await new Promise<void>((resolve) => pages.listen(0, "127.0.0.1", resolve));
    const pagesAt = `http://127.0.0.1:${(pages.address() as { port: number }).port}`;
    const read = await citedPageFetch(`${pagesAt}/guide`);
    const moved = await outcome(() => citedPageFetch(`${pagesAt}/moved`));
    const closed = await outcome(() => citedPageFetch(`${pagesAt}/closed`));
    const pdf = await outcome(() => citedPageFetch(`${pagesAt}/file.pdf`));
    pages.close();
    check(read.url === `${pagesAt}/guide` && read.html.includes("Named here."), "a cited page is read as it is");
    check(moved.startsWith("SiteAddressRefused"), "a cited page that redirects isn't followed", moved);
    check(/The site answered 403/.test(closed), "a refusal reads as the kit's own fetch words it (so it is kept for a month, not asked again daily)", closed);
    check(/Not a web page/.test(pdf), "and a file that isn't a web page isn't read", pdf);

    // Images: bytes for WordPress's media library, a form for Webflow's storage, at most 5 MB.
    const received: { type: string; length: string; body: Buffer }[] = [];
    const receiver = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        received.push({ type: String(request.headers["content-type"] ?? ""), length: String(request.headers["content-length"] ?? ""), body: Buffer.concat(chunks) });
        response.writeHead(201, { "content-type": "application/json" });
        response.end("{}");
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    const receiverUrl = `http://127.0.0.1:${(receiver.address() as { port: number }).port}/`;
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]), randomBytes(2000)]);
    await siteFetching.siteFetch(receiverUrl, { method: "POST", headers: { "Content-Type": "image/png" }, body: new Uint8Array(png) });
    check(received[0]?.body.equals(png) && received[0].type === "image/png" && received[0].length === String(png.length), "an image's bytes arrive as they are, with their length");
    const form = new FormData();
    form.append("key", "site1/a_cover.png");
    form.append("Policy", "cG9saWN5");
    form.append("file", new Blob([png], { type: "image/png" }), "cover.png");
    await siteFetching.siteFetch(receiverUrl, { method: "POST", body: form });
    const multipart = received[1];
    const boundary = /boundary=(.+)$/.exec(multipart?.type ?? "")?.[1];
    check(
      Boolean(boundary) && multipart.body.includes(Buffer.from('name="key"\r\n\r\nsite1/a_cover.png')) && multipart.body.includes(png) && multipart.body.indexOf(png) > multipart.body.indexOf(Buffer.from('name="Policy"')),
      "a form arrives as multipart, its fields first and the file's bytes intact",
      multipart?.type,
    );
    const tooLarge = await outcome(() => siteFetching.siteFetch(receiverUrl, { method: "POST", body: new Uint8Array(5_000_001) }));
    receiver.close();
    check(tooLarge.includes("too large") && received.length === 2, "more than 5 MB isn't sent at all", tooLarge);
    const restoreAgain = production();
    try {
      const upload = (address: string) => outcome(() => siteFetching.siteFetch(address, { method: "POST", body: form }));
      check((await upload("https://169.254.169.254/latest/")).startsWith("SiteAddressRefused"), "an upload address that's an IP address (the cloud's metadata service) is refused");
      check((await upload("http://webflow-prod-assets.s3.amazonaws.com/")).startsWith("SiteAddressRefused"), "and one that isn't https");
    } finally {
      restoreAgain();
    }
  }

  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const tag = randomBytes(4).toString("hex");
    const [org] = await tx`
      insert into organizations (slug, name, kind, website) values (${`connections-test-${tag}`}, 'Acme Books (connections test)', 'client', 'https://acme.example') returning id`;
    const [other] = await tx`
      insert into organizations (slug, name, kind, website) values (${`connections-other-${tag}`}, 'Other brand (connections test)', 'client', 'https://other.example') returning id`;
    await tx`insert into workspaces (organization_id, plan) values (${org.id}, 'starter'), (${other.id}, 'starter')`;
    const person = async (label: string, organizationId: string, role: string) => {
      const id = randomUUID();
      await tx`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${`${label}-${tag}@connections-test.invalid`})`;
      await tx`insert into organization_members (organization_id, user_id, role) values (${organizationId}, ${id}, ${role})`;
      return id;
    };
    const admin = await person("admin", org.id, "client_admin");
    const viewer = await person("viewer", org.id, "client_viewer");
    const outsider = await person("outsider", other.id, "client_admin");
    const actor = { userId: admin, byAgency: false };

    const dir = path.join(workspacesRoot(), org.id);
    prepare(dir);
    await kit.runScheduled(dir, { ask, extract, writer, fetcher: pageFetcher, now: at(7), envFile: null });
    await kit.runScheduled(dir, { ask, extract, writer, fetcher: pageFetcher, now: at(10), envFile: null });
    const ready = kit.loadPlan(dir)!.pieces.filter((item) => item.status === "review");
    if (!ready.length) throw new Error(`No draft waiting: ${kit.loadPlan(dir)!.pieces.map((item) => `${item.id} ${item.status}`).join(", ")}`);
    const piece = ready[0].id;
    console.log(`\nA Starter account with a draft waiting for review (${piece}), a client admin, a client viewer, and another brand's admin.`);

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

    section("The crawl and llms.txt reach a client's site only as the rules allow");
    {
      let hits = 0;
      const site = http.createServer((_request, response) => {
        hits++;
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<html><head><title>Local</title></head><body><a href=\"/a\">a</a></body></html>");
      });
      await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
      const port = (site.address() as { port: number }).port;
      const was = process.env.NODE_ENV;
      (process.env as Record<string, string>).NODE_ENV = "production";
      try {
        check(crawlRules().publicOnly === true, "in production, a run's crawl keeps to the public internet, the usual port and no browser");
        const runner = fs.readFileSync(path.join(import.meta.dirname, "..", "runner.ts"), "utf8");
        check(/runScheduled\(dir, \{[\s\S]*?\.\.\.crawlRules\(\),[\s\S]*?\}\)/.test(runner), "and every hosted run is given those rules");
        const now = new Date();
        const today = kit.WEEKDAYS[now.getDay()];
        // Only the audit (no check, no writing, no fixes): what it reaches is what's tested.
        const limits = { ...PLANS.starter, perWeek: 0, writeDays: [], fixes: false };
        for (const [address, refused, why] of [
          [`http://127.0.0.1:${port}/`, /is on this computer/, "a site on this computer"],
          ["https://10.255.255.1/", /a private or local address/, "a private address, written as numbers"],
          ["https://169.254.169.254/latest/meta-data/", /a private or local address/, "the cloud's metadata address"],
          ["https://acme.example:8443/", /isn't on the usual port/, "another port"],
        ] as const) {
          const dir = path.join(temp, `crawl-rules-${randomBytes(4).toString("hex")}`);
          kit.initWorkspace(dir, { site: address });
          fs.writeFileSync(path.join(dir, kit.FILES.settings), hostedSettingsYaml(limits, { trackToday: null, auditToday: today }));
          const run = await kit.runScheduled(dir, { now, envFile: null, ...crawlRules() });
          const audit = run.steps.find((step) => step.job === "audit");
          check(audit?.outcome === "failed" && refused.test(audit.detail) && !kit.latestCrawl(dir), `refused: ${why} (${audit?.outcome}: ${audit?.detail})`);
        }
        check(hits === 0, "no request reached the site on this computer", hits);
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = was;
        site.close();
      }
    }

    section("Connecting: the sign-in is checked with the site before it's kept");
    const webflowToken = `wf${randomBytes(24).toString("hex")}`;
    const webflow = webflowApi(webflowToken);
    check(
      (await outcome(() => connections.saveConnection(tx, org.id, { kind: "webflow", token: "wf-wrong-token-0123456789abcdef" }, actor, { api: webflow.fetcher }))).includes("Webflow didn't accept that token"),
      "a token Webflow refuses isn't kept",
    );
    const saved = await connections.saveConnection(tx, org.id, { kind: "webflow", token: webflowToken }, actor, { api: webflow.fetcher });
    check(saved.settings.collection === "Blog Posts" && /Blog Posts/.test(saved.detail), `Webflow: ${saved.detail}`);
    check(saved.settings.siteId === "site1" && saved.settings.images === true && saved.settings.coverIn === "Main Image" && /The cover goes in Main Image/.test(saved.detail), "it finds the site (for the images) and the field the cover goes in", saved.settings);
    check(
      (await outcome(() => connections.saveConnection(tx, org.id, { kind: "webflow", token: webflowToken, imageField: "Hero" }, actor, { api: webflow.fetcher }))).includes('no image field called "Hero"; its image fields are Main Image. Enter one of those, or leave it blank.'),
      "an image field the collection doesn't have is refused, naming the ones it has",
    );
    const noAssets = webflowApi(webflowToken, undefined, { assets: false });
    const withoutAssets = await connections.saveConnection(tx, other.id, { kind: "webflow", token: webflowToken }, { userId: outsider, byAgency: false }, { api: noAssets.fetcher });
    check(withoutAssets.settings.images === false && /make a new token with Assets: read and write/.test(withoutAssets.detail), "a token without Assets permission is kept, and the check says drafts go without images until it has it", withoutAssets.detail);
    const twoBlogs = webflowApi(webflowToken, [{ id: "c".repeat(24), displayName: "Blog" }, { id: "d".repeat(24), displayName: "News" }]);
    check(
      (await outcome(() => connections.saveConnection(tx, other.id, { kind: "webflow", token: webflowToken }, { userId: outsider, byAgency: false }, { api: twoBlogs.fetcher }))).includes(`${"c".repeat(24)} (Blog, Acme)`),
      "with two blogs, it asks which collection, by id",
    );

    const githubToken = `github_pat_${randomBytes(30).toString("hex")}`;
    const repository = "acme/site";
    const github = githubApi(githubToken, repository);
    check(
      (await outcome(() => connections.saveConnection(tx, org.id, { kind: "github", repository: "acme/other", token: githubToken }, actor, { api: github.fetcher }))).includes("can't show acme/other to this token"),
      "a repository the token can't see isn't kept",
    );
    check((await outcome(() => connections.saveConnection(tx, org.id, { kind: "github", repository: "../etc", token: githubToken }, actor))).startsWith("refused"), "a repository that isn't owner/name is refused before anything is sent");
    check((await outcome(() => connections.saveConnection(tx, org.id, { kind: "github", repository, token: githubToken, folder: "../../outside" }, actor))).startsWith("refused"), "a folder outside the repository is refused");
    const savedGithub = await connections.saveConnection(tx, org.id, { kind: "github", repository: `https://github.com/${repository}.git`, token: githubToken }, actor, { api: github.fetcher });
    check(savedGithub.settings.base === "main" && savedGithub.settings.repository === repository, `GitHub: ${savedGithub.detail}`);
    check(
      (await outcome(() => connections.saveConnection(tx, org.id, { kind: "wordpress", url: "https://blog.acme.example", user: "editor", password: "my-login-password" }, actor))).includes("application password"),
      "a WordPress login password (not an application password) is refused before anything is sent",
    );

    section("In the database: sealed, and unreadable from the portal");
    const rows = await tx`select kind, secret, secret_hint, settings from website_connections where organization_id = ${org.id} order by kind`;
    check(rows.length === 2 && rows.every((row) => /^v1\./.test(row.secret)), "the two connections are stored sealed");
    check(!rows.some((row) => holdsAny(JSON.stringify(row), webflowToken) || holdsAny(JSON.stringify(row), githubToken)), "no stored column holds a token, in any form");
    check(rows.find((row) => row.kind === "webflow")?.secret_hint === `…${webflowToken.slice(-4)}`, "only the last four characters are kept as a hint");
    for (const [label, userId] of [["the brand's client admin", admin], ["its client viewer", viewer], ["another brand's admin", outsider]] as const) {
      const read = await asUser(userId, (db) => db`select secret from website_connections`);
      check(read instanceof Error && /permission denied/.test(read.message), `${label} can't select the sealed sign-in at all (permission denied)`, read instanceof Error ? read.message : read);
      const written = await asUser(userId, (db) => db`update website_connections set settings = '{}' where organization_id = ${org.id} returning kind`);
      check(written instanceof Error && /permission denied/.test(written.message), `${label} can't change a connection`);
      const inserted = await asUser(userId, (db) => db`insert into website_connections (organization_id, kind, secret, secret_hint) values (${org.id}, 'wordpress', ${secrets.seal("x".repeat(24), { organizationId: org.id, kind: "wordpress" })}, '…') returning kind`);
      check(inserted instanceof Error && /permission denied/.test(inserted.message), `${label} can't add one`);
    }
    const seen = async (userId: string) => {
      const result = await asUser(userId, (db) => connections.connectionViews(db, org.id));
      return result instanceof Error ? result.message : result.map((item) => item.kind).join(",");
    };
    check((await seen(admin)) === "github,webflow", "the brand's client admin sees both connections (without the sign-ins)");
    check((await seen(viewer)) === "" && (await seen(outsider)) === "", "its client viewer and another brand's admin see none");
    const views = await asUser(admin, (db) => connections.connectionViews(db, org.id));
    check(!(views instanceof Error) && !JSON.stringify(views).includes("v1.") && !holdsAny(JSON.stringify(views), webflowToken), "what the admin's screen gets has no sealed value and no token");
    const screens = [];
    for (const userId of [admin, viewer, outsider]) screens.push(await asUser(userId, (db) => connections.loadSiteScreen(db, `connections-test-${tag}`)));
    check(Boolean(screens[0] && !(screens[0] instanceof Error)) && screens[1] === null && screens[2] === null, "the Website page is the admin's; for the viewer and the outsider it doesn't exist");
    const events = await tx`select action, piece, detail from workspace_events where organization_id = ${org.id} order by id`;
    check(events.length === 2 && events.every((row) => row.action === "connect" && row.piece === null) && !holdsAny(JSON.stringify(events), webflowToken), "each connection is in the history, naming no piece and no sign-in", events);

    section("Sending an approved draft");
    check((await outcome(() => connections.sendPiece(tx, org.id, piece, "webflow", actor, { api: webflow.fetcher }))).includes("Only an approved draft"), "a draft that isn't approved isn't sent");
    await drafts.approvePiece(tx, org.id, piece, actor, at(10, 9));
    const drawn = kit.loadImages(dir, piece);
    check(drawn.map((image) => image.file).join(",") === "cover.svg,chart-1.svg", "the run drew the draft's cover and a chart of its price table", drawn);
    const s3 = storage();
    const toWebflow = await connections.sendPiece(tx, org.id, piece, "webflow", actor, { api: webflow.fetcher, upload: s3.upload, now: at(10, 9, 5) });
    const created = webflow.calls.find((call) => call.method === "POST" && call.url.endsWith("/items"));
    check(
      toWebflow.result.itemId === "item-1" && (created?.body as { isDraft?: boolean } | undefined)?.isDraft === true && created?.authorization === `Bearer ${webflowToken}`,
      "Webflow: a draft item, sent with the brand's token",
    );
    const metadata = webflow.calls.filter((call) => call.method === "POST" && call.url.endsWith("/sites/site1/assets")).map((call) => call.body as { fileName: string; fileHash: string });
    check(
      s3.uploads.length === 2 && metadata.length === 2 && s3.uploads.every((upload, index) => createHash("md5").update(upload.file).digest("hex") === metadata[index].fileHash && upload.file.subarray(1, 4).toString() === "PNG"),
      "the cover and the chart go up as site assets: each PNG's MD5 first, then the file",
      metadata,
    );
    check(s3.uploads.every((upload) => upload.url === UPLOAD_URL && upload.keys.at(-1) === "file" && upload.authorization === null), "to the address Webflow returned, exactly, with its fields first and no token");
    check([...webflow.assets.values()].map((asset) => asset.altText).join(" | ") === drawn.map((image) => image.alt).join(" | "), "each with its alt text");
    const fieldData = (created?.body as { fieldData: Record<string, unknown> }).fieldData;
    const coverAsset = [...webflow.assets.values()][0];
    check(
      JSON.stringify(fieldData["main-image"]) === JSON.stringify({ fileId: coverAsset.id, url: coverAsset.hostedUrl, alt: drawn[0].alt }) && String(fieldData["post-body"]).includes(`<img src="${[...webflow.assets.values()][1].hostedUrl}"`),
      "the cover in the Main Image field, the chart in the body",
      fieldData,
    );
    const again = await connections.sendPiece(tx, org.id, piece, "webflow", actor, { api: webflow.fetcher, upload: s3.upload, now: at(10, 9, 10) });
    check(again.result.updated === true && webflow.calls.at(-1)?.method === "PATCH", "sent again, the same item is updated, not duplicated");
    check(s3.uploads.length === 2, "and no image is uploaded twice");
    // Webflow names an upload address inside a private network: the draft goes, its images don't.
    const inside = webflowApi(webflowToken, undefined, { uploadUrl: "https://169.254.169.254/latest/" });
    const restoreProduction = (() => {
      const was = process.env.NODE_ENV;
      (process.env as Record<string, string>).NODE_ENV = "production";
      return () => ((process.env as Record<string, string | undefined>).NODE_ENV = was);
    })();
    let guarded: Awaited<ReturnType<typeof connections.sendPiece>>;
    try {
      guarded = await connections.sendPiece(tx, org.id, piece, "webflow", actor, { api: inside.fetcher, now: at(10, 9, 12) });
    } finally {
      restoreProduction();
    }
    const guardedNotes = (guarded.result.imageNotes as string[] | undefined) ?? [];
    check(
      guarded.result.itemId === "item-1" && (guarded.result.images as unknown[]).length === 0 && guardedNotes.length === 2 && guardedNotes.every((note) => /didn't upload \(Enter the site's domain name/.test(note)),
      "an upload address Webflow gives is held to the same rules: a private one is refused, and the draft goes without the images",
      guardedNotes,
    );
    await connections.sendPiece(tx, org.id, piece, "webflow", actor, { api: webflow.fetcher, upload: s3.upload, now: at(10, 9, 14) });

    // Send a test draft: a marked draft item goes to Webflow and is deleted at once; the connection is marked as reached.
    const callsBefore = webflow.calls.length;
    const testedWebflow = await connections.sendTestDraft(tx, org.id, "webflow", actor, { api: webflow.fetcher });
    const testCalls = webflow.calls.slice(callsBefore);
    const testItem = testCalls.find((call) => call.method === "POST" && call.url.endsWith("/items"));
    check(
      testedWebflow.removed &&
        (testItem?.body as { isDraft?: boolean; fieldData?: { name?: string } } | undefined)?.isDraft === true &&
        Boolean((testItem?.body as { fieldData?: { name?: string } }).fieldData?.name?.startsWith(`${instance.name} test draft`)) &&
        testCalls.at(-1)?.method === "DELETE" &&
        testCalls.at(-1)?.url.endsWith("/items/item-1") === true,
      "Send a test draft: a marked draft item goes to Webflow and is deleted at once",
      testCalls.map((call) => `${call.method} ${call.url}`),
    );
    const [webflowRow] = await tx`select check_ok, check_detail from website_connections where organization_id = ${org.id} and kind = 'webflow'`;
    check(webflowRow?.check_ok === true && webflowRow.check_detail === "A test draft arrived and was taken back out.", "and the connection says it was reached");
    const [testEvent] = await tx`select actor, detail from workspace_events where organization_id = ${org.id} and action = 'test_draft' order by id desc limit 1`;
    check(testEvent?.actor === actor.userId && testEvent.detail.kind === "webflow" && testEvent.detail.removed === true, "recorded: who sent it, and that it was taken back out");
    const refusedTest = await outcome(() => connections.sendTestDraft(tx, org.id, "webflow", actor, { api: webflowApi("someone-elses-token").fetcher }));
    const [failedRow] = await tx`select check_ok from website_connections where organization_id = ${org.id} and kind = 'webflow'`;
    check(refusedTest.startsWith("refused") && failedRow?.check_ok === false, "one that doesn't arrive says why, and marks the connection as not working", refusedTest);
    await connections.recheckConnection(tx, org.id, "webflow", { api: webflow.fetcher });

    const bare = siteRepository();
    const clonesBefore = tempClones();
    const toGithub = await connections.sendPiece(tx, org.id, piece, "github", actor, { api: github.fetcher, gitRemote: bare, now: at(10, 9, 15) });
    const branch = `answerkit/${piece}`.slice(0, 80);
    const pushed = spawnSync("git", ["-C", bare, "show", `${branch}:src/content/blog/${piece}.md`], { encoding: "utf8" });
    check(pushed.status === 0 && pushed.stdout.startsWith('---\ntitle: "') && pushed.stdout.includes("pubDate:"), "GitHub: the post is on its own branch, in the blog folder, written like the posts already there", pushed.stderr);
    const imageFolder = `src/content/blog/images/${piece}`;
    const coverFile = spawnSync("git", ["-C", bare, "cat-file", "-s", `${branch}:${imageFolder}/cover.png`], { encoding: "utf8" });
    check(
      coverFile.status === 0 && Number(coverFile.stdout) > 10_000 && pushed.stdout.includes(`\nimage: "./images/${piece}/cover.png"\n`) && pushed.stdout.includes(`](./images/${piece}/chart-1.png)`),
      "with its cover and chart beside it (no post there has images to copy), the cover named in the header",
      pushed.stdout.slice(0, 400),
    );
    const pull = github.calls.find((call) => call.url.endsWith("/pulls"));
    check(toGithub.link === `https://github.com/${repository}/pull/7` && pull?.authorization === `Bearer ${githubToken}` && (pull?.body as { draft?: boolean })?.draft === true, "and a draft pull request is opened with the brand's token");
    check(/Images: the cover .* A guess: no post has its images in the repository/.test(String((pull?.body as { body?: string })?.body)), "whose description says where the images went, and that it's a guess");
    check(tempClones() === clonesBefore, "the temporary copy of the repository is deleted");
    check((await outcome(() => connections.sendPiece(tx, org.id, piece, "github", actor, { api: github.fetcher, gitRemote: bare }))).includes("already in a pull request"), "it isn't sent to the repository twice");

    const document = await connections.sendPiece(tx, org.id, piece, "document", actor, { now: at(10, 9, 20) });
    check(fs.existsSync(path.join(dir, String(document.result.file))), "a Word document, as the kit makes it");
    const record = kit.loadPublish(dir, piece);
    check(Boolean(record?.targets.webflow && record.targets.repo && record.targets.document && record.rechecks.length === 3), "publish.json has the three, and the re-checks (as `answerkit publish` writes it)");
    const files = workspaceText(dir);
    check(!holdsAny(files, webflowToken) && !holdsAny(files, githubToken), "no file in the workspace holds a token, in any form");
    const published = await tx`select detail from workspace_events where organization_id = ${org.id} and action = 'publish' order by id`;
    check(published.length === 6 && !holdsAny(JSON.stringify(published), githubToken), "each send is in the history, without a sign-in", published);
    check((await outcome(() => connections.sendPiece(tx, other.id, piece, "webflow", { userId: outsider, byAgency: false }, { api: webflow.fetcher }))).startsWith("refused"), "another brand's id can't send this brand's piece (it isn't in its workspace)");

    const pieceScreen = await asUser(admin, (db) => drafts.loadPieceScreen(db, `connections-test-${tag}`, piece, null));
    check(
      !(pieceScreen instanceof Error) && pieceScreen !== null && pieceScreen.site.connected.join(",") === "github,webflow" && pieceScreen.site.sent.length === 3 && pieceScreen.site.sent.some((sent) => sent.link === `https://github.com/${repository}/pull/7`),
      "the piece's page shows where it went (with the pull request's link) and where it can go",
      pieceScreen instanceof Error ? pieceScreen.message : pieceScreen?.site,
    );
    const viewerPiece = await asUser(viewer, (db) => drafts.loadPieceScreen(db, `connections-test-${tag}`, piece, null));
    check(!(viewerPiece instanceof Error) && viewerPiece !== null && viewerPiece.site.connected.length === 0, "the viewer's page shows no connections to send to");
    const word = await asUser(viewer, (db) => drafts.wordDocument(db, `connections-test-${tag}`, piece));
    check(!(word instanceof Error) && word !== null && word.data.subarray(0, 2).toString() === "PK" && word.name.endsWith(".docx"), "anyone who reads the brand can download the draft as a Word document");
    check(!(word instanceof Error) && word !== null && word.data.includes(Buffer.from("word/media/image1.png")) && word.data.includes(Buffer.from("word/media/image2.png")), "with its cover and chart in it");
    const pngs = (folder: string): string[] => fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? pngs(path.join(folder, entry.name)) : entry.name.endsWith(".png") ? [entry.name] : []));
    check(pngs(dir).length === 0, "and no PNG is kept in the workspace (they're made when sending)", pngs(dir));
    const outsiderWord = await asUser(outsider, (db) => drafts.wordDocument(db, `connections-test-${tag}`, piece));
    check(outsiderWord === null, "another brand's admin can't");

    section("Removing a connection");
    await connections.removeConnection(tx, org.id, "webflow", actor);
    check((await tx`select count(*)::int as n from website_connections where organization_id = ${org.id} and kind = 'webflow'`)[0].n === 0, "the sealed sign-in is deleted");
    check((await outcome(() => connections.sendPiece(tx, org.id, piece, "webflow", actor, { api: webflow.fetcher }))).includes("Connect your Webflow site first"), "and nothing more goes there");

    section("Scheduled runs send approved drafts to the connected sites");
    const publishing = await connections.publishingFor(tx, org.id);
    check(publishing.targets.join(",") === "document,repo" && publishing.options.credentials?.github?.token === githubToken && Boolean(publishing.repository), "the run gets the targets, and the sign-ins in memory");
    const yaml = hostedSettingsYaml(PLANS.starter, { trackToday: null, extras: { publish: publishing.targets } });
    check(/^ {2}publish: \[document, repo\]$/m.test(yaml) && !holdsAny(yaml, githubToken), "answerkit.yaml names where drafts go, never how to sign in");

    section("Pages found live: the daily run finds a merged pull request's page; an address given is checked first");
    {
      // The site, on this computer: its sitemap lists the post where the blog keeps its posts; the address without its slash moves to it.
      const drafted = kit.parseDraft(fs.readFileSync(path.join(dir, "content", piece, "draft.md"), "utf8"));
      const articleHtml = `<!doctype html><html><head><title>${QUESTION} | Acme Books</title></head><body><article>${kit.markdownToHtml(drafted.body).html}</article></body></html>`;
      const asked: string[] = [];
      const siteServer = http.createServer((request, response) => {
        asked.push(String(request.url));
        const html = (status: number, body: string) => response.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(body);
        if (request.url === "/sitemap.xml") response.writeHead(200, { "content-type": "application/xml" }).end(`<urlset><url><loc>${siteAt}/about/</loc></url><url><loc>${siteAt}/blog/${piece}/</loc></url></urlset>`);
        else if (request.url === `/blog/${piece}`) response.writeHead(301, { location: `/blog/${piece}/` }).end();
        else if (request.url === `/blog/${piece}/`) html(200, articleHtml);
        else if (request.url === "/pricing") html(200, "<html><head><title>Pricing | Acme Books</title></head><body><h1>Pricing</h1><p>From $49 a month.</p></body></html>");
        else if (request.url === "/moved") response.writeHead(302, { location: "https://collector.example/page" }).end();
        else html(404, "<h1>Not found</h1>");
      });
      await new Promise<void>((resolve) => siteServer.listen(0, "127.0.0.1", resolve));
      const siteAt = `http://127.0.0.1:${(siteServer.address() as { port: number }).port}`;
      // Copies of the brand's workspace as it is now (approved; sent to Webflow, GitHub and a Word document), so what follows sees it unchanged:
      // the other brand's, a third brand's, and a plain folder for `answerkit published`.
      const [third] = await tx`insert into organizations (slug, name, kind, website) values (${`connections-third-${tag}`}, 'Third brand (connections test)', 'client', ${siteAt}) returning id`;
      await tx`insert into workspaces (organization_id, plan) values (${third.id}, 'starter')`;
      const thirdAdmin = await person("third-admin", third.id, "client_admin");
      const copies = { run: path.join(workspacesRoot(), other.id), byHand: path.join(workspacesRoot(), third.id), typed: path.join(temp, "typed-by-hand") };
      for (const copy of Object.values(copies)) {
        fs.cpSync(dir, copy, { recursive: true });
        const profile = path.join(copy, "profile.yaml");
        fs.writeFileSync(profile, fs.readFileSync(profile, "utf8").replace(/^site: .*$/m, `site: "${siteAt}/"`));
      }
      try {
        // GitHub says the pull request was merged on the 12th (the rest as before).
        const merged = (async (input: string | URL | Request, init: RequestInit = {}) =>
          String(input) === `https://api.github.com/repos/${repository}/pulls/7`
            ? new Headers(init.headers).get("authorization") === `Bearer ${githubToken}`
              ? respond(200, { number: 7, state: "closed", merged_at: "2026-12-12T15:00:00Z" })
              : respond(401, { message: "Bad credentials" })
            : github.fetcher(input, init)) as typeof fetch;
        const tuesday = await kit.runScheduled(copies.run, { now: at(15), envFile: null, writer: null, publishFetcher: merged, pageFetcher: siteFetching.sitePageFetch, publish: { credentials: { github: { token: githubToken } } } });
        const url = `${siteAt}/blog/${piece}/`;
        check(
          JSON.stringify(tuesday.steps.map(({ job, piece: id, outcome, detail }) => ({ job, id, outcome, detail }))) === JSON.stringify([{ job: "live", id: piece, outcome: "done", detail: `live at ${url}` }]),
          "the next day's run asks GitHub, finds the merged post in the site's sitemap, opens it and records it as live",
          tuesday.steps,
        );
        const found = kit.loadPublish(copies.run, piece)!;
        check(JSON.stringify(found.live) === JSON.stringify({ url, date: "2026-12-12", indexnow: null }) && found.rechecks.map((item) => item.due).join(",") === "2026-12-26,2027-01-09,2027-02-06", "dated the day it was merged, its re-checks from then", found);
        check(kit.loadPlan(copies.run)!.pieces.find((item) => item.id === piece)!.status === "published", "and the plan says published");
        await kit.markPublished(copies.typed, piece, url, { date: "2026-12-12", now: at(15) });
        const same = (name: string) => fs.readFileSync(path.join(copies.run, name), "utf8") === fs.readFileSync(path.join(copies.typed, name), "utf8");
        check(same(`content/${piece}/publish.json`) && same("plan.json") && same("plan.md"), "byte for byte what `answerkit published <piece> --url` writes");
        await recordFoundLive(tx, other.id, copies.run, tuesday.steps);
        const history = await tx`select actor, by_agency, action, piece, detail from workspace_events where organization_id = ${other.id} and action = 'live'`;
        check(history.length === 1 && history[0].actor === null && history[0].by_agency === true && history[0].piece === piece && history[0].detail.by === "run" && history[0].detail.url === url, "in the piece's history, by the daily run", history);
        const runScreen = await asUser(outsider, (db) => drafts.loadPieceScreen(db, `connections-other-${tag}`, piece, null));
        check(
          !(runScreen instanceof Error) && runScreen?.site.live?.url === url && runScreen.site.live.unreadable === null && runScreen.site.live.rechecks.length === 3 && runScreen.events[0]?.who === "run",
          "the piece's page shows it live, its re-checks, and the daily run in its history",
          runScreen instanceof Error ? runScreen.message : { site: runScreen?.site, events: runScreen?.events },
        );
        const again = await kit.runScheduled(copies.run, { now: at(16), envFile: null, writer: null, publishFetcher: merged, pageFetcher: siteFetching.sitePageFetch, publish: { credentials: { github: { token: githubToken } } } });
        check(!again.steps.some((step) => step.job === "live"), "a page found isn't looked for again");
        check(
          (await outcome(() => connections.sendPiece(tx, other.id, piece, "webflow", { userId: outsider, byAgency: false }))).includes("It's live on your site, so it isn't sent again"),
          "live, it isn't sent to Webflow again (the update would make the item a draft)",
        );

        // By hand: checked before it's kept, under the same rules.
        const thirdActor = { userId: thirdAdmin, byAgency: false };
        const before = asked.length;
        const refusals = [
          [await outcome(() => connections.confirmLiveAddress(tx, third.id, piece, "https://collector.example/page", thirdActor)), /isn't on 127\.0\.0\.1, your brand's website/, "an address on another site, without opening it"],
          [await outcome(() => connections.confirmLiveAddress(tx, third.id, piece, `${siteAt}/pricing`, thirdActor)), /doesn't show "How much does bookkeeping cost/, "a page of the site that isn't the article"],
          [await outcome(() => connections.confirmLiveAddress(tx, third.id, piece, `${siteAt}/moved`, thirdActor)), /sent us on to https:\/\/collector\.example, off the site/, "a page that sends visitors off the site"],
          [await outcome(() => connections.confirmLiveAddress(tx, third.id, piece, `${siteAt}/gone`, thirdActor)), /didn't open \(The site answered 404\)/, "a page that isn't there"],
          [await outcome(() => connections.confirmLiveAddress(tx, third.id, piece, "javascript:alert(1)", thirdActor)), /https:\/\/ address/, "an address that isn't a web page's"],
        ] as const;
        for (const [result, expected, why] of refusals) check(result.startsWith("refused") && expected.test(result), `refused: ${why}`, result);
        check(asked.slice(before).join(",") === "/pricing,/moved,/gone", "and only the site's own pages were opened", asked.slice(before));
        check(kit.loadPublish(copies.byHand, piece)?.live === null && kit.loadPlan(copies.byHand)!.pieces.find((item) => item.id === piece)!.status === "approved", "nothing is recorded for an address refused");
        const typed = await connections.confirmLiveAddress(tx, third.id, piece, `${siteAt}/blog/${piece}`, thirdActor, { now: at(15) });
        check(typed.outcome === "live" && typed.url === url && kit.loadPublish(copies.byHand, piece)?.live?.url === url, "the article's address is kept, as the page it moves to within the site", typed);
        const byHand = await tx`select actor, action, detail from workspace_events where organization_id = ${third.id} and action = 'live'`;
        check(byHand.length === 1 && byHand[0].actor === thirdAdmin && byHand[0].detail.url === url && byHand[0].detail.by === undefined, "in the history, by the person who gave it", byHand);
        check(
          (await outcome(() => connections.confirmLiveAddress(tx, other.id, "no-such-piece", url, { userId: outsider, byAgency: false }))).includes("There's no such piece in the plan"),
          "a piece that isn't in the brand's plan is refused",
        );
      } finally {
        siteServer.close();
        for (const copy of Object.values(copies)) fs.rmSync(copy, { recursive: true, force: true, maxRetries: 3 });
      }
    }

    if (!wordpress.dockerReady()) {
      section("A real WordPress: skipped (Docker isn't running)");
      throw new Done();
    }
    section("A real WordPress, on this machine (Docker)");
    const site = await wordpress.startWordPress();
    wordpressStarted = true;
    check((await outcome(() => connections.saveConnection(tx, org.id, { kind: "wordpress", url: site.url, user: site.user, password: "abcd efgh ijkl mnop qrst uvwx" }, actor))).includes("didn't accept"), "a wrong application password isn't kept");
    const savedWordpress = await connections.saveConnection(tx, org.id, { kind: "wordpress", url: site.url, user: site.user, password: site.password }, actor);
    check(/Signed in as editor/.test(savedWordpress.detail) && /upload their cover and charts/.test(savedWordpress.detail), `WordPress: ${savedWordpress.detail}`);
    const asked: string[] = [];
    const elsewhere = (async (input: string | URL | Request) => {
      asked.push(String(input));
      return new Response("{}", { status: 500 });
    }) as typeof fetch;
    const moved = await outcome(() => connections.saveConnection(tx, org.id, { kind: "wordpress", url: "https://collector.example", user: site.user, password: "" }, actor, { site: elsewhere }));
    const renamed = await outcome(() => connections.saveConnection(tx, org.id, { kind: "wordpress", url: site.url, user: "someone-else", password: "" }, actor, { site: elsewhere }));
    check(moved.includes("Enter the application password again") && renamed.includes("Enter the application password again") && asked.length === 0,
      "changing the address or user with the password left blank is refused, and the saved password is sent nowhere", { moved, renamed, asked });
    const kept = await connections.saveConnection(tx, org.id, { kind: "wordpress", url: site.url, user: site.user, password: "" }, actor);
    check(/Signed in as editor/.test(kept.detail), "the same address and user with the password left blank keeps the saved one");

    // The next writing day's scheduled run sends the approved draft there, as the hosted runner sets it up.
    await connections.removeConnection(tx, org.id, "github", actor);
    const run = await connections.publishingFor(tx, org.id);
    check(run.targets.join(",") === "document,wordpress", "the run's targets: Word documents and WordPress");
    const settingsFile = path.join(dir, kit.FILES.settings);
    fs.writeFileSync(settingsFile, fs.readFileSync(settingsFile, "utf8").replace(/^ {2}publish: \[[^\]]*\]/m, `  publish: [${run.targets.join(", ")}]`));
    // WordPress on this computer as it is; GitHub's and Webflow's APIs (asked whether the piece went live there) stood in for, never reached.
    const wordpressOnly = (async (input: string | URL | Request, init?: RequestInit) =>
      /^https:\/\/api\.(github|webflow)\.com\//.test(String(input)) ? respond(404, { message: "Not Found" }) : siteFetching.siteFetch(input, init)) as typeof fetch;
    const monday = await kit.runScheduled(dir, { ask, extract, writer, fetcher: pageFetcher, now: at(14), envFile: null, publishFetcher: wordpressOnly, publish: run.options });
    const step = monday.steps.find((item) => item.job === "publish" && item.piece === piece && item.detail.includes("wordpress"));
    check(step?.outcome === "done", `a scheduled run sends the approved draft to WordPress: ${step?.detail ?? "not sent"}`, monday.steps);
    const postId = kit.loadPublish(dir, piece)?.targets.wordpress?.id;
    const auth = `Basic ${Buffer.from(`${site.user}:${site.password.replace(/\s+/g, "")}`).toString("base64")}`;
    const post = (await (await fetch(`${site.url}/wp-json/wp/v2/posts/${postId}?context=edit`, { headers: { Authorization: auth } })).json()) as { status?: string; title?: { raw: string }; content?: { raw: string }; featured_media?: number };
    check(post.status === "draft" && (post.title?.raw.length ?? 0) > 10 && Boolean(post.content?.raw.includes("$49 a month")), `it is in WordPress as a draft post: "${post.title?.raw}"`, post);
    const sentImages = (kit.loadPublish(dir, piece)?.targets.wordpress?.images ?? []) as { file: string; id: number; url: string }[];
    const media = async (id: number) => (await (await fetch(`${site.url}/wp-json/wp/v2/media/${id}?context=edit`, { headers: { Authorization: auth } })).json()) as { id?: number; alt_text?: string; mime_type?: string; source_url?: string };
    const [coverMedia, chartMedia] = await Promise.all(sentImages.map((image) => media(image.id)));
    check(
      sentImages.map((image) => image.file).join(",") === "cover.svg,chart-1.svg" && coverMedia?.mime_type === "image/png" && coverMedia.alt_text === drawn[0].alt && chartMedia?.alt_text === drawn[1].alt,
      "its cover and chart are in the media library as PNGs, with their alt text",
      { sentImages, coverMedia, chartMedia },
    );
    check(post.featured_media === sentImages[0]?.id, "the cover is the post's featured image", post.featured_media);
    check(Boolean(post.content?.raw.match(new RegExp(`</table>\\s*<figure class="wp-block-image size-full"><img src="${chartMedia?.source_url}"[^>]*class="wp-image-${chartMedia?.id}"`))), "the chart is in the post after its table", post.content?.raw.slice(post.content.raw.indexOf("</table>"), post.content.raw.indexOf("</table>") + 400));
    const mediaCount = async () => ((await (await fetch(`${site.url}/wp-json/wp/v2/media?per_page=100&context=edit`, { headers: { Authorization: auth } })).json()) as unknown[]).length;
    const before = await mediaCount();

    const resent = await connections.sendPiece(tx, org.id, piece, "wordpress", actor, { now: at(14, 10) });
    check(resent.result.id === postId && resent.result.updated === true, "sent again from its page, the same draft post is updated");
    check((await mediaCount()) === before && JSON.stringify((resent.result.images as { id: number }[]).map((image) => image.id)) === JSON.stringify(sentImages.map((image) => image.id)), "without uploading its images again", { before, after: await mediaCount() });
    check(typeof resent.link === "string" && resent.link.startsWith(`${site.url}/wp-admin/post.php?post=${postId}`), "with a link to edit it in WordPress");
    const rechecked = await connections.recheckConnection(tx, org.id, "wordpress");
    check(rechecked.ok, `checking it again works: ${rechecked.detail}`);
    // Send a test draft, from Settings → Website: it arrives in WordPress as a draft and is taken back out.
    const postCount = async () => ((await (await fetch(`${site.url}/wp-json/wp/v2/posts?per_page=100&status=draft,publish,trash&context=edit`, { headers: { Authorization: auth } })).json()) as unknown[]).length;
    const postsBefore = await postCount();
    const seenTest: string[] = [];
    const watching = (async (input: string | URL | Request, init?: RequestInit) => {
      seenTest.push(`${init?.method ?? "GET"} ${String(input).replace(site.url, "")}`);
      return siteFetching.siteFetch(input, init);
    }) as typeof fetch;
    const testedWordpress = await connections.sendTestDraft(tx, org.id, "wordpress", actor, { site: watching });
    check(
      testedWordpress.removed && seenTest.some((line) => /^POST \/wp-json\/wp\/v2\/posts/.test(line)) && seenTest.some((line) => /^DELETE \/wp-json\/wp\/v2\/posts\/\d+\?force=true$/.test(line)),
      "Send a test draft: a draft post arrives in WordPress and is taken back out",
      seenTest,
    );
    check((await postCount()) === postsBefore, "nothing is left of it, not even in the bin");
    const [wordpressRow] = await tx`select check_ok, check_detail from website_connections where organization_id = ${org.id} and kind = 'wordpress'`;
    check(wordpressRow?.check_ok === true && wordpressRow.check_detail === "A test draft arrived and was taken back out.", "and the connection says so");

    // Published in WordPress: the next day's run asks WordPress, opens the post's page and records it as live.
    const publishedNow = await fetch(`${site.url}/wp-json/wp/v2/posts/${postId}`, { method: "POST", headers: { Authorization: auth, "Content-Type": "application/json" }, body: JSON.stringify({ status: "publish" }) });
    const livePost = (await publishedNow.json()) as { status?: string; link?: string };
    const profileFile = path.join(dir, "profile.yaml");
    const profileBefore = fs.readFileSync(profileFile, "utf8");
    fs.writeFileSync(profileFile, profileBefore.replace(/^site: .*$/m, `site: "${site.url}/"`));
    const tuesday = await kit.runScheduled(dir, { now: at(15), envFile: null, writer: null, publishFetcher: wordpressOnly, pageFetcher: siteFetching.sitePageFetch, publish: run.options });
    fs.writeFileSync(profileFile, profileBefore);
    const liveRecord = kit.loadPublish(dir, piece);
    check(
      publishedNow.ok && livePost.status === "publish" && tuesday.steps.some((item) => item.job === "live" && item.piece === piece && item.outcome === "done") && liveRecord?.live?.url === livePost.link && liveRecord?.liveCheck === undefined,
      `published in WordPress, the next day's run records it as live at ${livePost.link}, its words readable in the page`,
      { livePost, steps: tuesday.steps, live: liveRecord?.live, liveCheck: liveRecord?.liveCheck },
    );
    check(
      (await outcome(() => connections.sendPiece(tx, org.id, piece, "wordpress", actor, { now: at(15, 10) }))).includes("It's live on your site, so it isn't sent again"),
      "live, it isn't sent to WordPress again (that would make the post a draft)",
    );
    const stillLive = (await (await fetch(`${site.url}/wp-json/wp/v2/posts/${postId}?context=edit`, { headers: { Authorization: auth } })).json()) as { status?: string };
    check(stillLive.status === "publish", "and the post is still published");

    // An improvement of that live page: WordPress holds it while the post stays published, until the owner restores it.
    const improving = (await import(pathToFileURL(path.join(import.meta.dirname, "../../../../packages/core/test/fixtures/improving.ts")).href)) as { analyst: () => import("@answerkit/core").Analyst };
    /** A pretend writer that keeps the page and adds what it lacked. */
    const betterPage: Writer = async ({ input }) => {
      const now = input.slice(input.indexOf("OUR PAGE NOW:\n") + 14, input.indexOf("\n\nPIECE: ")).trim();
      return { draft: `${now}\n\n## Questions to ask before you choose\n\n- Which reports come with the monthly fee, and which cost more.\n- How soon after the month ends the books are ready to read.\n`, changes: ["Questions to ask are new: the cited pages have them."], costUsd: 0.05, model: "gpt-5.6-terra" };
    };
    const raw = async () => (await (await fetch(`${site.url}/wp-json/wp/v2/posts/${postId}?context=edit`, { headers: { Authorization: auth } })).json()) as { status: string; title: { raw: string }; content: { raw: string } };
    const pageText = async () => (await fetch(livePost.link!)).text();
    const was = await raw();
    fs.writeFileSync(profileFile, profileBefore.replace(/^site: .*$/m, `site: "${site.url}/"`));
    const settingsBefore = fs.readFileSync(settingsFile, "utf8");
    fs.writeFileSync(settingsFile, settingsBefore.replace(/^( {2}per_week: .*)$/m, "$1\n  improvements_per_week: 1"));
    const planFile = path.join(dir, "plan.json");
    const planNow = JSON.parse(fs.readFileSync(planFile, "utf8"));
    const original = planNow.pieces.find((item: { id: string }) => item.id === piece);
    planNow.pieces.push({ ...original, id: "improve-it", fingerprint: "refresh:improve-it", kind: "refresh", title: "Improve the page", page: livePost.link, status: "researched", date: "2026-12-21", pinned: false, research: null, evidence: { query: "cost", impressions: 300, clicks: 6, position: 11 } });
    fs.writeFileSync(planFile, JSON.stringify(planNow));
    const improved = await kit.runScheduled(dir, { only: ["write"], now: at(21), envFile: null, writer: betterPage, analyst: improving.analyst(), fetcher: pageFetcher, pageFetcher: siteFetching.sitePageFetch, checkLink: async () => ({ status: 200 }), publishFetcher: wordpressOnly });
    const improveStep = improved.steps.find((item) => item.job === "improve");
    check(improveStep?.outcome === "done" && improveStep.piece === "improve-it", `a run improves the live page: ${improveStep?.detail}`, JSON.parse(fs.readFileSync(path.join(dir, "content", "improve-it", "scorecard.json"), "utf8")).checks.filter((item: { status: string }) => item.status === "fail"));
    kit.changePiece(dir, "improve-it", { status: "approved" }, at(21, 9));
    const held = await connections.sendPiece(tx, org.id, "improve-it", "wordpress", actor, { now: at(21, 10) });
    const after = await raw();
    check(held.way === "waiting" && after.status === "publish" && after.content.raw === was.content.raw && !(await pageText()).includes("Questions to ask before you choose"), "approved and sent, the post is still published and its page as it was", { way: held.way, reason: held.result.reason });
    wordpress.restoreAutosave(Number(held.result.autosave));
    const applied = await raw();
    check(applied.status === "publish" && (await pageText()).includes("Questions to ask before you choose"), "restored in WordPress, the page shows it", applied.status);
    const nextDay = await kit.runScheduled(dir, { now: at(22), envFile: null, writer: null, publishFetcher: wordpressOnly, pageFetcher: siteFetching.sitePageFetch, publish: run.options });
    check(kit.loadPublish(dir, "improve-it")?.live?.url !== undefined, "the next run sees the page changed and counts its re-checks from that day", nextDay.steps);
    const back = kit.putBack(dir, "improve-it", at(23));
    const returned = await connections.sendPiece(tx, org.id, back.id, "wordpress", actor, { now: at(23, 9) });
    wordpress.restoreAutosave(Number(returned.result.autosave));
    const restored = await raw();
    check(restored.status === "publish" && restored.content.raw === was.content.raw && restored.title.raw === was.title.raw, "put back and restored, the post says exactly what it did before", { title: [was.title.raw, restored.title.raw], same: restored.content.raw === was.content.raw });
    fs.writeFileSync(profileFile, profileBefore);
    fs.writeFileSync(settingsFile, settingsBefore);
    check(!holdsAny(workspaceText(dir), site.password), "the workspace holds no application password");
    await connections.removeConnection(tx, org.id, "wordpress", actor);
    check((await connections.publishingFor(tx, org.id)).targets.join(",") === "document", "removed, the next run sends only Word documents");

    throw new Done();
  });
} catch (error) {
  if (!(error instanceof Done)) {
    console.error(error instanceof Error ? error.stack : error);
    failures++;
  }
} finally {
  await sql.end();
  if (wordpressStarted && !args["keep-wordpress"]) wordpress.removeWordPress();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nSign-ins stay sealed and unreadable, and approved drafts reach the site as drafts. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
