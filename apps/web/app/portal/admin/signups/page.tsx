import type { Metadata } from "next";
import { notFound } from "next/navigation";
import SignupsView from "@/components/admin/SignupsView";
import { PageHeader } from "@/components/portal/ui/parts";
import { listSignups } from "@/hosted/signup.ts";
import { instance } from "@/instance.config";
import { staffPage } from "@/lib/server/staff";

export const metadata: Metadata = { title: "Sign-ups · Agency", robots: { index: false, follow: false } };

/* Who signed up, and where they came from. The owner sees every sign-up;
   other staff only those of brands they work on (row level security). Not found where
   nobody may sign up (instance.signUps). */
export default async function SignupsPage() {
  const { data } = await staffPage("/portal/admin/signups", (sql) => listSignups(sql));
  if (!instance.signUps) notFound();
  return (
    <>
      <PageHeader eyebrow="Agency" title="Sign-ups" />
      <SignupsView rows={data} />
    </>
  );
}
