import { AsyncLocalStorage } from "node:async_hooks";

/* ---------------------------------------------------------------
   "See it as the client does": a staff member draws a
   brand's screens with a client admin's rights, read-only. The signed-
   in person's choice (a cookie, read with their session) is held here
   for the request, so screenOrg, which every page, the frame and the
   actions' gate read the brand's rights through, gives a client
   admin's for that brand alone. It never gives anyone more than the
   database does: it only takes the staff's own tools away, and the
   gate refuses changes while it's on.
   --------------------------------------------------------------- */

const viewAs = new AsyncLocalStorage<string | null>();

/** Runs `work` with the brand (by its address) the person is seeing as its client, or none. */
export function withViewAs<T>(slug: string | null, work: () => Promise<T>) {
  return viewAs.run(slug, work);
}

/** Whether this request draws the brand at this address as its client admins see it. */
export function seenAsClient(slug: string) {
  return viewAs.getStore() === slug;
}

export const VIEW_AS_COOKIE = "ga_view_as";
