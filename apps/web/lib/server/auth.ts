import type { JWK } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import type { Sql } from "@/hosted/lib/db.ts";
import { withRetry } from "@/hosted/lib/db.ts";
import { freshen } from "@/hosted/local/database.ts";
import { isLocal } from "@/hosted/local/mode.ts";
import { whileHolding } from "@/hosted/local/one-connection.ts";
import { isLocalCookie, LOCAL_VIEWER, localCookieName } from "@/hosted/local/session.ts";
import { localWorkspace } from "@/hosted/local/workspace.ts";
import { VIEW_AS_COOKIE, withViewAs } from "@/hosted/view-as.ts";
import { createClient } from "@/lib/supabase/server";
import { unreachable } from "./auth-errors";
import { db } from "./db";
import { signingKeys } from "./jwks";
import { timed, uncounted } from "./timing";

/** The signed-in user; `asClient`, the brand (by its address) a staff member chose to see as its client does, or none. */
export type Viewer = { userId: string; email: string | null; asClient?: string | null };

/** The sign-in couldn't be checked (Supabase didn't answer): not the same as being signed out. */
export class SignInUnavailable extends Error {
  constructor() {
    super("We couldn't check your sign-in just now. Try again in a moment.");
  }
}

/**
 * The signed-in user, from a verified access token (getClaims checks the
 * token's signature, against keys kept warm in jwks.ts; the session
 * cookie on its own is never trusted). Null when signed out. Cached for
 * the length of one request.
 *
 * When Supabase can't be reached, it tries once more and then throws
 * SignInUnavailable, so a person with a good session is shown an error
 * to retry, not sent to sign in again.
 *
 * In local mode there is no sign-in: the browser `answerkit open` opened
 * holds this start's cookie, and is the workspace's owner.
 */
export const getViewer = cache(async (): Promise<Viewer | null> => {
  if (isLocal()) {
    // The cookie is read first, always: it is also what tells Next.js to draw the page for each request.
    const cookie = (await cookies()).get(localCookieName())?.value;
    if (!isLocalCookie(cookie) || !localWorkspace()) return null;
    await freshen();
    return LOCAL_VIEWER;
  }
  const supabase = await createClient();
  const jwks = await signingKeys();
  const options = jwks ? { jwks: jwks as { keys: JWK[] } } : undefined;
  let result = await supabase.auth.getClaims(undefined, options);
  if (result.error && unreachable(result.error)) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    result = await supabase.auth.getClaims(undefined, options);
    if (result.error && unreachable(result.error)) throw new SignInUnavailable();
  }
  const { data, error } = result;
  const sub = data?.claims?.sub;
  if (error || typeof sub !== "string" || !sub) return null;
  const email = data?.claims?.email;
  // "See it as the client does": only ever takes rights away (screenOrg applies it to staff, for that brand alone).
  const asClient = (await cookies()).get(VIEW_AS_COOKIE)?.value ?? null;
  return { userId: sub, email: typeof email === "string" ? email : null, asClient: asClient && /^[a-z0-9-]{1,80}$/.test(asClient) ? asClient : null };
});

/** The signed-in user, or a redirect to the sign-in page. */
export async function requireViewer(returnTo = "/portal"): Promise<Viewer> {
  const viewer = await getViewer();
  // The page that says how to open it, or how to make the workspace.
  if (!viewer && isLocal()) redirect("/open");
  if (!viewer) redirect(`/login?next=${encodeURIComponent(returnTo)}`);
  return viewer;
}

/** Options for asViewer. */
export type AsViewerOptions = {
  /**
   * A page's reads: the transaction is read-only (a write in it fails
   * loudly), begin, the role and the work's first queries go to the
   * database in one flight, and the reply doesn't wait for the commit.
   * Left out (actions), the role is confirmed before any query of the
   * work is sent, and the commit is waited for, so a page drawn after
   * the action sees what it wrote.
   */
  read?: boolean;
  /** A name for the timing log (PORTAL_TIMING=1), such as "brand:plan". */
  label?: string;
};

/**
 * Runs portal queries as this user, inside one transaction, with the
 * database's row level security deciding what they can see. If the
 * connection drops, the whole transaction is tried again.
 *
 * Why it's written by hand rather than with sql.begin: begin, setting
 * the role and the first queries can then share one round trip. Today
 * the database is far from the server, so each round trip is felt.
 */
export async function asViewer<T>(viewer: Viewer, work: (sql: Sql) => Promise<T>, options: AsViewerOptions = {}): Promise<T> {
  const claims = JSON.stringify({ role: "authenticated", sub: viewer.userId, email: viewer.email, aud: "authenticated" });
  return withRetry(() =>
    timed(options.label ?? (options.read ? "read" : "write"), async () => {
      const conn = await db().reserve();
      const sql = conn as unknown as Sql;
      let finished = false;
      try {
        // Sent now, answered in order: begin, then the role for this transaction only.
        const begin = conn.unsafe(options.read ? "begin read only" : "begin").execute();
        const role = conn`select set_config('request.jwt.claims', ${claims}, true) as claims, set_config('role', 'authenticated', true) as role`.execute();
        // Handled here so a failure isn't reported as unhandled; awaited again below, where it throws.
        begin.catch(() => {});
        role.catch(() => {});
        if (!options.read) {
          // A write never starts until the database has confirmed whose transaction it is.
          await begin;
          confirmRole(await role);
        }
        // Held: until the work is done, a query of its own on the pool is refused where there is only one connection.
        const result = await whileHolding(() => withViewAs(viewer.asClient ?? null, () => work(sql)));
        // For reads, the work's queries were sent behind begin and the role, and the database answers in order:
        // if either failed, nothing the work read is returned.
        await begin;
        confirmRole(await role);
        if (options.read) {
          finished = true;
          // The reply needn't wait for the commit of a read-only transaction; the connection goes back once it's done.
          uncounted(() =>
            conn.unsafe("commit").then(
              () => conn.release(),
              () => conn.release(),
            ),
          );
        } else {
          await conn.unsafe("commit");
          finished = true;
          conn.release();
        }
        return result;
      } catch (error) {
        if (!finished) {
          await conn.unsafe("rollback").catch(() => {});
          conn.release();
        }
        throw error;
      }
    }),
  );
}

function confirmRole(rows: readonly { claims?: unknown; role?: unknown }[]) {
  if (rows[0]?.role !== "authenticated") throw new Error("The signed-in role wasn't set; nothing was read.");
}
