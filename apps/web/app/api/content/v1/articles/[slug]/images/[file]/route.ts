import { failed, imageResponse, refusedFromBrowser } from "@/hosted/content-api.ts";
import { db } from "@/lib/server/db";
import { closedLocally } from "@/lib/server/closed";

/* GET /api/content/v1/articles/<slug>/images/<cover.png|chart-1.png>: an
   approved article's image as a PNG, with the key, for the site's build
   to keep its own copy. Nothing is served without the key. */

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ slug: string; file: string }> }) {
  const closed = closedLocally();
  if (closed) return closed;
  const { slug, file } = await params;
  try {
    return await imageResponse(db(), request, slug, file);
  } catch (error) {
    return failed(error);
  }
}

export function OPTIONS() {
  const closed = closedLocally();
  if (closed) return closed;
  return refusedFromBrowser();
}
