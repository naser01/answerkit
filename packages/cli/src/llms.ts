import path from "node:path";
import { appendLog, refreshLlms } from "@answerkit/core";
import { workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

const shown = (target: string) => {
  const relative = path.relative(process.cwd(), target);
  return relative.startsWith("..") ? target : relative || ".";
};

/** `answerkit llms`: the site's llms.txt, written from what the kit knows, checked, and (with --send) sent to the site's repository. */
export async function llms(options: { dir?: string; offline?: boolean; send?: boolean; push?: boolean; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const refreshed = await refreshLlms(workspace, { offline: options.offline, send: options.send, push: options.push });
  const { build, links, full, robots, sent, held, changes } = refreshed;
  const linkCount = build.sections.reduce((sum, section) => sum + section.links.length, 0);
  const dead = (links ?? []).filter((link) => link.status !== 200);
  const problems = build.issues.filter((issue) => issue.level === "problem");
  appendLog(workspace, {
    command: "llms",
    links: linkCount,
    facts: build.facts.length,
    problems: problems.length,
    dead: dead.length,
    ...(options.send ? { sent: sent ? sent.mode : "no", ...(sent?.pullRequest ? { pullRequest: sent.pullRequest.url } : {}), ...(held ? { held } : {}) } : {}),
  });
  const failed = problems.length || dead.length || refreshed.sendFailed ? 1 : 0;
  if (options.json) {
    console.log(JSON.stringify({ file: refreshed.file, changes, basis: build.basis, sections: build.sections, issues: build.issues, links, place: refreshed.place, sent, held }, null, 2));
    return failed;
  }
  if (!build.basis.crawl) console.log(style.bold("There's no crawl yet, so the file lists no pages. Run npx answerkit audit first."));
  console.log(`${style.highlight("llms.txt")} for ${build.name}: ${build.sections.length} section${build.sections.length === 1 ? "" : "s"}, ${linkCount} link${linkCount === 1 ? "" : "s"}, ${build.facts.length} fact${build.facts.length === 1 ? "" : "s"}${build.basis.corrections ? ` (${build.basis.corrections} AI got wrong, first)` : ""}.`);
  for (const section of build.sections) console.log(style.dim(`  ${section.title}: ${section.links.length}`));
  console.log(`Format: ${problems.length ? style.bold(`${problems.length} problem${problems.length === 1 ? "" : "s"}`) : "passes"}. Links: ${links ? (dead.length ? style.bold(`${dead.length} of ${links.length} don't answer`) : `every one answers (${links.length})`) : "not checked (--offline)"}.`);
  for (const issue of build.issues) console.log(`  ${issue.level === "problem" ? style.bold("Problem") : "Warning"}: ${issue.message}`);
  for (const link of dead.slice(0, 10)) console.log(`  ${style.bold("Doesn't answer")}: ${link.url} (${link.status || link.error || "no answer"})`);
  if (!changes.first && (changes.added.length || changes.removed.length)) console.log(`Since the last time: ${changes.added.length} added, ${changes.removed.length} removed.`);
  if (full) console.log(`llms-full.txt: ${full.pages.length} page${full.pages.length === 1 ? "" : "s"} in one file (${Math.round(full.text.length / 1000)} kB).`);
  for (const note of robots?.notes ?? []) console.log(style.dim(`robots.txt: ${note}`));
  console.log(`Written to ${shown(path.dirname(refreshed.file))}${path.sep} (llms.txt${full ? ", llms-full.txt" : ""}${robots?.changed ? ", robots.txt" : ""}); where each line comes from: ${shown(path.join(path.dirname(refreshed.file), "report.md"))}`);
  if (sent?.mode === "base") console.log(`Sent: committed to ${sent.base} and pushed (${sent.files.join(", ")}).`);
  else if (sent?.mode === "branch") {
    console.log(`Sent: ${sent.pullRequest ? `${sent.pullRequest.draft ? "draft pull request" : "pull request"} ${sent.pullRequest.url}` : `branch ${sent.branch}${sent.pushed ? "" : " (not pushed)"}`} (${sent.files.join(", ")}).`);
    if (sent.note) console.log(style.dim(sent.note));
  } else if (sent) console.log(`${sent.mode === "held" ? `${style.bold("Not sent")}: ` : ""}${sent.note ?? "The repository already has it as written."}`);
  else if (held) console.log(`${style.bold("Not sent")}: ${held}`);
  else if (refreshed.place?.kind === "own") console.log(style.dim(`The site makes its own llms.txt (${refreshed.place.own.join(", ")}): compare it with the kit's.`));
  else if (refreshed.place) console.log(style.dim(`To send it to the site's repository (${refreshed.place.folder ? `${refreshed.place.folder}/` : ""}llms.txt): npx answerkit llms --send --push`));
  else if (build.site) console.log(style.dim(`Serve it as plain text at ${build.site}/llms.txt (llms/report.md says where, by platform).`));
  return failed;
}
