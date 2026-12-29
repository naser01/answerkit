import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import EditView from "@/components/portal/content/EditView";
import { loadPieceScreen } from "@/hosted/drafts.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* Editing a draft by hand: its latest version as Markdown
   with a live preview, for those who may approve the brand's drafts.
   Read like the draft's own page: the brand the database returns for
   this person, so another brand's draft is never found here. */

const load = cache(async (slug: string, piece: string) => {
  const viewer = await requireViewer(`/portal/${slug}/content/${piece}/edit`);
  const screen = await asViewer(viewer, (sql) => loadPieceScreen(sql, slug, piece, null), { read: true, label: "brand:edit" });
  return { screen };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/content/[piece]/edit">): Promise<Metadata> {
  const { slug, piece } = await params;
  const { screen } = await load(slug, piece);
  return { title: screen ? `Edit: ${screen.draft?.title || screen.piece.title} · ${screen.org.name}` : "Not found", robots: { index: false, follow: false } };
}

export default async function EditPage({ params }: PageProps<"/portal/[slug]/content/[piece]/edit">) {
  const { slug, piece } = await params;
  const { screen } = await load(slug, piece);
  if (!screen) notFound();
  return <EditView data={screen} basePath={`/portal/${slug}`} />;
}
