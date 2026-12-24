import fs from "node:fs";
import path from "node:path";
import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import { FILES } from "../workspace/files.ts";
import { INTENTS, parseCompetitors, parseProfile, parseQuestions } from "../workspace/formats.ts";
import { loadWorkspace } from "../workspace/load.ts";
import type { ProposedStatement } from "./claims.ts";
import { CHECK_FILES, FileCheckStore } from "./file-store.ts";
import { nameKey } from "./mentions.ts";
import { parseStatements, STATEMENTS_TEMPLATE } from "./statements.ts";
import { proposalKey, type QuestionCandidate } from "./suggest.ts";

/* ---------------------------------------------------------------
   The owner taking up what tracking proposes: a brand to track, a
   spelling that is one brand, a question to ask, a question to pause,
   and a wrong statement confirmed. Turning a proposal down is kept in
   tracking.yaml (decisions.ts); these change the workspace's own
   files, keeping the owner's comments. The commands (`competitors`,
   `questions`, `statements`) and anything else that works on a
   workspace for its owner, such as a hosted service's screens, call
   these, so the workspace ends up the same whichever was used.
   --------------------------------------------------------------- */

/** A proposal that can't be taken up, said as it is. */
export class ProposalError extends Error {}

type Checked = (text: string) => { issues: { level: string; message: string }[] };

/**
 * Adds an item to a workspace list file's list, keeping the owner's
 * comments; checked with the file's parser first. A file that isn't there
 * starts from `start` (an empty list by default).
 */
export function addToYamlList(file: string, key: string, item: Record<string, unknown>, check: Checked, start = `${key}: []\n`) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : start;
  const doc = parseDocument(text);
  if (doc.errors.length) throw new ProposalError(`${path.basename(file)} isn't valid YAML; fix it first.`);
  const list = doc.get(key);
  if (isSeq(list)) {
    if (list.flow) list.flow = false;
    list.add(doc.createNode(item));
  } else doc.set(key, doc.createNode([item]));
  write(file, doc.toString({ lineWidth: 0 }), check);
}

function write(file: string, text: string, check: Checked) {
  const problem = check(text).issues.find((issue) => issue.level === "problem");
  if (problem) throw new ProposalError(`${path.basename(file)} would have a problem: ${problem.message}`);
  fs.writeFileSync(file, text);
}

const clean = (text: string) => text.trim().replace(/\s+/g, " ");

/**
 * Tracks a brand the answers recommend: adds it to competitors.yaml with
 * the spellings that looked like it. Its domains are the owner's to add.
 */
export function addCompetitor(workspace: string, name: string, options: { aliases?: string[] } = {}) {
  const brand = clean(name);
  if (brand.length < 2) throw new ProposalError("Give the brand's name.");
  const loaded = loadWorkspace(workspace);
  if ([loaded.profile.name, ...loaded.profile.aliases].some((own) => own && nameKey(own) === nameKey(brand))) throw new ProposalError(`${brand} is your own brand, in profile.yaml.`);
  if (loaded.competitors.some((item) => [item.name, ...item.aliases].some((known) => nameKey(known) === nameKey(brand)))) throw new ProposalError(`${brand} is already in competitors.yaml.`);
  const aliases = [...new Set((options.aliases ?? []).map(clean).filter((alias) => alias && nameKey(alias) !== nameKey(brand)))];
  const item = { name: brand, ...(aliases.length ? { aliases } : {}), source: "proposed by tracking" };
  addToYamlList(path.join(workspace, FILES.competitors), "competitors", item, parseCompetitors);
  return { name: brand, aliases };
}

/**
 * Adds a spelling to a brand's aliases: yours in profile.yaml, a
 * competitor's in competitors.yaml. False when the brand had it already.
 */
export function addAlias(workspace: string, brand: string, alias: string): { added: boolean; self: boolean; file: string } {
  const spelling = clean(alias);
  if (spelling.length < 2) throw new ProposalError("Give the spelling.");
  const loaded = loadWorkspace(workspace);
  const self = nameKey(brand) === nameKey(loaded.profile.name);
  const name = self ? FILES.profile : FILES.competitors;
  const file = path.join(workspace, name);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    throw new ProposalError(`There's no ${name} to add it to.`);
  }
  const doc = parseDocument(text);
  if (doc.errors.length) throw new ProposalError(`${name} isn't valid YAML; fix it first.`);
  let target: unknown = doc.contents;
  if (!self) {
    const list = doc.get("competitors");
    target = isSeq(list) ? list.items.find((item) => isMap(item) && nameKey(String(item.get("name") ?? "")) === nameKey(brand)) : undefined;
    if (!target) throw new ProposalError(`${brand} isn't written as "- name: ${brand}" in competitors.yaml; add the alias there by hand.`);
  }
  if (!isMap(target)) throw new ProposalError(`${name} isn't laid out as expected; add the alias there by hand.`);
  const aliases = target.get("aliases");
  const known = isSeq(aliases) ? aliases.items.map((item) => String(isScalar(item) ? item.value : item)) : [];
  if ([String(target.get("name") ?? brand), ...known].some((item) => nameKey(item) === nameKey(spelling))) return { added: false, self, file: name };
  if (isSeq(aliases)) aliases.add(spelling);
  else target.set("aliases", doc.createNode([spelling]));
  write(file, doc.toString({ lineWidth: 0 }), self ? parseProfile : parseCompetitors);
  return { added: true, self, file: name };
}

/** Where a proposed question came from, as questions.yaml's `source:` says it. */
export const QUESTION_FROM: Record<QuestionCandidate["from"], string> = { searches: "the assistants' searches", console: "Google Search Console", competitor: "a competitor", gap: "a gap" };

/**
 * Adds a question to questions.yaml: the next check asks it. `from` is
 * where it was proposed, when it was; the intent must be one the kit knows.
 */
export function addQuestion(workspace: string, question: { text: string; intent?: string | null; topic?: string | null; from?: QuestionCandidate["from"] | null }) {
  const text = clean(question.text);
  if (text.length < 8) throw new ProposalError("Word the question as a buyer would ask it.");
  if (text.length > 300) throw new ProposalError("Keep the question under 300 characters.");
  const intent = (question.intent ?? "").trim().toLowerCase() || null;
  if (intent && !(INTENTS as readonly string[]).includes(intent)) throw new ProposalError(`"${intent}" isn't an intent. Use one of: ${INTENTS.join(", ")}.`);
  const loaded = loadWorkspace(workspace);
  if (loaded.questions.some((item) => proposalKey(item.text) === proposalKey(text))) throw new ProposalError(`"${text}" is already in questions.yaml.`);
  const topic = clean(question.topic ?? "");
  const source = question.from ? `proposed by tracking, from ${QUESTION_FROM[question.from]}` : null;
  addToYamlList(path.join(workspace, FILES.questions), "questions", { text, ...(intent ? { intent } : {}), ...(topic ? { topic } : {}), ...(source ? { source } : {}) }, parseQuestions);
  return { text, intent, topic: topic || null };
}

/**
 * Pauses a question in questions.yaml: new checks leave it out, and its
 * past answers stay counted. False when it was paused already.
 */
export function pauseQuestion(workspace: string, text: string) {
  const file = path.join(workspace, FILES.questions);
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    throw new ProposalError("There's no questions.yaml.");
  }
  const doc = parseDocument(raw);
  if (doc.errors.length) throw new ProposalError("questions.yaml isn't valid YAML; fix it first.");
  const list = doc.get("questions");
  const item = isSeq(list) ? list.items.find((entry) => isMap(entry) && proposalKey(String(entry.get("text") ?? "")) === proposalKey(text)) : undefined;
  if (!item || !isMap(item)) throw new ProposalError(`"${text}" isn't written as "- text: ..." in questions.yaml; pause it there by hand (paused: true).`);
  if (item.get("paused") === true) return false;
  item.set("paused", true);
  write(file, doc.toString({ lineWidth: 0 }), parseQuestions);
  return true;
}

/**
 * Confirms a wrong statement proposed by rules: adds it to its check's
 * statements.yaml, with the fact it contradicts (or the reason, for the
 * owner to replace). False when that answer's statement was there already.
 */
export async function confirmStatement(workspace: string, item: Pick<ProposedStatement, "check" | "answer" | "says" | "fact" | "why" | "kind">) {
  const store = new FileCheckStore(workspace);
  if (!(await store.listChecks()).includes(item.check)) throw new ProposalError(`There's no check called ${item.check}.`);
  const file = store.file(item.check, CHECK_FILES.statements);
  const records = await store.records(item.check);
  if (!records.answers.some((answer) => answer.job === item.answer)) throw new ProposalError(`Check ${item.check} has no answer ${item.answer}.`);
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : STATEMENTS_TEMPLATE;
  const check = (out: string) => parseStatements(out, records, (questionId) => questionId);
  const same = (says: string) => says.replace(/\s+/g, " ").trim().toLowerCase();
  if (check(text).value.some((statement) => statement.answer === item.answer && same(statement.says) === same(item.says))) return false;
  addToYamlList(file, "statements", { answer: item.answer, says: item.says, fact: item.fact ?? item.why, kind: item.kind }, check, STATEMENTS_TEMPLATE);
  return true;
}
