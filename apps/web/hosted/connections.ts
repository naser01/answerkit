import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CmsError, confirmLive, coverFields, loadPlan, loadPublish, PublishBlocked, PublishError, publishPiece, publishToWebflow, publishToWordPress, removeFromWebflow, removeFromWordPress, RepoError, useEnvFile as keysFromEnvFile, type Fetcher, type PublishOptions, type Target } from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { atomically, contentApiView, type ContentApiView } from "./content-api.ts";
import { readPreferences } from "./plans.ts";
import { DraftRefused, liveWords, onWorkspace, planPiece, record, screenOrg, sentLink, type Actor, type DraftRights, type ScreenOrg } from "./drafts.ts";
import { hostedLlmsView, hostedLlmsWritten, type HostedLlms } from "./hosted-llms.ts";
import { saveSummary } from "./reports.ts";
import { appsConfigured, ConnectionRefused, githubInstallationPage, installationToken, PROVIDER_NAMES, refreshGrant, RepositoryAccessLost, revokeGitLab, takeChoice, type PendingChoice, type Provider } from "./repository-apps.ts";
import { open, seal, secretHint, SecretsUnavailable, SecretUnreadable } from "./secrets.ts";
import { localSitesAllowed, siteAddress, SiteAddressRefused, siteFetch, sitePageFetch } from "./site-fetch.ts";
import { workspaceDir } from "./workspaces.ts";
import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   A brand's website, connected once, and approved drafts sent to it:
   a WordPress draft post, a Webflow draft item, or a pull request in a
   repository: on GitHub (through this server's GitHub App, or a pasted
   token), GitLab (a merge request) or Bitbucket. (A Word document needs
   no connection.)

   - The sign-in (an application password or a token) is checked with
     the site before it's kept, then sealed (secrets.ts) and stored in
     website_connections. It is never shown again, never written into
     the workspace, and never part of an export: it is opened only here,
     in memory, to send a draft, and given to the kit directly
     (publishPiece's `credentials`), never through the environment.
   - Sending is the kit's own publishPiece, holding the workspace's lock,
     so publish.json and the re-checks are exactly what `answerkit
     publish` would write. Scheduled runs send approved drafts the same
     way on writing days (runner.ts, through publishingFor).
   - A repository is cloned for the send into a temporary folder outside
     every workspace, with the token in that clone's own settings, and
     the folder is deleted straight after.
   - A repository connected with a button (repository-apps.ts):
     through the GitHub App nothing is kept but the installation's and
     the repository's numbers, and each send asks GitHub for a token for
     that one repository, lasting an hour; GitLab's and Bitbucket's
     refresh tokens are sealed like a sign-in and renewed at each use,
     under the row's lock. One repository per brand. A repository the
     connection can't reach any more (the app uninstalled, the repository
     taken out of it, the grant revoked) is noted on the connection at
     the brand's next daily run, with how to put it back.
   - Who may connect a site and send drafts: the brand's client admins
     and managers (can_plan_content), asked of the database by the caller.
   - A draft's cover and charts go with it (PNG copies the kit makes as
     it sends, never kept): WordPress's media library, Webflow's site
     assets, or the repository. Their uploads go through siteFetch like
     every other request to a client's site; Webflow's upload address is
     used exactly as Webflow returns it. A sign-in that can't upload sends
     the draft without them, and the check says so beforehand.
   --------------------------------------------------------------- */

export const KINDS = ["wordpress", "webflow", "github", "gitlab", "bitbucket"] as const;
export type Kind = (typeof KINDS)[number];
export const isKind = (value: string): value is Kind => (KINDS as readonly string[]).includes(value);
export const TARGET_OF: Record<Kind, Target> = { wordpress: "wordpress", webflow: "webflow", github: "repo", gitlab: "repo", bitbucket: "repo" };
export const KIND_NAMES: Record<Kind, string> = { wordpress: "WordPress", webflow: "Webflow", ...PROVIDER_NAMES };
/** The kinds that are a repository: drafts go to one of them. */
export const REPOSITORY_KINDS = ["github", "gitlab", "bitbucket"] as const satisfies readonly Provider[];
export type RepositoryKind = (typeof REPOSITORY_KINDS)[number];
export const isRepositoryKind = (value: string): value is RepositoryKind => (REPOSITORY_KINDS as readonly string[]).includes(value);
/** What a request is called on each host. */
export const REQUEST_NAMES: Record<RepositoryKind, string> = { github: "pull request", gitlab: "merge request", bitbucket: "pull request" };
export { ConnectionRefused, RepositoryAccessLost };

export type WordPressSettings = { url: string; user: string; name: string | null };
/**
 * siteId: the site the collection is on (for its assets), when the token could say.
 * imageField: the image field the client named for the cover (else the kit finds it); coverIn: where the cover goes.
 * images: whether the token can reach the site's assets (Assets: read and write), when checked.
 */
export type WebflowSettings = { collectionId: string; collection: string; site: string | null; siteId?: string | null; imageField?: string | null; coverIn?: string | null; images?: boolean | null };
/**
 * A repository: owner/name (a GitLab project's full path), the branch for requests, the posts' folder and format.
 * installationId and repositoryId: connected through the GitHub App (no secret kept). repositoryId: GitLab's project
 * number, Bitbucket's repository uuid. account: the host account that connected it.
 */
export type RepositorySettings = {
  repository: string;
  base: string;
  folder: string | null;
  format: "markdown" | "html";
  installationId?: number;
  repositoryId?: number | string;
  account?: string | null;
  accountType?: string | null;
};
export type GitHubSettings = RepositorySettings;
type SettingsOf = { wordpress: WordPressSettings; webflow: WebflowSettings; github: RepositorySettings; gitlab: RepositorySettings; bitbucket: RepositorySettings };

/** What a page may show about a connection: never the sign-in, only its last four characters. */
export type ConnectionView = {
  kind: Kind;
  settings: Record<string, unknown>;
  /** Null when no secret is kept (the GitHub App), or nothing worth showing of it (GitLab's and Bitbucket's grants). */
  hint: string | null;
  checkedAt: Date | null;
  ok: boolean | null;
  detail: string | null;
  updatedAt: Date;
};

export type ConnectionInput =
  | { kind: "wordpress"; url: string; user: string; password: string }
  | { kind: "webflow"; token: string; collectionId?: string; imageField?: string }
  /** A token typed (or kept); with none and a connection through the app, only the branch, folder and format change. */
  | { kind: "github"; repository: string; token: string; base?: string; folder?: string; format?: string }
  /** Connected with the button: only the branch, folder and format change here. */
  | { kind: "gitlab" | "bitbucket"; base?: string; folder?: string; format?: string };

/** For tests: other ways to reach the sites. */
export type SiteFetchers = { site?: typeof fetch; api?: typeof fetch; upload?: typeof fetch; gitRemote?: string };

const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const BRANCH = /^(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const FOLDER = /^(?!.*\.\.)[A-Za-z0-9_][A-Za-z0-9._/-]{0,149}$/;
const COLLECTION = /^[a-f0-9]{24}$/;

const json = async (response: Response) => {
  const text = await response.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
};

/** Takes the sign-in (and anything derived from it) out of a message before anyone sees it. */
function scrub(message: string, secrets: string[]) {
  let text = message;
  for (const secret of secrets.filter((value) => value && value.length >= 6)) {
    for (const form of [secret, secret.replace(/\s+/g, ""), Buffer.from(secret).toString("base64")]) text = text.split(form).join("•••");
  }
  return text.replace(/Basic [A-Za-z0-9+/=]{8,}/g, "Basic •••").replace(/Bearer [A-Za-z0-9._-]{8,}/g, "Bearer •••").slice(0, 480);
}

/* ---------- Checking a sign-in with the site ---------- */

type Checked<K extends Kind> = { settings: SettingsOf[K]; detail: string };

async function checkWordPress(url: string, user: string, password: string, fetcher: typeof fetch): Promise<Checked<"wordpress">> {
  const auth = `Basic ${Buffer.from(`${user}:${password.replace(/\s+/g, "")}`).toString("base64")}`;
  const ask = (address: string) => fetcher(address, { headers: { Authorization: auth, Accept: "application/json" } });
  // Pretty permalinks serve /wp-json/; plain ones only ?rest_route= (as the kit's publishing does).
  let response = await ask(`${url}/wp-json/wp/v2/users/me?context=edit`);
  let data = /json/i.test(response.headers.get("content-type") ?? "") ? await json(response) : null;
  if (response.status === 404 || !data) {
    response = await ask(`${url}/?rest_route=/wp/v2/users/me&context=edit`);
    data = await json(response);
  }
  if (response.status === 401 || response.status === 403) {
    throw new ConnectionRefused(`WordPress didn't accept that user and application password (${response.status}${data?.message ? `: ${String(data.message)}` : ""}). Make an application password in WordPress under Users → Profile → Application Passwords.`);
  }
  if (!response.ok || !data || typeof data.id !== "number") throw new ConnectionRefused(`That doesn't look like a WordPress site we can reach (it answered ${response.status}). Check the address.`);
  const capabilities = (data.capabilities ?? {}) as Record<string, unknown>;
  if (capabilities.edit_posts !== true) throw new ConnectionRefused("That WordPress user can't write posts. Use an author, editor or administrator.");
  const name = typeof data.name === "string" ? data.name : null;
  const uploads = capabilities.upload_files === true;
  return {
    settings: { url, user, name },
    detail: uploads
      ? `Signed in as ${name ?? user}, who can write draft posts and upload their cover and charts.`
      : `Signed in as ${name ?? user}, who can write draft posts but not upload images, so drafts go without their cover and charts. An author, editor or administrator can upload them.`,
  };
}

async function checkWebflow(token: string, collectionId: string | null, imageField: string | null, fetcher: typeof fetch): Promise<Checked<"webflow">> {
  const ask = (route: string) => fetcher(`https://api.webflow.com/v2${route}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  const api = async (route: string) => {
    const response = await ask(route);
    const data = await json(response);
    if (response.status === 401 || response.status === 403) {
      throw new ConnectionRefused(`Webflow didn't accept that token (${response.status}). Use a site API token with CMS: read and write${collectionId ? "" : " and Sites: read"} (the site's settings → Apps & integrations → API access).`);
    }
    if (!response.ok || !data) throw new ConnectionRefused(`Webflow answered ${response.status}${data?.message ? `: ${String(data.message)}` : ""}.`);
    return data;
  };
  let site: string | null = null;
  let siteId: string | null = null;
  if (!collectionId) {
    const found: { id: string; name: string; site: string; siteId: string }[] = [];
    for (const entry of ((await api("/sites")).sites ?? []) as { id: string; displayName?: string }[]) {
      for (const collection of ((await api(`/sites/${entry.id}/collections`)).collections ?? []) as { id: string; displayName?: string; slug?: string }[]) {
        found.push({ id: collection.id, name: collection.displayName ?? collection.slug ?? collection.id, site: entry.displayName ?? entry.id, siteId: entry.id });
      }
    }
    const blog = found.filter((collection) => /blog|post|article|guide|news|insight/i.test(collection.name));
    if (blog.length !== 1) {
      throw new ConnectionRefused(
        found.length
          ? `Say which collection gets the drafts: enter one of these collection ids: ${found.map((collection) => `${collection.id} (${collection.name}, ${collection.site})`).join("; ")}.`
          : "The token's site has no CMS collections. Create a blog collection in Webflow first.",
      );
    }
    collectionId = blog[0].id;
    site = blog[0].site;
    siteId = blog[0].siteId;
  }
  const collection = await api(`/collections/${collectionId}`);
  const fields = (collection.fields ?? []) as { slug: string; displayName?: string; type: string; isRequired?: boolean }[];
  const rich = fields.filter((field) => field.type === "RichText");
  if (!rich.length) throw new ConnectionRefused(`The collection ${String(collection.displayName ?? collectionId)} has no rich text field for the page.`);
  const body = rich.find((field) => /body|content|post|article/i.test(`${field.slug} ${field.displayName ?? ""}`)) ?? rich[0];
  const summary = fields.find((field) => field.type === "PlainText" && field.slug !== "name" && field.slug !== "slug" && /summary|excerpt|description|intro/i.test(`${field.slug} ${field.displayName ?? ""}`));
  // The cover's image field: the one named, or the kit's choice (a "Main image" and the like).
  let cover: { slug: string; displayName?: string }[];
  try {
    cover = coverFields(fields, imageField);
  } catch (error) {
    throw new ConnectionRefused((error as Error).message.replace(/ Change publish\.webflow\.image_field.*$/, " Enter one of those, or leave it blank."));
  }
  const filled = new Set(["name", "slug", body.slug, summary?.slug, ...cover.map((field) => field.slug)].filter(Boolean));
  const missing = fields.filter((field) => field.isRequired && !filled.has(field.slug));
  if (missing.length) throw new ConnectionRefused(`The collection requires ${missing.map((field) => field.displayName ?? field.slug).join(", ")}, which drafts don't fill. Make them optional in Webflow.`);
  const name = String(collection.displayName ?? collectionId);
  // The site the collection is on, for its assets: the token's only site, or the one holding the collection.
  if (!siteId) {
    const listed = await ask("/sites");
    const sites = listed.ok ? (((await json(listed))?.sites ?? []) as { id: string; displayName?: string }[]) : [];
    const holds = async (entry: { id: string }) => {
      const collections = await ask(`/sites/${entry.id}/collections`);
      return (((collections.ok ? await json(collections) : null)?.collections ?? []) as { id: string }[]).some((item) => item.id === collectionId);
    };
    for (const entry of sites) {
      if (sites.length === 1 || (await holds(entry))) {
        siteId = entry.id;
        site ??= entry.displayName ?? null;
        break;
      }
    }
  }
  // Assets: reading them is the check (writing can't be tried without uploading a file).
  let images: boolean | null = null;
  if (siteId) {
    const assets = await ask(`/sites/${siteId}/assets?limit=1`);
    images = assets.ok ? true : assets.status === 401 || assets.status === 403 ? false : null;
  }
  const coverIn = cover.map((field) => field.displayName ?? field.slug).join(" and ") || null;
  const imageDetail =
    images === false
      ? " The token can't reach the site's assets, so drafts go without their cover and charts: make a new token with Assets: read and write as well."
      : !siteId
        ? " We couldn't tell which site the collection is on (the token needs Sites: read), so drafts go without their cover and charts."
        : coverIn
          ? ` The cover goes in ${coverIn}; charts go in the body.`
          : " The collection has no image field, so only the charts go (in the body). Add a Main image field in Webflow to carry the cover.";
  return {
    settings: { collectionId, collection: name, site, siteId, imageField: imageField || null, coverIn, images },
    detail: `Drafts go to the ${name} collection, as draft items.${imageDetail}`,
  };
}

async function checkGitHub(repository: string, token: string, base: string | null, folder: string | null, format: "markdown" | "html", fetcher: typeof fetch, viaApp = false): Promise<Checked<"github">> {
  const api = (route: string) =>
    fetcher(`https://api.github.com/repos/${repository}${route}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } });
  const response = await api("");
  const data = await json(response);
  if (response.status === 401) throw new ConnectionRefused(viaApp ? "GitHub didn't accept the app's token." : "GitHub didn't accept that token.");
  if (response.status === 404 || response.status === 403) {
    throw new ConnectionRefused(viaApp ? `GitHub can't show ${repository} to ${instance.name}'s app. Connect GitHub again and pick the repository.` : `GitHub can't show ${repository} to this token. Add the repository under the token's Repository access.`);
  }
  if (!response.ok || !data) throw new ConnectionRefused(`GitHub answered ${response.status}${data?.message ? `: ${String(data.message)}` : ""}.`);
  const permissions = (data.permissions ?? null) as Record<string, unknown> | null;
  if (permissions && permissions.push === false) throw new ConnectionRefused("This token can only read the repository. It needs Contents: read and write, and Pull requests: read and write.");
  const branch = base ?? String(data.default_branch ?? "main");
  if (base) {
    const found = await api(`/branches/${encodeURIComponent(base)}`);
    if (found.status === 404) throw new ConnectionRefused(`${repository} has no branch called ${base}.`);
  }
  return {
    settings: { repository, base: branch, folder, format },
    detail: `Drafts go to ${repository} as pull requests against ${branch}${folder ? `, in ${folder}` : ""}${format === "html" ? ", as static pages" : ""}${viaApp ? `, through ${instance.name}'s GitHub App (no token is kept)` : ""}.`,
  };
}

/** A GitLab project, reached with a token from the connection's grant: Developer or more, and the branch there. */
async function checkGitLab(project: string | number, token: string, base: string | null, folder: string | null, format: "markdown" | "html", fetcher: typeof fetch): Promise<Checked<"gitlab">> {
  const api = (route: string) => fetcher(`https://gitlab.com/api/v4/projects/${encodeURIComponent(String(project))}${route}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  const response = await api("");
  const data = await json(response);
  if (response.status === 401) throw new RepositoryAccessLost("GitLab didn't accept the connection. Connect GitLab again.");
  if (response.status === 404 || response.status === 403) throw new RepositoryAccessLost("GitLab can't show the project to this connection any more. Connect GitLab again and choose it.");
  if (!response.ok || !data || typeof data.path_with_namespace !== "string") throw new ConnectionRefused(`GitLab answered ${response.status}${data?.message ? `: ${String(data.message)}` : ""}.`);
  const access = (data.permissions ?? {}) as { project_access?: { access_level?: number } | null; group_access?: { access_level?: number } | null };
  const level = Math.max(access.project_access?.access_level ?? 0, access.group_access?.access_level ?? 0);
  if (data.permissions && level < 30) throw new ConnectionRefused(`You're not a Developer (or more) on ${data.path_with_namespace}, so merge requests can't be opened there.`);
  const branch = base ?? String(data.default_branch ?? "main");
  if (base && (await api(`/repository/branches/${encodeURIComponent(base)}`)).status === 404) throw new ConnectionRefused(`${data.path_with_namespace} has no branch called ${base}.`);
  return {
    settings: { repository: data.path_with_namespace, repositoryId: Number(data.id), base: branch, folder, format },
    detail: `Drafts go to ${data.path_with_namespace} as merge requests against ${branch}${folder ? `, in ${folder}` : ""}${format === "html" ? ", as static pages" : ""}.`,
  };
}

/** A Bitbucket repository, reached with a token from the connection's grant, and the branch there. */
async function checkBitbucket(repository: string, token: string, base: string | null, folder: string | null, format: "markdown" | "html", fetcher: typeof fetch): Promise<Checked<"bitbucket">> {
  const api = (route: string) => fetcher(`https://api.bitbucket.org/2.0/repositories/${repository}${route}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  const response = await api("");
  const data = await json(response);
  if (response.status === 401) throw new RepositoryAccessLost("Bitbucket didn't accept the connection. Connect Bitbucket again.");
  if (response.status === 404 || response.status === 403) throw new RepositoryAccessLost(`Bitbucket can't show ${repository} to this connection any more. Connect Bitbucket again and choose it.`);
  if (!response.ok || !data || typeof data.full_name !== "string") throw new ConnectionRefused(`Bitbucket answered ${response.status}.`);
  const branch = base ?? String((data.mainbranch as { name?: string } | null)?.name ?? "main");
  if (base && (await api(`/refs/branches/${encodeURIComponent(base)}`)).status === 404) throw new ConnectionRefused(`${data.full_name} has no branch called ${base}.`);
  return {
    settings: { repository: data.full_name, repositoryId: typeof data.uuid === "string" ? data.uuid : undefined, base: branch, folder, format },
    detail: `Drafts go to ${data.full_name} as pull requests against ${branch}${folder ? `, in ${folder}` : ""}${format === "html" ? ", as static pages" : ""}.`,
  };
}

/** The branch, folder and format typed for a repository, checked before anything is asked. */
function repositoryFields(input: { base?: string; folder?: string; format?: string }) {
  const base = text(input.base, 100) || null;
  if (base && !BRANCH.test(base)) throw new ConnectionRefused("That isn't a branch name.");
  const folder = text(input.folder, 150).replace(/^\/+|\/+$/g, "") || null;
  if (folder && !FOLDER.test(folder)) throw new ConnectionRefused("Enter the folder inside the repository, such as src/content/blog.");
  return { base, folder, format: input.format === "html" ? ("html" as const) : ("markdown" as const) };
}

/* ---------- Saving, checking again, removing ---------- */

type Stored = { kind: Kind; settings: Record<string, unknown>; secret: string | null; ok?: boolean | null };

async function storedRow(sql: Sql, organizationId: string, kind: Kind): Promise<Stored | null> {
  const [row] = await withRetry(() => sql`select kind, settings, secret, check_ok from website_connections where organization_id = ${organizationId} and kind = ${kind}`);
  return row ? { kind: row.kind as Kind, settings: row.settings as Record<string, unknown>, secret: (row.secret as string | null) ?? null, ok: row.check_ok as boolean | null } : null;
}

function opened(organizationId: string, stored: Stored) {
  if (stored.secret === null) throw new ConnectionRefused(`The ${KIND_NAMES[stored.kind]} connection keeps no sign-in.`);
  try {
    return open(stored.secret, { organizationId, kind: stored.kind });
  } catch (error) {
    if (error instanceof SecretUnreadable || error instanceof SecretsUnavailable) throw new ConnectionRefused(`The saved ${KIND_NAMES[stored.kind]} sign-in can't be used (${error.message}). Connect the site again.`);
    throw error;
  }
}

const text = (value: unknown, max = 300) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Through the GitHub App: an installation and a repository, no secret. */
const viaApp = (settings: Record<string, unknown>) => typeof settings.installationId === "number";

/**
 * GitLab's and Bitbucket's grant, renewed: a fresh access token, and the
 * refresh token that replaces the saved one (sealed again), under the
 * row's lock so two renewals never race.
 */
async function renewGrant(sql: Sql, organizationId: string, kind: "gitlab" | "bitbucket", fetcher?: typeof fetch) {
  return atomically(sql, async (tx) => {
    const [row] = await tx`select kind, settings, secret from website_connections where organization_id = ${organizationId} and kind = ${kind} for update`;
    if (!row) throw new ConnectionRefused(`No ${KIND_NAMES[kind]} repository is connected.`);
    const refresh = opened(organizationId, { kind, settings: row.settings, secret: row.secret });
    const fresh = await refreshGrant(kind, refresh, fetcher);
    if (fresh.refresh !== refresh) await tx`update website_connections set secret = ${seal(fresh.refresh, { organizationId, kind })} where organization_id = ${organizationId} and kind = ${kind}`;
    return fresh.access;
  });
}

/**
 * A token for the connected repository, for one send or check: from the
 * GitHub App (an hour, this repository only), from GitLab's or
 * Bitbucket's renewed grant, or the pasted GitHub token.
 */
async function repositoryAccess(sql: Sql, organizationId: string, stored: Stored, fetcher?: typeof fetch): Promise<string> {
  if (stored.kind === "github") return viaApp(stored.settings) ? (await installationToken(stored.settings.installationId as number, Number(stored.settings.repositoryId), { fetcher })).token : opened(organizationId, stored);
  if (stored.kind === "gitlab" || stored.kind === "bitbucket") return renewGrant(sql, organizationId, stored.kind, fetcher);
  return opened(organizationId, stored);
}

/** A repository on one host already holds this brand's drafts: another isn't connected beside it. */
async function oneRepository(sql: Sql, organizationId: string, kind: RepositoryKind) {
  const [other] = await withRetry(() => sql`select kind from website_connections where organization_id = ${organizationId} and kind in ('github', 'gitlab', 'bitbucket') and kind <> ${kind}`);
  if (other) throw new ConnectionRefused(`Drafts go to one repository, and a ${KIND_NAMES[other.kind as Kind]} one is connected. Remove it first.`);
}

/** Keeps a checked connection: the sealed sign-in (none for the GitHub App), or, with `keepSecret`, the one already saved. */
async function store(sql: Sql, organizationId: string, kind: Kind, checked: { settings: object; detail: string }, secret: string | null, actor: Actor, keepSecret = false) {
  if (keepSecret) {
    await withRetry(() => sql`
      update website_connections set settings = ${sql.json(checked.settings as never)}, checked_at = now(), check_ok = true, check_detail = ${checked.detail}, updated_by = ${actor.userId}, updated_at = now()
      where organization_id = ${organizationId} and kind = ${kind}`);
  } else {
    const sealed = secret === null ? null : seal(secret, { organizationId, kind });
    const hint = secret === null || kind === "gitlab" || kind === "bitbucket" ? null : secretHint(secret);
    await withRetry(() => sql`
      insert into website_connections (organization_id, kind, settings, secret, secret_hint, checked_at, check_ok, check_detail, created_by, updated_by)
      values (${organizationId}, ${kind}, ${sql.json(checked.settings as never)}, ${sealed}, ${hint}, now(), true, ${checked.detail}, ${actor.userId}, ${actor.userId})
      on conflict (organization_id, kind) do update set
        settings = excluded.settings, secret = excluded.secret, secret_hint = excluded.secret_hint,
        checked_at = excluded.checked_at, check_ok = true, check_detail = excluded.check_detail,
        updated_by = excluded.updated_by, updated_at = now()`);
  }
}

/**
 * Checks the sign-in with the site, then keeps it sealed. A sign-in left
 * blank keeps the one saved before (to change only the settings). A
 * repository connected with a button changes only its branch, folder and
 * format here, checked with a fresh token.
 */
export async function saveConnection(sql: Sql, organizationId: string, input: ConnectionInput, actor: Actor, fetchers: SiteFetchers = {}) {
  const previous = await storedRow(sql, organizationId, input.kind);
  const keep = (typed: string) => typed || (previous ? opened(organizationId, previous) : "");
  let secret = "";
  let kept: string | null = null;
  let keepSecret = false;
  let checked: Checked<Kind>;
  try {
    if (isRepositoryKind(input.kind)) await oneRepository(sql, organizationId, input.kind);
    switch (input.kind) {
      case "wordpress": {
        const url = siteAddress(text(input.url, 200));
        const user = text(input.user, 60);
        if (!user) throw new ConnectionRefused("Enter the WordPress user name.");
        const typed = text(input.password, 100);
        // A saved password only ever goes to the address and user it was saved for: a new one has to be typed again.
        if (!typed && previous && (previous.settings.url !== url || previous.settings.user !== user)) {
          throw new ConnectionRefused("Enter the application password again: a saved one is only sent to the site and user it was saved for.");
        }
        secret = keep(typed);
        if (!/^[A-Za-z0-9 ]{16,64}$/.test(secret)) throw new ConnectionRefused("Enter an application password (24 letters and numbers, from Users → Profile → Application Passwords), not the account's password.");
        checked = await checkWordPress(url, user, secret, fetchers.site ?? siteFetch);
        kept = secret;
        break;
      }
      case "webflow": {
        secret = keep(text(input.token, 200));
        if (!/^[A-Za-z0-9_-]{20,200}$/.test(secret)) throw new ConnectionRefused("Enter the site's API token.");
        const collectionId = text(input.collectionId, 40) || null;
        if (collectionId && !COLLECTION.test(collectionId)) throw new ConnectionRefused("A collection id is 24 letters and numbers (from the collection's settings).");
        const imageField = text(input.imageField, 100) || null;
        checked = await checkWebflow(secret, collectionId, imageField, fetchers.api ?? fetch);
        kept = secret;
        break;
      }
      case "github": {
        const repository = text(input.repository, 140).replace(/^https:\/\/github\.com\//, "").replace(/\.git$|\/$/g, "");
        if (!REPOSITORY.test(repository)) throw new ConnectionRefused("Enter the repository as owner/name, such as acme/website.");
        const { base, folder, format } = repositoryFields(input);
        const typed = text(input.token, 300);
        if (!typed && previous && viaApp(previous.settings)) {
          // Through the app: the repository stays the one chosen on GitHub; the branch, folder and format change.
          if (repository !== previous.settings.repository) throw new ConnectionRefused("To send drafts to another repository, connect GitHub again and choose it there.");
          const access = await installationToken(previous.settings.installationId as number, Number(previous.settings.repositoryId), { fetcher: fetchers.api });
          secret = access.token;
          const found = await checkGitHub(repository, access.token, base, folder, format, fetchers.api ?? fetch, true);
          checked = { ...found, settings: { ...found.settings, installationId: previous.settings.installationId as number, repositoryId: Number(previous.settings.repositoryId), account: access.account, accountType: access.accountType } };
          kept = null;
          break;
        }
        secret = keep(typed);
        if (!/^(github_pat_|ghp_|gho_|ghs_)[A-Za-z0-9_]{20,250}$/.test(secret)) throw new ConnectionRefused("Enter a GitHub token (a fine-grained token starts github_pat_).");
        checked = await checkGitHub(repository, secret, base, folder, format, fetchers.api ?? fetch);
        kept = secret;
        break;
      }
      case "gitlab":
      case "bitbucket": {
        if (!previous) throw new ConnectionRefused(`Connect ${KIND_NAMES[input.kind]} with its button first.`);
        const { base, folder, format } = repositoryFields(input);
        secret = await renewGrant(sql, organizationId, input.kind, fetchers.api);
        const found =
          input.kind === "gitlab"
            ? await checkGitLab((previous.settings.repositoryId as number | undefined) ?? String(previous.settings.repository), secret, base, folder, format, fetchers.api ?? fetch)
            : await checkBitbucket(String(previous.settings.repository), secret, base, folder, format, fetchers.api ?? fetch);
        checked = { ...found, settings: { ...found.settings, account: (previous.settings.account as string | null) ?? null } };
        keepSecret = true;
        break;
      }
      default:
        throw new ConnectionRefused("That kind of site can't be connected.");
    }
  } catch (error) {
    throw siteError(error, [secret]);
  }
  await store(sql, organizationId, input.kind, checked, kept, actor, keepSecret);
  await record(sql, organizationId, actor, "connect", null, { kind: input.kind, settings: checked.settings, ...(isRepositoryKind(input.kind) && kept === null ? { via: input.kind === "github" ? "app" : "consent" } : {}) });
  return { settings: checked.settings as Record<string, unknown>, detail: checked.detail };
}

/**
 * The repository chosen after GitHub's, GitLab's or Bitbucket's screen:
 * one of those listed for this person and brand, checked with a fresh
 * token (the GitHub App's for that repository alone, or the grant
 * renewed), then kept: through the app, with no secret at all.
 */
export async function saveRepositoryChoice(sql: Sql, organizationId: string, userId: string, input: { provider: Provider; repository: string; base?: string; folder?: string; format?: string }, actor: Actor, fetchers: SiteFetchers = {}) {
  const kind = input.provider;
  let secret = "";
  let checked: Checked<RepositoryKind>;
  let kept: string | null = null;
  const taken = await takeChoice(sql, { organizationId, userId, provider: kind, repository: input.repository });
  try {
    await oneRepository(sql, organizationId, kind);
    const { base, folder, format } = repositoryFields(input);
    if (kind === "github") {
      if (!taken.choice.installation || !/^\d+$/.test(taken.choice.id)) throw new ConnectionRefused("Choose one of the repositories listed.");
      const access = await installationToken(taken.choice.installation, Number(taken.choice.id), { fetcher: fetchers.api });
      secret = access.token;
      const found = await checkGitHub(taken.choice.name, access.token, base, folder, format, fetchers.api ?? fetch, true);
      checked = { ...found, settings: { ...found.settings, installationId: taken.choice.installation, repositoryId: Number(taken.choice.id), account: access.account, accountType: access.accountType } };
    } else {
      if (!taken.grant) throw new ConnectionRefused(`Connect ${KIND_NAMES[kind]} again.`);
      const fresh = await refreshGrant(kind, taken.grant, fetchers.api);
      secret = fresh.access;
      try {
        const found = kind === "gitlab" ? await checkGitLab(Number(taken.choice.id), fresh.access, base, folder, format, fetchers.api ?? fetch) : await checkBitbucket(taken.choice.name, fresh.access, base, folder, format, fetchers.api ?? fetch);
        checked = { ...found, settings: { ...found.settings, account: taken.account } };
      } catch (error) {
        // The old grant stopped working when it was renewed: the new one is kept for another try.
        await taken.keepGrant(fresh.refresh);
        throw error;
      }
      kept = fresh.refresh;
    }
  } catch (error) {
    throw siteError(error, [secret]);
  }
  await store(sql, organizationId, kind, checked, kept, actor);
  await taken.done();
  await record(sql, organizationId, actor, "connect", null, { kind, settings: checked.settings, via: kind === "github" ? "app" : "consent" });
  return { settings: checked.settings as Record<string, unknown>, detail: checked.detail };
}

/** Checks a saved connection with its site again, and notes the result. */
export async function recheckConnection(sql: Sql, organizationId: string, kind: Kind, fetchers: SiteFetchers = {}) {
  const stored = await storedRow(sql, organizationId, kind);
  if (!stored) throw new ConnectionRefused(`No ${KIND_NAMES[kind]} site is connected.`);
  let secret = "";
  let ok = true;
  let detail: string;
  try {
    const settings = stored.settings;
    secret = await repositoryAccess(sql, organizationId, stored, fetchers.api);
    const fields = { base: String(settings.base), folder: (settings.folder as string | null) ?? null, format: settings.format === "html" ? ("html" as const) : ("markdown" as const) };
    const checked =
      kind === "wordpress"
        ? await checkWordPress(String(settings.url), String(settings.user), secret, fetchers.site ?? siteFetch)
        : kind === "webflow"
          ? await checkWebflow(secret, String(settings.collectionId), typeof settings.imageField === "string" ? settings.imageField : null, fetchers.api ?? fetch)
          : kind === "gitlab"
            ? await checkGitLab((settings.repositoryId as number | undefined) ?? String(settings.repository), secret, fields.base, fields.folder, fields.format, fetchers.api ?? fetch)
            : kind === "bitbucket"
              ? await checkBitbucket(String(settings.repository), secret, fields.base, fields.folder, fields.format, fetchers.api ?? fetch)
              : await checkGitHub(String(settings.repository), secret, fields.base, fields.folder, fields.format, fetchers.api ?? fetch, viaApp(settings));
    detail = checked.detail;
  } catch (error) {
    ok = false;
    detail = siteError(error, [secret]).message;
  }
  await withRetry(() => sql`
    update website_connections set checked_at = now(), check_ok = ${ok}, check_detail = ${detail}
    where organization_id = ${organizationId} and kind = ${kind}`);
  return { ok, detail };
}

/**
 * Removes the connection and its sealed sign-in. What's left on the host
 * is said: the GitHub App stays installed until it's uninstalled there;
 * GitLab's grant is revoked; Bitbucket's is revoked in its settings.
 */
export async function removeConnection(sql: Sql, organizationId: string, kind: Kind, actor: Actor, fetchers: SiteFetchers = {}) {
  const stored = await storedRow(sql, organizationId, kind);
  const removed = await withRetry(() => sql`delete from website_connections where organization_id = ${organizationId} and kind = ${kind} returning kind`);
  if (!removed.length || !stored) throw new ConnectionRefused(`No ${KIND_NAMES[kind]} site is connected.`);
  await record(sql, organizationId, actor, "disconnect", null, { kind });
  if (kind === "github" && viaApp(stored.settings)) {
    const page = githubInstallationPage({ login: (stored.settings.account as string | undefined) ?? undefined, type: (stored.settings.accountType as string | undefined) ?? undefined }, stored.settings.installationId as number);
    return { note: `${instance.name}'s GitHub App is still installed on GitHub, so it can still reach the repository. To end that, uninstall it there: ${page}` };
  }
  if (kind === "gitlab") {
    let revoked = false;
    try {
      revoked = await revokeGitLab(opened(organizationId, stored), fetchers.api);
    } catch {
      // A grant that doesn't open can't be revoked from here.
    }
    return { note: revoked ? "GitLab's access is revoked too." : `To end GitLab's access as well, revoke ${instance.name} in GitLab: User settings → Applications.` };
  }
  if (kind === "bitbucket") return { note: `To end Bitbucket's access as well, revoke ${instance.name} in Bitbucket: Personal settings → App authorizations.` };
  return { note: null };
}

/** The connections, as the asking user may see them (row-level security: the sealed sign-in isn't readable at all). */
export async function connectionViews(sql: Sql, organizationId: string): Promise<ConnectionView[]> {
  const rows = await sql`
    select kind, settings, secret_hint, checked_at, check_ok, check_detail, updated_at
    from website_connections where organization_id = ${organizationId} order by kind`;
  return rows.map((row) => ({
    kind: row.kind as Kind,
    settings: row.settings as Record<string, unknown>,
    hint: row.secret_hint as string,
    checkedAt: row.checked_at ? new Date(row.checked_at) : null,
    ok: row.check_ok as boolean | null,
    detail: row.check_detail as string | null,
    updatedAt: new Date(row.updated_at),
  }));
}

/* ---------- Sending a draft ---------- */

const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env) =>
  spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true, timeout: 120_000, env: { ...env, ...GIT_ENV } });

/** Where each host's repositories are cloned from, and the user name its tokens go with over HTTPS. */
const GIT_HOSTS: Record<RepositoryKind, { host: string; user: string }> = {
  github: { host: "github.com", user: "x-access-token" },
  gitlab: { host: "gitlab.com", user: "oauth2" },
  bitbucket: { host: "bitbucket.org", user: "x-token-auth" },
};

/**
 * Clones the repository into a temporary folder outside every workspace
 * (only the recent history of the branch), works in it, and deletes it.
 * The token goes in as a request header in that clone's own settings
 * (never in a URL or on a command line), and leaves with the folder.
 */
export async function withRepository<T>(settings: RepositorySettings, token: string, work: (repoPath: string) => Promise<T>, gitRemote?: string, kind: RepositoryKind = "github"): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-repository-"));
  const { host, user } = GIT_HOSTS[kind];
  const header = `AUTHORIZATION: basic ${Buffer.from(`${user}:${token}`).toString("base64")}`;
  const github = `https://${host}/${settings.repository}.git`;
  const extraheader = `http.https://${host}/.extraheader`;
  try {
    const env = { ...process.env, GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: extraheader, GIT_CONFIG_VALUE_0: header, GIT_CONFIG_KEY_1: "credential.helper", GIT_CONFIG_VALUE_1: "" };
    const cloned = spawnSync("git", ["clone", "--quiet", "--depth", "20", "--no-tags", "--branch", settings.base, gitRemote ?? github, dir], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 180_000,
      env: { ...env, ...GIT_ENV },
    });
    if (cloned.status !== 0) throw new ConnectionRefused(`Couldn't read ${settings.repository} (${scrub((cloned.stderr || cloned.stdout || "").trim().split("\n").slice(-1)[0] ?? "", [token])}).`);
    for (const [key, value] of [
      [extraheader, header],
      ["credential.helper", ""],
      ["user.name", instance.name],
      ["user.email", process.env.PUBLISH_GIT_EMAIL || instance.gitEmail],
      ["core.autocrlf", "false"],
    ]) {
      git(dir, ["config", key, value]);
    }
    if (gitRemote) {
      // Tests: a local repository stands in for the host's; the request still goes to its API (a stand-in there too).
      git(dir, ["config", "remote.origin.url", github]);
      git(dir, ["config", "remote.origin.pushurl", gitRemote]);
    }
    return await work(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** What the kit's error means for the person who asked, without the sign-in in it. */
function siteError(error: unknown, secrets: string[]) {
  if (error instanceof PublishBlocked) {
    const reasons = error.reasons.map((reason) => reason.replace(/[:;]\s*(?:when they do: )?(?:npx )?answerkit .*$/, "").replace(/ in answerkit\.yaml \(content: per_week: (\d+)\)/, " for your plan ($1 a week)"));
    return new ConnectionRefused(`It can't go to the site yet: ${reasons.join("; ")}.`);
  }
  if (error instanceof ConnectionRefused) return new ConnectionRefused(scrub(error.message, secrets));
  if (error instanceof SiteAddressRefused || error instanceof CmsError || error instanceof RepoError || error instanceof PublishError) return new ConnectionRefused(scrub(error.message, secrets));
  if (error instanceof DraftRefused) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new ConnectionRefused(`The site couldn't be reached: ${scrub(message, secrets)}`);
}

/**
 * Sends an approved piece to the brand's connected site as a draft (or
 * makes its Word document): the kit's publishPiece, with the opened
 * sign-in handed straight to it.
 */
export async function sendPiece(sql: Sql, organizationId: string, pieceId: string, to: Kind | "document", actor: Actor, options: { now?: Date } & SiteFetchers = {}) {
  const now = options.now ?? new Date();
  const target: Target = to === "document" ? "document" : TARGET_OF[to];
  const stored = to === "document" ? null : await storedRow(sql, organizationId, to);
  if (to !== "document" && !stored) throw new ConnectionRefused(`Connect your ${KIND_NAMES[to]} site first.`);
  let secret = "";
  try {
    // A repository's token is asked for now (the GitHub App's for this repository, or the grant renewed).
    secret = stored ? await repositoryAccess(sql, organizationId, stored, options.api) : "";
  } catch (error) {
    throw siteError(error, []);
  }
  // Whether an approved improvement goes live at once, as chosen in Settings → Content (on the person's own computer, answerkit.yaml says).
  const [chosen] = await withRetry(() => sql`select plan, preferences from workspaces where organization_id = ${organizationId}`);
  const live = !chosen || chosen.plan === "local" ? undefined : readPreferences(chosen.preferences).improvementsLive === true;
  keysFromEnvFile(null); // the kit never reads a workspace's .env here (useEnvFile; not a React hook)

  const result = await onWorkspace(sql, organizationId, `publish ${pieceId}`, async (dir) => {
    const piece = planPiece(dir, pieceId);
    if (piece.status !== "approved" && piece.status !== "published") throw new ConnectionRefused("Only an approved draft goes to the site.");
    const sent = loadPublish(dir, pieceId);
    const before = sent?.targets[target];
    const improves = piece.kind === "refresh";
    if (target === "repo" && before && before.way !== "document") throw new ConnectionRefused(`It's already in a ${to === "gitlab" ? "merge request" : "pull request"}. Make changes there.`);
    if (sent?.live && before && target !== "document") throw new ConnectionRefused(improves ? "This change is live on your site already." : "It's live on your site, so it isn't sent again (that would turn the post back into a draft). Change it on your site.");
    try {
      if (!stored) return await publishPiece(dir, pieceId, "document", { now });
      const settings = stored.settings;
      switch (to) {
        case "wordpress":
          return await publishPiece(dir, pieceId, "wordpress", {
            wordpressUrl: String(settings.url),
            credentials: { wordpress: { user: String(settings.user), password: secret } },
            fetcher: options.site ?? siteFetch,
            ...(live === undefined ? {} : { improvementsLive: live }),
            now,
          });
        case "webflow":
          return await publishPiece(dir, pieceId, "webflow", {
            webflowCollection: String(settings.collectionId),
            webflowSite: typeof settings.siteId === "string" ? settings.siteId : undefined,
            webflowImageField: typeof settings.imageField === "string" ? settings.imageField : undefined,
            credentials: { webflow: { token: secret } },
            fetcher: options.api ?? fetch,
            // The file itself goes to the address Webflow returns (its storage), as to any client site.
            uploadFetcher: options.upload ?? siteFetch,
            ...(live === undefined ? {} : { improvementsLive: live }),
            now,
          });
        default: {
          const kind = to as RepositoryKind;
          const repository = settings as unknown as RepositorySettings;
          return await withRepository(
            repository,
            secret,
            (repoPath) =>
              publishPiece(dir, pieceId, "repo", {
                repo: { path: repoPath, base: repository.base, contentDir: repository.folder ?? undefined, format: repository.format },
                push: true,
                credentials: { [kind]: { token: secret } },
                fetcher: options.api ?? fetch,
                now,
              }),
            options.gitRemote,
            kind,
          );
        }
      }
    } catch (error) {
      throw siteError(error, [secret]);
    }
  });
  const way = typeof result.result.way === "string" ? result.result.way : null;
  const detail = { target, link: sentLink(target, result.result), updated: Boolean(result.result.updated), ...(way ? { way } : {}) };
  await record(sql, organizationId, actor, "publish", pieceId, detail);
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return { target, link: detail.link, way: way as "waiting" | "live" | "document" | null, result: result.result };
}

/**
 * Works in a fresh clone of the brand's connected repository ("Open a
 * pull request"): its token asked for as for a send, the clone made
 * outside every workspace and deleted after. Null when none is connected.
 */
export async function inConnectedRepository<T>(
  sql: Sql,
  organizationId: string,
  work: (repository: { path: string; kind: RepositoryKind; settings: RepositorySettings; token: string }) => Promise<T>,
  fetchers: SiteFetchers = {},
): Promise<{ result: T } | null> {
  const [row] = await withRetry(() => sql`select kind from website_connections where organization_id = ${organizationId} and kind in ('github', 'gitlab', 'bitbucket')`);
  if (!row) return null;
  const kind = row.kind as RepositoryKind;
  const stored = await storedRow(sql, organizationId, kind);
  if (!stored) return null;
  let token: string;
  try {
    token = await repositoryAccess(sql, organizationId, stored, fetchers.api);
  } catch (error) {
    throw siteError(error, []);
  }
  const settings = stored.settings as unknown as RepositorySettings;
  try {
    return { result: await withRepository(settings, token, (repoPath) => work({ path: repoPath, kind, settings, token }), fetchers.gitRemote, kind) };
  } catch (error) {
    throw siteError(error, [token]);
  }
}

/** What a test draft says, so whoever finds it in their site's editor knows it can go. */
const TEST_PAGE = {
  title: `${instance.name} test draft (you can delete this)`,
  description: `A test from ${instance.name} that your site's connection works. It's taken back out at once.`,
  html: `<p>This draft was sent by ${instance.name} to check that your site's connection works, and is taken back out straight away. If you can see it, delete it: nobody else can, since it was never published.</p>`,
};

/**
 * "Send a test draft": a marked draft sent to the connected WordPress
 * or Webflow site, as an approved article goes, then taken back out at
 * once (the kit's removeFromWordPress, removeFromWebflow). The connection
 * is marked as reached. A repository has no such test: its check opens
 * nothing, and a pull request would be noise.
 */
export async function sendTestDraft(sql: Sql, organizationId: string, kind: "wordpress" | "webflow", actor: Actor, options: { now?: Date } & SiteFetchers = {}) {
  const stored = await storedRow(sql, organizationId, kind);
  if (!stored) throw new ConnectionRefused(`Connect your ${KIND_NAMES[kind]} site first.`);
  const secret = opened(organizationId, stored);
  keysFromEnvFile(null);
  const settings = stored.settings;
  const page = { ...TEST_PAGE, slug: `connection-test-${Date.now().toString(36)}` };
  let sent: { id: string; editUrl: string | null };
  try {
    if (kind === "wordpress") {
      const made = await publishToWordPress({ siteUrl: String(settings.url), user: String(settings.user), password: secret, page, fetcher: options.site ?? siteFetch });
      sent = { id: String(made.id), editUrl: made.editUrl };
    } else {
      const made = await publishToWebflow({
        token: secret,
        collectionId: String(settings.collectionId),
        siteId: typeof settings.siteId === "string" ? settings.siteId : undefined,
        page,
        fetcher: options.api ?? fetch,
      });
      sent = { id: made.itemId, editUrl: null };
    }
  } catch (error) {
    const refused = siteError(error, [secret]);
    await withRetry(() => sql`update website_connections set checked_at = now(), check_ok = false, check_detail = ${scrub(`The test draft didn't arrive: ${refused.message}`, [secret])} where organization_id = ${organizationId} and kind = ${kind}`);
    throw refused;
  }
  let removed = false;
  let note: string | null = null;
  try {
    removed =
      kind === "wordpress"
        ? (await removeFromWordPress({ siteUrl: String(settings.url), user: String(settings.user), password: secret, id: Number(sent.id), fetcher: options.site ?? siteFetch })).removed
        : (await removeFromWebflow({ token: secret, collectionId: String(settings.collectionId), itemId: sent.id, fetcher: options.api ?? fetch })).removed;
  } catch (error) {
    note = scrub(error instanceof Error ? error.message : String(error), [secret]);
  }
  const detail = removed ? "A test draft arrived and was taken back out." : "A test draft arrived; it couldn't be taken back out, so delete it there.";
  await withRetry(() => sql`update website_connections set checked_at = now(), check_ok = true, check_detail = ${detail} where organization_id = ${organizationId} and kind = ${kind}`);
  await record(sql, organizationId, actor, "test_draft", null, { kind, removed });
  return { removed, note, editUrl: removed ? null : sent.editUrl };
}

/**
 * "It's live at": an address given for an approved piece, checked as the
 * daily run checks a page it finds (on the brand's own site, answering,
 * showing the article; read under the rules for clients' sites), then
 * recorded with the kit's markPublished, as `answerkit published` would.
 */
export async function confirmLiveAddress(sql: Sql, organizationId: string, pieceId: string, address: string, actor: Actor, options: { now?: Date; page?: Fetcher } = {}) {
  const now = options.now ?? new Date();
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    throw new ConnectionRefused("Enter the page's full address, such as https://example.com/blog/your-article");
  }
  if (url.protocol !== "https:" && !(localSitesAllowed() && url.protocol === "http:")) throw new ConnectionRefused("Enter the page's https:// address.");
  if (url.username || url.password) throw new ConnectionRefused("Leave the user name and password out of the address.");
  keysFromEnvFile(null);
  const found = await onWorkspace(sql, organizationId, `live ${pieceId}`, async (dir) => {
    const piece = planPiece(dir, pieceId);
    if (piece.status !== "approved" && piece.status !== "published") throw new ConnectionRefused("Only an approved draft can be live.");
    try {
      // IndexNow, if it were on, goes through the guarded fetch too.
      return await confirmLive(dir, pieceId, url.toString(), { fetcher: options.page ?? sitePageFetch, apiFetcher: siteFetch, now });
    } catch (error) {
      if (error instanceof PublishError) throw new ConnectionRefused(liveWords(error.message));
      throw error;
    }
  });
  await record(sql, organizationId, actor, "live", pieceId, { url: found.url, readable: found.outcome === "live" });
  await saveSummary(sql, organizationId, workspaceDir(organizationId), now);
  return found;
}

/**
 * For a scheduled run: where approved drafts go and with which sign-ins
 * (each opened in memory for the run). A connection that can't be opened
 * is left out and said in `skipped`.
 */
export async function publishingFor(sql: Sql, organizationId: string, fetchers: Pick<SiteFetchers, "api"> = {}) {
  const rows = await withRetry(() => sql`select kind, settings, secret, check_ok from website_connections where organization_id = ${organizationId} order by kind`);
  const targets: Target[] = ["document"];
  const options: PublishOptions = { credentials: {} };
  let repository: { settings: RepositorySettings; token: string; kind: RepositoryKind } | null = null;
  const skipped: string[] = [];
  for (const row of rows) {
    const kind = row.kind as Kind;
    let secret: string;
    try {
      // A repository's token is asked for here (the app's, or the grant renewed): this is also its daily check.
      secret = await repositoryAccess(sql, organizationId, { kind, settings: row.settings, secret: row.secret }, fetchers.api);
    } catch (error) {
      const reason = error instanceof DraftRefused ? error.message : `couldn't be reached (${error instanceof Error ? error.message : String(error)})`;
      skipped.push(`${KIND_NAMES[kind]}: ${scrub(reason, [])}`);
      // Access lost (an app uninstalled, a repository taken out of it, a grant revoked): shown on the Website page.
      if (error instanceof RepositoryAccessLost) {
        await withRetry(() => sql`update website_connections set checked_at = now(), check_ok = false, check_detail = ${scrub(error.message, [])} where organization_id = ${organizationId} and kind = ${kind}`);
      }
      continue;
    }
    if (row.check_ok === false && isRepositoryKind(kind)) {
      await withRetry(() => sql`update website_connections set checked_at = now(), check_ok = true, check_detail = 'Reached again by the daily run.' where organization_id = ${organizationId} and kind = ${kind}`);
    }
    const settings = row.settings as Record<string, unknown>;
    targets.push(TARGET_OF[kind]);
    if (kind === "wordpress") {
      options.wordpressUrl = String(settings.url);
      options.credentials!.wordpress = { user: String(settings.user), password: secret };
    } else if (kind === "webflow") {
      options.webflowCollection = String(settings.collectionId);
      if (typeof settings.siteId === "string") options.webflowSite = settings.siteId;
      if (typeof settings.imageField === "string") options.webflowImageField = settings.imageField;
      options.credentials!.webflow = { token: secret };
    } else if (isRepositoryKind(kind)) {
      repository = { settings: settings as unknown as RepositorySettings, token: secret, kind };
      options.credentials![kind] = { token: secret };
    }
  }
  return { targets, options: options as Pick<PublishOptions, "wordpressUrl" | "webflowCollection" | "webflowSite" | "webflowImageField" | "credentials">, repository, skipped };
}

/** Approved pieces not yet in a pull request: worth cloning the repository for. */
export function waitingForRepository(dir: string) {
  return (loadPlan(dir)?.pieces ?? []).some((piece) => piece.status === "approved" && !loadPublish(dir, piece.id)?.targets.repo);
}

/* ---------- The Website screen ---------- */

export type SiteScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  connections: ConnectionView[];
  /** llms.txt from this server: the setting, and whether the workspace has written the files yet. */
  hostedLlms: HostedLlms & { written: { text: boolean; full: boolean } };
  /** The content API: its settings and keys, as the reader may see them. */
  contentApi: ContentApiView;
  /** Which hosts this server can connect with a button. */
  apps: Record<Provider, boolean>;
  /** The repositories this reader was given to choose from, after a host's screen (filled by the page, for the signed-in person only). */
  pending: PendingChoice | null;
};

/** The rest of the Website screen, for a brand the reader may plan content for. */
export async function siteScreenParts(sql: Sql, organizationId: string) {
  const [connections, hosted, contentApi] = await Promise.all([connectionViews(sql, organizationId), hostedLlmsView(sql, organizationId), contentApiView(sql, organizationId)]);
  return { connections, hostedLlms: { ...hosted, written: hostedLlmsWritten(organizationId) }, contentApi, apps: appsConfigured(), pending: null };
}

/** The brand's website connections, for those who may change them (the brand's client admins and managers); null for anyone else. */
export async function loadSiteScreen(sql: Sql, slug: string): Promise<SiteScreen | null> {
  const found = await screenOrg(sql, slug);
  if (!found || !found.rights.plan) return null;
  return { org: found.org, rights: found.rights, ...(await siteScreenParts(sql, found.org.id)) };
}
