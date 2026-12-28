import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  FileCheckStore,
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
  parseSettings,
  quotePace,
  recheckStatus,
  removeLocal,
  onNpm,
  runCommand,
  runScheduled,
  setSettingText,
  SettingsTextError,
  waitingForOwner,
  WEEKDAYS,
  type CheckRecords,
  type PaceQuote,
  type RunReport,
} from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

const shown = (target: string) => {
  const relative = path.relative(process.cwd(), target);
  return relative.startsWith("..") ? target : relative || ".";
};
const usd = (value: number) => `$${value.toFixed(2)}`;
/** Days as the owner would write them: "daily" for all seven, rechecks kept. */
const daysText = (days: string[]) => {
  if (!days.length) return "never";
  const every = WEEKDAYS.every((day) => days.includes(day));
  return every ? ["daily", ...days.filter((day) => !(WEEKDAYS as readonly string[]).includes(day))].join(", ") : days.join(", ");
};

type LoggedAlert = { kind?: string; title: string; detail?: string; causes?: string[] };

function printAlerts(alerts: LoggedAlert[], style: Style) {
  if (!alerts.length) return;
  console.log(style.bold(alerts.length === 1 ? "New since the last check:" : `${alerts.length} things new since the last check:`));
  for (const alert of alerts) {
    console.log(`  - ${alert.title}`);
    if (alert.detail) console.log(style.dim(`    ${alert.detail}`));
    if (alert.causes?.length) console.log(style.dim(`    Changed at the same time: ${alert.causes.join("; ")}.`));
  }
}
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
    printAlerts(report.alerts, style);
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

export type ScheduleOptions = { dir?: string; install?: string; remove?: boolean; time?: string; times?: string; track?: string; yes?: boolean; json?: boolean };

const checks = (value: number) => (Math.round(value * 10) / 10).toString();

async function allRecords(workspace: string) {
  const store = new FileCheckStore(workspace);
  const out: CheckRecords[] = [];
  for (const id of await store.listChecks()) out.push(await store.light(id));
  return out;
}

/** One line on what a pace costs a month. */
function paceLine(quote: PaceQuote) {
  if (!quote.days.length) return "no tracking day, so nothing a month (re-checks aside)";
  return `about ${checks(quote.checksPerMonth)} checks a month${quote.perDay > 1 ? ` (${quote.perDay} a day)` : ""} of ${quote.perCheck.answers} answers, usually about ${usd(quote.perMonth.typicalUsd)} a month (about ${usd(quote.perCheck.typicalUsd)} a check${quote.perCheck.measured ? ", from what your answers cost" : ", from list prices"})`;
}

/** The days given to --track: daily, or weekdays (and rechecks), comma-separated. */
function trackValue(value: string): string | string[] {
  const parts = value.toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (parts.length === 1 && parts[0] === "daily") return "daily";
  const allowed = [...WEEKDAYS, "rechecks"];
  const wrong = parts.find((part) => !allowed.includes(part));
  if (!parts.length || wrong) throw new CliError(`--track takes daily, or days such as monday,thursday (and rechecks)${wrong ? `; "${wrong}" isn't one` : ""}.`, 2);
  return [...new Set(parts)];
}

/**
 * Sets schedule: track: in answerkit.yaml. Only that line changes (and a
 * list written under it): the rest of the owner's file, comments and
 * spacing included, stays as it is.
 */
export function setTrackText(text: string, value: string | string[]) {
  const written = typeof value === "string" ? value : `[${value.join(", ")}]`;
  let result: string;
  try {
    result = setSettingText(text, "schedule", "track", value);
  } catch (error) {
    if (error instanceof SettingsTextError) throw new CliError(error.message);
    throw error;
  }
  const parsed = parseSettings(result);
  const wanted = typeof value === "string" ? [...WEEKDAYS] : value;
  if ([...parsed.value.schedule.track].sort().join() !== [...wanted].sort().join()) {
    throw new CliError(`Couldn't set track: in answerkit.yaml on its own; set it by hand to ${written}.`);
  }
  return result;
}

/** The times given to --times, in order; none for one check a day. */
function timesValue(value: string): string[] {
  const parts = value.toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (parts.length === 1 && parts[0] === "none") return [];
  const wrong = parts.find((part) => !TIME.test(part));
  if (!parts.length || wrong) throw new CliError(`--times takes times of day such as 07:00,19:00 (24-hour), or none${wrong ? `; "${wrong}" isn't one` : ""}.`, 2);
  return [...new Set(parts)].sort();
}

/** Sets schedule: times: in answerkit.yaml, and nothing else in it. */
export function setTimesText(text: string, times: string[]) {
  let result: string;
  try {
    result = setSettingText(text, "schedule", "times", times);
  } catch (error) {
    if (error instanceof SettingsTextError) throw new CliError(error.message);
    throw error;
  }
  if ((parseSettings(result).value.schedule.times ?? []).join() !== times.join()) throw new CliError(`Couldn't set times: in answerkit.yaml on its own; set it by hand to [${times.join(", ")}].`);
  return result;
}

function setTrack(workspace: string, value: string | string[]) {
  const file = path.join(workspace, FILES.settings);
  fs.writeFileSync(file, setTrackText(fs.readFileSync(file, "utf8"), value));
}

/** `answerkit schedule`: show, install or remove the daily run, and set how often to track. */
export async function schedule(options: ScheduleOptions, version: string, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const loaded = loadWorkspace(workspace);
  const settings = loaded.settings.schedule;

  if (options.times && (options.track || options.install)) throw new CliError("Set --times on its own first, then --track or --install.", 2);
  if (options.times) {
    const times = timesValue(options.times);
    const history = await allRecords(workspace);
    const wanted = quotePace(loaded, history, settings.track, times);
    console.log(`Checks now (${settings.times ? settings.times.join(", ") : "one a day"}): ${paceLine(quotePace(loaded, history))}.`);
    console.log(`Checks at ${times.join(", ") || "one time a day"}: ${paceLine(wanted)}; at most about ${usd(wanted.perMonth.maxUsd)}.`);
    if (wanted.days.length && !wanted.fits) {
      console.log(style.bold(`That's over your monthly cap of ${usd(wanted.capUsd)}: it pays for about ${wanted.checksWithinCap} checks a month, so checks would stop at the cap. Raise caps: per_month_usd in answerkit.yaml, or check less often.`));
    }
    if (times.length > 1) console.log(style.dim("Several checks a day narrow the margins a little and cost as many times more: a day's answers are much alike. One a day is enough for most."));
    if (!options.yes) {
      console.log(style.bold(`Nothing changed yet. To set it: npx answerkit schedule --times ${options.times} --yes`));
      return 0;
    }
    const file = path.join(workspace, FILES.settings);
    fs.writeFileSync(file, setTimesText(fs.readFileSync(file, "utf8"), times));
    console.log(`${style.highlight("Set")} schedule: times: [${times.join(", ")}] in answerkit.yaml. The run has to be started at ${times.length > 1 ? "those times" : "that time"}: npx answerkit schedule --install local (or github) again.`);
    return 0;
  }

  if (options.track) {
    const value = trackValue(options.track);
    const days = typeof value === "string" ? WEEKDAYS : value;
    const history = await allRecords(workspace);
    const now = quotePace(loaded, history);
    const wanted = quotePace(loaded, history, days);
    console.log(`Tracking now (${daysText(settings.track)}): ${paceLine(now)}.`);
    console.log(`Tracking ${value === "daily" ? "daily" : (value as string[]).join(", ")}: ${paceLine(wanted)}; at most about ${usd(wanted.perMonth.maxUsd)}.`);
    if (wanted.days.length && !wanted.fits) {
      console.log(style.bold(`That's over your monthly cap of ${usd(wanted.capUsd)}: it pays for about ${wanted.checksWithinCap} checks a month, so checks would stop at the cap. Raise caps: per_month_usd in answerkit.yaml, or track less often.`));
    } else if (wanted.days.length) console.log(`It fits your monthly cap of ${usd(wanted.capUsd)}, with writing and the rest also counted against it.`);
    if (value === "daily") console.log(style.dim("Daily is worth it around a launch, a page going live or a bad week, to see a change sooner; weekly is enough otherwise. Answers vary from one day to the next, so a single day proves little: the report pools the period."));
    if (value !== "daily" && settings.track.includes("rechecks") && !value.includes("rechecks")) {
      console.log(`This leaves out rechecks (a check on the days a page's re-check is due). To keep it: npx answerkit schedule --track ${[...value, "rechecks"].join(",")}`);
    }
    if (!options.yes) {
      console.log(style.bold(`Nothing changed yet. To set it: npx answerkit schedule --track ${options.track} --yes`));
      return 0;
    }
    setTrack(workspace, value);
    console.log(`${style.highlight("Set")} schedule: track: ${value === "daily" ? "daily" : `[${(value as string[]).join(", ")}]`} in answerkit.yaml. The daily run follows it from its next start.`);
    return 0;
  }

  if (options.time && !TIME.test(options.time)) throw new CliError("--time should be a time such as 07:00 (24-hour).", 2);
  // Installed through npx: pin this version, from npm or (before it's there) the GitHub release.
  const published = options.install ? await onNpm(version) : true;
  const daily = runCommand(workspace, version, undefined, undefined, published);
  if (options.time && settings.times) throw new CliError(`answerkit.yaml has times: [${settings.times.join(", ")}], which the run is started at. Change them with --times instead.`, 2);
  const local = localSchedule(workspace, daily, options.time ?? settings.times ?? "07:00");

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
    const text = githubWorkflow(inRepo, version, options.time ?? settings.times ?? "06:00", published);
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
    const history = await allRecords(workspace);
    console.log(JSON.stringify({ ...settings, local: installed ? local.name : null, github: workflow ? path.join(root!, ".github", "workflows", "answerkit.yml") : null, pace: quotePace(loaded, history), daily: quotePace(loaded, history, WEEKDAYS) }, null, 2));
    return 0;
  }
  console.log(`Tracking: ${daysText(settings.track)}${settings.times ? ` at ${settings.times.join(", ")}` : ""} · writing: ${daysText(settings.write)} (${settings.writerModel} when no agent is present) · approved pieces go to: ${settings.publish.join(", ") || "nowhere"}`);
  const history = await allRecords(workspace);
  const pace = quotePace(loaded, history);
  const dailyQuote = quotePace(loaded, history, WEEKDAYS);
  if (pace.perCheck.answers) {
    console.log(`Tracking at this pace: ${paceLine(pace)}; monthly cap ${usd(pace.capUsd)}.`);
    if (pace.days.length < 7) console.log(style.dim(`Daily would be about ${usd(dailyQuote.perMonth.typicalUsd)} a month${dailyQuote.fits ? "" : `, over the cap (it pays for about ${dailyQuote.checksWithinCap} checks)`}. See: npx answerkit schedule --track daily`));
  }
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
    // The alerts of the last run that raised any, so a quiet day after doesn't hide them.
    const raised = [...runs].reverse().find((entry) => Array.isArray(entry.alerts) && entry.alerts.length);
    if (raised) {
      if (raised !== last) console.log(style.dim(`From the run on ${String(raised.day)}:`));
      printAlerts(raised.alerts as LoggedAlert[], style);
    }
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
