import fs from "node:fs";
import path from "node:path";
import {
  appendLog,
  buildProof,
  detectColors,
  makeImages,
  fetchPage,
  latestAudit,
  fixWatches,
  makeFix,
  pageSuggester,
  fixesMatching,
  setFixStatus,
  syncFixes,
  findTopics,
  loadTopics,
  makePlan,
  seedProposer,
  topicPicker,
  topicsModelWorstCase,
  topicsQuote,
  cleanTerms,
  crawlerReport,
  fetchKeywords,
  FILES,
  KeywordError,
  KEYWORDS_DIR,
  loadKeywords,
  loadWorkspace,
  MAX_TERMS,
  monthSpending,
  quoteKeywords,
  saveCrawlerReport,
  saveKeywords,
  saveProof,
  useEnvFile,
  type KeywordRecord,
} from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

const usd = (value: number) => `$${value < 0.1 ? value.toFixed(3) : value.toFixed(2)}`;
const shown = (target: string) => {
  const relative = path.relative(process.cwd(), target);
  return relative.startsWith("..") ? target : relative || ".";
};

function printKeywords(records: KeywordRecord[]) {
  const width = Math.max(4, ...records.map((record) => record.keyword.length));
  console.log(`${"Term".padEnd(width)}  Searches/month  Difficulty  Cost per click`);
  for (const record of records) {
    console.log(
      `${record.keyword.padEnd(width)}  ${String(record.volume ?? "–").padStart(14)}  ${String(record.difficulty ?? "–").padStart(10)}  ${(record.cpc === null ? "–" : `$${record.cpc.toFixed(2)}`).padStart(14)}`,
    );
  }
}

/** `answerkit keywords`: monthly searches, difficulty and live results for search terms, from DataForSEO. */
export async function keywords(terms: string[], options: { dir?: string; serp?: boolean; yes?: boolean; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  useEnvFile(path.join(workspace, FILES.env));
  const loaded = loadWorkspace(workspace);

  if (!terms.length) {
    const stored = loadKeywords(workspace);
    if (options.json) console.log(JSON.stringify(stored, null, 2));
    else if (!stored.length) console.log("No keyword data yet. Quote some terms first: npx answerkit keywords \"<term>\" \"<term>\"");
    else {
      printKeywords(stored);
      console.log(style.dim(`All of it, with live results: ${shown(path.join(workspace, KEYWORDS_DIR, "keywords.md"))}`));
    }
    return 0;
  }

  const { ok, refused } = cleanTerms(terms);
  if (refused.length) console.log(style.dim(`Left out (Google takes at most 80 characters and 10 words, without symbols): ${refused.join("; ")}`));
  if (!ok.length) throw new CliError("No terms left to look up.", 2);
  if (ok.length > MAX_TERMS) throw new CliError(`At most ${MAX_TERMS} terms at a time.`, 2);
  const location = loaded.settings.keywords.location;
  const language = loaded.settings.keywords.language ?? loaded.profile.languages[0]?.split("-")[0] ?? "en";
  const quote = quoteKeywords(ok.length, Boolean(options.serp));
  const login = process.env.DATAFORSEO_LOGIN;
  const password = process.env.DATAFORSEO_PASSWORD;

  if (!options.yes) {
    if (options.json) {
      console.log(JSON.stringify({ terms: ok, location, language, quoteUsd: quote, ready: Boolean(login && password) }, null, 2));
      return 0;
    }
    console.log(`Keyword data for ${ok.length} term${ok.length === 1 ? "" : "s"} (${location}, ${language}): about ${usd(quote.total)}`);
    console.log(`  search volume ${usd(quote.volume)}, difficulty ${usd(quote.difficulty)}${options.serp ? `, top ten results ${usd(quote.serp)}` : ""} (DataForSEO list prices)`);
    if (!login || !password) {
      console.log(style.bold("Needs a DataForSEO account: put DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD (from app.dataforseo.com > API Access) in .env yourself."));
      return 1;
    }
    console.log(style.bold(`Nothing spent yet. To fetch it: npx answerkit keywords ${ok.map((term) => `"${term}"`).join(" ")}${options.serp ? " --serp" : ""} --yes`));
    return 0;
  }

  if (!login || !password) throw new CliError("Keyword data needs DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in the workspace's .env. Add them yourself; never paste them into a chat.");
  const month = await monthSpending(workspace);
  const { perRunUsd, perMonthUsd } = loaded.settings.caps;
  if (quote.total > perRunUsd) throw new CliError(`That could cost ${usd(quote.total)}, over the ${usd(perRunUsd)} per-run cap in answerkit.yaml. Look up fewer terms, or leave out --serp.`);
  if (month.total + quote.total > perMonthUsd) throw new CliError(`That could take this month's spending to ${usd(month.total + quote.total)}, over the ${usd(perMonthUsd)} monthly cap in answerkit.yaml.`);

  let result;
  try {
    result = await fetchKeywords({ terms: ok, location, language, serp: Boolean(options.serp), login, password });
  } catch (error) {
    if (error instanceof KeywordError) throw new CliError(error.message);
    throw error;
  }
  saveKeywords(workspace, result.records);
  appendLog(workspace, { command: "keywords", terms: ok.length, serp: Boolean(options.serp), location, language, spentUsd: Number(result.costUsd.toFixed(6)) });
  if (options.json) console.log(JSON.stringify({ records: result.records, spentUsd: result.costUsd }, null, 2));
  else {
    printKeywords(result.records);
    console.log(`Spent ${usd(result.costUsd)} (as DataForSEO reported). Saved to ${shown(path.join(workspace, KEYWORDS_DIR, "keywords.md"))}; research packs on these topics show it.`);
  }
  return 0;
}

/** `answerkit crawlers`: which search and AI crawlers fetched which pages, from access logs. */
export async function crawlers(files: string[], options: { dir?: string; offline?: boolean; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  if (!files.length) throw new CliError("Give the access log files: npx answerkit crawlers <access.log> [<access.log.1.gz> ...]", 2);
  for (const file of files) if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new CliError(`There's no file ${file}.`, 2);
  const report = await crawlerReport(workspace, files.map((file) => path.resolve(file)), { offline: options.offline });
  const saved = saveCrawlerReport(workspace, report);
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }
  console.log(`${report.lines} lines read (${report.understood} understood), ${report.from?.slice(0, 10) ?? "?"} to ${report.to?.slice(0, 10) ?? "?"}; ${report.crawlerRequests} from search and AI crawlers.`);
  if (report.lines && report.understood < report.lines * 0.5) console.log(style.bold("Most lines weren't understood. This reads Apache and nginx combined logs, W3C logs (IIS, CloudFront) and JSON lines (Cloudflare, Vercel)."));
  for (const row of report.crawlers) {
    const checks = [row.verified ? `${row.verified} verified` : "", row.notFromItsAddresses ? style.bold(`${row.notFromItsAddresses} not from its addresses`) : "", row.byNameOnly ? `${row.byNameOnly} by name only` : ""].filter(Boolean).join(", ");
    const errors = row.status.clientError + row.status.serverError;
    console.log(`  ${row.token.padEnd(20)} ${String(row.requests).padStart(6)} requests (${checks})${errors ? style.bold(`, ${errors} errors`) : ""}`);
  }
  if (options.offline) console.log(style.dim("Offline: no published address lists fetched, so crawlers are counted by name only (unless a copy was kept)."));
  console.log(`Report: ${shown(saved.markdown)}`);
  return 0;
}

/** `answerkit proof`: what changed since the baseline, and what didn't work, for a case study. */
export async function proof(options: { dir?: string; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const result = await buildProof(workspace);
  const saved = saveProof(workspace, result);
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  const pct = (value: { named: number; answers: number }) => `${value.named} of ${value.answers}`;
  if (!result.baseline) console.log("No counted check yet, so no baseline. Start with: npx answerkit check");
  else if (!result.latest || !result.overall) console.log(`Baseline ${result.baseline.id}: named in ${pct(result.baseline.overall)} answers. No later check to compare yet.`);
  else {
    const change = `${result.overall.change >= 0 ? "+" : "−"}${Math.abs(result.overall.change).toFixed(0)} points`;
    console.log(`Named in ${pct(result.baseline.overall)} answers at the baseline (${result.baseline.date}), ${pct(result.latest.overall)} now (${result.latest.date}): ${change}, ${result.overall.clear ? style.highlight("a clear change") : "within the usual variation"}.`);
  }
  for (const piece of result.published) console.log(`  ${piece.title}: ${piece.verdict}`);
  if (result.audit) {
    console.log(
      result.audit.first.date === result.audit.latest.date
        ? `Readiness ${result.audit.first.score}/100 (one audit so far, ${result.audit.first.date}).`
        : `Readiness ${result.audit.first.score} → ${result.audit.latest.score}/100; ${result.audit.fixed.length} audit finding(s) fixed, ${result.audit.stillOpen.length} still open.`,
    );
  }
  console.log(`Spent $${result.spentUsd.total.toFixed(2)} in all.`);
  if (result.didntWork.length) {
    console.log(style.bold("What didn't work:"));
    for (const line of result.didntWork) console.log(`  - ${line}`);
  }
  console.log(`Written to ${shown(saved.markdown)}`);
  return 0;
}

/** `answerkit topics`: finds topics that keep the content plan supplied, from Google's suggestions, Search Console and the checks. */
export async function topics(options: { dir?: string; seeds?: string; count?: string; yes?: boolean; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  useEnvFile(path.join(workspace, FILES.env));
  const loaded = loadWorkspace(workspace);
  const stored = loadTopics(workspace);
  const seeds = options.seeds ? options.seeds.split(",").map((seed) => seed.trim().toLowerCase()).filter(Boolean) : undefined;
  const wanted = options.count ? Number(options.count) : Math.max(1, loaded.settings.content.perWeek * 2);
  if (!Number.isInteger(wanted) || wanted < 1 || wanted > 50) throw new CliError("--count should be a number from 1 to 50.", 2);
  const model = loaded.settings.schedule.writerModel;
  const pick = model === "none" ? null : topicPicker(model);
  const propose = model === "none" ? null : seedProposer(model);
  const login = process.env.DATAFORSEO_LOGIN;
  const password = process.env.DATAFORSEO_PASSWORD;
  const dataforseo = login && password ? { login, password } : null;
  const quote = topicsQuote(wanted, { model: pick ? model : null, dataforseo: Boolean(dataforseo) });

  if (!options.yes) {
    if (options.json) {
      console.log(JSON.stringify({ seeds: seeds ?? stored.seeds, topics: stored.topics, quoteUsd: quote, wanted, picker: pick ? "model" : "rules", dataforseo: Boolean(dataforseo) }, null, 2));
      return 0;
    }
    if (stored.topics.length) {
      console.log(`${stored.topics.length} topic${stored.topics.length === 1 ? "" : "s"} found so far (seeds: ${stored.seeds.join(", ") || "none"}):`);
      for (const topic of stored.topics.slice(-15)) console.log(`  ${topic.keyword} · ${topic.evidence}${topic.own ? ` · a refresh of ${topic.own.url}` : ""}`);
    }
    const sources = ["Google's suggestions", ...(loaded.settings.searchConsole ? ["Search Console"] : []), "the competitors AI recommends"];
    console.log(`Finding ${wanted} more from ${sources.slice(0, -1).join(", ")} and ${sources[sources.length - 1]} (free), seeds ${seeds?.length ? "as given" : stored.seeds.length ? "kept from before" : pick ? "proposed from the profile" : "taken from the buyer questions"}.`);
    console.log(
      pick
        ? `${model} picks what your buyers would search: at most $${topicsModelWorstCase(model).toFixed(3)}.`
        : style.dim("No writing key in .env, so simple rules pick: free. With OPENAI_API_KEY or OPENROUTER_API_KEY, the writing model picks (pennies)."),
    );
    if (dataforseo) console.log(`DataForSEO adds search volumes, difficulty and today's top results: about $${(quote - (pick ? topicsModelWorstCase(model) : 0)).toFixed(3)}.`);
    console.log(style.bold(`${quote ? `At most $${quote.toFixed(3)} in all; nothing spent yet` : "Costs nothing"}. To go ahead: npx answerkit topics${options.seeds ? ` --seeds "${options.seeds}"` : ""}${options.count ? ` --count ${options.count}` : ""} --yes`));
    return 0;
  }

  if (quote > 0) {
    const month = await monthSpending(workspace);
    const { perRunUsd, perMonthUsd } = loaded.settings.caps;
    if (quote > perRunUsd) throw new CliError(`That could cost $${quote.toFixed(2)}, over the $${perRunUsd.toFixed(2)} per-run cap. Ask for fewer topics with --count.`);
    if (month.total + quote > perMonthUsd) throw new CliError(`That could take this month's spending to $${(month.total + quote).toFixed(2)}, over the $${perMonthUsd.toFixed(2)} monthly cap.`);
  }
  let found;
  try {
    found = await findTopics(workspace, { seeds, wanted, propose, pick, dataforseo });
  } catch (error) {
    if (error instanceof KeywordError || /^No seed terms/.test((error as Error).message)) throw new CliError((error as Error).message);
    throw error;
  }
  const made = await makePlan(workspace);
  if (options.json) {
    console.log(JSON.stringify({ ...found, planAdded: made.added.map((piece) => piece.id) }, null, 2));
    return 0;
  }
  console.log(`Seeds (${found.seedsFrom}): ${found.seeds.join(", ")}`);
  console.log(
    `${found.found.candidates} candidate topics: ${found.found.suggestions} Google suggestion${found.found.suggestions === 1 ? "" : "s"}, ${found.found.searchConsole} search${found.found.searchConsole === 1 ? "" : "es"} from Search Console, ${found.found.competitors} competitor comparison${found.found.competitors === 1 ? "" : "s"}.`,
  );
  if (found.suggestionsBlocked) console.log(style.dim("Google's suggestions stopped answering partway; the rest of the round went without them (they're kept for a week, so the next round picks up)."));
  console.log(
    `${found.added.length} new topic${found.added.length === 1 ? "" : "s"}, picked by ${found.pickedBy === "model" ? model : "simple rules"}; ${found.rejected.length} left out as repeats of what's planned or published${dataforseo ? ", or outside the volume and difficulty limits" : ""}.`,
  );
  for (const topic of found.added) console.log(`  ${topic.keyword} · ${topic.evidence}${topic.own ? ` · a refresh of ${topic.own.url}` : ""}`);
  if (found.dataforseoProblem) console.log(style.dim(`DataForSEO: ${found.dataforseoProblem} The topics were found without its numbers.`));
  console.log(`The plan now has ${made.added.length} more piece${made.added.length === 1 ? "" : "s"}. Spent $${found.spentUsd.toFixed(3)}.`);
  return 0;
}

/** `answerkit images <piece>`: draws a piece's cover and charts in the site's colours. */
export async function images(id: string | undefined, options: { dir?: string }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  if (!id) throw new CliError("Name the piece: npx answerkit images <piece>", 2);
  const loaded = loadWorkspace(workspace);
  if (!fs.existsSync(path.join(workspace, "content", id, "draft.md"))) throw new CliError(`There's no draft for ${id} yet.`, 2);
  const settings = loaded.settings.images;
  const colors = settings.colors.length ? settings.colors : loaded.profile.site ? await detectColors(workspace, loaded.profile.site, fetchPage) : [];
  const made = makeImages(workspace, id, { brand: loaded.profile.name || "", colors, covers: settings.covers === "svg", charts: settings.charts });
  if (!made.images.length) console.log("Nothing to draw: covers are off and the draft has no table of numbers.");
  for (const image of made.images) console.log(`  ${image.kind.padEnd(5)} ${shown(path.join(made.dir, image.file))}  alt: ${image.alt.length > 90 ? `${image.alt.slice(0, 89)}…` : image.alt}`);
  console.log(style.dim(`Colours: ${colors.join(", ") || "the defaults"}${settings.colors.length ? " (from answerkit.yaml)" : " (from the site; set images: colors in answerkit.yaml to choose)"}. They go with the draft when it's sent: PNG copies are made then, never stored here.`));
  return 0;
}

/** The one fix an id (or its first letters) names, or why there isn't one: from the list brought up to date with the latest audit. */
function namedFix(workspace: string, typed: string) {
  if (latestAudit(workspace)) syncFixes(workspace);
  const matches = fixesMatching(workspace, typed);
  if (!matches.length) throw new CliError(`There's no fix called ${typed}. See them with: npx answerkit fixes --json`, 2);
  if (matches.length > 1) throw new CliError(`${matches.length} fixes start with ${typed}: ${matches.slice(0, 5).map((item) => item.id).join(", ")}${matches.length > 5 ? ", …" : ""}. Give more of the id.`, 2);
  return matches[0];
}

/** `answerkit fixes`: the fix-a-day queue from the latest audit. */
export async function fixes(options: { dir?: string; next?: boolean; make?: string; push?: boolean; done?: string; dismiss?: string; open?: string; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  useEnvFile(path.join(workspace, FILES.env));
  const loaded = loadWorkspace(workspace);
  const typed = options.done ?? options.dismiss ?? options.open;
  if (typed !== undefined) {
    const status = options.done !== undefined ? "done" : options.dismiss !== undefined ? "dismissed" : "open";
    const record = setFixStatus(workspace, namedFix(workspace, typed).id, status)!;
    const words = status === "done" ? "done (the next audit confirms it, or opens it again)" : status === "dismissed" ? "dismissed" : "open again";
    console.log(`${record.title}${record.url ? ` (${record.url})` : ""}: ${words}.`);
    return 0;
  }
  if (!latestAudit(workspace)) throw new CliError("There's no audit yet. Start with: npx answerkit audit", 1);
  if (options.next || options.make !== undefined) {
    const model = loaded.settings.schedule.writerModel;
    const id = options.make !== undefined ? namedFix(workspace, options.make).id : undefined;
    const made = await makeFix(workspace, { id, fetcher: fetchPage, suggest: model === "none" ? null : pageSuggester(model), push: options.push });
    if (!made) {
      console.log(id ? `${id} isn't on the fix list from the latest audit any more.` : "Nothing left to fix from the latest audit.");
      return 0;
    }
    if (options.json) console.log(JSON.stringify(made.record, null, 2));
    else {
      console.log(`${style.highlight(id ? "Made" : "Today's fix")}: ${made.record.title}${made.record.url ? ` (${made.record.url})` : ""}`);
      console.log(`  ${made.record.delivery?.kind === "pull request" ? `Draft pull request: ${made.record.delivery.pullRequest ?? made.record.delivery.branch}` : "Plain steps"}; written to ${shown(made.file)}${made.costUsd ? ` ($${made.costUsd.toFixed(4)})` : ""}`);
    }
    return 0;
  }
  const { data, done } = syncFixes(workspace);
  if (options.json) {
    console.log(JSON.stringify(data, null, 2));
    return 0;
  }
  const count = (status: string) => data.fixes.filter((item) => item.status === status).length;
  console.log(`From the audit of ${(data.audit ?? "").slice(0, 10)}: ${count("open")} to do, ${count("sent")} sent, ${count("done")} done${done ? ` (${done} just now, since the latest audit no longer finds them)` : ""}, ${count("dismissed")} dismissed.`);
  for (const item of data.fixes.filter((record) => record.status === "open").slice(0, 10)) console.log(`  ${item.severity.padEnd(8)} ${item.title}${item.url ? ` ${item.url}` : ""}`);
  for (const item of data.fixes.filter((record) => record.status === "sent")) console.log(style.dim(`  sent ${item.sentAt}: ${item.title}${item.url ? ` ${item.url}` : ""} → ${item.delivery?.pullRequest ?? item.delivery?.file}`));
  const watches = fixWatches(workspace);
  const watching = watches.filter((watch) => watch.state === "watching").length;
  const read = watches.filter((watch) => watch.state === "done").length;
  if (watching || read) console.log(style.dim(`Done fixes followed in the search data for 28 days: ${watching} watching, ${read} with their numbers in npx answerkit proof.`));
  console.log(style.dim("Today's: npx answerkit fixes --next · by hand: --done <id> or --dismiss <id> (ids: --json)"));
  return 0;
}
