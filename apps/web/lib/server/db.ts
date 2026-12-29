import { connect, type Sql } from "@/hosted/lib/db.ts";
import { localDatabase } from "@/hosted/local/database.ts";
import { isLocal } from "@/hosted/local/mode.ts";
import { oneConnection } from "@/hosted/local/one-connection.ts";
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
 *
 * In local mode it is the database inside this process, with its one
 * connection. PORTAL_ONE_CONNECTION=1 keeps an ordinary one to the same
 * rule (hosted/local/one-connection.ts), to find a mistake while developing.
 */
const globalForDb = globalThis as unknown as { __answerkitSql?: Sql };

export function db(): Sql {
  if (isLocal()) return localDatabase();
  if (!globalForDb.__answerkitSql) {
    const sql = connect({ max: 6, idleTimeout: 1800, maxLifetime: 6 * 3600, ...(timingOn() ? { debug: onQuerySent } : {}) });
    globalForDb.__answerkitSql = process.env.PORTAL_ONE_CONNECTION === "1" ? oneConnection(sql) : sql;
  }
  return globalForDb.__answerkitSql;
}
