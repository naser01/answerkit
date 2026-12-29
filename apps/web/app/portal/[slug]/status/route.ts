import { loadStatus } from "@/hosted/shell.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* ---------------------------------------------------------------
   What a brand's page asks while something is running:
   whether the daily run or a revision still holds the workspace, how
   many drafts wait, and (?piece=) a draft's latest version. Read as
   the signed-in person, so a brand they can't read is a 404, as
   everywhere. Never cached.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

const SLUG = /^[a-z0-9-]{1,80}$/;
const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request, context: RouteContext<"/portal/[slug]/status">) {
  const { slug } = await context.params;
  if (!SLUG.test(slug)) return new Response("Not found", { status: 404, headers: HEADERS });
  // ?piece=<id>: also that draft's latest version, so its page knows when a revision has landed.
  const piece = new URL(request.url).searchParams.get("piece");
  const viewer = await requireViewer(`/portal/${slug}`);
  const status = await asViewer(viewer, (sql) => loadStatus(sql, slug, piece), { read: true, label: "brand:status" });
  if (!status) return new Response("Not found", { status: 404, headers: HEADERS });
  return Response.json(status, { headers: HEADERS });
}
