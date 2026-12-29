import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { DraftRefused } from "@/hosted/drafts.ts";
import { brandOfConnect, connectCookie, finishConnect, isProvider, PROVIDER_NAMES } from "@/hosted/repository-apps.ts";
import { requireViewer } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { draftOrg } from "@/lib/server/draft-gate";
import { siteUrl } from "@/lib/site-url";
import { closedLocally } from "@/lib/server/closed";

/* ---------------------------------------------------------------
   Where GitHub, GitLab and Bitbucket send the person back after their
   own screen, with a code and the one-time value.

   - The person must be signed in, and still plan this brand's content
     (asked of the database, as them), the brand being the one the
     cookie's connection is for. The value must be the one this
     browser's cookie carries, for the brand the database allowed (by
     its id), started by them, unused and in time
     (hosted/repository-apps.ts: finishConnect).
   - The code is exchanged, what the person can reach is listed with
     their own sign-in, and they go back to the brand's Website page to
     choose the repository. Nothing is connected here.
   - The cookie is cleared, whatever happened.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

const page = (path: string, notice: string, anchor = "") => `${siteUrl()}${path}?notice=${encodeURIComponent(notice)}${anchor ? `#${anchor}` : ""}`;

export async function GET(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const closed = closedLocally();
  if (closed) return closed;
  const { provider } = await params;
  if (!isProvider(provider)) return new Response("Not found", { status: 404 });
  const viewer = await requireViewer("/portal");
  const url = new URL(request.url);
  const jar = await cookies();
  const cookieState = jar.get(connectCookie(provider))?.value ?? null;
  const slug = await brandOfConnect(db(), cookieState);
  let target: string;
  try {
    if (!slug) throw new DraftRefused(`This browser has no ${PROVIDER_NAMES[provider]} connection under way, or it was already finished. Start again from your brand's Website page.`);
    const org = await draftOrg(viewer, slug, "plan");
    const done = await finishConnect(db(), {
      organizationId: org.id,
      provider,
      cookieState,
      state: url.searchParams.get("state"),
      code: url.searchParams.get("code"),
      error: url.searchParams.get("error"),
      userId: viewer.userId,
    });
    target = page(`/portal/${done.slug}/settings/website`, done.count === 1 ? "Confirm the repository below." : "Choose the repository below.", provider);
  } catch (error) {
    const notice =
      error instanceof DraftRefused ? error.message : error instanceof Error && error.message === "Not allowed" ? "You don't have permission to do that." : (console.error(error), "Something went wrong. Try again in a minute.");
    target = slug ? page(`/portal/${slug}/settings/website`, notice, provider) : page("/portal", notice);
  }
  // The one-time value is spent: the cookie goes too.
  const response = NextResponse.redirect(target, 303);
  response.cookies.set(connectCookie(provider), "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/connect", maxAge: 0 });
  return response;
}
