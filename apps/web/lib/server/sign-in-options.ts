/**
 * Continue with Google is offered only once the
 * owner has set it up: a Google OAuth client in their Google project,
 * Google turned on in Supabase with it, and GOOGLE_SIGN_IN=on here
 * (docs/self-hosting.md says how). Until then the sign-in page shows email and
 * password only.
 */
export function googleSignInOn() {
  return process.env.GOOGLE_SIGN_IN === "on";
}
