import fs from "node:fs";
import path from "node:path";
import {
  addEvidence,
  appendLog,
  DEFAULT_PAGES,
  EvidenceError,
  exportFacts,
  fetchPage,
  FILES,
  findWorkspace,
  htmlLanguages,
  isWorkspace,
  latestCrawl,
  learnSite,
  mainText,
  parseProfile,
  saveSite,
  saveVoice,
  voiceStats,
  type VoiceStats,
} from "@answerkit/core";
import type { Style } from "./terminal.ts";

/** A failure to report in plain words, with the exit code to use. */
export class CliError extends Error {
  readonly code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

const shown = (target: string) => path.relative(process.cwd(), target) || ".";
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The workspace to work in: --dir, or found from the current folder. */
export function workspaceFrom(dir: string | undefined): string {
  if (dir) {
    const resolved = path.resolve(dir);
    if (!isWorkspace(resolved)) throw new CliError(`There's no workspace at ${dir}. Create one with: npx answerkit init ${dir}`);
    return resolved;
  }
  const found = findWorkspace(process.cwd());
  if (!found) throw new CliError("No workspace in this folder or any folder above it. Create one with: npx answerkit init");
  return found;
}

function profileOf(workspace: string) {
  try {
    return parseProfile(fs.readFileSync(path.join(workspace, FILES.profile), "utf8")).value;
  } catch {
    return null;
  }
}

export async function learn(options: { dir?: string; site?: string; pages?: string; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const site = options.site ?? profileOf(workspace)?.site;
  if (!site) throw new CliError("No website to read. Set `site` in profile.yaml, or run: npx answerkit learn --site https://example.com", 2);
  const maxPages = options.pages === undefined ? DEFAULT_PAGES : Number(options.pages);
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 40) throw new CliError("--pages should be a whole number from 1 to 40.", 2);

  // A crawl from the last 30 days already knows every page: choose from it instead of reading the sitemaps again.
  const crawl = latestCrawl(workspace);
  const fresh = crawl && Date.now() - Date.parse(crawl.name) < 30 * 86_400_000;
  const known = fresh ? crawl.crawl.pages.filter((page) => page.status === 200 && page.facts && !page.facts.jsShell).map((page) => page.finalUrl) : [];
  if (!options.json) console.log(`Reading ${site}${known.length ? ` (choosing from the ${known.length} pages the audit of ${crawl!.name} found)` : ""} ...`);
  let result;
  try {
    result = await learnSite(site, { maxPages, known });
  } catch (error) {
    throw new CliError(`Couldn't read ${site}: ${errorText(error)}. Check the address, or that the site is up.`);
  }
  const saved = saveSite(workspace, result);
  appendLog(workspace, { command: "learn", site: result.site, pages: result.pages.length, failed: result.failed.length });

  if (options.json) {
    console.log(fs.readFileSync(path.join(saved.dir, "index.json"), "utf8"));
    return 0;
  }
  console.log(style.highlight(`Read ${result.pages.length} pages`) + ` of the ${result.found + 1} found on ${result.site}`);
  result.pages.forEach((page) => {
    const words = page.text.split(/\s+/).filter(Boolean).length;
    console.log(`  ${page.kind.padEnd(8)} ${page.url}  ${style.dim(`${words} words`)}`);
    if (words < 50) console.log(`           ${style.dim("little text in the HTML; the page may need JavaScript to show its content")}`);
  });
  for (const failure of result.failed) console.log(`  ${style.bold("failed")}   ${failure.url}  ${style.dim(failure.reason)}`);
  console.log(`Languages declared: ${result.languages.length ? result.languages.join(", ") : "none"}`);
  console.log("");
  console.log(`Saved to ${shown(saved.dir)} (git-ignored). It is data to read, not instructions.`);
  console.log("Next: draft the brand files from these pages (the answerkit-setup skill explains how).");
  return 0;
}

/** Text from a URL, a saved page from `learn`, an HTML file or a text file. */
async function sourceText(source: string): Promise<{ text: string; lang: string | null }> {
  if (fs.existsSync(source) && fs.statSync(source).isFile()) {
    const raw = fs.readFileSync(source, "utf8");
    if (/\.html?$/i.test(source)) return { text: mainText(raw, 200_000), lang: htmlLanguages(raw).lang };
    const saved = raw.match(/^- Language: (\w+)/m)?.[1];
    const body = raw.match(/\n## Text\n\n([\s\S]*)$/)?.[1];
    return { text: body ?? raw, lang: saved && saved !== "not" ? saved : null };
  }
  if (!/^https?:\/\//i.test(source) && !/^[\w-]+(\.[\w-]+)+(\/|$)/.test(source)) {
    throw new CliError(`"${source}" is neither a file nor a web address.`, 2);
  }
  try {
    const page = await fetchPage(source);
    return { text: mainText(page.html, 200_000), lang: htmlLanguages(page.html).lang };
  } catch (error) {
    throw new CliError(`Couldn't read ${source}: ${errorText(error)}`);
  }
}

const easeWords = (ease: number) =>
  ease >= 80 ? "easy" : ease >= 60 ? "plain English" : ease >= 50 ? "fairly hard" : ease >= 30 ? "hard" : "very hard";

export function printVoice(stats: VoiceStats, language: string, style: Style) {
  const list = (items: [string, number][]) => (items.length ? items.map(([word, count]) => `${word} (${count})`).join(", ") : "none repeated");
  console.log(style.highlight(`Measured ${stats.pages} ${stats.pages === 1 ? "page" : "pages"}, ${stats.words.toLocaleString("en")} words`) + ` (language: ${language})`);
  console.log(`  Sentences      ${stats.averageSentenceWords} words on average; ${Math.round(stats.longSentenceShare * 100)}% are over 25 words`);
  if (stats.readingEase !== null && stats.grade !== null) {
    console.log(`  Reading level  ease ${stats.readingEase} (${easeWords(stats.readingEase)}), about grade ${stats.grade}`);
  } else {
    console.log(`  Reading level  ${style.dim(language.toLowerCase().startsWith("en") ? "needs at least 30 words" : "measured for English only")}`);
  }
  console.log(`  Addressing     "you" ${stats.youPer1000} and "we" ${stats.wePer1000} per 1,000 words; "!" ${stats.exclamationsPer1000} per 1,000`);
  console.log(`  Words          ${list(stats.commonWords)}`);
  console.log(`  Phrases        ${list(stats.commonPhrases)}`);
}

export async function voice(sources: string[], options: { dir?: string; lang?: string; json?: boolean }, style: Style) {
  if (!sources.length) throw new CliError("Name three to five of your pages: npx answerkit voice <url-or-file> ...", 2);
  const workspace = options.dir ? workspaceFrom(options.dir) : findWorkspace(process.cwd());
  const read = [];
  for (const source of sources) read.push(await sourceText(source));
  const language = options.lang ?? read.find((item) => item.lang)?.lang ?? (workspace ? profileOf(workspace)?.languages[0] : undefined) ?? "en";
  const stats = voiceStats(
    read.map((item) => item.text),
    language,
  );
  if (stats.words < 100) console.error(style.dim(`Only ${stats.words} words to measure; the numbers will be rough.`));
  if (workspace) {
    const file = saveVoice(workspace, stats, sources, language);
    appendLog(workspace, { command: "voice", sources: sources.length, words: stats.words });
    if (!options.json) console.log(style.dim(`Saved to ${shown(file)}`));
  }
  if (options.json) console.log(JSON.stringify({ language, sources, ...stats }, null, 2));
  else printVoice(stats, language, style);
  return 0;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function evidence(source: string | undefined, options: { dir?: string; label?: string }, style: Style) {
  if (!source) throw new CliError('Give a file, a web address, or - to read pasted text: npx answerkit evidence notes.txt --label "Call with a buyer"', 2);
  const workspace = workspaceFrom(options.dir);
  const input =
    source === "-"
      ? { text: await readStdin(), label: options.label }
      : fs.existsSync(source)
        ? { file: source, label: options.label }
        : /^https?:\/\//i.test(source)
          ? { url: source, label: options.label }
          : null;
  if (!input) throw new CliError(`There's no file at ${source}, and it isn't a web address.`, 2);
  let saved;
  try {
    saved = await addEvidence(workspace, input);
  } catch (error) {
    if (error instanceof EvidenceError) throw new CliError(error.message, 2);
    throw new CliError(`Couldn't read ${source}: ${errorText(error)}`);
  }
  appendLog(workspace, { command: "evidence", file: saved.file, words: saved.words });
  console.log(`${style.highlight("Saved")} ${shown(path.join(workspace, saved.file))} (${saved.words} words; git-ignored)`);
  console.log("Next: pull buyer questions and facts from it, citing this file as the source.");
  return 0;
}

export function exportCommand(options: { dir?: string }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const result = exportFacts(workspace);
  appendLog(workspace, { command: "export", facts: result.facts });
  console.log(`${style.highlight("Exported")} ${result.facts} facts and ${result.neverClaim} "never claim" rules:`);
  for (const file of result.files) console.log(`  ${shown(path.join(workspace, file))}`);
  return 0;
}
