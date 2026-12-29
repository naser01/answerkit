import { exportWorkspace } from "@/hosted/bridge.ts";
import { DraftRefused } from "@/hosted/drafts.ts";
import { WorkspaceBusy } from "@/hosted/workspaces.ts";
import { requireViewer } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { draftOrg } from "@/lib/server/draft-gate";

/* ---------------------------------------------------------------
   The brand's whole workspace as an Answerkit bundle, for its client
   admins and managers (the database decides, as the signed-in user):
   `npx answerkit unpack <file>` recreates it on a laptop. Never keys.
   Anyone else gets a 404, as for a brand that doesn't exist.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

const SLUG = /^[a-z0-9-]{1,80}$/;

export async function GET(_request: Request, context: RouteContext<"/portal/[slug]/export">) {
  const { slug } = await context.params;
  if (!SLUG.test(slug)) return new Response("Not found", { status: 404 });
  const viewer = await requireViewer(`/portal/${slug}/settings/workspace`);
  let org: Awaited<ReturnType<typeof draftOrg>>;
  try {
    org = await draftOrg(viewer, slug, "plan");
  } catch {
    return new Response("Not found", { status: 404 });
  }
  try {
    const exported = await exportWorkspace(db(), org.id, org.actor);
    return new Response(new Uint8Array(exported.buffer), {
      headers: {
        "Content-Type": "application/gzip",
        "Content-Disposition": `attachment; filename="${exported.filename}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    const known = error instanceof DraftRefused || error instanceof WorkspaceBusy;
    if (!known) console.error(`export for ${slug}:`, error);
    const message = error instanceof DraftRefused ? error.message : error instanceof WorkspaceBusy ? "The workspace is busy (a run is working on it). Try again in a few minutes." : "The download didn't work. Try again in a minute.";
    return new Response(message, { status: known ? 409 : 500, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
}
