import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, test } from "node:test";
import { gzipSync } from "node:zlib";
import { portalEnvironment, unpackTar } from "../src/open.ts";

// `answerkit open` around a stand-in for the portal: finding it, unpacking it, one to a workspace, and stopping it.
// The portal itself is tried whole in apps/web (npm run test:local).
const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "answerkit-open-"));
after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
const fresh = (name: string) => fs.mkdtempSync(path.join(temp, `${name}-`));

type Entry = { name: string; body?: string; type?: string; link?: string };
function tar(entries: Entry[]) {
  const blocks: Buffer[] = [];
  for (const { name, body = "", type = "0", link = "" } of entries) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write("0000644\0", 100);
    header.write(`${Buffer.byteLength(body).toString(8).padStart(11, "0")}\0`, 124);
    header.write("        ", 148);
    header.write(type, 156);
    header.write(link, 157, 100);
    header.write("ustar\x0000", 257);
    header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(header, Buffer.from(body), Buffer.alloc((512 - (Buffer.byteLength(body) % 512)) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

/** Answers as the portal does: the key gives a cookie. It writes down what it was started with, and that it was closed. */
const START = `
import fs from "node:fs"; import http from "node:http"; import path from "node:path";
const env = process.env; const data = env.ANSWERKIT_LOCAL_DATA;
fs.writeFileSync(path.join(data, "env.json"), JSON.stringify(env));
if (env.ANSWERKIT_LOCAL_FOLDER.includes("broken")) { console.error("no such luck"); process.exit(3); }
http.createServer((request, response) => {
  const url = new URL(request.url, "http://x");
  if (url.searchParams.get("key") === env.ANSWERKIT_LOCAL_KEY) response.writeHead(303, { location: "/portal", "set-cookie": "a=b" });
  else response.writeHead(200);
  response.end();
}).listen(Number(env.PORT), env.HOSTNAME);
const stop = () => { fs.writeFileSync(path.join(data, "closed"), ""); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop); process.on("disconnect", stop); process.on("message", stop);
`;
const app = path.join(temp, "app.tgz");
fs.writeFileSync(app, gzipSync(tar([{ name: "start.mjs", body: START }, { name: "server.js" }, { name: "example/answerkit.yaml", body: "assistants: []\n" }, { name: "example/profile.yaml", body: "name: Example\n" }])));

const environment = (home: string, more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ ...process.env, NO_COLOR: "1", ANSWERKIT_NO_REGISTRY: "1", ANSWERKIT_OPEN_HOME: home, ANSWERKIT_APP_FILE: app, ANSWERKIT_APP_DIR: "", ...more });
const run = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) => {
  const result = spawnSync(process.execPath, [CLI, "open", "--no-browser", ...args], { cwd, env, encoding: "utf8", timeout: 60_000 });
  return { code: result.status, out: result.stdout + result.stderr };
};
async function started(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  const child = spawn(process.execPath, [CLI, "open", "--no-browser", ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (data) => (out += data));
  child.stderr.on("data", (data) => (out += data));
  const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
  while (!/\?key=\S+\s/.test(out)) {
    assert.equal(child.exitCode, null, out);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return { child, ended, url: out.match(/http\S+\?key=\S+/)![0], out: () => out };
}
const until = async (ready: () => boolean) => {
  for (let attempt = 0; attempt < 200 && !ready(); attempt++) await new Promise((resolve) => setTimeout(resolve, 25));
  return ready();
};
const dataOf = (home: string) => path.join(home, "open", fs.readdirSync(path.join(home, "open"))[0]);
function workspace(name: string) {
  const dir = fresh(name);
  const made = spawnSync(process.execPath, [CLI, "init"], { cwd: dir, encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  return dir;
}

describe("the portal's file", () => {
  test("unpacks plain files", () => {
    const dir = fresh("tar");
    assert.equal(unpackTar(tar([{ name: "a/b.txt", body: "hello" }, { name: "c.txt", body: "x".repeat(700) }]), dir), 2);
    assert.equal(fs.readFileSync(path.join(dir, "a/b.txt"), "utf8"), "hello");
    assert.equal(fs.statSync(path.join(dir, "c.txt")).size, 700);
  });

  test("anything that could reach outside its folder is refused", () => {
    for (const entry of [{ name: "../up.txt" }, { name: "a/../../up.txt" }, { name: "/root.txt" }, { name: "C:/x.txt" }, { name: "a\\..\\..\\x" }, { name: "./x" }, { name: "link", type: "2", link: "/etc/passwd" }, { name: "hard", type: "1", link: "a" }, { name: "dir/", type: "5" }]) {
      const dir = fresh("bad");
      assert.throws(() => unpackTar(tar([entry]), dir), /shouldn't/, JSON.stringify(entry));
      assert.deepEqual(fs.readdirSync(dir), []);
    }
  });

  test("a damaged one is refused", () => {
    const whole = tar([{ name: "a.txt", body: "hello" }]);
    const changed = Buffer.from(whole);
    changed[0] ^= 1;
    assert.throws(() => unpackTar(changed, fresh("changed")), /damaged/);
    assert.throws(() => unpackTar(whole.subarray(0, 514), fresh("short")), /damaged/);
  });
});

test("the portal gets none of another server's settings, and the demo no keys", () => {
  const env = { PATH: "/bin", HOME: "/home/x", DATABASE_URL: "a", SUPABASE_SERVICE_ROLE_KEY: "b", NEXT_PUBLIC_SUPABASE_URL: "c", PADDLE_API_KEY: "d", CRON_SECRET: "e", WORKSPACES_DIR: "f", NODE_OPTIONS: "--inspect=0.0.0.0", ANSWERKIT_LOCAL_DEMO: "1", GITHUB_APP_PRIVATE_KEY: "g", OPENAI_API_KEY: "k", DATAFORSEO_PASSWORD: "p", WORDPRESS_APP_PASSWORD: "w" };
  assert.deepEqual(Object.keys(portalEnvironment(env, false)), ["PATH", "HOME", "OPENAI_API_KEY", "DATAFORSEO_PASSWORD", "WORDPRESS_APP_PASSWORD"]);
  assert.deepEqual(Object.keys(portalEnvironment(env, true)), ["PATH", "HOME"]);
});

describe("answerkit open", () => {
  test("starts it for this workspace alone, on this computer alone; a second one shows the first", async () => {
    const home = fresh("home");
    const project = workspace("shop");
    const first = await started(project, environment(home, { DATABASE_URL: "postgres://elsewhere" }));
    try {
      const data = dataOf(home);
      const env = JSON.parse(fs.readFileSync(path.join(data, "env.json"), "utf8")) as Record<string, string>;
      assert.equal(env.HOSTNAME, "127.0.0.1");
      assert.equal(fs.realpathSync(env.ANSWERKIT_LOCAL_FOLDER), path.join(project, "answerkit"));
      assert.equal(env.DATABASE_URL, undefined);
      assert.ok(env.ANSWERKIT_LOCAL_KEY.length >= 40);
      assert.match(first.out(), /Only this computer can reach it/);
      const second = run(path.join(project, "answerkit"), environment(home));
      assert.equal(second.code, 0, second.out);
      assert.match(second.out, /Open already/);
      assert.ok(second.out.includes(first.url));
      if (process.platform !== "win32") assert.equal(fs.statSync(path.join(data, "run.json")).mode & 0o077, 0);
    } finally {
      first.child.kill(process.platform === "win32" ? "SIGTERM" : "SIGINT");
    }
    const code = await first.ended;
    const data = dataOf(home);
    assert.ok(await until(() => fs.existsSync(path.join(data, "closed"))), "the portal closed when the command did");
    if (process.platform !== "win32") {
      assert.equal(code, 0, first.out());
      assert.ok(!fs.existsSync(path.join(data, "run.json")));
    }
    // What a cut-off one left behind doesn't stop the next, whose key is its own.
    const next = await started(project, environment(home));
    next.child.kill();
    await next.ended;
    assert.notEqual(next.url.split("key=")[1], first.url.split("key=")[1]);
  });

  test("the demo is a fresh copy of the example, and takes no --dir", async () => {
    const home = fresh("home");
    const place = fresh("nowhere");
    const demo = await started(place, environment(home, { OPENAI_API_KEY: "sk-x" }), "--demo");
    demo.child.kill();
    await demo.ended;
    const env = JSON.parse(fs.readFileSync(path.join(home, "open/demo/env.json"), "utf8")) as Record<string, string>;
    assert.equal(env.ANSWERKIT_LOCAL_DEMO, "1");
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(fs.readFileSync(path.join(env.ANSWERKIT_LOCAL_FOLDER, "profile.yaml"), "utf8"), "name: Example\n");
    assert.deepEqual(fs.readdirSync(place), []);
    assert.equal(run(place, environment(home), "--demo", "--dir", "x").code, 2);
  });

  test("says what went wrong in plain words", () => {
    const home = fresh("home");
    const broken = run(workspace("broken"), environment(home));
    assert.equal(broken.code, 1);
    assert.match(broken.out, /The portal didn't start\.\nno such luck/);
    assert.ok(!fs.existsSync(path.join(dataOf(home), "run.json")));
    const place = fresh("plain");
    const noApp = run(place, environment(fresh("home"), { ANSWERKIT_APP_FILE: "" }));
    assert.equal(noApp.code, 1);
    assert.match(noApp.out, /isn't a release/);
    assert.match(run(place, environment(home), "--dir", "missing").out, /There's no workspace at missing/);
    assert.equal(run(place, environment(home), "--port", "80").code, 2);
    assert.equal(run(place, environment(home), "somewhere").code, 2);
  });
});
