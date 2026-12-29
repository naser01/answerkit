import { timingSafeEqual } from "node:crypto";
import { syncOrganization } from "@/hosted/articles.ts";
import { backupWorkspaces, supabaseBackupStore } from "@/hosted/backups.ts";
import { syncSubscriptions } from "@/hosted/billing.ts";
import { runDue } from "@/hosted/runner.ts";
import { billingProvider } from "@/lib/server/billing";
import { db } from "@/lib/server/db";
import { closedLocally } from "@/lib/server/closed";

/* ---------------------------------------------------------------
   The daily job as a URL, for any scheduler that can call one with
   "Authorization: Bearer <CRON_SECRET>". On Railway a cron service
   calls it, because the workspaces live on the web service's volume
   (DEPLOY.md); locally, Windows Task Scheduler runs
   scripts/daily-sync.ps1.

   1. Subscriptions, asked of Paddle, in case a notice was missed (so
      no run starts for a plan that has ended, or waits for one paid).
   2. A backup of each workspace to file storage, once a day, before
      its run (hosted/backups.ts).
   3. Article numbers from Google Analytics and Search Console.
   4. The kit's daily run in every active workspace: checks that are
      due (and any cut short), and each plan's writing, fixes and audit.
   Work that doesn't fit in the time limit is picked up next run:
   nothing is ever counted or asked twice.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Leave a margin before the platform's limit to save progress and answer. */
const BUDGET_MS = 270_000;

function authorised(request: Request) {
  const secret = process.env.CRON_SECRET;
  const header = request.headers.get("authorization") ?? "";
  if (!secret || secret.length < 16) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function GET(request: Request) {
  const closed = closedLocally();
  if (closed) return closed;
  // Unknown callers learn nothing, not even that this exists.
  if (!authorised(request)) return new Response("Not found", { status: 404 });

  const started = Date.now();
  const until = started + BUDGET_MS;
  const log: string[] = [];
  const sql = db();

  try {
    try {
      const billing = await syncSubscriptions(sql, billingProvider(), (line) => log.push(`billing: ${line.trim()}`));
      if (billing.checked) log.push(`billing: ${billing.checked} subscription(s) checked, ${billing.changed} changed`);
    } catch (error) {
      log.push(`billing: not checked (${error instanceof Error ? error.message : String(error)})`);
    }
    const store = supabaseBackupStore();
    if (!store) log.push("backups: not taken (no Supabase settings)");
    else {
      try {
        await backupWorkspaces(sql, store, { untilMs: until - 120_000, log: (line) => log.push(line) });
      } catch (error) {
        log.push(`backups: not taken (${error instanceof Error ? error.message : String(error)})`);
      }
    }
    const connected = await sql`
      select o.id, o.name from organizations o join analytics_connections c on c.organization_id = o.id order by o.name`;
    for (const org of connected) {
      if (Date.now() > until - 60_000) {
        log.push(`${org.name}: article sync left for the next run (out of time)`);
        continue;
      }
      await syncOrganization(sql, org.id, { days: 30, log: (line) => log.push(`${org.name}: ${line}`) });
    }

    const runs = await runDue(sql, { untilMs: until, log: (line) => log.push(line) });
    const workspaces = runs.map((run) => ({ name: run.name, outcome: run.outcome, detail: run.detail }));
    return Response.json({ ok: true, seconds: Math.round((Date.now() - started) / 1000), workspaces, log });
  } catch (error) {
    console.error("daily job failed", error);
    return Response.json(
      { ok: false, seconds: Math.round((Date.now() - started) / 1000), error: error instanceof Error ? error.message : String(error), log },
      { status: 500 },
    );
  }
}
