/**
 * Applies SQL files in supabase/migrations that have not run yet.
 *
 *   node hosted/commands/migrate.ts
 *
 * Applied versions are recorded in supabase_migrations.schema_migrations,
 * the same table the Supabase CLI uses, so the CLI can take over later.
 * Each file runs in its own transaction.
 */
import fs from "node:fs";
import path from "node:path";
import { connectReady } from "../lib/db.ts";
import { ROOT } from "../lib/env.ts";

const dir = path.join(ROOT, "supabase", "migrations");
const sql = await connectReady();

try {
  await sql`create schema if not exists supabase_migrations`;
  await sql`
    create table if not exists supabase_migrations.schema_migrations (
      version text primary key,
      statements text[],
      name text
    )`;

  const applied = new Set(
    (await sql`select version from supabase_migrations.schema_migrations`).map((row) => row.version),
  );

  const files = fs.readdirSync(dir).filter((file) => file.endsWith(".sql")).sort();
  let count = 0;

  for (const file of files) {
    const [version, ...rest] = file.replace(/\.sql$/, "").split("_");
    if (applied.has(version)) continue;
    const content = fs.readFileSync(path.join(dir, file), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(content).simple();
      await tx`
        insert into supabase_migrations.schema_migrations (version, name, statements)
        values (${version}, ${rest.join("_")}, ${[content]})`;
    });
    console.log(`applied ${file}`);
    count += 1;
  }

  console.log(count ? `${count} migration(s) applied` : "database is up to date");
} finally {
  await sql.end();
}
