import fs from "node:fs";
import path from "node:path";
import { FILES, latestProof, loadWorkspace, parseLog } from "@answerkit/core";
import postgres from "postgres";
import type { Sql } from "../lib/db.ts";
import { proofCheck, workOutResults } from "../results.ts";
import { reportIndex, workspaceStamp } from "../report-cache.ts";
import { saveSummary } from "../reports.ts";
import { withWorkspaceLock, WorkspaceBusy } from "../workspaces.ts";
import { LOCAL_ORG, LOCAL_SLUG, LOCAL_USER, localMode, type LocalMode } from "./mode.ts";
import { oneConnection } from "./one-connection.ts";
import { Pipe } from "./pipe.ts";
import { localWorkspace, readWorkspaceKeys } from "./workspace.ts";

/* ---------------------------------------------------------------
   Local mode's database: PGlite, Postgres itself inside this process,
   in one folder on this computer. No server to install, no port.

   It holds only what the portal adds (who did what, a website's sealed
   sign-in, pages followed). The workspace's files stay the truth:
   delete the folder and the portal starts again from them.

   One connection (see one-connection.ts), and one process to a folder,
   which `answerkit open` sees to.
   --------------------------------------------------------------- */

type Engine = import("@electric-sql/pglite").PGlite;
/** On globalThis: the app is several bundles in one process, and scripts/start.mjs closes the engine by this name when the app stops. */
const kept = globalThis as unknown as { __answerkitLocalDb?: { sql?: Sql; engine?: Promise<Engine>; stamp?: string; fresh?: Promise<void> } };
const state = () => (kept.__answerkitLocalDb ??= {});

/** The app's own folder: it runs from there (next dev, next start and the packed app alike). */
const appFolder = () => /* turbopackIgnore: true */ process.cwd();

async function open(local: LocalMode): Promise<Engine> {
  const folder = path.join(/* turbopackIgnore: true */ local.data, "db");
  fs.mkdirSync(folder, { recursive: true });
  // Loaded by Node.js from node_modules when it's needed: a server never loads it, and no bundle holds it.
  const { PGlite } = (await import(/* turbopackIgnore: true */ "@electric-sql/pglite")) as typeof import("@electric-sql/pglite");
  let engine: Engine;
  try {
    engine = await PGlite.create({ dataDir: folder });
  } catch (error) {
    throw new Error(`The portal's own notes in ${folder} can't be opened (${(error as Error).message}). Your workspace isn't affected: rename that folder to start with a new one.`);
  }
  await migrate(engine);
  await seed(engine, local);
  return engine;
}

/** The stand-in for Supabase, then each migration that hasn't run, as `npm run db:migrate` applies them. */
async function migrate(engine: Engine) {
  const app = appFolder();
  await engine.exec(fs.readFileSync(path.join(app, "hosted", "local", "supabase-stand-in.sql"), "utf8"));
  await engine.exec("create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text)");
  const applied = new Set((await engine.query<{ version: string }>("select version from supabase_migrations.schema_migrations")).rows.map((row) => row.version));
  const folder = path.join(app, "supabase", "migrations");
  for (const file of fs.readdirSync(folder).filter((name) => name.endsWith(".sql")).sort()) {
    const [version, ...name] = file.replace(/\.sql$/, "").split("_");
    if (applied.has(version)) continue;
    const text = fs.readFileSync(path.join(folder, file), "utf8");
    await engine.transaction(async (tx) => {
      await tx.exec(text);
      await tx.query("insert into supabase_migrations.schema_migrations (version, name, statements) values ($1, $2, $3)", [version, name.join("_"), [text]]);
    });
  }
}

/** One person, one brand: the owner, or for the demo someone who may only read, so the database itself refuses a change. */
async function seed(engine: Engine, local: LocalMode) {
  await engine.query("insert into auth.users (id, aud, role, email, created_at) values ($1, 'authenticated', 'authenticated', 'owner@this-computer.invalid', now()) on conflict (id) do nothing", [LOCAL_USER]);
  await engine.query("insert into public.organizations (id, name, slug, kind) values ($1, 'Your brand', $2, 'client') on conflict (id) do nothing", [LOCAL_ORG, LOCAL_SLUG]);
  await engine.query("insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3) on conflict (organization_id, user_id) do update set role = excluded.role", [LOCAL_ORG, LOCAL_USER, local.demo ? "client_viewer" : "client_admin"]);
  await engine.query("insert into public.workspaces (organization_id, plan, setup_done_at) values ($1, 'local', now()) on conflict (organization_id) do nothing", [LOCAL_ORG]);
  // A lock left by a start that ended in the middle of something: nobody holds it now.
  await engine.query("delete from public.workspace_locks");
}

/** The database's client: its first query opens (and on the first start, makes) the database. */
export function localDatabase(): Sql {
  const local = localMode()!;
  const here = state();
  if (here.sql) return here.sql;
  const client = postgres({
    // postgres.js passes its options to this and speaks to what it returns.
    socket: async () => {
      here.engine ??= open(local);
      try {
        return new Pipe(await here.engine);
      } catch (error) {
        // The next query tries again: what stood in the way may be gone.
        here.engine = undefined;
        throw error;
      }
    },
    max: 1,
    ssl: false,
    connect_timeout: 0,
    idle_timeout: 0,
    max_lifetime: null,
    onnotice: () => {},
  } as unknown as Parameters<typeof postgres>[0]);
  return (here.sql = oneConnection(client as unknown as Sql));
}

/**
 * Before a page or an action: the workspace's keys read again, and, when
 * its files changed since the last time (a command, a coding agent, a
 * text editor), what the database keeps of them brought up to date: the
 * brand's name and site, its last run, the summary Home and the lists
 * show, and Results, worked out as `answerkit proof` does when there is
 * a check newer than it.
 */
export async function freshen() {
  const dir = localWorkspace();
  if (!dir) return;
  readWorkspaceKeys();
  const here = state();
  // Several parts of a page ask at once: one of them does it.
  here.fresh ??= bringUpToDate(dir).finally(() => {
    here.fresh = undefined;
  });
  await here.fresh;
}

async function bringUpToDate(dir: string) {
  const here = state();
  if (workspaceStamp(dir) === here.stamp) return;
  const sql = localDatabase();
  const { profile } = loadWorkspace(dir);
  const name = profile.name.trim() || path.basename(path.dirname(dir)) || "Your brand";
  await sql`update organizations set name = ${name}, website = ${profile.site || null} where id = ${LOCAL_ORG} and (name, website) is distinct from (${name}, ${profile.site || null})`;
  const ran = lastRun(dir);
  if (ran) await sql`update workspaces set last_run_at = ${ran} where organization_id = ${LOCAL_ORG}`;
  try {
    const newest = (await reportIndex(dir)).trend.at(-1)?.id;
    const proof = latestProof(dir);
    if (newest && (!proof || proofCheck(proof) !== newest)) await withWorkspaceLock(sql, LOCAL_ORG, "results", () => workOutResults(dir));
  } catch (error) {
    // Results then says it's from before the newest check, with a way to bring it up to date.
    if (!(error instanceof WorkspaceBusy)) console.error("results couldn't be worked out:", (error as Error).message);
  }
  await saveSummary(sql, LOCAL_ORG, dir);
  here.stamp = workspaceStamp(dir);
}

/** The last `answerkit run` in the workspace's log. */
function lastRun(dir: string) {
  try {
    const at = parseLog(fs.readFileSync(path.join(/* turbopackIgnore: true */ dir, FILES.log), "utf8")).value.filter((entry) => entry.command === "run").at(-1)?.at;
    const time = at ? new Date(at) : null;
    return time && Number.isFinite(time.getTime()) ? time : null;
  } catch {
    return null;
  }
}
