import crypto from "node:crypto";
import { withRetry, type Sql } from "./lib/db.ts";
import { DraftRefused } from "./drafts.ts";
import { open, seal } from "./secrets.ts";
import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   Connecting a repository with a button: this server's
   GitHub App, and GitLab's and Bitbucket's own consent screens.

   - GitHub: "Connect GitHub" sends the person to GitHub's screen to
     install the app on the repositories they pick (contents and pull
     requests: read and write; metadata: read). GitHub then sends them to
     the setup address, which only passes them on to GitHub's sign-in
     for this app; its return carries the one-time value and a code. The
     code is exchanged (with the PKCE verifier) for the person's own
     token, which lists the installations and repositories THEY can
     reach: the installation the setup address named counts only if it
     is among them. That token is used for nothing else and revoked.
     For each send, the server asks GitHub for a token that lasts an
     hour, for that one repository (installationToken); nothing
     long-lived is kept.
   - GitLab (gitlab.com) and Bitbucket Cloud: their consent screens
     (GitLab with PKCE). What they return is a refresh token, sealed as a
     sign-in is; each use renews it (both now rotate it), under the
     connection's row lock so two uses never race.
   - The one-time value: random, carried by a cookie (http-only, lax,
     on /api/connect only) and by the host's return; only its hash is
     stored, tied to the person and the brand, 20 minutes to come back,
     then 30 to choose, used once. The return must carry the same value
     as the cookie, for the same signed-in person.
   - Hosts are asked with `fetcher` (stand-ins in tests).
   --------------------------------------------------------------- */

/** A user-facing reason (said as it is). */
export class ConnectionRefused extends DraftRefused {}

/** The repository can't be reached through its connection any more: what happened, and how to put it back. */
export class RepositoryAccessLost extends ConnectionRefused {}

export const PROVIDERS = ["github", "gitlab", "bitbucket"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const isProvider = (value: string): value is Provider => (PROVIDERS as readonly string[]).includes(value);
export const PROVIDER_NAMES: Record<Provider, string> = { github: "GitHub", gitlab: "GitLab", bitbucket: "Bitbucket" };

const BACK_MINUTES = 20;
const CHOOSE_MINUTES = 30;
const TIMEOUT_MS = 20_000;

/* ---------- This server's apps ---------- */

type GitHubApp = { id: string; clientId: string; clientSecret: string; slug: string; privateKey: crypto.KeyObject };
type OAuthApp = { clientId: string; clientSecret: string };

const env = (name: string) => process.env[name]?.trim() || "";

/** Its private key as GitHub gives it (PEM, with real or written-out line breaks), or that PEM in base64. */
function privateKeyFrom(value: string) {
  const pem = value.includes("BEGIN") ? value.replace(/\\n/g, "\n") : Buffer.from(value, "base64").toString("utf8");
  return crypto.createPrivateKey(pem);
}

/** The GitHub App's settings, when all five are set (null otherwise: the button isn't shown). */
export function githubApp(): GitHubApp | null {
  const [id, clientId, clientSecret, slug, key] = ["GITHUB_APP_ID", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_SLUG", "GITHUB_APP_PRIVATE_KEY"].map(env);
  if (!id || !clientId || !clientSecret || !slug || !key) return null;
  if (!/^\d{1,12}$/.test(id) || !/^[a-z0-9-]{1,40}$/.test(slug)) throw new Error("GITHUB_APP_ID must be the app's number and GITHUB_APP_SLUG its name in its address.");
  return { id, clientId, clientSecret, slug, privateKey: privateKeyFrom(key) };
}

function oauthApp(provider: "gitlab" | "bitbucket"): OAuthApp | null {
  const prefix = provider === "gitlab" ? "GITLAB" : "BITBUCKET";
  const clientId = env(`${prefix}_CLIENT_ID`);
  const clientSecret = env(`${prefix}_CLIENT_SECRET`);
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** Which buttons this server offers. */
export function appsConfigured(): Record<Provider, boolean> {
  let github = false;
  try {
    github = githubApp() !== null;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
  }
  return { github, gitlab: oauthApp("gitlab") !== null, bitbucket: oauthApp("bitbucket") !== null };
}

const siteBase = () => (process.env.SITE_URL ?? "http://localhost:3100").replace(/\/+$/, "");
/** Where each host sends the person back (registered with the app). */
export const callbackUrl = (provider: Provider) => `${siteBase()}/api/connect/${provider}/callback`;
/** GitHub's "Setup URL", after an install. */
export const setupUrl = () => `${siteBase()}/api/connect/github/setup`;

/* ---------- Asking the hosts ---------- */

type Answer = { status: number; ok: boolean; body: Record<string, unknown> | unknown[] | null; headers: Headers };

async function ask(fetcher: typeof fetch, url: string, init: RequestInit = {}): Promise<Answer> {
  const response = await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await response.text().catch(() => "");
  let body: Answer["body"] = null;
  try {
    body = text ? (JSON.parse(text) as Answer["body"]) : null;
  } catch {
    // Not JSON (an error page): no body.
  }
  return { status: response.status, ok: response.ok, body, headers: response.headers };
}

const record = (body: Answer["body"]) => (body && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
const list = (body: Answer["body"]) => (Array.isArray(body) ? body : []) as Record<string, unknown>[];
const said = (body: Answer["body"]) => {
  const value = record(body);
  const message = value.error_description ?? value.message ?? (value.error as { message?: unknown } | undefined)?.message ?? value.error;
  return typeof message === "string" ? message.slice(0, 200) : "";
};

const GITHUB_API = "https://api.github.com";
const githubHeaders = (authorization: string) => ({ Authorization: authorization, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": instance.userAgent });

/** A JSON Web Token for the app itself (RS256, nine minutes; issued a minute back, for clock drift). */
export function appJwt(app: GitHubApp, now = Date.now()) {
  const seconds = Math.floor(now / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: seconds - 60, exp: seconds + 540, iss: app.clientId })}`;
  return `${unsigned}.${crypto.sign("RSA-SHA256", Buffer.from(unsigned), app.privateKey).toString("base64url")}`;
}

function requireGitHubApp() {
  const app = githubApp();
  if (!app) throw new ConnectionRefused("Connecting GitHub with a button isn't set up on this server yet. Use a token instead.");
  return app;
}

/** What the app may do with a token: write the branch and the pull request; read the repository's details. */
export const APP_PERMISSIONS = { contents: "write", pull_requests: "write", metadata: "read" } as const;

const installationPage = (account: { login?: string; type?: string } | null, installationId: number) =>
  account?.type === "Organization" && account.login ? `https://github.com/organizations/${account.login}/settings/installations/${installationId}` : `https://github.com/settings/installations/${installationId}`;

/**
 * A token that lasts an hour and reaches only this repository, for one
 * send or one check. The installation is asked about first, so a removed
 * app or repository is said plainly.
 */
export async function installationToken(installationId: number, repositoryId: number, options: { fetcher?: typeof fetch; now?: number } = {}) {
  const app = requireGitHubApp();
  const fetcher = options.fetcher ?? fetch;
  const auth = githubHeaders(`Bearer ${appJwt(app, options.now)}`);
  const installation = await ask(fetcher, `${GITHUB_API}/app/installations/${installationId}`, { headers: auth });
  if (installation.status === 404) {
    throw new RepositoryAccessLost(`${instance.name}'s GitHub App was uninstalled from the account that held this repository, so drafts can't reach it. Connect GitHub again to install it.`);
  }
  if (installation.status === 401) throw new ConnectionRefused("GitHub didn't accept this server's app sign-in. Try again later; if it lasts, tell us.");
  if (!installation.ok) throw new ConnectionRefused(`GitHub answered ${installation.status} about the app's installation.`);
  const details = record(installation.body);
  const account = (details.account ?? null) as { login?: string; type?: string } | null;
  if (details.suspended_at) {
    throw new RepositoryAccessLost(`${instance.name}'s GitHub App is suspended on ${account?.login ?? "that account"}, so drafts can't reach the repository. Unsuspend it on GitHub: ${installationPage(account, installationId)}`);
  }
  const minted = await ask(fetcher, `${GITHUB_API}/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ repository_ids: [repositoryId], permissions: APP_PERMISSIONS }),
  });
  const token = record(minted.body);
  if (minted.status === 422 || minted.status === 404) {
    throw new RepositoryAccessLost(`The repository isn't among those ${instance.name}'s GitHub App can reach any more (it was removed from the app, or deleted). Add it back on GitHub: ${installationPage(account, installationId)}, or connect GitHub again.`);
  }
  if (minted.status === 403) throw new RepositoryAccessLost(`GitHub refused the app a token for the repository (${said(minted.body) || "forbidden"}). Check the app's access on GitHub: ${installationPage(account, installationId)}`);
  if (!minted.ok || typeof token.token !== "string") throw new ConnectionRefused(`GitHub answered ${minted.status} when asked for a token${said(minted.body) ? `: ${said(minted.body)}` : ""}.`);
  // The token must reach this repository alone.
  const reaches = Array.isArray(token.repositories) ? (token.repositories as { id?: number }[]).map((item) => item.id) : null;
  if (reaches && (reaches.length !== 1 || reaches[0] !== repositoryId)) throw new ConnectionRefused("GitHub gave a token for other repositories than the one connected, so it wasn't used.");
  return { token: token.token, expiresAt: typeof token.expires_at === "string" ? token.expires_at : null, account: account?.login ?? null, accountType: account?.type ?? null };
}

/** Where to uninstall the app, or change its repositories, on GitHub. */
export const githubInstallationPage = installationPage;

/* ---------- Starting, coming back, choosing ---------- */

export const connectCookie = (provider: Provider) => `ga_connect_${provider}`;
const hash = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const challengeOf = (verifier: string) => crypto.createHash("sha256").update(verifier).digest("base64url");
const sealContext = (organizationId: string, provider: Provider) => ({ organizationId, kind: `connect-${provider}` });

function authorizeUrl(provider: Provider, state: string, verifier: string) {
  if (provider === "github") {
    const app = requireGitHubApp();
    return `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id: app.clientId, redirect_uri: callbackUrl("github"), state, code_challenge: challengeOf(verifier), code_challenge_method: "S256", allow_signup: "false" })}`;
  }
  const app = oauthApp(provider);
  if (!app) throw new ConnectionRefused(`Connecting ${PROVIDER_NAMES[provider]} isn't set up on this server yet.`);
  if (provider === "gitlab") {
    return `https://gitlab.com/oauth/authorize?${new URLSearchParams({ client_id: app.clientId, redirect_uri: callbackUrl("gitlab"), response_type: "code", state, scope: "api", code_challenge: challengeOf(verifier), code_challenge_method: "S256" })}`;
  }
  // Bitbucket: the return address and the access (Repositories: write, Pull requests: write, Account: read) are the consumer's own.
  return `https://bitbucket.org/site/oauth2/authorize?${new URLSearchParams({ client_id: app.clientId, response_type: "code", state })}`;
}

/**
 * The first step: a one-time value tied to this person and brand, and
 * where to send them (GitHub's install screen, or straight to its
 * sign-in when the app is already installed; GitLab's or Bitbucket's
 * consent screen). The caller puts `state` in the cookie.
 */
export async function startConnect(sql: Sql, input: { organizationId: string; userId: string; provider: Provider; installed?: boolean; now?: Date }) {
  const now = input.now ?? new Date();
  const state = crypto.randomBytes(32).toString("base64url");
  const verifier = crypto.randomBytes(32).toString("base64url");
  const url = input.provider === "github" && !input.installed ? `https://github.com/apps/${requireGitHubApp().slug}/installations/new?${new URLSearchParams({ state })}` : authorizeUrl(input.provider, state, verifier);
  await withRetry(() => sql`delete from repository_connects where expires_at < ${now} or (organization_id = ${input.organizationId} and user_id = ${input.userId})`);
  await withRetry(
    () => sql`
      insert into repository_connects (organization_id, user_id, provider, state_hash, verifier, expires_at)
      values (${input.organizationId}, ${input.userId}, ${input.provider}, ${hash(state)}, ${seal(verifier, sealContext(input.organizationId, input.provider))}, ${new Date(now.getTime() + BACK_MINUTES * 60_000)})`,
  );
  return { state, url };
}

/** The brand a connection under way is for (to ask whether the person still plans its content, and to send them back to its Website page), from this browser's value. */
export async function brandOfConnect(sql: Sql, cookieState: string | null) {
  if (!cookieState || !/^[A-Za-z0-9_-]{20,100}$/.test(cookieState)) return null;
  const [row] = await withRetry(() => sql`select o.slug from repository_connects c join organizations o on o.id = c.organization_id where c.state_hash = ${hash(cookieState)}`);
  return (row?.slug as string | undefined) ?? null;
}

type Pending = { id: string; organization_id: string; slug: string; user_id: string; provider: Provider; verifier: string; installation: string | null; returned_at: Date | null; expires_at: Date };

/**
 * The connection under way that this browser's value names, for the brand
 * the caller was allowed (by its id); refused when it's missing, used, out
 * of time, another provider's or another brand's.
 */
async function pendingFor(sql: Sql, organizationId: string, provider: Provider, cookieState: string | null, returnedState: string | null, now: Date): Promise<Pending> {
  if (!cookieState || !/^[A-Za-z0-9_-]{20,100}$/.test(cookieState)) throw new ConnectionRefused(`This browser has no ${PROVIDER_NAMES[provider]} connection under way. Start again from your brand's Website page.`);
  if (returnedState !== null && returnedState !== cookieState) throw new ConnectionRefused(`That return from ${PROVIDER_NAMES[provider]} doesn't belong to the connection this browser started, so nothing was connected. Start again from your brand's Website page.`);
  const [row] = await withRetry(
    () => sql`
      select c.id, c.organization_id, o.slug, c.user_id, c.provider, c.verifier, c.installation::text as installation, c.returned_at, c.expires_at
      from repository_connects c join organizations o on o.id = c.organization_id
      where c.state_hash = ${hash(cookieState)}`,
  );
  if (!row || row.organization_id !== organizationId || row.provider !== provider || row.returned_at) throw new ConnectionRefused(`That ${PROVIDER_NAMES[provider]} connection was already finished, or isn't this browser's. Start again from your brand's Website page.`);
  if (new Date(row.expires_at) < now) throw new ConnectionRefused(`That ${PROVIDER_NAMES[provider]} connection took more than ${BACK_MINUTES} minutes, so it ended. Start again from your brand's Website page.`);
  return row as unknown as Pending;
}

/**
 * GitHub's setup address, after the install screen: the person is
 * passed on to GitHub's sign-in for the app, with the same one-time
 * value. The installation GitHub names here is only a claim, kept to be
 * checked on the way back. A request to an organization's owner (the
 * person can't install there) ends the connection, with what happens next.
 */
export async function githubSetup(sql: Sql, input: { organizationId: string; cookieState: string | null; state: string | null; installationId: string | null; setupAction: string | null; userId: string; now?: Date }) {
  const now = input.now ?? new Date();
  const pending = await pendingFor(sql, input.organizationId, "github", input.cookieState, input.state, now);
  if (pending.user_id !== input.userId) throw new ConnectionRefused("That GitHub connection was started by someone else, so nothing was connected. Start again from your brand's Website page.");
  if (input.setupAction === "request") {
    await withRetry(() => sql`delete from repository_connects where id = ${pending.id}`);
    return {
      slug: pending.slug,
      notice: `GitHub asked the organization's owner to approve ${instance.name}'s app. Once they have, use "Already installed? Choose a repository" under GitHub.`,
      url: null,
    };
  }
  const claimed = input.installationId && /^\d{1,15}$/.test(input.installationId) ? input.installationId : null;
  await withRetry(() => sql`update repository_connects set installation = ${claimed} where id = ${pending.id}`);
  return { slug: pending.slug, notice: null, url: authorizeUrl("github", input.cookieState!, open(pending.verifier, sealContext(pending.organization_id, "github"))) };
}

export type Choice = { id: string; name: string; branch: string | null; installation?: number; private?: boolean };

type Tokens = { access: string; refresh: string | null };

async function exchangeCode(provider: Provider, code: string, verifier: string, fetcher: typeof fetch): Promise<Tokens> {
  const form = (values: Record<string, string>) => new URLSearchParams(values).toString();
  let answer: Answer;
  if (provider === "github") {
    const app = requireGitHubApp();
    answer = await ask(fetcher, "https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": instance.userAgent },
      body: form({ client_id: app.clientId, client_secret: app.clientSecret, code, redirect_uri: callbackUrl("github"), code_verifier: verifier }),
    });
  } else if (provider === "gitlab") {
    const app = oauthApp("gitlab")!;
    answer = await ask(fetcher, "https://gitlab.com/oauth/token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: form({ grant_type: "authorization_code", client_id: app.clientId, client_secret: app.clientSecret, code, redirect_uri: callbackUrl("gitlab"), code_verifier: verifier }),
    });
  } else {
    const app = oauthApp("bitbucket")!;
    answer = await ask(fetcher, "https://bitbucket.org/site/oauth2/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64")}` },
      body: form({ grant_type: "authorization_code", code }),
    });
  }
  const body = record(answer.body);
  if (!answer.ok || typeof body.access_token !== "string" || body.error) {
    throw new ConnectionRefused(`${PROVIDER_NAMES[provider]} didn't confirm the sign-in (${said(answer.body) || answer.status}). Start again from your brand's Website page.`);
  }
  return { access: body.access_token, refresh: typeof body.refresh_token === "string" ? body.refresh_token : null };
}

/**
 * A fresh access token from a saved refresh token, and the refresh token
 * that replaces it (GitLab and Bitbucket both rotate them: the old one
 * stops working once used).
 */
export async function refreshGrant(provider: "gitlab" | "bitbucket", refresh: string, fetcher: typeof fetch = fetch): Promise<{ access: string; refresh: string }> {
  const app = oauthApp(provider);
  if (!app) throw new ConnectionRefused(`${PROVIDER_NAMES[provider]} connections aren't set up on this server any more.`);
  const answer =
    provider === "gitlab"
      ? await ask(fetcher, "https://gitlab.com/oauth/token", {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: callbackUrl("gitlab") }).toString(),
        })
      : await ask(fetcher, "https://bitbucket.org/site/oauth2/access_token", {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64")}` },
          body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh }).toString(),
        });
  const body = record(answer.body);
  if (answer.status === 400 || answer.status === 401) {
    const where = provider === "gitlab" ? "GitLab (User settings → Applications)" : "Bitbucket (Personal settings → App authorizations)";
    throw new RepositoryAccessLost(`${PROVIDER_NAMES[provider]} no longer accepts this connection: it was revoked in ${where}, or went unused too long. Connect ${PROVIDER_NAMES[provider]} again.`);
  }
  if (!answer.ok || typeof body.access_token !== "string") throw new ConnectionRefused(`${PROVIDER_NAMES[provider]} answered ${answer.status} when the connection was renewed.`);
  return { access: body.access_token, refresh: typeof body.refresh_token === "string" ? body.refresh_token : refresh };
}

/** GitLab's revocation of a refresh token, when a connection is removed (best effort). */
export async function revokeGitLab(refresh: string, fetcher: typeof fetch = fetch) {
  const app = oauthApp("gitlab");
  if (!app) return false;
  try {
    const answer = await ask(fetcher, "https://gitlab.com/oauth/revoke", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, token: refresh }).toString(),
    });
    return answer.ok;
  } catch {
    return false;
  }
}

/** The person's own GitHub token, given back once its listing is done (best effort; it would expire in 8 hours anyway). */
async function revokeGitHubUserToken(access: string, fetcher: typeof fetch) {
  const app = githubApp();
  if (!app) return;
  try {
    await ask(fetcher, `${GITHUB_API}/applications/${app.clientId}/token`, {
      method: "DELETE",
      headers: { ...githubHeaders(`Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64")}`), "Content-Type": "application/json" },
      body: JSON.stringify({ access_token: access }),
    });
  } catch {
    // It lapses on its own.
  }
}

const MAX_PAGES = 5;

/** GitHub: the app's installations this person can reach, and in them the repositories they can push to. */
async function githubChoices(access: string, fetcher: typeof fetch) {
  const app = requireGitHubApp();
  const headers = githubHeaders(`Bearer ${access}`);
  const installations: { id: number; account: { login?: string; type?: string } | null }[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const answer = await ask(fetcher, `${GITHUB_API}/user/installations?per_page=100&page=${page}`, { headers });
    if (!answer.ok) throw new ConnectionRefused(`GitHub answered ${answer.status} when asked which installations you can reach.`);
    const found = (record(answer.body).installations ?? []) as { id?: number; app_id?: number; account?: { login?: string; type?: string } }[];
    for (const item of found) if (typeof item.id === "number" && String(item.app_id) === app.id) installations.push({ id: item.id, account: item.account ?? null });
    if (found.length < 100) break;
  }
  const choices: Choice[] = [];
  for (const installation of installations.slice(0, 20)) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const answer = await ask(fetcher, `${GITHUB_API}/user/installations/${installation.id}/repositories?per_page=100&page=${page}`, { headers });
      if (!answer.ok) break;
      const repositories = (record(answer.body).repositories ?? []) as { id?: number; full_name?: string; default_branch?: string; private?: boolean; permissions?: { push?: boolean } }[];
      for (const repository of repositories) {
        if (typeof repository.id !== "number" || typeof repository.full_name !== "string" || repository.permissions?.push === false) continue;
        choices.push({ id: String(repository.id), name: repository.full_name, branch: repository.default_branch ?? null, installation: installation.id, private: Boolean(repository.private) });
      }
      if (repositories.length < 100) break;
    }
  }
  return { installations: installations.map((item) => item.id), choices, account: installations[0]?.account?.login ?? null };
}

/** GitLab: the projects this person can push to (Developer or more). */
async function gitlabChoices(access: string, fetcher: typeof fetch) {
  const headers = { Authorization: `Bearer ${access}`, Accept: "application/json" };
  const choices: Choice[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const answer = await ask(fetcher, `https://gitlab.com/api/v4/projects?membership=true&min_access_level=30&archived=false&order_by=last_activity_at&per_page=100&page=${page}`, { headers });
    if (!answer.ok) throw new ConnectionRefused(`GitLab answered ${answer.status} when asked for your projects.`);
    const projects = list(answer.body) as { id?: number; path_with_namespace?: string; default_branch?: string; visibility?: string }[];
    for (const project of projects) {
      if (typeof project.id === "number" && typeof project.path_with_namespace === "string") choices.push({ id: String(project.id), name: project.path_with_namespace, branch: project.default_branch ?? null, private: project.visibility !== "public" });
    }
    if (projects.length < 100) break;
  }
  const user = await ask(fetcher, "https://gitlab.com/api/v4/user", { headers }).catch(() => null);
  const account = user?.ok ? record(user.body).username : null;
  return { installations: [], choices, account: typeof account === "string" ? account : null };
}

/** Bitbucket: the repositories this person can write to, workspace by workspace (Bitbucket has no list across workspaces). */
async function bitbucketChoices(access: string, fetcher: typeof fetch) {
  const headers = { Authorization: `Bearer ${access}`, Accept: "application/json" };
  const workspaces: string[] = [];
  let next: string | null = "https://api.bitbucket.org/2.0/user/workspaces?pagelen=100";
  for (let page = 0; next && page < MAX_PAGES; page++) {
    const answer: Answer = await ask(fetcher, next, { headers });
    if (!answer.ok) throw new ConnectionRefused(`Bitbucket answered ${answer.status} when asked for your workspaces.`);
    const body = record(answer.body);
    for (const item of (body.values ?? []) as { workspace?: { slug?: string } }[]) if (item.workspace?.slug && /^[\w.-]{1,100}$/.test(item.workspace.slug)) workspaces.push(item.workspace.slug);
    next = typeof body.next === "string" && body.next.startsWith("https://api.bitbucket.org/") ? body.next : null;
  }
  const choices: Choice[] = [];
  for (const workspace of workspaces.slice(0, 20)) {
    let address: string | null = `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(workspace)}?role=contributor&pagelen=100`;
    for (let page = 0; address && page < MAX_PAGES; page++) {
      const answer: Answer = await ask(fetcher, address, { headers });
      if (!answer.ok) break;
      const body = record(answer.body);
      for (const repository of (body.values ?? []) as { uuid?: string; full_name?: string; mainbranch?: { name?: string } | null; is_private?: boolean }[]) {
        if (typeof repository.uuid === "string" && typeof repository.full_name === "string") choices.push({ id: repository.uuid, name: repository.full_name, branch: repository.mainbranch?.name ?? null, private: Boolean(repository.is_private) });
      }
      address = typeof body.next === "string" && body.next.startsWith("https://api.bitbucket.org/") ? body.next : null;
    }
  }
  const user = await ask(fetcher, "https://api.bitbucket.org/2.0/user", { headers }).catch(() => null);
  const account = user?.ok ? record(user.body).username ?? record(user.body).nickname : null;
  return { installations: [], choices, account: typeof account === "string" ? account : null };
}

/**
 * The host's return: the one-time value must match this browser's, for
 * the same signed-in person; the code is exchanged (with the verifier);
 * what the person can reach is listed with their own sign-in. On GitHub,
 * an installation the setup address named that isn't among theirs is
 * refused, and their token is revoked. The repositories to choose from
 * are kept for 30 minutes.
 */
export async function finishConnect(sql: Sql, input: { organizationId: string; provider: Provider; cookieState: string | null; state: string | null; code: string | null; error?: string | null; userId: string; now?: Date; fetcher?: typeof fetch }) {
  const now = input.now ?? new Date();
  const fetcher = input.fetcher ?? fetch;
  const name = PROVIDER_NAMES[input.provider];
  if (input.state === null) throw new ConnectionRefused(`${name}'s return didn't carry the connection's one-time value, so nothing was connected. Start again from your brand's Website page.`);
  const pending = await pendingFor(sql, input.organizationId, input.provider, input.cookieState, input.state, now);
  if (pending.user_id !== input.userId) throw new ConnectionRefused(`That ${name} connection was started by someone else, so nothing was connected. Start again from your brand's Website page.`);
  // Used once, whatever happens next.
  const finished = async () => withRetry(() => sql`delete from repository_connects where id = ${pending.id}`);
  if (input.error || !input.code || !/^[\w.~-]{4,512}$/.test(input.code)) {
    await finished();
    throw new ConnectionRefused(input.error === "access_denied" ? `You didn't allow ${name}, so nothing was connected.` : `${name} didn't send back a sign-in code. Start again from your brand's Website page.`);
  }
  let tokens: Tokens | null = null;
  let listed: { installations: number[]; choices: Choice[]; account: string | null };
  try {
    tokens = await exchangeCode(input.provider, input.code, open(pending.verifier, sealContext(pending.organization_id, input.provider)), fetcher);
    listed = input.provider === "github" ? await githubChoices(tokens.access, fetcher) : input.provider === "gitlab" ? await gitlabChoices(tokens.access, fetcher) : await bitbucketChoices(tokens.access, fetcher);
  } catch (error) {
    await finished();
    throw error;
  } finally {
    // The person's own GitHub token only listed what they can reach.
    if (input.provider === "github" && tokens) await revokeGitHubUserToken((tokens as Tokens).access, fetcher);
  }
  let choices = listed.choices;
  if (input.provider === "github" && pending.installation) {
    const claimed = Number(pending.installation);
    if (!listed.installations.includes(claimed)) {
      await finished();
      throw new ConnectionRefused(`GitHub doesn't show that installation of ${instance.name}'s app among those your GitHub account can reach, so nothing was connected. Start again from your brand's Website page.`);
    }
    choices = choices.filter((choice) => choice.installation === claimed);
  }
  if (!choices.length) {
    await finished();
    throw new ConnectionRefused(
      input.provider === "github"
        ? `${instance.name}'s app isn't on any repository you can push to. Connect GitHub again and pick the repository on GitHub's screen.`
        : input.provider === "gitlab"
          ? "GitLab shows no project where you're a Developer or more."
          : "Bitbucket shows no repository you can write to.",
    );
  }
  const grant = input.provider === "github" ? null : (tokens as Tokens | null)?.refresh ?? null;
  if (input.provider !== "github" && !grant) {
    await finished();
    throw new ConnectionRefused(`${name} didn't give a way to keep the connection (no refresh token). Tell us.`);
  }
  await withRetry(
    () => sql`
      update repository_connects set
        choices = ${sql.json(choices.slice(0, 500) as never)}, account = ${listed.account?.slice(0, 200) ?? null}, returned_at = ${now},
        grant_sealed = ${grant ? seal(grant, sealContext(pending.organization_id, input.provider)) : null},
        expires_at = ${new Date(now.getTime() + CHOOSE_MINUTES * 60_000)}
      where id = ${pending.id}`,
  );
  return { slug: pending.slug, organizationId: pending.organization_id, count: choices.length };
}

export type PendingChoice = { provider: Provider; choices: Choice[]; account: string | null; expiresAt: Date };

/** The repositories this person was given to choose from, for this brand (the latest, in its 30 minutes); null otherwise. */
export async function pendingChoice(sql: Sql, organizationId: string, userId: string, now = new Date()): Promise<PendingChoice | null> {
  const [row] = await withRetry(
    () => sql`
      select provider, choices, account, expires_at from repository_connects
      where organization_id = ${organizationId} and user_id = ${userId} and returned_at is not null and expires_at > ${now}
      order by returned_at desc limit 1`,
  );
  return row ? { provider: row.provider as Provider, choices: row.choices as Choice[], account: (row.account as string | null) ?? null, expiresAt: new Date(row.expires_at) } : null;
}

/** The choice made, checked against what was listed for this person and brand; with the sealed grant opened (GitLab, Bitbucket). */
export async function takeChoice(sql: Sql, input: { organizationId: string; userId: string; provider: Provider; repository: string; now?: Date }) {
  const now = input.now ?? new Date();
  const [row] = await withRetry(
    () => sql`
      select id, choices, account, grant_sealed from repository_connects
      where organization_id = ${input.organizationId} and user_id = ${input.userId} and provider = ${input.provider} and returned_at is not null and expires_at > ${now}
      order by returned_at desc limit 1`,
  );
  if (!row) throw new ConnectionRefused(`Choosing took more than ${CHOOSE_MINUTES} minutes, or the list is gone. Connect ${PROVIDER_NAMES[input.provider]} again.`);
  const choice = (row.choices as Choice[]).find((item) => item.id === input.repository);
  if (!choice) throw new ConnectionRefused("Choose one of the repositories listed.");
  const grant = row.grant_sealed ? open(row.grant_sealed as string, sealContext(input.organizationId, input.provider)) : null;
  return {
    id: row.id as string,
    choice,
    account: (row.account as string | null) ?? null,
    grant,
    /** A renewed grant, kept for another try when the check fails (GitLab and Bitbucket rotate them). */
    keepGrant: (renewed: string) => withRetry(() => sql`update repository_connects set grant_sealed = ${seal(renewed, sealContext(input.organizationId, input.provider))} where id = ${row.id}`),
    done: () => withRetry(() => sql`delete from repository_connects where id = ${row.id}`),
  };
}

/** Stops a connection under way (the person chose another way). */
export async function cancelConnect(sql: Sql, organizationId: string, userId: string) {
  await withRetry(() => sql`delete from repository_connects where organization_id = ${organizationId} and user_id = ${userId}`);
}
