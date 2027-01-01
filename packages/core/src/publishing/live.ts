import fs from "node:fs";
import path from "node:path";
import { latestCrawl } from "../audit/store.ts";
import { loadEnv } from "../env.ts";
import { loadPlan } from "../planning/plan.ts";
import { fetchPage } from "../safe-fetch.ts";
import { sitemapUrls, type Fetcher } from "../site.ts";
import { localDay } from "../tracking/run.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { parseDraft, sentences } from "../writing/draft.ts";
import { changedText, improvementInfo, pageBefore } from "../writing/improve.ts";
import { DRAFT_FILE, pieceDir } from "../writing/pieces.ts";
import { wordPressCaller } from "./cms.ts";
import { markdownToHtml } from "./markdown.ts";
import { allPublished, markPublished, PublishError, saveLiveCheck, type LiveCheck, type PublishCredentials, type PublishRecord, type Target } from "./publish.ts";
import { canonicalFor } from "./static.ts";

/* ---------------------------------------------------------------
   Pages found live. A piece goes out as a draft; the owner publishes
   it there. This finds out when that happened, so the plan says
   published and the re-checks start, without anyone typing the
   address:

     WordPress  the post's status and link (publish → its link)
     Webflow    the collection item's live version, at the
                collection's address
     repo       the pull request merged (or the file on the base
                branch), then the page: a static page at its own
                address; a Markdown post in the sitemap, in the last
                crawl, or at the address the site's other posts use

   Nothing counts until the page itself shows the article: on the
   site's own host, answering, with the article's title or most of its
   sampled sentences in the page's HTML. A page whose HTML has the
   title but not the words is built in the visitor's browser, which AI
   crawlers don't read: it's recorded as live, and said.

   A site whose own code reads approved articles (from a content API, as
   a service running the kit may offer) gives the address its articles
   live at (`articleAddress`, https://example.com/blog/{slug}): approved
   pieces sent nowhere are looked for there.

   Then the kit's own markPublished records it, exactly as
   `answerkit published <piece> --url` does. Free: a few requests a
   piece, only for pieces sent (or approved, with an address) and not
   yet live.
   --------------------------------------------------------------- */

const SOURCES = ["wordpress", "webflow", "repo"] as const;
type Source = (typeof SOURCES)[number];
/** Pieces sent longer ago than this aren't looked for any more (give the address by hand). */
const LOOK_DAYS = 120;
const MAX_PIECES = 20;
const MAX_CANDIDATES = 8;
const PASSAGES = 6;
const PASSAGE_WORDS = 6;

export type Article = { title: string; slug: string; passages: string[] };

/**
 * The name a page goes by at the end of its address: the last part of the
 * draft's slug, in lowercase letters, digits and hyphens (/guides/Bookkeeping
 * Cost → bookkeeping-cost). `fallback` when nothing is left.
 */
export function addressName(slug: string, fallback = "") {
  return (
    (slug.split("/").filter(Boolean).pop() || "")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || fallback
  );
}

/* ---------- Is the article in the page? ---------- */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', ndash: "-", mdash: "-", hellip: "..." };
const decode = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : " ";
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });

/** Lowercase words, joined by single spaces, with quotes, dashes and punctuation as WordPress and others may turn them. */
export const wordsOf = (text: string) =>
  ` ${decode(text)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’‘`´]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

/** The page's text as a reader (or a crawler that runs no script) gets it, title and headings included. */
function pageWords(html: string) {
  const text = html
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ");
  return wordsOf(text);
}

/** The article as the draft has it: its title, the slug it was sent with, and a few passages to look for. */
export function articleOf(workspace: string, id: string): Article {
  const piece = loadPlan(workspace)?.pieces.find((item) => item.id === id);
  if (!piece) throw new PublishError(`There's no piece called ${id} in the plan.`);
  let text: string;
  try {
    text = fs.readFileSync(path.join(pieceDir(workspace, id), DRAFT_FILE), "utf8");
  } catch {
    throw new PublishError(`${id} has no draft.`);
  }
  const draft = parseDraft(text);
  const { heading } = markdownToHtml(draft.body, { dropTitle: true });
  const title = heading ?? String(draft.meta.title ?? piece.title);
  const lines = sentences(draft.blocks)
    .filter((sentence) => sentence.block.kind !== "heading" && sentence.block.kind !== "table")
    .map((sentence) => wordsOf(sentence.text).trim().split(" "))
    .filter((words) => words.length >= 8);
  // Evenly spread through the article, each a run of words from its middle (so a sentence edited at either end still counts).
  const step = Math.max(1, lines.length / PASSAGES);
  const passages: string[] = [];
  for (let i = 0; i < lines.length && passages.length < PASSAGES; i += step) {
    const words = lines[Math.floor(i)];
    const start = Math.max(0, Math.floor((words.length - PASSAGE_WORDS) / 2));
    passages.push(words.slice(start, start + PASSAGE_WORDS).join(" "));
  }
  return { title, slug: String(draft.meta.slug || piece.id), passages: [...new Set(passages)] };
}

/** What names a page: its <title>, its <h1>s, and its og:title and twitter:title (not a link to it from a list of posts). */
function pageNames(html: string) {
  const elements = [...html.matchAll(/<(title|h1)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((match) => match[2].replace(/<[^>]+>/g, " "));
  const metas = [...html.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)]
    .map((match) => match[0])
    .filter((tag) => /\b(?:property|name)\s*=\s*["']?(?:og|twitter):title\b/i.test(tag))
    .map((tag) => tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i))
    .map((match) => match?.[1] ?? match?.[2] ?? "");
  return [...elements, ...metas].map(wordsOf);
}

/** Whether a page's HTML shows the article: its title naming the page, and how many of its passages are in the page's text. */
export function articleInPage(html: string, article: Pick<Article, "title" | "passages">) {
  const words = pageWords(html);
  const title = wordsOf(article.title);
  const titleFound = title.trim().length > 0 && pageNames(html).some((name) => name.includes(title));
  const found = article.passages.filter((passage) => words.includes(` ${passage} `)).length;
  const enough = article.passages.length > 0 && found >= Math.ceil(article.passages.length / 2);
  return { title: titleFound, passages: found, sampled: article.passages.length, shows: titleFound || enough, readable: enough || (article.passages.length === 0 && titleFound) };
}

const hostKey = (host: string) => host.toLowerCase().replace(/^www\./, "");

/** Whether an address is on the brand's own site: its host (with or without www, or one of its subdomains), the same port. */
export function onSite(url: string, site: string) {
  try {
    const page = new URL(url);
    const home = new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`);
    if (page.protocol !== "https:" && page.protocol !== "http:") return false;
    const a = hostKey(page.hostname);
    const b = hostKey(home.hostname);
    return (a === b || a.endsWith(`.${b}`)) && page.port === home.port;
  } catch {
    return false;
  }
}

export type PageCheck = { shows: boolean; readable: boolean; url: string; note: string };

/**
 * Opens an address and says whether it's the article, live on the brand's
 * site: answering, on the site's own host, with the article in its HTML.
 */
export async function checkLivePage(url: string, params: { site: string; article: Article; fetcher?: Fetcher }): Promise<PageCheck> {
  const fail = (note: string): PageCheck => ({ shows: false, readable: false, url, note });
  if (!/^https?:\/\/[^\s/]+/i.test(url)) return fail(`"${url}" isn't a web address`);
  if (!params.site) return fail("profile.yaml has no site address, so no page can be checked as the site's own");
  if (!onSite(url, params.site)) return fail(`${url} isn't on ${new URL(/^https?:\/\//i.test(params.site) ? params.site : `https://${params.site}`).hostname}, the site in profile.yaml`);
  let page: { url: string; html: string };
  try {
    page = await (params.fetcher ?? fetchPage)(url);
  } catch (error) {
    return fail(`${url} didn't open (${(error as Error).message})`);
  }
  if (!onSite(page.url, params.site)) return fail(`${url} sends visitors on to ${page.url}, off the site`);
  const found = articleInPage(page.html, params.article);
  if (!found.shows) {
    return {
      shows: false,
      readable: false,
      url: page.url,
      note: `${page.url} answers, but its HTML doesn't show "${params.article.title}": either the article isn't there, or the page is built in the visitor's browser, which AI crawlers don't read`,
    };
  }
  return {
    shows: true,
    readable: found.readable,
    url: page.url,
    note: found.readable
      ? `live at ${page.url}`
      : `${page.url} has the article's title in its HTML but not its words: they're added in the visitor's browser, so AI crawlers read none of it. Have the site put the article in the page's HTML (made on the server or when the site is built)`,
  };
}

/* ---------- An improvement: is the page the new version yet? ---------- */

/** Whether a live page shows an improvement: words it has that the page before it didn't. Null when nothing tells the two apart. */
export function improvementInPage(workspace: string, id: string, html: string): boolean | null {
  const info = improvementInfo(workspace, id);
  if (!info) return null;
  const draft = fs.readFileSync(path.join(pieceDir(workspace, id), DRAFT_FILE), "utf8");
  const before = pageBefore(workspace, id);
  const old = parseDraft(before);
  const made = parseDraft(draft);
  const words = pageWords(html);
  if (info.kind === "title" || info.kind === "summary") {
    if (info.kind === "summary") {
      const added = wordsOf(parseDraft(changedText(info, draft)).body.replace(/^#.*$/m, "")).trim().split(" ").slice(0, 12).join(" ");
      return added ? words.includes(` ${added} `) : null;
    }
    // A site's template may add its name or cut a long title: the start of it is enough, or the new description.
    const part = (text: unknown) => wordsOf(String(text ?? "")).trim().split(" ").slice(0, 5).join(" ");
    const title = part(made.meta.title);
    const description = part(made.meta.description);
    const described = [...html.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)].filter((match) => /\b(?:name|property)\s*=\s*["']?(?:og:)?description\b/i.test(match[0])).map((match) => wordsOf(match[0].match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.slice(1).find(Boolean) ?? ""));
    const titleNew = title && title !== part(old.meta.title);
    const descriptionNew = description && description !== part(old.meta.description);
    if (!titleNew && !descriptionNew) return null;
    return Boolean((titleNew && pageNames(html).some((name) => name.includes(` ${title} `))) || (descriptionNew && described.some((text) => text.includes(` ${description} `))));
  }
  const lines = (draft: typeof made) =>
    sentences(draft.blocks)
      .filter((sentence) => sentence.block.kind !== "table")
      .map((sentence) => wordsOf(sentence.text).trim().split(" ").slice(0, 7).join(" "))
      .filter((line) => line.split(" ").length >= 5);
  const only = (these: string[], other: string) => these.filter((line) => !wordsOf(other.replace(/[*_`]/g, "")).includes(` ${line} `));
  const found = (these: string[]) => {
    const sampled = these.filter((_, index) => index % Math.max(1, Math.floor(these.length / 10)) === 0);
    return sampled.filter((line) => words.includes(` ${line} `)).length / sampled.length;
  };
  const fresh = only(lines(made), old.body);
  if (fresh.length) return found(fresh) >= 0.5;
  // Nothing new, only less (a version put back): what was taken out is gone, and the rest is there.
  const gone = only(lines(old), made.body);
  if (!gone.length || !lines(made).length) return null;
  return found(gone) <= 0.2 && found(lines(made)) >= 0.5;
}

/** Opens the page an improvement changes and says whether it's the new version there. */
async function checkImproved(workspace: string, id: string, url: string, params: { site: string; fetcher?: Fetcher }): Promise<PageCheck> {
  const fail = (note: string): PageCheck => ({ shows: false, readable: false, url, note });
  if (!params.site || !onSite(url, params.site)) return fail(`${url} isn't on the site in profile.yaml`);
  let page: { url: string; html: string };
  try {
    page = await (params.fetcher ?? fetchPage)(url);
  } catch (error) {
    return fail(`${url} didn't open (${(error as Error).message})`);
  }
  const shown = improvementInPage(workspace, id, page.html);
  if (shown === null) return fail("the new version can't be told from the one before by its words: say when it's live");
  return shown ? { shows: true, readable: true, url, note: `the new version is live at ${url}` } : fail(`${url} still shows the version before`);
}

/* ---------- Asking where it went ---------- */

type Answer =
  | { state: "published"; from: Source; urls: string[]; date: string | null; note: string }
  | { state: "waiting" | "unknown"; from: Source; note: string };

type Asking = { site: string; article: Article; credentials?: PublishCredentials; apiFetcher: typeof fetch; fetcher: Fetcher; workspace: string };

const dayOf = (value: unknown) => {
  if (typeof value !== "string" || !value) return null;
  const time = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(time) ? null : localDay(new Date(time));
};

async function jsonOf(response: Response) {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function askWordPress(sent: Record<string, unknown>, asking: Asking): Promise<Answer> {
  const site = typeof sent.site === "string" ? sent.site : null;
  const id = typeof sent.id === "number" ? sent.id : null;
  if (!site || id === null) return { state: "unknown", from: "wordpress", note: "WordPress: the post's number wasn't kept" };
  const given = asking.credentials;
  const user = given ? given.wordpress?.user : process.env.WORDPRESS_USER;
  const password = given ? given.wordpress?.password : process.env.WORDPRESS_APP_PASSWORD;
  if (!user || !password) return { state: "unknown", from: "wordpress", note: "WordPress: no sign-in to ask it with" };
  const call = wordPressCaller(site, user, password, asking.apiFetcher);
  const response = await call(`/wp/v2/posts/${id}`, {}, "context=edit&_fields=status,link,date_gmt");
  if (response.status === 404 || response.status === 410) return { state: "waiting", from: "wordpress", note: "WordPress: the post isn't there any more" };
  if (response.status === 401 || response.status === 403) return { state: "unknown", from: "wordpress", note: `WordPress refused the sign-in (${response.status})` };
  if (!response.ok) return { state: "unknown", from: "wordpress", note: `WordPress answered ${response.status}` };
  const post = await jsonOf(response);
  const status = String(post.status ?? "");
  if (status === "publish" && typeof post.link === "string") return { state: "published", from: "wordpress", urls: [post.link], date: dayOf(post.date_gmt), note: "published in WordPress" };
  if (status === "future") return { state: "waiting", from: "wordpress", note: `WordPress: scheduled for ${dayOf(post.date_gmt) ?? "later"}` };
  if (status === "trash") return { state: "waiting", from: "wordpress", note: "WordPress: the post is in the trash" };
  return { state: "waiting", from: "wordpress", note: "WordPress: still a draft" };
}

async function askWebflow(sent: Record<string, unknown>, asking: Asking): Promise<Answer> {
  const itemId = typeof sent.itemId === "string" ? sent.itemId : null;
  const collectionId = typeof sent.collectionId === "string" ? sent.collectionId : null;
  if (!itemId || !collectionId) return { state: "unknown", from: "webflow", note: "Webflow: the item wasn't kept" };
  const token = asking.credentials ? asking.credentials.webflow?.token : process.env.WEBFLOW_API_TOKEN;
  if (!token) return { state: "unknown", from: "webflow", note: "Webflow: no token to ask it with" };
  const get = (route: string) => asking.apiFetcher(`https://api.webflow.com/v2${route}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  const live = await get(`/collections/${collectionId}/items/${itemId}/live`);
  if (live.status === 404) return { state: "waiting", from: "webflow", note: "Webflow: not published yet" };
  if (live.status === 401 || live.status === 403) return { state: "unknown", from: "webflow", note: `Webflow refused the token (${live.status})` };
  if (!live.ok) return { state: "unknown", from: "webflow", note: `Webflow answered ${live.status}` };
  const item = await jsonOf(live);
  const itemSlug = (item.fieldData as Record<string, unknown> | undefined)?.slug;
  const collection = await jsonOf(await get(`/collections/${collectionId}`));
  if (typeof itemSlug !== "string" || typeof collection.slug !== "string" || !asking.site) {
    return { state: "published", from: "webflow", urls: [], date: dayOf(item.lastPublished), note: "published in Webflow" };
  }
  return { state: "published", from: "webflow", urls: [`${asking.site.replace(/\/+$/, "")}/${collection.slug}/${itemSlug}`], date: dayOf(item.lastPublished), note: "published in Webflow" };
}

/** owner/name, from the pull request's or the comparison's address on GitHub. */
const githubRepo = (url: unknown) => (typeof url === "string" ? url.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:pull\/(\d+)|compare\/)/) : null);

/** A merge request on GitLab (its server, project path and number), from its address or the address that opens one. */
const gitlabRequest = (url: unknown) => (typeof url === "string" ? url.match(/^(https:\/\/[A-Za-z0-9.-]+)\/([\w.~-]+(?:\/[\w.~-]+)+?)\/-\/merge_requests\/(\d+|new\b)/) : null);
/** A pull request on Bitbucket Cloud (workspace, repository and number), from its address or the address that opens one. */
const bitbucketRequest = (url: unknown) => (typeof url === "string" ? url.match(/^https:\/\/bitbucket\.org\/([\w.~-]+)\/([\w.~-]+)\/pull-requests\/(\d+|new\b)/) : null);

/** The repository's file on its base branch: whether a branch pushed without a request was merged. */
async function fileOnBase(sent: Record<string, unknown>, ask: (route: string) => Promise<Response>, host: string, route: (file: string, base: string) => string): Promise<Answer | null> {
  if (typeof sent.file !== "string" || typeof sent.base !== "string") return { state: "unknown", from: "repo", note: "the file sent wasn't kept" };
  const response = await ask(route(sent.file, sent.base));
  if (response.status === 404) return { state: "waiting", from: "repo", note: `the branch isn't merged into ${sent.base} yet` };
  if (!response.ok) return { state: "unknown", from: "repo", note: `${host} answered ${response.status} about the file` };
  return null;
}

async function askGitLab(match: RegExpMatchArray, sent: Record<string, unknown>, asking: Asking): Promise<Answer> {
  const [, origin, project, number] = match;
  const token = asking.credentials ? asking.credentials.gitlab?.token : process.env.GITLAB_TOKEN;
  const get = (route: string) =>
    asking.apiFetcher(`${origin}/api/v4/projects/${encodeURIComponent(project)}${route}`, { headers: { Accept: "application/json", "User-Agent": "answerkit", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  let merged: string | null = null;
  if (number !== "new") {
    const response = await get(`/merge_requests/${number}`);
    if (!response.ok) return { state: "unknown", from: "repo", note: `GitLab answered ${response.status} about the merge request` };
    const request = await jsonOf(response);
    if (request.state !== "merged") return { state: "waiting", from: "repo", note: request.state === "closed" ? "the merge request was closed without merging" : "the merge request isn't merged yet" };
    merged = dayOf(request.merged_at);
  } else {
    const waiting = await fileOnBase(sent, get, "GitLab", (file, base) => `/repository/files/${encodeURIComponent(file)}?ref=${encodeURIComponent(base)}`);
    if (waiting) return waiting;
  }
  return { state: "published", from: "repo", urls: await repoAddresses(sent, asking), date: merged, note: "merged" };
}

async function askBitbucket(match: RegExpMatchArray, sent: Record<string, unknown>, asking: Asking): Promise<Answer> {
  const [, workspace, repository, number] = match;
  const token = asking.credentials ? asking.credentials.bitbucket?.token : process.env.BITBUCKET_TOKEN;
  const email = asking.credentials ? undefined : process.env.BITBUCKET_EMAIL?.trim();
  const authorization = token ? (email ? `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}` : `Bearer ${token}`) : null;
  const get = (route: string) =>
    asking.apiFetcher(`https://api.bitbucket.org/2.0/repositories/${workspace}/${repository}${route}`, { headers: { Accept: "application/json", "User-Agent": "answerkit", ...(authorization ? { Authorization: authorization } : {}) } });
  let merged: string | null = null;
  if (number !== "new") {
    const response = await get(`/pullrequests/${number}`);
    if (!response.ok) return { state: "unknown", from: "repo", note: `Bitbucket answered ${response.status} about the pull request` };
    const request = await jsonOf(response);
    if (request.state !== "MERGED") return { state: "waiting", from: "repo", note: request.state === "DECLINED" || request.state === "SUPERSEDED" ? "the pull request was closed without merging" : "the pull request isn't merged yet" };
    // closed_on: when it was merged (updated_on, for one merged before Bitbucket recorded it).
    merged = dayOf(request.closed_on) ?? dayOf(request.updated_on);
  } else {
    const waiting = await fileOnBase(sent, get, "Bitbucket", (file, base) => `/src/${encodeURIComponent(base)}/${file.split("/").map(encodeURIComponent).join("/")}`);
    if (waiting) return waiting;
  }
  return { state: "published", from: "repo", urls: await repoAddresses(sent, asking), date: merged, note: "merged" };
}

async function askRepo(sent: Record<string, unknown>, asking: Asking): Promise<Answer> {
  const pull = (sent.pullRequest as { url?: string } | null)?.url;
  if (!sent.pushed && !pull) return { state: "waiting", from: "repo", note: "the branch hasn't been pushed to the repository yet" };
  const gitlab = gitlabRequest(pull) ?? gitlabRequest(sent.compareUrl);
  if (gitlab) return askGitLab(gitlab, sent, asking);
  const bitbucket = bitbucketRequest(pull) ?? bitbucketRequest(sent.compareUrl);
  if (bitbucket) return askBitbucket(bitbucket, sent, asking);
  const match = githubRepo(pull) ?? githubRepo(sent.compareUrl);
  if (!match) return { state: "unknown", from: "repo", note: "only GitHub, GitLab and Bitbucket are asked whether a branch was merged; give the address once it's live" };
  const [, owner, repo, number] = match;
  const token = asking.credentials ? asking.credentials.github?.token : process.env.GITHUB_TOKEN;
  const get = (route: string) =>
    asking.apiFetcher(`https://api.github.com/repos/${owner}/${repo}${route}`, {
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "answerkit", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
  let merged: string | null = null;
  if (number) {
    const response = await get(`/pulls/${number}`);
    if (!response.ok) return { state: "unknown", from: "repo", note: `GitHub answered ${response.status} about the pull request` };
    const pr = await jsonOf(response);
    if (!pr.merged_at) return { state: "waiting", from: "repo", note: pr.state === "closed" ? "the pull request was closed without merging" : "the pull request isn't merged yet" };
    merged = dayOf(pr.merged_at);
  } else {
    // A branch pushed without a pull request: merged once its file is on the base branch.
    if (typeof sent.file !== "string" || typeof sent.base !== "string") return { state: "unknown", from: "repo", note: "the file sent wasn't kept" };
    const response = await get(`/contents/${sent.file.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(sent.base)}`);
    if (response.status === 404) return { state: "waiting", from: "repo", note: `the branch isn't merged into ${sent.base} yet` };
    if (!response.ok) return { state: "unknown", from: "repo", note: `GitHub answered ${response.status} about the file` };
  }
  return { state: "published", from: "repo", urls: await repoAddresses(sent, asking), date: merged, note: "merged" };
}

/** Where a merged page should be: a static page at its own address; a Markdown post where the site's other posts are. */
async function repoAddresses(sent: Record<string, unknown>, asking: Asking): Promise<string[]> {
  const site = asking.site.replace(/\/+$/, "");
  if (!site) return [];
  const file = typeof sent.file === "string" ? sent.file : "";
  if (/(^|\/)index\.html$/.test(file)) return [canonicalFor(site, asking.article.slug)];
  const name = addressName(asking.article.slug);
  if (!name) return [];
  const lastSegment = (url: string) => {
    try {
      return (new URL(url).pathname.split("/").filter(Boolean).pop() ?? "").replace(/\.html?$/, "").toLowerCase();
    } catch {
      return "";
    }
  };
  const out: string[] = [];
  // The sitemap as it is now (the page is new), then the pages the last crawl found.
  try {
    let listed = sitemapUrls((await asking.fetcher(`${site}/sitemap.xml`)).html);
    const pages = [...listed.pages];
    const children = listed.sitemaps.sort((a, b) => Number(/post|blog|article|news|insight/i.test(b)) - Number(/post|blog|article|news|insight/i.test(a))).slice(0, 5);
    for (const child of children) {
      try {
        listed = sitemapUrls((await asking.fetcher(child)).html);
        pages.push(...listed.pages);
      } catch {
        // A sitemap that doesn't open is skipped.
      }
    }
    out.push(...pages.filter((url) => lastSegment(url) === name));
  } catch {
    // No sitemap: the crawl and the usual addresses are tried.
  }
  const crawl = latestCrawl(asking.workspace)?.crawl;
  const title = wordsOf(asking.article.title);
  const pages = (crawl?.pages ?? []).filter((page) => page.status === 200 && onSite(page.finalUrl || page.url, site));
  out.push(...pages.filter((page) => lastSegment(page.finalUrl || page.url) === name || (page.facts?.titles ?? []).some((t) => wordsOf(t).includes(title))).map((page) => page.finalUrl || page.url));
  // The address the site's other posts use: the folder most two-level pages sit in, and the posts' folder in the repository.
  const folders = new Map<string, { count: number; slash: number }>();
  for (const page of pages) {
    const parts = new URL(page.finalUrl || page.url).pathname.split("/").filter(Boolean);
    if (parts.length !== 2) continue;
    const entry = folders.get(parts[0]) ?? { count: 0, slash: 0 };
    entry.count++;
    if (new URL(page.finalUrl || page.url).pathname.endsWith("/")) entry.slash++;
    folders.set(parts[0], entry);
  }
  for (const [folder, entry] of [...folders.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 3)) {
    out.push(`${site}/${folder}/${name}${entry.slash * 2 > entry.count ? "/" : ""}`);
  }
  const dir = path.posix.dirname(file);
  const jekyll = path.posix.basename(file).match(/^(\d{4})-(\d{2})-(\d{2})-(.+)\.(md|markdown|html)$/);
  if (path.posix.basename(dir) === "_posts" && jekyll) out.push(`${site}/${jekyll[1]}/${jekyll[2]}/${jekyll[3]}/${jekyll[4]}.html`);
  const folder = path.posix.basename(dir);
  if (folder && !/^(_?posts|content|src|pages|\.)$/.test(folder)) out.push(`${site}/${folder}/${name}`);
  for (const usual of ["blog", "posts", "articles"]) out.push(`${site}/${usual}/${name}`);
  out.push(`${site}/${name}`);
  return [...new Set(out)];
}

/* ---------- Finding them ---------- */

export type LiveFinding = {
  piece: string;
  /** live: recorded now; unreadable: recorded now, but its words aren't in the page's HTML; not-found: published there, no page shows it; waiting and unknown: not yet, or couldn't tell. */
  outcome: "live" | "unreadable" | "not-found" | "waiting" | "unknown";
  url: string | null;
  note: string;
  /** Whether what's on record for the piece changed (a new state, or now live). */
  changed: boolean;
};

export type FindLiveOptions = {
  /** Sign-ins given by whoever runs the kit (then the environment's aren't read), as when publishing. */
  credentials?: PublishCredentials;
  /** How pages (and the sitemap) are read. */
  fetcher?: Fetcher;
  /** How WordPress, Webflow and GitHub are asked, and IndexNow told. */
  apiFetcher?: typeof fetch;
  now?: Date;
  /** Only these pieces. */
  pieces?: string[];
  /** Stop before the next piece or address once this time is reached (the rest are looked for next time). */
  until?: Date;
  /**
   * Where the site shows the articles its own code reads (from a content
   * API, say): an address with {slug} in it, such as
   * https://example.com/blog/{slug}, where {slug} is the draft's
   * `addressName`. Approved pieces sent nowhere are looked for there, from
   * the day they were approved.
   */
  articleAddress?: string;
};

const lastSent = (record: PublishRecord) =>
  SOURCES.map((source) => record.targets[source]?.at ?? "")
    .sort()
    .pop() ?? "";

/** Keeps what the look found in publish.json, when the piece has one; says whether that changed what was on record. */
const keep = (record: PublishRecord | null, check: Omit<LiveCheck, "at"> | null, workspace: string, now: Date) => {
  // An approved piece looked for at the site's article address has nothing on record until it's live.
  if (!record) return false;
  const before = record.liveCheck ?? null;
  const same = before && check ? before.outcome === check.outcome && before.note === check.note && before.url === check.url : before === check;
  if (!same) saveLiveCheck(workspace, record.piece, check, now);
  return !same;
};

/** The article address for a draft's slug: {slug} filled in with its address name. */
export function articleAddressFor(pattern: string, slug: string, id: string) {
  return pattern.split("{slug}").join(encodeURIComponent(addressName(slug, id)));
}

/**
 * For each piece sent to WordPress, Webflow or a repository and not live
 * yet: asks where it went, finds its page and checks it shows the
 * article; then records it as `answerkit published` does. What stands in
 * the way is kept in publish.json (`liveCheck`), changed only when it does.
 * With `articleAddress`, approved pieces sent nowhere are looked for at
 * their address there.
 */
export async function findLive(workspace: string, options: FindLiveOptions = {}): Promise<LiveFinding[]> {
  const now = options.now ?? new Date();
  const plan = loadPlan(workspace);
  if (!plan) return [];
  loadEnv();
  const site = loadWorkspace(workspace).profile.site;
  const since = now.getTime() - LOOK_DAYS * 86_400_000;
  const wanted = (id: string) => !options.pieces || options.pieces.includes(id);
  const records = allPublished(workspace);
  // An approved improvement changes a page whose address is known: that page is looked at, wherever the change went.
  const improving = new Set(plan.pieces.filter((piece) => piece.kind === "refresh" && improvementInfo(workspace, piece.id)).map((piece) => piece.id));
  const changes = plan.pieces
    .filter((piece) => improving.has(piece.id) && piece.status === "approved" && wanted(piece.id) && Date.parse(piece.updatedAt) >= since)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_PIECES);
  const sent: { record: PublishRecord | null; piece: string; at: string }[] = records
    .filter((record) => !record.live && wanted(record.piece) && !improving.has(record.piece))
    .filter((record) => plan.pieces.some((piece) => piece.id === record.piece && piece.status !== "dismissed"))
    .filter((record) => SOURCES.some((source) => record.targets[source] && Date.parse(record.targets[source]!.at) >= since))
    .map((record) => ({ record, piece: record.piece, at: lastSent(record) }));
  const pattern = options.articleAddress?.includes("{slug}") ? options.articleAddress : null;
  const atAddress: typeof sent = pattern
    ? plan.pieces
        .filter((piece) => piece.status === "approved" && !improving.has(piece.id) && wanted(piece.id) && Date.parse(piece.updatedAt) >= since)
        .map((piece) => ({ piece: piece.id, at: piece.updatedAt, record: records.find((record) => record.piece === piece.id) ?? null }))
        .filter((item) => !item.record?.live && !SOURCES.some((source) => item.record?.targets[source]))
    : [];
  // The most recently sent (or approved) first: an older one that never goes live doesn't keep a new one waiting.
  const pending = [...sent, ...atAddress].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_PIECES);
  const findings: LiveFinding[] = [];
  const late = () => Boolean(options.until && Date.now() >= options.until.getTime());
  for (const { id } of changes) {
    if (late()) break;
    const url = improvementInfo(workspace, id)!.page;
    const check = await checkImproved(workspace, id, url, { site, fetcher: options.fetcher });
    if (check.shows) {
      findings.push(await recordLive(workspace, id, check, { date: localDay(now), now, apiFetcher: options.apiFetcher }));
      continue;
    }
    findings.push({ piece: id, outcome: "waiting", url: null, note: check.note, changed: keep(records.find((record) => record.piece === id) ?? null, { outcome: "waiting", url: null, note: check.note }, workspace, now) });
  }
  for (const { record: kept, piece: id } of pending) {
    if (late()) break;
    let article: Article;
    try {
      article = articleOf(workspace, id);
    } catch {
      continue;
    }
    if (!kept || !SOURCES.some((source) => kept.targets[source])) {
      // Approved, and read by the site's own code: its page is at the article address once the site has it.
      const url = articleAddressFor(pattern!, article.slug, id);
      const check = await checkLivePage(url, { site, article, fetcher: options.fetcher ?? fetchPage });
      if (check.shows) {
        findings.push(await recordLive(workspace, id, check, { date: localDay(now), now, apiFetcher: options.apiFetcher }));
        continue;
      }
      const note = `not on the site yet: ${check.note}`;
      findings.push({ piece: id, outcome: "waiting", url: null, note, changed: keep(kept, { outcome: "waiting", url: null, note }, workspace, now) });
      continue;
    }
    const record = kept;
    const asking: Asking = { site, article, credentials: options.credentials, apiFetcher: options.apiFetcher ?? fetch, fetcher: options.fetcher ?? fetchPage, workspace };
    const answers: Answer[] = [];
    for (const source of SOURCES) {
      const sent = record.targets[source as Target];
      if (!sent) continue;
      try {
        answers.push(await (source === "wordpress" ? askWordPress : source === "webflow" ? askWebflow : askRepo)(sent, asking));
      } catch (error) {
        answers.push({ state: "unknown", from: source, note: `${source === "repo" ? "GitHub" : source === "wordpress" ? "WordPress" : "Webflow"} couldn't be asked (${(error as Error).message})` });
      }
    }
    const published = answers.filter((answer): answer is Extract<Answer, { state: "published" }> => answer.state === "published");
    if (!published.length) {
      const outcome = answers.some((answer) => answer.state === "waiting") ? "waiting" : "unknown";
      const note = answers.map((answer) => answer.note).join("; ");
      findings.push({ piece: record.piece, outcome, url: null, note, changed: keep(record, { outcome, url: null, note }, workspace, now) });
      continue;
    }
    let found: { check: PageCheck; answer: (typeof published)[number] } | null = null;
    let firstNote: string | null = null;
    const tried = new Set<string>();
    let cut = false;
    for (const answer of published) {
      for (const url of answer.urls) {
        if (tried.has(url) || tried.size >= MAX_CANDIDATES) continue;
        if (tried.size && late()) {
          cut = true;
          break;
        }
        tried.add(url);
        const check = await checkLivePage(url, { site, article, fetcher: asking.fetcher });
        if (check.shows) {
          found = { check, answer };
          break;
        }
        firstNote ??= check.note;
      }
      if (found || cut) break;
    }
    // Out of time before every address was tried: nothing is concluded until the next look.
    if (!found && cut) break;
    if (!found) {
      const note = `${published.map((answer) => answer.note).join(" and ")}, but ${tried.size ? (tried.size === 1 ? firstNote : `no page showed it at the ${tried.size} addresses tried (first: ${firstNote})`) : "its address isn't known"}. Give the address it's live at`;
      findings.push({ piece: record.piece, outcome: "not-found", url: null, note, changed: keep(record, { outcome: "not-found", url: null, note }, workspace, now) });
      continue;
    }
    const today = localDay(now);
    const date = found.answer.date && found.answer.date <= today ? found.answer.date : today;
    findings.push(await recordLive(workspace, record.piece, found.check, { date, now, apiFetcher: options.apiFetcher }));
  }
  return findings;
}

/** Records a page found or given as live: the record as `answerkit published` writes it, and a note when crawlers can't read the article. */
async function recordLive(workspace: string, id: string, check: PageCheck, options: { date: string; now: Date; apiFetcher?: typeof fetch }): Promise<LiveFinding> {
  saveLiveCheck(workspace, id, null, options.now);
  const saved = await markPublished(workspace, id, check.url, { date: options.date, fetcher: options.apiFetcher, now: options.now });
  if (!check.readable) {
    saveLiveCheck(workspace, id, { outcome: "unreadable", url: check.url, note: check.note }, options.now);
    return { piece: id, outcome: "unreadable", url: saved.live!.url, note: check.note, changed: true };
  }
  return { piece: id, outcome: "live", url: saved.live!.url, note: check.note, changed: true };
}

/**
 * An address given by hand (the owner, or someone who plans the content):
 * checked as a found one is, and recorded only if the page shows the
 * article. Throws a PublishError saying why not.
 */
export async function confirmLive(workspace: string, id: string, url: string, options: { fetcher?: Fetcher; apiFetcher?: typeof fetch; now?: Date; date?: string } = {}): Promise<LiveFinding> {
  const now = options.now ?? new Date();
  const piece = loadPlan(workspace)?.pieces.find((item) => item.id === id);
  if (!piece) throw new PublishError(`There's no piece called ${id} in the plan.`);
  if (piece.status !== "approved" && piece.status !== "published") throw new PublishError("Only an approved piece can be live.");
  const site = loadWorkspace(workspace).profile.site;
  const improves = improvementInfo(workspace, id);
  if (improves) {
    const check = await checkImproved(workspace, id, url.trim() || improves.page, { site, fetcher: options.fetcher });
    if (!check.shows) throw new PublishError(check.note);
    return recordLive(workspace, id, check, { date: options.date ?? localDay(now), now, apiFetcher: options.apiFetcher });
  }
  const article = articleOf(workspace, id);
  const check = await checkLivePage(url.trim(), { site, article, fetcher: options.fetcher ?? fetchPage });
  if (!check.shows) throw new PublishError(check.note);
  return recordLive(workspace, id, check, { date: options.date ?? localDay(now), now, apiFetcher: options.apiFetcher });
}
