/* ---------------------------------------------------------------
   The front pages, for the isolation test's list: every route of the
   build must be on it. A deployment with a site of its own replaces this
   file with one that lists its pages.
   --------------------------------------------------------------- */

/** Each page of the site, and what it may show. */
export const SITE_ROUTES: Record<string, string> = {
  "app/(marketing)/layout.tsx": "public: no brand data (the public pages' frame)",
  "app/(marketing)/page.tsx": "public: no brand data (sent on to the portal)",
  "app/(marketing)/docs/content-api/page.tsx": "public: no brand data (the content API's docs)",
};

/** Those that may use the server's own database connection, and why that's safe. */
export const SITE_CONNECTION: Record<string, string> = {};

/** Addresses that answer 200 to anyone, and those that send on. */
export const SITE_ADDRESSES = ["/docs/content-api"];
export const SITE_REDIRECTS: [string, string][] = [["/", "/portal"]];

/** The check of a page that isn't simply "public" (those are checked by what they import). */
export function siteRouteCheck(route: string, source: string): { ok: boolean; got?: unknown } {
  void source;
  return { ok: false, got: `${route} has no check of its own` };
}
