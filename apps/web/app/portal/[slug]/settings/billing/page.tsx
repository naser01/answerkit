import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import BillingSettingsView from "@/components/portal/settings/BillingSettingsView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadBillingScreen } from "@/hosted/billing.ts";
import { sellsPlans } from "@/hosted/selling.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";
import { billingProvider } from "@/lib/server/billing";

/* Settings → Billing (/billing is sent here): the brand's
   plan, this period's work and the plans offered. Its client admins and
   the owner only; anyone else gets a 404. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/settings/billing`);
  const screen = await asViewer(viewer, (sql) => loadBillingScreen(sql, slug, billingProvider()), { read: true, label: "brand:billing" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/settings/billing">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · ${sellsPlans() ? "Billing" : "Sites"}` : "Not found", robots: { index: false, follow: false } };
}

export default async function BillingSettingsPage({ params, searchParams }: PageProps<"/portal/[slug]/settings/billing">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  // No plan is sold here: what is left of this page is the sites that share the limits, where there can be several.
  if (!sellsPlans() && !screen.sites) redirect(`/portal/${slug}/settings/usage`);
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <BillingSettingsView data={screen} slug={slug} notice={query.notice} openTransaction={typeof query._ptxn === "string" ? query._ptxn : null} />
    </>
  );
}
