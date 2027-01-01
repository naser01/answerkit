import { createHash, createHmac, randomBytes } from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  addressName,
  articleAddressFor,
  chartsInMarkdown,
  DRAFT_FILE,
  figureHtml,
  imageMarkdown,
  improvementInfo,
  isPrivateAddress,
  loadPlan,
  loadPublish,
  loadWorkspace,
  localDay,
  markdownToHtml,
  onSite,
  outgoingImages,
  parseDraft,
  pieceDir,
  svgToPng,
  type OutgoingImage,
  type Piece,
} from "@answerkit/core";
import { PER_MINUTE } from "../content/content-api.ts";
import { withRetry, type Sql } from "./lib/db.ts";
import { loadEnv } from "./lib/env.ts";
import { DraftRefused, record, type Actor } from "./drafts.ts";
import { open, seal, SecretsUnavailable, SecretUnreadable } from "./secrets.ts";
import { localSitesAllowed, siteAddress, SiteAddressRefused, siteFetch } from "./site-fetch.ts";
import { hasWorkspace, workspaceDir } from "./workspaces.ts";

/* ---------------------------------------------------------------
   The content API and the build hook: for a site whose own
   code builds its pages, on any framework and any host.

   - The site reads the brand's approved articles (and those since
     published) with a key, when it is built or on its server: the list,
     each article as HTML and as Markdown with its title, description,
     dates and structured data, and its cover and charts as PNGs for the
     build to keep. Nothing is served in public: a site keeps working if
     the account ends.
   - The key alone decides the brand (its hash is looked up; the address
     names no brand). A key is shown once and kept only as a hash; two a
     brand at most, so one can be replaced; withdrawn at once.
   - For servers and builds, not browsers: no CORS permission is given,
     and a request that comes from a page (it carries an Origin) is
     refused. That keeps the key out of public code, and the article in
     the page's own HTML, where AI crawlers read it.
   - Requests are limited per key per minute; an answer that hasn't
     changed since the site last read it is a 304 (ETag).
   - The build hook: an address the customer gives (Netlify, Vercel,
     Cloudflare Pages, Render and most hosts have one), kept sealed like a
     sign-in, called under the rules for clients' sites (siteFetch), and
     signed as Standard Webhooks sign (webhook-id, webhook-timestamp,
     webhook-signature), so the customer's own endpoint can check it came
     from us. It is called once per change to what the API gives: each
     article's fingerprint is kept (content_api.articles), compared after
     an approval and after every daily run, and the hook is called only
     when they differ, once, by whichever comparison saw it first.
   - Where the articles live (https://example.com/blog/{slug}): the daily
     run looks there for each approved article and records it as live,
     as B12 does (the kit's findLive, `articleAddress`).
   --------------------------------------------------------------- */

export { PER_MINUTE };
const KEY = /^gak_[A-Za-z0-9_-]{43}$/;
const IMAGE_FILE = /^(cover|chart-\d{1,2})\.png$/;
const DEFAULT_IMAGES = "/article-images/";

/** A user-facing reason (said as it is). */
export class ContentApiRefused extends DraftRefused {}

/* ---------- Articles, as the API gives them ---------- */

export type ApiImage = {
  /** The file name to keep it under: <slug>-cover.png, <slug>-chart-1.png. */
  name: string;
  kind: "cover" | "chart";
  alt: string;
  width: number;
  height: number;
  /** Where the article's HTML and Markdown point for it: the `images` prefix and its name. */
  src: string;
  /** Where to fetch it, with the key. */
  url: string;
};

export type ApiArticle = {
  slug: string;
  /** The page's heading. */
  title: string;
  /** For the page's <title>: the draft's SEO title, else its heading. */
  metaTitle: string;
  description: string;
  language: string;
  /** The day it went live on the site, else the day the API first gave it (YYYY-MM-DD). */
  published: string;
  /** The day its text last changed in the API (YYYY-MM-DD). */
  modified: string;
  /** Its address on the site, from the article address set on the Website page; null when none is set. */
  url: string | null;
  /** The body, without its heading (the page shows `title`), each chart after its table. */
  html: string;
  markdown: string;
  /** The draft's structured data (JSON-LD), with the dates and address filled in where it leaves them out; null when it has none. */
  schema: Record<string, unknown> | null;
  cover: ApiImage | null;
  images: ApiImage[];
};

/** An article's entry in the list (the rest with ?include=content). */
export type ApiListItem = Pick<ApiArticle, "slug" | "title" | "metaTitle" | "description" | "language" | "published" | "modified" | "url" | "cover">;

type Kept = Record<string, { hash: string; piece: string; added: string; changed: string }>;

type Built = { piece: Piece; /** The article itself, when `piece` is an improvement of it: the day it went live is its own. */ first?: string; article: Omit<ApiArticle, "published" | "modified">; hash: string; images: OutgoingImage[] };

const SERVED: Piece["status"][] = ["approved", "published"];

/** The site's address for this server: where image addresses point. */
export function apiBase() {
  loadEnv();
  return (process.env.SITE_URL ?? "http://localhost:3100").replace(/\/+$/, "");
}

const normalised = (url: string) => {
  try {
    const parsed = new URL(url);
    return `${parsed.host.toLowerCase().replace(/^www\./, "")}${parsed.pathname.replace(/\/+$/, "").toLowerCase()}`;
  } catch {
    return url;
  }
};

function parsedSchema(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** One article from a piece's draft: everything but its dates, and a fingerprint of what the site shows. */
async function buildArticle(dir: string, piece: Piece, slug: string, options: { images: string; address: string | null; base: string; language: string; choice: ReturnType<typeof loadWorkspace>["settings"]["images"] }): Promise<Built | null> {
  let text: string;
  try {
    text = fs.readFileSync(path.join(pieceDir(dir, piece.id), DRAFT_FILE), "utf8");
  } catch {
    return null;
  }
  const draft = parseDraft(text);
  const outgoing = await outgoingImages(dir, piece.id, options.choice, { png: false });
  const image = (item: OutgoingImage): ApiImage => {
    const name = `${slug}-${item.pngName}`;
    return { name, kind: item.kind, alt: item.alt, width: item.width, height: item.height, src: `${options.images}${name}`, url: `${options.base}/api/content/v1/articles/${slug}/images/${item.pngName}` };
  };
  const images = outgoing.images.map(image);
  const charts = outgoing.images.map((item, index) => ({ item, image: images[index] })).filter(({ item }) => item.kind === "chart" && item.table !== undefined);
  const { html, heading } = markdownToHtml(draft.body, {
    dropTitle: true,
    afterTable: (index) => {
      const chart = charts.find(({ item }) => item.table === index);
      return chart ? figureHtml(chart.image, chart.image.src, { lazy: true }) : null;
    },
  });
  const title = heading ?? String(draft.meta.title ?? piece.title);
  const body = draft.body.replace(/^\s*#\s+[^\n]*\n+/, "");
  const markdown = `${chartsInMarkdown(
    body,
    charts.map(({ item, image: chart }) => ({ table: item.table!, markdown: imageMarkdown(chart.alt, chart.src) })),
  ).trimEnd()}\n`;
  const article = {
    slug,
    title,
    metaTitle: String(draft.meta.title ?? title),
    description: String(draft.meta.description ?? ""),
    language: String(draft.meta.language ?? options.language),
    url: options.address ? articleAddressFor(options.address, slug, slug) : null,
    html,
    markdown,
    schema: parsedSchema(draft.meta.schema),
    cover: images.find((item) => item.kind === "cover") ?? null,
    images,
  };
  // What the site shows (not the dates, which follow from it): a change here is a change for the hook.
  const hash = createHash("sha256")
    .update(JSON.stringify({ ...article, images: outgoing.images.map((item) => [item.pngName, item.source]), cover: article.cover?.name ?? null }))
    .digest("hex");
  return { piece, article, hash, images: outgoing.images };
}

/**
 * The brand's articles as the API gives them: approved pieces (and those
 * since published) that are new pages, newest first. Two with the same
 * address name: the newer. An approved refresh of a page the API gives
 * (its page is at that article's address, or it was written from that
 * article) takes that article's place, keeping its name.
 */
export async function apiArticles(dir: string, options: { images?: string; address?: string | null; only?: string } = {}) {
  const plan = loadPlan(dir);
  if (!plan) return [];
  const loaded = loadWorkspace(dir);
  const settings = { images: options.images ?? DEFAULT_IMAGES, address: options.address ?? null, base: apiBase(), language: loaded.profile.languages[0] ?? "en", choice: loaded.settings.images };
  const served = plan.pieces.filter((piece) => SERVED.includes(piece.status)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const slugOf = (piece: Piece) => {
    try {
      const meta = parseDraft(fs.readFileSync(path.join(pieceDir(dir, piece.id), DRAFT_FILE), "utf8")).meta;
      return addressName(String(meta.slug || piece.id), piece.id);
    } catch {
      return null;
    }
  };
  const chosen = new Map<string, Piece>();
  for (const piece of served.filter((item) => item.kind === "new_page")) {
    const slug = slugOf(piece);
    if (slug && !chosen.has(slug)) chosen.set(slug, piece);
  }
  const at = settings.address ? new Map([...chosen.keys()].map((slug) => [normalised(articleAddressFor(settings.address!, slug, slug)), slug])) : null;
  const first = new Map([...chosen].map(([slug, piece]) => [piece.id, slug]));
  // The article an improvement was written from, or that one's own: back to the page's first article.
  const origin = (piece: Piece, steps = 0): string | undefined => {
    const source = improvementInfo(dir, piece.id)?.source;
    const from = source ? plan.pieces.find((item) => item.id === source) : undefined;
    return !from || steps > 20 ? undefined : first.get(from.id) ?? origin(from, steps + 1);
  };
  for (const piece of served.filter((item) => item.kind === "refresh" && item.page)) {
    const slug = at?.get(normalised(piece.page!)) ?? origin(piece);
    if (slug && piece.updatedAt > chosen.get(slug)!.updatedAt) chosen.set(slug, piece);
  }
  const out: Built[] = [];
  for (const [slug, piece] of chosen) {
    if (options.only !== undefined && slug !== options.only) continue;
    const built = await buildArticle(dir, piece, slug, settings);
    const original = built && piece.kind === "refresh" ? [...first].find(([, name]) => name === slug)?.[0] : undefined;
    if (built) out.push(original ? { ...built, first: original } : built);
  }
  return out;
}

/** The dates the site shows: live on the site, else first given by the API; changed when its text last did. */
function dated(dir: string, built: Built, kept: Kept, today: string): ApiArticle {
  const before = kept[built.article.slug];
  const live = loadPublish(dir, built.first ?? built.piece.id)?.live?.date ?? null;
  const published = live ?? before?.added ?? today;
  const modified = before && before.hash === built.hash ? before.changed : today;
  const article: ApiArticle = { ...built.article, published, modified: modified < published ? published : modified };
  if (article.schema) {
    const schema = { ...article.schema };
    if (/Article|Posting|Page/i.test(String(schema["@type"] ?? ""))) {
      schema.headline ??= article.title;
      schema.datePublished ??= article.published;
      schema.dateModified ??= article.modified;
      if (article.url) schema.mainEntityOfPage ??= article.url;
    }
    article.schema = schema;
  }
  return article;
}

/* ---------- The brand's API: settings, keys, changes ---------- */

type Row = {
  article_address: string | null;
  hook: string | null;
  signing: string | null;
  hook_hint: string | null;
  articles: Kept;
  version: number;
};

async function apiRow(sql: Sql, organizationId: string): Promise<Row | null> {
  const [row] = await withRetry(() => sql`select article_address, hook, signing, hook_hint, articles, version from content_api where organization_id = ${organizationId}`);
  return (row as unknown as Row) ?? null;
}

const keptFrom = (dir: string, built: Built[], before: Kept, today: string): Kept =>
  Object.fromEntries(
    built.map((item) => {
      const old = before[item.article.slug];
      return [item.article.slug, { hash: item.hash, piece: item.piece.id, added: old?.added ?? loadPublish(dir, item.piece.id)?.live?.date ?? today, changed: old && old.hash === item.hash ? old.changed : today }];
    }),
  );

/** Sets the API up for a brand (once): what it gives now is the starting point, so the hook is called only for what changes after. */
async function ensureRow(sql: Sql, organizationId: string, actor: Actor | null, now: Date) {
  const existing = await apiRow(sql, organizationId);
  if (existing) return existing;
  const dir = workspaceDir(organizationId);
  const kept = hasWorkspace(organizationId) ? keptFrom(dir, await apiArticles(dir), {}, localDay(now)) : {};
  await withRetry(() => sql`
    insert into content_api (organization_id, articles, version, changed_at, updated_by)
    values (${organizationId}, ${sql.json(kept as never)}, 1, ${now}, ${actor?.userId ?? null})
    on conflict (organization_id) do nothing`);
  return (await apiRow(sql, organizationId))!;
}

const sealedFor = (organizationId: string, kind: string) => ({ organizationId, kind });

function opened(organizationId: string, sealed: string, kind: "content-hook" | "content-signing") {
  try {
    return open(sealed, sealedFor(organizationId, kind));
  } catch (error) {
    if (error instanceof SecretUnreadable || error instanceof SecretsUnavailable) throw new ContentApiRefused(`The saved build hook can't be used (${error.message}). Enter it again.`);
    throw error;
  }
}

/** A new key: shown once (returned here), kept only as its hash. */
export async function makeApiKey(sql: Sql, organizationId: string, actor: Actor, now = new Date()) {
  await ensureRow(sql, organizationId, actor, now);
  const key = `gak_${randomBytes(32).toString("base64url")}`;
  const hint = key.slice(-4);
  try {
    // On its own (a savepoint within a transaction), so a third key refused leaves the rest of the work standing.
    await withRetry(() => atomically(sql, (tx) => tx`
      insert into content_api_keys (organization_id, key_hash, key_hint, created_by)
      values (${organizationId}, ${keyHash(key)}, ${hint}, ${actor.userId})`));
  } catch (error) {
    if ((error as { constraint_name?: string; constraint?: string }).constraint_name === "content_api_keys_at_most_two" || /two API keys at most/.test(String((error as Error).message))) {
      throw new ContentApiRefused("A brand has two keys at most, so one can replace the other. Withdraw one first.");
    }
    throw error;
  }
  await record(sql, organizationId, actor, "connect", null, { kind: "api-key", hint });
  return { key, hint };
}

export const keyHash = (key: string) => createHash("sha256").update(key).digest("hex");

/** Withdrawn at once: the next request with it is refused. */
export async function withdrawApiKey(sql: Sql, organizationId: string, keyId: string, actor: Actor) {
  if (!/^[0-9a-f-]{36}$/.test(keyId)) throw new ContentApiRefused("There's no such key.");
  const [removed] = await withRetry(() => sql`delete from content_api_keys where organization_id = ${organizationId} and id = ${keyId} returning key_hint`);
  if (!removed) throw new ContentApiRefused("There's no such key (it may have been withdrawn already).");
  await record(sql, organizationId, actor, "disconnect", null, { kind: "api-key", hint: removed.key_hint });
}

/** Where the site shows its articles: an address on the brand's site with {slug} in its path. */
export function checkArticleAddress(input: string, site: string) {
  const typed = input.trim();
  if ((typed.match(/\{slug\}/g) ?? []).length !== 1) throw new ContentApiRefused("Put {slug} once in the address, where each article's name goes, such as https://example.com/blog/{slug}");
  let url: URL;
  try {
    url = new URL(typed.replace("{slug}", "slug-here"));
  } catch {
    throw new ContentApiRefused("Enter the full address, such as https://example.com/blog/{slug}");
  }
  if (url.protocol !== "https:" && !(localSitesAllowed() && url.protocol === "http:")) throw new ContentApiRefused("The address must start with https://");
  if (url.username || url.password || url.search || url.hash) throw new ContentApiRefused("Leave out user names, ? and #: just the page's address, with {slug}.");
  if (!url.pathname.includes("slug-here")) throw new ContentApiRefused("Put {slug} in the address's path, such as https://example.com/blog/{slug}");
  if (typed.length > 300) throw new ContentApiRefused("That address is too long.");
  if (site && !onSite(url.toString(), site)) throw new ContentApiRefused(`That isn't on ${new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`).hostname}, your brand's website.`);
  return typed;
}

/** A build hook: an https address on the public internet (checked now, and again each time it's called). */
export async function checkHookAddress(input: string) {
  const typed = input.trim();
  if (typed.length > 500) throw new ContentApiRefused("That address is too long for a build hook.");
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    throw new ContentApiRefused("Enter the build hook's full address, as your host shows it (https://…).");
  }
  try {
    siteAddress(url.origin);
  } catch (error) {
    throw new ContentApiRefused(error instanceof SiteAddressRefused ? error.message.replace("The site's address", "The build hook").replace("the site's", "the hook's") : "That isn't a build hook's address.");
  }
  if (url.username || url.password) throw new ContentApiRefused("Leave the user name and password out of the address.");
  if (url.hash) throw new ContentApiRefused("Leave out the # and what follows it.");
  if (!localSitesAllowed()) {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    let addresses: string[];
    try {
      addresses = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((entry) => entry.address);
    } catch {
      throw new ContentApiRefused(`${url.hostname} doesn't resolve: check the address.`);
    }
    if (!addresses.length || addresses.some((address) => isPrivateAddress(address))) throw new ContentApiRefused("That address points inside a private network, so we won't call it.");
  }
  return url.toString();
}

const hookHint = (url: string) => {
  const parsed = new URL(url);
  const rest = `${parsed.pathname}${parsed.search}`;
  return `${parsed.host} …${rest.slice(-4)}`.slice(0, 120);
};

const newSigning = () => `whsec_${randomBytes(32).toString("base64")}`;

export type ApiSettingsInput = { articleAddress: string; hook: string; removeHook?: boolean };

/**
 * Saves where the articles live and the build hook (blank keeps the one
 * saved). A new hook gets a new signing secret, returned to be shown once.
 */
export async function saveContentApi(sql: Sql, organizationId: string, input: ApiSettingsInput, actor: Actor, now = new Date()) {
  const site = hasWorkspace(organizationId) ? loadWorkspace(workspaceDir(organizationId)).profile.site : "";
  const address = input.articleAddress.trim() ? checkArticleAddress(input.articleAddress, site) : null;
  const before = await ensureRow(sql, organizationId, actor, now);
  let hook: { sealed: string; hint: string } | null | undefined;
  let signing: string | null = null;
  if (input.removeHook) hook = null;
  else if (input.hook.trim()) {
    const url = await checkHookAddress(input.hook);
    hook = { sealed: seal(url, sealedFor(organizationId, "content-hook")), hint: hookHint(url) };
    // The same hook keeps its secret (so the endpoint needn't change); a new one gets its own.
    const same = before.hook ? opened(organizationId, before.hook, "content-hook") === url : false;
    if (!same || !before.signing) signing = newSigning();
  }
  await withRetry(() => sql`
    update content_api set
      article_address = ${address},
      hook = ${hook === undefined ? sql`hook` : (hook?.sealed ?? null)},
      hook_hint = ${hook === undefined ? sql`hook_hint` : (hook?.hint ?? null)},
      signing = ${hook === undefined ? sql`signing` : hook === null ? null : signing ? seal(signing, sealedFor(organizationId, "content-signing")) : sql`signing`},
      hook_called_at = ${hook === undefined ? sql`hook_called_at` : null},
      hook_ok = ${hook === undefined ? sql`hook_ok` : null},
      hook_detail = ${hook === undefined ? sql`hook_detail` : null},
      updated_by = ${actor.userId}, updated_at = now()
    where organization_id = ${organizationId}`);
  await record(sql, organizationId, actor, "connect", null, { kind: "api", address, hook: hook === undefined ? "kept" : hook ? hook.hint : "removed" });
  return { address, hookHint: hook === undefined ? before.hook_hint : (hook?.hint ?? null), signing };
}

/** A new signing secret for the saved hook, shown once. */
export async function newSigningSecret(sql: Sql, organizationId: string, actor: Actor) {
  const row = await apiRow(sql, organizationId);
  if (!row?.hook) throw new ContentApiRefused("Save a build hook first.");
  const signing = newSigning();
  await withRetry(() => sql`update content_api set signing = ${seal(signing, sealedFor(organizationId, "content-signing"))}, updated_by = ${actor.userId}, updated_at = now() where organization_id = ${organizationId}`);
  await record(sql, organizationId, actor, "connect", null, { kind: "api", signing: "new" });
  return signing;
}

/** Removes the API: its settings, its hook and every key (each stops working at once). */
export async function removeContentApi(sql: Sql, organizationId: string, actor: Actor) {
  const [removed] = await withRetry(() => sql`delete from content_api where organization_id = ${organizationId} returning organization_id`);
  const keys = await withRetry(() => sql`delete from content_api_keys where organization_id = ${organizationId} returning id`);
  if (!removed && !keys.length) throw new ContentApiRefused("The API isn't set up.");
  await record(sql, organizationId, actor, "disconnect", null, { kind: "api", keys: keys.length });
}

/* ---------- The build hook ---------- */

export type HookPayload = {
  type: "articles.changed" | "test";
  version: number;
  added: string[];
  updated: string[];
  removed: string[];
  api: string;
  at: string;
};

export type Sync = { changed: boolean; called: boolean; ok: boolean | null; detail: string | null; version: number; added: string[]; updated: string[]; removed: string[] };

/** The Standard Webhooks signature: HMAC-SHA256 of "<id>.<timestamp>.<body>" with the secret's bytes, base64. */
export function hookSignature(signing: string, id: string, timestamp: string, body: string) {
  return createHmac("sha256", Buffer.from(signing.replace(/^whsec_/, ""), "base64"))
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
}

async function callHook(url: string, signing: string, payload: HookPayload, fetcher: typeof fetch) {
  const body = JSON.stringify(payload);
  const id = `msg_${randomBytes(12).toString("base64url")}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  try {
    const response = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${hookSignature(signing, id, timestamp, body)}` },
      body,
    });
    const ok = response.status >= 200 && response.status < 300;
    return { ok, detail: ok ? `Your host answered ${response.status}.` : `Your host answered ${response.status}: check the hook's address.` };
  } catch (error) {
    return { ok: false, detail: `It couldn't be called: ${error instanceof Error ? error.message : String(error)}`.slice(0, 480) };
  }
}

async function noteCall(sql: Sql, organizationId: string, result: { ok: boolean; detail: string }, now: Date) {
  await withRetry(() => sql`update content_api set hook_called_at = ${now}, hook_ok = ${result.ok}, hook_detail = ${result.detail} where organization_id = ${organizationId}`);
}

/** Work that ends together: a savepoint inside a transaction (as in the tests), else a transaction of its own. */
export function atomically<T>(sql: Sql, work: (tx: Sql) => Promise<T>): Promise<T> {
  const within = sql as unknown as { savepoint?: (fn: (tx: Sql) => Promise<T>) => Promise<T>; begin: (fn: (tx: Sql) => Promise<T>) => Promise<T> };
  return typeof within.savepoint === "function" ? within.savepoint(work) : within.begin(work);
}

/**
 * Compares what the API gives now with what it gave at the last change;
 * when they differ, keeps the new set and calls the build hook, once
 * (two comparisons at the same moment: the second sees the first's
 * result and calls nothing). `retry` (the daily run): when nothing
 * changed but the hook's last call failed, it is called again, so a
 * host that was down still builds the site (once a day at most). Null
 * when the brand hasn't set the API up.
 */
export async function syncContentApi(sql: Sql, organizationId: string, options: { now?: Date; fetcher?: typeof fetch; retry?: boolean } = {}): Promise<Sync | null> {
  const now = options.now ?? new Date();
  if (!hasWorkspace(organizationId)) return null;
  const dir = workspaceDir(organizationId);
  const today = localDay(now);
  const change = await atomically(sql, async (tx) => {
    const [row] = await tx`select article_address, hook, signing, hook_ok, articles, version from content_api where organization_id = ${organizationId} for update`;
    if (!row) return null;
    const hook = () => (row.hook ? { url: opened(organizationId, row.hook, "content-hook"), signing: opened(organizationId, row.signing, "content-signing") } : null);
    const before = row.articles as Kept;
    const built = await apiArticles(dir, { address: row.article_address });
    const after = keptFrom(dir, built, before, today);
    const added = Object.keys(after).filter((slug) => !before[slug]);
    const updated = Object.keys(after).filter((slug) => before[slug] && before[slug].hash !== after[slug].hash);
    const removed = Object.keys(before).filter((slug) => !after[slug]);
    if (!added.length && !updated.length && !removed.length) return { version: row.version as number, added, updated, removed, hook: options.retry && row.hook_ok === false ? hook() : null };
    const version = (row.version as number) + 1;
    await tx`update content_api set articles = ${tx.json(after as never)}, version = ${version}, changed_at = ${now} where organization_id = ${organizationId}`;
    return { version, added, updated, removed, hook: hook() };
  });
  if (!change) return null;
  const { version, added, updated, removed } = change;
  const moved = added.length + updated.length + removed.length > 0;
  if (!change.hook) return { changed: moved, called: false, ok: null, detail: null, version, added, updated, removed };
  const result = await callHook(change.hook.url, change.hook.signing, { type: "articles.changed", version, added, updated, removed, api: `${apiBase()}/api/content/v1/articles`, at: now.toISOString() }, options.fetcher ?? siteFetch);
  await noteCall(sql, organizationId, result, now);
  return { changed: moved, called: true, ok: result.ok, detail: result.detail, version, added, updated, removed };
}

/** "Send a test call": the hook called now, as a change would call it (so the site builds). */
export async function testHook(sql: Sql, organizationId: string, options: { now?: Date; fetcher?: typeof fetch } = {}) {
  const now = options.now ?? new Date();
  const row = await apiRow(sql, organizationId);
  if (!row?.hook || !row.signing) throw new ContentApiRefused("Save a build hook first.");
  const result = await callHook(opened(organizationId, row.hook, "content-hook"), opened(organizationId, row.signing, "content-signing"), { type: "test", version: row.version, added: [], updated: [], removed: [], api: `${apiBase()}/api/content/v1/articles`, at: now.toISOString() }, options.fetcher ?? siteFetch);
  await noteCall(sql, organizationId, result, now);
  return result;
}

/** Whether the brand has set the API up. */
export async function contentApiSetUp(sql: Sql, organizationId: string) {
  const [row] = await withRetry(() => sql`select 1 from content_api where organization_id = ${organizationId}`);
  return Boolean(row);
}

/** The site's article address, for the daily run (it looks there for new pages), or null. */
export async function articleAddressOf(sql: Sql, organizationId: string) {
  const [row] = await withRetry(() => sql`select article_address from content_api where organization_id = ${organizationId}`);
  return (row?.article_address as string | null) ?? null;
}

/* ---------- The Website page ---------- */

export type ContentApiView = {
  settings: { articleAddress: string | null; hookHint: string | null; version: number; changedAt: Date | null; hookCalledAt: Date | null; hookOk: boolean | null; hookDetail: string | null } | null;
  keys: { id: string; hint: string; createdAt: Date; usedAt: Date | null }[];
  /** Articles the API gives now. */
  articles: number;
  /** The address the site's articles are likely at (a suggestion for the form). */
  suggestion: string | null;
};

/** What the page may show (read as the signed-in user: only the plain columns are readable). */
export async function contentApiView(sql: Sql, organizationId: string): Promise<ContentApiView> {
  const [[row], keys] = await Promise.all([
    sql`select article_address, hook_hint, version, changed_at, hook_called_at, hook_ok, hook_detail from content_api where organization_id = ${organizationId}`,
    sql`select id, key_hint, created_at, used_at from content_api_keys where organization_id = ${organizationId} order by created_at`,
  ]);
  const dir = workspaceDir(organizationId);
  const site = hasWorkspace(organizationId) ? loadWorkspace(dir).profile.site : "";
  const articles = hasWorkspace(organizationId)
    ? (loadPlan(dir)?.pieces ?? []).filter((piece) => SERVED.includes(piece.status) && piece.kind === "new_page" && fs.existsSync(path.join(pieceDir(dir, piece.id), DRAFT_FILE))).length
    : 0;
  return {
    settings: row
      ? {
          articleAddress: row.article_address,
          hookHint: row.hook_hint,
          version: row.version,
          changedAt: row.changed_at ? new Date(row.changed_at) : null,
          hookCalledAt: row.hook_called_at ? new Date(row.hook_called_at) : null,
          hookOk: row.hook_ok,
          hookDetail: row.hook_detail,
        }
      : null,
    keys: keys.map((key) => ({ id: key.id, hint: key.key_hint, createdAt: new Date(key.created_at), usedAt: key.used_at ? new Date(key.used_at) : null })),
    articles,
    suggestion: site ? `${site.replace(/\/+$/, "")}/blog/{slug}` : null,
  };
}

/* ---------- Serving it ---------- */

const HEADERS = {
  "Cache-Control": "private, no-cache",
  Vary: "Authorization",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};

const answer = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: { ...HEADERS, "Content-Type": "application/json; charset=utf-8", ...extra } });
const message = (status: number, text: string, extra: Record<string, string> = {}) => answer(status, { message: text }, extra);

export const FROM_A_BROWSER =
  "This API is for your site's server or its build, not for pages in a browser: a key in a page's code is public, and an article loaded in the visitor's browser is invisible to AI crawlers. Read it when the site is built, or on its server.";

/** A request from a page in a browser (a preflight, or one that carries an Origin): refused, with no CORS permission. */
export function refusedFromBrowser() {
  return message(403, FROM_A_BROWSER);
}

type Asked = { organizationId: string };

/** The key in the request, counted against its minute. The brand comes from it alone. */
async function asked(sql: Sql, request: Request): Promise<Asked | Response> {
  if (request.headers.get("origin")) return refusedFromBrowser();
  const key = /^Bearer\s+(\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  if (!KEY.test(key)) return message(401, "Send your key as Authorization: Bearer <key> (from your brand's Website page).", { "WWW-Authenticate": 'Bearer realm="articles"' });
  const [row] = await withRetry(() => sql`
    update content_api_keys set
      used_at = now(),
      minute_count = case when minute = date_trunc('minute', now()) then minute_count + 1 else 1 end,
      minute = date_trunc('minute', now())
    where key_hash = ${keyHash(key)}
    returning organization_id, minute_count, extract(epoch from (date_trunc('minute', now()) + interval '1 minute' - now()))::int as left_s`);
  if (!row) return message(401, "That key isn't valid: it was withdrawn, or never made. Make a new one on your brand's Website page.", { "WWW-Authenticate": 'Bearer realm="articles", error="invalid_token"' });
  if (row.minute_count > PER_MINUTE) return message(429, `A key makes ${PER_MINUTE} requests a minute at most. Wait and try again.`, { "Retry-After": String(Math.max(1, row.left_s)) });
  return { organizationId: row.organization_id as string };
}

const etagOf = (text: string | Buffer) => `"${createHash("sha256").update(text).digest("base64url").slice(0, 32)}"`;
const notModified = (request: Request, etag: string) => (request.headers.get("if-none-match") ?? "").split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag);

function imagesPrefix(url: URL): string | Response {
  const given = url.searchParams.get("images");
  if (given === null) return DEFAULT_IMAGES;
  // A path on the site (not //host/, which is another site), or an https address.
  if (given.length <= 200 && (/^\/(?:(?!\/)[A-Za-z0-9._~\-/]*\/)?$/.test(given) ||/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/[A-Za-z0-9._~\-/]*\/?$/.test(given))) return given.endsWith("/") ? given : `${given}/`;
  return message(400, "images= is where your site keeps the images: a path such as /article-images/ or an https:// address, ending in /.");
}

async function json(request: Request, body: unknown) {
  const text = JSON.stringify(body, null, 2);
  const etag = etagOf(text);
  if (notModified(request, etag)) return new Response(null, { status: 304, headers: { ...HEADERS, ETag: etag } });
  return new Response(text, { status: 200, headers: { ...HEADERS, "Content-Type": "application/json; charset=utf-8", ETag: etag } });
}

async function brandArticles(sql: Sql, organizationId: string, url: URL, only?: string) {
  const prefix = imagesPrefix(url);
  if (prefix instanceof Response) return prefix;
  if (!hasWorkspace(organizationId)) return { built: [] as Built[], dir: "", kept: {} as Kept, brand: { name: "", site: "" } };
  const dir = workspaceDir(organizationId);
  const [row] = await withRetry(() => sql`select article_address, articles from content_api where organization_id = ${organizationId}`);
  const built = await apiArticles(dir, { images: prefix, address: (row?.article_address as string | null) ?? null, only });
  const profile = loadWorkspace(dir).profile;
  return { built, dir, kept: ((row?.articles as Kept | undefined) ?? {}) as Kept, brand: { name: profile.name, site: profile.site } };
}

const listItem = (article: ApiArticle): ApiListItem => ({
  slug: article.slug,
  title: article.title,
  metaTitle: article.metaTitle,
  description: article.description,
  language: article.language,
  published: article.published,
  modified: article.modified,
  url: article.url,
  cover: article.cover,
});

/** GET /api/content/v1/articles: the list, newest first (?include=content: each in full). */
export async function listResponse(sql: Sql, request: Request) {
  const who = await asked(sql, request);
  if (who instanceof Response) return who;
  const url = new URL(request.url);
  const found = await brandArticles(sql, who.organizationId, url);
  if (found instanceof Response) return found;
  const today = localDay(new Date());
  const articles = found.built.map((item) => dated(found.dir, item, found.kept, today)).sort((a, b) => b.published.localeCompare(a.published) || a.slug.localeCompare(b.slug));
  const full = url.searchParams.get("include") === "content";
  return json(request, { brand: found.brand, articles: full ? articles : articles.map(listItem) });
}

/** GET /api/content/v1/articles/<slug>: one article in full; 404 when the API doesn't give it (not approved, dismissed, another brand's). */
export async function articleResponse(sql: Sql, request: Request, slug: string) {
  const who = await asked(sql, request);
  if (who instanceof Response) return who;
  const found = await brandArticles(sql, who.organizationId, new URL(request.url), slug);
  if (found instanceof Response) return found;
  const item = found.built.find((built) => built.article.slug === slug);
  if (!item) return message(404, "No approved article has that name.");
  return json(request, dated(found.dir, item, found.kept, localDay(new Date())));
}

/** The PNGs drawn lately, by what they show (each image's checksum), so a build reading them all doesn't draw each again. */
const drawn = new Map<string, Buffer>();
let drawnBytes = 0;
const DRAWN_MAX_BYTES = 64 * 1024 * 1024;

function keepDrawn(key: string, png: Buffer) {
  drawn.set(key, png);
  drawnBytes += png.length;
  for (const [oldest, bytes] of drawn) {
    if (drawnBytes <= DRAWN_MAX_BYTES) break;
    drawn.delete(oldest);
    drawnBytes -= bytes.length;
  }
}

/** GET /api/content/v1/articles/<slug>/images/<file>.png: the PNG, with the key; nothing is public. */
export async function imageResponse(sql: Sql, request: Request, slug: string, file: string) {
  const who = await asked(sql, request);
  if (who instanceof Response) return who;
  if (!IMAGE_FILE.test(file)) return message(404, "No such image: they're cover.png and chart-1.png, chart-2.png and so on.");
  const found = await brandArticles(sql, who.organizationId, new URL(request.url), slug);
  if (found instanceof Response) return found;
  const image = found.built.find((built) => built.article.slug === slug)?.images.find((item) => item.pngName === file);
  if (!image) return message(404, "No such image for an approved article.");
  const etag = `"${image.source.slice(0, 32)}"`;
  if (notModified(request, etag)) return new Response(null, { status: 304, headers: { ...HEADERS, ETag: etag } });
  const key = `${who.organizationId}:${image.source}`;
  let png = drawn.get(key);
  if (!png) {
    try {
      png = (await svgToPng(image.svg)).png;
    } catch (error) {
      return message(422, `This image can't be drawn as a PNG: ${(error as Error).message}.`);
    }
    keepDrawn(key, png);
  }
  return new Response(new Uint8Array(png), { status: 200, headers: { ...HEADERS, "Content-Type": "image/png", "Content-Length": String(png.length), ETag: etag } });
}

/** Any route's answer when something unexpected went wrong (logged here, not shown). */
export function failed(error: unknown) {
  console.error("content API:", error);
  return message(500, "Something went wrong on our side. Try again in a minute.");
}
