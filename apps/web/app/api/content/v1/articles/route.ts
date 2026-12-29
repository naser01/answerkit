import { failed, listResponse, refusedFromBrowser } from "@/hosted/content-api.ts";
import { db } from "@/lib/server/db";
import { closedLocally } from "@/lib/server/closed";

/* ---------------------------------------------------------------
   The content API: the brand's approved articles, for its
   site's own code to read when it's built or on its server.

   GET /api/content/v1/articles                  the list, newest first
   GET /api/content/v1/articles?include=content  each article in full

   The key (Authorization: Bearer <key>) alone decides the brand. No CORS
   permission is given, and a request from a page in a browser is refused
   (hosted/content-api.ts).
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const closed = closedLocally();
  if (closed) return closed;
  try {
    return await listResponse(db(), request);
  } catch (error) {
    return failed(error);
  }
}

/** A browser's preflight: refused, with no permission given. */
export function OPTIONS() {
  const closed = closedLocally();
  if (closed) return closed;
  return refusedFromBrowser();
}
