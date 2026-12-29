import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import ChangesView from "@/components/portal/health/ChangesView";
import HealthFrame from "@/components/portal/health/HealthFrame";
import { FrameSync } from "@/components/portal/shell/live";
import { loadHealth } from "@/hosted/health.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Site health → What changed: since the crawl before,
   pages that went missing, broke, were hidden, came back or are new. Read as the signed-in person; a brand they
   can't read is a plain 404. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/health/changes`);
  const screen = await asViewer(viewer, (sql) => loadHealth(sql, slug, "changes"), { read: true, label: "brand:health-changes" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/health/changes">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · What changed` : "Not found", robots: { index: false, follow: false } };
}

export default async function HealthChangesPage({ params, searchParams }: PageProps<"/portal/[slug]/health/changes">) {
  const [{ slug }, { notice }] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  const base = `/portal/${slug}`;
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <HealthFrame data={screen} base={base} tab="changes" notice={notice}>
        <ChangesView data={screen} />
      </HealthFrame>
    </>
  );
}
