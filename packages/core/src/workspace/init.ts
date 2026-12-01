import fs from "node:fs";
import path from "node:path";
import { FILES, WORKSPACE_FORMAT } from "./files.ts";
import { readTemplate } from "./load.ts";

/** Template file → file in the workspace. Templates can't be dotfiles: npm leaves those out of packages. */
const TEMPLATES: [template: string, target: string][] = [
  ["answerkit.yaml", FILES.settings],
  ["profile.yaml", FILES.profile],
  ["facts.md", FILES.facts],
  ["voice.md", FILES.voice],
  ["questions.yaml", FILES.questions],
  ["competitors.yaml", FILES.competitors],
  ["env.example", FILES.envExample],
  ["gitignore", FILES.gitignore],
];

export class InitError extends Error {}

/** Accepts "example.com" as well as a full address; returns a full https address. */
export function normaliseSite(value: string): URL {
  const trimmed = value.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new InitError(`"${value}" isn't a web address. Use one such as https://example.com`);
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname.includes(".")) {
    throw new InitError(`"${value}" isn't a web address. Use one such as https://example.com`);
  }
  return url;
}

export type InitResult = { dir: string; created: string[]; kept: string[] };

/**
 * Creates a workspace in `dir`, or adds the files an existing one is
 * missing. Never overwrites a file. Records the run in the log.
 */
export function initWorkspace(dir: string, options: { site?: string; now?: Date } = {}): InitResult {
  const site = options.site ? normaliseSite(options.site) : null;
  const target = path.resolve(dir);
  if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
    throw new InitError(`${target} is a file, not a folder.`);
  }
  fs.mkdirSync(target, { recursive: true });

  const created: string[] = [];
  const kept: string[] = [];
  for (const [template, file] of TEMPLATES) {
    let text = readTemplate(template);
    if (site && file === FILES.profile) {
      const host = site.hostname.replace(/^www\./, "");
      text = text.replace(/^site: ""$/m, `site: "${site.href}"`).replace(/^domains: \[\]$/m, `domains: [${host}]`);
    }
    try {
      fs.writeFileSync(path.join(target, file), text, { flag: "wx" });
      created.push(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      kept.push(file);
    }
  }

  const logFile = path.join(target, FILES.log);
  if (!fs.existsSync(logFile)) created.push(FILES.log);
  const entry = { at: (options.now ?? new Date()).toISOString(), command: "init", format: WORKSPACE_FORMAT, created };
  fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`);

  return { dir: target, created, kept };
}
