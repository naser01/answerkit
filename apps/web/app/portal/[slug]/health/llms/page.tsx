import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import LlmsView from "@/components/portal/health/LlmsView";
import HealthFrame from "@/components/portal/health/HealthFrame";
import { FrameSync } from "@/components/portal/shell/live";
import { loadHealth } from "@/hosted/health.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Site health → llms.txt: where it stands, how it reaches
   the site, the file, and serving it from this server. Read as the signed-in person; a brand they
   can't read is a plain 404. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/health/llms`);
  const screen = await asViewer(viewer, (sql) => loadHealth(sql, slug, "llms"), { read: true, label: "brand:health-llms" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/health/llms">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · llms.txt` : "Not found", robots: { index: false, follow: false } };
}

export default async function HealthLlmsPage({ params, searchParams }: PageProps<"/portal/[slug]/health/llms">) {
  const [{ slug }, { notice }] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  const base = `/portal/${slug}`;
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <HealthFrame data={screen} base={base} tab="llms" notice={notice}>
        <LlmsView data={screen} base={base} />
      </HealthFrame>
    </>
  );
}
