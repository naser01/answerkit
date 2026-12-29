import type { Metadata } from "next";
import Link from "next/link";
import { GoogleSignIn, SignInForm } from "@/components/auth/AuthForms";
import AuthShell from "@/components/auth/AuthShell";
import { safeNext } from "@/lib/safe-next";
import { googleSignInOn } from "@/lib/server/sign-in-options";
import styles from "@/components/auth/Auth.module.css";
import { instance } from "@/instance.config";

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false, follow: false },
};

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { next, error } = await searchParams;
  const after = safeNext(next);
  return (
    <AuthShell
      kicker="Client portal"
      title="Sign in"
      lede="See where AI assistants name your brand, who they recommend instead, and what's changing week to week."
      foot={
        instance.signUps ? (
          <>
            New here? <Link href="/start?from=login">Start a free trial</Link>.
          </>
        ) : undefined
      }
    >
      {error === "google" && (
        <p className={styles.error} role="alert" style={{ marginTop: "1.25rem" }}>
          That Google account couldn&apos;t sign you in. Use the address you were invited with, or sign in with your email and password.
        </p>
      )}
      <SignInForm next={after} />
      {googleSignInOn() && <GoogleSignIn next={after} />}
    </AuthShell>
  );
}
