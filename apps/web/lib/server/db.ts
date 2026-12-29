import { connect, type Sql } from "@/hosted/lib/db.ts";
import { onQuerySent, timingOn } from "./timing";

/**
 * One database client for the web server, reused across requests and
 * across hot reloads in development.
 *
 * - Six connections: on a first visit the frame (the top bar and the
 *   brand's sidebar) and the page each run a transaction at once.
 * - Kept open for half an hour idle, and up to six hours in all:
 *   opening a connection costs several round trips (about 4 s from a PC
 *   far from the database), and a page shouldn't pay that after a
 *   coffee break.
 */
const globalForDb = globalThis as unknown as { __answerkitSql?: Sql };

export function db(): Sql {
  if (!globalForDb.__answerkitSql) {
    globalForDb.__answerkitSql = connect({ max: 6, idleTimeout: 1800, maxLifetime: 6 * 3600, ...(timingOn() ? { debug: onQuerySent } : {}) });
  }
  return globalForDb.__answerkitSql;
}
