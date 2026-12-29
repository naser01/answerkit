import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Notice from "@/components/portal/ui/Notice";
import { PageHeader } from "@/components/portal/ui/parts";
import BrandSettingsView from "@/components/admin/BrandSettings";
import { strategistChoices } from "@/hosted/bridge.ts";
import { brandSettings } from "@/hosted/portal-data.ts";
import { loadServiceAccount } from "@answerkit/core";
import { db } from "@/lib/server/db";
import { staffPage } from "@/lib/server/staff";

export const metadata: Metadata = { title: "Brand settings · Agency", robots: { index: false, follow: false } };

export default async function BrandSettingsPage({ params, searchParams }: PageProps<"/portal/admin/brands/[slug]">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { access, data } = await staffPage(`/portal/admin/brands/${slug}`, (sql) => brandSettings(sql, slug));
  if (!data) notFound();
  // Only the owner hands a brand over to Managed, so only they get the strategists' addresses.
  const strategists = access.agencyRole === "owner" ? await strategistChoices(db()) : null;

  let robotEmail: string | null = null;
  try {
    robotEmail = loadServiceAccount()?.client_email ?? null;
  } catch {
    robotEmail = null;
  }

  return (
    <>
      <PageHeader back={{ href: "/portal/admin", label: "Brands" }} eyebrow="Agency · brand settings" title={data.org.name} />
      <Notice text={query.notice} />
      <BrandSettingsView settings={data} robotEmail={robotEmail} portalBase="/portal" adminBase="/portal/admin" strategists={strategists} />
    </>
  );
}
