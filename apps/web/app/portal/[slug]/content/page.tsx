import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import ContentView, { defaultTab, type ContentTab } from "@/components/portal/content/ContentView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadPlanScreen } from "@/hosted/drafts.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* A brand's content: its plan, from the workspace's
   plan.json, in tabs (?tab=review, scheduled …) or as a month's calendar
   (?view=calendar&month=2027-01). A brand the user can't read is a plain
   404. */

const TABS: ContentTab[] = ["review", "progress", "scheduled", "approved", "published", "dismissed"];

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/content`);
  const screen = await asViewer(viewer, (sql) => loadPlanScreen(sql, slug), { read: true, label: "brand:content" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/content">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Content` : "Not found", robots: { index: false, follow: false } };
}

export default async function ContentPage({ params, searchParams }: PageProps<"/portal/[slug]/content">) {
  const [{ slug }, { notice, tab, view, month }] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  const asked = typeof tab === "string" && (TABS as string[]).includes(tab) ? (tab as ContentTab) : defaultTab(screen);
  const mode = { view: view === "calendar" ? ("calendar" as const) : ("list" as const), month: typeof month === "string" && /^\d{4}-\d{2}$/.test(month) ? month : null };
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <ContentView data={screen} basePath={`/portal/${slug}`} tab={asked} mode={mode} notice={notice} />
    </>
  );
}
