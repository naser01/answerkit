"use server";

import type { EmailOtpType } from "@supabase/supabase-js";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { requestPasswordReset, supabaseAuthAdmin } from "@/hosted/signup.ts";
import { safeNext } from "@/lib/safe-next";
import { createClient } from "@/lib/supabase/server";
import { googleSignInOn } from "./sign-in-options";
import { db } from "./db";
import { finishConfirmedSignup } from "./finish-signup";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   Sign-in, invite links, passwords and sign-out for the portal.
   Messages here are shown to clients, so they say what to do next
   and never reveal whether an email address has an account.
   --------------------------------------------------------------- */

export type FormState = { error?: string; email?: string } | null;

const MIN_PASSWORD = 10;

export async function signIn(_state: FormState, formData: FormData): Promise<FormState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const next = safeNext(formData.get("next"));
  if (!email || !password) return { error: "Enter your email and password.", email };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    if (error.code === "invalid_credentials") return { error: "That email and password don't match.", email };
    if (error.code === "over_request_rate_limit") return { error: "Too many attempts. Wait a minute and try again.", email };
    return { error: "We couldn't sign you in just now. Try again in a minute.", email };
  }
  // Someone with several brands lands on the one they used last (the brand list checks they still can).
  redirect(next === "/portal" ? "/portal?from=signin" : next);
}

export type ForgotState = { sent?: boolean; email?: string; error?: string } | null;

/**
 * "Forgot your password?": always the same reply, whether or not the
 * address has an account. The work (the limits, the link and the email)
 * happens after the reply, so the time it takes says nothing either.
 */
export async function forgotPasswordAction(_state: ForgotState, formData: FormData): Promise<ForgotState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase().slice(0, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter the email address you sign in with.", email };
  const forwarded = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || (await headers()).get("x-real-ip") || undefined;
  after(async () => {
    try {
      await requestPasswordReset(db(), { email, ip }, { auth: supabaseAuthAdmin() });
    } catch (error) {
      console.error("password reset failed:", error instanceof Error ? error.message : error);
    }
  });
  return { sent: true, email };
}

/**
 * Continue with Google: only when the owner has set it up
 * (GOOGLE_SIGN_IN=on, with Google's client in Supabase). Supabase's own
 * sign-ups stay off, so it signs in someone who has an account and
 * makes no new ones; /auth/callback finishes it.
 */
export async function googleSignInAction(formData: FormData) {
  if (!googleSignInOn()) redirect("/login");
  const next = safeNext(formData.get("next"));
  const origin = (process.env.SITE_URL ?? "http://localhost:3100").replace(/\/$/, "");
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${origin}/auth/callback?next=${encodeURIComponent(next)}`, skipBrowserRedirect: true },
  });
  if (error || !data?.url) redirect(`/login?error=google${next !== "/portal" ? `&next=${encodeURIComponent(next)}` : ""}`);
  redirect(data.url);
}

const LINK_TYPES: EmailOtpType[] = ["invite", "recovery", "magiclink", "email", "signup"];

/**
 * Finishes an invite, password-reset or sign-up link. The link opens a
 * page with a button rather than signing in on page load, so email
 * scanners that open links can't use up a client's one-time link.
 *
 * A confirmed sign-up then gets its brand and trial workspace
 * (finishSignup), for the user and address Supabase itself just
 * confirmed; nothing from the form decides whose they are.
 */
export async function confirmLink(_state: FormState, formData: FormData): Promise<FormState> {
  const tokenHash = String(formData.get("token_hash") ?? "");
  const type = String(formData.get("type") ?? "") as EmailOtpType;
  if (!tokenHash || !LINK_TYPES.includes(type)) {
    return { error: "This link is incomplete. Copy the whole link from your email, or ask us for a new one." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) {
    return {
      error:
        type === "signup"
          ? "This link has expired or was already used. Sign in if you've confirmed already, or start again to get a new link."
          : `This link has expired or was already used. Ask your ${instance.name} contact for a new one.`,
    };
  }
  // A sign-up waiting for this address (also when it's confirmed through a password reset).
  const confirmed = data.user?.email_confirmed_at && data.user.email ? { id: data.user.id, email: data.user.email } : null;
  const landing = confirmed ? await finishConfirmedSignup(confirmed) : null;
  if (type === "invite" || type === "recovery") redirect("/auth/set-password");
  redirect(landing ?? "/portal");
}

export async function setPassword(_state: FormState, formData: FormData): Promise<FormState> {
  const fromAccount = formData.get("from") === "account";
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  if (password.length < MIN_PASSWORD) return { error: `Use at least ${MIN_PASSWORD} characters.` };
  if (password !== confirm) return { error: "The two passwords don't match." };

  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) return { error: "Your link has timed out. Ask us for a new one." };

  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    if (error.code === "same_password") return { error: "Choose a password you haven't used here before." };
    if (error.code === "weak_password") return { error: "That password is too easy to guess. Try a longer one." };
    return { error: "We couldn't save your password. Try again in a minute." };
  }
  redirect(fromAccount ? `/portal/account?notice=${encodeURIComponent("Your password is changed.")}` : "/portal");
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  redirect("/login");
}
