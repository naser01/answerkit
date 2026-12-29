import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import ArticleView from "@/components/portal/results/ArticleView";
import { loadArticle } from "@/hosted/portal-data.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* The old address of one article's numbers. proxy.ts sends it on to
   /results/articles/<id> with a permanent redirect, so this page is
   only reached if that rule is ever taken out; it shows the same view. */

const load = cache(async (slug: string, articleId: string) => {
  const viewer = await requireViewer(`/portal/${slug}/articles/${articleId}`);
  const detail = await asViewer(viewer, (sql) => loadArticle(sql, slug, articleId), { read: true, label: "brand:article" });
  return { detail };
});

export async function generateMetadata({ params }: PageProps<"/portal/[slug]/articles/[articleId]">): Promise<Metadata> {
  const { slug, articleId } = await params;
  const { detail } = await load(slug, articleId);
  return {
    title: detail ? `${detail.article.title ?? "Article"} · ${detail.org.name}` : "Not found",
    robots: { index: false, follow: false },
  };
}

export default async function ArticlePage({ params }: PageProps<"/portal/[slug]/articles/[articleId]">) {
  const { slug, articleId } = await params;
  const { detail } = await load(slug, articleId);
  if (!detail) notFound();
  return <ArticleView detail={detail} base={`/portal/${slug}`} />;
}
