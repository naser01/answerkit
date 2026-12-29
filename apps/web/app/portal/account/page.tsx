import type { Metadata } from "next";
import Link from "next/link";
import Notice from "@/components/portal/ui/Notice";
import { SetPasswordForm } from "@/components/auth/AuthForms";
import { Solo } from "@/components/portal/shell/Frame";
import { buttonClass, Card, Note, PageHeader } from "@/components/portal/ui/parts";
import styles from "@/components/portal/settings/settings.module.css";
import { requireViewer } from "@/lib/server/auth";
import { signOut } from "@/lib/server/auth-actions";

export const metadata: Metadata = {
  title: "Your account",
  robots: { index: false, follow: false },
};

/* Your account: the person, not a brand. Their address,
   a new password, and signing out. Asks nothing of the database: the
   session says who they are. */

export default async function AccountPage({ searchParams }: PageProps<"/portal/account">) {
  const [{ notice }, viewer] = await Promise.all([searchParams, requireViewer("/portal/account")]);
  return (
    <Solo>
      <PageHeader back={{ href: "/portal", label: "Your brands" }} eyebrow="Account" title="Your account" meta={viewer.email ?? undefined} />
      <Notice text={typeof notice === "string" ? notice.slice(0, 300) : undefined} />
      <div className={styles.grid}>
        <Card title="Sign-in">
          <div className={styles.form}>
            <p>
              You sign in as <b>{viewer.email ?? "this account"}</b>.
            </p>
            <Note>To change the address, ask an admin of your brand to invite the new one, then sign in with it.</Note>
          </div>
        </Card>
        <Card id="password" title="Change your password">
          <SetPasswordForm from="account" />
        </Card>
        <Card title="Sign out">
          <div className={styles.form}>
            <Note>Signs you out on this device. Your brands stay as they are.</Note>
            <form action={signOut}>
              <button type="submit" className={buttonClass("secondary")}>
                Sign out
              </button>
            </form>
          </div>
        </Card>
        <p className={styles.muted}>
          <Link href="/portal">Your brands →</Link>
        </p>
      </div>
    </Solo>
  );
}
