import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { FrameSync } from "@/components/portal/shell/live";
import CompetitorsView, { BRAND_SORTS, type BrandSort } from "@/components/portal/visibility/CompetitorsView";
import VisibilityFrame from "@/components/portal/visibility/VisibilityFrame";
import { askedFrom, filtersAsked, loadVisibility } from "@/hosted/visibility.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Visibility → Competitors: every tracked brand, sorted by
   any column (?sort=), a brand's own panel (?brand=), and the brands
   and spellings the answers propose, answered in place. */

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : null);
const panelOf = (value: string | string[] | undefined) => (value === "share" || value === "method" ? value : null);

const load = cache(async (slug: string, filters: string, shares: boolean) => {
  const viewer = await requireViewer(`/portal/${slug}/visibility/competitors`);
  const screen = await asViewer(viewer, (sql) => loadVisibility(sql, slug, askedFrom(filters), { shares }), { read: true, label: "brand:visibility" });
  return { screen };
});

export async function generateMetadata({ params, searchParams }: PageProps<"/portal/[slug]/visibility/competitors">): Promise<Metadata> {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug, filtersAsked(query), panelOf(query.panel) === "share");
  return { title: screen ? `${screen.org.name} · Competitors` : "Not found", robots: { index: false, follow: false } };
}

export default async function VisibilityCompetitorsPage({ params, searchParams }: PageProps<"/portal/[slug]/visibility/competitors">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const panel = panelOf(query.panel);
  const { screen } = await load(slug, filtersAsked(query), panel === "share");
  if (!screen) notFound();
  const base = `/portal/${slug}`;
  const asked = one(query.sort);
  const sort: BrandSort = asked && (BRAND_SORTS as readonly string[]).includes(asked) ? (asked as BrandSort) : "visibility";
  const brand = (one(query.brand) ?? "").slice(0, 80) || null;
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <VisibilityFrame data={screen} base={base} tab="competitors" keep={sort === "visibility" ? {} : { sort }} panel={panel} notice={query.notice}>
        <CompetitorsView data={screen} base={base} sort={sort} brand={brand} />
      </VisibilityFrame>
    </>
  );
}
