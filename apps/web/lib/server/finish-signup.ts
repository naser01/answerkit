import { finishSignup } from "@/hosted/signup.ts";
import { db } from "./db";
import { beginFirstSteps } from "./first-steps";

/* ---------------------------------------------------------------
   A sign-up waiting for an address Supabase has just confirmed (the
   email's link, a password reset, or Google with the same address):
   its brand and trial workspace are made, and where the person lands
   is returned. Not a server action: called by confirmLink and by
   /auth/callback, for the user Supabase itself confirmed.

   After the reply, the welcome steps are drafted from the site and the
   site's first audit runs while they're filled in (first-steps.ts).
   --------------------------------------------------------------- */

export async function finishConfirmedSignup(user: { id: string; email: string }): Promise<string | null> {
  try {
    const finished = await finishSignup(db(), user);
    if (finished && "slug" in finished) {
      const { slug, organizationId } = finished;
      beginFirstSteps(slug, organizationId);
      return `/portal/${slug}/welcome?reading=1`;
    }
    if (finished && "refused" in finished) return `/portal?notice=${encodeURIComponent(finished.refused)}`;
    return null;
  } catch (error) {
    console.error("finishing a sign-up failed:", error);
    return `/portal?notice=${encodeURIComponent("Your email is confirmed, but we couldn't finish setting up your workspace. Try signing in again in a minute.")}`;
  }
}
