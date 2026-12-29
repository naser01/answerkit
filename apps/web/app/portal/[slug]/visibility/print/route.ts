import { askedFrom, loadVisibilityPrint } from "@/hosted/visibility.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* ---------------------------------------------------------------
   The printable report: the kit's own report for the
   check as chosen (?check= and the filters), drawn now
   with no commands, as a page of its own, so its contents bar and its
   links within the page work. Read as the signed-in person: a brand
   they can't read is a 404, as for one that doesn't exist.

   The page runs nothing: as for a shared link, its own policy and this
   response's (sandboxed, no script, nothing from elsewhere) let only
   its styles, fonts and pictures, which it carries inline.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

const SLUG = /^[a-z0-9-]{1,80}$/;

const HEADERS = {
  "Content-Security-Policy":
    "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store, private",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

const notice = (title: string, text: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>` +
  `<body style="margin:0;padding:12vh 24px;background:#f4f3ef;color:#0a0a0b;font:16px/1.55 Helvetica,Arial,sans-serif"><main style="max-width:520px;margin:0 auto"><h1 style="font-size:24px;letter-spacing:-0.02em">${title}</h1><p style="color:#3f3f44">${text}</p></main></body></html>`;

export async function GET(request: Request, context: RouteContext<"/portal/[slug]/visibility/print">) {
  const { slug } = await context.params;
  const html = (body: string, status: number) => new Response(body, { status, headers: { ...HEADERS, "Content-Type": "text/html; charset=utf-8" } });
  if (!SLUG.test(slug)) return html(notice("Not found", "There's no report at this address."), 404);
  const viewer = await requireViewer(`/portal/${slug}/visibility`);
  const asked = askedFrom(new URL(request.url).search);
  const printed = await asViewer(viewer, (sql) => loadVisibilityPrint(sql, slug, asked), { read: true, label: "brand:visibility-print" }).catch((error) => {
    console.error(`print for ${slug}:`, error);
    return "error" as const;
  });
  if (printed === "error") return html(notice("Something went wrong", "This report can't be shown right now. Try again in a minute."), 500);
  if (!printed) return html(notice("Not found", "There's no report at this address."), 404);
  if (!printed.html) return html(notice("No report yet", "This check has no counted answers yet. Its report appears when it's done."), 404);
  return html(printed.html, 200);
}
