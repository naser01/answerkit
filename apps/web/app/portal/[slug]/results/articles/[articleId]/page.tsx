import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import ArticleView from "@/components/portal/results/ArticleView";
import { loadArticle } from "@/hosted/portal-data.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* One followed page, day by day (was /articles/<id>,
   which now gets a permanent redirect here): its visits, Google clicks
   and the AI answers that cited it. A page the user can't read simply
   isn't found. */

const load = cache(async (slug: string, articleId: string) => {
  const viewer = await requireViewer(`/portal/${slug}/results/articles/${articleId}`);
  const detail = await asViewer(viewer, (sql) => loadArticle(sql, slug, articleId), { read: true, label: "brand:article" });
  return { detail };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/results/articles/[articleId]">): Promise<Metadata> {
  const { slug, articleId } = await params;
  const { detail } = await load(slug, articleId);
  return {
    title: detail ? `${detail.article.title ?? "Article"} · ${detail.org.name}` : "Not found",
    robots: { index: false, follow: false },
  };
}

export default async function ResultsArticlePage({ params }: PageProps<"/portal/[slug]/results/articles/[articleId]">) {
  const { slug, articleId } = await params;
  const { detail } = await load(slug, articleId);
  if (!detail) notFound();
  return <ArticleView detail={detail} base={`/portal/${slug}`} />;
}
