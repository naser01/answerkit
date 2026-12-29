import { parseEnv } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { allProviders, FILES, findWorkspace } from "@answerkit/core";
import { localMode } from "./mode.ts";

/* ---------------------------------------------------------------
   The one workspace of local mode, and the keys in its .env.

   The portal works on the real folder: what a screen changes is what
   the commands and a coding agent see next, and the other way round.
   The app is several bundles in one process, so what has to be known
   once is kept on globalThis.
   --------------------------------------------------------------- */

const kept = globalThis as unknown as { __answerkitLocal?: { dir: string | null; fromFile: Map<string, string> } };
const state = () => (kept.__answerkitLocal ??= { dir: null, fromFile: new Map() });

/** The workspace being shown, as its real folder; null while there isn't one yet (the first page says how to make it). */
export function localWorkspace(): string | null {
  const local = localMode();
  if (!local) return null;
  const found = state();
  if (found.dir) return found.dir;
  const dir = findWorkspace(local.folder);
  return dir ? (found.dir = fs.realpathSync(/* turbopackIgnore: true */ dir)) : null;
}

/** What the kit reads from a workspace's .env. Nothing else there reaches this process: a DATABASE_URL in it isn't ours. */
const READ = () => [
  ...allProviders().flatMap((provider) => provider.keys),
  "GOOGLE_SERVICE_ACCOUNT_FILE",
  "GOOGLE_SERVICE_ACCOUNT_JSON",
  "GITHUB_TOKEN",
  "GITLAB_TOKEN",
  "BITBUCKET_EMAIL",
  "BITBUCKET_TOKEN",
  "WORDPRESS_USER",
  "WORDPRESS_APP_PASSWORD",
  "WEBFLOW_API_TOKEN",
  "BING_WEBMASTER_API_KEY",
  "CRUX_API_KEY",
  "INDEXNOW_KEY",
];

/**
 * The workspace's keys, into this process's environment, as the commands
 * read them: a value set on the computer itself wins. Read each time, so
 * a key typed into the file, or taken out of it, counts at once. The
 * demo has none.
 */
export function readWorkspaceKeys() {
  const dir = localWorkspace();
  if (!dir || localMode()!.demo) return;
  const { fromFile } = state();
  let values: Record<string, string | undefined> = {};
  try {
    values = parseEnv(fs.readFileSync(path.join(/* turbopackIgnore: true */ dir, FILES.env), "utf8"));
  } catch {
    // No .env yet, or one that can't be read: only the computer's own.
  }
  for (const name of READ()) {
    if (process.env[name] && !fromFile.has(name)) continue;
    const written = values[name]?.trim();
    const value = written && name === "GOOGLE_SERVICE_ACCOUNT_FILE" ? path.resolve(/* turbopackIgnore: true */ dir, written) : written;
    if (value) {
      process.env[name] = value;
      fromFile.set(name, value);
    } else if (fromFile.delete(name)) delete process.env[name];
  }
}

/** Where a key comes from now: the workspace's .env, the computer's own environment, or nowhere. */
export function keySource(name: string): "file" | "computer" | null {
  readWorkspaceKeys();
  if (!process.env[name]) return null;
  return state().fromFile.has(name) ? "file" : "computer";
}
