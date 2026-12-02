import path from "node:path";
import {
  appendLog,
  auditTarget,
  DEFAULT_AUDIT_PAGES,
  FILES,
  loadServiceAccount,
  loadWorkspace,
  runAudit,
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

export function printAudit(result: AuditResult, style: Style) {
  const ready = result.pages.filter((page) => page.ready).length;
  const html = result.pages.filter((page) => page.words !== null).length;
  console.log(style.highlight(`Readiness ${result.score}/100`) + ` for ${result.site} (an assessment, not a ranking prediction)`);
  console.log(`  ${ready} of ${html} pages ready; ${result.pagesAudited} addresses fetched`);
  console.log(`  To fix: ${SEVERITIES.map((severity) => `${result.counts[severity]} ${severity}`).join(", ")}`);
  const blocked = result.crawlers.filter((crawler) => crawler.kind !== "training" && (crawler.robots === "blocked" || crawler.robots === "partly blocked" || crawler.live === "refused"));
  console.log(`  Crawlers: ${blocked.length ? `${blocked.map((crawler) => crawler.token).join(", ")} can't read everything` : "search and AI crawlers can read the site"}`);
  if (result.findings.length) console.log("");
  result.findings.forEach((finding, index) => {
    const where = finding.scope === "site" ? "" : style.dim(` (${finding.pages.length} ${finding.pages.length === 1 ? "address" : "addresses"})`);
    console.log(`  ${String(index + 1).padStart(2)}. ${finding.severity === "critical" || finding.severity === "high" ? style.bold(finding.severity.padEnd(8)) : finding.severity.padEnd(8)} ${finding.title}${where}`);
  });
  for (const note of result.notes) console.log(style.dim(`  Note: ${note}`));
}

export async function audit(options: { dir?: string; site?: string; pages?: string; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  useEnvFile(path.join(workspace, FILES.env));
  const loaded = loadWorkspace(workspace);
  const site = options.site ?? loaded.profile.site;
  if (!site) throw new CliError("No website to audit. Set `site` in profile.yaml, or run: npx answerkit audit --site https://example.com", 2);
  const maxPages = options.pages === undefined ? DEFAULT_AUDIT_PAGES : Number(options.pages);
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 1000) throw new CliError("--pages should be a whole number from 1 to 1000.", 2);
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
  try {
    result = await runAudit(target.url, { maxPages, searchConsole });
  } catch (error) {
    throw new CliError(`${(error as Error).message}. Check the address, or that the site is up.`);
  }
  const files = saveAudit(workspace, result);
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
