import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import FixesView from "@/components/portal/health/FixesView";
import HealthFrame from "@/components/portal/health/HealthFrame";
import { FrameSync } from "@/components/portal/shell/live";
import { FIX_FILTERS, loadHealth, type FixFilter } from "@/hosted/health.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Site health → Fixes: today's fix, then every fix from
   the latest audit in the kit's order, filtered (?filter=, to do by
   default), one opened (?fix=). Read as the signed-in person; a brand
   they can't read is a plain 404. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/health`);
  const screen = await asViewer(viewer, (sql) => loadHealth(sql, slug, "fixes"), { read: true, label: "brand:health" });
  return { screen };
});

const filterOf = (value: string | string[] | undefined): FixFilter => (typeof value === "string" && (FIX_FILTERS as readonly string[]).includes(value) ? (value as FixFilter) : "todo");

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/health">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Site health` : "Not found", robots: { index: false, follow: false } };
}

export default async function HealthPage({ params, searchParams }: PageProps<"/portal/[slug]/health">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  const base = `/portal/${slug}`;
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <HealthFrame data={screen} base={base} tab="fixes" notice={query.notice}>
        <FixesView data={screen} base={base} filter={filterOf(query.filter)} open={typeof query.fix === "string" ? query.fix : null} />
      </HealthFrame>
    </>
  );
}
