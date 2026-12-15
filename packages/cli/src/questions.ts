import fs from "node:fs";
import path from "node:path";
import { isMap, isSeq, parseDocument } from "yaml";
import {
  appendLog,
  FileCheckStore,
  FILES,
  INTENTS,
  keepAsking,
  loadWorkspace,
  parseQuestions,
  proposalKey,
  quotePace,
  rejectQuestion,
  type CheckRecords,
  type QuestionCandidate,
} from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import { addToYamlList } from "./sources.ts";
import type { Style } from "./terminal.ts";
import { pickCheck, viewOf } from "./tracking.ts";

/* ---------------------------------------------------------------
   questions: questions worth adding and worth pausing, from the
   latest check's report. Each with what it rests on. Nothing changes
   without a flag naming the proposal: --add, --pause, --reject, --keep.
   --------------------------------------------------------------- */

export type QuestionsOptions = { dir?: string; add?: string; text?: string; intent?: string; topic?: string; reject?: string; pause?: string; keep?: string; json?: boolean };

const usd = (value: number) => `$${value < 0.1 ? value.toFixed(3) : value.toFixed(2)}`;
const FROM: Record<QuestionCandidate["from"], string> = { searches: "the assistants' searches", console: "Google Search Console", competitor: "a competitor", gap: "a gap" };

function pick<T>(items: T[], value: string, what: string): T {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > items.length) {
    throw new CliError(items.length ? `There's no ${what} ${value}: they're numbered 1 to ${items.length}. See them: npx answerkit questions` : `There's no ${what} now. See: npx answerkit questions`, 2);
  }
  return items[n - 1];
}

async function allRecords(store: FileCheckStore) {
  const out: CheckRecords[] = [];
  for (const id of await store.listChecks()) out.push(await store.records(id));
  return out;
}

/** Marks a question paused in questions.yaml, keeping the owner's comments. */
function pauseQuestion(file: string, text: string) {
  const doc = parseDocument(fs.readFileSync(file, "utf8"));
  if (doc.errors.length) throw new CliError(`${path.basename(file)} isn't valid YAML; fix it first.`);
  const list = doc.get("questions");
  const item = isSeq(list) ? list.items.find((entry) => isMap(entry) && proposalKey(String(entry.get("text") ?? "")) === proposalKey(text)) : undefined;
  if (!item || !isMap(item)) throw new CliError(`"${text}" isn't written as "- text: ..." in questions.yaml; pause it there by hand (paused: true).`);
  item.set("paused", true);
  const out = doc.toString({ lineWidth: 0 });
  const problem = parseQuestions(out).issues.find((issue) => issue.level === "problem");
  if (problem) throw new CliError(`questions.yaml would have a problem: ${problem.message}`);
  fs.writeFileSync(file, out);
}

export async function questions(options: QuestionsOptions, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const store = new FileCheckStore(workspace);
  const ids = await store.listChecks();
  if (!ids.length) throw new CliError("No check yet. Questions are proposed from a check's answers: npx answerkit check");
  const view = await viewOf(store, await pickCheck(store, undefined));
  const d = view?.dashboard;
  if (!d) throw new CliError("The latest check couldn't be read.");
  const { add, pause } = d.suggest;
  const file = path.join(workspace, FILES.questions);

  if (options.reject) {
    const candidate = pick(add, options.reject, "proposal");
    // Kept as the owner read it; a gap, which has no wording, by its key (such as "intent: problem").
    const kept = candidate.text ?? candidate.key;
    const added = rejectQuestion(workspace, kept);
    appendLog(workspace, { command: "questions", reject: kept });
    console.log(added ? `Kept in tracking.yaml: "${kept}" isn't wanted. It won't be proposed again.` : "That was already turned down.");
    return 0;
  }
  if (options.keep) {
    const candidate = pick(pause, options.keep, "question proposed for pausing");
    keepAsking(workspace, candidate.text);
    appendLog(workspace, { command: "questions", keep: candidate.text });
    console.log(`Kept in tracking.yaml: "${candidate.text}" stays asked and isn't proposed for pausing again.`);
    return 0;
  }
  if (options.pause) {
    const candidate = pick(pause, options.pause, "question proposed for pausing");
    pauseQuestion(file, candidate.text);
    appendLog(workspace, { command: "questions", pause: candidate.text });
    console.log(`Paused "${candidate.text}" in questions.yaml: new checks leave it out, and its past answers stay counted. Remove \`paused: true\` to ask it again.`);
    return 0;
  }
  if (options.add) {
    const candidate = pick(add, options.add, "proposal");
    const text = (options.text ?? candidate.text ?? "").trim().replace(/\s+/g, " ");
    if (!text) throw new CliError(`Proposal ${options.add} is ${candidate.from === "searches" ? "a search" : "a gap"}, not a question: word one as a buyer would ask it, with --text "..."`, 2);
    const intent = (options.intent ?? candidate.intent ?? "").trim().toLowerCase() || null;
    if (intent && !(INTENTS as readonly string[]).includes(intent)) throw new CliError(`"${intent}" isn't an intent. Use one of: ${INTENTS.join(", ")}.`, 2);
    const loaded = loadWorkspace(workspace);
    if (loaded.questions.some((question) => proposalKey(question.text) === proposalKey(text))) throw new CliError(`"${text}" is already in questions.yaml.`);
    const history = await allRecords(store);
    const before = quotePace(loaded, history);
    const topic = (options.topic ?? candidate.topic ?? "").trim();
    addToYamlList(file, "questions", { text, ...(intent ? { intent } : {}), ...(topic ? { topic } : {}), source: `proposed by tracking, from ${FROM[candidate.from]}` }, parseQuestions);
    appendLog(workspace, { command: "questions", add: text, from: candidate.from });
    const after = quotePace(loadWorkspace(workspace), history);
    console.log(`Added "${text}" to questions.yaml${candidate.branded ? " (it names you, so the report counts it apart)" : ""}. The next check asks it.`);
    console.log(
      `A check now asks ${after.perCheck.answers} answers: usually about ${usd(after.perCheck.typicalUsd)} (was ${usd(before.perCheck.typicalUsd)})` +
        (after.days.length ? `; about ${usd(after.perMonth.typicalUsd)} a month at your pace (${after.days.join(", ")}), against a monthly cap of ${usd(after.capUsd)}.` : "."),
    );
    if (after.days.length && !after.fits) console.log(style.bold(`That's over the monthly cap: checks will stop at it. Pause a question, ask fewer times (answers_per_question) or raise caps: per_month_usd.`));
    return 0;
  }

  if (options.json) {
    console.log(JSON.stringify({ check: d.check.id, add, pause }, null, 2));
    return 0;
  }
  if (!add.length && !pause.length) {
    console.log(`Nothing to propose from the ${d.period.days} days to ${d.period.end}: no search, competitor or gap that a question doesn't cover, and no question to pause.`);
    return 0;
  }
  if (add.length) {
    console.log(style.bold(`Questions worth adding (${d.period.days} days to ${d.period.end}):`));
    add.forEach((item, index) => {
      const head = item.text ?? `(to word${item.topic ? `, on "${item.topic}"` : ""}${item.intent ? `, intent ${item.intent}` : ""})`;
      console.log(`  ${String(index + 1).padStart(2)}. ${head}${item.intent && item.text ? style.dim(` [${item.intent}]`) : ""}${item.impressions !== null ? style.dim(` · ${item.impressions.toLocaleString("en")} Google impressions`) : ""}`);
      console.log(style.dim(`      ${item.evidence}`));
    });
    console.log(`Add one: npx answerkit questions --add <n> (--text "..." to word it or a gap). Not wanted: --reject <n> (remembered).`);
  }
  if (pause.length) {
    console.log(style.bold("Worth pausing:"));
    pause.forEach((item, index) => {
      console.log(`  ${String(index + 1).padStart(2)}. ${item.text}`);
      console.log(style.dim(`      ${item.evidence}${item.perCheckUsd > 0 ? ` Pausing it saves about ${usd(item.perCheckUsd)} a check.` : ""}`));
    });
    console.log(`Pause one: npx answerkit questions --pause <n>. Keep it asked: --keep <n> (remembered).`);
  }
  return 0;
}
