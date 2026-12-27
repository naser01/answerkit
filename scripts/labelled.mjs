// The labelled answers: how well the kit finds the brands an answer names.
//
//   node scripts/labelled.mjs                 the scores, from what's on file (free)
//   node scripts/labelled.mjs collect         ask the questions not asked yet (quotes; --yes to pay)
//   node scripts/labelled.mjs read            read every answer with this kit (quotes; --yes to pay)
//
//   --max-usd <n>   stop before spending could pass this (default 1)
//   --kit <folder>  read with another build of @answerkit/core, to compare: only who was counted is kept
//   --json          print the scores as JSON
//   --again         read answers that have this kit's reading already
//
// Everything is in test/fixtures/labelled/ (its README says how it was made).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HERE = path.join(ROOT, "test", "fixtures", "labelled");
const { values, positionals } = parseArgs({ allowPositionals: true, options: { yes: { type: "boolean" }, again: { type: "boolean" }, "max-usd": { type: "string", default: "1" }, kit: { type: "string" }, json: { type: "boolean" } } });
const core = await import(pathToFileURL(path.resolve(values.kit ?? path.join(ROOT, "packages", "core"), "dist", "index.js")).href);
const capUsd = Number(values["max-usd"]);
if (!(capUsd > 0)) throw new Error("--max-usd takes an amount in dollars.");

const file = (name) => path.join(HERE, name);
const json = (name) => JSON.parse(fs.readFileSync(file(name), "utf8"));
const lines = (name) => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
const add = (name, record) => fs.appendFileSync(file(name), `${JSON.stringify(record)}\n`);
const groups = json("brands.json");
const usd = (value) => `$${value.toFixed(2)}`;

// Each question is followed by who is asked: m the model's memory, n the same once more, w with web search.
const SURFACE = { w: "openai-luna-web", m: "openai-luna-memory", n: "openai-luna-memory" };

function questions() {
  const list = [];
  for (const [group, cases] of Object.entries(json("questions.json"))) {
    let index = 0;
    for (const [kind, items] of Object.entries(cases)) {
      for (const item of items) {
        const [question, on] = item.split("|");
        index += 1;
        for (const letter of on) list.push({ id: `${group}-${String(index).padStart(2, "0")}${letter}`, group, language: groups[group].language, case: kind, question, surface: SURFACE[letter] });
      }
    }
  }
  // The dear ones first, so the cap never strands one half-asked.
  return list.sort((a, b) => Number(b.surface === SURFACE.w) - Number(a.surface === SURFACE.w));
}

/** Runs `work` over the items, a few at a time, never starting one that could take the spend past the cap. */
async function within(items, most, work) {
  let spent = 0;
  let held = 0;
  let done = 0;
  const failed = [];
  const queue = [...items];
  const worker = async () => {
    for (;;) {
      const next = queue[0];
      if (!next || spent + held + most(next) > capUsd) return;
      queue.shift();
      held += most(next);
      try {
        spent += await work(next);
        done += 1;
      } catch (error) {
        // What a failed call cost isn't known: count it at its most.
        spent += most(next);
        failed.push(`${next.id}: ${String(error.message ?? error).slice(0, 160)}`);
      } finally {
        held -= most(next);
      }
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));
  console.log(`${done} done, ${failed.length} failed, ${queue.length} left; $${spent.toFixed(4)} spent.`);
  for (const line of failed) console.log(`  ${line}`);
}

/** One answer as a check of its own, so a kit reads and counts it exactly as it would in a workspace. */
function checkOf(answer, extractions = []) {
  const run = core.createRun({ id: "labelled", brands: groups[answer.group].brands, questions: [{ id: "q", text: answer.question, intent: null, language: answer.language }], plan: [{ surface: answer.surface, attempts: 1, questions: ["q"] }], now: new Date(answer.at) });
  const job = `${answer.surface}/q/1`;
  const record = { call: "answer", job, question: "q", surface: answer.surface, attempt: 1, at: answer.at, model: answer.model, text: answer.text, citations: [], usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 }, searchCalls: 0, costUsd: 0, costSource: "estimate", latencyMs: 0 };
  return { run, records: { calls: [], answers: [record], extractions: extractions.map((item) => ({ ...item, job })), failures: [], damaged: 0 } };
}
const counted = (check) => core.buildDashboard({ id: check.run.id, checks: [{ ...check, statements: null }], now: new Date() }).brands.filter((row) => row.visibility.n).map((row) => row.name);

/** Precision and recall over every answer and tracked brand. */
function score(answers, namedOf) {
  const total = { right: 0, wrong: 0, missed: 0 };
  const errors = [];
  for (const answer of answers) {
    const named = namedOf(answer);
    for (const { name } of groups[answer.group].brands) {
      const [got, truth] = [named.includes(name), answer.named.includes(name)];
      if (got && truth) total.right += 1;
      else if (got) total.wrong += 1;
      else if (truth) total.missed += 1;
      if (got !== truth) errors.push(`${answer.id} [${answer.case}] ${name}: ${got ? "counted, isn't named" : "named, not counted"}`);
    }
  }
  return { ...total, precision: total.right / (total.right + total.wrong || 1), recall: total.right / (total.right + total.missed || 1), errors };
}

const command = positionals[0] ?? "score";
const answers = lines("answers.jsonl");
if (command === "collect" || command === "read") core.useEnvFile(path.join(ROOT, ".env"));

if (command === "collect") {
  const have = new Set(answers.map((answer) => answer.id));
  const open = questions().filter((question) => !have.has(question.id));
  const typical = open.reduce((sum, item) => sum + core.typicalFor(core.getSurface(item.surface)), 0);
  for (const key of new Set(Object.values(SURFACE))) console.log(`  ${core.SURFACES[key].label}: ${open.filter((item) => item.surface === key).length}`);
  console.log(`${open.length} answers to ask for: usually about ${usd(typical)}; stops before ${usd(capUsd)}.`);
  const { skipped } = await core.runnableSurfaces(Object.values(SURFACE));
  if (skipped.length) console.log("Can't be asked now:", skipped);
  if (values.yes)
    await within(open, (item) => core.worstCaseFor(core.getSurface(item.surface)), async (item) => {
      const answer = await core.askOn(core.getSurface(item.surface), item.question);
      add("answers.jsonl", { ...item, model: answer.model, at: new Date().toISOString(), text: answer.text });
      return answer.costUsd;
    });
  else console.log("Nothing has been spent. To start: --yes");
} else if (command === "read") {
  const target = values.kit ? "before.jsonl" : "readings.jsonl";
  const have = new Set(lines(target).map((item) => item.id));
  if (values.again && values.yes) fs.rmSync(file(target), { force: true });
  const open = answers.filter((answer) => values.again || !have.has(answer.id));
  const model = core.DEFAULT_EXTRACT_MODEL;
  console.log(`${open.length} answers to read (reading ${core.READING}): usually about ${usd(open.length * core.extractionUsd(model, "typical"))}; stops before ${usd(capUsd)}.`);
  if (values.yes)
    await within(open, () => core.extractionUsd(model, "worst"), async (answer) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-labelled-"));
      try {
        const store = new core.FileCheckStore(dir);
        const { run, records } = checkOf(answer);
        await store.saveCheck(run);
        await store.addAnswer(run.id, records.answers[0]);
        const result = await core.reparse(store, core.reparseJobs(run, await store.records(run.id)), { budgetUsd: 1 });
        const { extractions } = await store.records(run.id);
        if (!extractions.length) throw new Error("the reading failed");
        const { call: _call, checkCall: _check, costUsd: _cost, job: _job, ...reading } = extractions.at(-1);
        add(target, values.kit ? { id: answer.id, reading: core.READING, counted: counted(checkOf(answer, extractions)) } : { id: answer.id, ...reading });
        return result.spentUsd;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  else console.log("Nothing has been spent. To start: --yes");
} else {
  const readings = new Map(lines("readings.jsonl").map((item) => [item.id, item]));
  const before = new Map(lines("before.jsonl").map((item) => [item.id, item]));
  const labels = fs.existsSync(file("labels.json")) ? json("labels.json") : {};
  const labelled = answers.filter((answer) => labels[answer.id]).map((answer) => ({ ...answer, named: labels[answer.id] }));
  const scores = {};
  const show = (name, set, namedOf) => {
    const result = score(set, namedOf);
    scores[name.trim()] = { answers: set.length, ...result };
    if (values.json) return result.errors;
    console.log(`${name}: ${set.length} answers, precision ${(result.precision * 100).toFixed(1)}%, recall ${(result.recall * 100).toFixed(1)}% (${result.right} right, ${result.wrong} wrongly counted, ${result.missed} missed)`);
    return result.errors;
  };
  if (!labelled.length && !values.json) console.log("No labelled answers on file yet.");
  const both = labelled.filter((answer) => readings.has(answer.id));
  if (both.some((answer) => before.has(answer.id))) show("Before", both.filter((answer) => before.has(answer.id)), (answer) => before.get(answer.id).counted);
  const errors = both.length ? show(`Reading ${core.READING}`, both, (answer) => counted(checkOf(answer, [{ call: "read", costUsd: 0, ...readings.get(answer.id) }]))) : [];
  for (const language of new Set(both.map((answer) => answer.language))) show(`  ${language}`, both.filter((answer) => answer.language === language), (answer) => counted(checkOf(answer, [{ call: "read", costUsd: 0, ...readings.get(answer.id) }])));
  if (values.json) console.log(JSON.stringify(scores));
  else for (const line of errors) console.log(`  ${line}`);
}
