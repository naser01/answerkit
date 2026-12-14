import path from "node:path";
import {
  ANSWER_TEST_MODEL,
  answerTestLine,
  answerTestModel,
  answerTestQuestions,
  answerTestQuote,
  appendLog,
  FILES,
  loadWorkspace,
  monthSpending,
  refreshLlms,
  reportAnswerTest,
  runAnswerTest,
  saveAnswerTest,
  useEnvFile,
  WORDPRESS_PLUGIN,
  workspaceLlms,
} from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

const shown = (target: string) => {
  const relative = path.relative(process.cwd(), target);
  return relative.startsWith("..") ? target : relative || ".";
};

/** `answerkit llms --answer-test`: the buyer questions put to a model given only the llms.txt, quoted first, scored by rules. */
export async function llmsAnswerTest(options: { dir?: string; yes?: boolean; model?: string; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  useEnvFile(path.join(workspace, FILES.env));
  const file = workspaceLlms(workspace);
  if (!file) throw new CliError("There's no llms.txt to test yet: run npx answerkit llms first.", 2);
  const questions = answerTestQuestions(workspace);
  if (!questions.length) throw new CliError("There are no buyer questions to ask: add some to questions.yaml (or unpause them).", 2);
  const model = options.model ?? ANSWER_TEST_MODEL;
  const ask = answerTestModel(model);
  const quote = answerTestQuote(questions.length, file.length, model);
  if (!options.yes) {
    if (options.json) {
      console.log(JSON.stringify({ questions: questions.length, model, fileChars: file.length, quoteUsd: quote }, null, 2));
      return 0;
    }
    console.log(`Puts ${questions.length} buyer question${questions.length === 1 ? "" : "s"} to ${model}, given only llms.txt (${Math.round(file.length / 1000)} kB) and nothing else, and scores each answer: from the file or not, naming the business or not, every number in the file, prices as facts.md has them.`);
    console.log(style.bold(`At most $${quote.toFixed(3)}; nothing spent yet. To go ahead: npx answerkit llms --answer-test${options.model ? ` --model ${options.model}` : ""} --yes`));
    if (!ask) console.log(style.dim("It needs OPENAI_API_KEY or OPENROUTER_API_KEY in .env."));
    return 0;
  }
  if (!ask) throw new CliError("The answer test needs OPENAI_API_KEY or OPENROUTER_API_KEY in .env.", 2);
  const { perRunUsd, perMonthUsd } = loadWorkspace(workspace).settings.caps;
  const month = await monthSpending(workspace);
  if (quote > perRunUsd) throw new CliError(`That could cost $${quote.toFixed(2)}, over the $${perRunUsd.toFixed(2)} per-run cap.`);
  if (month.total + quote > perMonthUsd) throw new CliError(`That could take this month's spending to $${(month.total + quote).toFixed(2)}, over the $${perMonthUsd.toFixed(2)} monthly cap.`);
  const test = await runAnswerTest(workspace, { ask, file, questions });
  const saved = saveAnswerTest(workspace, test);
  reportAnswerTest(workspace, test);
  appendLog(workspace, { command: "llms", answerTest: test.questions, answered: test.summary.answered, named: test.summary.named, spentUsd: test.costUsd });
  if (options.json) {
    console.log(JSON.stringify(test, null, 2));
    return 0;
  }
  console.log(answerTestLine(test, file));
  const gaps = test.items.filter((item) => item.verdict === "not in the file");
  if (gaps.length) {
    console.log("The file doesn't answer:");
    for (const item of gaps.slice(0, 10)) console.log(style.dim(`  ${item.question}`));
  }
  for (const item of test.items.filter((entry) => entry.verdict === "says something the file doesn't")) console.log(`  ${style.bold("Said what the file doesn't hold")}: ${item.question} (${[...item.unsupported, ...item.wrongPrices].join(", ")})`);
  console.log(`Every answer: ${shown(saved.markdown)}`);
  return 0;
}

/** The live plan without the files' text. */
function liveSummary(live: Awaited<ReturnType<typeof refreshLlms>>["live"]) {
  if (!live) return null;
  if (live.mode === "update") return { mode: live.mode, files: live.files.map((file) => file.path), collections: live.collections };
  if (live.mode === "install") return { mode: live.mode, files: live.install.files.map((file) => `${file.remove ? "removed: " : ""}${file.path}`), routes: live.install.routes, rewrites: live.install.rewrites, collections: live.collections };
  return live;
}

/** `answerkit llms`: the site's llms.txt, written from what the kit knows, checked, and (with --send) sent to the site's repository. */
export async function llms(options: { dir?: string; offline?: boolean; send?: boolean; push?: boolean; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  // Sending reads the sign-ins (GITHUB_TOKEN, WORDPRESS_USER and WORDPRESS_APP_PASSWORD) from the workspace's .env.
  useEnvFile(path.join(workspace, FILES.env));
  const refreshed = await refreshLlms(workspace, { offline: options.offline, send: options.send, push: options.push });
  const { build, links, full, robots, sent, held, changes } = refreshed;
  const wordpress = refreshed.wordpress;
  const linkCount = build.sections.reduce((sum, section) => sum + section.links.length, 0);
  const dead = (links ?? []).filter((link) => link.status !== 200);
  const problems = build.issues.filter((issue) => issue.level === "problem");
  appendLog(workspace, {
    command: "llms",
    links: linkCount,
    facts: build.facts.length,
    problems: problems.length,
    dead: dead.length,
    ...(options.send ? { sent: sent ? sent.mode : wordpress ? `wordpress ${wordpress.outcome}` : "no", ...(sent?.pullRequest ? { pullRequest: sent.pullRequest.url } : {}), ...(held ? { held } : {}) } : {}),
  });
  const failed = problems.length || dead.length || refreshed.sendFailed ? 1 : 0;
  if (options.json) {
    console.log(JSON.stringify({ file: refreshed.file, changes, basis: build.basis, sections: build.sections, issues: build.issues, links, place: refreshed.place, live: liveSummary(refreshed.live), sent, wordpress, held }, null, 2));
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
  else if (wordpress?.outcome === "sent" || wordpress?.outcome === "unchanged") {
    console.log(`${wordpress.outcome === "sent" ? "Sent" : "Already there"}: the site's ${WORDPRESS_PLUGIN.name} plugin${wordpress.plugin ? ` ${wordpress.plugin}` : ""} has the kit's part, and makes llms.txt, llms-full.txt and the Markdown copies from the site's live content (${wordpress.posts} post${wordpress.posts === 1 ? "" : "s"} now).`);
    if (wordpress.other) console.log(style.dim(`${wordpress.other} makes /llms.txt on this site, so the plugin leaves that file to it: turn ${wordpress.other}'s llms.txt off to have the plugin's.`));
  } else if (held) console.log(`${style.bold("Not sent")}: ${held}`);
  else if (refreshed.place?.kind === "own") console.log(style.dim(`The site makes its own llms.txt (${refreshed.place.own.join(", ")}): compare it with the kit's.`));
  else if (refreshed.live?.mode === "install") console.log(style.dim(`The site can make llms.txt itself from its posts (${refreshed.live.collections.map((collection) => collection.dir).join(", ")}): npx answerkit llms --send --push opens the pull request that adds the routes.`));
  else if (refreshed.live?.mode === "update") console.log(style.dim("The site makes llms.txt itself from its posts; to send the kit's part (answerkit/llms.json): npx answerkit llms --send --push"));
  else if (refreshed.place) console.log(style.dim(`To send it to the site's repository (${refreshed.place.folder ? `${refreshed.place.folder}/` : ""}llms.txt): npx answerkit llms --send --push`));
  else if (build.site) console.log(style.dim(`Serve it as plain text at ${build.site}/llms.txt (llms/report.md says where, by platform). On WordPress, the ${WORDPRESS_PLUGIN.name} plugin makes it from the site's live content, and npx answerkit llms --send gives it the kit's part.`));
  return failed;
}
