import { figureHtml } from "../images/images.ts";

/**
 * WordPress and Webflow: the piece arrives as a draft in the site's own
 * editor, never published. Credentials come from the workspace's .env (or
 * from whoever runs the kit) and are only ever sent to the site (or
 * Webflow's API) they belong to.
 *
 * Its cover and charts go too, as PNG copies made when it's sent: into
 * WordPress's media library (the cover as the post's featured image) or
 * Webflow's site assets (the cover in the collection's main image field),
 * each with its alt text, and each chart after the table it draws. What
 * reached the site is kept in publish.json, so sending again reuses an
 * unchanged image instead of uploading it twice.
 */

export class CmsError extends Error {}

/** A PNG copy to upload, with what it shows. */
export type CmsImage = {
  file: string;
  kind: "cover" | "chart";
  alt: string;
  width: number;
  height: number;
  table?: number;
  /** sha256 of the SVG and alt text it was made from. */
  source: string;
  png: Buffer;
  md5: string;
  /** Its file name on the site, such as bookkeeping-cost-cover.png. */
  fileName: string;
};
/** An image that reached the site, as publish.json keeps it. */
export type SentImage = { file: string; kind: "cover" | "chart"; source: string; id: number | string; url: string };
/** An image on the site, ready to place in the page. */
export type PlacedImage = SentImage & { alt: string; width: number; height: number; table?: number };

/** The page's HTML, or a function that makes it once the images are on the site (to place them). */
type PageHtml = string | ((placed: PlacedImage[]) => string);
type Page = { title: string; description: string; slug: string; html: PageHtml };
const slugPart = (slug: string) => (slug.split("/").filter(Boolean).pop() || "page").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 200);
const pageHtml = (html: PageHtml, placed: PlacedImage[]) => (typeof html === "function" ? html(placed) : html);
const placedFrom = (image: CmsImage, id: number | string, url: string): PlacedImage => ({ file: image.file, kind: image.kind, source: image.source, id, url, alt: image.alt, width: image.width, height: image.height, ...(image.table !== undefined ? { table: image.table } : {}) });
const sentOf = (placed: PlacedImage[]): SentImage[] => placed.map(({ file, kind, source, id, url }) => ({ file, kind, source, id, url }));

async function json(response: Response) {
  const text = await response.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { message: text.slice(0, 200) };
  }
}

/* ---------- WordPress ---------- */

/**
 * Calls the WordPress REST API, signed in with an application password.
 * Pretty permalinks serve /wp-json/; plain ones only ?rest_route= (and
 * answer /wp-json/ with a 404 or the home page), so a route that isn't
 * there is tried the plain way once, and from then on.
 */
export function wordPressCaller(siteUrl: string, user: string, password: string, fetcher: typeof fetch = fetch) {
  const site = siteUrl.replace(/\/+$/, "");
  const auth = `Basic ${Buffer.from(`${user}:${password.replace(/\s+/g, "")}`).toString("base64")}`;
  let plain = false;
  return async (route: string, init: RequestInit = {}, query = "") => {
    const headers = { Authorization: auth, Accept: "application/json", ...(init.headers as Record<string, string> | undefined) };
    if (!plain) {
      const response = await fetcher(`${site}/wp-json${route}${query ? `?${query}` : ""}`, { ...init, headers });
      const isJson = /json/i.test(response.headers.get("content-type") ?? "");
      const noRoute = response.status === 404 && (!isJson || /rest_no_route/.test(await response.clone().text()));
      if (isJson && !noRoute) return response;
      plain = true;
    }
    return fetcher(`${site}/?rest_route=${encodeURIComponent(route).replace(/%2F/g, "/")}${query ? `&${query}` : ""}`, { ...init, headers });
  };
}

export type WordPressPublish = {
  id: number;
  status: string;
  link: string | null;
  editUrl: string;
  updated: boolean;
  /** With images only: what reached the media library, and what didn't. */
  images?: SentImage[];
  imageNotes?: string[];
};

/** A chart in a WordPress post: the block editor's image markup, so WordPress adds its own sizes. */
export const wordPressFigure = (image: PlacedImage) => figureHtml(image, image.url, { figureClass: "wp-block-image size-full", imgClass: `wp-image-${image.id}` });

/** Puts PNG copies in the media library, each with its alt text; one already there, unchanged, is used again. */
export async function uploadToWordPress(call: ReturnType<typeof wordPressCaller>, user: string, images: CmsImage[], previous: SentImage[] = []) {
  const placed: PlacedImage[] = [];
  const notes: string[] = [];
  for (const image of images) {
    const before = previous.find((sent) => sent.file === image.file && sent.source === image.source);
    if (before && typeof before.id === "number") {
      const found = await call(`/wp/v2/media/${before.id}`);
      const data = await json(found);
      if (found.ok && data.id === before.id) {
        placed.push(placedFrom(image, before.id, typeof data.source_url === "string" ? data.source_url : before.url));
        continue;
      }
    }
    const uploaded = await call("/wp/v2/media", {
      method: "POST",
      headers: { "Content-Type": "image/png", "Content-Disposition": `attachment; filename="${image.fileName}"` },
      body: new Uint8Array(image.png),
    });
    const data = await json(uploaded);
    if (uploaded.status === 401 || uploaded.status === 403) {
      notes.push(`WordPress didn't let ${user} upload images (${uploaded.status}: ${String(data.message ?? "")}), so the draft went without them. Uploading needs an author, editor or administrator.`);
      break;
    }
    if (!uploaded.ok || typeof data.id !== "number" || typeof data.source_url !== "string") {
      notes.push(`${image.kind === "cover" ? "The cover" : image.file} didn't upload (WordPress answered ${uploaded.status}: ${String(data.message ?? "no media item was made")}).`);
      continue;
    }
    const alt = await call(`/wp/v2/media/${data.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ alt_text: image.alt }) });
    if (!alt.ok) notes.push(`${image.file}'s alt text wasn't saved (WordPress answered ${alt.status}); add it in the media library.`);
    placed.push(placedFrom(image, data.id, data.source_url));
  }
  return { placed, notes };
}

/**
 * A draft post through the WordPress REST API, signed in with an
 * application password (Users → Profile → Application Passwords). Sending
 * the same piece again updates its draft instead of making another.
 */
export async function publishToWordPress(params: {
  siteUrl: string;
  user: string;
  password: string;
  page: Page;
  existingId?: number | null;
  /** PNG copies to send with it: the cover becomes the featured image. */
  images?: CmsImage[];
  /** What reached the media library last time (publish.json). */
  previous?: SentImage[];
  fetcher?: typeof fetch;
}): Promise<WordPressPublish> {
  const site = params.siteUrl.replace(/\/+$/, "");
  const call = wordPressCaller(params.siteUrl, params.user, params.password, params.fetcher ?? fetch);

  const { placed, notes } = await uploadToWordPress(call, params.user, params.images ?? [], params.previous);
  const cover = placed.find((image) => image.kind === "cover");
  const route = `/wp/v2/posts${params.existingId ? `/${params.existingId}` : ""}`;
  const body = JSON.stringify({
    title: params.page.title,
    content: pageHtml(params.page.html, placed),
    excerpt: params.page.description,
    slug: slugPart(params.page.slug),
    status: "draft",
    ...(cover ? { featured_media: cover.id } : {}),
  });
  const response = await call(route, { method: "POST", headers: { "Content-Type": "application/json" }, body });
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
    ...(params.images?.length ? { images: sentOf(placed), imageNotes: notes } : {}),
  };
}

/**
 * Removes a post from WordPress for good (past the bin): a test draft, once
 * it has shown the connection works. One already gone is no error.
 */
export async function removeFromWordPress(params: { siteUrl: string; user: string; password: string; id: number; fetcher?: typeof fetch }): Promise<{ removed: boolean }> {
  const call = wordPressCaller(params.siteUrl, params.user, params.password, params.fetcher ?? fetch);
  const response = await call(`/wp/v2/posts/${params.id}`, { method: "DELETE" }, "force=true");
  const data = await json(response);
  if (response.status === 404 || response.status === 410) return { removed: false };
  if (response.status === 401 || response.status === 403) throw new CmsError(`WordPress didn't let ${params.user} delete the post (${response.status}: ${String(data.message ?? "")}). Delete it by hand: it's a draft, so nobody saw it.`);
  if (!response.ok) throw new CmsError(`WordPress answered ${response.status} when the post was deleted: ${String(data.message ?? "")}`);
  return { removed: true };
}

/* ---------- Webflow ---------- */

export type WebflowPublish = {
  itemId: string;
  collectionId: string;
  collection: string;
  fields: { body: string; summary: string | null };
  updated: boolean;
  /** With images only: the site the assets went to, the image fields the cover went in, what reached the site and what didn't. */
  siteId?: string | null;
  imageFields?: string[];
  images?: SentImage[];
  imageNotes?: string[];
};

export type Field = { id?: string; slug: string; displayName?: string; type: string; isRequired?: boolean };

/** Removes an item from a Webflow collection (a test draft, once it has shown the connection works). One already gone is no error. */
export async function removeFromWebflow(params: { token: string; collectionId: string; itemId: string; fetcher?: typeof fetch }): Promise<{ removed: boolean }> {
  const response = await (params.fetcher ?? fetch)(`https://api.webflow.com/v2/collections/${encodeURIComponent(params.collectionId)}/items/${encodeURIComponent(params.itemId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${params.token}`, Accept: "application/json" },
  });
  if (response.status === 404) return { removed: false };
  const data = await json(response);
  if (response.status === 401 || response.status === 403) throw new CmsError(`Webflow didn't let the token delete the item (${response.status}: ${String(data.message ?? "")}). Delete it in the CMS by hand: it's a draft, so nobody saw it.`);
  if (!response.ok) throw new CmsError(`Webflow answered ${response.status} when the item was deleted: ${String(data.message ?? "")}`);
  return { removed: true };
}

/** A chart in a Webflow rich text field: the markup Webflow's own editor uses for an image. */
export const webflowFigure = (image: PlacedImage) => figureHtml(image, image.url, { figureClass: "w-richtext-figure-type-image w-richtext-align-fullwidth", wrap: true });

const fieldName = (field: Field) => `${field.slug} ${field.displayName ?? ""}`;

/** The fields a page's text goes in: its rich text body, its summary, and the title and description for search engines when the collection keeps them apart. */
export function textFieldsOf(fields: Field[]) {
  const rich = fields.filter((field) => field.type === "RichText");
  const plain = fields.filter((field) => field.type === "PlainText" && field.slug !== "name" && field.slug !== "slug");
  const search = (field: Field) => /\b(seo|meta|search)\b/i.test(fieldName(field).replace(/[-_]/g, " "));
  return {
    body: rich.find((field) => /body|content|post|article/i.test(fieldName(field))) ?? rich[0],
    summary: plain.find((field) => /summary|excerpt|description|intro/i.test(fieldName(field))) ?? null,
    searchTitle: plain.find((field) => search(field) && /title/i.test(fieldName(field))) ?? null,
    searchDescription: plain.find((field) => search(field) && /desc/i.test(fieldName(field))) ?? null,
  };
}

/**
 * The collection's image fields that take the cover: the one named, or the
 * main one (main, cover, hero, featured, header or banner in its name, or
 * the only image field), plus any thumbnail or card image, so lists show it too.
 */
export function coverFields(fields: Field[], named?: string | null): Field[] {
  const images = fields.filter((field) => field.type === "Image");
  if (named) {
    const field = images.find((item) => item.slug === named || item.displayName === named || item.id === named);
    if (!field) {
      throw new CmsError(
        `The collection has no image field called "${named}"${images.length ? `; its image fields are ${images.map((item) => item.displayName ?? item.slug).join(", ")}` : ""}. Change publish.webflow.image_field in answerkit.yaml (or the site's connection).`,
      );
    }
    return [field];
  }
  const thumbnail = (field: Field) => /thumb|card|preview|listing|teaser/i.test(fieldName(field));
  const main = images.find((field) => /main|cover|hero|featured|header|banner/i.test(fieldName(field)) && !thumbnail(field)) ?? (images.length === 1 ? images[0] : images.find((field) => !thumbnail(field)));
  if (!main) return [];
  return [main, ...images.filter((field) => field !== main && thumbnail(field))];
}

/** Calls Webflow's Data API: `request` gives the answer whatever it is, `api` throws in plain words when it isn't a success. */
export function webflowCaller(token: string, fetcher: typeof fetch = fetch) {
  const request = async (path: string, init: RequestInit = {}) => {
    const response = await fetcher(`https://api.webflow.com/v2${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}) },
    });
    return { response, data: await json(response) };
  };
  const api = async (path: string, init: RequestInit = {}) => {
    const { response, data } = await request(path, init);
    if (response.status === 401 || response.status === 403) {
      throw new CmsError(`Webflow refused the token (${response.status}: ${String(data.message ?? "")}). Check the token (WEBFLOW_API_TOKEN in .env, or the site's connection), and that it can read and write the CMS.`);
    }
    if (!response.ok) throw new CmsError(`Webflow answered ${response.status} for ${path}: ${String(data.message ?? "")}`);
    return data;
  };
  return { request, api };
}

/** Puts PNG copies among the site's assets, each with its alt text; one already there, unchanged, is used again. */
export async function uploadToWebflow(params: { request: ReturnType<typeof webflowCaller>["request"]; upload: typeof fetch; siteId: string | null; collectionId: string; images: CmsImage[]; previous?: SentImage[] }) {
  const { request, upload, images, collectionId } = params;
  let siteId = params.siteId;
  const notes: string[] = [];
  // The images, as site assets: metadata with the file's MD5 first, then the file to the address Webflow returns.
  const placed: PlacedImage[] = [];
  if (images.length && !siteId) {
    const { response, data } = await request("/sites");
    const sites = response.ok ? ((data.sites ?? []) as { id: string }[]) : [];
    if (sites.length === 1) siteId = sites[0].id;
    else {
      for (const site of sites) {
        const listed = await request(`/sites/${site.id}/collections`);
        if (((listed.data.collections ?? []) as { id: string }[]).some((item) => item.id === collectionId)) siteId = site.id;
      }
    }
    if (!siteId) notes.push(`Webflow didn't say which site the collection is on${response.ok ? "" : ` (the token can't list sites: ${response.status})`}, so the draft went without its images. Give the token Sites: read, or set publish.webflow.site_id.`);
  }
  for (const image of siteId ? images : []) {
    const before = params.previous?.find((sent) => sent.file === image.file && sent.source === image.source);
    if (before && typeof before.id === "string") {
      const found = await request(`/assets/${before.id}`);
      if (found.response.ok && found.data.id === before.id) {
        placed.push(placedFrom(image, before.id, typeof found.data.hostedUrl === "string" ? found.data.hostedUrl : before.url));
        continue;
      }
    }
    const made = await request(`/sites/${siteId}/assets`, { method: "POST", body: JSON.stringify({ fileName: image.fileName, fileHash: image.md5 }) });
    if (made.response.status === 401 || made.response.status === 403) {
      notes.push(`The Webflow token can't upload images (${made.response.status}: it needs Assets: read and write), so the draft went without them.`);
      break;
    }
    const details = made.data.uploadDetails;
    const uploadUrl = made.data.uploadUrl;
    const id = made.data.id;
    const hosted = typeof made.data.hostedUrl === "string" ? made.data.hostedUrl : typeof made.data.assetUrl === "string" ? made.data.assetUrl : null;
    if (!made.response.ok || typeof id !== "string" || typeof uploadUrl !== "string" || !details || typeof details !== "object" || !hosted) {
      notes.push(`${image.kind === "cover" ? "The cover" : image.file} didn't upload (Webflow answered ${made.response.status}: ${String(made.data.message ?? "no upload address")}).`);
      continue;
    }
    if (!/^https:\/\//i.test(uploadUrl)) {
      notes.push(`${image.file} didn't upload: Webflow's upload address isn't https.`);
      continue;
    }
    // Amazon S3's form upload: every field Webflow gave, then the file, last. The token never goes there.
    const form = new FormData();
    for (const [key, value] of Object.entries(details as Record<string, unknown>)) form.append(key, String(value));
    form.append("file", new Blob([new Uint8Array(image.png)], { type: "image/png" }), image.fileName);
    let stored: Response;
    try {
      stored = await upload(uploadUrl, { method: "POST", body: form });
    } catch (error) {
      notes.push(`${image.file} didn't upload (${(error as Error).message}).`);
      continue;
    }
    if (!stored.ok) {
      notes.push(`${image.file} didn't upload (the upload address answered ${stored.status}).`);
      continue;
    }
    const alt = await request(`/assets/${id}`, { method: "PATCH", body: JSON.stringify({ altText: image.alt }) });
    if (!alt.response.ok) notes.push(`${image.file}'s alt text wasn't saved (Webflow answered ${alt.response.status}); add it in the Assets panel.`);
    placed.push(placedFrom(image, id, hosted));
  }
  return { placed, notes, siteId };
}

/**
 * A draft item in a Webflow CMS collection through the Data API (v2),
 * with a site API token that can write to the CMS (and, for images, read
 * the site and write its assets). The collection is the one named in
 * answerkit.yaml, or the site's blog collection.
 */
export async function publishToWebflow(params: {
  token: string;
  collectionId?: string | null;
  /** The site the collection belongs to, for its assets; found from the token when left out. */
  siteId?: string | null;
  /** The image field that takes the cover; found when left out. */
  imageField?: string | null;
  page: Page;
  existingItemId?: string | null;
  images?: CmsImage[];
  previous?: SentImage[];
  fetcher?: typeof fetch;
  /** For the upload to the address Webflow gives for each asset (Amazon S3), used exactly as given. Default: `fetcher`. */
  uploadFetcher?: typeof fetch;
}): Promise<WebflowPublish> {
  const fetcher = params.fetcher ?? fetch;
  const { request, api } = webflowCaller(params.token, fetcher);
  const listSites = async () => {
    try {
      return ((await api("/sites")).sites ?? []) as { id: string; displayName?: string }[];
    } catch (error) {
      if (error instanceof CmsError && /sites:read/.test(error.message)) {
        throw new CmsError(
          "The Webflow token can't list the site's collections (it lacks \"Sites: read\"). Use a site API token (the site's settings: Apps & integrations → API access → Generate API token) with Sites: read and CMS: read and write; a workspace token doesn't reach the CMS. Or set publish.webflow.collection_id in answerkit.yaml.",
        );
      }
      throw error;
    }
  };

  let collectionId = params.collectionId ?? null;
  let siteId = params.siteId ?? null;
  if (!collectionId) {
    const found: { id: string; name: string; site: string; siteId: string }[] = [];
    for (const site of await listSites()) {
      for (const collection of ((await api(`/sites/${site.id}/collections`)).collections ?? []) as { id: string; displayName?: string; slug?: string }[]) {
        found.push({ id: collection.id, name: collection.displayName ?? collection.slug ?? collection.id, site: site.displayName ?? site.id, siteId: site.id });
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
    siteId ??= blog[0].siteId;
  }

  const collection = await api(`/collections/${collectionId}`);
  const fields = (collection.fields ?? []) as Field[];
  const { body, summary } = textFieldsOf(fields);
  if (!body) throw new CmsError(`The collection ${String(collection.displayName ?? collectionId)} has no rich text field to put the page in.`);
  const coverGoesIn = params.images?.some((image) => image.kind === "cover") ? coverFields(fields, params.imageField) : [];
  const notes: string[] = [];
  // A collection without an image field has nowhere to show a cover: it isn't uploaded.
  const images = (params.images ?? []).filter((image) => image.kind !== "cover" || coverGoesIn.length);
  if (images.length < (params.images ?? []).length) notes.push(`The ${String(collection.displayName ?? "")} collection has no image field, so the cover wasn't sent. Add one (a "Main image") in Webflow to carry it.`);
  const required = (filled: Set<string>) => fields.filter((field) => field.isRequired && !filled.has(field.slug));
  const textFields = ["name", "slug", body.slug, summary?.slug].filter((slug): slug is string => Boolean(slug));
  const missing = required(new Set([...textFields, ...coverGoesIn.map((field) => field.slug)]));
  if (missing.length) {
    throw new CmsError(`The collection requires ${missing.map((field) => field.displayName ?? field.slug).join(", ")}, which Answerkit doesn't fill. Make them optional, or add the draft by hand from the .docx.`);
  }

  const uploaded = await uploadToWebflow({ request, upload: params.uploadFetcher ?? fetcher, siteId, collectionId, images, previous: params.previous });
  const { placed } = uploaded;
  siteId = uploaded.siteId;
  notes.push(...uploaded.notes);

  const cover = placed.find((image) => image.kind === "cover");
  const imageFields = cover ? coverGoesIn : [];
  const unfilled = required(new Set([...textFields, ...imageFields.map((field) => field.slug)]));
  if (unfilled.length) throw new CmsError(`The collection requires ${unfilled.map((field) => field.displayName ?? field.slug).join(", ")}, and the cover didn't reach Webflow: ${notes.join(" ")}`);
  const fieldData: Record<string, unknown> = { name: params.page.title, slug: slugPart(params.page.slug), [body.slug]: pageHtml(params.page.html, placed) };
  if (summary && params.page.description) fieldData[summary.slug] = params.page.description;
  for (const field of imageFields) fieldData[field.slug] = { fileId: cover!.id, url: cover!.url, alt: cover!.alt };
  const payload = JSON.stringify({ isArchived: false, isDraft: true, fieldData });
  const item = params.existingItemId
    ? await api(`/collections/${collectionId}/items/${params.existingItemId}`, { method: "PATCH", body: payload })
    : await api(`/collections/${collectionId}/items`, { method: "POST", body: payload });
  if (typeof item.id !== "string") throw new CmsError("Webflow didn't return the new item.");
  return {
    itemId: item.id,
    collectionId,
    collection: String(collection.displayName ?? collectionId),
    fields: { body: body.slug, summary: summary?.slug ?? null },
    updated: Boolean(params.existingItemId),
    ...(params.images?.length ? { siteId, imageFields: imageFields.map((field) => field.slug), images: sentOf(placed), imageNotes: notes } : {}),
  };
}
