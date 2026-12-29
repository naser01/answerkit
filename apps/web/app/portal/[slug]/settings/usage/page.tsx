import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import UsageView from "@/components/portal/settings/UsageView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadUsage } from "@/hosted/usage.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Settings → Usage: this month against the plan, and for
   staff what it cost. For those who plan the brand's content; anyone
   else gets a 404. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/settings/usage`);
  const screen = await asViewer(viewer, (sql) => loadUsage(sql, slug), { read: true, label: "brand:settings-usage" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/settings/usage">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Usage` : "Not found", robots: { index: false, follow: false } };
}

export default async function UsageSettingsPage({ params }: PageProps<"/portal/[slug]/settings/usage">) {
  const { slug } = await params;
  const { screen } = await load(slug);
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <UsageView data={screen} base={`/portal/${slug}`} />
    </>
  );
}
