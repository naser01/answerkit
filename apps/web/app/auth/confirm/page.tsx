import type { Metadata } from "next";
import { ConfirmLinkForm } from "@/components/auth/AuthForms";
import AuthShell from "@/components/auth/AuthShell";
import { instance } from "@/instance.config";

export const metadata: Metadata = {
  title: "Your sign-in link",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const COPY: Record<string, { kicker: string; title: string; lede: string; button: string }> = {
  invite: {
    kicker: "Welcome",
    title: "Set up your portal access",
    lede: `You've been invited to your ${instance.name} client portal. Continue to choose a password.`,
    button: "Continue",
  },
  recovery: {
    kicker: "Password reset",
    title: "Choose a new password",
    lede: "Continue to set a new password for your portal.",
    button: "Continue",
  },
  signup: {
    kicker: "Free trial",
    title: "Confirm your email",
    lede: "Continue to confirm your address. We'll set up your workspace and take you to a short setup.",
    button: "Confirm and continue",
  },
  magiclink: {
    kicker: "Sign-in link",
    title: "Open your portal",
    lede: "Continue to sign in. This link works once.",
    button: "Sign in",
  },
};

/**
 * Where invite and reset links land. Nothing happens until the person
 * presses the button, so link scanners in email systems can't use up
 * the one-time link before the client clicks it.
 */
export default async function ConfirmPage({ searchParams }: PageProps<"/auth/confirm">) {
  const params = await searchParams;
  const tokenHash = typeof params.token_hash === "string" ? params.token_hash : "";
  const type = typeof params.type === "string" ? params.type : "";
  const copy = COPY[type] ?? COPY.magiclink;

  if (!tokenHash || !COPY[type]) {
    return (
      <AuthShell
        kicker="Sign-in link"
        title="This link isn't complete"
        lede={`Copy the whole link from your email into the address bar, or ask your ${instance.name} contact for a new one.`}
      >
        {null}
      </AuthShell>
    );
  }

  return (
    <AuthShell kicker={copy.kicker} title={copy.title} lede={copy.lede}>
      <ConfirmLinkForm tokenHash={tokenHash} type={type} label={copy.button} />
    </AuthShell>
  );
}
