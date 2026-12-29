import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { FrameSync } from "@/components/portal/shell/live";
import SourcesView from "@/components/portal/visibility/SourcesView";
import VisibilityFrame from "@/components/portal/visibility/VisibilityFrame";
import { askedFrom, filtersAsked, loadVisibility } from "@/hosted/visibility.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Visibility → Sources: whose pages the answers rely on,
   the pages that name competitors and not you, the sites and pages
   cited, and the searches the assistants ran. A kind read wrong is
   corrected in place. */

const panelOf = (value: string | string[] | undefined) => (value === "share" || value === "method" ? value : null);

const load = cache(async (slug: string, filters: string, shares: boolean) => {
  const viewer = await requireViewer(`/portal/${slug}/visibility/sources`);
  const screen = await asViewer(viewer, (sql) => loadVisibility(sql, slug, askedFrom(filters), { shares }), { read: true, label: "brand:visibility" });
  return { screen };
});

export async function generateMetadata({ params, searchParams }: PageProps<"/portal/[slug]/visibility/sources">): Promise<Metadata> {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug, filtersAsked(query), panelOf(query.panel) === "share");
  return { title: screen ? `${screen.org.name} · Sources` : "Not found", robots: { index: false, follow: false } };
}

export default async function VisibilitySourcesPage({ params, searchParams }: PageProps<"/portal/[slug]/visibility/sources">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const panel = panelOf(query.panel);
  const { screen } = await load(slug, filtersAsked(query), panel === "share");
  if (!screen) notFound();
  const base = `/portal/${slug}`;
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <VisibilityFrame data={screen} base={base} tab="sources" panel={panel} notice={query.notice}>
        <SourcesView data={screen} base={base} />
      </VisibilityFrame>
    </>
  );
}
