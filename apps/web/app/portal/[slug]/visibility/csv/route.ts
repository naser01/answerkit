import { askedFrom, CSV_FILES, loadVisibilityCsv, type CsvFile } from "@/hosted/visibility.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* ---------------------------------------------------------------
   One of the kit's five CSV files (`answerkit export`: answers, brands,
   questions, sources, searches) for the check as chosen (?check=
   and the filters), as Visibility's menu offers them.
   Read as the signed-in person: a brand they can't read is a 404.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

const SLUG = /^[a-z0-9-]{1,80}$/;
const text = (body: string, status: number) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

export async function GET(request: Request, context: RouteContext<"/portal/[slug]/visibility/csv">) {
  const { slug } = await context.params;
  if (!SLUG.test(slug)) return text("Not found", 404);
  const query = new URL(request.url).searchParams;
  const file = query.get("file") ?? "";
  if (!(CSV_FILES as readonly string[]).includes(file)) return text("Not found", 404);
  const viewer = await requireViewer(`/portal/${slug}/visibility`);
  const asked = askedFrom(query.toString());
  try {
    const result = await asViewer(viewer, (sql) => loadVisibilityCsv(sql, slug, asked, file as CsvFile), { read: true, label: "brand:visibility-csv" });
    if (!result) return text("Not found", 404);
    if (!result.csv || !result.filename) return text("This check has no counted answers yet, so there's nothing to download.", 404);
    return new Response(result.csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${result.filename.replace(/[^A-Za-z0-9._-]/g, "-")}"`,
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error(`csv for ${slug}:`, error);
    return text("The download didn't work. Try again in a minute.", 500);
  }
}
