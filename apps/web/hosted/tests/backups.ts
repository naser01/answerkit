/**
 * Nightly workspace backups.
 *
 * - Each workspace is backed up once a day; one unchanged since its latest
 *   backup isn't stored again (that backup's checked_at moves on), and a
 *   changed one is.
 * - A backup puts the workspace back exactly (every file the bundle
 *   carries), and only into its own brand; a stored file that was changed
 *   is refused.
 * - The newest ones are kept; older ones leave storage and the table.
 * - A busy workspace waits; one holding a key file is never packed; no
 *   bundle holds keys or another brand's files; a PC's development copies
 *   are never backed up; work stops when the time is up.
 * - Nobody reads the backups table through the portal's database access.
 * - Live, if the server's Supabase settings are here: the private bucket
 *   stores and returns a file, refuses it to the public key, and removes it.
 *
 * Everything in the database is rolled back; the folders are deleted; the
 * live test's one object is removed. No AI is used.
 *
 *   npm run test:backups
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "backups-test-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);

const kit = await import("@answerkit/core");
const { createClient } = await import("@supabase/supabase-js");
const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
const { loadEnv } = await import("../lib/env.ts");
type Sql = import("../lib/db.ts").Sql;
const backups = await import("../backups.ts");
const bridge = await import("../bridge.ts");
const { ensureWorkspace, withWorkspaceLock, workspaceDir } = await import("../workspaces.ts");

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2000).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
class Done extends Error {}
const failed = (work: () => Promise<unknown>) => work().then(() => null, (error: Error) => error.message);

/** Every file under a folder, with its checksum. */
function snapshot(dir: string) {
  const files: Record<string, string> = {};
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[path.relative(dir, full).split(path.sep).join("/")] = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return files;
}
/** The part of a workspace a bundle carries (no cache, no .env). */
function carried(dir: string) {
  const all = snapshot(dir);
  return Object.fromEntries(kit.bundleFiles(dir, { withSources: true }).files.map((file) => [file, all[file]]));
}
const same = (a: Record<string, string>, b: Record<string, string>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

const storeRoot = path.join(temp, "store");
const store = backups.folderBackupStore(storeRoot);
const stored = (orgId: string) => (fs.existsSync(path.join(storeRoot, orgId)) ? fs.readdirSync(path.join(storeRoot, orgId)).sort() : []);
const DAY = 86_400_000;
const T0 = new Date(Date.UTC(2026, 11, 1, 4, 0, 0));
const at = (days: number, hours = 0) => new Date(T0.getTime() + days * DAY + hours * 3_600_000);

const sql = await connectReady();
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const tag = randomBytes(4).toString("hex");
    const brand = async (name: string) => {
      const [org] = await tx`
        insert into organizations (slug, name, kind, website) values (${`backup-${name}-${tag}`}, ${`${name} (backup test)`}, 'client', ${`https://${name}-${tag}.example`})
        returning id, slug, name, kind, website`;
      await ensureWorkspace(tx, org, { plan: "growth" });
      return org as { id: string; slug: string; name: string };
    };
    const A = await brand("alpha");
    const B = await brand("bravo");
    const markerA = `alpha-marker-${tag}`;
    const markerB = `bravo-marker-${tag}`;
    const write = (orgId: string, file: string, text: string) => {
      const full = path.join(workspaceDir(orgId), file);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, text);
    };
    write(A.id, "content/alpha-piece/draft.md", `# Alpha\n\n${markerA}\n`);
    write(A.id, "sources/alpha-home.md", "A copy of Alpha's home page.\n");
    write(B.id, "content/bravo-piece/draft.md", `# Bravo\n\n${markerB}\n`);
    const only = [A.id, B.id];
    const rows = async (orgId: string) => tx`select * from workspace_backups where organization_id = ${orgId} order by taken_at desc`;

    /* ---------- Once a day ---------- */
    section("Once a day, and only when something changed");
    const first = await backups.backupWorkspaces(tx, store, { now: at(0), only });
    check(first.length === 2 && first.every((r) => r.outcome === "saved") && stored(A.id).length === 1 && stored(B.id).length === 1, "the first night: both workspaces are stored", first);
    const takenA = carried(workspaceDir(A.id));
    const again = await backups.backupWorkspaces(tx, store, { now: at(0, 2), only });
    check(again.length === 0 && stored(A.id).length === 1, "a second call the same morning does nothing", again);
    const quiet = await backups.backupWorkspaces(tx, store, { now: at(1), only });
    const [rowB] = await rows(B.id);
    check(quiet.every((r) => r.outcome === "unchanged") && stored(A.id).length === 1 && stored(B.id).length === 1 && new Date(rowB.checked_at).getTime() === at(1).getTime() && new Date(rowB.taken_at).getTime() === at(0).getTime(),
      "the next night, unchanged: nothing new stored; the backup is marked as still matching", quiet);
    write(A.id, "content/alpha-piece/draft.md", `# Alpha, revised\n\n${markerA}\n`);
    const changed = await backups.backupWorkspaces(tx, store, { now: at(2), only });
    check(changed.find((r) => r.organizationId === A.id)?.outcome === "saved" && changed.find((r) => r.organizationId === B.id)?.outcome === "unchanged" && stored(A.id).length === 2,
      "after A changes: A is stored again, B isn't", changed);
    const late = await backups.backupWorkspaces(tx, store, { now: at(3), only, untilMs: Date.now() - 1, log: () => {} });
    check(late.length === 0, "when the time is up, nothing is started (the next call carries on)");

    /* ---------- What's in a backup ---------- */
    section("What a backup holds");
    const latestA = await backups.fetchBackup(tx, store, A.id, "latest");
    const bundleA = JSON.parse(gunzipSync(latestA.buffer).toString("utf8")) as { files: { path: string; data: string }[] };
    const textA = bundleA.files.map((file) => Buffer.from(file.data, "base64").toString("utf8")).join("\n");
    check(textA.includes(markerA) && !textA.includes(markerB) && !bundleA.files.some((file) => /(^|\/)\.env$/.test(file.path)), "A's backup holds A's files: none of B's, and no .env");
    write(B.id, ".env", `OPENAI_API_KEY=sk-proj-${"x".repeat(40)}\n`);
    const withKey = await backups.backupWorkspace(tx, store, B.id, { now: at(4) });
    check(withKey.outcome === "skipped" && /key file/.test(withKey.detail) && stored(B.id).length === 1, "a workspace holding a key file is never packed", withKey);
    fs.rmSync(path.join(workspaceDir(B.id), ".env"));
    const busy = await withWorkspaceLock(tx, B.id, "a run", () => backups.backupWorkspace(tx, store, B.id, { now: at(4) }));
    check(busy.outcome === "skipped" && /busy/.test(busy.detail), "a workspace a run holds waits for the next call", busy);
    const saved = process.env.WORKSPACES_DIR;
    delete process.env.WORKSPACES_DIR;
    const devCopy = await failed(() => backups.backupWorkspaces(tx, store, { now: at(5), only }));
    process.env.WORKSPACES_DIR = saved;
    check(Boolean(devCopy && /WORKSPACES_DIR/.test(devCopy)), "a PC's development copies (no WORKSPACES_DIR) are never backed up", devCopy);

    /* ---------- Putting one back ---------- */
    section("Putting a workspace back");
    const [firstA] = (await rows(A.id)).slice(-1);
    const earlier = await backups.fetchBackup(tx, store, A.id, firstA.id);
    write(A.id, "content/alpha-piece/draft.md", "Overwritten by mistake.\n");
    fs.rmSync(path.join(workspaceDir(A.id), "sources"), { recursive: true });
    await bridge.restoreWorkspace(tx, A.id, earlier.buffer, { replace: true, now: at(5) });
    check(same(carried(workspaceDir(A.id)), takenA), "the first night's backup puts A back exactly as it was then");
    const wrongBrand = await failed(() => backups.fetchBackup(tx, store, B.id, firstA.id));
    check(wrongBrand === "No such backup for this brand.", "A's backup can't be fetched as B's", wrongBrand);
    const stranger = await backups.fetchBackup(tx, store, B.id, "latest");
    const textB = (JSON.parse(gunzipSync(stranger.buffer).toString("utf8")) as { files: { data: string }[] }).files.map((f) => Buffer.from(f.data, "base64").toString("utf8")).join("\n");
    check(textB.includes(markerB) && !textB.includes(markerA), "B's latest is B's own");
    const objectPath = `${A.id}/${stored(A.id)[0]}`;
    const original = fs.readFileSync(path.join(storeRoot, objectPath));
    fs.writeFileSync(path.join(storeRoot, objectPath), gzipSync(Buffer.from("{}")));
    const tampered = await failed(() => backups.fetchBackup(tx, store, A.id, firstA.id));
    fs.writeFileSync(path.join(storeRoot, objectPath), original);
    check(Boolean(tampered && /checksum/.test(tampered)), "a stored file that was changed is refused", tampered);

    /* ---------- Keeping the newest ---------- */
    section("Keeping the newest");
    for (let day = 6; day < 11; day++) {
      write(A.id, "content/alpha-piece/draft.md", `# Alpha, day ${day}\n\n${markerA}\n`);
      await backups.backupWorkspace(tx, store, A.id, { now: at(day), keep: 3 });
    }
    const kept = await rows(A.id);
    check(kept.length === 3 && stored(A.id).length === 3 && JSON.stringify(kept.map((row) => path.basename(row.object_path)).sort()) === JSON.stringify(stored(A.id)) && new Date(kept[0].taken_at).getTime() === at(10).getTime(),
      "with 3 kept, the 3 newest stay, in storage and in the table; the rest are gone from both", { rows: kept.length, files: stored(A.id) });
    check((await rows(B.id)).length === 1 && stored(B.id).length === 1, "pruning A leaves B's backups alone");

    /* ---------- Who reads them ---------- */
    section("Who reads them");
    const [owner] = await tx`select user_id from agency_members where role = 'owner' limit 1`;
    const readers: [string, { role: "anon" } | { role: "authenticated"; sub: string }][] = [["signed out", { role: "anon" }]];
    if (owner) readers.push(["the agency's owner, signed in", { role: "authenticated", sub: owner.user_id }]);
    const leaks: string[] = [];
    for (const [label, claims] of readers) {
      await (tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> })
        .savepoint(async (sp) => {
          const db = sp as Sql;
          await actAs(db, claims);
          const read = await db`select id from workspace_backups`.then((r) => r.length, () => 0);
          const wrote = await db`insert into workspace_backups (organization_id, object_path, files, bytes, stored_bytes, content_sha256, file_sha256, kit) values (${A.id}, ${`${A.id}/2026-01-01T00-00-00-000Z.answerkit.gz`}, 1, 1, 1, ${"0".repeat(64)}, ${"0".repeat(64)}, 'x')`.then(() => true, () => false);
          if (read) leaks.push(`${label}: reads ${read} backup(s)`);
          if (wrote) leaks.push(`${label}: adds a backup`);
          throw new Done();
        })
        .catch((error) => {
          if (!(error instanceof Done)) throw error;
        });
    }
    check(!leaks.length, "nobody reads or adds backups through the portal's database access, not even the owner (only the server does)", leaks);

    throw new Done();
  });
} catch (error) {
  if (!(error instanceof Done)) {
    failures++;
    console.error(error);
  }
} finally {
  await sql.end();
  fs.rmSync(temp, { recursive: true, force: true });
}

/* ---------- The real bucket ---------- */
loadEnv();
const live = backups.supabaseBackupStore();
if (!live || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
  console.log("\n(No Supabase settings here: the live bucket checks were skipped.)");
} else {
  section(`The live bucket (${live.name})`);
  const objectPath = `${randomUUID()}/${new Date().toISOString().replace(/[:.]/g, "-")}.answerkit.gz`;
  const body = gzipSync(Buffer.from(JSON.stringify({ test: "backup", at: new Date().toISOString() })));
  try {
    await live.put(objectPath, body);
    const back = await live.get(objectPath);
    check(back.equals(body), "a bundle goes in and comes back byte for byte");
    const anonymous = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
    const publicTry = await anonymous.storage.from(backups.BACKUP_BUCKET).download(objectPath);
    const listTry = await anonymous.storage.from(backups.BACKUP_BUCKET).list(objectPath.split("/")[0]);
    check(Boolean(publicTry.error) && !publicTry.data && !(listTry.data ?? []).length, "with the site's public key it can't be downloaded or listed");
    const server = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } }).storage.from(backups.BACKUP_BUCKET);
    const textPath = `${randomUUID()}/x.txt`;
    const plain = await server.upload(textPath, Buffer.from("plain text"), { contentType: "text/plain" });
    if (!plain.error) await server.remove([textPath]);
    check(Boolean(plain.error), "the bucket takes only gzip files", plain.error?.message);
  } finally {
    await live.remove([objectPath]).catch(() => {});
  }
  // Listed, not downloaded: a download straight after a delete can still come from Storage's cache.
  const server = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } }).storage.from(backups.BACKUP_BUCKET);
  const left = await server.list(objectPath.split("/")[0]);
  check(!left.error && (left.data ?? []).length === 0, "and it's removed again", left.error?.message ?? left.data);
}

console.log(failures ? `\n${failures} check(s) failed` : "\nBackups are taken once a day, put a workspace back exactly, and only the server reads them. Nothing was kept.");
process.exit(failures ? 1 : 0);
