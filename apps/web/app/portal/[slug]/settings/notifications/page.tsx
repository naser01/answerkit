import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import NotificationsView from "@/components/portal/settings/NotificationsView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadNotifications } from "@/hosted/visibility.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Settings → Notifications: the signed-in person's own
   emails for the brand, after a check and when a draft is ready. Read
   as them; a brand they can't read is a plain 404. Saving asks again
   whether they're one of the brand's client admins. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/settings/notifications`);
  const screen = await asViewer(viewer, (sql) => loadNotifications(sql, slug), { read: true, label: "brand:settings-notifications" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/settings/notifications">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Notifications` : "Not found", robots: { index: false, follow: false } };
}

export default async function NotificationsPage({ params, searchParams }: PageProps<"/portal/[slug]/settings/notifications">) {
  const [{ slug }, { notice }] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <NotificationsView data={screen} notice={notice} />
    </>
  );
}
