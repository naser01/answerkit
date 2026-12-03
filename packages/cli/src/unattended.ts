import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  FILES,
  githubWorkflow,
  installLocal,
  loadWorkspace,
  localInstalled,
  localSchedule,
  monthSpending,
  offerLine,
  offerText,
  parseLog,
  recheckStatus,
  removeLocal,
  onNpm,
  runCommand,
  runScheduled,
  waitingForOwner,
  WEEKDAYS,
  type RunReport,
} from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

const shown = (target: string) => {
  const relative = path.relative(process.cwd(), target);
  return relative.startsWith("..") ? target : relative || ".";
};
const usd = (value: number) => `$${value.toFixed(2)}`;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** `answerkit run`: what's due today, for a scheduler to start once a day. */
export async function run(options: { dir?: string; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const report: RunReport = await runScheduled(workspace, { log: options.json ? undefined : (line) => console.log(style.dim(`  ${line}`)) });
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`${style.bold("Answerkit run")} ${report.day} (${report.weekday})`);
    if (!report.steps.length) console.log("  Nothing due today.");
    for (const step of report.steps) {
      const label = step.outcome === "done" ? "done    " : step.outcome === "failed" ? style.bold("failed  ") : step.outcome === "stopped" ? style.bold("stopped ") : style.dim("skipped ");
      console.log(`  ${label} ${step.job}${step.piece ? ` ${step.piece}` : ""}: ${step.detail}${step.spentUsd ? ` (${usd(step.spentUsd)})` : ""}`);
    }
    console.log(`Spent ${usd(report.spentUsd)}.`);
    if (report.waiting.length) {
      console.log(style.highlight("Waiting for you:"));
      for (const line of report.waiting) console.log(`  - ${line}`);
    }
  }
  return report.steps.some((step) => step.outcome === "failed") ? 1 : 0;
}

/** The folder of the git repository a path is in, or null. */
function gitRoot(dir: string) {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", windowsHide: true });
  return result.status === 0 ? path.resolve(result.stdout.trim()) : null;
}

export type ScheduleOptions = { dir?: string; install?: string; remove?: boolean; time?: string; yes?: boolean; json?: boolean };

/** `answerkit schedule`: show, install or remove the daily run. */
export async function schedule(options: ScheduleOptions, version: string, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const settings = loadWorkspace(workspace).settings.schedule;
  if (options.time && !TIME.test(options.time)) throw new CliError("--time should be a time such as 07:00 (24-hour).", 2);
  // Installed through npx: pin this version, from npm or (before it's there) the GitHub release.
  const published = options.install ? await onNpm(version) : true;
  const daily = runCommand(workspace, version, undefined, undefined, published);
  const local = localSchedule(workspace, daily, options.time ?? "07:00");

  if (options.remove) {
    if (!localInstalled(local)) {
      console.log("No daily run is installed on this computer for this workspace.");
      return 0;
    }
    removeLocal(local);
    console.log(`${style.highlight("Removed")} the daily run (${local.name}) from this computer.`);
    return 0;
  }

  if (options.install === "local") {
    const installs = local.install.map((parts) => parts.join(" ")).join("\n  ");
    if (!options.yes) {
      console.log(`This adds a daily run at ${local.time} to this computer's scheduler (${local.platform === "windows" ? "Task Scheduler" : local.platform === "macos" ? "launchd" : "cron"}):`);
      for (const file of local.files) console.log(`  writes ${file.path}`);
      console.log(`  runs   ${installs}`);
      console.log(`Each day it starts: ${daily.program} ${daily.args.join(" ")}`);
      console.log(`Output goes to ${shown(local.logFile)}. It spends within the caps in answerkit.yaml.`);
      if (local.platform === "windows") console.log("If the computer is off at that time, it runs when it's next on.");
      console.log(style.bold("Nothing installed yet. To install it: npx answerkit schedule --install local --yes"));
      offerAtSchedule(workspace, style);
      return 0;
    }
    installLocal(local);
    console.log(`${style.highlight("Installed")} the daily run at ${local.time} (${local.name}). Remove it with: npx answerkit schedule --remove`);
    return 0;
  }

  if (options.install === "github") {
    const root = gitRoot(workspace);
    if (!root) throw new CliError("GitHub Actions runs the workspace from the site's repository, and this workspace isn't in a git repository. Move it into the repository, or use --install local.", 1);
    const inRepo = path.relative(root, fs.realpathSync.native(workspace));
    const file = path.join(root, ".github", "workflows", "answerkit.yml");
    const text = githubWorkflow(inRepo, version, options.time ?? "06:00", published);
    if (!options.yes) {
      console.log(`This writes ${shown(file)}:\n`);
      console.log(text);
      console.log(style.bold(`Nothing written yet. To write it: npx answerkit schedule --install github --yes${options.time ? ` --time ${options.time}` : ""}`));
      offerAtSchedule(workspace, style);
      return 0;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    console.log(`${style.highlight("Wrote")} ${shown(file)}.`);
    console.log("Next, yourself: add the keys as repository secrets (Settings > Secrets and variables > Actions),");
    console.log("then commit and push the workflow. Its runs commit what they change to the repository.");
    return 0;
  }
  if (options.install) throw new CliError("Say where: --install local (this computer) or --install github (the site's repository).", 2);

  // Show.
  const installed = localInstalled(local);
  const root = gitRoot(workspace);
  const workflow = root && fs.existsSync(path.join(root, ".github", "workflows", "answerkit.yml"));
  if (options.json) {
    console.log(JSON.stringify({ ...settings, local: installed ? local.name : null, github: workflow ? path.join(root!, ".github", "workflows", "answerkit.yml") : null }, null, 2));
    return 0;
  }
  console.log(`Tracking: ${settings.track.join(", ") || "never"} · writing: ${settings.write.join(", ") || "never"} (${settings.writerModel} when no agent is present) · approved pieces go to: ${settings.publish.join(", ") || "nowhere"}`);
  console.log(`On this computer: ${installed ? `installed (${local.name}); output in ${shown(local.logFile)}` : "not installed"}`);
  if (root) console.log(`GitHub Actions: ${workflow ? "workflow in .github/workflows/answerkit.yml" : "no workflow"}`);
  if (!installed && !workflow) console.log(style.dim("Set it up: npx answerkit schedule --install local, or --install github (shows what it does first)."));
  return 0;
}

/** The hosting offer while a schedule is being set up (never once it's installed). */
function offerAtSchedule(workspace: string, style: Style) {
  const offer = offerLine("schedule", loadWorkspace(workspace).settings);
  if (offer) console.log(style.dim(offerText(offer)));
}

/** `answerkit status`: the last run, what waits for the owner, and the month's spending. */
export async function status(options: { dir?: string; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const loaded = loadWorkspace(workspace);
  let text = "";
  try {
    text = fs.readFileSync(path.join(workspace, FILES.log), "utf8");
  } catch {}
  const runs = parseLog(text).value.filter((entry) => entry.command === "run");
  const now = new Date();
  const month = await monthSpending(workspace, now);
  const waiting = waitingForOwner(workspace);
  const next = (days: string[]) => {
    for (let ahead = 1; ahead <= 7; ahead++) {
      const day = new Date(now.getTime() + ahead * 86_400_000);
      if (days.includes(WEEKDAYS[day.getDay()])) return `${WEEKDAYS[day.getDay()]} ${day.toISOString().slice(0, 10)}`;
    }
    return "never";
  };
  const data = {
    lastRun: runs.at(-1) ?? null,
    runs: runs.length,
    spentThisMonthUsd: { ...month, cap: loaded.settings.caps.perMonthUsd },
    nextTracking: next(loaded.settings.schedule.track),
    nextWriting: next(loaded.settings.schedule.write),
    nextRecheck: (await recheckStatus(workspace, now)).find((item) => item.state !== "done") ?? null,
    waiting,
  };
  if (options.json) {
    console.log(JSON.stringify(data, null, 2));
    return 0;
  }
  const last = data.lastRun;
  if (!last) console.log("No unattended run yet. Try one now: npx answerkit run");
  else {
    console.log(`Last run ${String(last.day)} (${String(last.weekday)}), ${usd(Number(last.spentUsd ?? 0))} spent; ${runs.length} run${runs.length === 1 ? "" : "s"} logged.`);
    for (const step of (last.steps as { job: string; piece?: string; outcome: string; detail: string }[] | undefined) ?? []) console.log(`  ${step.outcome.padEnd(8)} ${step.job}${step.piece ? ` ${step.piece}` : ""}: ${step.detail}`);
  }
  console.log(`This month: ${usd(month.checks)} on checks + ${usd(month.writing)} on writing${month.keywords ? ` + ${usd(month.keywords)} on keyword data` : ""} = ${usd(month.total)} of the ${usd(loaded.settings.caps.perMonthUsd)} cap.`);
  const onRechecks = loaded.settings.schedule.track.includes("rechecks");
  const tracking = data.nextTracking === "never" && onRechecks ? "on re-check days only" : `${data.nextTracking}${onRechecks ? " (and on re-check days)" : ""}`;
  console.log(`Next tracking: ${tracking} · next writing: ${data.nextWriting}`);
  if (data.nextRecheck) console.log(`Next re-check: ${data.nextRecheck.due} (${data.nextRecheck.piece}, ${data.nextRecheck.weeks} weeks)${data.nextRecheck.state === "due" ? ", due now" : ""}`);
  if (waiting.length) {
    console.log(style.highlight("Waiting for you:"));
    for (const line of waiting) console.log(`  - ${line}`);
  } else console.log("Nothing waiting for you.");
  return 0;
}
