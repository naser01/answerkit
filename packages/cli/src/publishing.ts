import path from "node:path";
import {
  appendLog,
  CmsError,
  findLive,
  markPublished,
  publishPiece,
  PublishBlocked,
  PublishError,
  recheckStatus,
  resultOf,
  RepoError,
  TARGETS,
  useEnvFile,
  FILES,
  type LiveFinding,
  type Target,
} from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const shown = (target: string) => path.relative(process.cwd(), target) || ".";

export type PublishCliOptions = {
  dir?: string;
  to?: string;
  push?: boolean;
  date?: string;
  repo?: string;
  "content-dir"?: string;
  base?: string;
  url?: string;
  collection?: string;
};

export async function publish(id: string | undefined, options: PublishCliOptions, style: Style) {
  const workspace = workspaceFrom(options.dir);
  useEnvFile(path.join(workspace, FILES.env));
  if (!id) throw new CliError("Name the piece: npx answerkit publish <piece> --to <target>", 2);
  if (!options.to || !(TARGETS as readonly string[]).includes(options.to)) throw new CliError(`Say where it goes: --to ${TARGETS.join(", --to ")}`, 2);
  if (options.date && (!DATE.test(options.date) || Number.isNaN(Date.parse(options.date)))) throw new CliError("--date should be a date such as 2026-12-14.", 2);
  let sent;
  try {
    sent = await publishPiece(workspace, id, options.to as Target, {
      date: options.date,
      push: options.push,
      repo: { path: options.repo ? path.resolve(options.repo) : undefined, contentDir: options["content-dir"], base: options.base },
      wordpressUrl: options.url,
      webflowCollection: options.collection,
    });
  } catch (error) {
    if (error instanceof PublishBlocked) throw new CliError(error.message, 1);
    if (error instanceof PublishError || error instanceof RepoError || error instanceof CmsError) throw new CliError(error.message, 1);
    throw error;
  }
  const { record, result } = sent;
  appendLog(workspace, { command: "publish", piece: id, target: options.to });
  const label = { repo: "the site's repository", wordpress: "WordPress", webflow: "Webflow", document: "a Word document" }[options.to as Target];
  // A change to a page that's live, which stays as it is until the change is applied.
  if (result.way) {
    const where = result.way === "document" ? "Written as a document with the steps" : result.way === "live" ? `Live on ${label}` : `Waiting on ${label}; the page stays as it is`;
    console.log(`${style.highlight(where)}: ${id}`);
    if (result.reason) console.log(`  ${result.reason}`);
    if (result.way === "document") console.log(`  ${shown(path.join(workspace, String(result.file)))}`);
    else if (result.editUrl) console.log(`  ${result.editUrl}`);
    else if (result.branch) console.log(`  ${result.file} on branch ${result.branch}${(result.pullRequest as { url: string } | null)?.url ? `: ${(result.pullRequest as { url: string }).url}` : result.pushed ? ", pushed" : ""}`);
    for (const [index, step] of ((result.steps as string[] | undefined) ?? []).entries()) console.log(`  ${index + 1}. ${step}`);
    for (const note of (result.notes as string[] | undefined) ?? []) console.log(style.dim(`  ${note}`));
    return 0;
  }
  console.log(`${style.highlight(`Sent to ${label} as a draft`)}: ${id}`);
  switch (options.to as Target) {
    case "document":
      console.log(`  ${shown(path.join(workspace, String(result.file)))}`);
      break;
    case "repo": {
      const pr = result.pullRequest as { url: string; draft: boolean } | null;
      console.log(`  ${result.file} on branch ${result.branch} (from ${result.base}), commit ${String(result.commit).slice(0, 7)}${result.pushed ? ", pushed" : ""}`);
      if (pr) console.log(`  ${pr.draft ? "Draft pull request" : "Pull request"}: ${pr.url}`);
      if (result.note) console.log(`  ${result.note}`);
      break;
    }
    case "wordpress":
      console.log(`  Draft post ${result.id}${result.updated ? " (updated)" : ""}: ${result.editUrl}`);
      break;
    case "webflow":
      console.log(`  Draft item ${result.itemId}${result.updated ? " (updated)" : ""} in the ${result.collection} collection (body in "${(result.fields as { body: string }).body}").`);
      break;
  }
  for (const line of imageLines(options.to as Target, result)) console.log(`  ${line}`);
  for (const note of (result.imageNotes as string[] | undefined) ?? []) console.log(style.dim(`  ${note.charAt(0).toUpperCase()}${note.slice(1)}${/[.!?]$/.test(note) ? "" : "."}`));
  console.log(`Re-checks: ${record.rechecks.map((recheck) => `${recheck.due} (${recheck.weeks} weeks)`).join(", ")}, counted from ${record.publishDate}.`);
  console.log(
    style.dim(
      options.to === "document"
        ? `When it's live: npx answerkit published ${id} --url <address>`
        : `When it's live, the daily run finds it (or now: npx answerkit published ${id}; somewhere else: --url <address>)`,
    ),
  );
  return 0;
}

/** What went with the page: the cover and charts, and where. */
function imageLines(target: Target, result: Record<string, unknown>) {
  const images = result.images;
  if (!Array.isArray(images)) return [];
  if (!images.length) return ["No images went with it."];
  const isCover = (image: unknown) => (typeof image === "string" ? /(^|[/-])cover\.(svg|png)$/.test(image) : (image as { kind?: string }).kind === "cover");
  const covers = images.filter(isCover).length;
  const charts = images.length - covers;
  const what = [covers ? "the cover" : "", charts ? `${charts} chart${charts === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
  switch (target) {
    case "document":
      return [`Images: ${what}, in the document.`];
    case "wordpress":
      return [`Images: ${what}, in the media library${covers ? " (the cover as the featured image)" : ""}.`];
    case "webflow": {
      const fields = (result.imageFields as string[] | undefined) ?? [];
      return [`Images: ${what}, as site assets${covers && fields.length ? ` (the cover in "${fields.join('", "')}")` : ""}.`];
    }
    case "repo":
      return [
        typeof result.imageNote === "string" ? result.imageNote : `Images: ${what}, beside the page.`,
        ...(typeof result.shareImage === "string" ? [`Share picture: ${result.shareImage}`] : []),
      ];
  }
}

const LIVE_WORDS: Record<LiveFinding["outcome"], string> = { live: "Live", unreadable: "Live", "not-found": "Not found", waiting: "Not yet", unknown: "Can't tell" };

export async function published(id: string | undefined, options: { dir?: string; url?: string; date?: string }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  useEnvFile(path.join(workspace, FILES.env));
  if (!options.url) {
    if (options.date) throw new CliError("--date goes with --url: npx answerkit published <piece> --url <address> --date YYYY-MM-DD", 2);
    const found = await findLive(workspace, id ? { pieces: [id] } : {});
    if (!found.length) {
      console.log(id ? `${id} isn't waiting to go live: it's live already, or wasn't sent to WordPress, Webflow or a repository (record it with --url).` : "Nothing sent is waiting to go live (pieces sent to WordPress, Webflow or a repository in the last 120 days).");
      return 0;
    }
    for (const item of found) {
      const word = LIVE_WORDS[item.outcome];
      const shown = item.outcome === "live" || item.outcome === "unreadable" ? style.highlight(word) : item.outcome === "waiting" ? style.dim(word) : word;
      console.log(`${shown} ${item.piece}: ${item.outcome === "live" ? item.url : item.note}`);
    }
    const live = found.filter((item) => item.outcome === "live" || item.outcome === "unreadable");
    if (live.length) {
      appendLog(workspace, { command: "published", found: live.map((item) => ({ piece: item.piece, url: item.url })) });
      console.log(`\nRecorded as published; re-checks count from the day each went live: npx answerkit rechecks`);
    }
    if (found.some((item) => item.outcome === "not-found")) console.log("Give a page that's live somewhere else: npx answerkit published <piece> --url <address>");
    return 0;
  }
  if (!id) throw new CliError("npx answerkit published <piece> --url <the live page's address> [--date YYYY-MM-DD]", 2);
  if (options.date && (!DATE.test(options.date) || Number.isNaN(Date.parse(options.date)))) throw new CliError("--date should be a date such as 2026-12-14.", 2);
  let record;
  try {
    record = await markPublished(workspace, id, options.url, { date: options.date });
  } catch (error) {
    if (error instanceof PublishError) throw new CliError(error.message, 2);
    throw error;
  }
  appendLog(workspace, { command: "published", piece: id, url: options.url });
  console.log(`${style.highlight("Published")}: ${id} at ${record.live!.url} on ${record.live!.date}.`);
  console.log(`Re-checks: ${record.rechecks.map((recheck) => recheck.due).join(", ")}. The weekly check asks its questions; npx answerkit rechecks shows before and after.`);
  if (record.live!.indexnow) console.log(`IndexNow: ${record.live!.indexnow}.`);
  return 0;
}

export async function rechecks(options: { dir?: string; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const status = await recheckStatus(workspace);
  if (options.json) {
    console.log(JSON.stringify(status, null, 2));
    return 0;
  }
  if (!status.length) {
    console.log("Nothing published yet, so no re-checks. They're scheduled when a piece goes out: npx answerkit publish");
    return 0;
  }
  const rate = (named: number | null, total: number | null) => (named === null || !total ? "not asked" : `${named} of ${total}`);
  for (const item of status) {
    const label = item.state === "done" ? style.dim("done    ") : item.state === "due" ? style.bold("due     ") : "upcoming";
    console.log(`${label} ${item.due}  ${item.piece} (${item.weeks} weeks)`);
    for (const before of item.before) {
      const after = resultOf(item.after, before);
      console.log(`           "${before.question.length > 70 ? `${before.question.slice(0, 69)}…` : before.question}": named ${rate(before.named, before.total)} before${after ? `, ${after.named} of ${after.total} in ${item.check}` : item.changed.includes(before.question) ? `; asked differently in ${item.check}, so not compared` : ""}`);
    }
  }
  const due = status.filter((item) => item.state === "due").length;
  if (due) console.log(`\n${due} re-check${due === 1 ? " is" : "s are"} due: the next check asks these questions (npx answerkit check).`);
  return 0;
}
