import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseDocument } from "yaml";
import { chartsInMarkdown, imageMarkdown } from "../images/images.ts";

/**
 * The repository target: the piece as a Markdown (or MDX) file in the
 * site's repository, matching the posts already there, on a branch of its
 * own, with a draft pull request. The work happens in a temporary git
 * worktree, so the owner's checkout (its branch, its uncommitted work) is
 * never touched.
 *
 * Its cover and charts go in the same commit, as PNG files, where the
 * site's posts keep their images (the folder, and a folder per post or
 * one shared), with the cover named in the post's header by the key the
 * posts use (image, cover, heroImage, cover: image: and so on) and each
 * chart after its table. A site whose posts have no images gets them in
 * its public folder (public/ or static/, or assets/ for Jekyll) under
 * images/<slug>/, named as `image:` in the header (imageConventions).
 */

export class RepoError extends Error {}

const git = (cwd: string, args: string[]) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
const out = (result: ReturnType<typeof git>) => result.stdout.trim();
const realPath = (target: string) => {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return path.resolve(target);
  }
};

export type RepoConventions = {
  dir: string;
  extension: "md" | "mdx";
  /** Keys the existing posts' frontmatter uses, by role. */
  keys: { title: string; description: string | null; date: string | null; slug: string | null; draft: string | null };
  /** Whether existing posts repeat the title as a # heading in the body. */
  headingInBody: boolean;
  jekyll: boolean;
  samples: number;
  /** The posts read (up to 8). */
  posts: string[];
};

/** Every file git tracks in the checkout, by its path in the repository. */
const trackedFiles = (root: string) => out(git(root, ["ls-files"])).split("\n").filter(Boolean);

export const ROLE_KEYS = {
  description: ["description", "excerpt", "summary", "metaDescription", "meta_description"],
  date: ["date", "pubDate", "publishDate", "published", "publishedAt", "published_at"],
  slug: ["slug", "permalink"],
  draft: ["draft"],
};

/** Where the site keeps its posts, and how they are written. */
export function repoConventions(root: string, contentDir?: string): RepoConventions {
  const tracked = out(git(root, ["ls-files", "*.md", "*.mdx"]))
    .split("\n")
    .filter((file) => file && file.includes("/") && !/(^|\/)(node_modules|\.github|docs?|\.changeset)\//i.test(file) && !/(^|\/)(README|CHANGELOG|LICENSE|CONTRIBUTING)[^/]*$/i.test(file));
  let dir = contentDir?.replace(/\\/g, "/").replace(/^\.?\/|\/$/g, "");
  if (!dir) {
    const counts = new Map<string, number>();
    for (const file of tracked) counts.set(path.posix.dirname(file), (counts.get(path.posix.dirname(file)) ?? 0) + 1);
    const ranked = [...counts.entries()].filter(([folder]) => /(blog|posts?|articles?|guides?|content|news|insights|resources)/i.test(folder)).sort((a, b) => b[1] - a[1]);
    dir = ranked[0]?.[0] ?? "content/answerkit";
  }
  const siblings = tracked.filter((file) => path.posix.dirname(file) === dir);
  const extension = siblings.filter((file) => file.endsWith(".mdx")).length > siblings.length / 2 ? "mdx" : "md";
  const keys = new Set<string>();
  let headings = 0;
  for (const file of siblings.slice(0, 8)) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    if (header) {
      const value = parseDocument(header[1]).toJS();
      if (value && typeof value === "object") for (const key of Object.keys(value)) keys.add(key);
    }
    if (/^\s*#\s+\S/.test(text.slice(header?.[0].length ?? 0).trimStart())) headings++;
  }
  const pick = (names: string[]) => names.find((name) => keys.has(name)) ?? null;
  const samples = Math.min(siblings.length, 8);
  return {
    dir,
    extension,
    keys: {
      title: "title",
      description: samples ? pick(ROLE_KEYS.description) : "description",
      date: samples ? pick(ROLE_KEYS.date) : "date",
      slug: samples ? pick(ROLE_KEYS.slug) : "slug",
      draft: samples ? pick(ROLE_KEYS.draft) : null,
    },
    headingInBody: samples ? headings > samples / 2 : true,
    jekyll: /(^|\/)_posts$/.test(dir),
    samples,
    posts: siblings.slice(0, 8),
  };
}

/* ---------- Where the posts keep their images ---------- */

const IMAGE_FILE = /\.(png|jpe?g|webp|gif|avif|svg)(?:[?#].*)?$/i;
const COVER_KEY = /image|cover|hero|thumbnail|banner|featured|picture|photo|social|teaser|header|og/i;
/** Folders sites serve at their root: Next.js, Astro and Vite's public/, Hugo and Docusaurus's static/, the root itself (Jekyll), Hexo's source/. */
const SERVED_FROM = ["public", "static", "", "source"];

export type ImageConventions = {
  /** The repository folder this post's images go in. */
  folder: string;
  /** How the post refers to that folder: as the site serves it (/images/blog/post) or from the post (./images). */
  link: string;
  /** Before each file's name: "" in a folder of the post's own, "<slug>-" in a shared one. */
  prefix: string;
  /** The header key naming the cover (a path for a key inside another, as in cover: image:), and whether it holds a list (Hugo's images:). */
  coverKey: string[];
  coverList: boolean;
  /** The header key for the cover's alt text, when the posts have one. */
  altKey: string[] | null;
  /** The folder: found from the posts' own images, or the fallback when no post has one in the repository. */
  found: "posts" | "fallback";
  /** Whether a post's header names its cover (else the key is `image`). */
  keyFound: boolean;
};

type HeaderImage = { key: string[]; list: boolean; value: string; alt: string[] | null };

const squash = (key: string) => key.toLowerCase().replace(/[-_]/g, "");
/** The alt key beside an image key: heroImageAlt, image_alt, cover: alt: and the like. */
function altBeside(object: Record<string, unknown>, name: string, nested: boolean) {
  return Object.keys(object).find((key) => key !== name && ([`${squash(name)}alt`, `${squash(name)}alttext`].includes(squash(key)) || (nested && squash(key) === "alt"))) ?? null;
}

/** The images a post's header names: keys like image, cover or heroImage holding an image's path, at the top or one level in. */
export function headerImages(header: unknown): HeaderImage[] {
  const found: HeaderImage[] = [];
  if (!header || typeof header !== "object" || Array.isArray(header)) return found;
  const top = header as Record<string, unknown>;
  for (const [name, value] of Object.entries(top)) {
    if (!COVER_KEY.test(name)) continue;
    if (typeof value === "string" && IMAGE_FILE.test(value)) {
      const alt = altBeside(top, name, false);
      found.push({ key: [name], list: false, value, alt: alt ? [alt] : null });
    } else if (Array.isArray(value) && typeof value[0] === "string" && IMAGE_FILE.test(value[0])) {
      found.push({ key: [name], list: true, value: value[0], alt: null });
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      const inner = value as Record<string, unknown>;
      for (const [key, innerValue] of Object.entries(inner)) {
        if (typeof innerValue !== "string" || !IMAGE_FILE.test(innerValue) || !/image|src|url|file|path/i.test(key)) continue;
        const alt = altBeside(inner, key, true);
        found.push({ key: [name, key], list: false, value: innerValue, alt: alt ? [name, alt] : null });
        break;
      }
    }
  }
  return found;
}

/** A post's name without its date (Jekyll) or, for an index.md, its folder's name. */
const postStem = (post: string) => {
  const base = path.posix.basename(post).replace(/\.mdx?$/i, "");
  return (base === "index" ? path.posix.basename(path.posix.dirname(post)) : base).replace(/^\d{4}-\d{2}-\d{2}-/, "");
};

/** An image a post refers to, as a file in the repository: how the post wrote it (from the site's root or from the post) and which folder serves it. */
function resolveImage(reference: string, post: string, tracked: Set<string>) {
  const clean = reference.trim().replace(/[?#].*$/, "");
  if (!clean || /^([a-z][a-z0-9+.-]*:)?\/\//i.test(clean) || /^data:/i.test(clean)) return null;
  if (clean.startsWith("/")) {
    for (const root of SERVED_FROM) {
      const file = root ? `${root}${clean}` : clean.slice(1);
      if (tracked.has(file)) return { file, served: root, lead: "/", dot: false };
    }
    return null;
  }
  const beside = path.posix.normalize(path.posix.join(path.posix.dirname(post), clean));
  if (!beside.startsWith("..") && tracked.has(beside)) return { file: beside, served: null, lead: "", dot: clean.startsWith("./") };
  for (const root of SERVED_FROM) {
    const file = root ? `${root}/${clean}` : clean;
    if (tracked.has(file)) return { file, served: root, lead: "", dot: false };
  }
  return null;
}

/**
 * Where a new post's images go and how it names its cover, from the posts
 * already there: the folder their images are in (a folder per post when
 * each post's images sit in a folder named after it), whether they write
 * the address from the site's root or from the post, and the header key
 * for the cover (and its alt text). With no image to copy, the fallback:
 * the site's public folder (public/, static/, or assets/ for Jekyll),
 * images/<slug>/, from the root; or, with none, images/<slug>/ beside the
 * posts; the cover as `image:`.
 */
export function imageConventions(root: string, conventions: RepoConventions, postFile: string, slugName: string): ImageConventions {
  const tracked = new Set(trackedFiles(root));
  const keys = new Map<string, { image: HeaderImage; count: number }>();
  const places = new Map<string, { base: string; perPost: boolean; served: string | null; lead: string; dot: boolean; count: number }>();
  for (const post of conventions.posts) {
    let text: string;
    try {
      text = fs.readFileSync(path.join(root, post), "utf8");
    } catch {
      continue;
    }
    const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    const fromHeader = header ? headerImages(parseDocument(header[1]).toJS()) : [];
    for (const image of fromHeader.slice(0, 1)) {
      const id = JSON.stringify([image.key, image.list, image.alt]);
      keys.set(id, { image, count: (keys.get(id)?.count ?? 0) + 1 });
    }
    const body = text.slice(header?.[0].length ?? 0);
    const references = [
      ...fromHeader.map((image) => image.value),
      ...[...body.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)].map((match) => match[1]),
      ...[...body.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)].map((match) => match[1]),
    ];
    for (const reference of references) {
      const found = resolveImage(reference, post, tracked);
      if (!found) continue;
      const dir = path.posix.dirname(found.file);
      const perPost = path.posix.basename(dir) === postStem(post);
      const place = { base: perPost ? path.posix.dirname(dir) : dir, perPost, served: found.served, lead: found.lead, dot: found.dot };
      const id = JSON.stringify(place);
      places.set(id, { ...place, count: (places.get(id)?.count ?? 0) + 1 });
    }
  }
  const most = <T extends { count: number }>(map: Map<string, T>) => [...map.values()].sort((a, b) => b.count - a.count)[0] ?? null;
  const key = most(keys)?.image ?? null;
  let place = most(places);
  const found = place ? "posts" : "fallback";
  if (!place) {
    const has = (folder: string) => [...tracked].some((file) => file.startsWith(`${folder}/`));
    const served = has("public") ? "public" : has("static") ? "static" : conventions.jekyll || tracked.has("_config.yml") ? "" : null;
    place = served === null
      ? { base: `${conventions.dir}/images`, perPost: true, served: null, lead: "", dot: true, count: 0 }
      : { base: served ? `${served}/images` : "assets/images", perPost: true, served, lead: "/", dot: false, count: 0 };
  }
  const folder = place.perPost ? `${place.base}/${slugName}` : place.base;
  let link: string;
  if (place.served !== null) link = `${place.lead}${place.served ? folder.slice(place.served.length + 1) : folder}`;
  else {
    const relative = path.posix.relative(path.posix.dirname(postFile), folder);
    link = relative === "" ? "." : place.dot && !relative.startsWith("..") ? `./${relative}` : relative;
  }
  return { folder, link, prefix: place.perPost ? "" : `${slugName}-`, coverKey: key?.key ?? ["image"], coverList: key?.list ?? false, altKey: key?.alt ?? null, found, keyFound: Boolean(key) };
}

const yamlValue = (value: string) => JSON.stringify(value);

type RepoPage = { title: string; description: string; slug: string; date: string; body: string; heading: string | null };
/** The cover as the post's header names it. */
export type HeaderCover = { key: string[]; list: boolean; value: string; altKey: string[] | null; alt: string };

/** Where the post goes: the posts' folder, the date first for Jekyll. */
export const postPath = (conventions: RepoConventions, page: Pick<RepoPage, "slug" | "date">) =>
  `${conventions.dir}/${conventions.jekyll ? `${page.date}-` : ""}${page.slug.split("/").filter(Boolean).pop() || "page"}.${conventions.extension}`;

/** The cover's lines for the header: a key of its own (or a list), or a key inside another with its alt text beside it. */
function coverLines(cover: HeaderCover) {
  const value = cover.list ? `[${yamlValue(cover.value)}]` : yamlValue(cover.value);
  if (cover.key.length === 1) return [`${cover.key[0]}: ${value}`, ...(cover.altKey?.length === 1 ? [`${cover.altKey[0]}: ${yamlValue(cover.alt)}`] : [])];
  return [`${cover.key[0]}:`, `  ${cover.key[1]}: ${value}`, ...(cover.altKey?.length === 2 && cover.altKey[0] === cover.key[0] ? [`  ${cover.altKey[1]}: ${yamlValue(cover.alt)}`] : [])];
}

/** The file the repository gets: the existing posts' frontmatter keys (and the cover, named the way they name theirs), then the body. */
export function repoFile(conventions: RepoConventions, page: RepoPage & { cover?: HeaderCover | null }) {
  const lines = ["---", `${conventions.keys.title}: ${yamlValue(page.title)}`];
  if (conventions.keys.description && page.description) lines.push(`${conventions.keys.description}: ${yamlValue(page.description)}`);
  if (conventions.keys.date) lines.push(`${conventions.keys.date}: ${page.date}`);
  if (conventions.keys.slug) lines.push(`${conventions.keys.slug}: ${yamlValue(page.slug)}`);
  if (page.cover) lines.push(...coverLines(page.cover));
  if (conventions.keys.draft) lines.push(`${conventions.keys.draft}: true`);
  lines.push("---", "");
  const body = conventions.headingInBody ? page.body.trimStart() : page.body.replace(/^\s*#\s+[^\n]*\n+/, "");
  return { file: postPath(conventions, page), text: `${lines.join("\n")}\n${body.replace(/\s*$/, "")}\n` };
}

export type RepoPublish = {
  root: string;
  base: string;
  branch: string;
  file: string;
  commit: string;
  pushed: boolean;
  pullRequest: { url: string; draft: boolean } | null;
  compareUrl: string | null;
  note: string | null;
  conventions: RepoConventions;
  /** With images only: each one's file in the repository, and how the post refers to it. */
  images?: { file: string; kind: "cover" | "chart"; path: string; link: string }[];
  imageNote?: string | null;
};

/** A PNG copy for a Markdown post, with what it shows. */
export type RepoImage = { file: string; kind: "cover" | "chart"; alt: string; table?: number; png: Buffer; pngName: string };

/** Where a repository lives: GitHub, GitLab (gitlab.com, or a server named gitlab.*) or Bitbucket Cloud, with its path there. */
export type RepoHost = { host: "github" | "gitlab" | "bitbucket"; origin: string; path: string };

/** The host of a remote's address (https or ssh); null for any other (a folder, another git host). */
export function repoHost(remote: string): RepoHost | null {
  const match = remote.trim().match(/^(?:(?:https?|ssh|git):\/\/)?(?:[^@/\s]+@)?([A-Za-z0-9.-]+\.[A-Za-z]{2,})(?::\d+)?[:/]+(.+?)(?:\.git)?\/*$/);
  if (!match) return null;
  const name = match[1].toLowerCase();
  const parts = match[2].split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === ".." || !/^[\w.~-]+$/.test(part))) return null;
  const path = parts.join("/");
  if (name === "github.com" && parts.length === 2) return { host: "github", origin: "https://github.com", path };
  if (name === "bitbucket.org" && parts.length === 2) return { host: "bitbucket", origin: "https://bitbucket.org", path };
  if ((name === "gitlab.com" || name.startsWith("gitlab.")) && parts.length >= 2) return { host: "gitlab", origin: `https://${name}`, path };
  return null;
}

/** A token for each git host the kit opens pull requests (merge requests on GitLab) on. */
export type RepoTokens = { github?: string; gitlab?: string; bitbucket?: string; /** With an Atlassian API token: the account's email (Basic sign-in); else the token is sent as a bearer token. */ bitbucketEmail?: string };

type GivenTokens = { github?: { token: string } | null; gitlab?: { token: string } | null; bitbucket?: { token: string } | null } | null | undefined;

/**
 * Each host's token: those a caller gives (a service publishing for many
 * sites; then the only ones used), else GITHUB_TOKEN, GITLAB_TOKEN and
 * BITBUCKET_TOKEN (with BITBUCKET_EMAIL for an Atlassian API token) from
 * the environment.
 */
export function repoTokens(given?: GivenTokens): RepoTokens {
  if (given) return { github: given.github?.token || undefined, gitlab: given.gitlab?.token || undefined, bitbucket: given.bitbucket?.token || undefined };
  const env = (name: string) => process.env[name]?.trim() || undefined;
  return { github: env("GITHUB_TOKEN"), gitlab: env("GITLAB_TOKEN"), bitbucket: env("BITBUCKET_TOKEN"), bitbucketEmail: env("BITBUCKET_EMAIL") };
}

/** A token given as a string is GitHub's (as before GitLab and Bitbucket). */
const asTokens = (token: string | RepoTokens | undefined): RepoTokens => (typeof token === "string" ? { github: token || undefined } : (token ?? {}));

/** Creates the branch and commit in a temporary worktree, then (if asked) pushes and opens a draft pull request. */
export async function publishToRepo(params: {
  repoPath: string;
  contentDir?: string;
  base?: string;
  branch: string;
  page: { title: string; description: string; slug: string; date: string; body: string; heading: string | null };
  push: boolean;
  pullRequest: { title: string; body: string };
  /** The host's token (a string is GitHub's), for the pull request (a merge request on GitLab). */
  token?: string | RepoTokens;
  fetcher?: typeof fetch;
  /** This piece already went to this branch: use it as it is (to push it, or open its pull request). */
  reuse?: boolean;
  /** A file to write instead of a post in the site's Markdown conventions (a static HTML page). */
  file?: { path: string; text: string };
  /** More files in the same commit, such as the page's images. */
  extra?: { path: string; text: string | Buffer }[];
  /** For a Markdown post: its cover and charts, put where the posts keep theirs (imageConventions). */
  images?: RepoImage[];
}): Promise<RepoPublish> {
  const { root, base, startPoint } = resolveRepo(params.repoPath, params.base);
  const branchExists = git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${params.branch}`]).status === 0;
  if (branchExists && !params.reuse) {
    throw new RepoError(`The branch ${params.branch} already exists in ${root}. Delete it, or publish under another name.`);
  }
  const conventions = repoConventions(root, params.contentDir);
  // A Markdown post's images: where the posts keep theirs, the cover in the header, each chart after its table.
  let extra = params.extra ?? [];
  let page: RepoPage & { cover?: HeaderCover | null } = params.page;
  let images: RepoPublish["images"];
  let imageNote: string | null = null;
  const pullRequest = { ...params.pullRequest };
  if (!params.file && params.images?.length) {
    const post = postPath(conventions, params.page);
    const slugName = (params.page.slug.split("/").filter(Boolean).pop() || "page").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "page";
    const plan = imageConventions(root, conventions, post, slugName);
    images = params.images.map((image) => ({ file: image.file, kind: image.kind, path: `${plan.folder}/${plan.prefix}${image.pngName}`, link: `${plan.link}/${plan.prefix}${image.pngName}` }));
    extra = [...extra, ...params.images.map((image, index) => ({ path: images![index].path, text: image.png }))];
    const cover = params.images.findIndex((image) => image.kind === "cover");
    page = {
      ...params.page,
      body: chartsInMarkdown(
        params.page.body,
        params.images.flatMap((image, index) => (image.kind === "chart" && image.table !== undefined ? [{ table: image.table, markdown: imageMarkdown(image.alt, images![index].link) }] : [])),
      ),
      cover: cover >= 0 ? { key: plan.coverKey, list: plan.coverList, value: images[cover].link, altKey: plan.altKey, alt: params.images[cover].alt } : null,
    };
    const charts = images.filter((image) => image.kind === "chart").length;
    const key = `\`${plan.coverKey.join(".")}\``;
    const what = [cover >= 0 ? `the cover (named as ${key} in the header${plan.keyFound ? ", as the other posts name theirs" : ""})` : "", charts ? `${charts} chart${charts === 1 ? "" : "s"} (after ${charts === 1 ? "its table" : "their tables"})` : ""].filter(Boolean).join(" and ");
    const guesses = [
      plan.found === "fallback" ? `no post has its images in the repository, so they went ${plan.link.startsWith("/") ? "in the site's public folder" : "beside the posts"}` : "",
      cover >= 0 && !plan.keyFound ? `no post names a cover in its header, so it's ${key}` : "",
    ].filter(Boolean);
    imageNote = `Images: ${what}, in ${plan.folder}/${plan.found === "posts" ? ", where the other posts keep theirs" : ""}.${guesses.length ? ` A guess: ${guesses.join("; ")}. Move them or rename the key if the site expects otherwise.` : ""}`;
    pullRequest.body = `${pullRequest.body}\n\n${imageNote}`;
  }
  const { file, text } = params.file ? { file: params.file.path, text: params.file.text } : repoFile(conventions, page);
  if (!branchExists && git(root, ["cat-file", "-e", `${startPoint}:${file}`]).status === 0) {
    throw new RepoError(`${file} already exists in the repository. Change an existing page with \`answerkit refresh\` instead.`);
  }

  let commit = "";
  let pushed = false;
  if (branchExists) {
    // Already committed: push it if asked, then go on to the pull request.
    commit = out(git(root, ["rev-parse", `refs/heads/${params.branch}`]));
    if (params.push) {
      const result = git(root, ["push", "-u", "origin", params.branch]);
      if (result.status !== 0) throw new RepoError(`git push failed: ${(result.stderr || result.stdout).trim().split("\n").slice(-1)[0]}`);
      pushed = true;
    }
  }
  if (!branchExists) {
    ({ commit, pushed } = commitOnBranch(root, params.branch, startPoint, [{ path: file, text }, ...extra], [`Add "${params.page.title}" (draft from Answerkit)`, "Not for merging until the owner approves it."], params.push));
  }
  const { opened, compareUrl, note } = await openPullRequest(root, base, params.branch, pushed, pullRequest, params.token, params.fetcher);
  return { root, base, branch: params.branch, file, commit, pushed, pullRequest: opened, compareUrl, note, conventions, ...(images ? { images, imageNote } : {}) };
}

/* ---------- Shared by posts and fixes ---------- */

/** The repository's root, the branch changes go on top of, and the commit to start from (origin's copy when there is one). */
function resolveRepo(repoPath: string, base?: string) {
  const inside = git(repoPath, ["rev-parse", "--show-toplevel"]);
  if (inside.status !== 0) throw new RepoError(`${repoPath} isn't in a git repository.`);
  const root = realPath(out(inside));
  const name = base ?? (out(git(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])).replace(/^origin\//, "") || out(git(root, ["branch", "--show-current"])) || "main");
  const startPoint = git(root, ["rev-parse", "--verify", "--quiet", `origin/${name}`]).status === 0 ? `origin/${name}` : name;
  return { root, base: name, startPoint };
}

/** Writes the files on a new branch in a temporary worktree (the owner's checkout is never touched), commits, and pushes if asked. */
function commitOnBranch(root: string, branch: string, startPoint: string, files: { path: string; text: string | Buffer }[], message: string[], push: boolean) {
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-publish-"));
  fs.rmSync(worktree, { recursive: true, force: true });
  const added = git(root, ["worktree", "add", "-q", "-b", branch, worktree, startPoint]);
  if (added.status !== 0) throw new RepoError(`Couldn't make a worktree: ${added.stderr.trim().split("\n")[0]}`);
  try {
    for (const item of files) {
      fs.mkdirSync(path.dirname(path.join(worktree, item.path)), { recursive: true });
      fs.writeFileSync(path.join(worktree, item.path), item.text);
    }
    const steps: string[][] = [
      ["add", "--", ...files.map((item) => item.path)],
      ["commit", "-q", ...message.flatMap((part) => ["-m", part])],
    ];
    for (const step of steps) {
      const result = git(worktree, step);
      if (result.status !== 0) throw new RepoError(`git ${step[0]} failed: ${(result.stderr || result.stdout).trim().split("\n")[0]}`);
    }
    const commit = out(git(worktree, ["rev-parse", "HEAD"]));
    let pushed = false;
    if (push) {
      const result = git(worktree, ["push", "-u", "origin", branch]);
      if (result.status !== 0) throw new RepoError(`git push failed: ${(result.stderr || result.stdout).trim().split("\n").slice(-1)[0]}`);
      pushed = true;
    }
    return { commit, pushed };
  } finally {
    git(root, ["worktree", "remove", "--force", worktree]);
    fs.rmSync(worktree, { recursive: true, force: true });
  }
}

type Opened = { opened: RepoPublish["pullRequest"]; compareUrl: string | null; note: string | null };

/**
 * Opens the draft pull request for a pushed branch: on GitHub through its
 * API with a token, else GitHub's gh, else a link to open it; on GitLab a
 * draft merge request, and on Bitbucket a draft pull request, through
 * their APIs with a token, else a link.
 */
async function openPullRequest(root: string, base: string, branch: string, pushed: boolean, pullRequest: { title: string; body: string }, token?: string | RepoTokens, fetcher?: typeof fetch): Promise<Opened> {
  const tokens = asTokens(token);
  const params = { branch, token: tokens.github, fetcher };
  let opened: RepoPublish["pullRequest"] = null;
  let compareUrl: string | null = null;
  let note: string | null = null;
  const remote = repoHost(out(git(root, ["remote", "get-url", "origin"])));
  if (pushed && remote?.host === "gitlab") return openMergeRequest(remote, base, branch, pullRequest, tokens.gitlab, fetcher ?? fetch);
  if (pushed && remote?.host === "bitbucket") return openBitbucketPullRequest(remote, base, branch, pullRequest, tokens, fetcher ?? fetch);
  const github = remote?.host === "github" ? { owner: remote.path.split("/")[0], repo: remote.path.split("/")[1] } : null;
  if (pushed && github) {
    compareUrl = `https://github.com/${github.owner}/${github.repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(params.branch)}?expand=1`;
    if (params.token) {
      const fetcher = params.fetcher ?? fetch;
      const create = async (draft: boolean) =>
        fetcher(`https://api.github.com/repos/${github.owner}/${github.repo}/pulls`, {
          method: "POST",
          headers: { Authorization: `Bearer ${params.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
          body: JSON.stringify({ title: draft ? pullRequest.title : `Draft: ${pullRequest.title}`, head: params.branch, base, body: pullRequest.body, draft }),
        });
      let response = await create(true);
      let body = (await response.json().catch(() => ({}))) as { html_url?: string; message?: string; errors?: { message?: string }[] };
      if (response.status === 422 && /already exists/i.test(JSON.stringify(body))) {
        // Sent before: point at the pull request that's open.
        const open = await fetcher(`https://api.github.com/repos/${github.owner}/${github.repo}/pulls?head=${encodeURIComponent(`${github.owner}:${params.branch}`)}&state=open`, {
          headers: { Authorization: `Bearer ${params.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
        });
        const list = (await open.json().catch(() => [])) as { html_url?: string; draft?: boolean }[];
        if (Array.isArray(list) && list[0]?.html_url) opened = { url: list[0].html_url, draft: Boolean(list[0].draft) };
      } else if (response.status === 422 && /draft/i.test(JSON.stringify(body))) {
        // Draft pull requests need a paid plan on private repositories: open an ordinary one, marked as a draft in its title.
        response = await create(false);
        body = (await response.json().catch(() => ({}))) as typeof body;
        note = "This repository doesn't support draft pull requests (they need a paid GitHub plan on private repositories), so it is an ordinary pull request titled \"Draft:\". Don't merge it until the owner approves.";
        if (response.ok && body.html_url) opened = { url: body.html_url, draft: false };
      } else if (response.ok && body.html_url) {
        opened = { url: body.html_url, draft: true };
      }
      if (!opened) {
        const reasons = (body.errors ?? []).map((error) => error.message).filter(Boolean).join("; ");
        const hint = /refs are readable/i.test(reasons) ? " The token needs Contents: read-only as well as Pull requests: read and write." : response.status === 404 ? " The token can't see this repository: add it under the token's Repository access." : "";
        note = `GitHub didn't open the pull request (${response.status}: ${body.message ?? "no reason given"}${reasons ? `: ${reasons}` : ""}).${hint} Open it from ${compareUrl}`;
      }
    } else if (spawnSync("gh", ["--version"], { windowsHide: true }).status === 0) {
      const created = spawnSync("gh", ["pr", "create", "--draft", "--base", base, "--head", params.branch, "--title", pullRequest.title, "--body", pullRequest.body], { cwd: root, encoding: "utf8", windowsHide: true });
      // Opened before (a branch the kit keeps current): gh names the pull request that's open.
      const url = created.stdout.match(/https:\/\/github\.com\/\S+\/pull\/\d+/)?.[0] ?? (/already exists/i.test(created.stderr) ? created.stderr.match(/https:\/\/github\.com\/\S+\/pull\/\d+/)?.[0] : undefined);
      if (created.status === 0 && url) opened = { url, draft: true };
      else note = `gh couldn't open the pull request (${(created.stderr || created.stdout).trim().split("\n")[0]}). Open it from ${compareUrl}`;
    } else {
      note = `Open the draft pull request from ${compareUrl} (or set GITHUB_TOKEN, or install GitHub's gh, for Answerkit to open it).`;
    }
  } else if (pushed) {
    note = "Pushed. This remote isn't on GitHub, GitLab or Bitbucket: open the pull request (or merge request) on your git host.";
  } else {
    note = `Committed on ${params.branch}, not pushed. Push it with --push, or: git -C "${root}" push -u origin ${params.branch}`;
  }
  return { opened, compareUrl, note };
}

const answerOf = async (response: Response) => {
  const text = await response.text().catch(() => "");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};
const messageOf = (body: unknown) => {
  const value = (body as { message?: unknown; error?: { message?: unknown } } | null)?.message ?? (body as { error?: { message?: unknown } } | null)?.error?.message;
  return (Array.isArray(value) ? value.join("; ") : typeof value === "string" ? value : value ? JSON.stringify(value) : "no reason given").slice(0, 300);
};
/** GitLab shows "Draft:" at the start of a title as a draft. */
const draftTitle = (title: string) => (/^draft:/i.test(title) ? title : `Draft: ${title}`);

/** A draft merge request on GitLab (its API), or the link to open one. */
async function openMergeRequest(remote: RepoHost, base: string, branch: string, pullRequest: { title: string; body: string }, token: string | undefined, fetcher: typeof fetch): Promise<Opened> {
  const compareUrl = `${remote.origin}/${remote.path}/-/merge_requests/new?${new URLSearchParams({ "merge_request[source_branch]": branch, "merge_request[target_branch]": base })}`;
  if (!token) return { opened: null, compareUrl, note: `Open the draft merge request from ${compareUrl} (or set GITLAB_TOKEN for Answerkit to open it).` };
  const api = `${remote.origin}/api/v4/projects/${encodeURIComponent(remote.path)}/merge_requests`;
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  const response = await fetcher(api, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ source_branch: branch, target_branch: base, title: draftTitle(pullRequest.title), description: pullRequest.body, remove_source_branch: true }),
  });
  const body = (await answerOf(response)) as { web_url?: string } | null;
  if (response.ok && body?.web_url) return { opened: { url: body.web_url, draft: true }, compareUrl, note: null };
  if (response.status === 409 || /already exists/i.test(JSON.stringify(body))) {
    // Sent before: point at the merge request that's open.
    const open = await fetcher(`${api}?state=opened&source_branch=${encodeURIComponent(branch)}`, { headers });
    const list = (await answerOf(open)) as { web_url?: string; draft?: boolean }[] | null;
    if (open.ok && Array.isArray(list) && list[0]?.web_url) return { opened: { url: list[0].web_url, draft: list[0].draft !== false }, compareUrl, note: null };
  }
  const hint =
    response.status === 401
      ? " The token wasn't accepted (expired or revoked)."
      : response.status === 403
        ? " The token can't open merge requests here: it needs the api scope and Developer access or more."
        : response.status === 404
          ? " The token can't see this project."
          : "";
  return { opened: null, compareUrl, note: `GitLab didn't open the merge request (${response.status}: ${messageOf(body)}).${hint} Open it from ${compareUrl}` };
}

/** A draft pull request on Bitbucket Cloud (its API), or the link to open one. */
async function openBitbucketPullRequest(remote: RepoHost, base: string, branch: string, pullRequest: { title: string; body: string }, tokens: RepoTokens, fetcher: typeof fetch): Promise<Opened> {
  const compareUrl = `https://bitbucket.org/${remote.path}/pull-requests/new?${new URLSearchParams({ source: branch, dest: base })}`;
  if (!tokens.bitbucket) return { opened: null, compareUrl, note: `Open the draft pull request from ${compareUrl} (or set BITBUCKET_TOKEN for Answerkit to open it).` };
  const api = `https://api.bitbucket.org/2.0/repositories/${remote.path}/pullrequests`;
  const authorization = tokens.bitbucketEmail ? `Basic ${Buffer.from(`${tokens.bitbucketEmail}:${tokens.bitbucket}`).toString("base64")}` : `Bearer ${tokens.bitbucket}`;
  const headers = { Authorization: authorization, Accept: "application/json" };
  const response = await fetcher(api, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ title: pullRequest.title, description: pullRequest.body, source: { branch: { name: branch } }, destination: { branch: { name: base } }, draft: true, close_source_branch: true }),
  });
  const body = (await answerOf(response)) as { links?: { html?: { href?: string } }; draft?: boolean } | null;
  if (response.ok && body?.links?.html?.href) return { opened: { url: body.links.html.href, draft: body.draft !== false }, compareUrl, note: null };
  if (response.status === 400 || response.status === 409) {
    // Sent before: point at the pull request that's open from this branch.
    const query = encodeURIComponent(`source.branch.name="${branch}" AND state="OPEN"`);
    const open = await fetcher(`${api}?q=${query}`, { headers });
    const list = (await answerOf(open)) as { values?: { links?: { html?: { href?: string } }; draft?: boolean }[] } | null;
    const found = open.ok ? list?.values?.[0] : undefined;
    if (found?.links?.html?.href) return { opened: { url: found.links.html.href, draft: found.draft !== false }, compareUrl, note: null };
  }
  const hint =
    response.status === 401
      ? " The token wasn't accepted (expired or revoked)."
      : response.status === 403
        ? " The token can't open pull requests here: it needs Pull requests: write."
        : response.status === 404
          ? " The token can't see this repository."
          : "";
  return { opened: null, compareUrl, note: `Bitbucket didn't open the pull request (${response.status}: ${messageOf(body)}).${hint} Open it from ${compareUrl}` };
}

/** The repository as its base branch has it: its files, and each file's text there (not the owner's checkout, which may differ). */
export type RepoSnapshot = {
  root: string;
  base: string;
  startPoint: string;
  files: string[];
  read(file: string): string | null;
  /** Files whose text contains this, among those matching the patterns (such as *.md). */
  grep(text: string, patterns: string[]): string[];
};

export function repoSnapshot(repoPath: string, base?: string): RepoSnapshot {
  const { root, base: name, startPoint } = resolveRepo(repoPath, base);
  const listed = git(root, ["ls-tree", "-r", "--name-only", startPoint]);
  if (listed.status !== 0) throw new RepoError(`Couldn't read ${startPoint} in ${root}: ${listed.stderr.trim().split("\n")[0]}`);
  return {
    root,
    base: name,
    startPoint,
    files: out(listed).split("\n").filter(Boolean),
    read: (file) => {
      const shown = git(root, ["show", `${startPoint}:${file}`]);
      return shown.status === 0 ? shown.stdout : null;
    },
    grep: (text, patterns) => {
      const found = git(root, ["grep", "-l", "-F", "-i", "-e", text, startPoint, "--", ...patterns]);
      return found.status === 0 ? out(found).split("\n").filter(Boolean).map((line) => line.slice(startPoint.length + 1)) : [];
    },
  };
}

export type RepoChange = { path: string; text: string };
/** A file the kit keeps as written, or (with `remove`) keeps out of the repository. */
export type RepoFile = RepoChange & { remove?: boolean };

/**
 * Changes files in the site's repository on a branch of their own, with a
 * draft pull request: for fixes, which may change files already there.
 */
export async function sendChangesToRepo(params: {
  repoPath: string;
  base?: string;
  branch: string;
  changes: { path: string; text: string | Buffer }[];
  message: string;
  /** The commit message's second line: what the change comes from. */
  from?: string;
  push: boolean;
  pullRequest: { title: string; body: string };
  token?: string | RepoTokens;
  fetcher?: typeof fetch;
}) {
  const { root, base, startPoint } = resolveRepo(params.repoPath, params.base);
  if (git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${params.branch}`]).status === 0) {
    throw new RepoError(`The branch ${params.branch} already exists in ${root}: this was sent before. Delete the branch to send it again.`);
  }
  const { commit, pushed } = commitOnBranch(root, params.branch, startPoint, params.changes, [params.message, `${params.from ?? "From Answerkit's site audit."} Not for merging until the owner approves it.`], params.push);
  const { opened, compareUrl, note } = await openPullRequest(root, base, params.branch, pushed, params.pullRequest, params.token, params.fetcher);
  return { root, base, branch: params.branch, files: params.changes.map((change) => change.path), commit, pushed, pullRequest: opened, compareUrl, note };
}

/* ---------- Files the kit keeps current (llms.txt) ---------- */

/** In the message of each commit the kit makes on a branch it keeps current: a branch holding only these can be rebuilt. */
export const KEPT_CURRENT = "Kept current by Answerkit.";

export type RepoUpdate = {
  root: string;
  base: string;
  /** "base": committed onto the base branch and pushed; "branch": on its own branch, for a pull request; "none": nothing to send; "held": someone else committed to the branch, so it was left alone. */
  mode: "base" | "branch" | "none" | "held";
  branch: string | null;
  /** The files this sent, and those the repository already had as written. */
  files: string[];
  unchanged: string[];
  commit: string | null;
  pushed: boolean;
  pullRequest: RepoPublish["pullRequest"];
  compareUrl: string | null;
  note: string | null;
};

/** Commits the files on top of `start` in a temporary detached worktree; returns the commit (no branch moves). */
function commitDetached(root: string, start: string, files: RepoFile[], message: string[]) {
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-keep-"));
  fs.rmSync(worktree, { recursive: true, force: true });
  const added = git(root, ["worktree", "add", "-q", "--detach", worktree, start]);
  if (added.status !== 0) throw new RepoError(`Couldn't make a worktree: ${added.stderr.trim().split("\n")[0]}`);
  try {
    for (const item of files) {
      if (item.remove) {
        fs.rmSync(path.join(worktree, item.path), { force: true });
        continue;
      }
      fs.mkdirSync(path.dirname(path.join(worktree, item.path)), { recursive: true });
      fs.writeFileSync(path.join(worktree, item.path), item.text);
    }
    for (const step of [["add", "-A", "--", ...files.map((item) => item.path)], ["commit", "-q", ...message.flatMap((part) => ["-m", part])]]) {
      const result = git(worktree, step);
      if (result.status !== 0) throw new RepoError(`git ${step[0]} failed: ${(result.stderr || result.stdout).trim().split("\n")[0]}`);
    }
    return out(git(worktree, ["rev-parse", "HEAD"]));
  } finally {
    git(root, ["worktree", "remove", "--force", worktree]);
    fs.rmSync(worktree, { recursive: true, force: true });
  }
}

/**
 * Keeps files in the site's repository as the kit writes them (llms.txt
 * and its companions). Files the base branch already has as written are
 * left alone. By default they go on a branch of their own with a draft
 * pull request, rebuilt from the base each time so it holds one commit,
 * the latest version. Once someone else commits to that branch it's left
 * alone, so their work is never overwritten. With `direct` (the
 * owner's `send: auto`) they're committed straight onto the base branch
 * and pushed, when pushing is allowed and the push goes through; else
 * they go as a pull request after all. The owner's checkout is never
 * touched.
 */
export async function updateFilesInRepo(params: {
  repoPath: string;
  base?: string;
  branch: string;
  files: RepoFile[];
  message: string;
  direct?: boolean;
  push: boolean;
  pullRequest: { title: string; body: string };
  token?: string | RepoTokens;
  fetcher?: typeof fetch;
}): Promise<RepoUpdate> {
  const first = resolveRepo(params.repoPath, params.base);
  const { root, base } = first;
  const hasOrigin = git(root, ["remote", "get-url", "origin"]).status === 0;
  // Pushing: start from what the remote has now (a fetch that fails, offline say, leaves what's known).
  if (params.push && hasOrigin) git(root, ["fetch", "-q", "--prune", "origin"]);
  const { startPoint } = resolveRepo(params.repoPath, params.base);
  const blob = (ref: string, file: string) => {
    const shown = git(root, ["show", `${ref}:${file}`]);
    return shown.status === 0 ? shown.stdout : null;
  };
  const as = (ref: string, file: RepoFile) => (file.remove ? blob(ref, file.path) === null : blob(ref, file.path) === file.text);
  const changed = params.files.filter((file) => !as(startPoint, file));
  const unchanged = params.files.filter((file) => !changed.includes(file)).map((file) => file.path);
  const result = (fields: Partial<RepoUpdate>): RepoUpdate => ({ root, base, mode: "none", branch: null, files: [], unchanged, commit: null, pushed: false, pullRequest: null, compareUrl: null, note: null, ...fields });
  if (!changed.length) return result({ note: `${base} already has ${unchanged.join(", ")} as written.` });
  const message = [params.message, KEPT_CURRENT];

  let fallback: string | null = null;
  if (params.direct) {
    if (params.push && hasOrigin && startPoint === `origin/${base}`) {
      const commit = commitDetached(root, startPoint, changed, message);
      const pushed = git(root, ["push", "-q", "origin", `${commit}:refs/heads/${base}`]);
      if (pushed.status === 0) return result({ mode: "base", files: changed.map((file) => file.path), commit, pushed: true, note: `Committed to ${base} and pushed.` });
      fallback = `It couldn't go straight onto ${base} (${(pushed.stderr || pushed.stdout).trim().split("\n").slice(-1)[0]}), so it went on a branch of its own.`;
    } else {
      fallback = `It goes straight onto ${base} only when it can be pushed${hasOrigin ? "" : " (the repository has no remote called origin)"}, so it went on a branch of its own.`;
    }
  }

  const branchRef = `refs/heads/${params.branch}`;
  const sha = (ref: string) => {
    const found = git(root, ["rev-parse", "--verify", "--quiet", ref]);
    return found.status === 0 ? out(found) : null;
  };
  const checkedOut = out(git(root, ["worktree", "list", "--porcelain"]))
    .split(/\n\n/)
    .find((block) => block.split("\n").includes(`branch ${branchRef}`));
  if (checkedOut) throw new RepoError(`The branch ${params.branch} is checked out in ${checkedOut.split("\n")[0].replace(/^worktree /, "")}. Switch that checkout to another branch, and run it again.`);
  const pushing = params.push && hasOrigin;
  const local = sha(branchRef);
  const remote = pushing ? sha(`refs/remotes/origin/${params.branch}`) : null;
  // The branch as it is: the remote's copy when pushing (one deleted there after its merge starts again), else the local one.
  const head = pushing ? remote : local;
  const othersOn = (ref: string) =>
    out(git(root, ["rev-list", `${startPoint}..${ref}`]))
      .split("\n")
      .filter(Boolean)
      .some((commit) => !out(git(root, ["log", "-1", "--format=%B", commit])).includes(KEPT_CURRENT));
  // Someone else committed to it: their work isn't overwritten.
  if ((head && othersOn(head)) || (local && local !== head && othersOn(local))) {
    return result({ mode: "held", branch: params.branch, note: `Someone else has committed to the branch ${params.branch}, so the kit leaves it as it is. Merge or close its pull request and delete the branch; the kit sends the next version after that.` });
  }
  if (head && changed.every((file) => as(head, file))) {
    return result({ mode: "branch", branch: params.branch, files: changed.map((file) => file.path), commit: head, pushed: pushing, note: `The branch ${params.branch} already has this version.${fallback ? ` ${fallback}` : ""}` });
  }
  // Built again from the base each time: the branch holds one commit, the latest version.
  const commit = commitDetached(root, startPoint, changed, message);
  const moved = git(root, ["update-ref", branchRef, commit]);
  if (moved.status !== 0) throw new RepoError(`Couldn't move the branch ${params.branch}: ${moved.stderr.trim().split("\n")[0]}`);
  let pushed = false;
  if (pushing) {
    // It replaces the kit's own commit there, and only if the remote still has what was read.
    const lease = remote ? [`--force-with-lease=${branchRef}:${remote}`] : [];
    const sent = git(root, ["push", "-q", ...lease, "origin", `${commit}:${branchRef}`]);
    if (sent.status !== 0) throw new RepoError(`git push failed: ${(sent.stderr || sent.stdout).trim().split("\n").slice(-1)[0]}`);
    pushed = true;
  }
  if (params.push && !hasOrigin) fallback = [fallback, "The repository has no remote called origin, so it's committed, not pushed."].filter(Boolean).join(" ");
  const { opened, compareUrl, note } = await openPullRequest(root, base, params.branch, pushed, params.pullRequest, params.token, params.fetcher);
  return result({ mode: "branch", branch: params.branch, files: changed.map((file) => file.path), commit, pushed, pullRequest: opened, compareUrl, note: [fallback, note].filter(Boolean).join(" ") || null });
}
