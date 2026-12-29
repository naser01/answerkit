/**
 * `answerkit open`, whole: the packed app (npm run pack), started by the
 * command itself in a folder of its own, on this computer.
 *
 * - The five screens show the figures `answerkit report` writes for the
 *   same workspace.
 * - Nothing listens beyond this computer, and nobody gets in without the
 *   start's own key.
 * - A key typed in Providers is in the workspace's .env, and in no page,
 *   log, table or other file.
 * - The demo changes nothing; a folder with no workspace gets the setup
 *   prompt, and moves on once there is one.
 * - One portal to a workspace; stopping it closes its database.
 *
 * No keys, no AI, no Docker, nothing fetched. With --release, a folder of a
 * release's files, the command is installed from its packages the way npm
 * does it (npm fetches their dependencies) and fetches the app itself, from
 * a stand-in for the releases' address.
 *
 *   npm run test:local [-- --release <folder>]
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const APP = path.resolve(import.meta.dirname, "../..");
const REPO = path.resolve(APP, "../..");
const { values: given } = parseArgs({ options: { release: { type: "string" }, example: { type: "string" } } });
const RELEASE = path.resolve(given.release ?? path.join(APP, ".pack"));
const packed = path.join(RELEASE, "app.json");
const FILE = path.join(RELEASE, fs.existsSync(packed) ? JSON.parse(fs.readFileSync(packed, "utf8")).file : "answerkit-app.tgz");
let CLI = path.join(REPO, "packages/cli/dist/index.js");
const EXAMPLE = path.resolve(given.example ?? path.join(REPO, "examples/plausible/answerkit"));
for (const [file, make] of [[given.release ? packed : CLI, "npm run build, in the repository"], [FILE, "npm run pack, in apps/web"]]) if (!fs.existsSync(file)) throw new Error(`${file} isn't there: ${make}.`);

let failed = 0;
let passed = 0;
const check = (ok: boolean, what: string, detail?: unknown) => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok && detail !== undefined) console.log("     ", typeof detail === "string" ? detail : JSON.stringify(detail));
};

const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "answerkit-open-"));
const home = path.join(work, "home");
const SECRET = `sk-made-up-${randomBytes(12).toString("hex")}`;
const env = {} as NodeJS.ProcessEnv;
for (const [name, value] of Object.entries(process.env)) if (!/_(API_KEY|TOKEN|LOGIN|PASSWORD|SECRET)$|^(npm_|GOOGLE_|ANSWERKIT_|DATABASE_|SUPABASE_|NEXT_)/i.test(name)) env[name] = value;
Object.assign(env, {
  NO_COLOR: "1",
  ANSWERKIT_NO_REGISTRY: "1",
  ANSWERKIT_OPEN_HOME: home,
  ANSWERKIT_APP_FILE: FILE,
  // Another program's settings, which the portal must not take for its own.
  DATABASE_URL: "postgres://nobody:nothing@127.0.0.1:1/elsewhere",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1",
  CRON_SECRET: "someone-elses",
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
const PORT = await freePort();
process.env.BROWSER_SITE = `http://127.0.0.1:${PORT}`;
const { Browser, SITE, text } = await import("./web.ts");

type Portal = { child: ChildProcess; url: string; said: () => string; ended: Promise<number | null> };
const running = new Set<Portal>();
async function openPortal(cwd: string, ...args: string[]): Promise<Portal> {
  const child = spawn(process.execPath, [CLI, "open", "--no-browser", "--port", String(PORT), ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  child.stdout!.on("data", (data) => (said += data));
  child.stderr!.on("data", (data) => (said += data));
  const portal: Portal = { child, url: "", said: () => said, ended: new Promise((resolve) => child.once("exit", resolve)) };
  running.add(portal);
  const until = Date.now() + 120_000;
  while (!/http\S+\?key=\S+\s/.test(said)) {
    if (child.exitCode !== null || Date.now() > until) throw new Error(`answerkit open didn't start:\n${said}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  portal.url = said.match(/http\S+\?key=\S+/)![0];
  return portal;
}
const answers = async () => {
  try {
    await (await fetch(SITE, { redirect: "manual" })).body?.cancel();
    return true;
  } catch {
    return false;
  }
};
/** Stops the command alone, however the system does it: the portal must follow. */
async function stop(portal: Portal, signal: NodeJS.Signals = "SIGTERM") {
  portal.child.kill(signal);
  const code = await portal.ended;
  running.delete(portal);
  const until = Date.now() + 10_000;
  while ((await answers()) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
  // The port closes with the process, after its database.
  return { code, closed: !(await answers()) };
}
async function signIn(portal: Portal) {
  const browser = new Browser();
  const entry = await browser.get(portal.url.slice(SITE.length));
  return { browser, entry };
}
const cli = (cwd: string, ...args: string[]) => {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...env, ANSWERKIT_APP_FILE: "", ANSWERKIT_RELEASES: "http://127.0.0.1:1", ANSWERKIT_OPEN_HOME: path.join(work, "no-app") }, encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
};
const files = (dir: string) =>
  (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }) : []).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
const print = (dir: string) => new Map(files(dir).map((file) => [path.relative(dir, file).replaceAll("\\", "/"), createHash("sha256").update(fs.readFileSync(file)).digest("hex")]));
const differs = (before: Map<string, string>, after: Map<string, string>) => [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name));

/** Every address the process that has our port listens on. */
function listeners(port: number): string[] {
  if (process.platform === "win32") {
    const lines = execFileSync("netstat", ["-ano", "-p", "TCP"], { encoding: "utf8" }).concat(execFileSync("netstat", ["-ano", "-p", "TCPv6"], { encoding: "utf8" }));
    const rows = lines.split(/\r?\n/).map((line) => line.trim().split(/\s+/)).filter((row) => row[0] === "TCP" && /:0$/.test(row[2] ?? ""));
    const pids = new Set(rows.filter((row) => row[1].endsWith(`:${port}`)).map((row) => row.at(-1)));
    return rows.filter((row) => pids.has(row.at(-1))).map((row) => row[1]);
  }
  if (process.platform === "linux") {
    const rows = ["tcp", "tcp6"].flatMap((kind) => (fs.existsSync(`/proc/net/${kind}`) ? fs.readFileSync(`/proc/net/${kind}`, "utf8").trim().split("\n").slice(1) : [])).map((line) => line.trim().split(/\s+/)).filter((row) => row[3] === "0A");
    const address = (row: string[]) => {
      const [host, hex] = row[1].split(":");
      return `${host === "0100007F" ? "127.0.0.1" : host}:${parseInt(hex, 16)}`;
    };
    const ours = rows.filter((row) => address(row).endsWith(`:${port}`)).map((row) => row[9]);
    for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
      let open: string[] = [];
      try {
        open = fs.readdirSync(`/proc/${pid}/fd`).map((fd) => { try { return fs.readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { return ""; } });
      } catch {
        continue;
      }
      if (ours.some((inode) => open.includes(`socket:[${inode}]`))) return rows.filter((row) => open.includes(`socket:[${row[9]}]`)).map(address);
    }
    return rows.filter((row) => ours.includes(row[9])).map(address);
  }
  return execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fn"], { encoding: "utf8" }).split("\n").filter((line) => line.startsWith("n")).map((line) => line.slice(1));
}
const closed = (got: { status: number; location: string | null }) => [303, 307].includes(got.status) && new URL(got.location ?? "/", SITE).pathname === "/open";
const connects = (host: string) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect({ host, port: PORT, timeout: 2000 });
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => (socket.destroy(), resolve(false)));
  });
/** A request with a Host of one's own, which fetch doesn't allow. */
const withHost = (host: string, url: string, cookie: string) =>
  new Promise<number>((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: PORT, path: url, headers: { host, cookie } }, (response) => (response.resume(), resolve(response.statusCode ?? 0))).on("error", reject);
  });

const PAGES = ["", "/content", "/content/calendar", "/visibility", "/visibility/questions", "/visibility/competitors", "/visibility/sources", "/visibility/accuracy", "/health", "/results", "/settings/brand", "/settings/assistants", "/settings/providers", "/settings/website", "/settings/usage", "/settings/workspace"];

let mirror: http.Server | null = null;
try {
  if (given.release) {
    /* ---------- Installed from the release's packages, the app fetched ---------- */
    const { version, file, bytes } = JSON.parse(fs.readFileSync(packed, "utf8")) as { version: string; file: string; bytes: number };
    const installed = path.join(work, "installed");
    fs.mkdirSync(installed);
    fs.writeFileSync(path.join(installed, "package.json"), '{"private":true}');
    const npm = spawnSync(`npm install --no-audit --no-fund --cache "${path.join(work, "npm")}" ${["answerkit-core", "answerkit"].map((name) => `"${path.join(RELEASE, `${name}-${version}.tgz`)}"`).join(" ")}`, { cwd: installed, env, shell: true, encoding: "utf8" });
    if (npm.status !== 0) throw new Error(`The packages don't install:\n${npm.stderr}`);
    CLI = path.join(installed, "node_modules/answerkit/dist/index.js");
    let tampered = true;
    const asked: string[] = [];
    mirror = http.createServer((request, response) => {
      asked.push(request.url ?? "");
      const content = fs.readFileSync(FILE);
      if (tampered) content[content.length >> 1] ^= 1;
      response.end(content);
    });
    await new Promise<void>((resolve) => mirror!.listen(0, "127.0.0.1", resolve));
    env.ANSWERKIT_APP_FILE = "";
    env.ANSWERKIT_RELEASES = `http://127.0.0.1:${(mirror.address() as net.AddressInfo).port}`;
    const refused = await new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, [CLI, "open", "--no-browser", "--demo"], { cwd: installed, env, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      child.stdout.on("data", (data) => (out += data));
      child.stderr.on("data", (data) => (out += data));
      child.once("close", (code) => resolve({ code, out }));
    });
    check(refused.code === 1 && /its checksum differs/.test(refused.out) && !fs.existsSync(path.join(home, "app")), "a file that isn't the release's own is fetched, and refused", refused);
    check(asked.join() === `/v${version}/${file}` && refused.out.includes(`(${(bytes / 1e6).toFixed(0)} MB)`), "it's asked for once, by this version's address, its size said first", { asked, out: refused.out });
    tampered = false;
  }

  /* ---------- The workspace, and what the kit says of it ---------- */
  const project = path.join(work, "project");
  const workspace = path.join(project, "answerkit");
  fs.cpSync(EXAMPLE, workspace, { recursive: true, filter: (from) => !/[\\/](\.env|proof|cache)$/.test(from) });
  const twin = path.join(work, "twin");
  fs.cpSync(workspace, path.join(twin, "answerkit"), { recursive: true });
  const report = cli(twin, "report");
  check(report.code === 0, "answerkit report runs with the app absent", report.out);
  const markdown = fs.readdirSync(path.join(twin, "answerkit/reports")).filter((name) => /^\d{4}-\d\d-\d\d\.md$/.test(name)).sort().at(-1)!;
  const written = fs.readFileSync(path.join(twin, "answerkit/reports", markdown), "utf8");
  const [, named, answersGiven, rate] = report.out.match(/Named in (\d+) of (\d+) answers \((\d+%)\)/) ?? [];
  const assistants = [...report.out.matchAll(/^ {2}(\S.*?) {2,}(\d+) of (\d+) {2}/gm)].map(([, name, some, of]) => ({ name, some, of }));
  const measures = [...(written.split("## The last 28 days")[1]?.split("\n## ")[0] ?? "").matchAll(/^\| ([A-Z][^|]*?) \| ([^|]+?) \|/gm)].map(([, name, value]) => ({ name, value })).filter(({ name }) => name !== "Measure");
  check(Boolean(named) && assistants.length === 2 && measures.length === 6, `the report's figures: ${named} of ${answersGiven}, ${assistants.length} assistants, ${measures.length} measures`, { named, assistants, measures });

  /* ---------- Open ---------- */
  let started = Date.now();
  let portal = await openPortal(project);
  console.log(`     the first open, unpacking and making its database: ${((Date.now() - started) / 1000).toFixed(1)} s`);
  const { browser, entry } = await signIn(portal);
  check(entry.status === 303 && browser.cookies.size === 1, "the address the command prints signs its owner in", entry);

  const pages = new Map<string, string>();
  const bad: string[] = [];
  for (const page of PAGES) {
    const got = await browser.get(`/portal/here${page}`);
    if (got.status !== 200) bad.push(`${page} ${got.status} ${got.location}`);
    pages.set(page, text(got.html.replace(/<script[\s\S]*?<\/script>/g, " ")));
  }
  check(!bad.length, `all ${PAGES.length} screens open`, bad);
  const shows = (page: string, words: string) => pages.get(page)!.includes(words);

  check(shows("", `${rate} ${named} of ${answersGiven} answers`), `Home: ${rate}, ${named} of ${answersGiven} answers`, pages.get(""));
  const visibility = pages.get("/visibility")!;
  const missing = measures.filter(({ name, value }) => {
    const figure = value.match(/^([\d.]+%?)(?: \((\d+ of \d+)\))?$/);
    const at = visibility.indexOf(`${name} ? `);
    const near = visibility.slice(at, at + 120);
    return !figure || at < 0 || !near.includes(` ${figure[1]} `) || (figure[2] && !near.includes(figure[2]));
  });
  check(!missing.length, `Visibility: ${measures.map(({ name, value }) => `${name} ${value}`).join(", ")}`, { missing, visibility });
  check(assistants.every(({ name, some, of }) => visibility.includes(`${name} ${Math.round((Number(some) / Number(of)) * 100)}% named you ${some} of ${of} answers`)), `Visibility by assistant: ${assistants.map(({ name, some, of }) => `${name} ${some} of ${of}`).join(", ")}`);
  const plan = JSON.parse(fs.readFileSync(path.join(workspace, "plan.json"), "utf8")) as { pieces: { id: string; title: string; status: string }[] };
  const review = plan.pieces.filter((piece) => piece.status === "review");
  check(shows("/content", `To review ${review.length} `) && shows("/content", `Scheduled ${plan.pieces.filter((piece) => piece.status === "planned").length} `) && review.every((piece) => shows("/content", piece.title)), "Content: the plan's own counts and the draft that waits", pages.get("/content"));
  const audit = JSON.parse(fs.readFileSync(path.join(workspace, "audit", fs.readdirSync(path.join(workspace, "audit")).filter((name) => /^[\d-]+\.json$/.test(name)).sort().at(-1)!), "utf8")) as { score: number };
  check(shows("/health", `Readiness ${audit.score} /100`) && shows("", `${audit.score} /100`), `Site health: ${audit.score}/100, the audit's`);
  check(shows("/results", `${rate} ${named} of ${answersGiven} answers`), `Results: the baseline, ${named} of ${answersGiven}`, pages.get("/results"));

  /* ---------- Who can reach it ---------- */
  const heard = listeners(PORT);
  check(heard.length > 0 && heard.every((address) => address === `127.0.0.1:${PORT}`), `its process listens on 127.0.0.1:${PORT} and nowhere else`, heard);
  const others = Object.values(os.networkInterfaces()).flat().filter((one) => one && !one.internal).map((one) => (one!.family === "IPv6" && one!.scopeid ? `${one!.address}%${process.platform === "win32" ? one!.scopeid : Object.entries(os.networkInterfaces()).find(([, list]) => list?.some((item) => item.address === one!.address))![0]}` : one!.address));
  const reached = (await Promise.all(others.map(async (host) => ((await connects(host)) ? host : "")))).filter(Boolean);
  check(!reached.length, `none of this computer's ${others.length} other addresses answers`, reached);
  const stranger = new Browser();
  const turnedAway = await Promise.all(PAGES.map((page) => stranger.get(`/portal/here${page}`)));
  check(turnedAway.every((got) => closed(got) && !got.html.includes("Plausible")), "without the key, every screen sends to the closed page");
  const wrong = await stranger.get(`/open?key=${"x".repeat(43)}`);
  check(!/portal/.test(wrong.location ?? "") && stranger.cookies.size === 0 && !wrong.html.includes("Plausible"), "a wrong key gets nothing");
  const cookie = [...browser.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  check((await withHost("attacker.example", "/portal/here", cookie)) === 403 && (await withHost(`attacker.example:${PORT}`, "/open", "")) === 403, "another site's name pointed at this computer is refused, cookie or not");
  const away = await Promise.all(["/login", "/start", "/portal/admin", "/pay", "/api/cron/daily", "/api/content/v1/articles", "/share/x", "/api/health"].map(async (url) => [url, (await browser.get(url)).status] as const));
  check(away.every(([, status]) => [303, 404].includes(status)), "the hosted places (sign-up, billing, staff, API) are closed", away);

  /* ---------- A key typed in Providers ---------- */
  const before = print(workspace);
  const providers = await browser.get("/portal/here/settings/providers");
  const saved = await browser.submit("/portal/here/settings/providers", providers.html, (form) => form.includes('name="OPENAI_API_KEY"'), { OPENAI_API_KEY: SECRET });
  const dotenv = path.join(workspace, ".env");
  check(fs.existsSync(dotenv) && fs.readFileSync(dotenv, "utf8").split(/\r?\n/).filter((line) => line === `OPENAI_API_KEY=${SECRET}`).length === 1, "the key typed in Providers is in the workspace's .env", saved.status);
  check(process.platform === "win32" || (fs.statSync(dotenv).mode & 0o077) === 0, "only its owner can read that file");
  check(differs(before, print(workspace)).join() === ".env", "and saving it changed no other file", differs(before, print(workspace)));
  const leaks = [saved.location ?? "", saved.html].filter((answer) => answer.includes(SECRET)).length;
  const showing: string[] = [];
  for (const page of PAGES) if ((await browser.get(`/portal/here${page}`)).html.includes(SECRET)) showing.push(page);
  check(!leaks && !showing.length, "it's in no page, address or answer", { leaks, showing });
  check(text((await browser.get("/portal/here/settings/providers")).html).includes("Key saved"), "Providers says a key is saved, and no more");
  const download = await fetch(`${SITE}/portal/here/export`, { headers: { cookie } });
  check(download.status === 200 && !Buffer.from(await download.arrayBuffer()).includes(SECRET), "nor in the workspace's download");
  const refusal = await browser.submit("/portal/here/settings/providers", providers.html, (form) => form.includes('name="OPENAI_API_KEY"'), { OPENAI_API_KEY: "two words\nCRON_SECRET=x" });
  check(!/CRON_SECRET/.test(fs.readFileSync(dotenv, "utf8")) && !(refusal.location ?? "").includes("two+words"), "a value with a line break is refused, not written");

  /* ---------- Work done on a screen is the workspace's ---------- */
  const draftPage = `/portal/here/content/${review[0].id}`;
  const draft = await browser.get(draftPage);
  const isApprove = (form: string) => /Approve/.test(form);
  await browser.submit(draftPage, draft.html, isApprove);
  const status = () => (JSON.parse(fs.readFileSync(path.join(workspace, "plan.json"), "utf8")) as typeof plan).pieces.find((piece) => piece.id === review[0].id)!.status;
  check(status() === "approved", "a draft approved on its screen is approved in the workspace", status());

  /* ---------- One portal to a workspace ---------- */
  const second = spawnSync(process.execPath, [CLI, "open", "--no-browser"], { cwd: workspace, env, encoding: "utf8", timeout: 60_000 });
  check(second.status === 0 && second.stdout.includes("Open already") && second.stdout.includes(portal.url), "a second open shows the first one again", second.stdout + second.stderr);

  /* ---------- Stopped: what's left ---------- */
  const quiet = portal.said();
  const stopped = await stop(portal, process.platform === "win32" ? "SIGTERM" : "SIGINT");
  check(stopped.closed, "stopping the command stops the portal", stopped);
  if (process.platform !== "win32") check(stopped.code === 0 && portal.said().includes("Closed."), "Ctrl-C ends it without an error", portal.said());
  check(!portal.said().includes(SECRET) && !/error/i.test(quiet), "nothing went wrong in its log, and the key isn't there", portal.said());
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const holding = [...files(home), ...files(project)].filter((file) => fs.readFileSync(file).includes(SECRET)).map((file) => path.relative(work, file));
  check(holding.join() === path.join("project", "answerkit", ".env"), "of every file it keeps, the key is in .env alone", holding);
  const unpacked = path.join(home, "app", fs.readdirSync(path.join(home, "app"))[0]);
  const data = path.join(home, "open", fs.readdirSync(path.join(home, "open"))[0]);
  const { PGlite } = (await import(pathToFileURL(path.join(unpacked, "node_modules/@electric-sql/pglite/dist/index.js")).href)) as { PGlite: { create(dir: string): Promise<{ query<T>(sql: string): Promise<{ rows: T[] }>; close(): Promise<void> }> } };
  const copy = path.join(work, "db-copy");
  fs.cpSync(path.join(data, "db"), copy, { recursive: true });
  const database = await PGlite.create(copy);
  const tables = (await database.query<{ name: string }>("select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname not in ('pg_catalog', 'information_schema')")).rows;
  const holds: string[] = [];
  let rows = 0;
  for (const { name } of tables) {
    const found = (await database.query<{ rows: number; hits: number }>(`select count(*)::int as rows, count(*) filter (where t::text like '%${SECRET}%')::int as hits from ${name} t`)).rows[0];
    rows += found.rows;
    if (found.hits) holds.push(name);
  }
  await database.close();
  check(tables.length > 20 && rows > 0 && !holds.length, `it's in none of the database's ${tables.length} tables (${rows} rows)`, holds);

  /* ---------- Opened again ---------- */
  started = Date.now();
  portal = await openPortal(project);
  const took = (Date.now() - started) / 1000;
  const again = await signIn(portal);
  const homeAgain = text((await again.browser.get("/portal/here")).html);
  check(homeAgain.includes(`${named} of ${answersGiven} answers`), `it opens again on the same data, in ${took.toFixed(1)} s`);
  check(closed(await browser.get("/portal/here")), "the last start's sign-in is over");
  // A provider's keys taken out again, and the forms kept to try on the demo.
  const withKey = await again.browser.get("/portal/here/settings/providers");
  await again.browser.submit("/portal/here/settings/providers", withKey.html, (form) => form.includes("Take it out"));
  check(!fs.readFileSync(dotenv, "utf8").includes(SECRET), "Take it out takes it out of .env");
  await stop(portal);

  /* ---------- The demo ---------- */
  const elsewhere = path.join(work, "elsewhere");
  fs.mkdirSync(elsewhere);
  env.OPENAI_API_KEY = SECRET;
  portal = await openPortal(elsewhere, "--demo");
  delete env.OPENAI_API_KEY;
  const demo = await signIn(portal);
  const shown = await Promise.all(["", "/visibility", "/content", "/health", "/results"].map((page) => demo.browser.get(`/portal/here${page}`)));
  check(shown.every((got) => got.status === 200) && text(shown[0].html).includes("9 of 12 answers"), "the demo opens the example with no workspace and no keys");
  const folder = path.join(home, "open/demo/workspace");
  const demoDraft = await demo.browser.get(draftPage);
  check(demoDraft.status === 200 && !/<form\b[^>]*>(?:(?!<\/form>)[\s\S])*Approve/.test(demoDraft.html), "its draft can be read, with nothing to approve");
  const untouched = print(folder);
  const own = differs(print(path.join(unpacked, "example")), untouched).filter((name) => !/^(cache|proof)\//.test(name));
  await demo.browser.submit(draftPage, draft.html, isApprove);
  await demo.browser.submit("/portal/here/settings/providers", providers.html, (form) => form.includes('name="OPENAI_API_KEY"'), { OPENAI_API_KEY: SECRET });
  const demoProviders = await demo.browser.get("/portal/here/settings/providers");
  check(text(demoProviders.html).includes("Nothing here") && !demoProviders.html.includes("OPENAI_API_KEY"), "it has no Providers page");
  check(!own.length && !differs(untouched, print(folder)).length, "forms sent to it all the same change nothing", { own, forms: differs(untouched, print(folder)) });
  check(!files(elsewhere).length, "and it leaves nothing in the folder it was run in");
  await stop(portal);

  /* ---------- A folder with no workspace ---------- */
  const empty = path.join(work, "empty");
  fs.mkdirSync(empty);
  portal = await openPortal(empty);
  const nobody = await signIn(portal);
  const first = await nobody.browser.get("/portal/here");
  const prompt = text((await nobody.browser.get("/open")).html);
  check(closed(first) && prompt.includes("There's no workspace here yet") && prompt.includes("setup.md and follow it"), "a folder with no workspace gets the setup prompt", prompt);
  const made = cli(empty, "init", "--site", "https://example.com");
  const now = await nobody.browser.get("/portal/here");
  check(made.code === 0 && now.status === 200 && /example/i.test(text(now.html)), "and shows the workspace as soon as there is one", { made, status: now.status, location: now.location });
  await stop(portal);

  /* ---------- Without the app ---------- */
  const absent = cli(project, "open", "--no-browser");
  check(absent.code === 1 && /Every other command works without it|isn't a release/.test(absent.out) && !/ {4}at /.test(absent.out) && !fs.existsSync(path.join(work, "no-app/app", "server.js")), "open without its app says why, plainly", absent);
} catch (error) {
  failed += 1;
  console.log("FAIL it stopped:", error);
} finally {
  for (const portal of running) await stop(portal);
  mirror?.close();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  if (process.env.KEEP) console.log(`kept: ${work}`);
  else fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
