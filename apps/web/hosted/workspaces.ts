import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FILES, initWorkspace, isWorkspace } from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { HOME, loadEnv } from "./lib/env.ts";
import { isLocal, LOCAL_ORG } from "./local/mode.ts";
import { localWorkspace } from "./local/workspace.ts";

/* ---------------------------------------------------------------
   One Answerkit workspace per organization, as a folder on the server.

   The folder is named by the organization's id and found only from an
   id the database returned, never from anything a browser sent. Every
   path into a workspace goes through insideWorkspace(), which refuses
   anything that would lead out of it. Workspaces never hold keys: runs
   get ours from the server's environment (see runner.ts).
   --------------------------------------------------------------- */

const ORG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class WorkspaceAccessError extends Error {}
export class WorkspaceBusy extends Error {}

/**
 * Where workspaces live: WORKSPACES_DIR (on Railway, a folder on the
 * service's volume), or .workspaces in this project for development.
 */
export function workspacesRoot() {
  loadEnv();
  // Read at run time, never bundled or traced: without the comments the build traced the whole project from here.
  return path.resolve(/* turbopackIgnore: true */ process.env.WORKSPACES_DIR || path.join(/* turbopackIgnore: true */ HOME, ".workspaces"));
}

/** The folder of an organization's workspace (which may not exist yet). In local mode, the one brand's is the person's own folder. */
export function workspaceDir(organizationId: string, root?: string) {
  if (!ORG_ID.test(organizationId)) throw new WorkspaceAccessError("Not a workspace");
  if (isLocal() && root === undefined) {
    const own = organizationId === LOCAL_ORG ? localWorkspace() : null;
    if (!own) throw new WorkspaceAccessError("Not a workspace");
    return own;
  }
  root ??= workspacesRoot();
  const dir = path.join(root, organizationId);
  if (path.dirname(dir) !== root) throw new WorkspaceAccessError("Not a workspace");
  try {
    const stat = fs.lstatSync(dir);
    // A link in place of the folder could lead anywhere: refuse it.
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new WorkspaceAccessError("Not a workspace");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return dir;
}

/**
 * A path inside a workspace from a relative name such as
 * "content/acme-pricing/draft.md". Refuses absolute paths, "..", drive
 * letters, odd characters and links that point out of the workspace.
 */
export function insideWorkspace(dir: string, relative: string) {
  if (typeof relative !== "string" || !relative || relative.length > 300 || /[\0:*?"<>|]/.test(relative) || /^[\\/]/.test(relative)) {
    throw new WorkspaceAccessError("Not a workspace file");
  }
  const parts = relative.split(/[\\/]+/);
  if (parts.some((part) => !part || part === "." || part === "..")) throw new WorkspaceAccessError("Not a workspace file");
  const target = path.resolve(dir, ...parts);
  if (!target.startsWith(dir + path.sep)) throw new WorkspaceAccessError("Not a workspace file");
  // Each existing step on the way must be a real folder or file of this workspace, not a link.
  let step = dir;
  for (const part of parts) {
    step = path.join(step, part);
    try {
      if (fs.lstatSync(step).isSymbolicLink()) throw new WorkspaceAccessError("Not a workspace file");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
      throw error;
    }
  }
  return target;
}

export type WorkspaceRow = { organization_id: string; plan: PlanKey; status: "active" | "paused" };
export type PlanKey = "starter" | "growth" | "pro" | "managed" | "free_check" | "trial" | "local";

/** The workspace row and folder for an organization, created on first use. */
export async function ensureWorkspace(
  sql: Sql,
  // An organizations row (id, kind, website), as the database returned it.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  org: { id: string; kind: string; website?: string | null } | Record<string, any>,
  options: { plan?: PlanKey } = {},
): Promise<{ dir: string; row: WorkspaceRow }> {
  const plan: PlanKey = options.plan ?? (org.kind === "prospect" ? "free_check" : "managed");
  const [row] = await withRetry(
    () => sql<WorkspaceRow[]>`
      insert into workspaces (organization_id, plan) values (${org.id}, ${plan})
      on conflict (organization_id) do update set updated_at = workspaces.updated_at
      returning organization_id, plan, status`,
  );
  const dir = workspaceDir(org.id);
  if (!isWorkspace(dir)) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    initWorkspace(dir, org.website ? { site: org.website } : {});
  }
  return { dir, row };
}

/** True when the workspace folder exists and is a workspace. */
export function hasWorkspace(organizationId: string) {
  return isWorkspace(workspaceDir(organizationId));
}

/** Files a workspace on a server must never hold: a .env, or anything named like a key file. On the person's own computer the .env is where their keys belong. */
export function keyFilesIn(dir: string) {
  if (isLocal() && dir === localWorkspace()) return [];
  const found: string[] = [];
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.name === FILES.env || /^\.env\./.test(entry.name) && entry.name !== FILES.envExample || /\.(pem|key|p12)$/i.test(entry.name) || /service-account.*\.json$/i.test(entry.name)) {
        found.push(path.relative(dir, full));
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return found;
}

/* ---------- One run at a time per workspace ---------- */

const LEASE_MS = 15 * 60_000;

/**
 * Runs `work` while holding the workspace's lease, so a scheduled run and
 * an edit from the portal never work on the same workspace at once. The
 * lease is renewed while the work runs; one left by a crashed process
 * lapses after 15 minutes. Throws WorkspaceBusy if someone else holds it
 * for longer than `waitMs`.
 */
export async function withWorkspaceLock<T>(
  sql: Sql,
  organizationId: string,
  holder: string,
  /** `say` adds how far the work has got to the holder's name ("audit: 34 pages"), for the pages that show it; at most every two seconds. */
  work: (say: (progress: string) => void) => Promise<T>,
  options: { waitMs?: number; leaseMs?: number } = {},
): Promise<T> {
  const token = randomUUID();
  const lease = options.leaseMs ?? LEASE_MS;
  const until = Date.now() + (options.waitMs ?? 0);
  const label = `${holder} (${os.hostname()}:${process.pid})`.slice(0, 200);
  for (;;) {
    const [held] = await withRetry(
      () => sql`
        insert into workspace_locks (organization_id, token, holder, locked_until)
        values (${organizationId}, ${token}, ${label}, now() + make_interval(secs => ${lease / 1000}))
        on conflict (organization_id) do update
          set token = excluded.token, holder = excluded.holder, acquired_at = now(), locked_until = excluded.locked_until
          where workspace_locks.locked_until < now()
        returning token`,
    );
    if (held) break;
    if (Date.now() >= until) {
      const [current] = await sql`select holder, acquired_at from workspace_locks where organization_id = ${organizationId}`;
      throw new WorkspaceBusy(`This workspace is busy${current ? ` (${String(current.holder).split(" (")[0]}, since ${new Date(current.acquired_at).toISOString()})` : ""}. Try again in a minute.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const renew = setInterval(() => {
    withRetry(() => sql`update workspace_locks set locked_until = now() + make_interval(secs => ${lease / 1000}) where organization_id = ${organizationId} and token = ${token}`).catch(() => {});
  }, Math.max(1000, lease / 3));
  renew.unref?.();
  let saidAt = 0;
  let pending: string | null = null;
  let flush: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const write = (progress: string) => {
    saidAt = Date.now();
    // workspace_busy shows the name up to " (": the progress stays plain words.
    const named = `${holder}: ${progress.replace(/\s*\(/g, " ").slice(0, 80)} (${os.hostname()}:${process.pid})`.slice(0, 200);
    withRetry(() => sql`update workspace_locks set holder = ${named} where organization_id = ${organizationId} and token = ${token}`).catch(() => {});
  };
  // The latest word is never lost: one said within two seconds of the last is written when they're up.
  const say = (progress: string) => {
    if (done) return;
    const wait = 2000 - (Date.now() - saidAt);
    if (wait <= 0) return write(progress);
    pending = progress;
    flush ??= setTimeout(() => {
      flush = undefined;
      if (!done && pending !== null) write(pending);
      pending = null;
    }, wait);
    flush.unref?.();
  };
  try {
    return await work(say);
  } finally {
    done = true;
    clearTimeout(flush);
    clearInterval(renew);
    await withRetry(() => sql`delete from workspace_locks where organization_id = ${organizationId} and token = ${token}`).catch(() => {});
  }
}
