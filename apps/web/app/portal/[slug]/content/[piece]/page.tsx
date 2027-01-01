import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import DraftView, { type DraftTab } from "@/components/portal/content/DraftView";
import { FrameSync } from "@/components/portal/shell/live";
import { loadPieceScreen } from "@/hosted/drafts.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* One piece: its draft (or an earlier version, ?v=2;
   ?tab=compare, changes, research), the editor's check, the comments and the
   decision. The piece is looked up in the workspace of the brand the
   database returned, so another brand's piece is never found here. */

const versionFrom = (value: string | string[] | undefined) => (typeof value === "string" && /^\d{1,4}$/.test(value) ? Number(value) : null);
const tabFrom = (value: string | string[] | undefined): DraftTab | undefined => (value === "article" || value === "compare" || value === "changes" || value === "research" ? value : undefined);

const load = cache(async (slug: string, piece: string, version: number | null) => {
  const viewer = await requireViewer(`/portal/${slug}/content/${piece}`);
  const screen = await asViewer(viewer, (sql) => loadPieceScreen(sql, slug, piece, version), { read: true, label: "brand:piece" });
  return { screen };
});

export async function generateMetadata({ params, searchParams }: PageProps<"/portal/[slug]/content/[piece]">): Promise<Metadata> {
  const [{ slug, piece }, { v }] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug, piece, versionFrom(v));
  return { title: screen ? `${screen.draft?.title || screen.piece.title} · ${screen.org.name}` : "Not found", robots: { index: false, follow: false } };
}

export default async function PiecePage({ params, searchParams }: PageProps<"/portal/[slug]/content/[piece]">) {
  const [{ slug, piece }, { v, notice, tab }] = await Promise.all([params, searchParams]);
  const { screen } = await load(slug, piece, versionFrom(v));
  if (!screen) notFound();
  return (
    <>
      <FrameSync slug={slug} waiting={screen.org.waiting} />
      <DraftView data={screen} basePath={`/portal/${slug}`} notice={notice} tab={tabFrom(tab)} />
    </>
  );
}
