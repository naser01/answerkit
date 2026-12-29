import { loadShared } from "@/hosted/tracking.ts";
import { db } from "@/lib/server/db";
import { closedLocally } from "@/lib/server/closed";

/* ---------------------------------------------------------------
   A shared report (/share/<token>): one report of one brand, read-only,
   made by its client admin or manager on the Report page. The token
   alone decides which, through its row in the database (never the
   address), and the report is the kit's own, drawn now with no
   commands. Withdrawn, or past its 30 days: 410 Gone. Unknown: 404.

   The page runs nothing: its own policy and this response's (sandboxed,
   no script, nothing from elsewhere) let only its styles, fonts and
   pictures, which it carries inline. Never indexed, never cached, and
   links from it send no address back.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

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

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const closed = closedLocally();
  if (closed) return closed;
  const { token } = await params;
  const shared = await loadShared(db(), token).catch((error) => {
    console.error(error);
    return "error" as const;
  });
  const html = (body: string, status: number) => new Response(body, { status, headers: { ...HEADERS, "Content-Type": "text/html; charset=utf-8" } });
  if (shared === "error") return html(notice("Something went wrong", "This report can't be shown right now. Try again in a minute."), 500);
  if (!shared) return html(notice("Not found", "There's no report at this address."), 404);
  if (shared.status === "gone") return html(notice("This link has ended", "Links to a report work for 30 days, or until they're withdrawn. Ask whoever sent it for a new one."), 410);
  return html(shared.html, 200);
}
