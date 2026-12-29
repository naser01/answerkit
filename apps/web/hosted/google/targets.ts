/**
 * Page addresses in one normal form. Must match public.url_key() in
 * supabase/migrations/20261130150000_article_tracking.sql exactly;
 * hosted/tests/articles.ts checks they agree.
 *
 *   https://www.Acme.com//blog/x/?utm=1#top  →  acme.com/blog/x
 */
export function urlKey(url: string) {
  return url
    .trim()
    .split("#")[0]
    .split("?")[0]
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\/(www\.)?/, "")
    .replace(/\/{2,}/g, "/")
    .replace(/\/$/, "");
}

/** The path part of a page address, normalised: "/blog/x", or "/" for a home page. */
export function pathKey(path: string) {
  const clean = path.trim().split("#")[0].split("?")[0].toLowerCase().replace(/\/{2,}/g, "/").replace(/\/$/, "");
  return clean.startsWith("/") ? clean : `/${clean}`;
}

/** The url_key for a host and path reported separately (as Google Analytics does). */
export function urlKeyFromParts(host: string, path: string) {
  return urlKey(`https://${host}${path.startsWith("/") ? path : `/${path}`}`);
}

export type ArticleTarget = { id: string; urlKey: string; host: string; pathKey: string };

export function articleTarget(article: { id: string; url_key: string }): ArticleTarget {
  const slash = article.url_key.indexOf("/");
  return {
    id: article.id,
    urlKey: article.url_key,
    host: slash === -1 ? article.url_key : article.url_key.slice(0, slash),
    pathKey: slash === -1 ? "/" : article.url_key.slice(slash),
  };
}
