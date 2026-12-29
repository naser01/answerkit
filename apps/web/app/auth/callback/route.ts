import { NextResponse } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { finishConfirmedSignup } from "@/lib/server/finish-signup";
import { googleSignInOn } from "@/lib/server/sign-in-options";
import { createClient } from "@/lib/supabase/server";

/* ---------------------------------------------------------------
   Where Google sends someone back after "Continue with Google"
   (only when GOOGLE_SIGN_IN=on). Supabase's code is
   exchanged for a session here. Its own sign-ups stay off, so only
   someone who has an account gets one; anyone else, or any error, is
   sent back to the sign-in page with a plain message. A sign-up still
   waiting for its email's confirmation is finished, as the email's
   link would have (Google has confirmed the address).
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const back = (path: string) => NextResponse.redirect(new URL(path, url.origin), { status: 303 });
  if (!googleSignInOn()) return back("/login");
  const code = url.searchParams.get("code");
  const next = safeNext(url.searchParams.get("next"));
  if (!code || !/^[\w-]{8,512}$/.test(code)) return back("/login?error=google");
  const supabase = await createClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) return back("/login?error=google");
  const user = data.user.email_confirmed_at && data.user.email ? { id: data.user.id, email: data.user.email } : null;
  const landing = user ? await finishConfirmedSignup(user) : null;
  return back(landing ?? (next === "/portal" ? "/portal?from=signin" : next));
}
