import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { FrameSync } from "@/components/portal/shell/live";
import QuestionsView, { questionFilters, questionKeep } from "@/components/portal/visibility/QuestionsView";
import VisibilityFrame from "@/components/portal/visibility/VisibilityFrame";
import { askedFrom, filtersAsked, loadVisibility } from "@/hosted/visibility.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Visibility → Questions: every question against every
   assistant, as a grid by topic or a list (?view=list, with ?q=,
   ?named=, ?intent=, ?tag=), and the questions worth adding and
   pausing, answered in place. The filters as on every Visibility tab. */

const panelOf = (value: string | string[] | undefined) => (value === "share" || value === "method" ? value : null);

const load = cache(async (slug: string, filters: string, shares: boolean) => {
  const viewer = await requireViewer(`/portal/${slug}/visibility/questions`);
  const screen = await asViewer(viewer, (sql) => loadVisibility(sql, slug, askedFrom(filters), { shares }), { read: true, label: "brand:visibility" });
  return { screen };
});

export async function generateMetadata({ params, searchParams }: PageProps<"/portal/[slug]/visibility/questions">): Promise<Metadata> {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug, filtersAsked(query), panelOf(query.panel) === "share");
  return { title: screen ? `${screen.org.name} · Questions` : "Not found", robots: { index: false, follow: false } };
}

export default async function VisibilityQuestionsPage({ params, searchParams }: PageProps<"/portal/[slug]/visibility/questions">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const panel = panelOf(query.panel);
  const { screen } = await load(slug, filtersAsked(query), panel === "share");
  if (!screen) notFound();
  const base = `/portal/${slug}`;
  const filters = questionFilters(query);
  const keep = questionKeep(filters);
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <VisibilityFrame data={screen} base={base} tab="questions" keep={keep} panel={panel} notice={query.notice}>
        <QuestionsView data={screen} base={base} filters={filters} open={null} />
      </VisibilityFrame>
    </>
  );
}
