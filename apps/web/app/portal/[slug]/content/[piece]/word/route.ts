import { wordDocument } from "@/hosted/drafts.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/**
 * A piece's draft as a Word document, for anyone who can read the brand.
 * The database, asked as the signed-in user, decides whether the brand
 * exists for them; the document is made from that brand's workspace only,
 * and nothing is written.
 */
export async function GET(_request: Request, context: RouteContext<"/portal/[slug]/content/[piece]/word">) {
  const { slug, piece } = await context.params;
  const viewer = await requireViewer(`/portal/${slug}/content/${piece}`);
  const file = await asViewer(viewer, (sql) => wordDocument(sql, slug, piece), { read: true, label: "brand:word" });
  if (!file) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "private, no-store" } });
  return new Response(new Uint8Array(file.data), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "content-disposition": `attachment; filename="${file.name}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
