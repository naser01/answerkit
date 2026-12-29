import { articleResponse, failed, refusedFromBrowser } from "@/hosted/content-api.ts";
import { db } from "@/lib/server/db";

/* GET /api/content/v1/articles/<slug>: one approved article in full (its
   HTML and Markdown, dates, structured data, cover and charts). Another
   brand's, one not approved or dismissed: 404. See ../route.ts. */

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  try {
    return await articleResponse(db(), request, slug);
  } catch (error) {
    return failed(error);
  }
}

export function OPTIONS() {
  return refusedFromBrowser();
}
