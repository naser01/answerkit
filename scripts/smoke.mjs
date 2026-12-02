// Clean-machine check. Packs both packages the way they'd be published, then,
// in an empty folder with an empty npm cache and no API keys, runs:
//   npx answerkit doctor      (no workspace yet: must run and exit 0)
//   npx answerkit init
//   npx answerkit doctor      (workspace found, files valid, exit 0)
//   npx answerkit check       (says what to fill in first, exit 1, spends nothing)
//
//   node scripts/smoke.mjs                    pack from this checkout, then run
//   node scripts/smoke.mjs --tarballs <dir>   run against tarballs packed earlier
//
// Needs network access to the npm registry for the packages' own dependencies.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({ options: { tarballs: { type: "string" }, keep: { type: "boolean" } } });

const work = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-smoke-"));
const project = path.join(work, "project");
const cache = path.join(work, "npm-cache");
fs.mkdirSync(project);
fs.mkdirSync(cache);

// Run npm and npx through the same Node, without a shell, on every OS.
const npmCli = process.env.npm_execpath && /npm-cli\.js$/.test(process.env.npm_execpath) ? process.env.npm_execpath : null;
function npm(tool, args, cwd, env) {
  const command = npmCli ? process.execPath : process.platform === "win32" ? `${tool}.cmd` : tool;
  const fullArgs = npmCli ? [path.join(path.dirname(npmCli), `${tool}-cli.js`), ...args] : args;
  const result = spawnSync(command, fullArgs, { cwd, env, encoding: "utf8", shell: !npmCli && process.platform === "win32" });
  if (result.error) throw result.error;
  return result;
}

// A clean environment: no npm settings inherited from a parent `npm run`, no keys.
const env = {};
for (const [name, value] of Object.entries(process.env)) {
  if (/^npm_/i.test(name) || /^(OPENAI_API_KEY|OPENROUTER_API_KEY|GOOGLE_SERVICE_ACCOUNT_(FILE|JSON))$/i.test(name)) continue;
  env[name] = value;
}
Object.assign(env, {
  npm_config_cache: cache,
  npm_config_update_notifier: "false",
  npm_config_fund: "false",
  npm_config_audit: "false",
  npm_config_yes: "true",
  NO_COLOR: "1",
});

let tarballs = values.tarballs ? path.resolve(values.tarballs) : null;
if (!tarballs) {
  tarballs = path.join(work, "packages");
  fs.mkdirSync(tarballs);
  const packed = npm("npm", ["pack", "--workspace", "packages/core", "--workspace", "packages/cli", "--pack-destination", tarballs], ROOT, {
    ...env,
    npm_config_cache: path.join(work, "pack-cache"),
  });
  if (packed.status !== 0) {
    console.error(packed.stdout, packed.stderr);
    throw new Error("npm pack failed");
  }
}
const files = fs.readdirSync(tarballs).filter((file) => file.endsWith(".tgz"));
const core = files.find((file) => file.startsWith("answerkit-core-"));
const cli = files.find((file) => /^answerkit-\d/.test(file));
if (!core || !cli) throw new Error(`Expected answerkit-core-*.tgz and answerkit-*.tgz in ${tarballs}; found ${files.join(", ") || "nothing"}`);

const packages = ["--package", path.join(tarballs, core), "--package", path.join(tarballs, cli)];
let failures = 0;
function step(label, args, check) {
  const result = npm("npx", ["--yes", ...packages, "answerkit", ...args], project, env);
  let problem = null;
  try {
    problem = check(result);
  } catch (error) {
    problem = error.message;
  }
  console.log(`${problem ? "FAIL" : "ok  "}  ${label}`);
  if (problem) {
    failures++;
    console.log(`      ${problem}`);
    console.log(`      exit ${result.status}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`);
  }
  return result;
}

console.log(`Clean-machine check on ${process.platform} ${process.arch}, Node.js ${process.versions.node}`);
console.log(`  packages: ${core}, ${cli}`);
console.log(`  empty folder: ${project}`);

step("npx answerkit --version", ["--version"], (r) => (r.status === 0 && /^\d+\.\d+\.\d+/.test(r.stdout.trim()) ? null : "no version printed"));
step("npx answerkit doctor, before any setup", ["doctor"], (r) =>
  r.status !== 0 ? `exit code ${r.status}` : r.stdout.includes("No workspace") ? null : "doesn't say there's no workspace",
);
step("npx answerkit init", ["init", "--site", "example.com"], (r) =>
  r.status !== 0 ? `exit code ${r.status}` : fs.existsSync(path.join(project, "answerkit", "answerkit.yaml")) ? null : "no answerkit/answerkit.yaml",
);
step("npx answerkit doctor --json, after init", ["doctor", "--json", "--offline"], (r) => {
  if (r.status !== 0) return `exit code ${r.status}`;
  const report = JSON.parse(r.stdout);
  if (!report.ok) return "reports problems";
  if (path.resolve(report.workspace) !== fs.realpathSync(path.join(project, "answerkit")) && path.resolve(report.workspace) !== path.join(project, "answerkit")) {
    return `found the wrong workspace: ${report.workspace}`;
  }
  const bad = report.findings.filter((finding) => finding.id.startsWith("file:") && finding.status === "problem");
  return bad.length ? `file problems: ${bad.map((finding) => finding.title).join("; ")}` : null;
});

step("npx answerkit check, before the brand files are filled in", ["check"], (r) =>
  r.status === 1 && /no brand name/.test(r.stderr) ? null : `expected exit 1 saying there's no brand name, got exit ${r.status}`,
);

step("npx answerkit schedule --install local, without --yes: shows, installs nothing", ["schedule", "--install", "local"], (r) =>
  r.status === 0 && /Nothing installed yet/.test(r.stdout) ? null : `expected a preview and exit 0, got exit ${r.status}: ${r.stderr.trim().split("\n")[0]}`,
);

step("npx answerkit status, before any run", ["status"], (r) =>
  r.status === 0 && /No unattended run yet/.test(r.stdout) ? null : `expected exit 0 saying there's no run yet, got exit ${r.status}: ${r.stderr.trim().split("\n")[0]}`,
);

if (values.keep) console.log(`Kept ${work}`);
else fs.rmSync(work, { recursive: true, force: true });
console.log(failures ? `${failures} step(s) failed.` : "Clean-machine check passed.");
process.exit(failures ? 1 : 0);
