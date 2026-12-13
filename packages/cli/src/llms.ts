import path from "node:path";
import { appendLog, auditTarget, buildLlms, buildLlmsFull, checkLlmsLinks, httpFetcher, latestCrawl, loadWorkspace, robotsForAi, saveLlms } from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

const shown = (target: string) => {
  const relative = path.relative(process.cwd(), target);
  return relative.startsWith("..") ? target : relative || ".";
};

/** `answerkit llms`: the site's llms.txt, written from what the kit knows, and checked. */
export async function llms(options: { dir?: string; offline?: boolean; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const build = await buildLlms(workspace);
  if (!build.basis.crawl && !options.json) console.log(style.bold("There's no crawl yet, so the file lists no pages. Run npx answerkit audit first."));
  let local = false;
  try {
    local = build.site ? auditTarget(build.site).local : false;
  } catch {
    local = false;
  }
  const crawl = latestCrawl(workspace)?.crawl ?? null;
  const fetch = httpFetcher({ allowLocal: local });
  const links = options.offline ? null : await checkLlmsLinks(build.text, { crawl, fetch });
  const full = options.offline ? null : await buildLlmsFull(workspace, build, { fetch });
  const settings = loadWorkspace(workspace).settings.llms ?? { aiAnswers: null, aiTraining: null };
  const robots = build.site ? robotsForAi(crawl?.robots.state === "present" ? crawl.robots.text : null, { answers: settings.aiAnswers, training: settings.aiTraining }, build.site, { llms: true, full: Boolean(full?.pages.length) }) : null;
  const saved = saveLlms(workspace, build, links, new Date(), { full, robots });
  const linkCount = build.sections.reduce((sum, section) => sum + section.links.length, 0);
  const dead = (links ?? []).filter((link) => link.status !== 200);
  const problems = build.issues.filter((issue) => issue.level === "problem");
  appendLog(workspace, { command: "llms", links: linkCount, facts: build.facts.length, problems: problems.length, dead: dead.length });
  if (options.json) {
    console.log(JSON.stringify({ file: saved.file, changes: saved.changes, basis: build.basis, sections: build.sections, issues: build.issues, links }, null, 2));
    return problems.length || dead.length ? 1 : 0;
  }
  console.log(`${style.highlight("llms.txt")} for ${build.name}: ${build.sections.length} section${build.sections.length === 1 ? "" : "s"}, ${linkCount} link${linkCount === 1 ? "" : "s"}, ${build.facts.length} fact${build.facts.length === 1 ? "" : "s"}${build.basis.corrections ? ` (${build.basis.corrections} AI got wrong, first)` : ""}.`);
  for (const section of build.sections) console.log(style.dim(`  ${section.title}: ${section.links.length}`));
  console.log(`Format: ${problems.length ? style.bold(`${problems.length} problem${problems.length === 1 ? "" : "s"}`) : "passes"}. Links: ${links ? (dead.length ? style.bold(`${dead.length} of ${links.length} don't answer`) : `every one answers (${links.length})`) : "not checked (--offline)"}.`);
  for (const issue of build.issues) console.log(`  ${issue.level === "problem" ? style.bold("Problem") : "Warning"}: ${issue.message}`);
  for (const link of dead.slice(0, 10)) console.log(`  ${style.bold("Doesn't answer")}: ${link.url} (${link.status || link.error || "no answer"})`);
  if (!saved.changes.first && (saved.changes.added.length || saved.changes.removed.length)) console.log(`Since the last time: ${saved.changes.added.length} added, ${saved.changes.removed.length} removed.`);
  if (full) console.log(`llms-full.txt: ${full.pages.length} page${full.pages.length === 1 ? "" : "s"} in one file (${Math.round(full.text.length / 1000)} kB).`);
  for (const note of robots?.notes ?? []) console.log(style.dim(`robots.txt: ${note}`));
  console.log(`Written to ${shown(path.dirname(saved.file))}${path.sep} (llms.txt${full ? ", llms-full.txt" : ""}${robots?.changed ? ", robots.txt" : ""}); where each line comes from: ${shown(path.join(path.dirname(saved.file), "report.md"))}`);
  if (build.site) console.log(style.dim(`Serve it as plain text at ${build.site}/llms.txt.`));
  return problems.length || dead.length ? 1 : 0;
}
