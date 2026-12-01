import fs from "node:fs";
import path from "node:path";

/** Default folder name for a workspace inside a project. */
export const WORKSPACE_DIR = "answerkit";

/** The settings file; its presence is what makes a folder a workspace. */
export const SETTINGS_FILE = "answerkit.yaml";

/** Files of a workspace, by role. */
export const FILES = {
  settings: SETTINGS_FILE,
  profile: "profile.yaml",
  facts: "facts.md",
  voice: "voice.md",
  questions: "questions.yaml",
  competitors: "competitors.yaml",
  log: "log.jsonl",
  env: ".env",
  envExample: ".env.example",
  gitignore: ".gitignore",
} as const;

/** The workspace format this version reads and writes. */
export const WORKSPACE_FORMAT = 1;

const isFile = (file: string) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** True when `dir` holds a workspace settings file. */
export function isWorkspace(dir: string) {
  return isFile(path.join(dir, SETTINGS_FILE));
}

/**
 * Finds the workspace for a folder: the folder itself, its `answerkit/`
 * subfolder, or the same in any parent folder (the way git finds a
 * repository). Null when there is none.
 */
export function findWorkspace(start: string): string | null {
  let dir = path.resolve(start);
  for (;;) {
    if (isWorkspace(dir)) return dir;
    const nested = path.join(dir, WORKSPACE_DIR);
    if (isWorkspace(nested)) return nested;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Adds one line to the workspace's run log: what a command did, with the time. */
export function appendLog(workspace: string, entry: { command: string; [key: string]: unknown }, now = new Date()) {
  fs.appendFileSync(path.join(workspace, FILES.log), `${JSON.stringify({ at: now.toISOString(), ...entry })}\n`);
}
