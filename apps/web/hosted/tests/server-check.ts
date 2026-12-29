/**
 * `npm run check:server`, and the database's address.
 *
 * - A server set up as docs/self-hosting.md says has nothing to fix; each
 *   thing left out, or set wrong, is named with what to do about it.
 * - No finding holds a secret, whatever was set.
 * - ?sslmode=disable means a private network's database: no encryption
 *   and no pooler; without it the connection is always encrypted.
 *
 * Supabase and the site are stand-ins here; the database is the real one,
 * read only. No AI is used.
 *
 *   npm run test:server-check
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { connect, connectReady } from "../lib/db.ts";
import { serverChecks, type Finding } from "../server-check.ts";

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail)}`);
};

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "server-check-"));
const secrets = { SUPABASE_SERVICE_ROLE_KEY: "sb_secret_stand-in", CONNECTIONS_KEY: randomBytes(32).toString("base64"), CRON_SECRET: randomBytes(32).toString("hex") };
const good = {
  SITE_URL: "https://portal.example.com",
  DATABASE_URL: "postgresql://postgres:a-password@db.example.com:5432/postgres",
  NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.example",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_stand-in",
  WORKSPACES_DIR: temp,
  RESEND_API_KEY: "re_stand-in",
  EMAIL_FROM: "Portal <hello@example.com>",
  ...secrets,
};

/** Supabase and the site, answering as a finished server's do unless told otherwise. */
type Answers = { signUp?: boolean; publicBucket?: boolean; key?: number; bucket?: number; health?: number; down?: boolean };
const answering = (answers: Answers = {}) =>
  (async (input: string | URL | Request) => {
    const url = String(input);
    if (answers.down) throw new TypeError("fetch failed");
    if (url.includes("/auth/v1/settings")) return Response.json({ disable_signup: !answers.signUp }, { status: answers.key ?? 200 });
    if (url.includes("/storage/v1/bucket/")) return Response.json({ public: answers.publicBucket ?? false }, { status: answers.bucket ?? 200 });
    if (url.endsWith("/api/health")) return Response.json({ ok: !answers.health }, { status: answers.health ?? 200 });
    throw new Error(`asked for ${url}`);
  }) as typeof fetch;

const sql = await connectReady(1);
try {
  const all: Finding[] = [];
  const run = async (env: Record<string, string | undefined>, answers?: Answers, database: typeof sql | null = sql) => {
    const findings = await serverChecks({ ...good, ...env }, { sql: database, fetcher: answering(answers), platform: "win32", providers: false });
    all.push(...findings);
    return findings.filter((finding) => finding.status === "fix").map((finding) => finding.line);
  };

  console.log("\nA server set up as the guide says");
  check((await run({})).length === 0, "nothing to fix", await run({}));

  console.log("\nWhat is missing or wrong is named, one line each");
  const cases: [string, RegExp, Record<string, string | undefined>, Answers?][] = [
    ...["SITE_URL", "DATABASE_URL", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SERVICE_ROLE_KEY", "CONNECTIONS_KEY", "CRON_SECRET", "WORKSPACES_DIR"].map((name): [string, RegExp, Record<string, undefined>] => [`${name} left out`, new RegExp(`^${name} isn't set`), { [name]: undefined }]),
    ["an address without https", /should start with https/, { SITE_URL: "http://portal.example.com" }],
    ["an address with a slash at the end", /no slash at the end/, { SITE_URL: "https://portal.example.com/" }],
    ["something that isn't an address", /isn't an address/, { SITE_URL: "portal" }],
    ["a sealing key of the wrong length", /isn't 32 random bytes/, { CONNECTIONS_KEY: "short" }],
    ["a short cron secret", /CRON_SECRET is short/, { CRON_SECRET: "short" }],
    ["the developers' setting left on", /Take it out/, { CONNECTIONS_ALLOW_LOCAL: "1" }],
    ["sign-ups open to anyone", /Anyone can make an account/, {}, { signUp: true }],
    ["a publishable key that's refused", /refuses the publishable key \(HTTP 401\)/, {}, { key: 401 }],
    ["a service key that's refused", /can't be read: check SUPABASE_SERVICE_ROLE_KEY/, {}, { bucket: 400 }],
    ["a backups bucket anyone can read", /is public: make it private/, {}, { publicBucket: true }],
    ["a site that isn't ready", /answers 503/, {}, { health: 503 }],
  ];
  for (const [name, expected, env, answers] of cases) {
    const fixes = await run(env, answers);
    check(fixes.length === 1 && expected.test(fixes[0]), name, fixes);
  }
  const noDatabase = await run({}, {}, null);
  check(noDatabase.length === 1 && /didn't answer/.test(noDatabase[0]), "a database that doesn't answer", noDatabase);
  const offline = await run({}, { down: true });
  check(offline.length === 2 && offline.every((line) => /doesn't answer from this server/.test(line)), "Supabase out of reach", offline);

  console.log("\nTrying it out on one computer");
  const local = await serverChecks({ ...good, SITE_URL: "http://localhost:3000", RESEND_API_KEY: undefined }, { sql, fetcher: answering(), platform: "win32", providers: false });
  check(!local.some((finding) => finding.status === "fix") && local.filter((finding) => finding.status === "note").length === 2, "an address on this computer and no email are notes, not faults", local);

  console.log("\nSecrets");
  const said = all.map((finding) => finding.line).join("\n");
  check(![...Object.values(secrets), "a-password", good.RESEND_API_KEY, good.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY].some((secret) => said.includes(secret)), "none is in anything it said");

  console.log("\nThe database's address");
  const address = async (url: string, pooler = "") => {
    const before = { url: process.env.DATABASE_URL, pooler: process.env.DATABASE_POOLER_HOST };
    process.env.DATABASE_URL = url;
    process.env.DATABASE_POOLER_HOST = pooler;
    const client = connect();
    process.env.DATABASE_URL = before.url;
    process.env.DATABASE_POOLER_HOST = before.pooler ?? "";
    const { ssl, host, connection } = client.options as unknown as { ssl: unknown; host: string[]; connection: Record<string, unknown> };
    await client.end();
    return { ssl, host: host[0], told: "sslmode" in connection };
  };
  const anywhere = await address("postgresql://postgres:x@db.example.com:5432/postgres");
  check(Boolean(anywhere.ssl) && anywhere.host === "db.example.com", "elsewhere: encrypted", anywhere);
  const pooled = await address("postgresql://postgres:x@db.abc.supabase.co:5432/postgres", "pooler.example.com");
  check(Boolean(pooled.ssl) && pooled.host === "pooler.example.com", "through the pooler: encrypted", pooled);
  const asked = await address("postgresql://postgres:x@db.example.com:5432/postgres?sslmode=require");
  check(Boolean(asked.ssl) && !asked.told, "?sslmode=require: encrypted, and the word isn't passed on", asked);
  const inside = await address("postgresql://postgres:x@database:5432/postgres?sslmode=disable", "pooler.example.com");
  check(inside.ssl === false && inside.host === "database" && !inside.told, "?sslmode=disable: not encrypted, and no pooler", inside);
} finally {
  await sql.end();
  fs.rmSync(temp, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) failed` : "\nThe server check names what is missing and gives nothing away.");
process.exit(failures ? 1 : 0);
