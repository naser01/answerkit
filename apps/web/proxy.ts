import { createServerClient } from "@supabase/ssr";
import type { JWK } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { signingKeys } from "@/lib/server/jwks";
import { unreachable } from "@/lib/server/auth-errors";
import { LAST_BRAND_COOKIE } from "@/lib/last-brand";
import { isLocal } from "@/hosted/local/mode.ts";
import { isLocalCookie, isLocalHost, isLocalKey, localCookieName, localCookieValue } from "@/hosted/local/session.ts";

/** /portal/<brand>/plan[/…], Content's old address. */
const MOVED = /^\/portal\/([^/]+)\/plan(\/.*)?$/;
/** /portal/<brand>/report, Visibility's old address (?check=, ?days=, ?assistant=, ?topic= carry over). */
const REPORT = /^\/portal\/([^/]+)\/report\/?$/;
/** /portal/<brand>/audit, /llms and /site: Site health's and Website's old addresses. */
const SITE_PAGES = /^\/portal\/([^/]+)\/(audit|llms|site)\/?$/;
const SITE_MOVED: Record<string, string> = { audit: "health", llms: "health/llms", site: "settings/website" };
/** /portal/<brand>/setup and /billing, the old addresses of the welcome steps (Settings → Brand once they're done) and Settings → Billing. */
const SETTINGS_PAGES = /^\/portal\/([^/]+)\/(setup|billing)\/?$/;
const SETTINGS_MOVED: Record<string, string> = { setup: "welcome", billing: "settings/billing" };
/** /portal/<brand>/articles/<id>, the old address of one article's numbers, now under Results. */
const ARTICLE = /^\/portal\/([^/]+)\/articles\/([^/]+)\/?$/;
/** A brand's pages, for the cookie that remembers the brand used last: sign-in lands there. */
const BRAND_PAGE = /^\/portal\/([a-z0-9-]{1,80})(?:\/|$)/;
/** The portal's own places under /portal, which aren't brands. */
const NOT_BRANDS = new Set(["admin", "account"]);
/** Places that make no sense for one person on their own computer: accounts, plans, people, emails, and settings that are in answerkit.yaml there. */
const NOT_LOCAL = /^\/portal\/(?:(?:admin|account)(?:\/|$)|[^/]+\/(?:welcome|settings\/(?:billing|team|notifications|content))(?:\/|$))/;

/**
 * Runs before portal and sign-in pages: refreshes an expiring Supabase
 * session (writing the new cookies to both the request the page sees and
 * the response), and sends signed-out visitors to the sign-in page.
 * Old addresses are sent on first.
 *
 * This is a convenience, not the security boundary: every portal page
 * checks the session again, and the database's row level security
 * decides what each user can read.
 */
export async function proxy(request: NextRequest) {
  if (isLocal()) return localProxy(request);
  // The old addresses of Content, the report, the audit, llms.txt, the website, setup, billing and an
  // article, in emails and bookmarks: sent on here, before sign-in, with whatever they asked for. Here and not
  // in pages, whose redirect would be a client-side one under the brand's loading outline
  // (status 200). Permanent (308) now that the old pages are gone.
  const moved = MOVED.exec(request.nextUrl.pathname);
  if (moved && moved[1] !== "admin") {
    const to = request.nextUrl.clone();
    to.pathname = `/portal/${moved[1]}/content${moved[2] ?? ""}`;
    return NextResponse.redirect(to, 308);
  }
  const report = REPORT.exec(request.nextUrl.pathname);
  if (report && report[1] !== "admin") {
    const to = request.nextUrl.clone();
    to.pathname = `/portal/${report[1]}/visibility`;
    to.searchParams.delete("run");
    return NextResponse.redirect(to, 308);
  }
  const site = SITE_PAGES.exec(request.nextUrl.pathname);
  if (site && site[1] !== "admin") {
    const to = request.nextUrl.clone();
    to.pathname = `/portal/${site[1]}/${SITE_MOVED[site[2]]}`;
    return NextResponse.redirect(to, 308);
  }
  // Setup's and billing's old addresses, in emails, Paddle's return links and bookmarks.
  const settings = SETTINGS_PAGES.exec(request.nextUrl.pathname);
  if (settings && !NOT_BRANDS.has(settings[1])) {
    const to = request.nextUrl.clone();
    to.pathname = `/portal/${settings[1]}/${SETTINGS_MOVED[settings[2]]}`;
    return NextResponse.redirect(to, 308);
  }
  const article = ARTICLE.exec(request.nextUrl.pathname);
  if (article && !NOT_BRANDS.has(article[1])) {
    const to = request.nextUrl.clone();
    to.pathname = `/portal/${article[1]}/results/articles/${article[2]}`;
    return NextResponse.redirect(to, 308);
  }

  // Local mode's first page, which a server doesn't have: the page says so.
  if (request.nextUrl.pathname === "/open") return NextResponse.next();

  // A server nobody has set up yet says so, instead of failing on every page.
  const [url, key] = [process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY];
  if (!url || !key) return new NextResponse("This server isn't set up yet: its sign-in settings are missing. docs/self-hosting.md says how, and npm run check:server what's left.\n", { status: 503, headers: { "Cache-Control": "no-store" } });

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    url,
    key,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(cookiesToSet, headers) {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
          // Keeps CDNs from caching a response that carries someone's session.
          for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
        },
      },
    },
  );

  // Verifies the access token (refreshing it if needed), against the signing
  // keys kept warm in jwks.ts. Nothing should run between creating the client
  // and this call.
  const jwks = await signingKeys();
  const { data, error } = await supabase.auth.getClaims(undefined, jwks ? { jwks: jwks as { keys: JWK[] } } : undefined);
  const signedIn = Boolean(data?.claims?.sub);
  const { pathname, search } = request.nextUrl;

  // Supabase didn't answer: that isn't being signed out. The page checks
  // again and, if it still can't, says so with a way to try again.
  if (!signedIn && unreachable(error)) return response;

  if (!signedIn && pathname.startsWith("/portal")) {
    return redirectWithSession(request, response, `/login?next=${encodeURIComponent(pathname + search)}`);
  }
  if (signedIn && pathname === "/login") {
    return redirectWithSession(request, response, "/portal");
  }
  // The brand used last, so signing in lands there (the brand list checks the person can still read it).
  const brand = signedIn ? BRAND_PAGE.exec(pathname) : null;
  if (brand && !NOT_BRANDS.has(brand[1]) && request.cookies.get(LAST_BRAND_COOKIE)?.value !== brand[1]) {
    response.cookies.set(LAST_BRAND_COOKIE, brand[1], { path: "/portal", httpOnly: true, sameSite: "lax", secure: request.nextUrl.protocol === "https:", maxAge: 60 * 60 * 24 * 365 });
  }
  return response;
}

/**
 * Local mode (`answerkit open`): no accounts. The address the command
 * opened carries this start's key; it becomes a cookie here, and is gone
 * from the address before a page is drawn. A request that calls this
 * computer by another name is refused: a web page elsewhere can point its
 * own name here. As above, each page checks the cookie again.
 */
function localProxy(request: NextRequest) {
  const host = request.headers.get("host");
  if (!isLocalHost(host)) return new NextResponse("Open this from the terminal: npx answerkit open", { status: 403 });
  const to = (path: string) => NextResponse.redirect(new URL(path, `http://${host}`), 303);
  const { pathname, searchParams } = request.nextUrl;
  const known = isLocalCookie(request.cookies.get(localCookieName())?.value);
  if (pathname === "/open") {
    if (!searchParams.has("key")) return NextResponse.next();
    if (!isLocalKey(searchParams.get("key"))) return to("/open");
    const response = to("/portal");
    // For this browser until it closes; a new start has a new key, and this is worth nothing then.
    response.cookies.set(localCookieName(), localCookieValue(), { path: "/", httpOnly: true, sameSite: "lax" });
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }
  if (!pathname.startsWith("/portal")) return to(known ? "/portal" : "/open");
  if (!known) return to("/open");
  if (NOT_LOCAL.test(pathname)) return to("/portal");
  return NextResponse.next();
}

/** A redirect that keeps any refreshed session cookies and no-cache headers. */
function redirectWithSession(request: NextRequest, response: NextResponse, to: string) {
  const redirect = NextResponse.redirect(new URL(to, request.url));
  for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
  for (const header of ["cache-control", "expires", "pragma"]) {
    const value = response.headers.get(header);
    if (value) redirect.headers.set(header, value);
  }
  return redirect;
}

export const config = {
  matcher: ["/portal/:path*", "/login", "/auth/:path*", "/open"],
};
