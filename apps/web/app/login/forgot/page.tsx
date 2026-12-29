import type { Metadata } from "next";
import Link from "next/link";
import { ForgotForm } from "@/components/auth/AuthForms";
import AuthShell from "@/components/auth/AuthShell";

export const metadata: Metadata = {
  title: "Forgot your password?",
  robots: { index: false, follow: false },
};

/* "Forgot your password?": an address, and always the
   same reply, whether or not it has an account. The email's link opens
   /auth/confirm, then the page to choose a new password. */

export default function ForgotPage() {
  return (
    <AuthShell
      kicker="Client portal"
      title="Forgot your password?"
      lede="Enter the address you sign in with. We'll email you a link to choose a new password, or to set one if you never did."
      foot={
        <>
          Remembered it? <Link href="/login">Sign in</Link>.
        </>
      }
    >
      <ForgotForm />
    </AuthShell>
  );
}
