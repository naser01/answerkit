import type { Metadata } from "next";
import { SetPasswordForm } from "@/components/auth/AuthForms";
import AuthShell from "@/components/auth/AuthShell";
import { requireViewer } from "@/lib/server/auth";

export const metadata: Metadata = {
  title: "Choose a password",
  robots: { index: false, follow: false },
};

export default async function SetPasswordPage() {
  const viewer = await requireViewer("/portal");
  return (
    <AuthShell
      kicker="Almost there"
      title="Choose a password"
      lede={viewer.email ? `You'll use it with ${viewer.email} to sign in.` : "You'll use it to sign in next time."}
    >
      <SetPasswordForm />
    </AuthShell>
  );
}
