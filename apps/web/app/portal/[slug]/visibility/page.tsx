import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { FrameSync } from "@/components/portal/shell/live";
import SummaryView from "@/components/portal/visibility/SummaryView";
import VisibilityFrame from "@/components/portal/visibility/VisibilityFrame";
import { askedFrom, filtersAsked, loadVisibility } from "@/hosted/visibility.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Visibility → Summary: what AI says about the brand, for
   a check (?check=, the latest by default), a period (?days=), an
   assistant (?assistant=), a topic (?topic=), a way of asking (?mode=),
   a country and a language (?country=, ?language=), each checked
   against what the brand has; side panels ?panel=share and ?panel=method. Read
   as the signed-in person; a brand they can't read is a plain 404. */

const panelOf = (value: string | string[] | undefined) => (value === "share" || value === "method" ? value : null);

const load = cache(async (slug: string, filters: string, shares: boolean) => {
  const viewer = await requireViewer(`/portal/${slug}/visibility`);
  const screen = await asViewer(viewer, (sql) => loadVisibility(sql, slug, askedFrom(filters), { shares }), { read: true, label: "brand:visibility" });
  return { screen };
});

export async function generateMetadata({ params, searchParams }: PageProps<"/portal/[slug]/visibility">): Promise<Metadata> {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug, filtersAsked(query), panelOf(query.panel) === "share");
  return { title: screen ? `${screen.org.name} · Visibility` : "Not found", robots: { index: false, follow: false } };
}

export default async function VisibilityPage({ params, searchParams }: PageProps<"/portal/[slug]/visibility">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const panel = panelOf(query.panel);
  const { screen } = await load(slug, filtersAsked(query), panel === "share");
  if (!screen) notFound();
  const base = `/portal/${slug}`;
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <VisibilityFrame data={screen} base={base} tab="summary" panel={panel} notice={query.notice}>
        <SummaryView data={screen} base={base} />
      </VisibilityFrame>
    </>
  );
}
