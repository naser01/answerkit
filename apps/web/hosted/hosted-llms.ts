import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { withRetry, type Sql } from "./lib/db.ts";
import { loadEnv } from "./lib/env.ts";
import { hasWorkspace, insideWorkspace, workspaceDir } from "./workspaces.ts";

/* ---------------------------------------------------------------
   llms.txt from this server, the last resort for a site
   that can't serve the file itself. Off by default. Turned on, the
   brand's current llms.txt and llms-full.txt, as its workspace has
   them (the kit rebuilds them after each crawl), are served at
   /h/<key>/llms.txt and /h/<key>/llms-full.txt, and the site forwards
   /llms.txt there with one rule.

   The key is found in the database, which names the brand: a key can
   only ever serve the files of the brand it was made for, and only the
   two files named here, from that brand's workspace.
   --------------------------------------------------------------- */

const KEY = /^[A-Za-z0-9_-]{20,64}$/;
export const HOSTED_LLMS_FILES = ["llms.txt", "llms-full.txt"] as const;
export type HostedLlmsFile = (typeof HOSTED_LLMS_FILES)[number];

/** The address a site forwards a file to. */
export function hostedLlmsUrl(key: string, file: HostedLlmsFile = "llms.txt") {
  loadEnv();
  const base = (process.env.SITE_URL ?? "http://localhost:3100").replace(/\/$/, "");
  return `${base}/h/${key}/${file}`;
}

export type HostedLlms = {
  enabled: boolean;
  /** Made the first time it's turned on; the same ever after. */
  key: string | null;
  url: string | null;
  fullUrl: string | null;
  changedAt: Date | null;
};

/** The brand's setting. Read as the signed-in user, it is there only for those who may plan its content. */
export async function hostedLlmsView(sql: Sql, organizationId: string): Promise<HostedLlms> {
  // Often inside the user's transaction (asViewer), where a retry can't help.
  const [row] = await sql`select key, enabled, changed_at from hosted_llms where organization_id = ${organizationId}`;
  if (!row) return { enabled: false, key: null, url: null, fullUrl: null, changedAt: null };
  return { enabled: Boolean(row.enabled), key: row.key, url: hostedLlmsUrl(row.key), fullUrl: hostedLlmsUrl(row.key, "llms-full.txt"), changedAt: new Date(row.changed_at) };
}

/** Turns it on or off (the server, after the rights check). The key is kept, so the site's rule works again when it's back on. */
export async function setHostedLlms(sql: Sql, organizationId: string, enabled: boolean, userId: string | null) {
  const key = randomBytes(24).toString("base64url");
  await withRetry(() => sql`
    insert into hosted_llms (organization_id, key, enabled, changed_by)
    values (${organizationId}, ${key}, ${enabled}, ${userId})
    on conflict (organization_id) do update set enabled = excluded.enabled, changed_by = excluded.changed_by, changed_at = now()`);
  return hostedLlmsView(sql, organizationId);
}

/** Whether the brand's workspace has written each file yet. */
export function hostedLlmsWritten(organizationId: string) {
  const written = (file: HostedLlmsFile) => {
    try {
      return hasWorkspace(organizationId) && fs.statSync(insideWorkspace(workspaceDir(organizationId), `llms/${file}`)).isFile();
    } catch {
      return false;
    }
  };
  return { text: written("llms.txt"), full: written("llms-full.txt") };
}

/** A file's text for an address, or null: an unknown or switched-off key, a brand without a workspace, a file not written yet. */
export async function hostedLlmsFile(sql: Sql, key: string, file: HostedLlmsFile): Promise<string | null> {
  if (typeof key !== "string" || !KEY.test(key) || !HOSTED_LLMS_FILES.includes(file)) return null;
  const [row] = await withRetry(() => sql`select organization_id from hosted_llms where key = ${key} and enabled`);
  if (!row || !hasWorkspace(row.organization_id)) return null;
  try {
    return fs.readFileSync(insideWorkspace(workspaceDir(row.organization_id), `llms/${file}`), "utf8");
  } catch {
    return null;
  }
}

const HEADERS = {
  "Content-Type": "text/plain; charset=utf-8",
  // A copy of the brand's own file: their site is where it belongs in search.
  "X-Robots-Tag": "noindex",
  "X-Content-Type-Options": "nosniff",
};

/** The response for /h/<key>/<file>: the file as plain text, cached briefly, or a plain 404. */
export async function hostedLlmsResponse(sql: Sql, key: string, file: HostedLlmsFile) {
  const text = await hostedLlmsFile(sql, key, file);
  if (text === null) return new Response("Not found\n", { status: 404, headers: { ...HEADERS, "Cache-Control": "no-store" } });
  return new Response(text, { headers: { ...HEADERS, "Cache-Control": "public, max-age=300" } });
}

/** The one rule, on each kind of host: a temporary redirect, since it can be turned off. */
export function forwardRules(url: string) {
  return [
    { where: "Netlify (_redirects)", rule: `/llms.txt  ${url}  302` },
    { where: "Vercel (vercel.json)", rule: `{ "redirects": [{ "source": "/llms.txt", "destination": "${url}", "permanent": false }] }` },
    { where: "Cloudflare (Rules → Redirect Rules)", rule: `When the URI path equals /llms.txt, redirect to ${url} (302)` },
    { where: "Apache (.htaccess)", rule: `Redirect 302 /llms.txt ${url}` },
    { where: "nginx", rule: `location = /llms.txt { return 302 ${url}; }` },
    { where: "Squarespace (Settings → Developer Tools → URL Mappings)", rule: `/llms.txt -> ${url} 302` },
  ];
}
