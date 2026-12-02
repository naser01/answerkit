import fs from "node:fs";
import path from "node:path";
import { BRAND } from "../brand.ts";
import { localDay } from "../tracking/run.ts";
import { readinessScore, runChecks, SEVERITIES, type AuditChecks, type AuditFinding, type Severity } from "./checks.ts";
import { crawlSite, type CrawlResult } from "./crawl.ts";
import { httpFetcher, isLocalSite, type AuditFetcher } from "./http.ts";
import { searchAudit, searchFindings, type SearchAudit, type SearchAuditPost } from "./search.ts";

/**
 * `answerkit audit`: crawls the site, checks what crawlers can read and
 * what each page says, and writes an ordered fix list and a readiness
 * view to audit/<date>.md, with every detail in audit/<date>.json.
 * Free: no paid API calls.
 */

export const AUDIT_DIR = "audit";
export const AUDIT_FORMAT = 1;

export type AuditResult = AuditChecks & {
  format: number;
  site: string;
  startedAt: string;
  local: boolean;
  score: number;
  counts: Record<Severity, number>;
  pagesAudited: number;
  robots: { state: string; status: number; sitemaps: string[] };
  sitemaps: CrawlResult["sitemaps"];
  search: SearchAudit | null;
  searchError: string | null;
};

export type AuditOptions = {
  maxPages?: number;
  concurrency?: number;
  /** For tests: how to fetch (default: the real web). */
  fetch?: AuditFetcher;
  /** A Search Console property to add Google's view, or null. */
  searchConsole?: string | null;
  searchPost?: SearchAuditPost;
  now?: Date;
};

/** The site's address, accepting "example.com" and local addresses such as http://localhost:3000. */
export function auditTarget(input: string): { url: string; local: boolean } {
  const trimmed = input.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) throw new Error("Only http and https addresses can be audited.");
  const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `${/^(localhost|127\.)/i.test(trimmed) ? "http" : "https"}://${trimmed}`);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https addresses can be audited.");
  if (url.username || url.password) throw new Error("Addresses with a user name or password can't be audited.");
  const local = isLocalSite(url);
  if (!local && !url.hostname.includes(".")) throw new Error(`"${input}" isn't a website address.`);
  url.hash = "";
  return { url: url.toString(), local };
}

export async function runAudit(site: string, options: AuditOptions = {}): Promise<AuditResult> {
  const target = auditTarget(site);
  const fetch = options.fetch ?? httpFetcher({ allowLocal: target.local });
  const crawl = await crawlSite(target.url, { fetch, maxPages: options.maxPages, concurrency: options.concurrency, local: target.local, now: options.now });
  const checks = runChecks(crawl);

  let search: SearchAudit | null = null;
  let searchError: string | null = null;
  if (options.searchConsole && !target.local) {
    try {
      const keyPages = checks.pages.filter((page) => page.status === 200 && page.kind !== "other" && page.kind !== "blog").map((page) => page.url);
      search = await searchAudit(options.searchConsole, keyPages, { post: options.searchPost, now: options.now });
      checks.findings.push(...searchFindings(search));
      checks.findings.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
    } catch (error) {
      searchError = (error as Error).message;
      checks.notes.push(`Search Console was left out: ${searchError.slice(0, 200)}`);
    }
  }

  const counts = Object.fromEntries(SEVERITIES.map((severity) => [severity, checks.findings.filter((finding) => finding.severity === severity).length])) as Record<Severity, number>;
  return {
    format: AUDIT_FORMAT,
    site: crawl.site,
    startedAt: crawl.startedAt,
    local: crawl.local,
    score: readinessScore(checks),
    counts,
    pagesAudited: crawl.pages.length,
    robots: {
      state: crawl.robots.state,
      status: crawl.robots.status,
      sitemaps: crawl.robots.state === "present" ? crawl.robots.robots.sitemaps : [],
    },
    sitemaps: crawl.sitemaps,
    search,
    searchError,
    ...checks,
  };
}

/* ---------------------------------------------------------------
   The report
   --------------------------------------------------------------- */

const LIMIT = 15;
const cell = (value: string | number) => String(value).replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
const table = (head: string[], rows: (string | number)[][]) =>
  [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`)].join("\n");
const shortUrl = (url: string, site: string) => (url.startsWith(site) ? `/${url.slice(site.length)}` : url);

function findingMarkdown(finding: AuditFinding, index: number, result: AuditResult, file: string) {
  const lines = [`### ${index + 1}. ${finding.title}`, "", `**${finding.severity}** · ${finding.why}`, ""];
  // A fix with a blank line is a sentence followed by the exact text to use.
  const split = finding.fix.indexOf("\n\n");
  if (split === -1) lines.push(`**Fix:** ${finding.fix}`);
  else lines.push(`**Fix:** ${finding.fix.slice(0, split)}`, "", "```text", finding.fix.slice(split + 2), "```");
  if (finding.pages.length) {
    lines.push("");
    for (const page of finding.pages.slice(0, LIMIT)) lines.push(`- ${shortUrl(page.url, result.site)}${page.detail ? `: ${page.detail}` : ""}`);
    if (finding.pages.length > LIMIT) lines.push(`- and ${finding.pages.length - LIMIT} more (all in ${file})`);
  }
  lines.push("");
  return lines.join("\n");
}

export function auditMarkdown(result: AuditResult, jsonFile = "the JSON file"): string {
  const out: string[] = [];
  const ready = result.pages.filter((page) => page.ready).length;
  const html = result.pages.filter((page) => page.status === 200 && page.words !== null).length;
  out.push(`# Site audit: ${result.site}`, "");
  out.push(`Audited ${result.startedAt.slice(0, 16).replace("T", " ")} UTC: ${result.pagesAudited} addresses fetched${result.local ? " from a copy running on this computer" : ""}.`);
  out.push("");
  out.push(`## Readiness: ${result.score}/100`, "");
  out.push("A readiness assessment: how ready the site is for search engines and AI assistants to read, understand and cite. It is not a prediction of rankings.");
  out.push("");
  out.push(`${ready} of ${html} pages are ready. To fix: ${SEVERITIES.map((severity) => `${result.counts[severity]} ${severity}`).join(", ")}.`);

  out.push("", "## Can they read you?", "");
  out.push(
    `robots.txt: ${{ present: "present", missing: "missing", error: `error (${result.robots.status})`, html: "returns a web page" }[result.robots.state] ?? result.robots.state}. ` +
      `Sitemap: ${result.sitemaps.filter((file) => file.kind === "urlset" || file.kind === "index").map((file) => `${shortUrl(file.url, result.site)} (${file.urls} ${file.kind === "index" ? "sitemaps" : "pages"})`).join(", ") || "none found"}.`,
  );
  const groups: [string, string][] = [
    ["search", "Search engines and AI search: decide whether you can be found and cited"],
    ["user", "Assistants reading a page because a person asked"],
    ["training", "Model training: your choice; doesn't affect search or answers"],
  ];
  for (const [kind, heading] of groups) {
    out.push("", `**${heading}**`, "");
    out.push(
      table(
        ["Crawler", "For", "robots.txt", "Live check of the home page"],
        result.crawlers
          .filter((crawler) => crawler.kind === kind)
          .map((crawler) => [
            crawler.token,
            crawler.name,
            crawler.robots === "partly blocked" ? `partly blocked (${crawler.blockedPages.length} key pages)` : crawler.robots + (crawler.rule && crawler.robots !== "allowed" ? ` (${crawler.rule})` : ""),
            crawler.live === "refused" ? `refused (${crawler.liveStatus || "no answer"})` : crawler.live === "ok" ? "got the page" : "not checked",
          ]),
      ),
    );
  }

  out.push("", "## Fix list", "");
  if (!result.findings.length) out.push("Nothing to fix.");
  result.findings.forEach((finding, index) => out.push(findingMarkdown(finding, index, result, jsonFile)));

  out.push("## Pages", "");
  const pages = [...result.pages].sort((a, b) => Number(a.ready) - Number(b.ready) || a.url.localeCompare(b.url));
  out.push(
    table(
      ["Page", "Kind", "Status", "Words", "In sitemap", "Readiness"],
      pages.slice(0, 200).map((page) => [shortUrl(page.url, result.site), page.kind, page.status || "no answer", page.words ?? "", page.inSitemap ? "yes" : "", page.ready ? "Ready" : page.labels.join("; ") || "Not a web page"]),
    ),
  );
  if (pages.length > 200) out.push("", `And ${pages.length - 200} more pages in ${jsonFile}.`);

  if (result.search) {
    out.push("", "## Google Search Console", "");
    const indexed = result.search.inspections.filter((item) => item.verdict === "PASS").length;
    out.push(`${indexed} of ${result.search.inspections.length} key pages are in Google's index. Clicks compared: ${result.search.current.start} to ${result.search.current.end} against the 28 days before.`);
  }
  if (result.notes.length) {
    out.push("", "## Notes", "");
    for (const note of result.notes) out.push(`- ${note}`);
  }
  out.push("", `${BRAND.credit} · audit format ${result.format}`, "");
  return out.join("\n");
}

/** Writes audit/<date>.md and audit/<date>.json in the workspace. */
export function saveAudit(workspace: string, result: AuditResult, now = new Date()) {
  const dir = path.join(workspace, AUDIT_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const name = localDay(now);
  const json = path.join(dir, `${name}.json`);
  const markdown = path.join(dir, `${name}.md`);
  fs.writeFileSync(json, `${JSON.stringify(result, null, 2)}\n`);
  fs.writeFileSync(markdown, auditMarkdown(result, `${AUDIT_DIR}/${name}.json`));
  return { json, markdown };
}
