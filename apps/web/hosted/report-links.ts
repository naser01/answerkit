import { randomBytes } from "node:crypto";
import { withRetry, type Sql } from "./lib/db.ts";
import { loadEnv } from "./lib/env.ts";
import { checkReport, type Report } from "./reports.ts";
import { hasWorkspace, workspaceDir } from "./workspaces.ts";

/* ---------------------------------------------------------------
   Private report links (/r/<token>): a token in the database points at
   one check of one organization's workspace. The page gets the
   organization from the database row, never from the link itself, so a
   token can only ever open the check it was made for.
   --------------------------------------------------------------- */

const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;

export function reportUrl(token: string) {
  loadEnv();
  const base = (process.env.SITE_URL ?? "http://localhost:3100").replace(/\/$/, "");
  return `${base}/r/${token}`;
}

/** The link for a check, made on first use. `days`: how long it works. */
export async function reportLink(sql: Sql, organizationId: string, checkId: string, days: number) {
  const token = randomBytes(24).toString("base64url");
  const [row] = await withRetry(() => sql`
    insert into report_links (token, organization_id, check_id, expires_at)
    values (${token}, ${organizationId}, ${checkId}, now() + make_interval(days => ${days}))
    on conflict (organization_id, check_id) do update set expires_at = greatest(report_links.expires_at, excluded.expires_at)
    returning token, expires_at`);
  return { token: row.token as string, expiresAt: row.expires_at as Date, url: reportUrl(row.token) };
}

/** The report behind a private link, or null if there is none. An expired link says so instead of showing it. */
export async function loadLinkedReport(sql: Sql, token: string): Promise<(Report & { organizationId: string }) | null> {
  if (!TOKEN.test(token)) return null;
  const [link] = await withRetry(() => sql`
    select organization_id, check_id, expires_at < now() as expired from report_links where token = ${token}`);
  if (!link || !hasWorkspace(link.organization_id)) return null;
  const report = await checkReport(workspaceDir(link.organization_id), link.check_id, Boolean(link.expired));
  return report ? { ...report, organizationId: link.organization_id } : null;
}

/** The newest link for an organization (a free check has one). */
export async function latestLink(sql: Sql, organizationId: string) {
  const [link] = await withRetry(() => sql`
    select token, check_id, expires_at from report_links where organization_id = ${organizationId}
    order by created_at desc limit 1`);
  return link ? { token: link.token as string, checkId: link.check_id as string, expiresAt: link.expires_at as Date, url: reportUrl(link.token) } : null;
}
