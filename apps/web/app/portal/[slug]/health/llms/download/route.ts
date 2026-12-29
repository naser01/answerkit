import { llmsFile } from "@/hosted/health.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* ---------------------------------------------------------------
   Site health → llms.txt → Download: the whole file
   (?file=text, llms.txt; ?file=full, llms-full.txt), as an attachment.
   Read as the signed-in person, so a brand they can't read is a 404,
   as everywhere. Never cached.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

const SLUG = /^[a-z0-9-]{1,80}$/;
const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request, context: RouteContext<"/portal/[slug]/health/llms/download">) {
  const { slug } = await context.params;
  if (!SLUG.test(slug)) return new Response("Not found", { status: 404, headers: HEADERS });
  const which = new URL(request.url).searchParams.get("file") === "full" ? "full" : "text";
  const viewer = await requireViewer(`/portal/${slug}/health/llms`);
  const file = await asViewer(viewer, (sql) => llmsFile(sql, slug, which), { read: true, label: "brand:llms-download" });
  if (!file) return new Response("Not found", { status: 404, headers: HEADERS });
  return new Response(file.text, {
    headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="${file.name}"` },
  });
}
