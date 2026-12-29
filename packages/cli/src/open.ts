import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { allProviders, findWorkspace, isWorkspace, WORKSPACE_DIR } from "@answerkit/core";
import { CliError } from "./commands.ts";
import type { Style } from "./terminal.ts";

/* ---------------------------------------------------------------
   `answerkit open`: this workspace in the browser, on this computer
   only. The screens are the portal (apps/web), a program of its own that
   no other command needs: it's fetched from this version's release the
   first time, checked against the checksum this package carries, and
   kept in the home folder.

   Kept under ~/.answerkit (ANSWERKIT_OPEN_HOME names another folder):
     app/<version>/        the portal's program
     open/<workspace>-…/   the portal's own notes on one workspace (its
                           database), and run.json while it's open
   Nothing is added to the workspace but what its screens change.
   --------------------------------------------------------------- */

export type OpenOptions = { dir?: string; demo?: boolean; port?: string; noBrowser?: boolean };

export const FIRST_PORT = 4242;
/** Where the releases are; ANSWERKIT_RELEASES names a mirror of them. The checksum is the package's own either way. */
const releases = () => (process.env.ANSWERKIT_RELEASES || "https://github.com/naser01/answerkit/releases/download").replace(/\/+$/, "");

const homeFolder = () => path.resolve(process.env.ANSWERKIT_OPEN_HOME || path.join(os.homedir(), ".answerkit"));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const privateFolder = (dir: string) => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

/* ---------- The portal's program ---------- */

type AppFile = { version: string; file: string; bytes: number; sha256: string };

/** What the package says of its release's app file; null in a checkout, which has none. */
function appFile(): AppFile | null {
  try {
    const about = JSON.parse(fs.readFileSync(new URL("../app.json", import.meta.url), "utf8")) as AppFile;
    return /^[0-9a-f]{64}$/.test(about.sha256) && /^[\w.-]+\.tgz$/.test(about.file) ? about : null;
  } catch {
    return null;
  }
}

const isApp = (dir: string) => fs.existsSync(path.join(dir, "start.mjs")) && fs.existsSync(path.join(dir, "server.js"));

/** The folder of the portal's program, fetched if this version's isn't here yet. */
async function findApp(version: string, style: Style): Promise<string> {
  const given = process.env.ANSWERKIT_APP_DIR;
  if (given) {
    if (!isApp(path.resolve(given))) throw new CliError(`ANSWERKIT_APP_DIR is ${given}, but there's no packed portal there (npm run pack, in apps/web, makes one in .pack/app).`);
    return path.resolve(given);
  }
  const about = appFile();
  const from = process.env.ANSWERKIT_APP_FILE;
  if (!about && !from) {
    throw new CliError("This copy of Answerkit isn't a release, so it has no portal to fetch. From its source: run npm run pack in apps/web, then set ANSWERKIT_APP_DIR to apps/web/.pack/app.");
  }
  const root = path.join(homeFolder(), "app");
  // A file given by hand is kept apart by what it holds.
  const bytesGiven = from ? readGiven(from) : null;
  const target = path.join(root, bytesGiven ? `file-${sha256(bytesGiven).slice(0, 12)}` : version);
  if (isApp(target)) return target;
  let bytes: Uint8Array;
  if (bytesGiven) bytes = bytesGiven;
  else {
    const url = `${releases()}/v${about!.version}/${about!.file}`;
    console.log(`The portal isn't on this computer yet. Fetching it once for this version (${(about!.bytes / 1e6).toFixed(0)} MB) from ${new URL(url).host} ...`);
    bytes = await download(url, about!);
  }
  privateFolder(root);
  // Unpacked beside its place, then moved there whole: a stop halfway leaves nothing that looks finished.
  const temporary = fs.mkdtempSync(path.join(root, ".new-"));
  try {
    const count = unpackTar(gunzipSync(bytes, { maxOutputLength: 1024 ** 3 }), temporary);
    if (!isApp(temporary)) throw new CliError("The file fetched isn't Answerkit's portal.");
    try {
      await moveInto(temporary, target);
    } catch (error) {
      // Another `open` put it there first.
      if (!isApp(target)) throw error;
    }
    console.log(style.dim(`${count} files, in ${target}`));
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  return target;
}

function readGiven(file: string) {
  try {
    return fs.readFileSync(path.resolve(file));
  } catch {
    throw new CliError(`ANSWERKIT_APP_FILE is ${file}, which can't be read.`);
  }
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Windows holds a new folder's files for a moment while they're scanned: tried for a few seconds. */
async function moveInto(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (attempt >= 40 || !["EPERM", "EACCES", "EBUSY"].includes(code) || isApp(to)) throw error;
      await sleep(250);
    }
  }
}

async function download(url: string, about: AppFile) {
  let bytes: Uint8Array;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
    if (!response.ok) throw new Error(`it answered ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    throw new CliError(`The portal couldn't be fetched (${(error as Error).message}). Check your internet connection and try again. Every other command works without it.`);
  }
  if (sha256(bytes) !== about.sha256) throw new CliError("The file fetched isn't the one this version was released with (its checksum differs), so it wasn't used. Try again later.");
  return bytes;
}

/**
 * Unpacks a plain tar into an empty folder: files only, each inside it.
 * Written here rather than left to the system's tar, which not every
 * computer has, and which would make links and follow them.
 */
export function unpackTar(tar: Buffer, target: string) {
  const root = path.resolve(target);
  let count = 0;
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) break;
    const text = (from: number, length: number) => header.subarray(from, from + length).toString("utf8").replace(/\0[\s\S]*$/, "");
    const sum = header.reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte), 0);
    const size = parseInt(text(124, 12), 8);
    if (parseInt(text(148, 8), 8) !== sum || !Number.isSafeInteger(size) || size < 0 || at + 512 + size > tar.length) throw new CliError("The portal's file is damaged.");
    const prefix = text(345, 155);
    const name = `${prefix ? `${prefix}/` : ""}${text(0, 100)}`;
    const type = text(156, 1);
    const parts = name.split("/");
    if ((type !== "0" && type !== "") || /[\\:\0]/.test(name) || parts.some((part) => !part || part === "." || part === "..")) throw new CliError(`The portal's file holds something it shouldn't (${name.slice(0, 80)}), so nothing of it was used.`);
    const full = path.join(root, ...parts);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, tar.subarray(at + 512, at + 512 + size), { flag: "wx" });
    count += 1;
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return count;
}

/* ---------- One portal to a workspace ---------- */

type Running = { pid: number; port: number; key: string };

const runFile = (data: string) => path.join(data, "run.json");

function readRunning(data: string): Running | null {
  try {
    const run = JSON.parse(fs.readFileSync(runFile(data), "utf8")) as Running;
    return Number.isInteger(run.pid) && Number.isInteger(run.port) && typeof run.key === "string" ? run : null;
  } catch {
    return null;
  }
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const address = (run: Pick<Running, "port">) => `http://127.0.0.1:${run.port}`;
const signedIn = (run: Pick<Running, "port" | "key">) => `${address(run)}/open?key=${run.key}`;

/** Ours, and ready: it takes this start's key. */
async function answers(run: Running) {
  try {
    const response = await fetch(signedIn(run), { redirect: "manual", signal: AbortSignal.timeout(20_000) });
    await response.body?.cancel();
    return response.status === 303 && Boolean(response.headers.get("set-cookie"));
  } catch {
    return false;
  }
}

/** Asks for the first page, so its database is made and the workspace read before a browser waits on it. */
async function warmUp(run: Running) {
  try {
    const entry = await fetch(signedIn(run), { redirect: "manual" });
    await entry.body?.cancel();
    const cookie = entry.headers.get("set-cookie")?.split(";")[0] ?? "";
    const page = await fetch(`${address(run)}/portal`, { headers: { cookie }, signal: AbortSignal.timeout(90_000) });
    await page.arrayBuffer();
  } catch {
    // The browser will show what's wrong.
  }
}

/** Takes the workspace for this start, or says who has it. */
function claim(data: string, run: Running): Running | null {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.writeFileSync(runFile(data), JSON.stringify(run), { flag: "wx", mode: 0o600 });
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const other = readRunning(data);
    if (other && alive(other.pid)) return other;
    // Left by one that was cut off.
    fs.rmSync(runFile(data), { force: true });
  }
  throw new CliError(`${runFile(data)} can't be written.`);
}

const portFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => server.close(() => resolve(true)));
  });

async function choosePort(wanted: string | undefined) {
  if (wanted !== undefined) {
    const port = Number(wanted);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new CliError("--port should be a whole number from 1024 to 65535.", 2);
    if (!(await portFree(port))) throw new CliError(`Port ${port} is in use. Leave --port out and a free one is found.`);
    return port;
  }
  for (let port = FIRST_PORT; port < FIRST_PORT + 100; port++) if (await portFree(port)) return port;
  throw new CliError("No free port was found. Give one with --port.");
}

/**
 * What the portal's process is given: this computer's environment without
 * the settings a server of the portal reads, so a DATABASE_URL set for
 * something else is never used. The demo gets no keys either.
 */
export function portalEnvironment(env: NodeJS.ProcessEnv, demo: boolean) {
  const keys = new Set([...allProviders().flatMap((provider) => provider.keys), "GOOGLE_SERVICE_ACCOUNT_FILE", "GOOGLE_SERVICE_ACCOUNT_JSON", "GITHUB_TOKEN", "GITLAB_TOKEN", "BITBUCKET_EMAIL", "BITBUCKET_TOKEN", "WORDPRESS_USER", "WORDPRESS_APP_PASSWORD", "WEBFLOW_API_TOKEN", "BING_WEBMASTER_API_KEY", "CRUX_API_KEY", "INDEXNOW_KEY"]);
  const server = /^(DATABASE_|SUPABASE_|NEXT_|__NEXT|RESEND_|PADDLE_|EMAIL_|GITHUB_APP_|GITLAB_APP_|BITBUCKET_APP_|GOOGLE_SIGN_IN|(GITLAB|BITBUCKET)_CLIENT_|CONNECTIONS_|ANSWERKIT_|PORTAL_|LEAD_|BUSINESS_|CONTACT_|BACKUP|CRON_SECRET|SITE_URL|WORKSPACES_DIR|PUBLISH_GIT_EMAIL|NODE_OPTIONS|NODE_ENV|HOSTNAME|PORT|KEEP_ALIVE_TIMEOUT)/i;
  return Object.fromEntries(Object.entries(env).filter(([name]) => !server.test(name) && !(demo && keys.has(name.toUpperCase()))));
}

/** The key the portal seals a website's sign-in with, made once and kept beside its database. */
function sealingKey(data: string) {
  const file = path.join(data, "connections.key");
  try {
    fs.writeFileSync(file, randomBytes(32).toString("base64"), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return fs.readFileSync(file, "utf8").trim();
}

function openBrowser(url: string) {
  // Given to the program as it is, never through a shell.
  const [command, args] = process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  const child = spawn(command as string, args as string[], { stdio: "ignore", detached: true, windowsHide: true });
  child.on("error", () => {});
  child.unref();
}

export async function open(options: OpenOptions, version: string, style: Style): Promise<number> {
  if (options.demo && options.dir) throw new CliError("--demo opens the kit's example, so it takes no --dir.", 2);
  if (options.dir && !isWorkspace(path.resolve(options.dir))) throw new CliError(`There's no workspace at ${options.dir}. Create one with: npx answerkit init ${options.dir}`);
  const app = await findApp(version, style);

  const here = process.cwd();
  const workspace = options.demo ? null : options.dir ? path.resolve(options.dir) : findWorkspace(here);
  // With no workspace yet, the notes go where those of the one about to be made here will.
  const place = workspace ? fs.realpathSync(workspace) : path.join(fs.realpathSync(here), WORKSPACE_DIR);
  const parent = path.basename(path.basename(place) === WORKSPACE_DIR ? path.dirname(place) : place).replace(/[^\w-]+/g, "-").slice(0, 40) || "workspace";
  const data = path.join(homeFolder(), "open", options.demo ? "demo" : `${parent}-${sha256(Buffer.from(process.platform === "win32" ? place.toLowerCase() : place)).slice(0, 10)}`);
  privateFolder(data);

  const run: Running = { pid: process.pid, port: 0, key: randomBytes(32).toString("base64url") };
  const existing = readRunning(data);
  run.port = existing && alive(existing.pid) ? 0 : await choosePort(options.port);
  const other = claim(data, run);
  if (other) return openAgain(other, data, options, style);

  let child: ChildProcess | null = null;
  // Whatever ends this, the claim goes with it (if it's still this one's).
  const release = () => {
    if (readRunning(data)?.key === run.key) fs.rmSync(runFile(data), { force: true });
  };
  process.on("exit", release);

  let folder = workspace ?? here;
  if (options.demo) {
    // A fresh copy each time: whatever happens to it, the example is the example.
    folder = path.join(data, "workspace");
    fs.rmSync(folder, { recursive: true, force: true });
    fs.cpSync(path.join(app, "example"), folder, { recursive: true });
  }

  child = spawn(process.execPath, ["start.mjs"], {
    cwd: app,
    windowsHide: true,
    // Stopped only by this command, or by this command's end: a child of its own group isn't cut off with it
    // (Windows ends the others at once), so its database is always closed first.
    detached: true,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: {
      ...portalEnvironment(process.env, Boolean(options.demo)),
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      HOSTNAME: "127.0.0.1",
      PORT: String(run.port),
      SITE_URL: address(run),
      ANSWERKIT_HOME: data,
      WORKSPACES_DIR: path.join(data, "none"),
      CONNECTIONS_KEY: sealingKey(data),
      ANSWERKIT_LOCAL_FOLDER: folder,
      ANSWERKIT_LOCAL_DATA: data,
      ANSWERKIT_LOCAL_KEY: run.key,
      ...(options.demo ? { ANSWERKIT_LOCAL_DEMO: "1" } : {}),
    },
  });
  // What the portal says is kept for when something goes wrong; its errors are shown as they come.
  let said = "";
  child.stdout!.on("data", (chunk) => (said = `${said}${chunk}`.slice(-4000)));
  let ready = false;
  child.stderr!.on("data", (chunk) => {
    said = `${said}${chunk}`.slice(-4000);
    if (ready) process.stderr.write(chunk);
  });
  const ended = new Promise<number>((resolve) => child!.once("exit", (code) => resolve(code ?? 1)));
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    if (child?.connected) child.send("stop", () => {});
    setTimeout(() => child?.kill("SIGKILL"), 8000).unref();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);

  try {
    let over = false;
    void ended.then(() => (over = true));
    const until = Date.now() + 90_000;
    while (!over && !(ready = await answers(run)) && Date.now() < until) await sleep(200);
    if (stopping) return 0;
    if (!ready) {
      stop();
      throw new CliError(`The portal didn't start.${said.trim() ? `\n${said.trim()}` : ""}`);
    }
    if (!fs.existsSync(path.join(data, "db"))) console.log("Getting it ready for its first time here ...");
    await Promise.race([warmUp(run), ended]);
    if (stopping) return 0;
    const what = options.demo ? "the example workspace, read-only" : workspace ? path.relative(here, workspace) || workspace : "this folder, which has no workspace yet";
    console.log(`${style.highlight(`Open at ${address(run)}`)} for ${what}`);
    console.log("Only this computer can reach it. Ctrl-C stops it.");
    console.log(style.dim(`${options.noBrowser ? "Open this in your browser" : "If no browser opened, use"}: ${signedIn(run)}`));
    if (!options.noBrowser) openBrowser(signedIn(run));
    const code = await ended;
    if (!stopping) throw new CliError(`The portal stopped (exit code ${code}).${said.trim() ? `\n${said.trim()}` : ""}`);
    console.log("Closed.");
    return 0;
  } finally {
    stop();
    await ended;
    release();
  }
}

/** The workspace is open already: that one is shown again. */
async function openAgain(run: Running, data: string, options: OpenOptions, style: Style) {
  const until = Date.now() + 60_000;
  let current: Running | null = run;
  while (current && !(await answers(current))) {
    if (!alive(current.pid) || Date.now() > until) {
      throw new CliError(`Another answerkit open (process ${run.pid}) has this workspace, but it isn't answering. Stop it and try again; if there's no such process, delete ${runFile(data)}.`);
    }
    await sleep(300);
    current = readRunning(data);
  }
  if (!current) throw new CliError("The portal was just closed. Run it again.");
  console.log(`${style.highlight(`Open already at ${address(current)}`)}, in another terminal.`);
  if (options.port && Number(options.port) !== current.port) console.log("--port wasn't used: close that one first to move it.");
  console.log(style.dim(`${options.noBrowser ? "Open this in your browser" : "If no browser opened, use"}: ${signedIn(current)}`));
  if (!options.noBrowser) openBrowser(signedIn(current));
  return 0;
}
