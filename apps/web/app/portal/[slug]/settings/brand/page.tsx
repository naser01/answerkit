import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import BrandView from "@/components/portal/settings/BrandView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadBrandScreen } from "@/hosted/brand-settings.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Settings → Brand: the business, its questions,
   competitors and facts. For those who plan the brand's content (its
   client admins and managers, and staff); anyone else gets a 404. Each
   change asks the database again before the workspace is touched. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/settings/brand`);
  const screen = await asViewer(viewer, (sql) => loadBrandScreen(sql, slug), { read: true, label: "brand:settings-brand" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/settings/brand">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Brand` : "Not found", robots: { index: false, follow: false } };
}

export default async function BrandSettingsPage({ params, searchParams }: PageProps<"/portal/[slug]/settings/brand">) {
  const [{ slug }, { notice }] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <BrandView data={screen} notice={notice} />
    </>
  );
}
