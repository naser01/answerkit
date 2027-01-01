import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import WeekView from "@/components/portal/content/WeekView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadWeekScreen } from "@/hosted/week.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Content → This week: the week's new pages and improvements, and what
   became of last week's. A brand the user can't read is a plain 404. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/content/week`);
  const screen = await asViewer(viewer, (sql) => loadWeekScreen(sql, slug), { read: true, label: "brand:week" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/content/week">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · This week` : "Not found", robots: { index: false, follow: false } };
}

export default async function WeekPage({ params, searchParams }: PageProps<"/portal/[slug]/content/week">) {
  const [{ slug }, { notice }] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <WeekView data={screen} basePath={`/portal/${slug}`} notice={notice} />
    </>
  );
}
