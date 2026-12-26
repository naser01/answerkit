import fs from "node:fs";
import path from "node:path";
import { addFact, changeFact, FactError, FILES, parseFacts, removeFact, type Fact, type FactInput } from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

/* ---------------------------------------------------------------
   facts: the fact base, numbered, with where each fact came from;
   and a fact added, corrected or taken out without opening facts.md.
   Every page and draft is built from these, so each keeps its source.
   --------------------------------------------------------------- */

export type FactsOptions = {
  dir?: string;
  add?: string;
  section?: string;
  change?: string;
  remove?: string;
  text?: string;
  source?: string;
  unknown?: boolean;
  "to-confirm"?: boolean;
  json?: boolean;
};

const STATUS: Record<Fact["status"], string> = { sourced: "", unknown: "unknown", "to-confirm": "to confirm", unsourced: "no source", "never-claim": "" };

function where(options: FactsOptions): Pick<FactInput, "source" | "status"> | null {
  const given = [options.source !== undefined, Boolean(options.unknown), Boolean(options["to-confirm"])].filter(Boolean).length;
  if (given > 1) throw new CliError("Give one of --source, --unknown or --to-confirm.", 2);
  if (options.source !== undefined) return { source: options.source };
  if (options.unknown) return { source: null, status: "unknown" };
  if (options["to-confirm"]) return { source: null, status: "to-confirm" };
  return null;
}

function pick(facts: Fact[], value: string) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > facts.length) {
    throw new CliError(facts.length ? `There's no fact ${value}: they're numbered 1 to ${facts.length}. See them: npx answerkit facts` : "facts.md has no facts yet. Add one: npx answerkit facts --add \"...\" --section Prices --source \"...\"", 2);
  }
  return facts[n - 1];
}

function changing<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof FactError) throw new CliError(error.message, 2);
    throw error;
  }
}

export async function facts(options: FactsOptions, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const file = path.join(workspace, FILES.facts);
  if (!fs.existsSync(file)) throw new CliError("There's no facts.md. Make the workspace's files first: npx answerkit init", 1);
  const list = () => parseFacts(fs.readFileSync(file, "utf8"));
  const actions = [options.add !== undefined, options.change !== undefined, options.remove !== undefined].filter(Boolean).length;
  if (actions > 1) throw new CliError("Give one of --add, --change or --remove at a time.", 2);

  if (options.add !== undefined) {
    if (!options.section) throw new CliError(`Say which section it goes in, such as --section Prices (facts.md has ${[...new Set(list().value.map((fact) => fact.section).filter(Boolean))].join(", ") || "What we sell, Prices, Proof, From the owner and Never claim"}).`, 2);
    const fact = changing(() => addFact(workspace, options.section!, { text: options.add!, ...(where(options) ?? {}) }));
    console.log(`Added to ${fact.section} in facts.md (line ${fact.line}): ${fact.text}${fact.source ? style.dim(` [source: ${fact.source}]`) : ""}`);
    return 0;
  }
  if (options.change !== undefined) {
    const fact = pick(list().value, options.change);
    const given = where(options);
    if (options.text === undefined && !given) throw new CliError("Say what to change: --text, or where it came from (--source, --unknown or --to-confirm).", 2);
    const result = changing(() => changeFact(workspace, fact, { ...(options.text !== undefined ? { text: options.text } : {}), ...(given ?? {}) }));
    console.log(result.changed ? `Corrected in facts.md (line ${fact.line}): ${result.fact.text}${result.fact.source ? style.dim(` [source: ${result.fact.source}]`) : ""}` : "That fact already says so; nothing changed.");
    return 0;
  }
  if (options.remove !== undefined) {
    const fact = changing(() => removeFact(workspace, pick(list().value, options.remove!)));
    console.log(`Taken out of ${fact.section} in facts.md: ${fact.text}`);
    return 0;
  }

  const parsed = list();
  if (options.json) {
    console.log(JSON.stringify({ facts: parsed.value.map((fact, index) => ({ n: index + 1, ...fact })), issues: parsed.issues }, null, 2));
    return 0;
  }
  if (!parsed.value.length) {
    console.log('facts.md has no facts yet. Add one: npx answerkit facts --add "Prices start at $49 a month." --section Prices --source "https://example.com/pricing"');
    return 0;
  }
  let section: string | null = null;
  parsed.value.forEach((fact, index) => {
    if (fact.section !== section) {
      section = fact.section;
      console.log(style.bold(section || "(no section)"));
    }
    const note = fact.source ? `source: ${fact.source}` : STATUS[fact.status];
    console.log(`  ${String(index + 1).padStart(2)}. ${fact.text}${note ? style.dim(`  [${note}]`) : ""}`);
  });
  for (const issue of parsed.issues.filter((item) => item.level !== "todo")) console.log(style.dim(`${issue.message} ${issue.fix ?? ""}`.trim()));
  console.log(`Change one: npx answerkit facts --change <n> --text "..." (or --source "..."). Take one out: --remove <n>. Add: --add "..." --section <name> --source "...".`);
  return 0;
}
