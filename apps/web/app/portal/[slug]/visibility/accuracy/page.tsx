import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { FrameSync } from "@/components/portal/shell/live";
import AccuracyView from "@/components/portal/visibility/AccuracyView";
import VisibilityFrame from "@/components/portal/visibility/VisibilityFrame";
import { askedFrom, filtersAsked, loadVisibility } from "@/hosted/visibility.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Visibility → Accuracy: statements about the brand that
   may be wrong, to confirm or set aside in place, and those confirmed. */

const panelOf = (value: string | string[] | undefined) => (value === "share" || value === "method" ? value : null);

const load = cache(async (slug: string, filters: string, shares: boolean) => {
  const viewer = await requireViewer(`/portal/${slug}/visibility/accuracy`);
  const screen = await asViewer(viewer, (sql) => loadVisibility(sql, slug, askedFrom(filters), { shares }), { read: true, label: "brand:visibility" });
  return { screen };
});

export async function generateMetadata({ params, searchParams }: PageProps<"/portal/[slug]/visibility/accuracy">): Promise<Metadata> {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug, filtersAsked(query), panelOf(query.panel) === "share");
  return { title: screen ? `${screen.org.name} · Accuracy` : "Not found", robots: { index: false, follow: false } };
}

export default async function VisibilityAccuracyPage({ params, searchParams }: PageProps<"/portal/[slug]/visibility/accuracy">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const panel = panelOf(query.panel);
  const { screen } = await load(slug, filtersAsked(query), panel === "share");
  if (!screen) notFound();
  const base = `/portal/${slug}`;
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <VisibilityFrame data={screen} base={base} tab="accuracy" panel={panel} notice={query.notice}>
        <AccuracyView data={screen} base={base} />
      </VisibilityFrame>
    </>
  );
}
