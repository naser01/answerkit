/**
 * The database suites on a plain Postgres, not Supabase.
 *
 * - A Postgres of its own in Docker, on this computer only, thrown away
 *   at the end. Nothing here reaches the live database: each suite gets a
 *   DATABASE_URL on 127.0.0.1, which db.ts connects to and nothing else.
 * - One database is made from the stand-in for Supabase
 *   (hosted/local/supabase-stand-in.sql) and every migration, with an
 *   owner's account and two brands without data. Each suite, and each
 *   part of the isolation test, gets a copy, so they run at once.
 * - The suites named by default are the ones that make what they need.
 *
 * No AI is used.
 *
 *   npm run test:plain [-- billing team isolation:after]
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";

const ROOT = path.resolve(import.meta.dirname, "../..");
const ISOLATION = ["1/5", "2/5", "3/5", "4/5", "5/5", "links", "actions-A", "actions-B", "after"].map((part) => `isolation:${part}`);
const SUITES = [...ISOLATION, "access", "visibility", "billing", "bridge", "connections", "content-api", "drafts", "golive", "health", "improvements", "queue", "repository-apps", "settings", "signup", "team", "articles", "results", "week", "brief", "backups", "server-check"]
  // A deployment's own suites, where they are.
  .filter((name) => name.includes(":") || fs.existsSync(path.join(import.meta.dirname, `${name}.ts`)));
const AT_ONCE = 6;
/** Nothing here reaches an account: a deployment's own .env doesn't replace a value that is already there, though empty. */
const NO_ACCOUNTS = Object.fromEntries(["DATABASE_POOLER_HOST", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SERVICE_ROLE_KEY"].map((name) => [name, ""]));

const asked = process.argv.slice(2).flatMap((name) => (name === "isolation" ? ISOLATION : [name]));
const suites = asked.length ? asked : SUITES;
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const started = Date.now();
const seconds = (from: number) => `${((Date.now() - from) / 1000).toFixed(0)} s`;

const name = `answerkit-plain-${randomBytes(4).toString("hex")}`;
const password = randomBytes(12).toString("hex");
docker("run", "-d", "--rm", "--name", name, "-e", `POSTGRES_PASSWORD=${password}`, "-p", "127.0.0.1::5432", "postgres:17-alpine");
const stop = () => {
  try {
    docker("stop", "-t", "1", name);
  } catch {
    // Already gone.
  }
};
process.on("SIGINT", () => (stop(), process.exit(1)));

let failed = 0;
try {
  const port = docker("port", name, "5432/tcp").split("\n")[0].split(":").at(-1);
  const url = (database: string) => `postgres://postgres:${password}@127.0.0.1:${port}/${database}`;
  const run = (args: string[], database: string, log?: string) =>
    new Promise<{ code: number | null; output: string }>((resolve) => {
      const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...NO_ACCOUNTS, DATABASE_URL: url(database) }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      child.stdout.on("data", (data) => (output += data));
      child.stderr.on("data", (data) => (output += data));
      child.on("close", (code) => {
        if (log) fs.writeFileSync(log, output);
        resolve({ code, output });
      });
    });

  // The image starts Postgres twice (once to set it up): ready is when it answers over the network, not in the container.
  const admin = postgres(url("postgres"), { ssl: false, max: 1, onnotice: () => {} });
  for (let attempt = 1; ; attempt++) {
    try {
      await admin`select 1`;
      break;
    } catch (error) {
      if (attempt >= 60) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  await admin`create database prepared`;
  const prepared = postgres(url("prepared"), { ssl: false, max: 1, onnotice: () => {} });
  const standIn = fs.readFileSync(path.join(ROOT, "hosted/local/supabase-stand-in.sql"), "utf8");
  await prepared.unsafe(standIn).simple();
  const migrated = await run(["hosted/commands/migrate.ts"], "prepared");
  if (migrated.code) throw new Error(`The migrations don't apply:\n${migrated.output}`);
  await prepared.unsafe(standIn).simple(); // applying it again changes nothing
  await prepared.unsafe(`
    insert into auth.users (id, aud, role, email) values ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'owner@example.com');
    insert into public.agency_members (user_id, role) values ('11111111-1111-4111-8111-111111111111', 'owner');
    insert into public.organizations (slug, name, kind, website) values ('one', 'Brand One', 'client', 'https://one.example'), ('two', 'Brand Two', 'client', 'https://two.example');
  `).simple();
  await prepared.end();
  const [{ version }] = await admin`select current_setting('server_version') as version`;
  console.log(`Postgres ${version}: ${migrated.output.trim().split("\n").at(-1)}, after ${seconds(started)}`);

  const logs = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TEMP ?? "/tmp"), "answerkit-plain-"));
  const queue = suites.map((suite, index) => ({ suite, database: `suite_${index}` }));
  for (const { database } of queue) await admin.unsafe(`create database ${database} template prepared`);
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const from = Date.now();
        const [file, part] = next.suite.split(":");
        const log = path.join(logs, `${next.suite.replace(/\W/g, "-")}.txt`);
        const { code, output } = await run([`hosted/tests/${file}.ts`, ...(part ? [`--part=${part}`] : [])], next.database, log);
        const ok = output.split("\n").filter((line) => line.startsWith("  ok  ")).length;
        if (code) failed++;
        console.log(`${code ? "  FAIL" : "  ok  "}  ${next.suite}: ${ok} checks, ${seconds(from)}`);
        // On GitHub, what failed shows on the run's page, without its log.
        if (code && process.env.GITHUB_ACTIONS) console.log(`::error title=${next.suite}::${output.split("\n").filter((line) => /FAIL|Error/.test(line)).slice(0, 5).map((line) => line.trim().slice(0, 200)).join("%0A")}`);
        if (code) console.log(output.split("\n").filter((line) => /FAIL|Error/.test(line)).slice(0, 5).map((line) => `          ${line.slice(0, 200)}`).join("\n") + `\n          all of it: ${log}`);
      }
    }),
  );
  await admin.end();
} finally {
  stop();
}
console.log(failed ? `\n${failed} suite(s) failed on the plain Postgres.` : `\nEvery suite passes on a plain Postgres, in ${seconds(started)}.`);
process.exit(failed ? 1 : 0);
