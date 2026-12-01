import fs from "node:fs";
import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { BRAND, initWorkspace, InitError, runDoctor, WORKSPACE_DIR, type DoctorReport, type Status } from "@answerkit/core";
import { colourSupport, makeStyle } from "./terminal.ts";

const VERSION = (JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

const HELP = `${BRAND.credit} ${VERSION}: GEO and SEO for your coding agent.

Usage: npx answerkit <command> [options]

Commands:
  init [folder]   Create a workspace (default folder: ./${WORKSPACE_DIR}).
                  Adds missing files to an existing one; never overwrites.
      --site <url>    Your website, filled into profile.yaml
  doctor          Check the setup and say what to fix.
      --dir <folder>  The workspace to check (default: found from here)
      --offline       Don't check keys online
      --json          Print the result as JSON
  help            Show this help.

Options:
  -v, --version   Print the version.

Keys go in the workspace's .env file. Type them in yourself; never paste
them into a chat.`;

const style = makeStyle(colourSupport(process.stdout, process.env));
const LABELS: Record<Status, string> = {
  ok: "ok      ",
  todo: "to do   ",
  optional: style.dim("optional"),
  warn: style.bold("warning "),
  problem: style.bold("problem "),
};

class UsageError extends Error {}

function parse(args: string[], options: NonNullable<ParseArgsConfig["options"]>) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

function printDoctor(report: DoctorReport) {
  console.log(`${style.bold(BRAND.credit)} · doctor ${VERSION}`);
  console.log(style.dim(`Node.js ${report.node} · ${report.platform}${report.online ? "" : " · offline"}`));
  console.log("");
  for (const finding of report.findings) {
    const title = finding.status === "optional" ? style.dim(finding.title) : finding.title;
    console.log(`  ${LABELS[finding.status]}  ${title}`);
    for (const detail of finding.details ?? []) console.log(`              - ${detail}`);
    if (finding.fix) console.log(`              Fix: ${finding.fix}`);
  }
  const { ok, todo, optional, warn, problem } = report.counts;
  const parts = [`${ok} ok`, `${todo} to do`, `${warn} ${warn === 1 ? "warning" : "warnings"}`, `${problem} ${problem === 1 ? "problem" : "problems"}`];
  if (optional) parts.splice(2, 0, `${optional} optional`);
  console.log("");
  console.log(parts.join(" · "));
  if (!report.ok) console.log(style.bold("Fix the problems above, then run `npx answerkit doctor` again."));
  else if (todo) console.log(`${style.highlight("Nothing is broken.")} The "to do" items are what's left to set up.`);
  else console.log(style.highlight("All set."));
}

async function doctor(args: string[]) {
  const { values, positionals } = parse(args, {
    dir: { type: "string" },
    offline: { type: "boolean" },
    json: { type: "boolean" },
  });
  if (positionals.length) throw new UsageError(`doctor takes no folder argument; use --dir ${positionals[0]}`);
  const report = await runDoctor({ dir: values.dir as string | undefined, online: !values.offline });
  if (values.json) console.log(JSON.stringify({ version: VERSION, ...report }, null, 2));
  else printDoctor(report);
  return report.ok ? 0 : 1;
}

function init(args: string[]) {
  const { values, positionals } = parse(args, { site: { type: "string" } });
  if (positionals.length > 1) throw new UsageError("init takes one folder at most.");
  const folder = positionals[0] ?? WORKSPACE_DIR;
  const result = initWorkspace(folder, { site: values.site as string | undefined });
  const shown = path.relative(process.cwd(), result.dir) || ".";
  const envPath = path.join(shown, ".env");

  if (!result.kept.length) console.log(style.highlight(`Created a workspace in ${shown}`));
  else if (result.created.length) console.log(`Added missing files to the workspace in ${shown}`);
  else console.log(`The workspace in ${shown} already has every file; nothing changed.`);
  if (result.created.length) console.log(`  created: ${result.created.join(", ")}`);
  if (result.kept.length) console.log(`  kept as they were: ${result.kept.join(", ")}`);
  console.log("");
  console.log("Next:");
  console.log(`  1. Copy ${path.join(shown, ".env.example")} to ${envPath} and type your API keys into it.`);
  console.log("     Do this yourself: never paste keys into a chat with your agent.");
  console.log(`  2. Fill in profile.yaml, questions.yaml and competitors.yaml in ${shown}.`);
  console.log(`  3. Check everything: npx answerkit doctor${positionals[0] ? ` --dir ${positionals[0]}` : ""}`);
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case undefined:
      case "help":
      case "-h":
      case "--help":
        console.log(HELP);
        return 0;
      case "-v":
      case "--version":
      case "version":
        console.log(VERSION);
        return 0;
      case "init":
        return init(rest);
      case "doctor":
        return await doctor(rest);
      default:
        throw new UsageError(`Unknown command "${command}".`);
    }
  } catch (error) {
    if (error instanceof UsageError || error instanceof InitError) {
      console.error(error.message);
      if (error instanceof UsageError) console.error("Run `npx answerkit help` for the commands.");
      return 2;
    }
    throw error;
  }
}
