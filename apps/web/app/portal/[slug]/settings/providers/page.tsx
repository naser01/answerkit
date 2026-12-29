import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import ProvidersView from "@/components/portal/settings/ProvidersView";
import { FrameSync } from "@/components/portal/shell/live";
import { isLocal } from "@/hosted/local/mode.ts";
import { loadProviders } from "@/hosted/local/providers.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Settings → Providers: the person's own keys, in local mode alone. On a
   server, and for the demo, a 404. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/settings/providers`);
  if (!isLocal()) return { screen: null };
  return { screen: await asViewer(viewer, (sql) => loadProviders(sql, slug), { read: true, label: "brand:settings-providers" }) };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/settings/providers">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Providers` : "Not found", robots: { index: false, follow: false } };
}

export default async function ProvidersSettingsPage({ params, searchParams }: PageProps<"/portal/[slug]/settings/providers">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <ProvidersView data={screen} notice={query.notice} />
    </>
  );
}
