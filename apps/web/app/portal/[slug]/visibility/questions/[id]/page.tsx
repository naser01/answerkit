import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { FrameSync } from "@/components/portal/shell/live";
import QuestionsView, { questionFilters, questionKeep } from "@/components/portal/visibility/QuestionsView";
import VisibilityFrame from "@/components/portal/visibility/VisibilityFrame";
import { askedFrom, filtersAsked, loadVisibility, questionAt } from "@/hosted/visibility.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* A question's answers, at an address that can be sent to
   a colleague: /visibility/questions/<id>, the kit's stable id for the
   question's text (the same in every check), over the Questions tab.
   Every answer in full, its brands marked as the kit marks them, with
   the pages cited and the searches run. */

const QUESTION_ID = /^q-[0-9a-f]{8}$/;

const load = cache(async (slug: string, filters: string) => {
  const viewer = await requireViewer(`/portal/${slug}/visibility/questions`);
  const screen = await asViewer(viewer, (sql) => loadVisibility(sql, slug, askedFrom(filters)), { read: true, label: "brand:visibility" });
  return { screen };
});

export async function generateMetadata({ params, searchParams }: PageProps<"/portal/[slug]/visibility/questions/[id]">): Promise<Metadata> {
  const [{ slug, id }, query] = await Promise.all([params, searchParams]);
  if (!QUESTION_ID.test(id)) return { title: "Not found", robots: { index: false, follow: false } };
  const { screen } = await load(slug, filtersAsked(query));
  const question = questionAt(screen?.dashboard?.questions ?? [], id);
  return { title: screen ? `${screen.org.name} · ${question ? question.text : "Question"}` : "Not found", robots: { index: false, follow: false } };
}

export default async function VisibilityQuestionPage({ params, searchParams }: PageProps<"/portal/[slug]/visibility/questions/[id]">) {
  const [{ slug, id }, query] = await Promise.all([params, searchParams]);
  if (!QUESTION_ID.test(id)) notFound();
  const { screen } = await load(slug, filtersAsked(query));
  if (!screen) notFound();
  const base = `/portal/${slug}`;
  const filters = questionFilters(query);
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <VisibilityFrame data={screen} base={base} tab="questions" place={`/questions/${id}`} keep={questionKeep(filters)} panel={null} notice={query.notice}>
        <QuestionsView data={screen} base={base} filters={filters} open={id} />
      </VisibilityFrame>
    </>
  );
}
