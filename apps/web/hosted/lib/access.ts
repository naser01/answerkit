import type { Sql } from "./db.ts";

/**
 * Who a portal query runs as. `sub` is the signed-in user's id, taken
 * from a verified Supabase access token, never from anything the
 * browser sends directly.
 */
export type PortalClaims = { role: "authenticated"; sub: string; email?: string | null } | { role: "anon" };

/**
 * Inside a transaction: every query after this runs as the given portal
 * user, so the database's row level security decides what it can see,
 * exactly as it would for a request through Supabase's own API. Both
 * settings end with the transaction.
 */
export async function actAs(tx: Sql, claims: PortalClaims) {
  await tx`
    select set_config('request.jwt.claims', ${JSON.stringify({ ...claims, aud: "authenticated" })}, true),
           set_config('role', ${claims.role}, true)`;
}
