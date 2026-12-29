import fs from "node:fs/promises";
import { workspacesRoot } from "@/hosted/workspaces.ts";
import { db } from "@/lib/server/db";
import { closedLocally } from "@/lib/server/closed";

/* ---------------------------------------------------------------
   Is this server ready to take requests? A host can ask before
   a new deploy takes over (docs/self-hosting.md); an uptime monitor can too. It answers
   two yeses or noes and nothing else: the database answers, and the
   workspaces folder can be written. No names, counts or errors.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

const within = <T>(work: Promise<T>, ms: number) =>
  Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), ms).unref())]);

async function databaseAnswers() {
  try {
    await within(db()`select 1`.then(() => undefined), 5_000);
    return true;
  } catch {
    return false;
  }
}

async function workspacesWritable() {
  try {
    const root = workspacesRoot();
    await fs.mkdir(root, { recursive: true });
    await fs.access(root, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export async function GET() {
  const closed = closedLocally();
  if (closed) return closed;
  const [database, workspaces] = await Promise.all([databaseAnswers(), workspacesWritable()]);
  const ok = database && workspaces;
  return Response.json({ ok, database, workspaces }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
