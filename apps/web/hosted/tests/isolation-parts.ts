/**
 * test:isolation, in parts that run at once.
 *
 * Nearly all of its time is waiting: the database is far from here, and
 * the pages alone are thousands of questions to it, one after another
 * (each page, as each of eight people, on two brands, with each crafted
 * address). They only read, inside savepoints that are undone, so they
 * can be shared out. Each part is the same file (hosted/tests/isolation.ts)
 * with its own two test brands in its own transaction, rolled back:
 *
 * - `--part=1/5` to `--part=5/5`: a fifth of the pages each;
 * - `links`: the routes and actions all listed, report links, shared
 *   reports, emails, llms.txt, site health, the content API, and the
 *   running site signed out;
 * - `actions-A` and `actions-B`: every server action on each brand;
 * - `after`: teams, billing, the bridge, backups, files and keys.
 *
 * Nothing is left out: this fails unless every page was checked by
 * exactly one part, and each of the others gave its report. Nine connections at once, of the fifteen the database
 * gives a session pool, so no other database test beside it.
 *
 *   npm run test:isolation                        in parts
 *   node hosted/tests/isolation.ts                whole (hours)
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SHARES = 5;
const REST = ["links", "actions-A", "actions-B", "after"];
const file = path.join(import.meta.dirname, "isolation.ts");
const started = Date.now();
const minutes = () => `${((Date.now() - started) / 60_000).toFixed(1)} min`;

type Report = { part: string; every: string[]; pages: string[]; checks: number; failures: number };
type Part = { name: string; code: number | null; output: string; report: Report | null };

// Each part writes to a file of its own: what is written to one is there when the part ends, on Windows too.
const logs = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-isolation-parts-"));
const children = new Set<ReturnType<typeof spawn>>();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const child of children) child.kill();
    process.exit(1);
  });
}

function run(name: string): Promise<Part> {
  return new Promise((resolve) => {
    const log = path.join(logs, `${name.replace("/", "-of-")}.txt`);
    const handle = fs.openSync(log, "w");
    const child = spawn(process.execPath, [...process.execArgv, file, `--part=${name}`], { env: process.env, stdio: ["ignore", handle, handle] });
    children.add(child);
    child.on("close", (code) => {
      children.delete(child);
      fs.closeSync(handle);
      const output = fs.readFileSync(log, "utf8");
      const line = output.split(/\r?\n/).find((item) => item.startsWith("[part] "));
      const report = line ? (JSON.parse(line.slice(7)) as Report) : null;
      console.log(`part ${name}: ${report ? `${report.checks} checks, ${report.failures} failed` : "ended without its report"}, after ${minutes()}`);
      resolve({ name, code, output, report });
    });
  });
}

const parts = await Promise.all([...Array.from({ length: SHARES }, (_, index) => `${index + 1}/${SHARES}`), ...REST].map(run));
for (const part of parts) console.log(`\n================ part ${part.name} ================\n${part.output.replace(/^\[part\] .*$/m, "").trim()}`);

fs.rmSync(logs, { recursive: true, force: true });

const problems: string[] = [];
for (const part of parts) {
  if (part.code !== 0) problems.push(`part ${part.name} ended with ${part.code}`);
  if (!part.report) problems.push(`part ${part.name} gave no report`);
}
const every = parts.find((part) => part.name === "links")?.report?.every ?? [];
const done = parts.flatMap((part) => part.report?.pages ?? []);
const missed = every.filter((page) => !done.includes(page));
const twice = done.filter((page, index) => done.indexOf(page) !== index);
if (!every.length || missed.length) problems.push(`pages no part checked: ${missed.join(", ") || "all"}`);
if (twice.length) problems.push(`pages checked twice: ${twice.join(", ")}`);

const checks = parts.reduce((sum, part) => sum + (part.report?.checks ?? 0), 0);
console.log(
  problems.length
    ? `\n${problems.join("\n")}`
    : `\nAll ${parts.length} parts passed in ${minutes()}: ${checks} checks, each of the ${every.length} pages in exactly one part. No account can read or change another's workspace. Nothing was kept.`,
);
process.exitCode = problems.length ? 1 : 0;
