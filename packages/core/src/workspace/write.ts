import fs from "node:fs";
import path from "node:path";
import { stringify } from "yaml";
import { FILES } from "./files.ts";
import { parseCompetitors, parseProfile, parseQuestions, type Competitor, type Profile, type Question } from "./formats.ts";
import { readTemplate } from "./load.ts";

/* ---------------------------------------------------------------
   Writing the brand files from code: for programs that run the kit
   for someone (a hosted service, a setup script), and for tests.
   Each file keeps the template's explanatory comments, and what is
   written is read back with the same parser the kit uses, so a file
   these functions write always loads cleanly.
   --------------------------------------------------------------- */

export class WriteError extends Error {}

/** Replaces a file in one step, so a crash leaves the old or the new version, never half of one. */
function replaceFile(file: string, text: string) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text);
  try {
    fs.renameSync(temp, file);
  } catch {
    // Windows can refuse a rename while another program has the file open.
    fs.writeFileSync(file, text);
    fs.rmSync(temp, { force: true });
  }
}

/** The template's comments, with its empty list (`key: []`) replaced by the given items. */
function listFile(template: string, key: string, items: object[]) {
  const head = readTemplate(template).replace(new RegExp(`^${key}: \\[\\]\\s*$`, "m"), "").trimEnd();
  const body = items.length ? stringify({ [key]: items }, { lineWidth: 0 }) : `${key}: []\n`;
  return `${head}\n\n${body}`;
}

const omitEmpty = (item: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(item).filter(([, value]) => value !== null && value !== undefined && value !== false && !(Array.isArray(value) && !value.length)));

function check<T>(file: string, text: string, parse: (text: string) => { value: T; issues: { level: string; message: string }[] }) {
  const problems = parse(text).issues.filter((issue) => issue.level === "problem");
  if (problems.length) throw new WriteError(`${file} would have a problem: ${problems.map((issue) => issue.message).join("; ")}`);
  return text;
}

/** questions.yaml for these questions. Throws WriteError if the result wouldn't load cleanly. */
export function questionsYaml(questions: Question[]) {
  const items = questions.map((question) => omitEmpty({ text: question.text, id: question.id, was: question.was, intent: question.intent, language: question.language, market: question.market && omitEmpty(question.market), topic: question.topic, tags: question.tags, source: question.source, paused: question.paused }));
  return check(FILES.questions, listFile("questions.yaml", "questions", items), parseQuestions);
}

/** competitors.yaml for these competitors. */
export function competitorsYaml(competitors: Competitor[]) {
  const items = competitors.map((competitor) => omitEmpty({ name: competitor.name, aliases: competitor.aliases, domains: competitor.domains, source: competitor.source }));
  return check(FILES.competitors, listFile("competitors.yaml", "competitors", items), parseCompetitors);
}

/** profile.yaml for this profile: each field on its line in the template, with the template's comments. */
export function profileYaml(profile: Profile) {
  let text = readTemplate("profile.yaml");
  for (const [field, value] of Object.entries({
    name: profile.name,
    aliases: profile.aliases,
    site: profile.site,
    domains: profile.domains,
    summary: profile.summary,
    audience: profile.audience,
    markets: profile.markets,
    languages: profile.languages,
    action: profile.action,
    for_agents: profile.forAgents ?? [],
  })) {
    const line = new RegExp(`^${field}: .*$`, "m");
    if (!line.test(text)) throw new WriteError(`The profile template has no \`${field}\` line.`);
    // JSON is valid YAML, and quotes whatever needs quoting.
    text = text.replace(line, () => `${field}: ${JSON.stringify(value)}`);
  }
  // Lists people read and edit, an item a line.
  for (const [field, value] of Object.entries({ offers: profile.offers, customers: profile.customers, why_us: profile.whyUs, not_for: profile.notFor })) {
    const line = new RegExp(`^${field}: .*$`, "m");
    if (!line.test(text)) throw new WriteError(`The profile template has no \`${field}\` line.`);
    if (value?.length) text = text.replace(line, () => stringify({ [field]: value.map((item) => (typeof item === "string" ? item : omitEmpty(item))) }, { lineWidth: 0 }).trimEnd());
  }
  return check(FILES.profile, text, parseProfile);
}

export function writeQuestions(workspace: string, questions: Question[]) {
  replaceFile(path.join(workspace, FILES.questions), questionsYaml(questions));
}

export function writeCompetitors(workspace: string, competitors: Competitor[]) {
  replaceFile(path.join(workspace, FILES.competitors), competitorsYaml(competitors));
}

export function writeProfile(workspace: string, profile: Profile) {
  replaceFile(path.join(workspace, FILES.profile), profileYaml(profile));
}
