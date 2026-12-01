import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

/**
 * API keys live in a local .env file (normally the workspace's), never in
 * chat and never in git. Values already set in the real environment win
 * over the file.
 */

let envFile: string | null = null;
let loaded = false;

/** Points the kit at a .env file. Takes effect on the next loadEnv(). */
export function useEnvFile(file: string | null) {
  envFile = file ? path.resolve(file) : null;
  loaded = false;
}

/** The .env file in use, if any. */
export function envFilePath() {
  return envFile;
}

/** Reads a .env file without touching the environment. Null if there is none. */
export function readEnvFile(file: string): Record<string, string> | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return parseEnv(text) as Record<string, string>;
}

/** Loads the .env file once. Values already set in the environment win. */
export function loadEnv() {
  if (loaded) return;
  loaded = true;
  if (!envFile) return;
  const values = readEnvFile(envFile);
  for (const [name, value] of Object.entries(values ?? {})) {
    if (process.env[name] === undefined) process.env[name] = value;
  }
}

/** A path from the .env file (such as a key file), resolved against the folder the .env file is in. */
export function resolveFromEnv(value: string) {
  return path.resolve(envFile ? path.dirname(envFile) : process.cwd(), value);
}

export class MissingKey extends Error {
  readonly key: string;
  constructor(key: string) {
    const where = envFile ? path.relative(process.cwd(), envFile) || envFile : "your workspace's .env file";
    super(`${key} is not set. Add it to ${where} yourself; never paste keys into a chat.`);
    this.key = key;
  }
}

export function requireEnv(name: string): string {
  loadEnv();
  const value = process.env[name];
  if (!value) throw new MissingKey(name);
  return value;
}
