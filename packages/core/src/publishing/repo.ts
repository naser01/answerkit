import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseDocument } from "yaml";

/**
 * The repository target: the piece as a Markdown (or MDX) file in the
 * site's repository, matching the posts already there, on a branch of its
 * own, with a draft pull request. The work happens in a temporary git
 * worktree, so the owner's checkout (its branch, its uncommitted work) is
 * never touched.
 */

export class RepoError extends Error {}

const git = (cwd: string, args: string[]) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true });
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
};

const ROLE_KEYS = {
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
  };
}

const yamlValue = (value: string) => JSON.stringify(value);

/** The file the repository gets: the existing posts' frontmatter keys, then the body. */
export function repoFile(conventions: RepoConventions, page: { title: string; description: string; slug: string; date: string; body: string; heading: string | null }) {
  const lines = ["---", `${conventions.keys.title}: ${yamlValue(page.title)}`];
  if (conventions.keys.description && page.description) lines.push(`${conventions.keys.description}: ${yamlValue(page.description)}`);
  if (conventions.keys.date) lines.push(`${conventions.keys.date}: ${page.date}`);
  if (conventions.keys.slug) lines.push(`${conventions.keys.slug}: ${yamlValue(page.slug)}`);
  if (conventions.keys.draft) lines.push(`${conventions.keys.draft}: true`);
  lines.push("---", "");
  const body = conventions.headingInBody ? page.body.trimStart() : page.body.replace(/^\s*#\s+[^\n]*\n+/, "");
  const name = page.slug.split("/").filter(Boolean).pop() || "page";
  const file = `${conventions.dir}/${conventions.jekyll ? `${page.date}-` : ""}${name}.${conventions.extension}`;
  return { file, text: `${lines.join("\n")}\n${body.replace(/\s*$/, "")}\n` };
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
};

function githubRepo(remote: string) {
  const match = remote.match(/github\.com[:/]([^/]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return match ? { owner: match[1], repo: match[2] } : null;
}

/** Creates the branch and commit in a temporary worktree, then (if asked) pushes and opens a draft pull request. */
export async function publishToRepo(params: {
  repoPath: string;
  contentDir?: string;
  base?: string;
  branch: string;
  page: { title: string; description: string; slug: string; date: string; body: string; heading: string | null };
  push: boolean;
  pullRequest: { title: string; body: string };
  token?: string;
  fetcher?: typeof fetch;
  /** This piece already went to this branch: use it as it is (to push it, or open its pull request). */
  reuse?: boolean;
  /** A file to write instead of a post in the site's Markdown conventions (a static HTML page). */
  file?: { path: string; text: string };
  /** More files in the same commit, such as the page's images. */
  extra?: { path: string; text: string }[];
}): Promise<RepoPublish> {
  const inside = git(params.repoPath, ["rev-parse", "--show-toplevel"]);
  if (inside.status !== 0) throw new RepoError(`${params.repoPath} isn't in a git repository.`);
  const root = realPath(out(inside));
  const base =
    params.base ??
    (out(git(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])).replace(/^origin\//, "") || out(git(root, ["branch", "--show-current"])) || "main");
  const branchExists = git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${params.branch}`]).status === 0;
  if (branchExists && !params.reuse) {
    throw new RepoError(`The branch ${params.branch} already exists in ${root}. Delete it, or publish under another name.`);
  }
  const startPoint = git(root, ["rev-parse", "--verify", "--quiet", `origin/${base}`]).status === 0 ? `origin/${base}` : base;
  const conventions = repoConventions(root, params.contentDir);
  const { file, text } = params.file ? { file: params.file.path, text: params.file.text } : repoFile(conventions, params.page);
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
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-publish-"));
    fs.rmSync(worktree, { recursive: true, force: true });
    const added = git(root, ["worktree", "add", "-q", "-b", params.branch, worktree, startPoint]);
    if (added.status !== 0) throw new RepoError(`Couldn't make a worktree: ${added.stderr.trim().split("\n")[0]}`);
    try {
    fs.mkdirSync(path.dirname(path.join(worktree, file)), { recursive: true });
    fs.writeFileSync(path.join(worktree, file), text);
    for (const more of params.extra ?? []) {
      fs.mkdirSync(path.dirname(path.join(worktree, more.path)), { recursive: true });
      fs.writeFileSync(path.join(worktree, more.path), more.text);
    }
    const steps: string[][] = [
      ["add", "--", file, ...(params.extra ?? []).map((more) => more.path)],
      ["commit", "-q", "-m", `Add "${params.page.title}" (draft from Answerkit)`, "-m", "Not for merging until the owner approves it."],
    ];
    for (const step of steps) {
      const result = git(worktree, step);
      if (result.status !== 0) throw new RepoError(`git ${step[0]} failed: ${(result.stderr || result.stdout).trim().split("\n")[0]}`);
    }
    commit = out(git(worktree, ["rev-parse", "HEAD"]));
    if (params.push) {
      const result = git(worktree, ["push", "-u", "origin", params.branch]);
      if (result.status !== 0) throw new RepoError(`git push failed: ${(result.stderr || result.stdout).trim().split("\n").slice(-1)[0]}`);
      pushed = true;
    }
    } finally {
      git(root, ["worktree", "remove", "--force", worktree]);
      fs.rmSync(worktree, { recursive: true, force: true });
    }
  }

  let pullRequest: RepoPublish["pullRequest"] = null;
  let compareUrl: string | null = null;
  let note: string | null = null;
  const github = githubRepo(out(git(root, ["remote", "get-url", "origin"])));
  if (pushed && github) {
    compareUrl = `https://github.com/${github.owner}/${github.repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(params.branch)}?expand=1`;
    if (params.token) {
      const fetcher = params.fetcher ?? fetch;
      const create = async (draft: boolean) =>
        fetcher(`https://api.github.com/repos/${github.owner}/${github.repo}/pulls`, {
          method: "POST",
          headers: { Authorization: `Bearer ${params.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
          body: JSON.stringify({ title: draft ? params.pullRequest.title : `Draft: ${params.pullRequest.title}`, head: params.branch, base, body: params.pullRequest.body, draft }),
        });
      let response = await create(true);
      let body = (await response.json().catch(() => ({}))) as { html_url?: string; message?: string; errors?: { message?: string }[] };
      if (response.status === 422 && /already exists/i.test(JSON.stringify(body))) {
        // Sent before: point at the pull request that's open.
        const open = await fetcher(`https://api.github.com/repos/${github.owner}/${github.repo}/pulls?head=${encodeURIComponent(`${github.owner}:${params.branch}`)}&state=open`, {
          headers: { Authorization: `Bearer ${params.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
        });
        const list = (await open.json().catch(() => [])) as { html_url?: string; draft?: boolean }[];
        if (Array.isArray(list) && list[0]?.html_url) pullRequest = { url: list[0].html_url, draft: Boolean(list[0].draft) };
      } else if (response.status === 422 && /draft/i.test(JSON.stringify(body))) {
        // Draft pull requests need a paid plan on private repositories: open an ordinary one, marked as a draft in its title.
        response = await create(false);
        body = (await response.json().catch(() => ({}))) as typeof body;
        note = "This repository doesn't support draft pull requests (they need a paid GitHub plan on private repositories), so it is an ordinary pull request titled \"Draft:\". Don't merge it until the owner approves.";
        if (response.ok && body.html_url) pullRequest = { url: body.html_url, draft: false };
      } else if (response.ok && body.html_url) {
        pullRequest = { url: body.html_url, draft: true };
      }
      if (!pullRequest) {
        const reasons = (body.errors ?? []).map((error) => error.message).filter(Boolean).join("; ");
        const hint = /refs are readable/i.test(reasons) ? " The token needs Contents: read-only as well as Pull requests: read and write." : response.status === 404 ? " The token can't see this repository: add it under the token's Repository access." : "";
        note = `GitHub didn't open the pull request (${response.status}: ${body.message ?? "no reason given"}${reasons ? `: ${reasons}` : ""}).${hint} Open it from ${compareUrl}`;
      }
    } else if (spawnSync("gh", ["--version"], { windowsHide: true }).status === 0) {
      const created = spawnSync("gh", ["pr", "create", "--draft", "--base", base, "--head", params.branch, "--title", params.pullRequest.title, "--body", params.pullRequest.body], { cwd: root, encoding: "utf8", windowsHide: true });
      const url = created.stdout.match(/https:\/\/github\.com\/\S+\/pull\/\d+/)?.[0];
      if (created.status === 0 && url) pullRequest = { url, draft: true };
      else note = `gh couldn't open the pull request (${(created.stderr || created.stdout).trim().split("\n")[0]}). Open it from ${compareUrl}`;
    } else {
      note = `Open the draft pull request from ${compareUrl} (or set GITHUB_TOKEN, or install GitHub's gh, for Answerkit to open it).`;
    }
  } else if (pushed) {
    note = "Pushed. This remote isn't on GitHub: open the pull request (or merge request) on your git host.";
  } else {
    note = `Committed on ${params.branch}, not pushed. Push it with --push, or: git -C "${root}" push -u origin ${params.branch}`;
  }
  return { root, base, branch: params.branch, file, commit, pushed, pullRequest, compareUrl, note, conventions };
}
