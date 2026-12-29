import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import WelcomeView from "@/components/portal/settings/WelcomeView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadSetupScreen, type WelcomeStep } from "@/hosted/signup.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Getting started: the four welcome steps, with the site's
   first audit beside them. The brand's client admins and managers only;
   anyone else gets a 404. Once setup is done, it's Settings → Brand. */

const load = cache(async (slug: string) => {
  const viewer = await requireViewer(`/portal/${slug}/welcome`);
  const screen = await asViewer(viewer, (sql) => loadSetupScreen(sql, slug), { read: true, label: "brand:welcome" });
  return { screen };
});

const stepOf = (value: unknown): WelcomeStep => (value === "2" || value === "3" || value === "4" ? (Number(value) as WelcomeStep) : 1);

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/welcome">): Promise<Metadata> {
  const { slug } = await params;
  const { screen } = await load(slug);
  return { title: screen ? `${screen.org.name} · Getting started` : "Not found", robots: { index: false, follow: false } };
}

export default async function WelcomePage({ params, searchParams }: PageProps<"/portal/[slug]/welcome">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug);
  if (!screen) notFound();
  if (screen.setupDone) redirect(`/portal/${slug}/settings/brand`);
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <WelcomeView data={screen} step={stepOf(query.step)} notice={query.notice} reading={query.reading === "1"} />
    </>
  );
}
