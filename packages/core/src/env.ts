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

/** A name or value that can't go in a .env file, said without repeating the value. */
export class EnvValueError extends Error {}

/**
 * Sets values in a .env file, or takes them out (null), leaving every other
 * line as it was: comments, order and the names nobody mentioned. A name
 * there only as a comment ("# GITHUB_TOKEN=") is written on that line. The
 * file is made if there is none (`template`, such as .env.example, gives its
 * first text), readable by its owner alone where the system has such a thing,
 * and replaced whole, so a crash never leaves half a file.
 */
export function setEnvValues(file: string, values: Record<string, string | null>, options: { template?: string } = {}) {
  for (const [name, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new EnvValueError("That isn't the name of a setting.");
    if (value === null) continue;
    if (!value.trim()) throw new EnvValueError(`${name} is empty.`);
    if (value.length > 4000) throw new EnvValueError(`${name} is too long to be a key.`);
    // One line of plain characters: anything else would be read back differently, or as another setting.
    if (/[^\x20-\x7e]/.test(value) || value !== value.trim()) throw new EnvValueError(`${name} has a space at an end, a line break or a character keys don't have. Copy it again.`);
    if (/'/.test(value) && /["`\\#]/.test(value)) throw new EnvValueError(`${name} mixes quotes in a way a .env file can't hold. Type it into the file yourself.`);
  }
  let text = "";
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw new EnvValueError("The .env file is a link to another file, so it's left alone. Type the key into it yourself.");
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (options.template && fs.existsSync(options.template)) text = fs.readFileSync(options.template, "utf8");
  }
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  const plain = /^[A-Za-z0-9_\-./:@+=,~%]+$/;
  for (const [name, value] of Object.entries(values)) {
    const line = value === null ? null : `${name}=${plain.test(value) ? value : value.includes("'") ? `"${value}"` : `'${value}'`}`;
    const set = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
    const commented = new RegExp(`^\\s*#\\s*${name}\\s*=\\s*$`);
    const at = lines.flatMap((text, index) => (set.test(text) ? [index] : []));
    if (at.length) {
      // The last one is the one read: the others would only confuse, so they go.
      for (const index of at.slice(0, -1).reverse()) lines.splice(index, 1);
      const last = at.at(-1)! - (at.length - 1);
      lines[last] = line ?? `${name}=`;
    } else if (line) {
      const spare = lines.findIndex((text) => commented.test(text));
      if (spare >= 0) lines[spare] = line;
      else lines.push(line);
    }
  }
  const next = `${lines.join(newline)}${newline}`;
  // Read back before it replaces the file: a key written wrong would fail later, somewhere else.
  const read = parseEnv(next) as Record<string, string>;
  for (const [name, value] of Object.entries(values)) {
    if ((read[name] ?? "") !== (value ?? "")) throw new EnvValueError(`${name} couldn't be written so that it reads back the same. Type it into the file yourself.`);
  }
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, next, { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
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
