import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { FrameSync } from "@/components/portal/shell/live";
import WebsiteView, { panelOf } from "@/components/portal/website/WebsiteView";
import { loadSiteScreen } from "@/hosted/connections.ts";
import { pendingChoice } from "@/hosted/repository-apps.ts";
import { searchDataForSlug } from "@/hosted/search-data.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";
import { db } from "@/lib/server/db";

/* Settings → Website: where approved drafts go, connected
   in a guided side panel (?connect=), and the search data read for the
   brand. Only the brand's client admins and managers see this page
   (anyone else gets a 404), and no sign-in is ever sent to it. After a
   host's own screen, the repositories the signed-in person may choose
   are theirs alone (read for them by id). */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  const found = await asViewer(
    viewer,
    async (sql) => {
      // Asked together, in one round trip; the search data is kept only when the database returned the brand's screen.
      const [site, search] = await Promise.all([loadSiteScreen(sql, slug), searchDataForSlug(sql, slug)]);
      return site && { ...site, search };
    },
    { read: true, label: "brand:settings-website" },
  );
  // Only once the database has said this person plans the brand's content.
  const screen = found && { ...found, pending: await pendingChoice(db(), found.org.id, viewer.userId) };
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/settings/website">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Website` : "Not found", robots: { index: false, follow: false } };
}

export default async function WebsiteSettingsPage({ params, searchParams }: PageProps<"/portal/[slug]/settings/website">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <WebsiteView data={screen} base={`/portal/${slug}`} panel={panelOf(query.connect)} notice={query.notice} />
    </>
  );
}
