/**
 * Nightly workspace backups.
 *
 * The daily job packs each workspace (the bundle the Setup page's download
 * makes, never keys) and keeps it in a private Supabase Storage bucket, so
 * one account can be put back on its own:
 *
 *   npm run workspaces -- backups --org acme                 list them
 *   npm run workspaces -- restore --org acme --backup latest [--replace]
 *
 * Once a day per workspace (the job is called a few times a morning). A
 * workspace unchanged since its latest backup isn't stored again; that
 * backup's checked_at moves on instead, so a quiet workspace always keeps
 * one. The newest BACKUPS_KEPT per workspace are kept. A workspace that is
 * busy (a run holds it) waits for the next call; one holding a key file is
 * never packed. Backups run before the day's runs, so a bad run can be
 * undone from the copy taken just before it.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { CORE_VERSION, isWorkspace, packWorkspace } from "@answerkit/core";
import { loadEnv } from "./lib/env.ts";
import { withRetry, type Sql } from "./lib/db.ts";
import { keyFilesIn, withWorkspaceLock, workspaceDir, WorkspaceBusy } from "./workspaces.ts";

export const BACKUP_BUCKET = "workspace-backups";
export const BACKUPS_KEPT = 14;
/** A workspace backed up (or found unchanged) this recently waits for tomorrow. */
const ONCE_A_DAY_MS = 20 * 60 * 60 * 1000;

/** Where bundles are kept: Supabase Storage on the server, a folder in tests. */
export type BackupStore = {
  readonly name: string;
  put(objectPath: string, buffer: Buffer): Promise<void>;
  get(objectPath: string): Promise<Buffer>;
  remove(objectPaths: string[]): Promise<void>;
};

/** The private bucket, with the service role key; null when the server has no Supabase settings. */
export function supabaseBackupStore(): BackupStore | null {
  loadEnv();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  const bucket = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }).storage.from(BACKUP_BUCKET);
  return {
    name: `Supabase Storage (${BACKUP_BUCKET})`,
    async put(objectPath, buffer) {
      const { error } = await bucket().upload(objectPath, buffer, { contentType: "application/gzip", upsert: false });
      if (error) throw new Error(`Storage refused the backup: ${error.message}`);
    },
    async get(objectPath) {
      const { data, error } = await bucket().download(objectPath);
      if (error || !data) throw new Error(`Storage couldn't return the backup: ${error?.message ?? "no data"}`);
      return Buffer.from(await data.arrayBuffer());
    },
    async remove(objectPaths) {
      if (!objectPaths.length) return;
      const { error } = await bucket().remove(objectPaths);
      if (error) throw new Error(`Storage couldn't remove old backups: ${error.message}`);
    },
  };
}

/** A folder standing in for the bucket (tests, or a host's own disk). */
export function folderBackupStore(root: string): BackupStore {
  const at = (objectPath: string) => {
    const full = path.resolve(root, objectPath);
    if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error("Not a backup path");
    return full;
  };
  return {
    name: `folder ${root}`,
    async put(objectPath, buffer) {
      fs.mkdirSync(path.dirname(at(objectPath)), { recursive: true });
      fs.writeFileSync(at(objectPath), buffer, { flag: "wx" });
    },
    async get(objectPath) {
      return fs.readFileSync(at(objectPath));
    },
    async remove(objectPaths) {
      for (const objectPath of objectPaths) fs.rmSync(at(objectPath), { force: true });
    },
  };
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** Over every file's path and checksum, in order: equal means the workspace is the same. */
export function contentHash(files: { path: string; sha256: string }[]) {
  return sha256([...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((file) => `${file.path}\t${file.sha256}\n`).join(""));
}

export type BackupOutcome = { outcome: "saved" | "unchanged" | "skipped"; detail: string };

/** One workspace's backup now (the daily job calls backupWorkspaces instead). */
export async function backupWorkspace(sql: Sql, store: BackupStore, organizationId: string, options: { now?: Date; keep?: number } = {}): Promise<BackupOutcome> {
  const now = options.now ?? new Date();
  let packed: ReturnType<typeof packWorkspace> | null = null;
  try {
    packed = await withWorkspaceLock(sql, organizationId, "backup", async () => {
      const dir = workspaceDir(organizationId);
      if (!isWorkspace(dir)) return null;
      if (keyFilesIn(dir).length) throw new KeyFile();
      return packWorkspace(dir, { kit: CORE_VERSION ?? "unknown", withSources: true, now });
    });
  } catch (error) {
    if (error instanceof WorkspaceBusy) return { outcome: "skipped", detail: "busy (a run holds it): next call" };
    if (error instanceof KeyFile) return { outcome: "skipped", detail: "it holds a key file, so it isn't packed (the runner refuses it too)" };
    throw error;
  }
  if (!packed) return { outcome: "skipped", detail: "no workspace" };
  const bundle = packed;

  const content = contentHash(bundle.files);
  const [latest] = await withRetry(() => sql`
    select id, content_sha256 from workspace_backups where organization_id = ${organizationId} order by taken_at desc limit 1`);
  if (latest?.content_sha256 === content) {
    await withRetry(() => sql`update workspace_backups set checked_at = ${now} where id = ${latest.id}`);
    return { outcome: "unchanged", detail: "same as its latest backup" };
  }

  const objectPath = `${organizationId}/${now.toISOString().replace(/[:.]/g, "-")}.answerkit.gz`;
  await store.put(objectPath, bundle.buffer);
  try {
    await withRetry(() => sql`
      insert into workspace_backups (organization_id, object_path, taken_at, checked_at, files, bytes, stored_bytes, content_sha256, file_sha256, kit)
      values (${organizationId}, ${objectPath}, ${now}, ${now}, ${bundle.files.length}, ${bundle.bytes}, ${bundle.buffer.length}, ${content}, ${sha256(bundle.buffer)}, ${CORE_VERSION ?? "unknown"})`);
  } catch (error) {
    await store.remove([objectPath]).catch(() => {});
    throw error;
  }
  const removed = await pruneBackups(sql, store, organizationId, options.keep ?? BACKUPS_KEPT);
  return { outcome: "saved", detail: `${bundle.files.length} files, ${Math.round(bundle.buffer.length / 1024)} KB${removed ? `; ${removed} older removed` : ""}` };
}

class KeyFile extends Error {}

/** Keeps the newest `keep` backups of a workspace; removes the rest from storage, then their rows. */
export async function pruneBackups(sql: Sql, store: BackupStore, organizationId: string, keep = BACKUPS_KEPT) {
  const old = await withRetry(() => sql`
    select id, object_path from workspace_backups where organization_id = ${organizationId}
    order by taken_at desc offset ${Math.max(1, keep)}`);
  if (!old.length) return 0;
  await store.remove(old.map((row) => row.object_path as string));
  await withRetry(() => sql`delete from workspace_backups where id in ${sql(old.map((row) => row.id as string))}`);
  return old.length;
}

/**
 * The daily job's backups: every workspace not backed up (or found
 * unchanged) in the last 20 hours, longest-waiting first, within the time
 * given. `only` limits it to some organizations.
 */
export async function backupWorkspaces(
  sql: Sql,
  store: BackupStore,
  options: { now?: Date; untilMs?: number; log?: (line: string) => void; only?: string[]; force?: boolean; keep?: number } = {},
) {
  const now = options.now ?? new Date();
  const log = options.log ?? (() => {});
  loadEnv();
  // The host sets WORKSPACES_DIR (its volume); a PC's development copies (.workspaces/) are never backed
  // up, so they can't end up as some brand's "latest".
  if (!process.env.WORKSPACES_DIR) throw new Error("Backups are taken only where WORKSPACES_DIR is set (the host's volume), never from a development copy.");
  const orgs = await withRetry(() => sql`
    select o.id, o.name, max(greatest(b.taken_at, b.checked_at)) as last
    from workspaces w join organizations o on o.id = w.organization_id
    left join workspace_backups b on b.organization_id = o.id
    where ${options.only ? sql`o.id in ${sql(options.only)}` : sql`true`}
    group by o.id, o.name
    order by last asc nulls first, o.name`);
  const results: (BackupOutcome & { organizationId: string; name: string })[] = [];
  for (const org of orgs) {
    if (!options.force && org.last && now.getTime() - new Date(org.last).getTime() < ONCE_A_DAY_MS) continue;
    if (options.untilMs && Date.now() > options.untilMs) {
      log(`backups: the rest left for the next call (out of time)`);
      break;
    }
    try {
      const result = await backupWorkspace(sql, store, org.id, { now, keep: options.keep });
      results.push({ ...result, organizationId: org.id, name: org.name });
      if (result.detail !== "no workspace") log(`backup ${org.name}: ${result.outcome} (${result.detail})`);
    } catch (error) {
      results.push({ outcome: "skipped", detail: error instanceof Error ? error.message : String(error), organizationId: org.id, name: org.name });
      log(`backup ${org.name}: failed (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  return results;
}

/** A workspace's backups, newest first. */
export async function listBackups(sql: Sql, organizationId: string) {
  return withRetry(() => sql`
    select id, taken_at, checked_at, files, bytes, stored_bytes, kit from workspace_backups
    where organization_id = ${organizationId} order by taken_at desc`);
}

/** A backup's bundle, only if it is this organization's and arrives exactly as it was stored. */
export async function fetchBackup(sql: Sql, store: BackupStore, organizationId: string, which: "latest" | string) {
  const [row] =
    which === "latest"
      ? await withRetry(() => sql`select object_path, file_sha256, taken_at from workspace_backups where organization_id = ${organizationId} order by taken_at desc limit 1`)
      : /^[0-9a-f-]{36}$/.test(which)
        ? await withRetry(() => sql`select object_path, file_sha256, taken_at from workspace_backups where organization_id = ${organizationId} and id = ${which}`)
        : [];
  if (!row) throw new Error(which === "latest" ? "This brand has no backups yet." : "No such backup for this brand.");
  const buffer = await store.get(row.object_path);
  if (sha256(buffer) !== row.file_sha256) throw new Error("The stored backup doesn't match its checksum, so it wasn't used.");
  return { buffer, takenAt: new Date(row.taken_at) };
}
