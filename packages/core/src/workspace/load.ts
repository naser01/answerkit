import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FILES } from "./files.ts";
import {
  DEFAULT_SETTINGS,
  parseCompetitors,
  parseFacts,
  parseLog,
  parseProfile,
  parseQuestions,
  parseSettings,
  type Competitor,
  type Fact,
  type Issue,
  type LogEntry,
  type Parsed,
  type Profile,
  type Question,
  type Settings,
} from "./formats.ts";

/** Where the files a new workspace starts from are kept (same depth from src/ and dist/). */
export const TEMPLATES_DIR = fileURLToPath(new URL("../../templates/workspace/", import.meta.url));

export function readTemplate(name: string) {
  return fs.readFileSync(path.join(TEMPLATES_DIR, name), "utf8");
}

export type FileReport = { file: string; exists: boolean; issues: Issue[] };

export type Workspace = {
  dir: string;
  settings: Settings;
  profile: Profile;
  questions: Question[];
  competitors: Competitor[];
  facts: Fact[];
  log: LogEntry[];
  /** One report per file, in a fixed order. */
  reports: FileReport[];
};

const sameText = (a: string, b: string) => a.replace(/\r\n/g, "\n").trim() === b.replace(/\r\n/g, "\n").trim();

/** Reads every workspace file and checks it, and checks the files against each other. Never throws for bad content. */
export function loadWorkspace(dir: string): Workspace {
  const reports: FileReport[] = [];

  function read<T>(file: string, parse: (text: string) => Parsed<T>, fallback: T, required = true): T {
    let text: string;
    try {
      text = fs.readFileSync(path.join(dir, file), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      reports.push({
        file,
        exists: false,
        issues: required
          ? [{ level: "problem", message: "is missing.", fix: "Run `npx answerkit init` here again: it adds missing files and never overwrites." }]
          : [],
      });
      return fallback;
    }
    const parsed = parse(text);
    reports.push({ file, exists: true, issues: parsed.issues });
    return parsed.value;
  }

  const settings = read(FILES.settings, parseSettings, { ...DEFAULT_SETTINGS });
  const profile = read(FILES.profile, parseProfile, parseProfile("").value);
  const facts = read(FILES.facts, parseFacts, []);
  read(
    FILES.voice,
    (text): Parsed<null> => ({
      value: null,
      issues: sameText(text, readTemplate("voice.md"))
        ? [{ level: "todo", message: "Still the template.", fix: "Describe how your pages sound, with links to three to five of them." }]
        : [],
    }),
    null,
  );
  const questions = read(FILES.questions, parseQuestions, []);
  const competitors = read(FILES.competitors, parseCompetitors, []);
  const log = read(FILES.log, parseLog, [], false);

  const issuesOf = (file: string) => reports.find((report) => report.file === file)!.issues;

  // The questions must not hand the answer to the assistant.
  const brandNames = [profile.name, ...profile.aliases].filter((name) => name.length > 1);
  if (brandNames.length) {
    const pattern = new RegExp(
      `(^|[^\\p{L}\\p{N}])(${brandNames.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})([^\\p{L}\\p{N}]|$)`,
      "iu",
    );
    questions.forEach((question, index) => {
      if (pattern.test(question.text)) {
        issuesOf(FILES.questions).push({
          level: "warn",
          message: `question ${index + 1} names your own brand, so it shows what AI says when asked about you, not whether it recommends you.`,
          fix: "Keep it only if that's what you want to track.",
        });
      }
    });
    competitors.forEach((competitor, index) => {
      if (pattern.test(competitor.name)) {
        issuesOf(FILES.competitors).push({ level: "warn", message: `competitor ${index + 1} has your own brand's name.` });
      }
    });
  }

  if (profile.languages.length) {
    questions.forEach((question, index) => {
      if (question.language && !profile.languages.includes(question.language)) {
        issuesOf(FILES.questions).push({
          level: "warn",
          message: `question ${index + 1} is in "${question.language}", which isn't one of your languages in profile.yaml.`,
        });
      }
    });
  }

  return { dir, settings, profile, questions, competitors, facts, log, reports };
}
