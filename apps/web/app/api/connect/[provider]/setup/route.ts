import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { DraftRefused } from "@/hosted/drafts.ts";
import { brandOfConnect, connectCookie, githubSetup } from "@/hosted/repository-apps.ts";
import { requireViewer } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { draftOrg } from "@/lib/server/draft-gate";
import { siteUrl } from "@/lib/site-url";
import { instance } from "@/instance.config";
import { closedLocally } from "@/lib/server/closed";

/* ---------------------------------------------------------------
   GitHub's "Setup URL": where GitHub sends the person after its install
   screen (and after a change to the app's repositories, with "Redirect
   on update"). GitHub only; any other host answers 404.

   - Nothing is trusted from the address: the installation it names is
     kept as a claim, and the person is passed on to GitHub's sign-in for
     the app, with the same one-time value. On the way back (the
     callback) their own GitHub sign-in must show that installation.
   - A request to an organization's owner (the person couldn't install
     there) ends the connection, with what to do once it's approved.
   - Someone arriving without a connection under way (say, after
     installing from GitHub's own page) is told to start from their
     brand's Website page.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

const page = (path: string, notice: string, anchor = "") => `${siteUrl()}${path}?notice=${encodeURIComponent(notice)}${anchor ? `#${anchor}` : ""}`;

export async function GET(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const closed = closedLocally();
  if (closed) return closed;
  const { provider } = await params;
  if (provider !== "github") return new Response("Not found", { status: 404 });
  const viewer = await requireViewer("/portal");
  const url = new URL(request.url);
  const jar = await cookies();
  const cookieState = jar.get(connectCookie("github"))?.value ?? null;
  const slug = await brandOfConnect(db(), cookieState);
  let target: string;
  try {
    if (!slug) throw new DraftRefused(`${instance.name}'s GitHub App is installed. To send drafts to a repository, open your brand's Website page and use "Already installed? Choose a repository" under GitHub.`);
    const org = await draftOrg(viewer, slug, "plan");
    const next = await githubSetup(db(), {
      organizationId: org.id,
      cookieState,
      state: url.searchParams.get("state"),
      installationId: url.searchParams.get("installation_id"),
      setupAction: url.searchParams.get("setup_action"),
      userId: viewer.userId,
    });
    // On to GitHub's sign-in for the app (the cookie stays for the way back); or, for a request, back to the page.
    if (next.url) return Response.redirect(next.url, 303);
    target = page(`/portal/${next.slug}/settings/website`, next.notice ?? "", "github");
  } catch (error) {
    const notice =
      error instanceof DraftRefused ? error.message : error instanceof Error && error.message === "Not allowed" ? "You don't have permission to do that." : (console.error(error), "Something went wrong. Try again in a minute.");
    target = slug ? page(`/portal/${slug}/settings/website`, notice, "github") : page("/portal", notice);
  }
  // The one-time value is spent: the cookie goes too.
  const response = NextResponse.redirect(target, 303);
  response.cookies.set(connectCookie("github"), "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/connect", maxAge: 0 });
  return response;
}
