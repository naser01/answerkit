import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/* ---------------------------------------------------------------
   Starting `answerkit run` once a day, without anyone there:
   - this computer's own scheduler: Task Scheduler on Windows (catches
     up when the computer was off), launchd on macOS, cron on Linux;
   - or GitHub Actions in the site's repository, which commits what the
     run changed.
   Installing either changes the computer or the repository, so the
   command shows exactly what it will do and waits for --yes.
   --------------------------------------------------------------- */

export type LocalPlatform = "windows" | "macos" | "linux";
export const platformOf = (value = process.platform): LocalPlatform => (value === "win32" ? "windows" : value === "darwin" ? "macos" : "linux");

/** A short, stable name for one workspace's schedule. */
export function scheduleName(workspace: string) {
  const resolved = path.resolve(workspace);
  return `answerkit-${path.basename(path.dirname(resolved)).replace(/[^A-Za-z0-9-]+/g, "-").slice(0, 30)}-${createHash("sha256").update(resolved.toLowerCase()).digest("hex").slice(0, 6)}`;
}

/** The two package files a GitHub release carries, for running a version that isn't on npm yet. */
export const RELEASES = "https://github.com/naser01/answerkit/releases/download";
export const releaseTarballs = (version: string) => [`${RELEASES}/v${version}/answerkit-core-${version}.tgz`, `${RELEASES}/v${version}/answerkit-${version}.tgz`];

/** npx arguments that start this version: from npm when it's published there, otherwise from the GitHub release. */
export function npxArgs(version: string, onNpm = true) {
  return onNpm ? ["--yes", `answerkit@${version}`] : ["--yes", ...releaseTarballs(version).flatMap((url) => ["--package", url]), "answerkit"];
}

/** Whether this version is on npm. ANSWERKIT_NO_REGISTRY=1 skips the check (offline tests) and assumes it isn't. */
export async function onNpm(version: string, fetcher: typeof fetch = fetch) {
  if (process.env.ANSWERKIT_NO_REGISTRY === "1") return false;
  try {
    return (await fetcher(`https://registry.npmjs.org/answerkit/${encodeURIComponent(version)}`, { signal: AbortSignal.timeout(10_000) })).ok;
  } catch {
    return false;
  }
}

/**
 * The command the scheduler runs. From a package downloaded by npx (a
 * cache that can be cleared) it's npx with this version pinned; from an
 * install or a checkout, the same Node and script that are running now.
 */
export function runCommand(workspace: string, version: string, script = process.argv[1] ?? "", node = process.execPath, published = true) {
  const dir = path.resolve(workspace);
  return /[\/]_npx[\/]/.test(script) ? { program: "npx", args: [...npxArgs(version, published), "run", "--dir", dir] } : { program: node, args: [path.resolve(script), "run", "--dir", dir] };
}

const quoteWindows = (value: string) => `"${value.replace(/"/g, '""')}"`;
const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export type LocalSchedule = { platform: LocalPlatform; name: string; files: { path: string; text: string; utf16?: boolean }[]; install: string[][]; remove: string[][]; query: string[]; logFile: string; time: string };

/** What a daily local schedule at `at` (HH:MM, local; or several) consists of: the files it writes and the commands it runs. */
export function localSchedule(workspace: string, command: { program: string; args: string[] }, at: string | string[] = "07:00", platform = platformOf()): LocalSchedule {
  const dir = path.resolve(workspace);
  const name = scheduleName(dir);
  const times = [at].flat().map((item) => item.split(":").map(Number));
  const time = [at].flat().join(" and ");
  const cache = path.join(dir, "cache");
  const logFile = path.join(cache, "run.log");
  if (platform === "windows") {
    const script = path.join(cache, "answerkit-run.cmd");
    const line = [command.program, ...command.args].map(quoteWindows).join(" ");
    const starts = times.map(([hour, minute]) => `2026-01-01T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`);
    const task = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Answerkit: the daily run for ${xml(dir)}</Description></RegistrationInfo>
  <Triggers>${starts.map((start) => `<CalendarTrigger><StartBoundary>${start}</StartBoundary><Enabled>true</Enabled><ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay></CalendarTrigger>`).join("")}</Triggers>
  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>true</RunOnlyIfNetworkAvailable>
    <ExecutionTimeLimit>PT2H</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author"><Exec><Command>cmd.exe</Command><Arguments>/c ${xml(quoteWindows(script))}</Arguments></Exec></Actions>
</Task>
`;
    const xmlFile = path.join(cache, `${name}.xml`);
    return {
      platform,
      name,
      logFile,
      time,
      files: [
        { path: script, text: `@echo off\r\ncd /d ${quoteWindows(dir)}\r\necho ==== %DATE% %TIME% >> ${quoteWindows(logFile)}\r\n${line} >> ${quoteWindows(logFile)} 2>&1\r\n` },
        { path: xmlFile, text: task, utf16: true },
      ],
      install: [["schtasks", "/Create", "/TN", `Answerkit\\${name}`, "/XML", xmlFile, "/F"]],
      remove: [["schtasks", "/Delete", "/TN", `Answerkit\\${name}`, "/F"]],
      query: ["schtasks", "/Query", "/TN", `Answerkit\\${name}`],
    };
  }
  if (platform === "macos") {
    const label = `com.answerkit.${name}`;
    const plist = path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
    const starts = times.map(([hour, minute]) => `<dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>`);
    const text = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>${[command.program, ...command.args].map((arg) => `<string>${xml(arg)}</string>`).join("")}</array>
  <key>WorkingDirectory</key><string>${xml(dir)}</string>
  <key>StartCalendarInterval</key>${starts.length === 1 ? starts[0] : `<array>${starts.join("")}</array>`}
  <key>StandardOutPath</key><string>${xml(logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict></plist>
`;
    return { platform, name, logFile, time, files: [{ path: plist, text }], install: [["launchctl", "load", "-w", plist]], remove: [["launchctl", "unload", "-w", plist]], query: ["launchctl", "list", label] };
  }
  const marker = `# answerkit:${name}`;
  const lines = times.map(([hour, minute]) => `${minute} ${hour} * * * cd '${dir}' && ${[command.program, ...command.args].map((arg) => `'${arg.replace(/'/g, "'\\''")}'`).join(" ")} >> '${logFile}' 2>&1 ${marker}`);
  return {
    platform,
    name,
    logFile,
    time,
    files: [],
    install: [["sh", "-c", `(crontab -l 2>/dev/null | grep -v '${marker}'; ${lines.map((line) => `echo "${line.replace(/"/g, '\\"')}"`).join("; ")}) | crontab -`]],
    remove: [["sh", "-c", `crontab -l 2>/dev/null | grep -v '${marker}' | crontab -`]],
    query: ["sh", "-c", `crontab -l 2>/dev/null | grep -q '${marker}'`],
  };
}

const run = (command: string[]) => spawnSync(command[0], command.slice(1), { encoding: "utf8", windowsHide: true });

export function installLocal(schedule: LocalSchedule) {
  fs.mkdirSync(path.dirname(schedule.logFile), { recursive: true });
  for (const file of schedule.files) {
    fs.mkdirSync(path.dirname(file.path), { recursive: true });
    fs.writeFileSync(file.path, file.utf16 ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(file.text.replace(/\n/g, "\r\n"), "utf16le")]) : file.text);
  }
  for (const command of schedule.install) {
    const result = run(command);
    if (result.status !== 0) throw new Error(`${command[0]} failed: ${(result.stderr || result.stdout).trim().split("\n")[0]}`);
  }
}

export function removeLocal(schedule: LocalSchedule) {
  for (const command of schedule.remove) run(command);
  for (const file of schedule.files) fs.rmSync(file.path, { force: true });
}

export function localInstalled(schedule: LocalSchedule) {
  return run(schedule.query).status === 0;
}

/**
 * A GitHub Actions workflow for the site's repository: every day it runs
 * `answerkit run` on the workspace and commits what changed. Keys come
 * from the repository's secrets.
 */
export function githubWorkflow(workspaceInRepo: string, version: string, at: string | string[] = "06:00", published = true) {
  const crons = [at].flat().map((time) => {
    const [hour, minute] = time.split(":").map(Number);
    return `    - cron: "${minute} ${hour} * * *"   # every day, ${time} UTC; the run decides what's due`;
  });
  const dir = workspaceInRepo.split(path.sep).join("/") || ".";
  return `# Answerkit: the daily run. It checks what AI assistants say on tracking days,
# writes due pieces on writing days, and sends approved pieces as drafts,
# within the caps in ${dir}/answerkit.yaml. Approving drafts is up to you.
# Add your keys as repository secrets: OPENAI_API_KEY and/or OPENROUTER_API_KEY
# (and DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD for the assistants asked in their app;
# WORDPRESS_USER, WORDPRESS_APP_PASSWORD, WEBFLOW_API_TOKEN if you publish there).
name: Answerkit
on:
  schedule:
${crons.join("\n")}
  workflow_dispatch:
permissions:
  contents: write
  pull-requests: write
concurrency:
  group: answerkit
  cancel-in-progress: false
jobs:
  run:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - name: Run what's due
        run: npx ${npxArgs(version, published).join(" ")} run --dir ${dir}
        env:
          OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
          OPENROUTER_API_KEY: \${{ secrets.OPENROUTER_API_KEY }}
          DATAFORSEO_LOGIN: \${{ secrets.DATAFORSEO_LOGIN }}
          DATAFORSEO_PASSWORD: \${{ secrets.DATAFORSEO_PASSWORD }}
          WORDPRESS_USER: \${{ secrets.WORDPRESS_USER }}
          WORDPRESS_APP_PASSWORD: \${{ secrets.WORDPRESS_APP_PASSWORD }}
          WEBFLOW_API_TOKEN: \${{ secrets.WEBFLOW_API_TOKEN }}
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
      - name: Keep what the run changed
        run: |
          git config user.name "answerkit[bot]"
          git config user.email "answerkit-bot@users.noreply.github.com"
          git add ${dir}
          if git diff --cached --quiet; then echo "Nothing changed."; else git commit -m "Answerkit run $(date -u +%F)" && git push; fi
`;
}
