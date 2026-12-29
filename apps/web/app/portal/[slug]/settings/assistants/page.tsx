import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import AssistantsView from "@/components/portal/settings/AssistantsView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadAssistants } from "@/hosted/usage.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Settings → Assistants: the assistants the plan asks and
   how each is asked. For those who plan the brand's content; anyone
   else gets a 404. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/settings/assistants`);
  const screen = await asViewer(viewer, (sql) => loadAssistants(sql, slug), { read: true, label: "brand:settings-assistants" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/settings/assistants">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Assistants` : "Not found", robots: { index: false, follow: false } };
}

export default async function AssistantsSettingsPage({ params }: PageProps<"/portal/[slug]/settings/assistants">) {
  const { slug } = await params;
  const { screen } = await load(slug);
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <AssistantsView data={screen} base={`/portal/${slug}`} />
    </>
  );
}
