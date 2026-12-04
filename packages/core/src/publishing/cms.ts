/**
 * WordPress and Webflow: the piece arrives as a draft in the site's own
 * editor, never published. Credentials come from the workspace's .env (or
 * from whoever runs the kit) and are only ever sent to the site (or
 * Webflow's API) they belong to.
 */

export class CmsError extends Error {}

type Page = { title: string; description: string; slug: string; html: string };
const slugPart = (slug: string) => (slug.split("/").filter(Boolean).pop() || "page").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 200);

async function json(response: Response) {
  const text = await response.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { message: text.slice(0, 200) };
  }
}

/* ---------- WordPress ---------- */

export type WordPressPublish = { id: number; status: string; link: string | null; editUrl: string; updated: boolean };

/**
 * A draft post through the WordPress REST API, signed in with an
 * application password (Users → Profile → Application Passwords). Sending
 * the same piece again updates its draft instead of making another.
 */
export async function publishToWordPress(params: { siteUrl: string; user: string; password: string; page: Page; existingId?: number | null; fetcher?: typeof fetch }): Promise<WordPressPublish> {
  const fetcher = params.fetcher ?? fetch;
  const site = params.siteUrl.replace(/\/+$/, "");
  const auth = `Basic ${Buffer.from(`${params.user}:${params.password.replace(/\s+/g, "")}`).toString("base64")}`;
  const route = `/wp/v2/posts${params.existingId ? `/${params.existingId}` : ""}`;
  const body = JSON.stringify({ title: params.page.title, content: params.page.html, excerpt: params.page.description, slug: slugPart(params.page.slug), status: "draft" });
  const send = (url: string) => fetcher(url, { method: "POST", headers: { Authorization: auth, "Content-Type": "application/json", Accept: "application/json" }, body });
  // Pretty permalinks serve /wp-json/; plain ones only ?rest_route= (and answer /wp-json/ with a 404 or the home page).
  let response = await send(`${site}/wp-json${route}`);
  if (response.status === 404 || !/json/i.test(response.headers.get("content-type") ?? "")) {
    response = await send(`${site}/?rest_route=${encodeURIComponent(route).replace(/%2F/g, "/")}`);
  }
  const data = await json(response);
  if (response.status === 401 || response.status === 403) {
    throw new CmsError(`WordPress refused the user or application password (${response.status}: ${String(data.message ?? "")}). Check the user and application password (WORDPRESS_USER and WORDPRESS_APP_PASSWORD in .env, or the site's connection), and that the user can write posts.`);
  }
  if (!response.ok || typeof data.id !== "number") throw new CmsError(`WordPress answered ${response.status}: ${String(data.message ?? "no post was made")}`);
  return {
    id: data.id,
    status: String(data.status ?? "draft"),
    link: typeof data.link === "string" ? data.link : null,
    editUrl: `${site}/wp-admin/post.php?post=${data.id}&action=edit`,
    updated: Boolean(params.existingId),
  };
}

/* ---------- Webflow ---------- */

export type WebflowPublish = { itemId: string; collectionId: string; collection: string; fields: { body: string; summary: string | null }; updated: boolean };

type Field = { id?: string; slug: string; displayName?: string; type: string; isRequired?: boolean };

/**
 * A draft item in a Webflow CMS collection through the Data API (v2),
 * with a site API token that can write to the CMS. The collection is the
 * one named in answerkit.yaml, or the site's blog collection.
 */
export async function publishToWebflow(params: { token: string; collectionId?: string | null; page: Page; existingItemId?: string | null; fetcher?: typeof fetch }): Promise<WebflowPublish> {
  const fetcher = params.fetcher ?? fetch;
  const api = async (path: string, init: RequestInit = {}) => {
    const response = await fetcher(`https://api.webflow.com/v2${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${params.token}`, Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}) },
    });
    const data = await json(response);
    if (response.status === 401 || response.status === 403) {
      throw new CmsError(`Webflow refused the token (${response.status}: ${String(data.message ?? "")}). Check the token (WEBFLOW_API_TOKEN in .env, or the site's connection), and that it can read and write the CMS.`);
    }
    if (!response.ok) throw new CmsError(`Webflow answered ${response.status} for ${path}: ${String(data.message ?? "")}`);
    return data;
  };

  let collectionId = params.collectionId ?? null;
  if (!collectionId) {
    let sites: { id: string; displayName?: string }[];
    try {
      sites = ((await api("/sites")).sites ?? []) as { id: string; displayName?: string }[];
    } catch (error) {
      if (error instanceof CmsError && /sites:read/.test(error.message)) {
        throw new CmsError(
          "The Webflow token can't list the site's collections (it lacks \"Sites: read\"). Use a site API token (the site's settings: Apps & integrations → API access → Generate API token) with Sites: read and CMS: read and write; a workspace token doesn't reach the CMS. Or set publish.webflow.collection_id in answerkit.yaml.",
        );
      }
      throw error;
    }
    const found: { id: string; name: string; site: string }[] = [];
    for (const site of sites) {
      for (const collection of ((await api(`/sites/${site.id}/collections`)).collections ?? []) as { id: string; displayName?: string; slug?: string }[]) {
        found.push({ id: collection.id, name: collection.displayName ?? collection.slug ?? collection.id, site: site.displayName ?? site.id });
      }
    }
    const blog = found.filter((collection) => /blog|post|article|guide|news|insight/i.test(collection.name));
    if (blog.length !== 1) {
      throw new CmsError(
        found.length
          ? `Say which collection gets the draft: set publish.webflow.collection_id in answerkit.yaml to one of ${found.map((collection) => `${collection.id} (${collection.name}, ${collection.site})`).join("; ")}.`
          : "The token's site has no CMS collections. Create a blog collection in Webflow first.",
      );
    }
    collectionId = blog[0].id;
  }

  const collection = await api(`/collections/${collectionId}`);
  const fields = (collection.fields ?? []) as Field[];
  const rich = fields.filter((field) => field.type === "RichText");
  const body = rich.find((field) => /body|content|post|article/i.test(`${field.slug} ${field.displayName ?? ""}`)) ?? rich[0];
  if (!body) throw new CmsError(`The collection ${String(collection.displayName ?? collectionId)} has no rich text field to put the page in.`);
  const summary = fields.find((field) => field.type === "PlainText" && field.slug !== "name" && field.slug !== "slug" && /summary|excerpt|description|intro/i.test(`${field.slug} ${field.displayName ?? ""}`)) ?? null;
  const filled = new Set(["name", "slug", body.slug, summary?.slug].filter(Boolean));
  const missing = fields.filter((field) => field.isRequired && !filled.has(field.slug));
  if (missing.length) {
    throw new CmsError(`The collection requires ${missing.map((field) => field.displayName ?? field.slug).join(", ")}, which Answerkit doesn't fill. Make them optional, or add the draft by hand from the .docx.`);
  }

  const fieldData: Record<string, string> = { name: params.page.title, slug: slugPart(params.page.slug), [body.slug]: params.page.html };
  if (summary && params.page.description) fieldData[summary.slug] = params.page.description;
  const payload = JSON.stringify({ isArchived: false, isDraft: true, fieldData });
  const item = params.existingItemId
    ? await api(`/collections/${collectionId}/items/${params.existingItemId}`, { method: "PATCH", body: payload })
    : await api(`/collections/${collectionId}/items`, { method: "POST", body: payload });
  if (typeof item.id !== "string") throw new CmsError("Webflow didn't return the new item.");
  return { itemId: item.id, collectionId, collection: String(collection.displayName ?? collectionId), fields: { body: body.slug, summary: summary?.slug ?? null }, updated: Boolean(params.existingItemId) };
}
