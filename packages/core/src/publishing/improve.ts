import fs from "node:fs";
import path from "node:path";
import { matchKey } from "../audit/order.ts";
import { headerTitle } from "../fixes/fixes.ts";
import { markdownHeader, pageFile, setHead, setHeader } from "../fixes/site-files.ts";
import { chartsInMarkdown, imageMarkdown, type OutgoingImage } from "../images/images.ts";
import type { Piece } from "../planning/plan.ts";
import type { Workspace } from "../workspace/load.ts";
import { parseDraft, sentences, type DraftMeta } from "../writing/draft.ts";
import { improvementInfo, pageBefore, type Improvement } from "../writing/improve.ts";
import { pieceDir } from "../writing/pieces.ts";
import { CmsError, textFieldsOf, uploadToWebflow, uploadToWordPress, webflowCaller, webflowFigure, wordPressCaller, wordPressFigure, type CmsImage, type Field, type PlacedImage, type SentImage } from "./cms.ts";
import { draftDocx } from "./docx.ts";
import { wordsOf } from "./live.ts";
import { escapeHtml, inlineHtml, markdownToHtml } from "./markdown.ts";
import { loadPublish, PublishBlocked, PublishError, staticFiles, type PublishOptions, type Target } from "./publish.ts";
import { repoSnapshot, repoTokens, ROLE_KEYS, sendChangesToRepo } from "./repo.ts";
import { staticPagePath } from "./static.ts";

/* ---------------------------------------------------------------
   Sending an approved improvement: a change to a page that's live, and
   that stays live as it is until the owner applies the change.

     repo       a pull request that changes the page's own file
     wordpress  an autosave of the post: the post stays published, and
                its editor offers the newer version (WordPress keeps one
                per user; POST /wp/v2/posts/<id>/autosaves)
     webflow    the collection item's staged version (isDraft: true on
                an item that's live leaves the live one as it is)
     document   the new text with the steps, for anything else

   What can't be changed for sure goes as a document with the reason:
   a page made with a page builder, one with a form or a video in its
   text, one whose post or file isn't found. Nothing is guessed, and no
   page is ever unpublished: after WordPress and Webflow are sent a
   change, the page is asked for again to see that it's still live.

   With `publish: improvements_live: true` an approved change goes live
   at once in WordPress and Webflow; a repository still gets a pull
   request.

     content/<piece>/site-before.json   what the site held, so the
                                        version before can go back exactly
   --------------------------------------------------------------- */

export const SITE_BEFORE = "site-before.json";

type SiteBefore = {
  wordpress?: { title: string; content: string; excerpt: string };
  webflow?: { fieldData: Record<string, unknown> };
  repo?: { files: { path: string; text: string }[] };
};

/** A change the site can't be given safely: it goes as a document, with this reason. */
class ByHand extends Error {}

export type SendImprovement = {
  workspace: string;
  piece: Piece;
  info: Improvement;
  target: Target;
  loaded: Workspace;
  draft: { meta: DraftMeta; body: string };
  /** The cover and charts of a page the kit made, drawn from the new text. */
  images: OutgoingImage[];
  cmsImages: CmsImage[];
  options: PublishOptions;
  now: Date;
};

const loadBefore = (workspace: string, id: string): SiteBefore => {
  try {
    return JSON.parse(fs.readFileSync(path.join(pieceDir(workspace, id), SITE_BEFORE), "utf8")) as SiteBefore;
  } catch {
    return {};
  }
};
const keepBefore = (workspace: string, id: string, value: SiteBefore) =>
  fs.writeFileSync(path.join(pieceDir(workspace, id), SITE_BEFORE), `${JSON.stringify({ ...loadBefore(workspace, id), ...value }, null, 2)}\n`);

/* ---------- Shared ---------- */

/** Elements a new text can carry; any other in the page's text (a form, a video, a builder's blocks) would be lost. */
const CARRIED = new Set("p h1 h2 h3 h4 h5 h6 ul ol li a strong b em i u s del ins mark small sub sup code pre blockquote br hr img figure figcaption picture source table thead tbody tfoot tr th td caption colgroup col span time abbr cite".split(" "));
const uncarried = (html: string) => [...html.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<([a-z][\w:-]*)/gi)].map((match) => match[1].toLowerCase()).find((tag) => !CARRIED.has(tag)) ?? null;
const BUILDER = /data-elementor|elementor-|et_pb_|vc_row|wpb_|fl-builder|brxe-|bricks-|data-breakdance|oxy-/i;
const WP_BLOCKS = new Set("paragraph heading list list-item table image quote separator code preformatted freeform verse pullquote spacer more".split(" "));

/** Whether a text the site keeps is the page as it was read: most of a few sampled sentences are in it. */
export function holdsPage(stored: string, before: string) {
  const words = wordsOf(stored.replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " "));
  const lines = sentences(parseDraft(before).blocks)
    .filter((sentence) => sentence.block.kind !== "heading" && sentence.block.kind !== "table")
    .map((sentence) => wordsOf(sentence.text).trim().split(" "))
    .filter((found) => found.length >= 7)
    .map((found) => found.slice(0, 7).join(" "));
  const sampled = lines.filter((_, index) => index % Math.max(1, Math.floor(lines.length / 10)) === 0).slice(0, 10);
  return sampled.length > 0 && sampled.filter((line) => words.includes(` ${line} `)).length >= Math.ceil(sampled.length * 0.6);
}

const heading = (draft: { body: string; meta: DraftMeta }) => draft.body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? String(draft.meta.title ?? "");
const summaryOf = (draft: { body: string }) => {
  const { blocks } = parseDraft(draft.body);
  return blocks[blocks.findIndex((block) => block.kind === "heading" && block.level === 1) + 1]?.lines.join(" ").trim() ?? "";
};
const changedByHand = (info: Improvement) => {
  if (info.lost.length) throw new ByHand(`The page has ${info.lost.join(", ")} in its text, which a new text can't carry`);
};
/** The record of the page this one came from, where its post, item or file is kept. */
const sourceRecord = (params: SendImprovement) => (params.info.source ? loadPublish(params.workspace, params.info.source) : null);
const addressPart = (url: string) => {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "").replace(/\.html?$/i, "");
  } catch {
    return "";
  }
};

/* ---------- By hand: the text with its steps ---------- */

/** What the owner does to apply a change the site wasn't given. */
export function handSteps(info: Improvement): string[] {
  const open = `Open ${info.page} in your site's editor.`;
  const publish = "Save and publish the page. Its address stays the same, so nothing else changes.";
  if (info.kind === "title") return [open, "In the page's search settings (often called SEO title and meta description), replace the title and the description with the ones here.", publish];
  if (info.kind === "summary") return [open, "Paste the summary here right under the page's main heading, before its first paragraph.", publish];
  return [
    open,
    "Replace the page's text with the text here, and its search title and description with the ones at the top.",
    ...(info.lost.length ? [`Keep ${info.lost.join(", ")} where ${info.lost.length === 1 ? "it is" : "they are"}: the text here doesn't hold ${info.lost.length === 1 ? "it" : "them"}.`] : []),
    publish,
  ];
}

function asDocument(params: SendImprovement, reason: string | null) {
  const { workspace, piece, info, draft, now } = params;
  const steps = handSteps(info);
  const title = String(draft.meta.title ?? "");
  const lines = (items: string[]) => items.map((item, index) => `${index + 1}. ${item}`).join("\n");
  const body =
    info.kind === "title"
      ? `# ${heading(draft)}\n\n## What to do\n\n${lines(steps)}\n\n## The new title\n\n${title}\n\n## The new description\n\n${draft.meta.description ?? ""}\n`
      : info.kind === "summary"
        ? `# ${heading(draft)}\n\n## What to do\n\n${lines(steps)}\n\n## The summary\n\n${summaryOf(draft)}\n`
        : draft.body;
  const name = `${addressPart(info.page).replace(/[^\p{L}\p{N}-]+/gu, "-") || piece.id}.docx`;
  const pictures = info.kind === "title" || info.kind === "summary" ? [] : params.images.filter((image) => image.png).map((image) => ({ kind: image.kind, alt: image.alt, png: image.png!.png, width: image.png!.width, height: image.png!.height, ...(image.table !== undefined ? { table: image.table } : {}) }));
  const file = path.join(pieceDir(workspace, piece.id), name);
  fs.writeFileSync(file, draftDocx({ ...draft.meta, title }, body, { piece: piece.id, now, images: pictures }));
  return { way: "document", file: path.relative(workspace, file).split(path.sep).join("/"), steps, ...(reason ? { reason } : {}) };
}

/* ---------- WordPress ---------- */

type Post = { id: number; status: string; link: string; modified_gmt: string; title: { raw: string }; content: { raw: string; rendered?: string }; excerpt: { raw: string } };

async function toWordPress(params: SendImprovement) {
  const { workspace, piece, info, draft, options, loaded } = params;
  const given = options.credentials;
  const site = (options.wordpressUrl ?? loaded.settings.publish.wordpress?.url ?? "").replace(/\/+$/, "");
  const user = given ? given.wordpress?.user : process.env.WORDPRESS_USER;
  const password = given ? given.wordpress?.password : process.env.WORDPRESS_APP_PASSWORD;
  if (!site) throw new PublishError("Say which WordPress site: publish.wordpress.url in answerkit.yaml, or --url.");
  if (!user || !password) throw new PublishError("WordPress needs a user and an application password (WORDPRESS_USER and WORDPRESS_APP_PASSWORD in .env, or the site's connection).");
  const call = wordPressCaller(site, user, password, options.fetcher ?? fetch);
  const ask = async (route: string, init: RequestInit = {}, query = "") => {
    const response = await call(route, init, query);
    const data = (await response.json().catch(() => null)) as unknown;
    const message = (data as { message?: string } | null)?.message ?? "";
    if (response.status === 401) throw new CmsError(`WordPress refused the user or application password (401: ${message}).`);
    return { response, data, message };
  };

  // The post (or page) at the address: the one the kit made, else the one with the address's last part.
  let found: { type: "posts" | "pages"; post: Post } | null = null;
  const sent = sourceRecord(params)?.targets.wordpress as { id?: number; type?: string } | undefined;
  if (typeof sent?.id === "number") {
    const type = sent.type === "pages" ? "pages" : "posts";
    const { response, data } = await ask(`/wp/v2/${type}/${sent.id}`, {}, "context=edit");
    if (response.ok) found = { type, post: data as Post };
  }
  const slug = addressPart(info.page);
  if (!found && !slug) throw new ByHand("It's the site's home page, which WordPress makes from its theme");
  for (const type of ["posts", "pages"] as const) {
    if (found) break;
    const { response, data, message } = await ask(`/wp/v2/${type}`, {}, `slug=${encodeURIComponent(slug)}&context=edit&per_page=10`);
    if (response.status === 403) throw new CmsError(`WordPress doesn't let ${user} edit ${type} (403: ${message}). Changing live pages needs an editor or an administrator.`);
    const post = response.ok && Array.isArray(data) ? (data as Post[]).find((item) => matchKey(item.link) === matchKey(info.page)) : undefined;
    if (post) found = { type, post };
  }
  if (!found) throw new ByHand("No post or page in WordPress has this address");
  const { type, post } = found;
  const route = `/wp/v2/${type}/${post.id}`;
  if (post.status !== "publish") throw new PublishError(`The post isn't published in WordPress (it's "${post.status}"), so there's no live page to change.`);
  const raw = post.content.raw ?? "";

  const restored = info.kind === "back" && info.restores ? loadBefore(workspace, info.restores).wordpress : undefined;
  let title = post.title.raw;
  let content = raw;
  let excerpt = post.excerpt.raw ?? "";
  const notes: string[] = [];
  let placed: PlacedImage[] = [];
  if (restored) ({ title, content, excerpt } = restored);
  else if (info.kind === "title") {
    // The post's title is the page's: an SEO plugin that sets another keeps it where the API can't change it.
    const words = (text: string) => wordsOf(text).trim();
    if (info.seen.title && !words(info.seen.title).includes(words(post.title.raw))) throw new ByHand("The page's search title isn't the post's title: an SEO plugin sets it, and WordPress doesn't let that be changed from outside");
    title = headerTitle(info.seen.title, post.title.raw, String(draft.meta.title ?? ""), loaded.profile.name) ?? post.title.raw;
    excerpt = String(draft.meta.description ?? excerpt);
    notes.push("The description goes in the post's excerpt. If an SEO plugin writes the page's description, paste it there too.");
  } else {
    if (BUILDER.test(post.content.rendered ?? "") || BUILDER.test(raw)) throw new ByHand("The page is made with a page builder, which keeps its text in a form of its own");
    if (!holdsPage(raw, pageBefore(workspace, piece.id))) throw new ByHand("The post's text in WordPress isn't the text the page shows, so something else makes the page");
    if (info.kind === "summary") {
      const line = `<p>${inlineHtml(summaryOf(draft))}</p>`;
      content = `${raw.includes("<!-- wp:") ? `<!-- wp:paragraph -->\n${line}\n<!-- /wp:paragraph -->` : line}\n\n${raw}`;
    } else {
      changedByHand(info);
      const block = [...raw.matchAll(/<!--\s*wp:([a-z][\w/-]*)/g)].map((match) => match[1].replace(/^core\//, "")).find((name) => !WP_BLOCKS.has(name));
      if (block) throw new ByHand(`The post has a "${block}" block, which a new text would lose`);
      const shortcode = raw.replace(/<[^>]+>/g, " ").match(/\[\/?([a-z][\w-]*)(?:\s+[\w-]+=[^\]]*)?\/?\](?!\()/i);
      if (shortcode) throw new ByHand(`The post has a [${shortcode[1]}] shortcode, which a new text would lose`);
      const tag = uncarried(raw);
      if (tag) throw new ByHand(`The post's text has a <${tag}> in it, which a new text would lose`);
      const before = (sourceRecord(params)?.targets.wordpress as { images?: SentImage[] } | undefined)?.images;
      const uploaded = await uploadToWordPress(call, user, params.cmsImages.filter((image) => image.kind === "chart"), before ?? []);
      placed = uploaded.placed;
      notes.push(...uploaded.notes);
      title = heading(draft);
      content = withCharts(draft.body, placed, wordPressFigure);
      excerpt = String(draft.meta.description ?? excerpt);
    }
  }
  if (title === post.title.raw && content === raw && excerpt === post.excerpt.raw) throw new PublishError("The post already says this: there's nothing to send.");

  const live = (options.improvementsLive ?? loaded.settings.content.improvementsLive) === true;
  const body = JSON.stringify({ title, content, excerpt });
  const headers = { "Content-Type": "application/json" };
  const ours = new Set(previousIds(params, "wordpress", "autosave"));
  if (!live) {
    // An autosave is one per user: never written over someone's unsaved work.
    const { response, data } = await ask(`${route}/autosaves`, {}, "context=edit");
    const waiting = response.ok && Array.isArray(data) ? (data as { id: number; modified_gmt: string }[]).find((item) => item.modified_gmt > post.modified_gmt && !ours.has(item.id)) : undefined;
    if (waiting) throw new PublishBlocked(["the post has changes in WordPress that someone hasn't saved yet: save or discard them there, and this is sent after"]);
  }
  keepBefore(workspace, piece.id, { wordpress: { title: post.title.raw, content: raw, excerpt: post.excerpt.raw ?? "" } });
  const { response, data, message } = await ask(live ? route : `${route}/autosaves`, { method: "POST", headers, body });
  if (response.status === 403) throw new CmsError(`WordPress doesn't let ${user} change this page (403: ${message}). Changing live pages needs an editor or an administrator.`);
  const made = data as { id?: number } | null;
  if (!response.ok || typeof made?.id !== "number") throw new CmsError(`WordPress answered ${response.status}: ${message || "the change wasn't kept"}`);
  const after = await ask(route, {}, "context=edit&_fields=status,link");
  const status = (after.data as { status?: string } | null)?.status;
  if (after.response.ok && status !== "publish") throw new CmsError(`The post's status is now "${status}" in WordPress. Open it there and publish it again.`);
  return {
    way: live ? "live" : "waiting",
    site,
    id: post.id,
    type,
    status: "publish",
    link: post.link,
    editUrl: `${site}/wp-admin/post.php?post=${post.id}&action=edit`,
    ...(live ? {} : { autosave: made.id }),
    steps: live ? [] : ["Open the post in WordPress. It says there's an autosave more recent than the version you see: choose View the autosave.", "Compare the two, then Restore This Autosave.", "Update the post. Until then the page stays as it is."],
    notes,
    ...(placed.length ? { images: placed.map(({ file, kind, source, id, url }) => ({ file, kind, source, id, url })) } : {}),
  };
}

/** What earlier improvements of this page left waiting at a target, which this one may replace. */
function previousIds(params: SendImprovement, target: Target, key: string): number[] {
  const dir = path.join(params.workspace, "content");
  return fs.readdirSync(dir).flatMap((name) => {
    if (matchKey(improvementInfo(params.workspace, name)?.page ?? "") !== matchKey(params.info.page)) return [];
    const id = (loadPublish(params.workspace, name)?.targets[target] as Record<string, unknown> | undefined)?.[key];
    return typeof id === "number" ? [id] : [];
  });
}

/** The page's HTML without its main heading, each chart after the table it draws. */
const withCharts = (body: string, placed: PlacedImage[], figure: (image: PlacedImage) => string) =>
  markdownToHtml(body, {
    dropTitle: true,
    afterTable: (index) => {
      const chart = placed.find((image) => image.kind === "chart" && image.table === index);
      return chart ? figure(chart) : null;
    },
  }).html;

/* ---------- Webflow ---------- */

type Item = { id: string; isDraft?: boolean; isArchived?: boolean; lastPublished?: string | null; fieldData: Record<string, unknown> };

async function toWebflow(params: SendImprovement) {
  const { workspace, piece, info, draft, options, loaded } = params;
  const token = options.credentials ? options.credentials.webflow?.token : process.env.WEBFLOW_API_TOKEN;
  if (!token) throw new PublishError("Webflow needs a site API token that can read and write the CMS (WEBFLOW_API_TOKEN in .env, or the site's connection).");
  const fetcher = options.fetcher ?? fetch;
  const { request, api } = webflowCaller(token, fetcher);
  const settings = loaded.settings.publish.webflow;
  const sent = sourceRecord(params)?.targets.webflow as { itemId?: string; collectionId?: string; siteId?: string; images?: SentImage[] } | undefined;
  const slug = addressPart(info.page);
  if (!slug) throw new ByHand("It's the site's home page, which is made in Webflow's Designer");

  // The collection item at the address: the one the kit made, else the one with the address's last part.
  const named = options.webflowCollection ?? settings?.collectionId ?? null;
  const collections = [...new Set([sent?.collectionId, named].filter((id): id is string => Boolean(id)))];
  if (!collections.length) {
    const sites = await request("/sites");
    for (const site of ((sites.data.sites ?? []) as { id: string }[]).slice(0, 5)) {
      const listed = await request(`/sites/${site.id}/collections`);
      collections.push(...((listed.data.collections ?? []) as { id: string }[]).map((item) => item.id).slice(0, 20));
    }
  }
  let found: { collectionId: string; item: Item } | null = null;
  for (const collectionId of collections) {
    const data = sent?.itemId && sent.collectionId === collectionId ? { items: [(await request(`/collections/${collectionId}/items/${sent.itemId}`)).data] } : await api(`/collections/${collectionId}/items?slug=${encodeURIComponent(slug)}`);
    const item = ((data.items ?? []) as Item[]).find((one) => one?.fieldData?.slug === slug);
    if (item) {
      found = { collectionId, item };
      break;
    }
  }
  if (!found) throw new ByHand("No item in the site's CMS has this address: it may be a page made in Webflow's Designer");
  const { collectionId, item } = found;
  const live = await request(`/collections/${collectionId}/items/${item.id}/live`);
  if (live.response.status === 404) throw new PublishError("The item isn't published in Webflow, so there's no live page to change.");
  if (!live.response.ok) throw new CmsError(`Webflow answered ${live.response.status} about the live item: ${String(live.data.message ?? "")}`);
  const shown = (live.data as unknown as Item).fieldData;
  const collection = await api(`/collections/${collectionId}`);
  const fields = (collection.fields ?? []) as Field[];
  const { body, summary, searchTitle, searchDescription } = textFieldsOf(fields);
  if (!body) throw new ByHand("The collection has no rich text field, so the page's text is kept elsewhere");
  // Changes already staged there, by someone else: not written over.
  const ours = stagedByUs(params, item.id);
  const textOf = (value: unknown) => (typeof value === "string" ? value : "");
  if (textOf(item.fieldData[body.slug]) !== textOf(shown[body.slug]) || textOf(item.fieldData.name) !== textOf(shown.name)) {
    if (!ours.has(textOf(item.fieldData[body.slug]))) throw new PublishBlocked(["the item has changes in Webflow that aren't published yet: publish or undo them there, and this is sent after"]);
  }
  const raw = textOf(shown[body.slug]);
  const change: Record<string, unknown> = {};
  const notes: string[] = [];
  let placed: PlacedImage[] = [];
  const restored = info.kind === "back" && info.restores ? loadBefore(workspace, info.restores).webflow : undefined;
  if (restored) Object.assign(change, restored.fieldData);
  else if (info.kind === "title") {
    const title = String(draft.meta.title ?? "");
    const name = textOf(shown.name);
    if (searchTitle) change[searchTitle.slug] = title;
    else if (name && wordsOf(info.seen.title).includes(wordsOf(name).trim())) change.name = headerTitle(info.seen.title, name, title, loaded.profile.name) ?? name;
    else throw new ByHand("The page's search title is set in Webflow's Designer, not in the item");
    const description = searchDescription ?? summary;
    if (description) change[description.slug] = String(draft.meta.description ?? "");
    else notes.push("The collection has no field for a description: set it in the collection page's SEO settings.");
  } else {
    if (!holdsPage(raw, pageBefore(workspace, piece.id))) throw new ByHand("The item's text in Webflow isn't the text the page shows, so it's kept in other fields");
    if (info.kind === "summary") change[body.slug] = `<p>${inlineHtml(summaryOf(draft))}</p>${raw}`;
    else {
      changedByHand(info);
      const tag = uncarried(raw.replace(/<div>(?=\s*<img)|(?<=<img[^>]*>)\s*<\/div>/gi, ""));
      if (tag) throw new ByHand(`The item's text has a <${tag}> in it, which a new text would lose`);
      const uploaded = await uploadToWebflow({ request, upload: options.uploadFetcher ?? fetcher, siteId: options.webflowSite ?? settings?.siteId ?? sent?.siteId ?? null, collectionId, images: params.cmsImages.filter((image) => image.kind === "chart"), previous: sent?.images });
      placed = uploaded.placed;
      notes.push(...uploaded.notes);
      change.name = heading(draft);
      change[body.slug] = withCharts(draft.body, placed, webflowFigure);
      if (searchTitle) change[searchTitle.slug] = String(draft.meta.title ?? "");
      const description = String(draft.meta.description ?? "");
      if (searchDescription) change[searchDescription.slug] = description;
      if (summary && summary !== searchDescription) change[summary.slug] = description;
    }
  }
  if (Object.entries(change).every(([key, value]) => shown[key] === value)) throw new PublishError("The item already says this: there's nothing to send.");
  keepBefore(workspace, piece.id, { webflow: { fieldData: Object.fromEntries(Object.keys(change).map((key) => [key, shown[key] ?? ""])) } });
  const goLive = (options.improvementsLive ?? loaded.settings.content.improvementsLive) === true;
  // Every field is sent, from the live version: Webflow doesn't say what happens to one left out.
  await api(`/collections/${collectionId}/items/${item.id}`, { method: "PATCH", body: JSON.stringify({ isArchived: false, isDraft: !goLive, fieldData: { ...item.fieldData, ...shown, ...change, slug: shown.slug } }) });
  if (goLive) await api(`/collections/${collectionId}/items/publish`, { method: "POST", body: JSON.stringify({ itemIds: [item.id] }) });
  const after = await request(`/collections/${collectionId}/items/${item.id}/live`);
  if (after.response.status === 404) throw new CmsError("Webflow says the item isn't live any more. Open it in the CMS and publish it.");
  return {
    way: goLive ? "live" : "waiting",
    itemId: item.id,
    collectionId,
    collection: String(collection.displayName ?? collectionId),
    staged: textOf(change[body.slug] ?? shown[body.slug]),
    steps: goLive ? [] : ["Open the item in Webflow's CMS: it holds the new version, and the live page is still the old one.", "Read it there, then choose Publish for this item. Until then the page stays as it is."],
    notes,
    ...(placed.length ? { images: placed.map(({ file, kind, source, id, url }) => ({ file, kind, source, id, url })) } : {}),
  };
}

/** The bodies earlier improvements staged for an item. */
function stagedByUs(params: SendImprovement, itemId: string) {
  return new Set(
    fs.readdirSync(path.join(params.workspace, "content")).flatMap((name) => {
      const sent = loadPublish(params.workspace, name)?.targets.webflow as { itemId?: string; staged?: string } | undefined;
      return sent?.itemId === itemId && typeof sent.staged === "string" ? [sent.staged] : [];
    }),
  );
}

/* ---------- A repository ---------- */

const basename = (link: string) => decodeURIComponent(link.split(/[?#]/)[0].split("/").pop() ?? "").toLowerCase();
/** A picture's name without what a build adds to it: photo.Bx91kd.webp, photo-800x600.jpg → photo. */
const pictureName = (link: string) => basename(link).replace(/\.[a-z]+$/, "").replace(/[._-][a-z0-9_-]{6,12}$/i, (end) => (/\d/.test(end) ? "" : end)).replace(/-\d+x\d+$/, "");
const IMAGE = /!\[([^\]]*)\]\(\s*<?([^()\s>]+)>?(\s+"[^"]*")?\s*\)/g;

/** The new text's pictures under the names the page's own file gives them; null when one isn't there. */
function ownPictures(body: string, known: { alt: string; link: string }[]): string | null {
  let lost = false;
  const out = body.replace(IMAGE, (whole, alt: string, link: string, title = "") => {
    const match = known.find((item) => item.link === link) ?? known.find((item) => basename(item.link) === basename(link)) ?? known.find((item) => pictureName(item.link) === pictureName(link)) ?? known.find((item) => alt && item.alt === alt);
    if (!match) lost = true;
    return match ? `![${alt}](${match.link}${title})` : whole;
  });
  return lost ? null : out;
}

/** The new text in a Markdown post's file: its header's own keys changed, the rest of the file as it was. */
function inMarkdown(params: SendImprovement, file: string, text: string, images: { path: string; png: Buffer }[]) {
  const { info, draft, loaded } = params;
  const header = markdownHeader(text);
  if (!header) throw new ByHand("The page's file has no header Answerkit can change");
  const values: Record<string, string> = {};
  const title = typeof header.title === "string" ? header.title : "";
  const description = ROLE_KEYS.description.find((key) => typeof header[key] === "string") ?? "description";
  const end = text.indexOf("\n", text.indexOf("\n---", 3) + 1) + 1;
  const body = end > 0 ? text.slice(end) : "";
  let changed = body;
  if (info.kind === "title") {
    const value = headerTitle(info.seen.title, title, String(draft.meta.title ?? ""), loaded.profile.name);
    if (value) values.title = value;
    values[description] = String(draft.meta.description ?? "");
  } else if (info.kind === "summary") {
    const lines = body.split(/\r?\n/);
    let at = 0;
    while (at < lines.length && (!lines[at].trim() || /^(import|export)\s/.test(lines[at]) || /^#\s/.test(lines[at]))) at++;
    lines.splice(at, 0, summaryOf(draft), "");
    changed = lines.join(body.includes("\r\n") ? "\r\n" : "\n");
  } else {
    changedByHand(info);
    const plain = body.replace(/^(```|~~~)[\s\S]*?^\1/gm, "").replace(/`[^`\n]*`/g, "");
    const special = plain.match(/^\s*(?:import|export)\s.+$/m) ?? plain.match(/<(?!https?:|br\b|!--)\/?[A-Za-z][^>]*>/) ?? plain.match(/\{\{|\{%|^:::/m) ?? (/\.mdx$/i.test(file) ? plain.match(/\{/) : null);
    if (special) throw new ByHand(`The page's file uses more than plain Markdown (${special[0].trim().slice(0, 40)}), which a new text would lose`);
    const known = [...body.matchAll(IMAGE)].map((match) => ({ alt: match[1], link: match[2] }));
    const mapped = ownPictures(draft.body, known);
    if (mapped === null) throw new ByHand("A picture on the page isn't in its file, so the site adds it in a way of its own");
    // The kit's own charts go back after their tables, under the names they have.
    const charts = params.images.flatMap((image) => {
      if (image.kind !== "chart" || image.table === undefined || !image.png) return [];
      const at = known.find((item) => basename(item.link).endsWith(image.pngName));
      const place = images.find((item) => item.path.toLowerCase().endsWith(image.pngName.toLowerCase()));
      return at && place ? [{ table: image.table, markdown: imageMarkdown(image.alt, at.link) }] : [];
    });
    const withPictures = chartsInMarkdown(mapped, charts);
    let origin = "";
    try {
      origin = new URL(info.page).origin;
    } catch {}
    const links = /\]\(\//.test(body) && origin ? withPictures.split(`](${origin}/`).join("](/") : withPictures;
    const shownInBody = /^\s*#\s/m.test(body.split(/\r?\n/).find((line) => line.trim()) ?? "");
    changed = `\n${(shownInBody ? links.trimStart() : links.replace(/^\s*#\s+[^\n]*\n+/, "")).replace(/\s*$/, "")}\n`;
    if (/\.mdx$/i.test(file) && /[{<]/.test(changed.replace(/`[^`\n]*`/g, ""))) throw new ByHand("The page's file is MDX, where the new text's signs would be read as code");
    // A header's title is the page's heading on most sites; where the page shows another, it's the search title.
    const next = title && wordsOf(title) === wordsOf(info.seen.h1) ? heading(draft) : headerTitle(info.seen.title, title, String(draft.meta.title ?? ""), loaded.profile.name);
    if (next) values.title = next;
    values[description] = String(draft.meta.description ?? "");
  }
  const updated = setHeader(`${text.slice(0, end)}${changed}`, values);
  if (updated === null) throw new ByHand("The title or description in the page's file runs over several lines, which Answerkit doesn't change by itself");
  return updated;
}

/** The new text in a static page's own HTML: only its words change, never what's around them. */
function inHtml(params: SendImprovement, html: string) {
  const { info, draft } = params;
  const head = { title: String(draft.meta.title ?? ""), description: String(draft.meta.description ?? "") };
  if (info.kind === "title") {
    const out = setHead(html, head);
    if (!out) throw new ByHand("The page's file has no head to change");
    return out;
  }
  const headings = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
  if (headings.length !== 1) throw new ByHand("The page's file doesn't have one main heading to work from");
  const start = headings[0].index! + headings[0][0].length;
  if (info.kind === "summary") {
    const rest = html.slice(start);
    const close = rest.search(/<\/header>/i);
    const at = close >= 0 && !/<(header|p|h2)\b/i.test(rest.slice(0, close)) ? start + close + "</header>".length : start;
    return `${html.slice(0, at)}\n<p>${inlineHtml(summaryOf(draft))}</p>${html.slice(at)}`;
  }
  changedByHand(info);
  const box = ["article", "main"].map((tag) => [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, "gi"))]).find((list) => list.length === 1)?.[0];
  if (!box || box.index! > headings[0].index! || box.index! + box[0].length < start) throw new ByHand("The page's file doesn't mark where its text is (an article or main element)");
  const stop = box.index! + box[0].lastIndexOf("</");
  const inner = html.slice(start, stop);
  const tag = uncarried(inner);
  if (tag) throw new ByHand(`The page's text has a <${tag}> in it, which a new text would lose`);
  const known = [...inner.matchAll(/<img\b[^>]*>/gi)].map((match) => ({ alt: match[0].match(/\balt=["']([^"']*)/i)?.[1] ?? "", link: match[0].match(/\bsrc=["']([^"']+)/i)?.[1] ?? "" }));
  const mapped = ownPictures(draft.body, known);
  if (mapped === null) throw new ByHand("A picture on the page isn't in its file");
  const opening = headings[0][0].match(/^<h1\b[^>]*>/i)![0];
  const changed = `${html.slice(0, headings[0].index!)}${opening}${escapeHtml(heading(draft))}</h1>\n${markdownToHtml(mapped, { dropTitle: true }).html}\n${html.slice(stop)}`;
  const out = setHead(changed, head);
  if (!out) throw new ByHand("The page's file has no head to change");
  return out;
}

async function toRepo(params: SendImprovement) {
  const { workspace, piece, info, draft, options, loaded, images } = params;
  const settings = loaded.settings.publish.repo;
  const repoPath = options.repo?.path ?? (settings ? path.resolve(workspace, settings.path) : null);
  if (!repoPath) throw new PublishError("Say where the site's repository is: publish.repo.path in answerkit.yaml, or --repo <folder>.");
  const base = options.repo?.base ?? settings?.base ?? undefined;
  const format = options.repo?.format ?? settings?.format ?? "markdown";
  const contentDir = options.repo?.contentDir ?? settings?.contentDir ?? null;
  const snapshot = repoSnapshot(repoPath, base);
  const sent = sourceRecord(params)?.targets.repo as { file?: string; images?: string[] } | undefined;
  const mine = typeof sent?.file === "string" && snapshot.files.includes(sent.file) ? sent.file : null;
  const sentImages = Array.isArray(sent?.images) ? sent.images : [];
  const pngs = images.flatMap((image) => {
    const at = image.png ? sentImages.find((name) => name.toLowerCase().endsWith(image.pngName.toLowerCase())) : undefined;
    return image.png && at ? [{ path: at, png: image.png.png, kind: image.kind }] : [];
  });

  let file: string;
  let changes: { path: string; text: string | Buffer }[];
  const restored = info.kind === "back" && info.restores ? loadBefore(workspace, info.restores).repo : undefined;
  const ownPage = mine && /\.html?$/i.test(mine) && mine === staticPagePath(contentDir ?? "public", String(draft.meta.slug ?? ""));
  if (restored?.files.length) {
    file = restored.files[0].path;
    changes = restored.files.filter((item) => snapshot.read(item.path) !== item.text);
    if (!changes.length) throw new PublishError("The page's file already says this: there's nothing to send.");
    changes.push(...pngs.map((item) => ({ path: item.path, text: item.png })));
  } else if (ownPage) {
    // A page the kit made whole: made again from the new text, at the same address.
    const made = staticFiles({ draft, images, loaded, folder: contentDir ?? "public", slug: String(draft.meta.slug ?? ""), title: heading(draft) });
    file = made.page.path;
    changes = [made.page, ...made.extra];
  } else {
    const found = mine && !/\.html?$/i.test(mine) ? { file: mine, kind: "markdown" as const, text: snapshot.read(mine) ?? "" } : pageFile(snapshot, info.page, info.seen, { format, contentDir });
    if (!found) throw new ByHand("The page's own file wasn't found for sure in the repository");
    if (info.kind !== "title" && !holdsPage(found.text.replace(/^---[\s\S]*?\n---/, ""), pageBefore(workspace, piece.id))) throw new ByHand("The page's file doesn't hold the text the page shows");
    file = found.file;
    const text = found.kind === "html" ? inHtml(params, found.text) : inMarkdown(params, found.file, found.text, pngs);
    if (text === found.text) throw new PublishError("The page's file already says this: there's nothing to send.");
    changes = [{ path: file, text }, ...(found.kind === "markdown" && info.kind === "rewrite" ? pngs.filter((item) => item.kind === "chart").map((item) => ({ path: item.path, text: item.png })) : [])];
  }
  keepBefore(workspace, piece.id, { repo: { files: changes.filter((item) => typeof item.text === "string" && snapshot.files.includes(item.path)).map((item) => ({ path: item.path, text: snapshot.read(item.path) ?? "" })) } });
  const repo = await sendChangesToRepo({
    repoPath,
    base,
    branch: `answerkit/improve-${piece.id.replace(/^improve-/, "")}`.slice(0, 80),
    changes,
    message: info.kind === "back" ? `Put back "${heading(draft)}" as it was` : `Improve "${heading(draft)}" (from Answerkit)`,
    from: `A change to ${info.page}, which is live.`,
    push: Boolean(options.push),
    pullRequest: {
      title: info.kind === "back" ? `Put back: ${heading(draft)}` : `Improve: ${heading(draft)}`,
      body: [`A change to a page that's live, ${info.page}, made with Answerkit for the owner's review. The page stays as it is until this is merged.`, "", "What changes:", ...info.changes.map((change) => `- ${change}`), "", `Why: ${piece.reason}`, ...(info.why ? [info.why] : [])].join("\n"),
    },
    token: repoTokens(options.credentials),
    fetcher: options.fetcher,
  });
  return { way: "waiting", branch: repo.branch, base: repo.base, file, commit: repo.commit, pushed: repo.pushed, pullRequest: repo.pullRequest, compareUrl: repo.compareUrl, note: repo.note, ...(sentImages.length ? { images: sentImages } : {}), steps: [] };
}

/** Sends an approved improvement to one target; what the target can't be given goes as a document with steps. */
export async function sendImprovement(params: SendImprovement): Promise<Record<string, unknown>> {
  if (params.target === "document") return asDocument(params, null);
  try {
    return await (params.target === "repo" ? toRepo : params.target === "wordpress" ? toWordPress : toWebflow)(params);
  } catch (error) {
    if (!(error instanceof ByHand)) throw error;
    return asDocument(params, `${error.message}.`);
  }
}
