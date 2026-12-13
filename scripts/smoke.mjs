// Clean-machine check. Packs both packages the way they'd be published, then,
// in an empty folder with an empty npm cache and no API keys, runs:
//   npx answerkit doctor      (no workspace yet: must run and exit 0)
//   npx answerkit init
//   npx answerkit doctor      (workspace found, files valid, exit 0)
//   npx answerkit check       (says what to fill in first, exit 1, spends nothing)
//   npx answerkit schedule, status, kit, and audit of a tiny local site
// and checks the kit inside the installed package against Kit Standard v1.
//
//   node scripts/smoke.mjs                    pack from this checkout, then run
//   node scripts/smoke.mjs --tarballs <dir>   run against tarballs packed earlier
//
// Needs network access to the npm registry for the packages' own dependencies.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkKit } from "./kit-check.mjs";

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
  if (/^npm_/i.test(name) || /^(OPENAI_API_KEY|OPENROUTER_API_KEY|GOOGLE_SERVICE_ACCOUNT_(FILE|JSON)|DATAFORSEO_(LOGIN|PASSWORD)|BING_WEBMASTER_API_KEY|GITHUB_TOKEN|WEBFLOW_API_TOKEN|WORDPRESS_(USER|APP_PASSWORD))$/i.test(name)) continue;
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
  if (bad.length) return `file problems: ${bad.map((finding) => finding.title).join("; ")}`;
  // PNG copies of images, from the installed package: the bundled renderer and font load here.
  const images = report.findings.find((finding) => finding.id === "images");
  return images?.status === "ok" ? null : `can't make PNG copies of images: ${images ? images.title : "no images finding"}`;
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

// The one-prompt setup's steps that need no keys: the kit for the agent, then the free first report.
const version = JSON.parse(fs.readFileSync(path.join(ROOT, "packages", "cli", "package.json"), "utf8")).version;
step("npx answerkit kit: the skills of this release, for the agent", ["kit"], (r) => {
  if (r.status !== 0) return `exit code ${r.status}: ${r.stderr.trim().split("\n")[0]}`;
  const kitFile = path.join(project, "answerkit", "kit", "kit.md");
  if (!fs.existsSync(kitFile)) return "no answerkit/kit/kit.md";
  if (!new RegExp(`^release: ${version.replace(/\./g, "\\.")}$`, "m").test(fs.readFileSync(kitFile, "utf8"))) return `kit.md isn't release ${version}`;
  return fs.existsSync(path.join(project, "answerkit", "kit", "skills", "answerkit-setup", "SKILL.md")) ? null : "no setup skill";
});

// The kit inside the installed command is a whole Kit Standard v1 kit (kit.md, skills/, visuals/), as a catalogue would read it.
{
  const npx = path.join(cache, "_npx");
  const installed = (fs.existsSync(npx) ? fs.readdirSync(npx) : []).map((name) => path.join(npx, name, "node_modules", "answerkit", "kit")).find((dir) => fs.existsSync(path.join(dir, "kit.md")));
  let problem = installed ? null : `no node_modules/answerkit/kit/kit.md under ${npx}`;
  if (installed) {
    const { problems, warnings } = checkKit(installed);
    if (problems.length || warnings.length) problem = [...problems, ...warnings].join("; ");
  }
  console.log(`${problem ? "FAIL" : "ok  "}  the packaged kit meets Kit Standard v1 (scripts/kit-check.mjs)`);
  if (problem) {
    failures++;
    console.log(`      ${problem}`);
  }
}

// A tiny site on this machine, in its own process (the steps above block this one).
const site = spawn(
  process.execPath,
  [
    "-e",
    `const http = require("node:http");
     const pages = {
       "/": '<!doctype html><html lang="en"><head><title>Acme Books: bookkeeping for online shops</title><meta name="description" content="Bookkeeping for online shops, from $49 a month."><link rel="canonical" href="/"></head><body><main><h1>Bookkeeping for online shops</h1><p>' + "We keep the books of small online shops so owners see cash, stock and tax clearly. ".repeat(20) + '</p><a href="/pricing">Pricing</a></main></body></html>',
       "/pricing": '<!doctype html><html lang="en"><head><title>Pricing | Acme Books</title><meta name="description" content="Plans from $49 a month."></head><body><main><h1>Pricing</h1><p>' + "Starter is $49 a month and Growth is $99 a month. ".repeat(20) + '</p></main></body></html>',
       "/robots.txt": "User-agent: *\\nAllow: /\\n",
     };
     const server = http.createServer((request, response) => {
       const path = request.url.split("?")[0];
       if (path === "/sitemap.xml") { response.writeHead(200, { "content-type": "application/xml" }); return response.end('<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>http://' + request.headers.host + '/</loc></url><url><loc>http://' + request.headers.host + '/pricing</loc></url></urlset>'); }
       const body = pages[path];
       response.writeHead(body ? 200 : 404, { "content-type": path.endsWith(".txt") ? "text/plain" : "text/html" });
       response.end(body ?? "not found");
     });
     server.listen(0, "127.0.0.1", () => console.log(server.address().port));`,
  ],
  { stdio: ["ignore", "pipe", "inherit"] },
);
const port = await new Promise((resolve, reject) => {
  site.stdout.once("data", (chunk) => resolve(Number(String(chunk).trim())));
  site.once("exit", (code) => reject(new Error(`the test site stopped (exit ${code})`)));
});
try {
  step("npx answerkit audit: the free first report, on a local site", ["audit", "--site", `http://127.0.0.1:${port}`, "--pages", "5"], (r) => {
    if (r.status !== 0) return `exit code ${r.status}: ${r.stderr.trim().split("\n")[0]}`;
    const dir = path.join(project, "answerkit", "audit");
    const reports = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith(".md")) : [];
    if (!reports.length) return "no audit/<date>.md";
    return /readiness/i.test(fs.readFileSync(path.join(dir, reports[0]), "utf8")) ? null : "the audit doesn't give a readiness score";
  });
} finally {
  site.kill();
}

if (values.keep) console.log(`Kept ${work}`);
else fs.rmSync(work, { recursive: true, force: true });
console.log(failures ? `${failures} step(s) failed.` : "Clean-machine check passed.");
process.exit(failures ? 1 : 0);
