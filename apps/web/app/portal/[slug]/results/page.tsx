import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import ResultsView from "@/components/portal/results/ResultsView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadResults } from "@/hosted/results.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Results: what changed since the brand started, from
   the kit's proof as last worked out. Read as the signed-in person; a
   brand they can't read is a plain 404. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/results`);
  const screen = await asViewer(viewer, (sql) => loadResults(sql, slug), { read: true, label: "brand:results" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/results">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Results` : "Not found", robots: { index: false, follow: false } };
}

export default async function ResultsPage({ params, searchParams }: PageProps<"/portal/[slug]/results">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <ResultsView data={screen} base={`/portal/${slug}`} notice={query.notice} />
    </>
  );
}
