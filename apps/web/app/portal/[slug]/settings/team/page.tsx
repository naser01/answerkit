import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import TeamView from "@/components/portal/settings/TeamView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadTeam } from "@/hosted/team.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Settings → Team: who has access to the brand. For its
   client admins and the agency's owner (can_manage_members); anyone
   else, a viewer included, gets a 404. The list comes through
   brand_members(), read as the signed-in person. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/settings/team`);
  const screen = await asViewer(viewer, (sql) => loadTeam(sql, slug, viewer.userId), { read: true, label: "brand:settings-team" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/settings/team">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Team` : "Not found", robots: { index: false, follow: false } };
}

export default async function TeamPage({ params, searchParams }: PageProps<"/portal/[slug]/settings/team">) {
  const [{ slug }, { notice }] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <TeamView data={screen} notice={notice} />
    </>
  );
}
