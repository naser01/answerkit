import type { Metadata } from "next";
import { Overview } from "@/components/admin/AdminViews";
import { PageHeader } from "@/components/portal/ui/parts";
import { adminOverview } from "@/hosted/portal-data.ts";
import { staffPage } from "@/lib/server/staff";

export const metadata: Metadata = { title: "Agency", robots: { index: false, follow: false } };

export default async function AdminHome() {
  const { access, data } = await staffPage("/portal/admin", (sql) => adminOverview(sql));
  return (
    <>
      <PageHeader eyebrow={`Agency · ${access.agencyRole}`} title="Brands side by side" />
      <Overview rows={data} base="/portal/admin" portalBase="/portal" />
    </>
  );
}
