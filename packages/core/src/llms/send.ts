import fs from "node:fs";
import path from "node:path";
import { auditTarget } from "../audit/audit.ts";
import type { AuditFetcher } from "../audit/http.ts";
import { httpFetcher } from "../audit/http.ts";
import { matchKey } from "../audit/order.ts";
import { latestCrawl } from "../audit/store.ts";
import { servedFolder } from "../fixes/site-files.ts";
import { allPublished } from "../publishing/publish.ts";
import { RepoError, updateFilesInRepo, type RepoChange, type RepoSnapshot, type RepoUpdate } from "../publishing/repo.ts";
import type { Settings } from "../workspace/formats.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { buildLlms, checkLlmsLinks, LLMS_DIR, LLMS_FILES, llmsChanges, saveLlms, siteRepository, type LinkCheck, type LlmsBuild, type LlmsChanges } from "./build.ts";
import { buildLlmsFull, type LlmsFull } from "./full.ts";
import { answerTestLine, latestAnswerTest } from "./answer-test.ts";
import { llmsLinks, parseLlms } from "./format.ts";
import { robotsForAi, type RobotsForAi } from "./robots.ts";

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
  /** "repo": into the served folder; "own": the site makes its own llms.txt in code (a route or a build plugin). */
  kind: "repo" | "own";
  /** The folder the site serves at its root ("" for the repository's root). */
  folder: string;
  /** No file is in that folder yet, so it's a guess from the framework. */
  folderGuessed: boolean;
  /** What makes the site's own llms.txt, when it does. */
  own: string[];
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
  const own = [
    ...snapshot.files.filter((file) => LLMS_ROUTE.test(file)),
    ...packages.filter((name) => /llms/i.test(name)).map((name) => `package.json (${name})`),
    ...(/\bllmstxt\b/i.test(snapshot.read("mkdocs.yml") ?? "") ? ["mkdocs.yml (the llmstxt plugin)"] : []),
  ];
  const robotsOwn = snapshot.files.find((file) => ROBOTS_ROUTE.test(file)) ?? null;
  const robotsText = !robotsOwn && files.has(inFolder("robots.txt")) ? snapshot.read(inFolder("robots.txt")) : null;
  return {
    kind: own.length ? "own" : "repo",
    folder,
    folderGuessed,
    own,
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
  /** What went to the repository, when something was sent. */
  sent: RepoUpdate | null;
  /** Why nothing was sent, when sending was asked for. */
  held: string | null;
  /** Sending was tried and git failed (held says how). */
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
  token?: string;
  repoFetcher?: typeof fetch;
};

const PLATFORMS = [
  "On a server or a host with a file manager (WordPress included): upload it to the folder the site is served from, where robots.txt is (on WordPress, the one with wp-config.php).",
  "On Webflow: Site settings → SEO → LLMs.txt (it takes a UTF-8 file under 100 KB, served once the site is published).",
  "On Shopify: a theme template named llms.txt.liquid (Templates → Add a new template) holding the file's text; without one, Shopify serves its own.",
];

function whereLines(build: LlmsBuild, full: LlmsFull | null, robots: RobotsForAi | null, place: LlmsPlace | null, sent: RepoUpdate | null, held: string | null, settings: Settings) {
  const names = `llms.txt${full?.pages.length ? " and llms-full.txt" : ""}`;
  const lines: string[] = [];
  if (!settings.publish.repo) {
    lines.push(`- ${names}: as plain text at the site's root (${build.site || "the site"}/llms.txt).`, ...PLATFORMS.map((line) => `  - ${line}`));
    if (robots?.changed) lines.push("- robots.txt: in place of the site's own (its lines at the end are the kit's; the rest is the site's as it was).");
    return lines;
  }
  if (place?.kind === "own") {
    lines.push(`- The site makes its own llms.txt (${place.own.join(", ")}), so the kit doesn't send one: change it there. The kit's version is in ${LLMS_DIR}/${LLMS_FILES.text} to compare.`);
    return lines;
  }
  if (place) {
    const at = (name: string) => (place.folder ? `${place.folder}/${name}` : name);
    lines.push(`- ${names}: in the repository at ${at("llms.txt")}${full?.pages.length ? ` and ${at("llms-full.txt")}` : ""}${place.folderGuessed ? " (a guess: the repository has no folder of served files yet; move them if the site serves another)" : ""}.`);
    if (place.robotsOwn) lines.push(`- robots.txt: the site makes it in code (${place.robotsOwn}); change it there if you want the kit's lines.`);
    else if (place.robots) lines.push(`- robots.txt: ${place.robots.path}, with the kit's lines added at the end.`);
    else if (robots?.changed) lines.push("- robots.txt: the repository has none in the served folder, so the kit's lines aren't sent; add them where the site makes it.");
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

/** Rebuilds the llms.txt (and its companions) in the workspace and, when asked and allowed, sends it to the site's repository. */
export async function refreshLlms(workspace: string, options: RefreshOptions = {}): Promise<LlmsRefresh> {
  const now = options.now ?? new Date();
  const loaded = loadWorkspace(workspace);
  const settings = loaded.settings;
  const choice = settings.llms ?? { aiAnswers: null, aiTraining: null, send: "ask" as const };
  const build = await buildLlms(workspace);
  let local = false;
  try {
    local = build.site ? auditTarget(build.site).local : false;
  } catch {
    local = false;
  }
  const crawl = latestCrawl(workspace)?.crawl ?? null;
  const fetch = options.fetch ?? httpFetcher({ allowLocal: local });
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
  let held: string | null = null;
  let sendFailed = false;
  let sent: RepoUpdate | null = null;
  if (options.send) {
    if (choice.send === "off") held = "`llms: send: off` in answerkit.yaml.";
    else if (!repo) held = "there's no repository to send it to (publish: repo: in answerkit.yaml); put it at the site's root (above).";
    else if (!snapshot || !place) held = `the repository at ${repo.path} couldn't be read.`;
    else if (place.kind === "own") held = `the site makes its own llms.txt (${place.own.join(", ")}).`;
    else if (options.offline) held = "it was written offline, with its links unchecked.";
    else if (!build.basis.crawl) held = "there's no crawl yet, so the file lists no pages (run npx answerkit audit).";
    else if (problems.length) held = `the file breaks the format's rules (${problems.map((issue) => issue.message).join(" ")}).`;
    else if (dead.length) held = `${dead.length} of its links don't answer (${dead.slice(0, 3).map((link) => link.url).join(", ")}).`;
    else {
      const at = (name: string) => (place.folder ? `${place.folder}/${name}` : name);
      const files: RepoChange[] = [{ path: at("llms.txt"), text: build.text }];
      if (full?.pages.length) files.push({ path: at("llms-full.txt"), text: full.text });
      if (place.robots && build.site) {
        const updated = robotsForAi(place.robots.text, use, build.site, { llms: true, full: Boolean(full?.pages.length) });
        if (updated.changed) files.push({ path: place.robots.path, text: updated.text });
      }
      const linkCount = build.sections.reduce((sum, section) => sum + section.links.length, 0);
      try {
        sent = await updateFilesInRepo({
          repoPath: snapshot.root,
          base: repo.base ?? undefined,
          branch: LLMS_BRANCH,
          files,
          message: previous === null ? "Add llms.txt" : "Update llms.txt",
          direct: choice.send === "auto",
          push: Boolean(options.push),
          pullRequest: {
            title: "llms.txt, kept current by Answerkit",
            body: [
              `The site's llms.txt${full?.pages.length ? " and llms-full.txt" : ""}, written by Answerkit from the site's pages and its fact base (facts.md): ${build.sections.length} section${build.sections.length === 1 ? "" : "s"}, ${linkCount} link${linkCount === 1 ? "" : "s"}, every one checked, every number traced to its page or facts.md.`,
              "",
              ...(changes.first ? [] : [...changes.added.map((url) => `- Added: ${url}`), ...changes.removed.map((url) => `- Removed: ${url}`), ...(changes.added.length || changes.removed.length ? [""] : [])]),
              ...files.filter((file) => file.path.endsWith("robots.txt")).map(() => "robots.txt gets the kit's lines at the end (pointers to these files, and what AI may do with the pages, if answerkit.yaml says); the rest is as it was.\n"),
              "Answerkit updates this pull request when the site changes. Merge it when it looks right. If you commit to this branch, the kit leaves it alone from then on, so nothing of yours is overwritten; lines of your own belong in llms/notes.md in the Answerkit workspace, which the file includes. To have it committed without a pull request, set `send: auto` under `llms:` in answerkit.yaml.",
            ].join("\n"),
          },
          token: options.token ?? process.env.GITHUB_TOKEN,
          fetcher: options.repoFetcher,
        });
      } catch (error) {
        if (!(error instanceof RepoError)) throw error;
        held = error.message;
        sendFailed = true;
      }
    }
  }

  const where = whereLines(build, full, robots, place, sent, held, settings);
  const tested = latestAnswerTest(workspace);
  const saved = saveLlms(workspace, build, links, now, { full, robots, where, answerTest: tested ? answerTestLine(tested, build.text) : null });
  return { build, links, full, robots, file: saved.file, changes: saved.changes, changed: saved.changed, place, sent, held, sendFailed };
}
