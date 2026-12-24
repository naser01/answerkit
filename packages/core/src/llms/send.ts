import fs from "node:fs";
import path from "node:path";
import { auditTarget, latestAudit } from "../audit/audit.ts";
import { loadEnv } from "../env.ts";
import type { AuditFetcher } from "../audit/http.ts";
import { httpFetcher } from "../audit/http.ts";
import { matchKey } from "../audit/order.ts";
import { latestCrawl } from "../audit/store.ts";
import { servedFolder } from "../fixes/site-files.ts";
import { allPublished } from "../publishing/publish.ts";
import type { CrawlResult } from "../audit/crawl.ts";
import { RepoError, repoTokens, updateFilesInRepo, type RepoFile, type RepoTokens, type RepoSnapshot, type RepoUpdate } from "../publishing/repo.ts";
import type { Settings } from "../workspace/formats.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { buildLlms, checkLlmsLinks, LLMS_DIR, LLMS_FILES, llmsChanges, saveLlms, siteRepository, type LinkCheck, type LlmsBuild, type LlmsChanges } from "./build.ts";
import { buildLlmsFull, type LlmsFull } from "./full.ts";
import { answerTestLine, latestAnswerTest } from "./answer-test.ts";
import { llmsLinks, parseLlms } from "./format.ts";
import { robotsForAi, type RobotsForAi } from "./robots.ts";
import { LIVE_FILES, LIVE_MARK, liveInstall, liveKitFile, liveKitFull, liveSetup, liveUpdate, NEXT_COPIES, type KitCollection, type LiveCollection, type LiveFramework, type LiveInstall } from "./serve.ts";
import { sendLlmsToWordPress, WORDPRESS_PLUGIN, type WordPressLlms } from "./wordpress.ts";

/* ---------------------------------------------------------------
   Keeping the site's llms.txt current: rebuilt after every crawl and
   every published piece, and, on a site whose code is in a repository,
   sent there: a draft pull request the kit updates as the site changes,
   or (with `llms: send: auto`) committed without asking. A site that
   makes its own llms.txt in code is left to it. Anywhere else the
   report says where to put the file.
   --------------------------------------------------------------- */

export const LLMS_BRANCH = "answerkit/llms";

/** Where the files go in the site's repository. */
export type LlmsPlace = {
  /** "repo": into the served folder; "own": the site makes its own llms.txt in code (a route or a build plugin); "live": the kit's routes make it from the site's posts. */
  kind: "repo" | "own" | "live";
  /** The folder the site serves at its root ("" for the repository's root). */
  folder: string;
  /** No file is in that folder yet, so it's a guess from the framework. */
  folderGuessed: boolean;
  /** What makes the site's own llms.txt, when it does. */
  own: string[];
  /** The kit's routes that make it, when they're there. */
  live: string[];
  /** The repository's own robots.txt in the served folder; null when it has none there, or makes it in code. */
  robots: { path: string; text: string } | null;
  /** Code that makes robots.txt, when it does. */
  robotsOwn: string | null;
};

/** Routes and build plugins that make /llms.txt: Next.js, Astro, SvelteKit, Remix, Nuxt; a plugin in package.json or mkdocs.yml. */
const LLMS_ROUTE = /^(src\/)?app\/llms\.txt\/route\.[cm]?[jt]sx?$|^(src\/)?pages\/llms\.txt\.[cm]?[jt]s$|^src\/routes\/llms\.txt\/\+server\.[jt]s$|^app\/routes\/llms\[\.\]txt\.[jt]sx?$|^server\/routes\/llms\.txt\.[jt]s$/;
const ROBOTS_ROUTE = /^(src\/)?app\/robots\.[cm]?[jt]sx?$|^(src\/)?app\/robots\.txt\/route\.[cm]?[jt]sx?$|^(src\/)?pages\/robots\.txt\.[cm]?[jt]s$|^src\/routes\/robots\.txt\/\+server\.[jt]s$|^app\/routes\/robots\[\.\]txt\.[jt]sx?$|^server\/routes\/robots\.txt\.[jt]s$/;

function packageNames(snapshot: RepoSnapshot): string[] {
  const text = snapshot.read("package.json");
  if (!text) return [];
  try {
    const data = JSON.parse(text) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return [...Object.keys(data.dependencies ?? {}), ...Object.keys(data.devDependencies ?? {})];
  } catch {
    return [];
  }
}

/** Where the site's repository wants llms.txt, or whether the site already makes its own. */
export function llmsPlace(snapshot: RepoSnapshot, repo: NonNullable<Settings["publish"]["repo"]>): LlmsPlace {
  const files = new Set(snapshot.files);
  const packages = packageNames(snapshot);
  const has = (folder: string) => snapshot.files.some((file) => file.startsWith(`${folder}/`));
  let folder: string;
  let folderGuessed = false;
  if (repo.format === "html") folder = servedFolder(repo.contentDir);
  else if (has("public")) folder = "public";
  else if (has("static")) folder = "static";
  else if (packages.includes("hexo") && has("source")) folder = "source";
  else if (files.has("_config.yml") || files.has("Gemfile")) folder = "";
  else {
    folder = files.has("package.json") ? "public" : "";
    folderGuessed = true;
  }
  const inFolder = (name: string) => (folder ? `${folder}/${name}` : name);
  const routes = snapshot.files.filter((file) => LLMS_ROUTE.test(file));
  const kits = routes.filter((file) => (snapshot.read(file) ?? "").includes(LIVE_MARK));
  const own = [
    ...routes.filter((file) => !kits.includes(file)),
    ...packages.filter((name) => /llms/i.test(name)).map((name) => `package.json (${name})`),
    ...(/\bllmstxt\b/i.test(snapshot.read("mkdocs.yml") ?? "") ? ["mkdocs.yml (the llmstxt plugin)"] : []),
  ];
  const robotsOwn = snapshot.files.find((file) => ROBOTS_ROUTE.test(file)) ?? null;
  const robotsText = !robotsOwn && files.has(inFolder("robots.txt")) ? snapshot.read(inFolder("robots.txt")) : null;
  return {
    kind: own.length ? "own" : kits.length ? "live" : "repo",
    folder,
    folderGuessed,
    own,
    live: kits,
    robots: robotsText === null ? null : { path: inFolder("robots.txt"), text: robotsText },
    robotsOwn,
  };
}

export type LlmsRefresh = {
  build: LlmsBuild;
  links: LinkCheck[] | null;
  full: LlmsFull | null;
  robots: RobotsForAi | null;
  file: string;
  changes: LlmsChanges;
  changed: boolean;
  place: LlmsPlace | null;
  /** Whether the site makes the file itself from its posts, can, or takes a copy (null without a repository). */
  live: LivePlan | null;
  /** What went to the repository, when something was sent. */
  sent: RepoUpdate | null;
  /** What the site's WordPress plugin was sent, on a WordPress site (publish: wordpress:). */
  wordpress: WordPressLlms | null;
  /** Why nothing was sent, when sending was asked for. */
  held: string | null;
  /** Sending was tried and git (or WordPress) failed (held says how). */
  sendFailed: boolean;
};

export type RefreshOptions = {
  /** How to fetch the links and pages (default: the web, this computer's addresses allowed for a local site). */
  fetch?: AuditFetcher;
  /** No request at all: links unchecked, no llms-full.txt, nothing sent. */
  offline?: boolean;
  now?: Date;
  /** Send it to the site's repository (publish: repo:), unless `llms: send: off`. */
  send?: boolean;
  /** Push the branch (or the base branch, with `send: auto`) and open the pull request. */
  push?: boolean;
  /** The repository host's token (a string is GitHub's); left out, GITHUB_TOKEN, GITLAB_TOKEN or BITBUCKET_TOKEN from the environment. */
  token?: string | RepoTokens;
  repoFetcher?: typeof fetch;
  /** The WordPress sign-in (a user and an application password); left out, WORDPRESS_USER and WORDPRESS_APP_PASSWORD from the environment. */
  wordpress?: { user: string; password: string } | null;
  wordpressFetcher?: typeof fetch;
  /** For a service keeping other people's files: the site's pages are fetched only on the public internet, on the usual port (as AuditOptions.publicOnly). */
  publicOnly?: boolean;
};

const PLATFORMS = [
  `On WordPress: the ${WORDPRESS_PLUGIN.name} plugin (${WORDPRESS_PLUGIN.source}) makes them from the site's live content, so a new post is listed as it's published, and takes the kit's part through the site's connection (publish: wordpress: in answerkit.yaml). Or upload them to the folder with wp-config.php.`,
  "On a server or a host with a file manager: upload it to the folder the site is served from, where robots.txt is.",
  "On Webflow: Site settings → SEO → LLMs.txt (it takes a UTF-8 file under 100 KB, served once the site is published).",
  "On Shopify: a theme template named llms.txt.liquid (Templates → Add a new template) holding the file's text; without one, Shopify serves its own.",
  "On Wix: Wix makes its own (SEO & GEO → Tools and settings → llms.txt); pasting this text there replaces it, and Wix stops updating it.",
  "On Framer (Pro and Enterprise plans): Site settings → Hosting → Files, uploaded as llms.txt.",
];

/** Where the files go on a WordPress site: made by the plugin, which has (or needs) the kit's part. */
function wordPressLines(wordpress: WordPressLlms | null, names: string) {
  const plugin = `the ${WORDPRESS_PLUGIN.name} plugin`;
  if (!wordpress) return [`- On WordPress, ${plugin} (${WORDPRESS_PLUGIN.source}) makes llms.txt, llms-full.txt and a Markdown copy of every post and page from the site's live content; \`npx answerkit llms --send\` sends it the kit's part. Or upload ${names} to the folder with wp-config.php.`];
  if (wordpress.outcome === "sent" || wordpress.outcome === "unchanged") {
    const lines = [`- llms.txt, llms-full.txt and a Markdown copy of every post and page: made by the site from its live content with ${plugin}${wordpress.plugin ? ` ${wordpress.plugin}` : ""}, which has the kit's part (${wordpress.outcome === "sent" ? "sent now" : "unchanged since it was sent"}). A new post is listed as it's published.`];
    if (wordpress.other) lines.push(`- ${wordpress.other} makes /llms.txt on this site, so the plugin leaves that file to it and serves the rest. Turn ${wordpress.other}'s llms.txt off to have the plugin's.`);
    return lines;
  }
  if (wordpress.outcome === "no plugin") return [`- The site can make them itself from its live content, so a new post is listed as it's published: install ${plugin} (${WORDPRESS_PLUGIN.source}), and the kit sends it its part through the site's connection. Until then, upload ${names} to the folder with wp-config.php.`];
  return [`- Not sent to ${plugin}: ${wordpress.note}`];
}

function whereLines(build: LlmsBuild, full: LlmsFull | null, robots: RobotsForAi | null, place: LlmsPlace | null, sent: RepoUpdate | null, held: string | null, settings: Settings, live: LivePlan | null = null, wordpress: WordPressLlms | null = null) {
  const names = `llms.txt${full?.pages.length ? " and llms-full.txt" : ""}`;
  const lines: string[] = [];
  if (!settings.publish.repo && settings.publish.wordpress) {
    lines.push(...wordPressLines(wordpress, names));
    if (robots?.changed) lines.push("- robots.txt: in place of the site's own (its lines at the end are the kit's; the rest is the site's as it was); on WordPress, an SEO plugin's robots.txt editor, or the file beside wp-config.php.");
    // Once the plugin answered, its lines say what happened.
    if (held && !wordpress) lines.push(`- Not sent: ${held}`);
    return lines;
  }
  if (!settings.publish.repo) {
    lines.push(`- ${names}: as plain text at the site's root (${build.site || "the site"}/llms.txt). The text to paste is in ${LLMS_DIR}/ beside this report.`, ...PLATFORMS.map((line) => `  - ${line}`));
    if (robots?.changed) lines.push("- robots.txt: in place of the site's own (its lines at the end are the kit's; the rest is the site's as it was).");
    return lines;
  }
  if (place?.kind === "own") {
    lines.push(`- The site makes its own llms.txt (${place.own.join(", ")}), so the kit doesn't send one: change it there. The kit's version is in ${LLMS_DIR}/${LLMS_FILES.text} to compare.`);
    return lines;
  }
  const folders = (collections: KitCollection[]) => collections.map((collection) => `${collection.dir} (${collection.url})`).join(" and ");
  if (live?.mode === "update") {
    lines.push(`- llms.txt, llms-full.txt and each post's Markdown copy: made by the site when it's built (${place?.live.join(", ")}), from its posts in ${folders(live.collections)} and from ${LIVE_FILES.kit}, the part the kit keeps current. A new post is listed without the kit.`);
  } else if (live?.mode === "install") {
    const rewrites = {
      added: "next.config gets the rewrites for the copies",
      "by hand": `next.config already has rewrites, so the pull request gives the lines to add; until then the copies are at /${NEXT_COPIES}/…`,
      "static export": `a static export can't rewrite addresses, so the copies are at /${NEXT_COPIES}/…`,
      "not needed": "",
    }[live.install.rewrites];
    const found = live.collections.every((collection) => collection.from === "crawl") ? "from the crawl" : "from its routes";
    lines.push(`- The site can make them itself, from its posts in ${folders(live.collections)} (their addresses ${found}): the pull request adds ${LIVE_FILES.module}, ${LIVE_FILES.kit} and the routes (${live.install.routes.join(", ")})${rewrites ? `; ${rewrites}` : ""}. Once it's merged a new post is listed, with its Markdown copy, without the kit.`);
  } else if (live?.mode === "off") {
    lines.push(`- The site's routes make llms.txt (${place?.live.join(", ")}), but \`llms: live: no\` asks for a copy: take the routes out of the site to go back to one.`);
  }
  if (place) {
    const at = (name: string) => (place.folder ? `${place.folder}/${name}` : name);
    if (live?.mode !== "update" && live?.mode !== "install") lines.push(`- ${names}: in the repository at ${at("llms.txt")}${full?.pages.length ? ` and ${at("llms-full.txt")}` : ""}${place.folderGuessed ? " (a guess: the repository has no folder of served files yet; move them if the site serves another)" : ""}.`);
    if (place.robotsOwn) lines.push(`- robots.txt: the site makes it in code (${place.robotsOwn}); change it there if you want the kit's lines.`);
    else if (place.robots) lines.push(`- robots.txt: ${place.robots.path}, with the kit's lines added at the end.`);
    else if (robots?.changed) lines.push("- robots.txt: the repository has none in the served folder, so the kit's lines aren't sent; add them where the site makes it.");
    if (live?.mode === "copy") lines.push(`- A copy, which the kit sends again when the site changes: the site can't make it itself, since ${live.why}.`);
  }
  if (sent) {
    if (sent.mode === "base") lines.push(`- Sent: committed to ${sent.base} and pushed (${sent.files.join(", ")}).`);
    else if (sent.mode === "branch") lines.push(`- Sent: ${sent.pullRequest ? `the pull request ${sent.pullRequest.url}` : `the branch ${sent.branch}${sent.pushed ? "" : " (not pushed)"}`}${sent.note ? `. ${sent.note}` : "."}`);
    else lines.push(`- ${sent.mode === "held" ? "Not sent: " : ""}${sent.note ?? "The repository already has it as written."}`);
  } else if (held) lines.push(`- Not sent: ${held}`);
  return lines;
}

/**
 * Why the llms.txt is due to be rebuilt, or null when it isn't: never
 * written while there's a crawl, a crawl newer than it, or a published
 * piece live that it doesn't list.
 */
export function llmsDue(workspace: string): string | null {
  const crawl = latestCrawl(workspace)?.crawl;
  if (!crawl) return null;
  const dir = path.join(workspace, LLMS_DIR);
  let text: string;
  let writtenAt = "";
  try {
    text = fs.readFileSync(path.join(dir, LLMS_FILES.text), "utf8");
  } catch {
    return "there's a crawl and no llms.txt yet";
  }
  try {
    writtenAt = String((JSON.parse(fs.readFileSync(path.join(dir, LLMS_FILES.sources), "utf8")) as { writtenAt?: string }).writtenAt ?? "");
  } catch {
    writtenAt = "";
  }
  if (!writtenAt || crawl.startedAt > writtenAt) return "a crawl newer than the file";
  const listed = new Set(llmsLinks(parseLlms(text)).map((link) => matchKey(link.absolute ?? link.url)));
  const live = allPublished(workspace).find((record) => record.live?.url && !listed.has(matchKey(record.live.url)));
  return live ? `${live.live!.url} went live` : null;
}

/** Where the workspace's llms.txt stands, read from the files on hand: nothing is rebuilt or fetched. */
export type LlmsStatus = {
  /** When the kit last wrote it (llms/sources.json), or null. */
  writtenAt: string | null;
  /** Why it's due to be written again (llmsDue), or null when it's current, or when there's no crawl to write it from. */
  due: string | null;
  /** The links it lists. */
  links: number;
  /** The site's own /llms.txt as the latest audit found it: whether it answered, and whether it's the file written here. Null before an audit that looked. */
  onSite: { url: string; day: string; found: boolean; same: boolean } | null;
};

export function llmsStatus(workspace: string): LlmsStatus {
  const dir = path.join(workspace, LLMS_DIR);
  let text: string | null = null;
  let writtenAt: string | null = null;
  try {
    text = fs.readFileSync(path.join(dir, LLMS_FILES.text), "utf8");
  } catch {
    text = null;
  }
  try {
    const written = (JSON.parse(fs.readFileSync(path.join(dir, LLMS_FILES.sources), "utf8")) as { writtenAt?: unknown }).writtenAt;
    writtenAt = typeof written === "string" ? written : null;
  } catch {
    writtenAt = null;
  }
  const audit = latestAudit(workspace);
  const live = audit?.result.agents?.llms ?? null;
  const found = Boolean(live && live.status === 200 && live.text);
  return {
    writtenAt,
    due: llmsDue(workspace),
    links: text ? llmsLinks(parseLlms(text)).length : 0,
    onSite: audit && live ? { url: live.url, day: audit.name.slice(0, 10), found, same: found && text !== null && live.text!.trim() === text.trim() } : null,
  };
}

/** Rebuilds the llms.txt (and its companions) in the workspace and, when asked and allowed, sends it to the site's repository. */
export async function refreshLlms(workspace: string, options: RefreshOptions = {}): Promise<LlmsRefresh> {
  const now = options.now ?? new Date();
  const loaded = loadWorkspace(workspace);
  const settings = loaded.settings;
  const choice = settings.llms ?? { aiAnswers: null, aiTraining: null, send: "ask" as const, live: true };
  const build = await buildLlms(workspace);
  let local = false;
  try {
    local = build.site ? auditTarget(build.site).local : false;
  } catch {
    local = false;
  }
  const crawl = latestCrawl(workspace)?.crawl ?? null;
  const fetch = options.fetch ?? httpFetcher({ allowLocal: local && !options.publicOnly, usualPort: options.publicOnly });
  const links = options.offline ? null : await checkLlmsLinks(build.text, { crawl, fetch });
  const full = options.offline ? null : await buildLlmsFull(workspace, build, { fetch });
  const use = { answers: choice.aiAnswers, training: choice.aiTraining };
  const robots = build.site ? robotsForAi(crawl?.robots.state === "present" ? crawl.robots.text : null, use, build.site, { llms: true, full: Boolean(full?.pages.length) }) : null;

  let previous: string | null = null;
  try {
    previous = fs.readFileSync(path.join(workspace, LLMS_DIR, LLMS_FILES.text), "utf8");
  } catch {
    previous = null;
  }
  const changes = llmsChanges(previous, build.text);

  // Where it goes in the site's repository, and whether it may be sent now.
  const repo = settings.publish.repo;
  const snapshot = repo ? siteRepository(workspace, settings) : null;
  const place = repo && snapshot ? llmsPlace(snapshot, repo) : null;
  const dead = (links ?? []).filter((link) => link.status !== 200);
  const problems = build.issues.filter((issue) => issue.level === "problem");
  // A site that can make the file itself from its own posts: the routes go in once, then only the kit's part.
  const live = place && snapshot ? livePlan(snapshot, place, crawl, choice.live, build, full) : null;
  let held: string | null = null;
  let sendFailed = false;
  let sent: RepoUpdate | null = null;
  let wordpress: WordPressLlms | null = null;
  // Whatever the place, a file that isn't ready doesn't go.
  const notReady = options.offline
    ? "it was written offline, with its links unchecked."
    : !build.basis.crawl
      ? "there's no crawl yet, so the file lists no pages (run npx answerkit audit)."
      : problems.length
        ? `the file breaks the format's rules (${problems.map((issue) => issue.message).join(" ")}).`
        : dead.length
          ? `${dead.length} of its links don't answer (${dead.slice(0, 3).map((link) => link.url).join(", ")}).`
          : null;
  if (options.send) {
    loadEnv();
    const site = settings.publish.wordpress;
    if (choice.send === "off") held = "`llms: send: off` in answerkit.yaml.";
    else if (!repo && site) {
      // On WordPress the plugin makes the files from live content; the kit sends it its part.
      const signIn =
        options.wordpress !== undefined ? options.wordpress : process.env.WORDPRESS_USER && process.env.WORDPRESS_APP_PASSWORD ? { user: process.env.WORDPRESS_USER, password: process.env.WORDPRESS_APP_PASSWORD } : null;
      if (notReady) held = notReady;
      else if (!signIn) held = "WordPress needs a user and an application password: WORDPRESS_USER and WORDPRESS_APP_PASSWORD in the workspace's .env (an application password from Users → Profile), or the site's connection.";
      else {
        wordpress = await sendLlmsToWordPress({ siteUrl: site.url, user: signIn.user, password: signIn.password, build, full, fetcher: options.wordpressFetcher });
        if (wordpress.outcome === "no plugin") held = `the site doesn't have the ${WORDPRESS_PLUGIN.name} plugin: install it (${WORDPRESS_PLUGIN.source}), and the next send gives it the kit's part.`;
        else if (wordpress.outcome === "refused" || wordpress.outcome === "failed") {
          held = wordpress.note;
          sendFailed = true;
        }
      }
    } else if (!repo) held = "there's no repository to send it to (publish: repo: in answerkit.yaml); put it at the site's root (above).";
    else if (!snapshot || !place) held = `the repository at ${repo.path} couldn't be read.`;
    else if (place.kind === "own") held = `the site makes its own llms.txt (${place.own.join(", ")}).`;
    else if (live?.mode === "off") held = `the site's own routes make llms.txt (${place.live.join(", ")}) and \`llms: live: no\` asks for a copy instead: take the routes out to go back to one.`;
    else if (notReady) held = notReady;
    else {
      const at = (name: string) => (place.folder ? `${place.folder}/${name}` : name);
      let files: RepoFile[] = [{ path: at("llms.txt"), text: build.text }];
      if (full?.pages.length) files.push({ path: at("llms-full.txt"), text: full.text });
      if (live?.mode === "update") files = live.files;
      if (live?.mode === "install") files = live.install.files;
      if (place.robots && build.site) {
        const updated = robotsForAi(place.robots.text, use, build.site, { llms: true, full: Boolean(full?.pages.length) });
        if (updated.changed) files.push({ path: place.robots.path, text: updated.text });
      }
      const linkCount = build.sections.reduce((sum, section) => sum + section.links.length, 0);
      const changeLines = changes.first ? [] : [...changes.added.map((url) => `- Added: ${url}`), ...changes.removed.map((url) => `- Removed: ${url}`), ...(changes.added.length || changes.removed.length ? [""] : [])];
      const robotsLine = files.filter((file) => file.path.endsWith("robots.txt")).map(() => "robots.txt gets the kit's lines at the end (pointers to these files, and what AI may do with the pages, if answerkit.yaml says); the rest is as it was.\n");
      const keeping = "Answerkit updates this pull request when the site changes. Merge it when it looks right. If you commit to this branch, the kit leaves it alone from then on, so nothing of yours is overwritten; lines of your own belong in llms/notes.md in the Answerkit workspace, which the file includes.";
      const pullRequest =
        live?.mode === "install"
          ? { title: "llms.txt, made by the site from its own posts", body: [...installBody(live.install, live.collections, live.framework), "", ...robotsLine, keeping].join("\n") }
          : live?.mode === "update"
            ? {
                title: "llms.txt, kept current by Answerkit",
                body: [`answerkit/llms.json: the part of the site's llms.txt only Answerkit knows (the summary, the facts from facts.md, the key pages and the doors for agents), from the site's pages and facts.md, every link checked, every number traced. The site lists its posts itself.`, "", ...changeLines, ...robotsLine, `${keeping} To have it committed without a pull request, set \`send: auto\` under \`llms:\` in answerkit.yaml.`].join("\n"),
              }
            : {
                title: "llms.txt, kept current by Answerkit",
                body: [
                  `The site's llms.txt${full?.pages.length ? " and llms-full.txt" : ""}, written by Answerkit from the site's pages and its fact base (facts.md): ${build.sections.length} section${build.sections.length === 1 ? "" : "s"}, ${linkCount} link${linkCount === 1 ? "" : "s"}, every one checked, every number traced to its page or facts.md.`,
                  "",
                  ...changeLines,
                  ...robotsLine,
                  `${keeping} To have it committed without a pull request, set \`send: auto\` under \`llms:\` in answerkit.yaml.`,
                ].join("\n"),
              };
      try {
        sent = await updateFilesInRepo({
          repoPath: snapshot.root,
          base: repo.base ?? undefined,
          branch: LLMS_BRANCH,
          files,
          message: live?.mode === "install" ? "Make llms.txt from the site's own posts" : live?.mode === "update" ? "Update answerkit/llms.json" : previous === null ? "Add llms.txt" : "Update llms.txt",
          // Code goes in by pull request only, whatever `send` says: auto covers the kit's own text.
          direct: choice.send === "auto" && live?.mode !== "install",
          push: Boolean(options.push),
          pullRequest,
          token: options.token ?? repoTokens(),
          fetcher: options.repoFetcher,
        });
      } catch (error) {
        if (!(error instanceof RepoError)) throw error;
        held = error.message;
        sendFailed = true;
      }
    }
  }

  const where = whereLines(build, full, robots, place, sent, held, settings, live, wordpress);
  const tested = latestAnswerTest(workspace);
  const saved = saveLlms(workspace, build, links, now, { full, robots, where, answerTest: tested ? answerTestLine(tested, build.text) : null });
  return { build, links, full, robots, file: saved.file, changes: saved.changes, changed: saved.changed, place, live, sent, wordpress, held, sendFailed };
}

export type LivePlan =
  /** The kit's routes are on the base branch: only the kit's part (and a newer module) goes. */
  | { mode: "update"; files: RepoFile[]; collections: KitCollection[]; framework: LiveFramework | null }
  /** The site can make it itself: the pull request adds the module and its routes. */
  | { mode: "install"; install: LiveInstall; collections: LiveCollection[]; framework: LiveFramework }
  /** It can't, so it takes a copy; why. */
  | { mode: "copy"; why: string }
  /** The kit's routes are there, but `live: no` asks for a copy. */
  | { mode: "off" };

/** Whether the site makes its llms.txt itself, can, or takes a copy. */
export function livePlan(snapshot: RepoSnapshot, place: LlmsPlace, crawl: CrawlResult | null, wanted: boolean, build: LlmsBuild, full: LlmsFull | null): LivePlan | null {
  if (place.kind === "own") return null;
  if (place.kind === "live") {
    if (!wanted) return { mode: "off" };
    const setup = liveSetup(snapshot, crawl);
    let collections: KitCollection[] = setup.collections;
    try {
      const kept = JSON.parse(snapshot.read(LIVE_FILES.kit) ?? "null") as { collections?: KitCollection[] } | null;
      if (kept?.collections?.length) collections = kept.collections;
    } catch {
      // The kit's file on the base branch is unreadable: the folders found now.
    }
    return { mode: "update", files: liveUpdate(setup, liveKitFile(build, collections), liveKitFull(full, collections)), collections, framework: setup.framework };
  }
  if (!wanted) return null;
  const setup = liveSetup(snapshot, crawl);
  const install = setup.collections.length ? liveInstall(snapshot, setup, liveKitFile(build, setup.collections), liveKitFull(full, setup.collections)) : null;
  return install && setup.framework ? { mode: "install", install, collections: setup.collections, framework: setup.framework } : { mode: "copy", why: setup.why ?? "the site can't make it itself" };
}

const frameworkName = (framework: LiveFramework | null) => (framework?.name === "next" ? "Next.js" : framework?.name === "astro" ? "Astro" : "the site");

/** What the pull request that installs the routes says. */
function installBody(install: LiveInstall, collections: LiveCollection[], framework: LiveFramework) {
  const folders = collections.map((collection) => `${collection.dir} (at ${collection.url}, ${collection.posts} post${collection.posts === 1 ? "" : "s"})`).join(" and ");
  const example = collections[0].url.replace("{slug}", "<a post>").replace(/\/$/, "");
  const lines = [
    `This makes the site's llms.txt, llms-full.txt and a Markdown copy of every post each time the site is built, from its own posts in ${folders} and from answerkit/llms.json. A new post is listed the moment it's published, with nobody merging anything.`,
    "",
    `- ${LIVE_FILES.module}: the small module that makes them (no dependencies; ${frameworkName(framework)} runs it when the site is built).`,
    `- ${LIVE_FILES.kit}: the part only Answerkit knows: the summary, the facts from facts.md, the key pages and the doors for agents. Answerkit keeps it current, by a pull request like this one (or committed, with \`send: auto\`).`,
    ...(install.files.some((file) => file.path === LIVE_FILES.full) ? [`- ${LIVE_FILES.full}: the key pages' text, for llms-full.txt; the posts are added to it from their files.`] : []),
    `- ${install.routes.join(", ")}: the routes.`,
  ];
  if (install.rewrites === "added") lines.push(`- ${install.files.find((file) => /next\.config/.test(file.path))?.path}: rewrites, so ${example}.md, or a post's own address asked for as Markdown, gets its copy.`);
  if (install.rewrites === "by hand") lines.push(`- next.config already has rewrites (or a shape the kit doesn't change), so these lines are yours to add to it; until then the copies are at /${NEXT_COPIES}/…:`, "", "```js", install.rewriteLines ?? "", "```");
  if (install.rewrites === "static export") lines.push(`- The site is a static export, which can't rewrite addresses: the copies are at /${NEXT_COPIES}/….`);
  for (const file of install.files.filter((item) => item.remove)) lines.push(`- ${file.path} removed: the route makes it now.`);
  lines.push("", `After merging, check /llms.txt and ${example}.md on the site. To go back to a copy of the file, close this pull request and set \`live: no\` under \`llms:\` in answerkit.yaml.`);
  return lines;
}
