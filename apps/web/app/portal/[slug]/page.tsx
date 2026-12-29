import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import HomeView from "@/components/portal/content/HomeView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadHomeScreen } from "@/hosted/drafts.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* A brand's home: what needs you, what was done, and
   whether it's working. The same screen for clients, managed clients
   and staff (staff get a card of their own on it). If the signed-in
   user can't read this brand, row level security returns nothing and
   the page is a plain 404, so it doesn't even confirm the brand exists. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}`);
  const screen = await asViewer(viewer, (sql) => loadHomeScreen(sql, slug), { read: true, label: "brand:home" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Home` : "Not found", robots: { index: false, follow: false } };
}

export default async function BrandHome({ params, searchParams }: PageProps<"/portal/[slug]">) {
  const [{ slug }, { notice }] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <HomeView data={screen} basePath={`/portal/${slug}`} notice={notice} />
    </>
  );
}
