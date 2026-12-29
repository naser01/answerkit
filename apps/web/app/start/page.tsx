import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SignUpForm } from "@/components/auth/AuthForms";
import AuthShell from "@/components/auth/AuthShell";
import styles from "@/components/auth/Auth.module.css";
import { reportPrefill } from "@/hosted/signup.ts";
import { db } from "@/lib/server/db";
import { instance } from "@/instance.config";

export const metadata: Metadata = {
  title: "Start your free trial",
  robots: { index: false, follow: false },
};

const ORIGIN = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * The free trial's sign-up. `?from=` says where the person came from
 * (kit-report, kit-doctor-keys, free-check...; "direct" without one),
 * recorded at sign-up.
 * `?report=` is a free check's private report link: it fills in the
 * brand and site (the link alone shows as much), and lets the account
 * take over that check if it's confirmed with the address it was asked for.
 */
export default async function StartPage({ searchParams }: PageProps<"/start">) {
  if (!instance.signUps) notFound();
  const params = await searchParams;
  const from = typeof params.from === "string" && ORIGIN.test(params.from) ? params.from : "";
  const token = typeof params.report === "string" ? params.report.slice(0, 64) : "";
  const prefill = token ? await reportPrefill(db(), token) : null;
  return (
    <AuthShell
      kicker="Free trial"
      title={prefill ? `Keep going with ${prefill.brand}` : "Start your free trial"}
      lede="We audit your site, check what AI assistants say about you, and write your first three articles as drafts for you to approve. No card needed."
      foot={
        <>
          Already have an account? <Link href="/login">Sign in</Link>.
        </>
      }
      aside={
        <>
          <p className={styles.asideTitle}>What happens next</p>
          <ol className={styles.steps}>
            <li>
              <b>In a minute</b>
              Confirm your email, and we start reading your site while you answer four short steps.
            </li>
            <li>
              <b>In about five minutes</b>
              Your site audited, and your ten buyer questions asked of ChatGPT and Google.
            </li>
            <li>
              <b>In about ten minutes</b>
              Your first article started: researched, written and checked, then waiting for your review.
            </li>
          </ol>
        </>
      }
    >
      <SignUpForm from={from || (prefill ? "free-check" : "direct")} report={prefill ? token : ""} brand={prefill?.brand ?? ""} website={prefill?.website ?? ""} />
    </AuthShell>
  );
}
