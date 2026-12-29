/**
 * One connection is enough. `answerkit open`'s database has exactly one,
 * so code inside a transaction that asks for another would wait for ever.
 *
 * - On that database itself (PGlite, in a temporary folder): a second one
 *   asked for inside a transaction is refused at once, in every way the
 *   app could ask, and ordinary use, many at a time, isn't.
 * - In the source: nothing the app runs inside asViewer or a transaction
 *   calls db(), which is that second connection.
 *
 * No server, no Docker, no keys.
 *
 *   node hosted/tests/one-connection.ts
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
let failed = 0;
const check = (ok: boolean, what: string, detail?: unknown) => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok && detail !== undefined) console.log("     ", JSON.stringify(detail));
};

/* ---------- The source ---------- */

/** What is between the bracket at `open` and the one that closes it, strings and comments passed over. */
function inside(source: string, open: number) {
  let depth = 0;
  for (let at = open; at < source.length; at++) {
    const char = source[at];
    if (char === "/" && source[at + 1] === "/") at = source.indexOf("\n", at);
    else if (char === "/" && source[at + 1] === "*") at = source.indexOf("*/", at) + 1;
    else if (char === '"' || char === "'") {
      for (at++; source[at] !== char && source[at] !== "\n"; at++) if (source[at] === "\\") at++;
    } else if (char === "(") depth += 1;
    else if (char === ")" && --depth === 0) return source.slice(open + 1, at);
  }
  return source.slice(open + 1);
}
const callsDb = /\b(db|localDatabase)\(\)/;
const found: string[] = [];
let places = 0;
const read = (file: string) => {
  const source = fs.readFileSync(path.join(ROOT, file), "utf8");
  for (const match of source.matchAll(/\b(asViewer|withViewer)\(|\.begin\(/g)) {
    if (/function\s+$/.test(source.slice(0, match.index))) continue;
    places += 1;
    if (callsDb.test(inside(source, match.index + match[0].length - 1))) found.push(`${file}:${source.slice(0, match.index).split("\n").length}`);
  }
};
for (const folder of ["app", "lib", "components", "hosted"]) {
  for (const entry of fs.readdirSync(path.join(ROOT, folder), { recursive: true, withFileTypes: true })) {
    const file = path.relative(ROOT, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/");
    if (entry.isFile() && /\.tsx?$/.test(file) && !file.startsWith("hosted/tests/")) read(file);
  }
}
check(places > 40 && !found.length, `none of the ${places} places that hold a connection asks for a second`, { places, found });
check(callsDb.test(inside("asViewer(viewer, async (sql) => { /* ) */ const a = \")\"; return work(db()); })", 8)), "and the search would find one that did");

/* ---------- The database ---------- */

const work = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-one-"));
Object.assign(process.env, { ANSWERKIT_LOCAL_FOLDER: work, ANSWERKIT_LOCAL_DATA: work, ANSWERKIT_LOCAL_KEY: randomBytes(32).toString("base64url") });
const { localDatabase } = await import("../local/database.ts");
const { SecondConnection } = await import("../local/one-connection.ts");
const db = localDatabase();
const refused = async (work: () => PromiseLike<unknown>) => {
  try {
    await Promise.race([work(), new Promise((_, reject) => setTimeout(() => reject(new Error("it waited")), 5000).unref())]);
    return "it was let through";
  } catch (error) {
    return error instanceof SecondConnection ? "" : String(error);
  }
};
try {
  const many = await Promise.all(Array.from({ length: 30 }, (_, index) => (index % 3 ? db`select ${index}::int as n` : db.begin((tx) => tx`select ${index}::int as n`))));
  check(many.every((rows, index) => (rows as unknown as { n: number }[])[0].n === index), "thirty reads and transactions at once each get their own answer");
  check((await refused(() => db.begin(async () => db`select 1`))) === "", "a query on the pool inside a transaction is refused at once", await refused(() => db.begin(async () => db`select 1`)));
  check((await refused(() => db.begin(async () => db.begin((tx) => tx`select 1`)))) === "", "so is a second transaction");
  check((await refused(() => db.begin(async () => db.unsafe("select 1")))) === "" && (await refused(() => db.begin(async () => db.reserve()))) === "", "and plain SQL, and a reserved connection");
  const nested = await db.begin(async (tx) => (await tx.savepoint((inner) => inner`select ${db`3::int`} as n`))[0].n as number);
  check(nested === 3, "savepoints, and pieces of SQL written with the pool's client, work as they do anywhere");
  check((await db`select 1 as n`)[0].n === 1, "and after each refusal the database still answers");
} finally {
  const engine = (globalThis as unknown as { __answerkitLocalDb?: { engine: Promise<{ close(): Promise<void> }> } }).__answerkitLocalDb?.engine;
  await (await engine)?.close().catch(() => {});
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
console.log(failed ? `\n${failed} failed.` : "\nAll passed.");
process.exit(failed ? 1 : 0);
