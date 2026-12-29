/**
 * Connecting a repository with a button: this server's
 * GitHub App, and GitLab's and Bitbucket's consent screens, against
 * stand-ins for the three hosts (the app's sign-in checked by its
 * signature, PKCE checked on every code, refresh tokens that stop working
 * once used) and local repositories standing in for theirs.
 *
 * - GitHub: "Connect GitHub" leads to GitHub's install screen with a
 *   one-time value only this browser carries (only its hash is stored);
 *   the setup address passes the person on to GitHub's sign-in; their own
 *   GitHub token lists what THEY can reach, then is revoked. A return
 *   naming an installation they can't reach is refused, as are a value
 *   that isn't this browser's, one used twice, one out of time, and one
 *   started by someone else.
 * - The connection's row holds no secret; each send asks GitHub for a
 *   token for that one repository, lasting an hour, and the draft arrives
 *   as a pull request opened with it. The workspace holds no token.
 * - An uninstalled app, a repository taken out of it and a suspended app
 *   are noted on the connection at the brand's next daily run, with how
 *   to put it back; once it's back, the next run says it works again.
 * - A pasted token still works.
 * - GitLab and Bitbucket: their screens, the project chosen, a draft
 *   merge request and a draft pull request; the grant is renewed at each
 *   use and the old one no longer works; a revoked grant is noted; three
 *   renewals at the same moment (a committed brand, deleted after) each
 *   get a working token.
 * - One repository per brand; what removing says (and GitLab's grant
 *   revoked); portal users can't read connections under way at all.
 *
 * Everything else in the database is rolled back; the workspaces are
 * deleted. No AI is used, and no real host is called.
 *
 *   npm run test:repository-apps
 */
import { createHash, generateKeyPairSync, randomBytes, randomUUID, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

for (const name of ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"]) process.env[name] = "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "repository-apps-test-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);
process.env.CONNECTIONS_KEY = randomBytes(32).toString("base64");
delete process.env.CONNECTIONS_KEY_PREVIOUS;
process.env.SITE_URL = "https://portal.example";

// This test's own apps: a GitHub App with a key made here (written as GitHub's download is often pasted, with \n), a GitLab app and a Bitbucket consumer.
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const APP = { id: "424242", clientId: "Iv23liTestClient", clientSecret: "test-github-client-secret", slug: "answerkit-test" };
Object.assign(process.env, {
  GITHUB_APP_ID: APP.id,
  GITHUB_APP_CLIENT_ID: APP.clientId,
  GITHUB_APP_CLIENT_SECRET: APP.clientSecret,
  GITHUB_APP_SLUG: APP.slug,
  GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs1", format: "pem" }).toString().replace(/\n/g, "\\n"),
  GITLAB_CLIENT_ID: "gitlab-test-client",
  GITLAB_CLIENT_SECRET: "gitlab-test-secret",
  BITBUCKET_CLIENT_ID: "bitbucket-test-key",
  BITBUCKET_CLIENT_SECRET: "bitbucket-test-secret",
});

const kit = await import("@answerkit/core");
type Writer = import("@answerkit/core").Writer;
type Asker = import("@answerkit/core").Asker;
type Extractor = import("@answerkit/core").Extractor;
const { actAs } = await import("../lib/access.ts");
const { connect, connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const { instance } = await import("../../instance.config.ts");
const connections = await import("../connections.ts");
const apps = await import("../repository-apps.ts");
const drafts = await import("../drafts.ts");
const { workspacesRoot } = await import("../workspaces.ts");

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

/* ---------- An approved draft (no AI: pretend assistants and writer) ---------- */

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

/** A brand's workspace with one approved piece. */
async function approvedPiece(tx: Sql, organizationId: string, actor: { userId: string; byAgency: boolean }) {
  const dir = path.join(workspacesRoot(), organizationId);
  prepare(dir);
  await kit.runScheduled(dir, { ask, extract, writer, fetcher: pageFetcher, now: at(7), envFile: null });
  await kit.runScheduled(dir, { ask, extract, writer, fetcher: pageFetcher, now: at(10), envFile: null });
  const ready = kit.loadPlan(dir)!.pieces.find((item) => item.status === "review");
  if (!ready) throw new Error(`No draft waiting: ${kit.loadPlan(dir)!.pieces.map((item) => `${item.id} ${item.status}`).join(", ")}`);
  await drafts.approvePiece(tx, organizationId, ready.id, actor, at(10, 9));
  return { dir, piece: ready.id };
}

function workspaceText(dir: string) {
  let text = "";
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else text += `\n${fs.readFileSync(full).toString("latin1")}`;
    }
  };
  walk(dir);
  return text;
}

/* ---------- Local repositories standing in for the hosts' ---------- */

const git = (cwd: string, ...gitArgs: string[]) => spawnSync("git", ["-C", cwd, ...gitArgs], { encoding: "utf8", windowsHide: true });
function bareRepository(name: string) {
  const bare = path.join(temp, `${name}.git`);
  const work = path.join(temp, `${name}-work`);
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  spawnSync("git", ["init", "-q", "-b", "main", work]);
  for (const [key, value] of [["user.email", "owner@acme.example"], ["user.name", "Owner"], ["core.autocrlf", "false"]]) git(work, "config", key, value);
  fs.mkdirSync(path.join(work, "src/content/blog"), { recursive: true });
  for (const post of ["one", "two"]) fs.writeFileSync(path.join(work, `src/content/blog/${post}.md`), `---\ntitle: "${post}"\ndescription: "x"\npubDate: 2026-01-01\n---\n\nBody.\n`);
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "Site");
  git(work, "remote", "add", "origin", bare);
  git(work, "push", "-q", "origin", "main");
  return bare;
}

/* ---------- Stand-ins for GitHub, GitLab and Bitbucket ---------- */

const respond = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
type Call = { url: string; method: string; authorization: string; body: string };

/** The three hosts. `renewal`: how long GitLab and Bitbucket take to answer a renewal (after the old grant is spent), to open the window for a race. */
function hosts(options: { renewal?: number } = {}) {
  const calls: Call[] = [];
  const now = () => Math.floor(Date.now() / 1000);
  // Codes the hosts' screens hand out: for whom, with which PKCE challenge.
  const codes = new Map<string, { host: string; user: string; challenge: string | null; redirect: string | null }>();
  const github = {
    // Who can reach which installation (the second is another app's).
    reach: { alice: [111, 222], mallory: [333] } as Record<string, number[]>,
    installations: new Map<number, { appId: string; account: { login: string; type: string }; state: "installed" | "uninstalled" | "suspended"; repositories: { id: number; full_name: string; push: boolean }[] }>([
      [111, { appId: APP.id, account: { login: "acme", type: "Organization" }, state: "installed", repositories: [{ id: 501, full_name: "acme/site", push: true }, { id: 502, full_name: "acme/docs", push: false }] }],
      [222, { appId: "999", account: { login: "acme", type: "Organization" }, state: "installed", repositories: [{ id: 601, full_name: "acme/other-app", push: true }] }],
      [333, { appId: APP.id, account: { login: "mallory", type: "User" }, state: "installed", repositories: [{ id: 701, full_name: "mallory/site", push: true }] }],
    ]),
    userTokens: new Map<string, string>(),
    revoked: [] as string[],
    minted: new Map<string, { installation: number; repositories: number[]; expires: number }>(),
    mintRequests: [] as { installation: number; body: Record<string, unknown> }[],
    jwts: [] as Record<string, number | string>[],
    pulls: [] as { repository: string; authorization: string; body: Record<string, unknown> }[],
  };
  const grants = { gitlab: new Map<string, string>(), bitbucket: new Map<string, string>() }; // refresh token -> user (only the current one works)
  const accessTokens = new Map<string, { host: string; user: string }>();
  const merges = { gitlab: [] as { authorization: string; body: Record<string, unknown> }[], bitbucket: [] as { authorization: string; body: Record<string, unknown> }[] };
  const revokedGitlab: string[] = [];

  /** A host's screen: the person approves, and a code tied to the challenge in the address comes back. */
  const approve = (address: string, user: string) => {
    const url = new URL(address);
    const code = `code-${randomBytes(8).toString("hex")}`;
    codes.set(code, { host: url.host, user, challenge: url.searchParams.get("code_challenge"), redirect: url.searchParams.get("redirect_uri") });
    return { code, state: url.searchParams.get("state") };
  };

  const appJwtValid = (authorization: string) => {
    const token = authorization.replace(/^Bearer /, "");
    const [header, payload, signature] = token.split(".");
    if (!signature) return false;
    const ok = verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, "base64url"));
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as { iat: number; exp: number; iss: string };
    github.jwts.push(claims);
    return ok && JSON.parse(Buffer.from(header, "base64url").toString()).alg === "RS256" && claims.iss === APP.clientId && claims.iat <= now() && claims.exp > now() && claims.exp - claims.iat <= 600;
  };
  const newAccess = (host: string, user: string, prefix: string) => {
    const token = `${prefix}${randomBytes(12).toString("hex")}`;
    accessTokens.set(token, { host, user });
    return token;
  };
  const exchange = (host: "github.com" | "gitlab.com" | "bitbucket.org", form: URLSearchParams) => {
    const found = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    if (!found || found.host !== host) return null;
    if (found.challenge && s256(form.get("code_verifier") ?? "") !== found.challenge) return null;
    if (host !== "bitbucket.org" && found.redirect && form.get("redirect_uri") !== found.redirect) return null;
    return found.user;
  };
  const rotate = (host: "gitlab" | "bitbucket", user: string) => {
    const refresh = `${host}-refresh-${randomBytes(10).toString("hex")}`;
    grants[host].set(refresh, user);
    return refresh;
  };

  const fetcher = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    const authorization = String(new Headers(init.headers).get("authorization") ?? "");
    const body = typeof init.body === "string" ? init.body : "";
    calls.push({ url, method, authorization, body });
    const form = new URLSearchParams(body);
    const parsed = new URL(url);

    // GitHub: signing in for the app, the person's installations, the app's tokens, the repository.
    if (url === "https://github.com/login/oauth/access_token") {
      if (form.get("client_id") !== APP.clientId || form.get("client_secret") !== APP.clientSecret) return respond(200, { error: "incorrect_client_credentials" });
      const user = exchange("github.com", form);
      if (!user) return respond(200, { error: "bad_verification_code", error_description: "The code passed is incorrect or expired." });
      const token = newAccess("github", user, "ghu_");
      github.userTokens.set(token, user);
      return respond(200, { access_token: token, token_type: "bearer", scope: "", expires_in: 28800, refresh_token: `ghr_${randomBytes(8).toString("hex")}` });
    }
    if (parsed.host === "api.github.com") {
      const route = parsed.pathname;
      if (route === `/applications/${APP.clientId}/token` && method === "DELETE") {
        if (authorization !== `Basic ${Buffer.from(`${APP.clientId}:${APP.clientSecret}`).toString("base64")}`) return respond(401);
        const token = JSON.parse(body).access_token as string;
        github.revoked.push(token);
        github.userTokens.delete(token);
        return respond(204);
      }
      if (route.startsWith("/user/installations")) {
        const user = github.userTokens.get(authorization.replace(/^Bearer /, ""));
        if (!user) return respond(401, { message: "Bad credentials" });
        const reachable = github.reach[user] ?? [];
        if (route === "/user/installations") {
          return respond(200, { total_count: reachable.length, installations: reachable.map((id) => ({ id, app_id: Number(github.installations.get(id)!.appId), account: github.installations.get(id)!.account })) });
        }
        const id = Number(route.split("/")[3]);
        if (!reachable.includes(id)) return respond(404, { message: "Not Found" });
        const repositories = github.installations.get(id)!.repositories.map((repository) => ({ id: repository.id, full_name: repository.full_name, default_branch: "main", private: true, permissions: { push: repository.push, pull: true } }));
        return respond(200, { total_count: repositories.length, repositories });
      }
      if (route.startsWith("/app/installations/")) {
        if (!appJwtValid(authorization)) return respond(401, { message: "A JSON web token could not be decoded" });
        const id = Number(route.split("/")[3]);
        const installation = github.installations.get(id);
        if (!installation || installation.state === "uninstalled" || installation.appId !== APP.id) return respond(404, { message: "Not Found" });
        if (route === `/app/installations/${id}`) return respond(200, { id, app_id: Number(APP.id), account: installation.account, suspended_at: installation.state === "suspended" ? "2026-12-21T10:00:00Z" : null });
        if (route === `/app/installations/${id}/access_tokens` && method === "POST") {
          const asked = JSON.parse(body) as { repository_ids?: number[]; permissions?: Record<string, string> };
          github.mintRequests.push({ installation: id, body: asked });
          if (installation.state === "suspended") return respond(403, { message: "This installation has been suspended" });
          const wanted = asked.repository_ids ?? [];
          if (!wanted.every((repository) => installation.repositories.some((item) => item.id === repository))) return respond(422, { message: "There is at least one repository that does not exist or is not accessible to the parent installation." });
          const token = `ghs_${randomBytes(16).toString("hex")}`;
          github.minted.set(token, { installation: id, repositories: wanted, expires: Date.now() + 3_600_000 });
          return respond(201, { token, expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: asked.permissions, repositories: wanted.map((repository) => ({ id: repository })) });
        }
      }
      if (route.startsWith("/repos/")) {
        const [, , owner, name, ...rest] = route.split("/");
        const full = `${owner}/${name}`;
        const token = authorization.replace(/^Bearer /, "");
        const minted = github.minted.get(token);
        const repository = [...github.installations.values()].flatMap((item) => item.repositories).find((item) => item.full_name === full);
        const pasted = token === "github_pat_pastedtoken0123456789abcdef";
        if (!pasted && (!minted || !repository || !minted.repositories.includes(repository.id) || minted.expires < Date.now())) return respond(401, { message: "Bad credentials" });
        if (!rest.length) return respond(200, { full_name: full, default_branch: "main", private: true });
        if (rest.join("/") === "branches/main") return respond(200, { name: "main" });
        if (rest[0] === "pulls" && method === "POST") {
          github.pulls.push({ repository: full, authorization, body: JSON.parse(body) });
          return respond(201, { html_url: `https://github.com/${full}/pull/${github.pulls.length + 11}` });
        }
      }
      return respond(404, { message: `no ${route}` });
    }

    // GitLab: its consent, renewing, the projects, the merge request, revoking.
    if (url === "https://gitlab.com/oauth/token") {
      if (form.get("client_id") !== "gitlab-test-client" || form.get("client_secret") !== "gitlab-test-secret") return respond(401, { error: "invalid_client" });
      let user: string | null | undefined;
      if (form.get("grant_type") === "authorization_code") user = exchange("gitlab.com", form);
      else {
        user = grants.gitlab.get(form.get("refresh_token") ?? "");
        grants.gitlab.delete(form.get("refresh_token") ?? "");
        if (options.renewal) await new Promise((resolve) => setTimeout(resolve, options.renewal));
      }
      if (!user) return respond(400, { error: "invalid_grant", error_description: "The provided authorization grant is invalid, expired, revoked" });
      return respond(200, { access_token: newAccess("gitlab", user, "glo-"), token_type: "Bearer", expires_in: 7200, refresh_token: rotate("gitlab", user), created_at: now() });
    }
    if (url === "https://gitlab.com/oauth/revoke") {
      revokedGitlab.push(form.get("token") ?? "");
      grants.gitlab.delete(form.get("token") ?? "");
      return respond(200, {});
    }
    if (parsed.host === "gitlab.com" && parsed.pathname.startsWith("/api/v4/")) {
      const holder = accessTokens.get(authorization.replace(/^Bearer /, ""));
      if (!holder || holder.host !== "gitlab") return respond(401, { message: "401 Unauthorized" });
      const route = parsed.pathname.replace("/api/v4", "");
      if (route === "/projects") return respond(200, [{ id: 77, path_with_namespace: "acme/web/site", default_branch: "main", visibility: "private" }]);
      if (route === "/user") return respond(200, { username: holder.user });
      if (route === "/projects/77") return respond(200, { id: 77, path_with_namespace: "acme/web/site", default_branch: "main", permissions: { project_access: { access_level: 30 }, group_access: null } });
      if (route === "/projects/77/repository/branches/main") return respond(200, { name: "main" });
      if (route === `/projects/${encodeURIComponent("acme/web/site")}/merge_requests` && method === "POST") {
        merges.gitlab.push({ authorization, body: JSON.parse(body) });
        return respond(201, { iid: 4, web_url: "https://gitlab.com/acme/web/site/-/merge_requests/4", draft: true });
      }
      return respond(404, { message: "404 Not found" });
    }

    // Bitbucket: its consent, renewing, the workspaces and repositories, the pull request.
    if (url === "https://bitbucket.org/site/oauth2/access_token") {
      if (authorization !== `Basic ${Buffer.from("bitbucket-test-key:bitbucket-test-secret").toString("base64")}`) return respond(401, { error: "invalid_client" });
      let user: string | null | undefined;
      if (form.get("grant_type") === "authorization_code") user = exchange("bitbucket.org", form);
      else {
        user = grants.bitbucket.get(form.get("refresh_token") ?? "");
        grants.bitbucket.delete(form.get("refresh_token") ?? "");
        if (options.renewal) await new Promise((resolve) => setTimeout(resolve, options.renewal));
      }
      if (!user) return respond(400, { error: "invalid_grant", error_description: "Invalid refresh_token" });
      return respond(200, { access_token: newAccess("bitbucket", user, "bbo-"), scopes: "pullrequest:write account", expires_in: 7200, refresh_token: rotate("bitbucket", user), token_type: "bearer" });
    }
    if (parsed.host === "api.bitbucket.org") {
      const holder = accessTokens.get(authorization.replace(/^Bearer /, ""));
      if (!holder || holder.host !== "bitbucket") return respond(401, { type: "error", error: { message: "Access token expired." } });
      const route = parsed.pathname.replace("/2.0", "");
      if (route === "/user/workspaces") return respond(200, { values: [{ workspace: { slug: "acme" } }] });
      if (route === "/user") return respond(200, { username: holder.user });
      if (route === "/repositories/acme" && parsed.searchParams.get("role") === "contributor") return respond(200, { values: [{ uuid: "{b1c2}", full_name: "acme/site", mainbranch: { name: "main" }, is_private: true }] });
      if (route === "/repositories/acme/site") return respond(200, { uuid: "{b1c2}", full_name: "acme/site", mainbranch: { name: "main" } });
      if (route === "/repositories/acme/site/refs/branches/main") return respond(200, { name: "main" });
      if (route === "/repositories/acme/site/pullrequests" && method === "POST") {
        merges.bitbucket.push({ authorization, body: JSON.parse(body) });
        return respond(201, { id: 9, draft: true, links: { html: { href: "https://bitbucket.org/acme/site/pull-requests/9" } } });
      }
      return respond(404, { type: "error", error: { message: "Not found" } });
    }
    return respond(404, { message: `unexpected ${url}` });
  }) as typeof fetch;
  return { fetcher, calls, approve, github, grants, merges, revokedGitlab };
}

/* ---------- The test ---------- */

const sql = await connectReady();
let committed: string | null = null;
try {
  section("This server's apps");
  {
    check(JSON.stringify(apps.appsConfigured()) === JSON.stringify({ github: true, gitlab: true, bitbucket: true }), "with their settings, the three buttons are offered");
    const key = process.env.GITHUB_APP_PRIVATE_KEY!;
    delete process.env.GITHUB_APP_PRIVATE_KEY;
    check(apps.appsConfigured().github === false, "without the app's key, GitHub's button isn't offered (the token way is)");
    process.env.GITHUB_APP_PRIVATE_KEY = Buffer.from(key.replace(/\\n/g, "\n")).toString("base64");
    check(apps.githubApp() !== null, "the key also reads as its PEM in base64");
    process.env.GITHUB_APP_PRIVATE_KEY = key;
    check(apps.callbackUrl("gitlab") === "https://portal.example/api/connect/gitlab/callback" && apps.setupUrl() === "https://portal.example/api/connect/github/setup", "the return addresses are on this site's own address");
  }

  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const tag = randomBytes(4).toString("hex");
    const brand = async (label: string) => {
      const [row] = await tx`insert into organizations (slug, name, kind, website) values (${`repo-apps-${label}-${tag}`}, ${`Acme (repository apps test, ${label})`}, 'client', 'https://acme.example') returning id, slug`;
      await tx`insert into workspaces (organization_id, plan) values (${row.id}, 'starter')`;
      return row as { id: string; slug: string };
    };
    const person = async (label: string, organizationId: string, role: string) => {
      const id = randomUUID();
      await tx`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${`${label}-${tag}@repository-apps-test.invalid`})`;
      await tx`insert into organization_members (organization_id, user_id, role) values (${organizationId}, ${id}, ${role})`;
      return id;
    };
    const org = await brand("github");
    const admin = await person("admin", org.id, "client_admin");
    const manager = await person("manager", org.id, "client_admin");
    const actor = { userId: admin, byAgency: false };
    const host = hosts();
    const { dir, piece } = await approvedPiece(tx, org.id, actor);
    console.log(`\nA Starter brand with an approved draft (${piece}), two client admins.`);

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

    section("GitHub: the install screen, then GitHub's sign-in, with a value only this browser carries");
    const started = await apps.startConnect(tx, { organizationId: org.id, userId: admin, provider: "github" });
    const install = new URL(started.url);
    check(install.origin + install.pathname === `https://github.com/apps/${APP.slug}/installations/new` && install.searchParams.get("state") === started.state, "Connect GitHub goes to the app's install screen, carrying the one-time value");
    const [stored] = await tx`select state_hash, verifier, choices from repository_connects where organization_id = ${org.id}`;
    check(stored.state_hash === createHash("sha256").update(started.state).digest("hex") && !JSON.stringify(stored).includes(started.state) && stored.choices === null, "only the value's hash is stored, with the verifier sealed");
    check((await outcome(() => apps.githubSetup(tx, { organizationId: org.id, cookieState: started.state, state: null, installationId: "111", setupAction: "install", userId: manager }))).includes("started by someone else"), "the setup address refuses someone else coming back with it");
    check((await outcome(() => apps.githubSetup(tx, { organizationId: org.id, cookieState: null, state: started.state, installationId: "111", setupAction: "install", userId: admin }))).includes("no GitHub connection under way"), "and a browser without the value");
    const setup = await apps.githubSetup(tx, { organizationId: org.id, cookieState: started.state, state: started.state, installationId: "111", setupAction: "install", userId: admin });
    const authorize = new URL(setup.url!);
    check(
      authorize.origin + authorize.pathname === "https://github.com/login/oauth/authorize" &&
        authorize.searchParams.get("client_id") === APP.clientId &&
        authorize.searchParams.get("state") === started.state &&
        authorize.searchParams.get("code_challenge_method") === "S256" &&
        authorize.searchParams.get("redirect_uri") === "https://portal.example/api/connect/github/callback",
      "after the install, it passes the person on to GitHub's sign-in for the app, with the same value and a PKCE challenge",
    );
    const [claimed] = await tx`select installation::text from repository_connects where organization_id = ${org.id}`;
    check(claimed.installation === "111", "the installation GitHub named is kept only as a claim, to be checked");

    // GitHub's screen: alice (the admin's GitHub account) approves.
    const back = host.approve(setup.url!, "alice");
    const finish = (input: Partial<Parameters<typeof apps.finishConnect>[1]>) =>
      outcome(() => apps.finishConnect(tx, { organizationId: org.id, provider: "github", cookieState: started.state, state: back.state, code: back.code, userId: admin, fetcher: host.fetcher, ...input }));
    check((await finish({ cookieState: "x".repeat(43) })).includes("doesn't belong to the connection this browser started"), "a return whose value isn't this browser's is refused");
    check((await finish({ state: null })).includes("didn't carry the connection's one-time value"), "and one without the value");
    check((await finish({ userId: manager })).includes("started by someone else"), "and one for someone who didn't start it (signed in as another person)");
    const elsewhere = await brand("elsewhere");
    check((await finish({ organizationId: elsewhere.id })).includes("isn't this browser's"), "and one checked against another brand than the one it was started for");
    check((await finish({ now: new Date(Date.now() + 21 * 60_000) })).includes("took more than 20 minutes"), "and one out of time");
    const finished = await apps.finishConnect(tx, { organizationId: org.id, provider: "github", cookieState: started.state, state: back.state, code: back.code, userId: admin, fetcher: host.fetcher });
    const pending = await apps.pendingChoice(tx, org.id, admin);
    check(finished.count === 1 && pending?.provider === "github" && pending.choices.length === 1 && pending.choices[0].name === "acme/site" && pending.choices[0].installation === 111, "back from GitHub: the repositories of that installation the person can push to (not one they can only read, not another app's)", pending);
    check(host.github.revoked.length === 1 && host.github.userTokens.size === 0, "the person's own GitHub token listed them, and was revoked straight after");
    check((await finish({})).includes("already finished"), "the value works once");
    check((await apps.pendingChoice(tx, org.id, manager)) === null, "another person of the brand isn't given the list");
    const rows = await asUser(admin, (db) => db`select * from repository_connects`);
    check(rows instanceof Error && /permission denied/.test(rows.message), "portal users can't read connections under way at all, not even their own", rows instanceof Error ? rows.message : rows);

    section("A return naming an installation the person can't reach is refused");
    {
      const other = await apps.startConnect(tx, { organizationId: org.id, userId: manager, provider: "github" });
      // Someone edits the setup address to name mallory's installation of the same app.
      const forged = await apps.githubSetup(tx, { organizationId: org.id, cookieState: other.state, state: other.state, installationId: "333", setupAction: "install", userId: manager });
      const code = host.approve(forged.url!, "alice");
      const refused = await outcome(() => apps.finishConnect(tx, { organizationId: org.id, provider: "github", cookieState: other.state, state: code.state, code: code.code, userId: manager, fetcher: host.fetcher }));
      check(refused.includes("doesn't show that installation") && (await apps.pendingChoice(tx, org.id, manager)) === null, "an installation the person's own GitHub sign-in doesn't show is refused, and nothing is listed", refused);
      const [left] = await tx`select count(*)::int as n from repository_connects where user_id = ${manager}`;
      check(left.n === 0, "and that connection under way is gone");
      const request = await apps.startConnect(tx, { organizationId: org.id, userId: manager, provider: "github" });
      const asked = await apps.githubSetup(tx, { organizationId: org.id, cookieState: request.state, state: request.state, installationId: null, setupAction: "request", userId: manager });
      check(asked.url === null && /asked the organization's owner/.test(asked.notice ?? "") && (await tx`select count(*)::int as n from repository_connects where user_id = ${manager}`)[0].n === 0, "a request to an organization's owner ends it, saying what to do once it's approved");
      const installed = await apps.startConnect(tx, { organizationId: org.id, userId: manager, provider: "github", installed: true });
      const direct = new URL(installed.url);
      check(direct.origin + direct.pathname === "https://github.com/login/oauth/authorize" && direct.searchParams.get("state") === installed.state && direct.searchParams.get("code_challenge_method") === "S256", "\"Already installed? Choose a repository\" goes straight to GitHub's sign-in for the app");
      await apps.cancelConnect(tx, org.id, manager);
      check((await tx`select count(*)::int as n from repository_connects where user_id = ${manager}`)[0].n === 0, "and stopping it leaves nothing under way");
    }

    section("Choosing the repository: no secret kept, a token for that one repository");
    check((await outcome(() => connections.saveRepositoryChoice(tx, org.id, admin, { provider: "github", repository: "502" }, actor, { api: host.fetcher }))).includes("Choose one of the repositories listed"), "a repository that wasn't listed for this person is refused");
    const chosen = await connections.saveRepositoryChoice(tx, org.id, admin, { provider: "github", repository: "501" }, actor, { api: host.fetcher });
    const [row] = await tx`select secret, secret_hint, settings from website_connections where organization_id = ${org.id} and kind = 'github'`;
    check(row.secret === null && row.secret_hint === null, "the connection's row holds no secret at all");
    check(row.settings.installationId === 111 && row.settings.repositoryId === 501 && row.settings.repository === "acme/site" && row.settings.account === "acme" && row.settings.base === "main", "only the installation's and the repository's numbers, its name and the branch", row.settings);
    check(chosen.detail.includes(`through ${instance.name}'s GitHub App (no token is kept)`), "and the page says so", chosen.detail);
    const mint = host.github.mintRequests.at(-1)!;
    check(JSON.stringify(mint.body) === JSON.stringify({ repository_ids: [501], permissions: { contents: "write", pull_requests: "write", metadata: "read" } }), "the check asked GitHub for a token for that one repository, with only the two permissions and metadata", mint.body);
    check(host.github.jwts.every((claims) => claims.iss === APP.clientId && Number(claims.exp) - Number(claims.iat) <= 600), "the app signs in with a short JSON Web Token in its own name");
    check((await tx`select count(*)::int as n from repository_connects where organization_id = ${org.id}`)[0].n === 0, "the connection under way is done");
    const [event] = await tx`select detail from workspace_events where organization_id = ${org.id} and action = 'connect' order by id desc limit 1`;
    check(event.detail.via === "app" && event.detail.kind === "github", "in the history, connected through the app");
    const views = await asUser(admin, (db) => connections.connectionViews(db, org.id));
    check(!(views instanceof Error) && views[0].hint === null && views[0].settings.installationId === 111, "the page reads it without any sign-in to hide");

    section("An approved draft arrives as a pull request, opened with a token for that repository");
    const bare = bareRepository("github-site");
    const mintedBefore = host.github.mintRequests.length;
    const sent = await connections.sendPiece(tx, org.id, piece, "github", actor, { api: host.fetcher, gitRemote: bare, now: at(10, 9, 30) });
    const pull = host.github.pulls.at(-1)!;
    const used = host.github.minted.get(pull.authorization.replace(/^Bearer /, ""));
    check(sent.link === "https://github.com/acme/site/pull/12" && pull.repository === "acme/site" && (pull.body as { draft?: boolean }).draft === true, "the pull request is opened, as a draft", { link: sent.link, pull });
    check(host.github.mintRequests.length === mintedBefore + 1 && Boolean(used) && JSON.stringify(used!.repositories) === "[501]", "the send asked GitHub for its own token, for that one repository, and opened the pull request with it");
    check(git(bare, "branch", "--list", `answerkit/${piece}`).stdout.includes(piece), "the branch reached the repository");
    const tokens = [...host.github.minted.keys()];
    check(!tokens.some((token) => workspaceText(dir).includes(token)), "no token is in the workspace");
    check(!tokens.some((token) => JSON.stringify(row).includes(token)) && (await tx`select count(*)::int as n from website_connections where organization_id = ${org.id} and secret is not null`)[0].n === 0, "and none was kept in the database");

    section("An uninstalled app, a repository taken out, a suspended app: noted at the next daily run");
    const installation = host.github.installations.get(111)!;
    installation.state = "uninstalled";
    const run = await connections.publishingFor(tx, org.id, { api: host.fetcher });
    const [lost] = await tx`select check_ok, check_detail from website_connections where organization_id = ${org.id} and kind = 'github'`;
    check(run.repository === null && run.skipped.some((line) => /uninstalled/.test(line)) && run.targets.join(",") === "document", "the run sends nothing there, and says why", run.skipped);
    check(lost.check_ok === false && /uninstalled.*Connect GitHub again/.test(lost.check_detail), "the Website page shows it isn't working: the app was uninstalled, and how to put it back", lost.check_detail);
    installation.state = "installed";
    installation.repositories = installation.repositories.filter((item) => item.id !== 501);
    const removedRun = await connections.recheckConnection(tx, org.id, "github", { api: host.fetcher });
    check(!removedRun.ok && new RegExp(`isn't among those ${instance.name}'s GitHub App can reach`).test(removedRun.detail) && /github\.com\/organizations\/acme\/settings\/installations\/111/.test(removedRun.detail), "a repository taken out of the app: said, with the page to add it back", removedRun.detail);
    installation.repositories.push({ id: 501, full_name: "acme/site", push: true });
    installation.state = "suspended";
    check(/suspended on acme/.test((await connections.recheckConnection(tx, org.id, "github", { api: host.fetcher })).detail), "a suspended app: said");
    installation.state = "installed";
    await connections.publishingFor(tx, org.id, { api: host.fetcher });
    const [again] = await tx`select check_ok, check_detail from website_connections where organization_id = ${org.id} and kind = 'github'`;
    check(again.check_ok === true && /Reached again/.test(again.check_detail), "back on GitHub, the next run says it works again");
    const runAccess = await connections.publishingFor(tx, org.id, { api: host.fetcher });
    check(runAccess.repository?.kind === "github" && host.github.minted.has(runAccess.repository.token) && runAccess.options.credentials?.github?.token === runAccess.repository.token, "the run gets a token for the repository (the kit opens pull requests and asks about merges with it)");

    section("Changing it, one repository per brand, removing it");
    const changed = await connections.saveConnection(tx, org.id, { kind: "github", repository: "acme/site", token: "", base: "main", folder: "src/content/blog", format: "markdown" }, actor, { api: host.fetcher });
    const [afterChange] = await tx`select secret, settings from website_connections where organization_id = ${org.id} and kind = 'github'`;
    check(afterChange.secret === null && afterChange.settings.folder === "src/content/blog" && afterChange.settings.installationId === 111 && /no token is kept/.test(changed.detail), "the folder changes, still through the app, still no secret");
    check((await outcome(() => connections.saveConnection(tx, org.id, { kind: "github", repository: "acme/docs", token: "" }, actor, { api: host.fetcher }))).includes("connect GitHub again and choose it"), "another repository means connecting again on GitHub");
    const gitlabStart = await apps.startConnect(tx, { organizationId: org.id, userId: admin, provider: "gitlab" });
    const gitlabBack = host.approve(gitlabStart.url, "alice");
    await apps.finishConnect(tx, { organizationId: org.id, provider: "gitlab", cookieState: gitlabStart.state, state: gitlabBack.state, code: gitlabBack.code, userId: admin, fetcher: host.fetcher });
    check((await outcome(() => connections.saveRepositoryChoice(tx, org.id, admin, { provider: "gitlab", repository: "77" }, actor, { api: host.fetcher }))).includes("Drafts go to one repository, and a GitHub one is connected"), "a GitLab project isn't connected beside the GitHub repository");
    await apps.cancelConnect(tx, org.id, admin);
    const removed = await connections.removeConnection(tx, org.id, "github", actor);
    check(/still installed on GitHub.*https:\/\/github\.com\/organizations\/acme\/settings\/installations\/111/.test(removed.note ?? ""), "removed here, it says the app is still installed on GitHub and where to uninstall it", removed.note);

    section("A pasted token still works");
    {
      const other = await brand("token");
      const otherAdmin = await person("token-admin", other.id, "client_admin");
      const otherActor = { userId: otherAdmin, byAgency: false };
      const { piece: otherPiece } = await approvedPiece(tx, other.id, otherActor);
      const pasted = "github_pat_pastedtoken0123456789abcdef";
      await connections.saveConnection(tx, other.id, { kind: "github", repository: "acme/site", token: pasted }, otherActor, { api: host.fetcher });
      const [tokenRow] = await tx`select secret, secret_hint from website_connections where organization_id = ${other.id}`;
      check(typeof tokenRow.secret === "string" && tokenRow.secret_hint === "…cdef" && !tokenRow.secret.includes(pasted), "a pasted token is checked, then kept sealed as before");
      const viaToken = await connections.sendPiece(tx, other.id, otherPiece, "github", otherActor, { api: host.fetcher, gitRemote: bareRepository("token-site"), now: at(10, 9, 40) });
      check(Boolean(viaToken.link) && host.github.pulls.at(-1)!.authorization === `Bearer ${pasted}`, "and an approved draft goes as a pull request with it");
    }

    section("GitLab: its consent screen, the project, a draft merge request");
    {
      const host = hosts();
      const lab = await brand("gitlab");
      const labAdmin = await person("gitlab-admin", lab.id, "client_admin");
      const labManager = await person("gitlab-manager", lab.id, "client_admin");
      const labActor = { userId: labAdmin, byAgency: false };
      const { dir: labDir, piece: labPiece } = await approvedPiece(tx, lab.id, labActor);
      const start = await apps.startConnect(tx, { organizationId: lab.id, userId: labAdmin, provider: "gitlab" });
      const consent = new URL(start.url);
      check(
        consent.origin + consent.pathname === "https://gitlab.com/oauth/authorize" && consent.searchParams.get("scope") === "api" && consent.searchParams.get("code_challenge_method") === "S256" && consent.searchParams.get("redirect_uri") === "https://portal.example/api/connect/gitlab/callback",
        "Connect GitLab goes to GitLab's consent screen, asking for the api scope only, with PKCE",
      );
      // A code GitLab gave to another sign-in (the manager's, with its own challenge), brought back in the admin's browser.
      const others = await apps.startConnect(tx, { organizationId: lab.id, userId: labManager, provider: "gitlab" });
      const stolen = host.approve(others.url, "alice");
      const mine = host.approve(start.url, "alice");
      const wrongVerifier = await outcome(() => apps.finishConnect(tx, { organizationId: lab.id, provider: "gitlab", cookieState: start.state, state: mine.state, code: stolen.code, userId: labAdmin, fetcher: host.fetcher }));
      check(wrongVerifier.includes("GitLab didn't confirm the sign-in") && host.grants.gitlab.size === 0, "a code given for another sign-in fails PKCE and is refused (and that ends this one)", wrongVerifier);
      await apps.cancelConnect(tx, lab.id, labManager);
      const restart = await apps.startConnect(tx, { organizationId: lab.id, userId: labAdmin, provider: "gitlab" });
      const code2 = host.approve(restart.url, "alice");
      check((await outcome(() => apps.finishConnect(tx, { organizationId: lab.id, provider: "gitlab", cookieState: restart.state, state: code2.state, code: null, error: "access_denied", userId: labAdmin, fetcher: host.fetcher }))).includes("You didn't allow GitLab"), "declining on GitLab's screen: said, and nothing kept");
      const again = await apps.startConnect(tx, { organizationId: lab.id, userId: labAdmin, provider: "gitlab" });
      const code3 = host.approve(again.url, "alice");
      await apps.finishConnect(tx, { organizationId: lab.id, provider: "gitlab", cookieState: again.state, state: code3.state, code: code3.code, userId: labAdmin, fetcher: host.fetcher });
      const listed = await apps.pendingChoice(tx, lab.id, labAdmin);
      check(listed?.choices[0]?.name === "acme/web/site" && listed.account === "alice", "back from GitLab: the projects where the person is a Developer or more");
      const [heldGrant] = await tx`select grant_sealed from repository_connects where organization_id = ${lab.id} and user_id = ${labAdmin}`;
      check(typeof heldGrant.grant_sealed === "string" && ![...host.grants.gitlab.keys()].some((grant) => heldGrant.grant_sealed.includes(grant)), "while the person chooses, GitLab's grant is held sealed");
      const saved = await connections.saveRepositoryChoice(tx, lab.id, labAdmin, { provider: "gitlab", repository: "77" }, labActor, { api: host.fetcher });
      const [labRow] = await tx`select secret, secret_hint, settings from website_connections where organization_id = ${lab.id}`;
      const grantNow = () => [...host.grants.gitlab.keys()];
      check(/merge requests against main/.test(saved.detail) && labRow.settings.repositoryId === 77 && labRow.secret_hint === null && typeof labRow.secret === "string", "the project is kept, its grant sealed", saved.detail);
      check(grantNow().length === 1 && !labRow.secret.includes(grantNow()[0]), "the grant was renewed when it was checked; only the newest one works, and it's sealed");
      const before = labRow.secret;
      const labSent = await connections.sendPiece(tx, lab.id, labPiece, "gitlab", labActor, { api: host.fetcher, gitRemote: bareRepository("gitlab-site"), now: at(10, 9, 50) });
      const merge = host.merges.gitlab.at(-1)!;
      check(labSent.link === "https://gitlab.com/acme/web/site/-/merge_requests/4" && /^Draft: /.test(String(merge.body.title)) && merge.body.target_branch === "main", "an approved draft arrives as a draft merge request", merge.body);
      const [afterSend] = await tx`select secret from website_connections where organization_id = ${lab.id}`;
      check(afterSend.secret !== before && grantNow().length === 1, "each use renews the grant: the old one stops working, the new one is sealed in its place");
      check(!workspaceText(labDir).includes(merge.authorization.replace(/^Bearer /, "")), "no token is in the workspace");
      // Revoked on GitLab: noted at the next run.
      host.grants.gitlab.clear();
      const revokedRun = await connections.publishingFor(tx, lab.id, { api: host.fetcher });
      const [revoked] = await tx`select check_ok, check_detail from website_connections where organization_id = ${lab.id}`;
      check(revokedRun.repository === null && revoked.check_ok === false && /no longer accepts this connection.*Connect GitLab again/.test(revoked.check_detail), "a grant revoked on GitLab is noted on the connection at the next run", revoked.check_detail);
      const removedLab = await connections.removeConnection(tx, lab.id, "gitlab", labActor, { api: host.fetcher });
      check(new RegExp(`revoke ${instance.name} in GitLab|revoked too`).test(removedLab.note ?? "") && host.revokedGitlab.length === 1, "removed here, its grant is revoked at GitLab too (or it says where to)", removedLab.note);
    }

    section("Bitbucket: its consent screen, the repository, a draft pull request");
    {
      const bucket = await brand("bitbucket");
      const bucketAdmin = await person("bitbucket-admin", bucket.id, "client_admin");
      const bucketActor = { userId: bucketAdmin, byAgency: false };
      const { piece: bucketPiece } = await approvedPiece(tx, bucket.id, bucketActor);
      const start = await apps.startConnect(tx, { organizationId: bucket.id, userId: bucketAdmin, provider: "bitbucket" });
      const consent = new URL(start.url);
      check(consent.origin + consent.pathname === "https://bitbucket.org/site/oauth2/authorize" && consent.searchParams.get("state") === start.state && consent.searchParams.get("response_type") === "code", "Connect Bitbucket goes to Bitbucket's consent screen, with the one-time value");
      const code = host.approve(start.url, "alice");
      await apps.finishConnect(tx, { organizationId: bucket.id, provider: "bitbucket", cookieState: start.state, state: code.state, code: code.code, userId: bucketAdmin, fetcher: host.fetcher });
      const listed = await apps.pendingChoice(tx, bucket.id, bucketAdmin);
      check(listed?.choices[0]?.name === "acme/site" && listed.choices[0].id === "{b1c2}", "back from Bitbucket: the repositories the person can write to, workspace by workspace");
      await connections.saveRepositoryChoice(tx, bucket.id, bucketAdmin, { provider: "bitbucket", repository: "{b1c2}" }, bucketActor, { api: host.fetcher });
      const bucketSent = await connections.sendPiece(tx, bucket.id, bucketPiece, "bitbucket", bucketActor, { api: host.fetcher, gitRemote: bareRepository("bitbucket-site"), now: at(10, 10) });
      const pr = host.merges.bitbucket.at(-1)!;
      check(bucketSent.link === "https://bitbucket.org/acme/site/pull-requests/9" && pr.body.draft === true && (pr.body.destination as { branch: { name: string } }).branch.name === "main", "an approved draft arrives as a draft pull request", pr.body);
      const removedBucket = await connections.removeConnection(tx, bucket.id, "bitbucket", bucketActor);
      check(/Personal settings → App authorizations/.test(removedBucket.note ?? ""), "removed here, it says where to revoke Bitbucket's access");
    }

    throw new Done();
  }).catch((error) => {
    if (!(error instanceof Done)) throw error;
  });

  section("Three renewals at the same moment each get a working token (a committed brand, deleted after)");
  {
    const host = hosts({ renewal: 300 });
    const pool = connect({ max: 4 });
    const tag = randomBytes(4).toString("hex");
    try {
      const [org] = await pool`insert into organizations (slug, name, kind, website) values (${`repo-apps-race-${tag}`}, 'Acme (repository apps race)', 'client', 'https://acme.example') returning id`;
      committed = org.id as string;
      await pool`insert into workspaces (organization_id, plan) values (${org.id}, 'starter')`;
      const id = randomUUID();
      await pool`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${`race-${tag}@repository-apps-test.invalid`})`;
      await pool`insert into organization_members (organization_id, user_id, role) values (${org.id}, ${id}, 'client_admin')`;
      const start = await apps.startConnect(pool, { organizationId: org.id, userId: id, provider: "gitlab" });
      const code = host.approve(start.url, "alice");
      await apps.finishConnect(pool, { organizationId: org.id, provider: "gitlab", cookieState: start.state, state: code.state, code: code.code, userId: id, fetcher: host.fetcher });
      await connections.saveRepositoryChoice(pool, org.id, id, { provider: "gitlab", repository: "77" }, { userId: id, byAgency: false }, { api: host.fetcher });
      // Four connections open first, so the three really start together.
      await Promise.all([1, 2, 3, 4].map(() => pool`select pg_sleep(0.2)`));
      const runs = await Promise.all([1, 2, 3].map(() => connections.publishingFor(pool, org.id, { api: host.fetcher })));
      check(runs.every((run) => run.repository?.kind === "gitlab" && run.skipped.length === 0), "each of three at once gets a token (one renewal at a time, under the row's lock)", runs.map((run) => run.skipped));
      const [after] = await pool`select check_ok from website_connections where organization_id = ${org.id}`;
      check(after.check_ok !== false && host.grants.gitlab.size === 1, "and the connection still works, with one grant alive");
    } finally {
      if (committed) await pool`delete from organizations where id = ${committed}`;
      await pool`delete from auth.users where email like ${`%-${tag}@repository-apps-test.invalid`}`;
      committed = null;
      await pool.end();
    }
  }
} catch (error) {
  if (!(error instanceof Done)) {
    console.error(error instanceof Error ? error.stack : error);
    failures++;
  }
} finally {
  if (committed) await sql`delete from organizations where id = ${committed}`;
  await sql.end();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nA repository connects with a button, keeps no long-lived secret on GitHub, and drafts arrive as requests on all three hosts. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
