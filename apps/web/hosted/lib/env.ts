import path from "node:path";
import { fileURLToPath } from "node:url";
import { localMode } from "../local/mode.ts";
import { readWorkspaceKeys } from "../local/workspace.ts";

/** The app's own folder (hosted/lib → ../..). */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Where .env and .workspaces/ are: the app's folder, unless ANSWERKIT_HOME
 * names another (a deployment that builds the app in a folder of its own).
 */
export const HOME = process.env.ANSWERKIT_HOME ? path.resolve(/* turbopackIgnore: true */ process.env.ANSWERKIT_HOME) : ROOT;

let loaded = false;

/** Loads .env once. Values already set in the environment win. In local mode the keys are the workspace's own, read again each time. */
export function loadEnv() {
  if (localMode()) return readWorkspaceKeys();
  if (loaded) return;
  loaded = true;
  try {
    process.loadEnvFile(path.join(/* turbopackIgnore: true */ HOME, ".env"));
  } catch {
    // No .env file: rely on the real environment.
  }
}

export function requireEnv(name: string): string {
  loadEnv();
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}
