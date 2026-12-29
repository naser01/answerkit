import type { Metadata } from "next";
import { notFound } from "next/navigation";
import PlansView from "@/components/admin/PlansView";
import { PageHeader } from "@/components/portal/ui/parts";
import { loadPlansAdmin } from "@/hosted/billing.ts";
import { sellsPlans } from "@/hosted/selling.ts";
import { billingProvider } from "@/lib/server/billing";
import { staffPage } from "@/lib/server/staff";

export const generateMetadata = (): Metadata => ({ title: `${sellsPlans() ? "Plans" : "Limits"} · Agency`, robots: { index: false, follow: false } });

/* Plans and payments (limits alone, where no plan is sold): the owner's. Other staff get a 404 (and row level
   security shows them no subscriptions or notices anyway). */
export default async function PlansPage({ searchParams }: PageProps<"/portal/admin/plans">) {
  const { notice } = await searchParams;
  const { access, data } = await staffPage("/portal/admin/plans", (sql) => loadPlansAdmin(sql, billingProvider()));
  if (access.agencyRole !== "owner") notFound();
  return (
    <>
      <PageHeader eyebrow="Agency" title={sellsPlans() ? "Plans" : "Limits"} />
      <PlansView data={data} notice={notice} />
    </>
  );
}
