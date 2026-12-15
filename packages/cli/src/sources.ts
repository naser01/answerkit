import fs from "node:fs";
import path from "node:path";
import { isMap, isSeq, parseDocument } from "yaml";
import {
  allowance,
  appendLog,
  brandsFromWorkspace,
  CHECK_FILES,
  extractionUsd,
  extractRoute,
  FileCheckStore,
  FILES,
  loadWorkspace,
  loggedSpend,
  monthStart,
  nameKey,
  PAGE_KIND_LABELS,
  parseCompetitors,
  parseProfile,
  quoteReparse,
  readCheckPages,
  rejectAlias,
  rejectCompetitor,
  rejectStatement,
  reparse,
  reparseJobs,
  setKind,
  SITE_KIND_LABELS,
  kindReader,
  STATEMENTS_TEMPLATE,
  parseStatements,
  type CheckRecords,
  type ProposedStatement,
  type ReparseJob,
  useEnvFile,
} from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";
import { pickCheck, viewOf } from "./tracking.ts";

/* ---------------------------------------------------------------
   Tracking's sources and proposals:
   - gaps         read the pages answers cite most, and show where
                  competitors are named and you aren't (free)
   - kind         correct the kind of a site or a page
   - competitors  brands the answers recommend that you don't track,
                  and spellings that look like yours: add or turn down
   - statements   wrong statements proposed by rules: confirm or turn down
   - reparse      read stored answers again with this kit's reading
                  (the reading call only; quoted first)
   --------------------------------------------------------------- */

const usd = (value: number) => `$${value < 0.1 ? value.toFixed(3) : value.toFixed(2)}`;
const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;

export type GapsOptions = { dir?: string; pages?: string; json?: boolean };

export async function gaps(id: string | undefined, options: GapsOptions, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const store = new FileCheckStore(workspace);
  const checkId = await pickCheck(store, id);
  const run = await store.loadCheck(checkId);
  if (!run) throw new CliError("That check couldn't be read.");
  const limit = options.pages === undefined ? 50 : Number(options.pages);
  if (!Number.isInteger(limit) || limit < 0 || limit > 50) throw new CliError("--pages should be a whole number from 0 to 50.", 2);
  const ownDomains = run.brands.find((brand) => brand.role === "self")?.domains ?? [];
  if (!options.json) console.log(`Reading the pages check ${checkId}'s answers cite most (at most ${limit} new ones; kept a month in sources/cited/)…`);
  const result = await readCheckPages(workspace, { records: await store.records(checkId), ownDomains }, { limit, log: options.json ? undefined : (line) => console.log(style.dim(`  ${line}`)) });
  appendLog(workspace, { command: "gaps", check: checkId, read: result.read, refused: result.refused, failed: result.failed, kept: result.kept });
  const view = await viewOf(store, checkId);
  const d = view?.dashboard;
  if (options.json) {
    console.log(JSON.stringify({ check: checkId, read: result.read, refused: result.refused, failed: result.failed, kept: result.kept, skipped: result.skipped, gaps: d?.sources.gaps ?? [] }, null, 2));
    return 0;
  }
  console.log(`${plural(result.read, "page")} read, ${result.refused} refused, ${result.failed} failed; ${plural(result.kept, "page")} kept from earlier${result.skipped ? `; ${result.skipped} more left for next time` : ""}.`);
  if (!d?.sources.gaps.length) {
    console.log("No page read names a competitor without naming you.");
    return 0;
  }
  console.log(style.bold("Where competitors are named and you aren't, by gap score:"));
  for (const gap of d.sources.gaps.slice(0, 10)) {
    console.log(`  ${String(gap.score).padStart(3)}  ${gap.url}`);
    console.log(style.dim(`       ${PAGE_KIND_LABELS[gap.kind]} on ${SITE_KIND_LABELS[gap.site].toLowerCase()}; cited in ${plural(gap.answers, "answer")}; names ${gap.names.join(", ")}, not you. Move: ${gap.move}.`));
  }
  console.log(`The report shows them all: npx answerkit report. A kind that's wrong: npx answerkit kind <address> <kind>.`);
  return 0;
}

export async function kind(address: string | undefined, value: string | undefined, options: { dir?: string }) {
  const workspace = workspaceFrom(options.dir);
  if (!address) throw new CliError("Say which site or page: npx answerkit kind <domain or address> [kind].", 2);
  if (!value) {
    const loaded = loadWorkspace(workspace);
    const competitors = loaded.competitors.map((brand) => ({ name: brand.name, aliases: brand.aliases, domains: brand.domains }));
    const reader = kindReader({ own: loaded.profile.domains, competitors, companies: [] });
    const url = address.includes("://") ? address : `https://${address}`;
    console.log(`${address}: ${SITE_KIND_LABELS[reader.site(url)]}${new URL(url).pathname.replace(/\/+$/, "") ? `; the page: ${PAGE_KIND_LABELS[reader.page(url, null)]}` : ""}.`);
    console.log("To correct it: npx answerkit kind <address> <kind>. Sites: yours, competitor, reviews, forums, news, reference, social, edu, company, other. Pages: home, product, pricing, comparison, best-of, alternatives, review, discussion, how-to, article, documentation.");
    return 0;
  }
  let set;
  try {
    set = setKind(workspace, address, value);
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : String(error), 2);
  }
  appendLog(workspace, { command: "kind", address: set.key, kind: set.kind });
  console.log(`Kept in tracking.yaml: ${set.key} is ${set.part === "sites" ? SITE_KIND_LABELS[set.kind as keyof typeof SITE_KIND_LABELS] : PAGE_KIND_LABELS[set.kind as keyof typeof PAGE_KIND_LABELS]}. The next report uses it.`);
  return 0;
}

/** Adds an item to a workspace list file's list, keeping the owner's comments; checked with the file's parser first. */
export function addToYamlList(file: string, key: string, item: Record<string, unknown>, check: (text: string) => { issues: { level: string; message: string }[] }) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : `${key}: []\n`;
  const doc = parseDocument(text);
  if (doc.errors.length) throw new CliError(`${path.basename(file)} isn't valid YAML; fix it first.`);
  const list = doc.get(key);
  if (isSeq(list)) {
    if (list.flow) list.flow = false;
    list.add(doc.createNode(item));
  } else doc.set(key, doc.createNode([item]));
  const out = doc.toString({ lineWidth: 0 });
  const problem = check(out).issues.find((issue) => issue.level === "problem");
  if (problem) throw new CliError(`${path.basename(file)} would have a problem: ${problem.message}`);
  fs.writeFileSync(file, out);
}

/** Adds an alias to a brand: yours in profile.yaml, a competitor's in competitors.yaml. */
function addAlias(workspace: string, brand: string, alias: string, self: boolean) {
  const file = path.join(workspace, self ? FILES.profile : FILES.competitors);
  const doc = parseDocument(fs.readFileSync(file, "utf8"));
  if (doc.errors.length) throw new CliError(`${path.basename(file)} isn't valid YAML; fix it first.`);
  let target: unknown = doc.contents;
  if (!self) {
    const list = doc.get("competitors");
    target = isSeq(list) ? list.items.find((item) => isMap(item) && nameKey(String(item.get("name") ?? "")) === nameKey(brand)) : undefined;
    if (!target) throw new CliError(`${brand} isn't written as "- name: ${brand}" in competitors.yaml; add the alias there by hand.`);
  }
  if (!isMap(target)) throw new CliError(`${path.basename(file)} isn't laid out as expected; add the alias there by hand.`);
  const aliases = target.get("aliases");
  if (isSeq(aliases)) aliases.add(alias);
  else target.set("aliases", doc.createNode([alias]));
  const out = doc.toString({ lineWidth: 0 });
  const problem = (self ? parseProfile(out) : parseCompetitors(out)).issues.find((issue) => issue.level === "problem");
  if (problem) throw new CliError(`${path.basename(file)} would have a problem: ${problem.message}`);
  fs.writeFileSync(file, out);
}

export type CompetitorsOptions = { dir?: string; add?: string; reject?: string; alias?: string; json?: boolean };

export async function competitors(options: CompetitorsOptions, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const store = new FileCheckStore(workspace);
  const view = await viewOf(store, await pickCheck(store, undefined));
  const d = view?.dashboard;
  if (!d) throw new CliError("The latest check couldn't be read.");

  if (options.reject) {
    const [a, b] = options.reject.split("=").map((part) => part.trim());
    const added = b ? rejectAlias(workspace, a, b) : rejectCompetitor(workspace, a);
    appendLog(workspace, { command: "competitors", reject: options.reject });
    console.log(added ? `Kept in tracking.yaml: ${b ? `"${a}" and "${b}" aren't one brand` : `${a} isn't a competitor`}. It won't be proposed again.` : "That was already turned down.");
    return 0;
  }
  if (options.add) {
    const proposal = d.untracked.find((item) => nameKey(item.name) === nameKey(options.add!));
    const loaded = loadWorkspace(workspace);
    if (loaded.competitors.some((brand) => [brand.name, ...brand.aliases].some((name) => nameKey(name) === nameKey(options.add!)))) throw new CliError(`${options.add} is already in competitors.yaml.`);
    const item = { name: proposal?.name ?? options.add.trim(), ...(proposal?.aliases?.length ? { aliases: proposal.aliases } : {}), source: "proposed by tracking" };
    addToYamlList(path.join(workspace, FILES.competitors), "competitors", item, parseCompetitors);
    appendLog(workspace, { command: "competitors", add: item.name });
    console.log(`Added ${item.name} to competitors.yaml. Add its domains there, so its site is told apart. The next check tracks it; the next report counts it in past answers too.`);
    return 0;
  }
  if (options.alias) {
    const proposal = d.aliases.find((item) => nameKey(item.alias) === nameKey(options.alias!));
    if (!proposal) throw new CliError(`"${options.alias}" isn't among the spellings proposed. See them: npx answerkit competitors`, 2);
    const self = nameKey(proposal.brand) === nameKey(d.brand.name);
    addAlias(workspace, proposal.brand, proposal.alias, self);
    appendLog(workspace, { command: "competitors", alias: proposal.alias, brand: proposal.brand });
    console.log(`Added "${proposal.alias}" to ${proposal.brand}'s aliases in ${self ? FILES.profile : FILES.competitors}.`);
    return 0;
  }

  if (options.json) {
    console.log(JSON.stringify({ check: d.check.id, untracked: d.untracked, aliases: d.aliases }, null, 2));
    return 0;
  }
  if (!d.untracked.length && !d.aliases.length) {
    console.log(`Nothing to propose: no brand outside competitors.yaml was recommended in two answers or more over the ${d.period.days} days to ${d.period.end}.`);
    return 0;
  }
  if (d.untracked.length) {
    console.log(style.bold(`Recommended in two answers or more, not tracked (${d.period.days} days to ${d.period.end}):`));
    for (const item of d.untracked) console.log(`  ${item.name.padEnd(28)} recommended in ${item.recommended}, named in ${item.named}, ${plural(item.questions, "question")}${item.aliases?.length ? style.dim(` (also ${item.aliases.join(", ")})`) : ""}`);
    console.log(`Track one: npx answerkit competitors --add "Name". Not a competitor: npx answerkit competitors --reject "Name" (remembered).`);
  }
  if (d.aliases.length) {
    console.log(style.bold("Spellings that look like a tracked brand:"));
    for (const item of d.aliases) console.log(`  "${item.alias}" for ${item.brand} (${plural(item.answers, "answer")})`);
    console.log(`Add one: npx answerkit competitors --alias "Spelling". Not the same: npx answerkit competitors --reject "Spelling = Brand".`);
  }
  return 0;
}

export type StatementsOptions = { dir?: string; add?: string; reject?: string; json?: boolean };

export async function statements(id: string | undefined, options: StatementsOptions, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const store = new FileCheckStore(workspace);
  const checkId = await pickCheck(store, id);
  const view = await viewOf(store, checkId);
  const d = view?.dashboard;
  if (!d) throw new CliError("That check couldn't be read.");
  const proposed = d.proposed ?? [];
  const pick = (value: string) => {
    const index = Number(value);
    if (!Number.isInteger(index) || index < 1 || index > proposed.length) throw new CliError(`Give the proposal's number, 1 to ${proposed.length}. See them: npx answerkit statements`, 2);
    return proposed[index - 1];
  };

  if (options.reject) {
    const item = pick(options.reject);
    rejectStatement(workspace, item.says);
    appendLog(workspace, { command: "statements", reject: item.says });
    console.log(`Kept in tracking.yaml: “${item.says}” isn't wrong. It won't be proposed again.`);
    return 0;
  }
  if (options.add) {
    const item = pick(options.add);
    const file = store.file(item.check, CHECK_FILES.statements);
    if (!fs.existsSync(file)) fs.writeFileSync(file, STATEMENTS_TEMPLATE);
    const records = await store.records(item.check);
    addToYamlList(file, "statements", { answer: item.answer, says: item.says, fact: item.fact ?? item.why, kind: item.kind }, (text) => parseStatements(text, records as CheckRecords, (questionId) => questionId));
    appendLog(workspace, { command: "statements", add: item.says, check: item.check });
    console.log(`Confirmed in checks/${item.check}/statements.yaml. ${item.fact ? "" : "Write the right fact on its `fact:` line. "}The report shows it under "Wrong statements".`);
    return 0;
  }

  if (options.json) {
    console.log(JSON.stringify({ check: d.check.id, proposed }, null, 2));
    return 0;
  }
  if (d.proposed === null) {
    console.log(d.reading.toned ? "No proposals: facts.md has no facts to compare with yet." : "No answer in the period was read for the points made about you. Read them: npx answerkit reparse");
    return 0;
  }
  if (!proposed.length) {
    console.log(`Nothing proposed: every price, number and product name said about you in the ${d.period.days} days to ${d.period.end} is in facts.md.`);
    return 0;
  }
  console.log(style.bold("Said about you, and not as facts.md has it (a rule found these; confirm or turn each down):"));
  proposed.forEach((item: ProposedStatement, index) => {
    console.log(`  ${index + 1}. “${item.says}”`);
    console.log(style.dim(`     ${item.assistant}, ${item.day}, asked “${item.question}”. ${item.why}.${item.source ? ` Probably from ${item.source}.` : ""}`));
  });
  console.log("Confirm one: npx answerkit statements --add <n>. Not wrong: npx answerkit statements --reject <n> (remembered).");
  return 0;
}

export type ReparseOptions = { dir?: string; all?: boolean; yes?: boolean; json?: boolean };

export async function reparseCommand(ids: string[], options: ReparseOptions, style: Style) {
  const workspace = workspaceFrom(options.dir);
  useEnvFile(path.join(workspace, FILES.env));
  const store = new FileCheckStore(workspace);
  const loaded = loadWorkspace(workspace);
  const every = await store.listChecks();
  const chosen = ids.length ? ids : every;
  for (const id of chosen) if (!every.includes(id)) throw new CliError(`There's no check called ${id}. Checks: ${every.join(", ") || "none yet"}.`, 2);
  const jobs: ReparseJob[] = [];
  const all: CheckRecords[] = [];
  let model: string | undefined;
  for (const id of every) {
    const records = await store.records(id);
    all.push(records);
    if (!chosen.includes(id)) continue;
    const run = await store.loadCheck(id);
    if (!run) continue;
    model ??= run.extractModel;
    jobs.push(...reparseJobs(run, records, { all: options.all }));
  }
  const quote = quoteReparse(jobs, model);
  const empty: CheckRecords = { calls: [], answers: [], extractions: [], failures: [], damaged: 0 };
  const budget = allowance({ caps: loaded.settings.caps, check: empty, all, otherMonthUsd: loggedSpend(workspace, monthStart(new Date())) });
  if (options.json && !options.yes) {
    console.log(JSON.stringify({ checks: chosen, quote, allowance: budget }, null, 2));
    return 0;
  }
  if (!jobs.length) {
    console.log(`Every answer in ${chosen.length === 1 ? `check ${chosen[0]}` : "these checks"} has this kit's reading already. Nothing to spend.`);
    return 0;
  }
  console.log(`Reading ${plural(quote.answers, "stored answer")} again (${plural(chosen.length, "check")}): the reading call only; nothing is asked again.`);
  console.log(`Cost: usually about ${usd(quote.typicalUsd)}; at most ${usd(quote.maxUsd)}. This month: ${usd(budget.month.spentUsd)} of ${usd(budget.month.capUsd)} spent; this can spend up to ${usd(budget.usd)}.`);
  if (!options.yes) {
    console.log("Nothing has been spent. To start: npx answerkit reparse --yes");
    return 0;
  }
  if (!extractRoute(model)) throw new CliError("Reading answers needs OPENAI_API_KEY or OPENROUTER_API_KEY in the workspace's .env file. Add one yourself; never paste keys into a chat.");
  if (quote.paid && budget.usd < extractionUsd(model ?? "", "worst")) throw new CliError(`This month's cap (per_month_usd) in answerkit.yaml is used up. Nothing was spent.`);
  const result = await reparse(store, jobs, { budgetUsd: budget.usd, brands: brandsFromWorkspace(loaded), log: options.json ? undefined : (line) => console.log(style.dim(`  ${line}`)) });
  appendLog(workspace, { command: "reparse", checks: chosen, read: result.read, failed: result.failed, spentUsd: Number(result.spentUsd.toFixed(4)) });
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  console.log(`${plural(result.read, "answer")} read again for ${usd(result.spentUsd)}${result.failed ? `; ${result.failed} failed (run it again to retry them)` : ""}${result.stopped === "budget" ? `; stopped at the cap with ${result.left} left` : ""}.`);
  console.log("See it: npx answerkit report");
  return result.failed && !result.read ? 1 : 0;
}
