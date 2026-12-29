import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import CrawlersView from "@/components/portal/health/CrawlersView";
import HealthFrame from "@/components/portal/health/HealthFrame";
import { FrameSync } from "@/components/portal/shell/live";
import { loadHealth } from "@/hosted/health.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Site health → AI crawlers: whether each AI crawler may
   read the site, a blocked one first with the robots.txt line to change. Read as the signed-in person; a brand they
   can't read is a plain 404. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/health/crawlers`);
  const screen = await asViewer(viewer, (sql) => loadHealth(sql, slug, "crawlers"), { read: true, label: "brand:health-crawlers" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/health/crawlers">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · AI crawlers` : "Not found", robots: { index: false, follow: false } };
}

export default async function HealthCrawlersPage({ params, searchParams }: PageProps<"/portal/[slug]/health/crawlers">) {
  const [{ slug }, { notice }] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  const base = `/portal/${slug}`;
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <HealthFrame data={screen} base={base} tab="crawlers" notice={notice}>
        <CrawlersView data={screen} />
      </HealthFrame>
    </>
  );
}
