import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import path from "node:path";

/**
 * A real WordPress on this machine (Docker), for the connection tests:
 * installed if it isn't yet, with an editor and a fresh application
 * password each time. Nothing in it matters; it listens on 127.0.0.1 only.
 */

const COMPOSE = path.join(import.meta.dirname, "wordpress", "compose.yaml");
export const WORDPRESS_URL = "http://127.0.0.1:8089";

const compose = (args: string[], timeout = 300_000) => spawnSync("docker", ["compose", "-f", COMPOSE, ...args], { encoding: "utf8", windowsHide: true, timeout });
const wp = (args: string[]) => compose(["--profile", "cli", "run", "--rm", "-T", "cli", "wp", ...args]);

export function dockerReady() {
  return spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { encoding: "utf8", windowsHide: true, timeout: 30_000 }).status === 0;
}

async function waitFor(check: () => Promise<boolean>, what: string, ms = 180_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`${what} didn't come up in time`);
}

/** Starts the test WordPress; returns its address and an editor with a new application password. */
export async function startWordPress() {
  const up = compose(["up", "-d", "db", "wordpress"]);
  if (up.status !== 0) throw new Error(`docker compose up failed: ${(up.stderr || up.stdout).trim().split("\n").slice(-1)[0]}`);
  await waitFor(async () => (await fetch(`${WORDPRESS_URL}/wp-login.php`, { redirect: "manual" })).status < 500, "WordPress");
  // Installed once; the database stays in the compose volume.
  for (let attempt = 0; wp(["core", "is-installed"]).status !== 0; attempt++) {
    const installed = wp(["core", "install", `--url=${WORDPRESS_URL}`, "--title=Connection test", "--admin_user=owner", `--admin_password=${randomBytes(12).toString("hex")}`, "--admin_email=owner@wordpress-test.invalid", "--skip-email"]);
    if (installed.status === 0) break;
    if (attempt > 20) throw new Error(`wp core install failed: ${installed.stderr.trim()}`);
    await new Promise((resolve) => setTimeout(resolve, 3_000)); // the database may still be starting
  }
  wp(["rewrite", "structure", "/%postname%/"]);
  if (wp(["user", "get", "editor", "--field=ID"]).status !== 0) {
    const made = wp(["user", "create", "editor", "editor@wordpress-test.invalid", "--role=editor", `--user_pass=${randomBytes(12).toString("hex")}`]);
    if (made.status !== 0) throw new Error(`wp user create failed: ${made.stderr.trim()}`);
  }
  const password = wp(["user", "application-password", "create", "editor", `test-${Date.now()}`, "--porcelain"]);
  if (password.status !== 0 || !password.stdout.trim()) throw new Error(`Couldn't make an application password: ${password.stderr.trim()}`);
  return { url: WORDPRESS_URL, user: "editor", password: password.stdout.trim() };
}

/** What the editor's "Restore This Autosave" does, done without a browser. */
export function restoreAutosave(id: number) {
  const done = wp(["eval", `exit(wp_restore_post_revision(${Number(id)}) ? 0 : 1);`]);
  if (done.status !== 0) throw new Error(`The autosave wasn't restored: ${(done.stderr || done.stdout).trim()}`);
}

/** Stops it and deletes its data. */
export function removeWordPress() {
  compose(["--profile", "cli", "down", "-v"]);
}
