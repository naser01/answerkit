import { addQuestion, appendLog, FileCheckStore, rewordQuestion, keepAsking, loadWorkspace, pauseQuestion, quotePace, rejectQuestion, takeBack, type CheckRecords } from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import { taking } from "./sources.ts";
import type { Style } from "./terminal.ts";
import { pickCheck, viewOf } from "./tracking.ts";

/* ---------------------------------------------------------------
   questions: questions worth adding and worth pausing, from the
   latest check's report. Each with what it rests on. Nothing changes
   without a flag naming the proposal: --add, --pause, --reject, --keep;
   --undo takes a --reject or --keep back, by its words.
   --------------------------------------------------------------- */

export type QuestionsOptions = { dir?: string; add?: string; text?: string; intent?: string; topic?: string; country?: string; language?: string; reword?: string; reject?: string; pause?: string; keep?: string; undo?: string; json?: boolean };

const usd = (value: number) => `$${value < 0.1 ? value.toFixed(3) : value.toFixed(2)}`;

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

export async function questions(options: QuestionsOptions, style: Style) {
  const workspace = workspaceFrom(options.dir);
  if (options.undo) {
    // Out of whichever list has it: a question turned down (or a gap's key, such as "intent: problem"), or one kept asked.
    const rejected = takeBack(workspace, "not_questions", options.undo);
    const kept = takeBack(workspace, "keep_asking", options.undo);
    if (rejected || kept) appendLog(workspace, { command: "questions", undo: options.undo });
    const words = `"${options.undo.trim()}"`;
    console.log(
      rejected ? `Taken back from tracking.yaml: ${words} can be proposed again.`
      : kept ? `Taken back from tracking.yaml: ${words} can be proposed for pausing again.`
      : `tracking.yaml has neither turned down ${words} nor kept it asked.`,
    );
    return 0;
  }
  if (options.reword) {
    const from = options.reword;
    const wording = options.text?.trim();
    if (!wording) throw new CliError('Give the new words with --text "...".', 2);
    const changed = await taking(() => rewordQuestion(workspace, from, wording));
    if (changed) appendLog(workspace, { command: "questions", reword: from, to: wording });
    console.log(changed ? `Reworded in questions.yaml: "${wording}". It keeps its history, with the change marked; its rate starts again, since two wordings are never compared. The next new check asks it.` : "That's how it's worded already.");
    return 0;
  }
  const store = new FileCheckStore(workspace);
  const ids = await store.listChecks();
  if (!ids.length) throw new CliError("No check yet. Questions are proposed from a check's answers: npx answerkit check");
  const view = await viewOf(store, await pickCheck(store, undefined));
  const d = view?.dashboard;
  if (!d) throw new CliError("The latest check couldn't be read.");
  const { add, pause } = d.suggest;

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
    await taking(() => pauseQuestion(workspace, candidate.text, candidate.question));
    appendLog(workspace, { command: "questions", pause: candidate.text });
    console.log(`Paused "${candidate.text}" in questions.yaml: new checks leave it out, and its past answers stay counted. Remove \`paused: true\` to ask it again.`);
    return 0;
  }
  if (options.add) {
    const candidate = pick(add, options.add, "proposal");
    const wording = (options.text ?? candidate.text ?? "").trim();
    if (!wording) throw new CliError(`Proposal ${options.add} is ${candidate.from === "searches" ? "a search" : "a gap"}, not a question: word one as a buyer would ask it, with --text "..."`, 2);
    const loaded = loadWorkspace(workspace);
    const history = await allRecords(store);
    const before = quotePace(loaded, history);
    const { text } = await taking(() => addQuestion(workspace, { text: wording, intent: options.intent ?? candidate.intent, topic: options.topic ?? candidate.topic, from: candidate.from, country: options.country, language: options.language }));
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
