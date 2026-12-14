import path from "node:path";
import {
  aiCitations,
  allPublished,
  appendLog,
  factPrices,
  auditSite,
  BADNESS,
  auditTarget,
  CHANGE_KINDS,
  DEFAULT_AUDIT_PAGES,
  importanceFrom,
  siteRepository,
  latestAudit,
  latestCrawl,
  MAX_AUDIT_PAGES,
  saveCrawl,
  FILES,
  loadServiceAccount,
  loadWorkspace,
  saveAudit,
  SEVERITIES,
  useEnvFile,
  type AuditResult,
} from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

const shown = (target: string) => path.relative(process.cwd(), target) || ".";

function googleReady() {
  try {
    return Boolean(loadServiceAccount());
  } catch {
    return false;
  }
}

const CHANGE_WORDS: Record<(typeof CHANGE_KINDS)[number], string> = {
  hidden: "now hidden from search engines",
  broken: "now broken",
  gone: "gone",
  redirected: "now redirected",
  back: "fixed or back",
  new: "new",
  changed: "with changed content",
};

/** The live addresses of the pieces the kit published. */
const publishedAddresses = (workspace: string) => allPublished(workspace).flatMap((record) => (record.live?.url ? [record.live.url] : []));

/** How many items the command prints. */
const SHOWN = 10;

export function printAudit(result: AuditResult, style: Style) {
  if (result.changes) {
    const { changes } = result;
    const listed = CHANGE_KINDS.filter((kind) => changes.counts[kind]).map((kind) => `${changes.counts[kind]} ${CHANGE_WORDS[kind]}`);
    const line = [...(changes.robotsChanged ? ["robots.txt changed"] : []), ...listed].join(", ");
    const serious = changes.counts.hidden + changes.counts.broken + changes.counts.gone;
    console.log(`Since ${changes.since.slice(0, 10)}: ${line ? (serious ? style.bold(line) : line) : "nothing changed"}`);
    for (const change of changes.changes.filter((item) => ["hidden", "broken", "gone"].includes(item.kind)).slice(0, 5)) console.log(`  ${change.url}: ${change.detail}`);
    console.log("");
  }
  const ready = result.pages.filter((page) => page.ready).length;
  const html = result.pages.filter((page) => page.words !== null).length;
  console.log(style.highlight(`Readiness ${result.score}/100`) + ` for ${result.site} (an assessment, not a ranking prediction)`);
  console.log(`  ${ready} of ${html} pages ready; ${result.pagesAudited} addresses fetched${result.requests?.notModified ? ` (${result.requests.notModified} unchanged since the last crawl)` : ""}`);
  console.log(`  To fix: ${SEVERITIES.map((severity) => `${result.counts[severity]} ${severity}`).join(", ")}`);
  const blocked = result.crawlers.filter((crawler) => crawler.kind !== "training" && (crawler.robots === "blocked" || crawler.robots === "partly blocked" || crawler.live === "refused"));
  console.log(`  Crawlers: ${blocked.length ? `${blocked.map((crawler) => crawler.token).join(", ")} can't read everything` : "search and AI crawlers can read the site"}`);
  if (result.order) {
    const { items, basis } = result.order;
    if (items.length) console.log(`\nWhat to fix first, by ${basis === "search" ? "what is at stake in Google's numbers" : `each page's place in the site (${result.search ? "no visits in Search Console yet" : "no search data"})`}:`);
    items.slice(0, SHOWN).forEach((item, index) => {
      const badness = BADNESS[item.badness].words.padEnd(14);
      console.log(`  ${String(index + 1).padStart(2)}. ${item.badness === "unfindable" || item.badness === "hidden" ? style.bold(badness) : badness} ${item.title}`);
      console.log(style.dim(`      ${item.stake.text}`));
    });
    if (items.length > SHOWN) console.log(style.dim(`  and ${items.length - SHOWN} more in the report`));
  } else {
    if (result.findings.length) console.log("");
    result.findings.forEach((finding, index) => {
      const where = finding.scope === "site" ? "" : style.dim(` (${finding.pages.length} ${finding.pages.length === 1 ? "address" : "addresses"})`);
      console.log(`  ${String(index + 1).padStart(2)}. ${finding.severity === "critical" || finding.severity === "high" ? style.bold(finding.severity.padEnd(8)) : finding.severity.padEnd(8)} ${finding.title}${where}`);
    });
  }
  if (result.browser?.pages.length) console.log(style.dim(`  Read in ${result.browser.browser}: ${result.browser.pages.length} page${result.browser.pages.length === 1 ? "" : "s"} whose HTML holds few words (the report compares the counts).`));
  for (const note of result.notes) console.log(style.dim(`  Note: ${note}`));
}

export async function audit(options: { dir?: string; site?: string; pages?: string; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  useEnvFile(path.join(workspace, FILES.env));
  const loaded = loadWorkspace(workspace);
  const site = options.site ?? loaded.profile.site;
  if (!site) throw new CliError("No website to audit. Set `site` in profile.yaml, or run: npx answerkit audit --site https://example.com", 2);
  const maxPages = options.pages === undefined ? (loaded.settings.audit?.pages ?? DEFAULT_AUDIT_PAGES) : Number(options.pages);
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > MAX_AUDIT_PAGES) throw new CliError(`--pages should be a whole number from 1 to ${MAX_AUDIT_PAGES}.`, 2);
  let target;
  try {
    target = auditTarget(site);
  } catch (error) {
    throw new CliError((error as Error).message, 2);
  }

  const searchConsole = loaded.settings.searchConsole && googleReady() ? loaded.settings.searchConsole : null;
  if (!options.json) {
    console.log(`Auditing ${target.url} (up to ${maxPages} pages${target.local ? ", running on this computer" : ""}${searchConsole ? ", with Search Console" : ""}) ...`);
  }
  let result: AuditResult;
  const now = new Date();
  try {
    const cited = await aiCitations(workspace, target.url).catch(() => null);
    const importance = importanceFrom(latestAudit(workspace)?.result.search);
    const audited = await auditSite(target.url, { maxPages, searchConsole, previous: latestCrawl(workspace)?.crawl ?? null, now, cited, importance, factPrices: factPrices(loaded.facts), cruxKey: process.env.CRUX_API_KEY || null, published: publishedAddresses(workspace), useBrowser: true, declaredDoors: loaded.profile.forAgents, repo: siteRepository(workspace, loaded.settings) });
    result = audited.result;
    saveCrawl(workspace, audited.crawl, now);
  } catch (error) {
    throw new CliError(`${(error as Error).message}. Check the address, or that the site is up.`);
  }
  const files = saveAudit(workspace, result, now);
  appendLog(workspace, { command: "audit", site: result.site, pages: result.pagesAudited, score: result.score, findings: result.findings.length });
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  console.log("");
  printAudit(result, style);
  console.log("");
  console.log(`Fix list and readiness view: ${shown(files.markdown)} (every detail: ${shown(files.json)})`);
  if (loaded.settings.searchConsole && !searchConsole) console.log(style.dim("Search Console left out: no Google service account in .env."));
  return 0;
}
