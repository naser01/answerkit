import { AsyncLocalStorage } from "node:async_hooks";
import type { Sql } from "../lib/db.ts";

/* ---------------------------------------------------------------
   One connection, and no waiting for ever.

   A local database has exactly one connection. Whoever holds it (a
   transaction, or a page's reads) must do all its work on it: a query
   sent to the pool from inside would wait for the connection its own
   caller holds, and the page would hang with nothing said. This wraps a
   client so that such a query fails at once, naming the mistake.

   PORTAL_ONE_CONNECTION=1 puts the same guard on a server's database,
   with its several connections, to find the mistake while developing.
   hosted/tests/one-connection.ts tries the guard and searches the source.
   --------------------------------------------------------------- */

type Hold = { held: boolean };
const holding = new AsyncLocalStorage<Hold>();

export class SecondConnection extends Error {
  constructor() {
    super("This query asked for a second database connection inside a transaction. Give it the transaction's own client: a local database has only one, and this would wait for ever.");
  }
}

/** Runs `work` as the holder of the connection; until it ends, a query on the pool from inside it is refused. */
export async function whileHolding<T>(work: () => Promise<T>): Promise<T> {
  const hold: Hold = { held: true };
  try {
    return await holding.run(hold, work);
  } finally {
    hold.held = false;
  }
}

const heldHere = () => holding.getStore()?.held === true;

type RunnableQuery = { handle: () => unknown; reject: (error: Error) => void; executed: boolean };
const isQuery = (value: unknown): value is RunnableQuery => value instanceof Promise && typeof (value as Partial<RunnableQuery>).handle === "function";

/** A query on the pool: refused when it is sent, not when it's written, since a piece of SQL written with the pool's client may be put inside a transaction's query. */
function guarded<T>(query: T, heldWhenWritten: boolean): T {
  if (!isQuery(query)) return query;
  const send = query.handle;
  query.handle = function (this: RunnableQuery) {
    if (!this.executed && (heldWhenWritten || heldHere())) {
      this.executed = true;
      this.reject(new SecondConnection());
      return;
    }
    return send.call(this);
  };
  return query;
}

/** The client, refusing a query, a transaction or a reservation asked for inside one. */
export function oneConnection(sql: Sql): Sql {
  const taking = {
    begin: (...args: unknown[]) => {
      if (heldHere()) return Promise.reject(new SecondConnection());
      const work = args.at(-1) as (tx: unknown) => unknown;
      const options = args.length > 1 ? [args[0]] : [];
      return (sql.begin as (...all: unknown[]) => Promise<unknown>)(...options, (tx: unknown) =>
        whileHolding(async () => {
          const result = work(tx);
          // postgres.js takes a list of queries from the work, and waits for them all.
          return Array.isArray(result) ? Promise.all(result) : result;
        }),
      );
    },
    reserve: () => (heldHere() ? Promise.reject(new SecondConnection()) : sql.reserve()),
    unsafe: (...args: unknown[]) => guarded((sql.unsafe as (...all: unknown[]) => unknown)(...args), heldHere()),
  };
  return new Proxy(sql, {
    apply: (target, _self, args) => guarded((target as unknown as (...all: unknown[]) => unknown)(...args), heldHere()),
    get: (target, name) => (Object.hasOwn(taking, name) ? taking[name as keyof typeof taking] : Reflect.get(target, name)),
  });
}
