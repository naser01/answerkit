"use server";

import { headers } from "next/headers";
import { SignupError, startSignup, supabaseAuthAdmin } from "@/hosted/signup.ts";
import { db } from "./db";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   Sign-up, from the browser. signUpAction is open to anyone where
   the instance takes sign-ups (instance.config.ts), and refuses where it
   doesn't: the
   form's checks and limits are in startSignup (per address and per
   visitor, a day), and nothing is made but the unconfirmed account and
   its sign-up row until the person confirms their email
   (lib/server/auth-actions.ts). Setup is saved by the welcome steps
   (lib/server/welcome-actions.ts).
   --------------------------------------------------------------- */

export type SignupState = { error?: string; email?: string; brand?: string; website?: string; sent?: boolean } | null;

const field = (formData: FormData, name: string, max = 300) => String(formData.get(name) ?? "").trim().slice(0, max);

export async function signUpAction(_state: SignupState, formData: FormData): Promise<SignupState> {
  if (!instance.signUps) return { error: "This server isn't open to new accounts. Ask its owner to invite you." };
  const email = field(formData, "email", 254);
  const brand = field(formData, "brand", 80);
  const website = field(formData, "website", 200);
  // Honeypot: people never see this field. Pretend it worked.
  if (field(formData, "company_size")) return { sent: true, email };
  const forwarded = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim();
  try {
    await startSignup(
      db(),
      {
        email,
        password: String(formData.get("password") ?? ""),
        brand,
        website,
        origin: field(formData, "from", 40) || undefined,
        report: field(formData, "report", 64) || undefined,
        ip: forwarded || (await headers()).get("x-real-ip") || undefined,
      },
      { auth: supabaseAuthAdmin() },
    );
    return { sent: true, email };
  } catch (error) {
    if (error instanceof SignupError) return { error: error.message, email, brand, website };
    console.error("sign-up failed:", error);
    return { error: "Something went wrong on our side. Try again in a minute.", email, brand, website };
  }
}
