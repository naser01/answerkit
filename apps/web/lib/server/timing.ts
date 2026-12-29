import { AsyncLocalStorage } from "node:async_hooks";

/* ---------------------------------------------------------------
   How long a portal page spends on the database, and in how many
   flights: a flight is a burst of queries sent together, so one round
   trip to the database. With PORTAL_TIMING=1 each signed-in
   transaction logs one line, which `npm run test:speed` reads:

     [portal-timing] label=brand:plan flights=1 queries=3 db=318ms total=342ms

   Off, it costs nothing: the hook is only installed when it's on.
   --------------------------------------------------------------- */

export const timingOn = () => process.env.PORTAL_TIMING === "1";

type Tally = { label: string; queries: number; flights: number; lastSent: number; startedAt: number };

const store = new AsyncLocalStorage<Tally>();

/**
 * Queries sent less than this apart belong to one flight. Pipelined
 * queries go out in the same tick; one sent after another's answer is a
 * round trip later (300 ms from this PC to Sydney, a few ms in one
 * region). Work between queries that blocks for longer than this counts
 * as another flight too, which errs on the side of counting more.
 */
const SAME_FLIGHT_MS = 15;

/** The database driver's debug hook: called, in the caller's async context, as each query is sent. */
export function onQuerySent() {
  const tally = store.getStore();
  if (!tally) return;
  const now = performance.now();
  tally.queries += 1;
  if (tally.flights === 0 || now - tally.lastSent > SAME_FLIGHT_MS) tally.flights += 1;
  tally.lastSent = now;
}

/** Runs work outside any count: the commit of a read, which nothing waits for. */
export function uncounted<T>(work: () => T): T {
  return store.exit(work);
}

/** Runs one transaction's work, counting its queries and flights, and logs a line when timing is on. */
export async function timed<T>(label: string, work: () => Promise<T>): Promise<T> {
  if (!timingOn()) return work();
  const tally: Tally = { label, queries: 0, flights: 0, lastSent: 0, startedAt: performance.now() };
  try {
    return await store.run(tally, work);
  } finally {
    const total = Math.round(performance.now() - tally.startedAt);
    console.log(`[portal-timing] label=${label} flights=${tally.flights} queries=${tally.queries} total=${total}ms`);
  }
}
