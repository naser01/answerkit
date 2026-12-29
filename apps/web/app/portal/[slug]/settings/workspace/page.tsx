import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import WorkspaceView from "@/components/portal/settings/WorkspaceView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadWorkspaceScreen } from "@/hosted/brand-settings.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Settings → Workspace: download the whole workspace, and
   bring one from the kit before the first run. For those who plan the
   brand's content; anyone else gets a 404. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/settings/workspace`);
  const screen = await asViewer(viewer, (sql) => loadWorkspaceScreen(sql, slug), { read: true, label: "brand:settings-workspace" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/settings/workspace">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Workspace` : "Not found", robots: { index: false, follow: false } };
}

export default async function WorkspaceSettingsPage({ params }: PageProps<"/portal/[slug]/settings/workspace">) {
  const { slug } = await params;
  const { screen } = await load(slug);
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <WorkspaceView data={screen} />
    </>
  );
}
