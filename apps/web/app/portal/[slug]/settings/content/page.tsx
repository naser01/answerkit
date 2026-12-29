import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import ContentSettingsView from "@/components/portal/content/ContentSettingsView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadContentSettings } from "@/hosted/content-control.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Settings → Content: the pace of new articles within the
   plan's, and hands-off approval. Read as the signed-in person; a brand
   they can't read is a plain 404. Who may change each is decided again
   by the database when a form is sent. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/settings/content`);
  const screen = await asViewer(viewer, (sql) => loadContentSettings(sql, slug), { read: true, label: "brand:settings-content" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/settings/content">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Content settings` : "Not found", robots: { index: false, follow: false } };
}

export default async function ContentSettingsPage({ params, searchParams }: PageProps<"/portal/[slug]/settings/content">) {
  const [{ slug }, { notice }] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <ContentSettingsView data={screen} basePath={`/portal/${slug}`} notice={notice} />
    </>
  );
}
