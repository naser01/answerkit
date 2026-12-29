import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { allProviders, testProvider } from "@answerkit/core";
import { BACKUP_BUCKET } from "./backups.ts";
import { withRetry, type Sql } from "./lib/db.ts";
import { ROOT } from "./lib/env.ts";

/* ---------------------------------------------------------------
   Is this server set up? (npm run check:server; docs/self-hosting.md)

   Settings by name (never a value that is secret), then what they lead
   to: the database and its migrations, Supabase's sign-in and storage,
   the assistants' keys (doctor's free calls), and the address people
   open. Each problem comes with what to do.
   --------------------------------------------------------------- */

export type Finding = { status: "ok" | "note" | "fix"; area: string; line: string };
type Env = Record<string, string | undefined>;

const REQUIRED: [string, string][] = [
  ["SITE_URL", "the address people open"],
  ["DATABASE_URL", "the database"],
  ["NEXT_PUBLIC_SUPABASE_URL", "sign-in"],
  ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sign-in"],
  ["SUPABASE_SERVICE_ROLE_KEY", "making accounts, and backups"],
  ["CONNECTIONS_KEY", "sealing the website sign-ins it keeps"],
  ["CRON_SECRET", "starting the daily job"],
];

export async function serverChecks(env: Env, deps: { sql: Sql | null; fetcher?: typeof fetch; platform?: NodeJS.Platform; providers?: boolean }): Promise<Finding[]> {
  const found: Finding[] = [];
  const add = (status: Finding["status"], area: string, line: string) => found.push({ status, area, line });
  const value = (name: string) => env[name]?.trim() || null;
  const fetcher = deps.fetcher ?? fetch;
  const ask = (url: string, init: RequestInit = {}) => fetcher(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(20_000) });

  /* ---------- Settings ---------- */
  const missing = REQUIRED.filter(([name]) => !value(name));
  for (const [name, why] of missing) add("fix", "Settings", `${name} isn't set (${why}).`);
  if (!missing.length) add("ok", "Settings", `All ${REQUIRED.length} settings a server needs are set.`);

  const site = value("SITE_URL");
  let address: URL | null = null;
  if (site) {
    try {
      address = new URL(site);
    } catch {
      add("fix", "Settings", "SITE_URL isn't an address, like https://portal.example.com.");
    }
    if (address && (site.endsWith("/") || address.pathname !== "/" || address.search)) add("fix", "Settings", "SITE_URL should be the address alone: no path, and no slash at the end.");
    const local = address && /^(localhost|127\.|\[::1\])/.test(address.host);
    if (address && address.protocol !== "https:") add(local ? "note" : "fix", "Settings", local ? "SITE_URL is on this computer: fine for trying it out, but links in emails and invites work only here." : "SITE_URL should start with https: people sign in there.");
  }
  const sealing = value("CONNECTIONS_KEY");
  if (sealing && Buffer.from(sealing, "base64").length !== 32) add("fix", "Settings", "CONNECTIONS_KEY isn't 32 random bytes in base64.");
  const secret = value("CRON_SECRET");
  if (secret && secret.length < 32) add("fix", "Settings", "CRON_SECRET is short: use at least 32 random characters.");
  if (value("CONNECTIONS_ALLOW_LOCAL")) add("fix", "Settings", "CONNECTIONS_ALLOW_LOCAL is set. Take it out: it's for test sites on a developer's computer.");
  if (!value("RESEND_API_KEY")) add("note", "Settings", "RESEND_API_KEY isn't set, so no email is sent: give people their links yourself.");
  else if (!value("EMAIL_FROM")) add("note", "Settings", "EMAIL_FROM isn't set: Resend's test sender reaches only your own address.");
  if (value("EMAIL_REDIRECT_TO")) add("note", "Settings", "EMAIL_REDIRECT_TO is set, so every email goes to that one address.");

  /* ---------- This machine ---------- */
  const root = value("WORKSPACES_DIR");
  if (!root) add("fix", "Server", "WORKSPACES_DIR isn't set: name a full path on a disk that lasts.");
  else if (!path.isAbsolute(root)) add("fix", "Server", "WORKSPACES_DIR should be a full path.");
  else {
    try {
      fs.mkdirSync(root, { recursive: true });
      fs.accessSync(root, fs.constants.W_OK);
      // In a container, a folder that isn't on a volume goes with the container.
      const lost = (deps.platform ?? process.platform) === "linux" && fs.existsSync("/.dockerenv") && fs.statSync(root).dev === fs.statSync("/").dev;
      if (lost) add("fix", "Server", `${root} is on the container's own disk, so the next one would start empty. Put it on a volume.`);
      else add("ok", "Server", `Workspaces go in ${root}.`);
    } catch {
      add("fix", "Server", `${root} can't be written.`);
    }
  }
  if (spawnSync("git", ["--version"], { stdio: "ignore" }).status !== 0) add("note", "Server", "git isn't installed: drafts can't be sent to a repository.");

  /* ---------- The database ---------- */
  const sql = deps.sql;
  if (!sql) add("fix", "Database", "The database didn't answer (DATABASE_URL; on Supabase, DATABASE_POOLER_HOST too).");
  else {
    try {
      const files = fs.readdirSync(path.join(ROOT, "supabase/migrations")).filter((file) => file.endsWith(".sql")).map((file) => file.split("_")[0]);
      const [{ ledger }] = await withRetry(() => sql`select to_regclass('supabase_migrations.schema_migrations') is not null as ledger`);
      const applied = new Set(ledger ? (await withRetry(() => sql`select version from supabase_migrations.schema_migrations`)).map((row) => String(row.version)) : []);
      const waiting = files.filter((version) => !applied.has(version));
      if (waiting.length) add("fix", "Database", `${waiting.length} of ${files.length} migrations aren't applied: run npm run db:migrate.`);
      else {
        add("ok", "Database", `It answers, with all ${files.length} migrations applied.`);
        const [{ owners, brands }] = await withRetry(() => sql`select (select count(*)::int from agency_members where role = 'owner') as owners, (select count(*)::int from organizations where kind = 'client') as brands`);
        if (owners) add("ok", "Database", `${owners} owner(s), ${brands} brand(s).`);
        else add("fix", "Database", "Nobody owns this server yet: npm run portal:users -- agency you@example.com --role owner");
      }
    } catch (error) {
      add("fix", "Database", `The database didn't answer (${error instanceof Error ? error.message.slice(0, 120) : "unknown error"}).`);
    }
  }

  /* ---------- Supabase ---------- */
  const supabase = value("NEXT_PUBLIC_SUPABASE_URL")?.replace(/\/$/, "");
  const publishable = value("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  const service = value("SUPABASE_SERVICE_ROLE_KEY");
  if (supabase && publishable) {
    try {
      const response = await ask(`${supabase}/auth/v1/settings`, { headers: { apikey: publishable } });
      if (!response.ok) add("fix", "Supabase", `It refuses the publishable key (HTTP ${response.status}).`);
      else if (((await response.json()) as { disable_signup?: boolean }).disable_signup === true) add("ok", "Supabase", "Sign-in answers, and strangers can't make accounts.");
      else add("fix", "Supabase", "Anyone can make an account: turn off \"Allow new users to sign up\" (Authentication, Sign In / Providers).");
    } catch {
      add("fix", "Supabase", `${supabase} doesn't answer from this server.`);
    }
  }
  if (supabase && service) {
    try {
      const response = await ask(`${supabase}/storage/v1/bucket/${BACKUP_BUCKET}`, { headers: { apikey: service, Authorization: `Bearer ${service}` } });
      const bucket = response.ok ? ((await response.json()) as { public?: boolean }) : null;
      if (!bucket) add("fix", "Supabase", `The backups bucket (${BACKUP_BUCKET}) can't be read: check SUPABASE_SERVICE_ROLE_KEY, and that the migrations are applied.`);
      else if (bucket.public) add("fix", "Supabase", `The backups bucket (${BACKUP_BUCKET}) is public: make it private.`);
      else add("ok", "Supabase", "The service key works, and the backups bucket is private.");
    } catch {
      add("fix", "Supabase", "Its storage doesn't answer from this server.");
    }
  }

  /* ---------- Assistants ---------- */
  if (deps.providers !== false) {
    const set = allProviders().filter((provider) => provider.keys.every((name) => value(name)));
    if (!set.length) add("note", "Assistants", "No assistant's key is set: site audits run, but no question is asked and nothing is written.");
    for (const provider of set) {
      const finding = await testProvider(provider);
      add(finding.status === "ok" ? "ok" : finding.status === "problem" ? "fix" : "note", "Assistants", finding.status !== "ok" && finding.fix ? `${finding.title} ${finding.fix}` : finding.title);
    }
  }

  /* ---------- The address ---------- */
  if (address) {
    try {
      const response = await ask(`${address.origin}/api/health`);
      const body = (await response.json().catch(() => null)) as { ok?: boolean } | null;
      if (response.status === 200 && body?.ok) add("ok", "Address", `${address.origin} answers, and is ready.`);
      else add("fix", "Address", `${address.origin}/api/health answers ${response.status}, not that it's ready.`);
    } catch {
      add("note", "Address", `${address.origin} doesn't answer from here. Open it in a browser: if it loads there, this is only how the server sees itself.`);
    }
  }
  return found;
}
