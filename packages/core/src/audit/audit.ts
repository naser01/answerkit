import fs from "node:fs";
import path from "node:path";
import { BRAND } from "../brand.ts";
import { localDay } from "../tracking/run.ts";
import { applyBrowserSample, browserRenderer, findBrowser, readInBrowser, type BrowserSample, type Renderer } from "./browser.ts";
import { NEEDS_JAVASCRIPT, readinessScore, runChecks, SEVERITIES, type AuditChecks, type AuditFinding, type Severity } from "./checks.ts";
import { crawlSite, DEFAULT_PER_SECOND, type CrawlClock, type CrawlRequests, type CrawlResult } from "./crawl.ts";
import { httpFetcher, isLocalSite, type AuditFetcher } from "./http.ts";
import { aiUseLines } from "./robots.ts";
import { searchAudit, searchFindings, type SearchAudit, type SearchAuditPost } from "./search.ts";
import { speedAudit, speedFindings, type SpeedAudit, type SpeedPost } from "./speed.ts";
import { crawlChanges, type CrawlChanges } from "./store.ts";
import { BADNESS, EFFORT_WORDS, orderFindings, type AuditOrder, type OrderedItem } from "./order.ts";
import { agentFilesMarkdown, agentFindings, findAgentFiles, type AgentFiles, type DeclaredDoor } from "../llms/doors.ts";
import { liveLlmsFindings } from "../llms/live.ts";

/**
 * `answerkit audit`: crawls the site, checks what crawlers can read and
 * what each page says, and writes an ordered fix list and a readiness
 * view to audit/<date>.md, with every detail in audit/<date>.json.
 * Given the last crawl (crawl/ in the workspace), it fetches only what
 * changed and opens with what changed since. Free: no paid API calls.
 */

export const AUDIT_DIR = "audit";

/** The latest audit on file (audit/<date>.json), or null. */
export function latestAudit(workspace: string): { name: string; result: AuditResult } | null {
  const dir = path.join(workspace, AUDIT_DIR);
  const name = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((file) => /^\d{4}-\d{2}-\d{2}\.json$/.test(file)).sort().at(-1);
  if (!name) return null;
  try {
    return { name, result: JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as AuditResult };
  } catch {
    return null;
  }
}

/** One past audit, as its score over time is drawn: the day, the readiness score and how many findings of each severity. */
export type AuditDay = { day: string; site: string; score: number; counts: Record<Severity, number>; pagesAudited: number; findings: number };

/**
 * Every audit on file (audit/<date>.json), oldest first: what a line of
 * the readiness score over time needs. The files are kept as they are; a
 * file that can't be read is left out.
 */
export function auditHistory(workspace: string): AuditDay[] {
  const dir = path.join(workspace, AUDIT_DIR);
  const names = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((file) => /^\d{4}-\d{2}-\d{2}\.json$/.test(file)).sort();
  return names.flatMap((name) => {
    try {
      const result = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as AuditResult;
      if (typeof result.score !== "number") return [];
      return [{ day: name.slice(0, 10), site: result.site, score: result.score, counts: result.counts, pagesAudited: result.pagesAudited, findings: (result.findings ?? []).length }];
    } catch {
      return [];
    }
  });
}

export const AUDIT_FORMAT = 1;

export type AuditResult = AuditChecks & {
  format: number;
  site: string;
  startedAt: string;
  local: boolean;
  score: number;
  counts: Record<Severity, number>;
  pagesAudited: number;
  /** aiUse: what robots.txt says about AI use of the content (Content-Signal, Content-Usage lines), as written. */
  robots: { state: string; status: number; sitemaps: string[]; aiUse?: string[] };
  sitemaps: CrawlResult["sitemaps"];
  search: SearchAudit | null;
  searchError: string | null;
  /** Since the last crawl on file (null for the first). */
  changes: CrawlChanges | null;
  /** What the crawl asked of the server. */
  requests: CrawlRequests | null;
  /** The fix list in order of what is at stake, one item per cause (older audits have none). */
  order?: AuditOrder;
  /** Real visitors' speed from the Chrome UX Report, with CRUX_API_KEY (older audits have none). */
  speed?: SpeedAudit | null;
  /** Pages that look drawn by JavaScript, also read in the browser on the computer: words in the HTML and words a person sees. */
  browser?: BrowserSample | null;
  /** The live llms.txt, and what an agent or a developer can use (an MCP server, an API, an agent card), found and checked (older audits have none). */
  agents?: AgentFiles | null;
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
  /** The last crawl on file: only what changed is fetched, and the audit says what changed. */
  previous?: CrawlResult | null;
  /** A crawl of the site stopped at its time limit: its pages are taken as read and the crawl carries on (unfinishedCrawl). */
  carryOn?: CrawlResult | null;
  /** Requests a second (default: 4 for a real site, 50 on this computer; none with a fake `fetch`). */
  perSecond?: number;
  timeLimitMs?: number;
  /** Times the latest AI visibility check cited each page (aiCitations), for the order. */
  cited?: Map<string, number> | null;
  /** When the site is over the page limit: which pages to fetch first (from the last audit's search data). */
  importance?: (url: string) => number;
  /** How many links to other sites to check (default 30; none with a fake `fetch`). */
  outgoing?: number;
  /** For tests: the crawl's clock. */
  clock?: CrawlClock;
  /** Prices in the fact base (facts.md), to check the pricing page against (factPrices()). */
  factPrices?: string[];
  /** The addresses of pages the kit published: always fetched, and checked live, indexable and linked. */
  published?: string[];
  /** A Chrome UX Report API key, for real visitors' speed (CRUX_API_KEY), or null. */
  cruxKey?: string | null;
  speedPost?: SpeedPost;
  /** Reads a page as a browser draws it, for pages that look drawn by JavaScript (none by default). */
  render?: Renderer | null;
  /** Look for Chrome, Edge or Chromium on the computer to read those pages with (the audit command does). */
  useBrowser?: boolean;
  /** The browser's name, for the report. */
  browserName?: string;
  /** Look for the files and doors for AI and agents (default: yes for a real site; not with a fake `fetch` unless asked). */
  agentFiles?: boolean;
  /** What the owner lists for agents in profile.yaml (for_agents). */
  declaredDoors?: DeclaredDoor[];
  /** The site's repository, read at its base branch, for signs of an MCP server, an OpenAPI file or skills. */
  repo?: { files: string[]; read(file: string): string | null } | null;
  /** Told how many pages the crawl has read so far, after each one (crawlSite's onPage). */
  onPage?: (pages: number) => void;
  /**
   * For a service auditing other people's sites: only a site on the public
   * internet, on its usual port. A site on this computer or on another port
   * is refused before any request; a private address is refused at every
   * request and redirect; and no browser is used, since its own requests
   * can't be checked.
   */
  publicOnly?: boolean;
};

const OUTGOING_SAMPLE = 30;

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
  return (await auditSite(site, options)).result;
}

/** The audit and the crawl it was made from (to keep with saveCrawl). */
export async function auditSite(site: string, options: AuditOptions = {}): Promise<{ result: AuditResult; crawl: CrawlResult }> {
  const target = auditTarget(site);
  if (options.publicOnly && target.local) throw new Error(`${target.url} is on this computer, which this audit doesn't reach`);
  if (options.publicOnly && new URL(target.url).port) throw new Error(`${target.url} isn't on the usual port, which this audit doesn't reach`);
  const fetch = options.fetch ?? httpFetcher({ allowLocal: target.local && !options.publicOnly, usualPort: options.publicOnly });
  const perSecond = options.perSecond ?? (options.fetch ? undefined : DEFAULT_PER_SECOND[target.local ? "local" : "remote"]);
  const crawl = await crawlSite(target.url, {
    fetch,
    maxPages: options.maxPages,
    concurrency: options.concurrency,
    local: target.local,
    now: options.now,
    previous: options.previous,
    carryOn: options.carryOn,
    perSecond,
    timeLimitMs: options.timeLimitMs,
    importance: options.importance,
    outgoing: options.outgoing ?? (options.fetch ? 0 : OUTGOING_SAMPLE),
    clock: options.clock,
    extra: options.published,
    onPage: options.onPage,
  });
  const checks = runChecks(crawl, { factPrices: options.factPrices, published: options.published });
  const previous = options.previous && new URL(options.previous.site).host.replace(/^www\./, "") === new URL(crawl.site).host.replace(/^www\./, "") ? options.previous : null;
  if (crawl.requests?.stopped === "time") checks.notes.push(`The crawl stopped at its time limit after ${crawl.pages.length} pages; the next audit carries on from what's on file.`);
  if (crawl.requests?.carried) checks.notes.push(`${crawl.requests.carried} of the pages were read by an earlier run, which stopped at its time limit; this one carried on from there.`);
  if (crawl.requests?.stopped === "server") checks.notes.push(`The site kept asking the crawl to slow down, so it stopped after ${crawl.pages.length} pages.`);
  const changes = previous ? crawlChanges(previous, crawl) : null;

  // What a browser sees, for pages that look drawn by JavaScript (and key pages with few words in their HTML).
  let render = options.render ?? null;
  let browserName = options.browserName ?? "a browser";
  if (!render && options.useBrowser && !options.publicOnly) {
    const found = findBrowser();
    if (found) {
      render = browserRenderer(found);
      browserName = found.name;
    } else if (checks.findings.some((finding) => finding.id === NEEDS_JAVASCRIPT)) {
      checks.notes.push("With Chrome or Edge on this computer, the audit would also count the words a person sees on the pages drawn by JavaScript.");
    }
  }
  let browser: BrowserSample | null = null;
  if (render) {
    browser = await readInBrowser(checks, render, browserName);
    if (browser) applyBrowserSample(checks, browser);
  }

  // The files and doors for AI and agents: the live llms.txt, an MCP server, an API, an agent card.
  let agents: AgentFiles | null = null;
  if (options.agentFiles ?? !options.fetch) {
    try {
      agents = await findAgentFiles(crawl, { fetch, declared: options.declaredDoors, repo: options.repo });
      checks.findings.push(...agentFindings(agents, crawl.pages.find((page) => page.depth === 0)?.finalUrl ?? crawl.site));
      checks.findings.push(...(await liveLlmsFindings(agents, crawl, { fetch, factPrices: options.factPrices, published: options.published, importance: options.importance })));
      checks.findings.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
    } catch (error) {
      checks.notes.push(`The files for AI and agents were left out: ${(error as Error).message.slice(0, 200)}`);
    }
  }

  let search: SearchAudit | null = null;
  let searchError: string | null = null;
  if (options.searchConsole && !target.local) {
    try {
      // Inspected first: new pages, then key pages; then the rest by how often Google showed them. Only pages meant to be indexed:
      // a login page the site marks noindex isn't missing from Google.
      const live = checks.pages.filter((page) => page.status === 200 && page.words !== null && !page.labels.some((label) => /^(Not indexable|Canonical points to)/.test(label)));
      const meant = new Set(live.map((page) => page.url));
      const fresh = (changes?.changes ?? []).filter((change) => (change.kind === "new" || change.kind === "back") && meant.has(change.url)).map((change) => change.url);
      const keyPages = live.filter((page) => page.kind !== "other" && page.kind !== "blog").map((page) => page.url);
      search = await searchAudit(options.searchConsole, [...fresh, ...keyPages], { post: options.searchPost, now: options.now, others: live.map((page) => page.url) });
      checks.findings.push(...searchFindings(search));
      checks.findings.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
    } catch (error) {
      searchError = (error as Error).message;
      checks.notes.push(`Search Console was left out: ${searchError.slice(0, 200)}`);
    }
  }

  let speed: SpeedAudit | null = null;
  if (options.cruxKey && !target.local) {
    try {
      // The pages Google shows most, then the key pages.
      const key = checks.pages.filter((page) => page.status === 200 && page.words !== null && page.kind !== "other" && page.kind !== "blog").map((page) => page.url);
      speed = await speedAudit(crawl.site, [...(search?.pages ?? []).map((page) => page.url), ...key], { key: options.cruxKey, post: options.speedPost });
      checks.findings.push(...speedFindings(speed, crawl.site));
      checks.findings.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
    } catch (error) {
      checks.notes.push(`Speed for real visitors was left out: ${(error as Error).message.slice(0, 200)}`);
    }
  }

  const counts = Object.fromEntries(SEVERITIES.map((severity) => [severity, checks.findings.filter((finding) => finding.severity === severity).length])) as Record<Severity, number>;
  const result: AuditResult = {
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
      aiUse: crawl.robots.state === "present" ? aiUseLines(crawl.robots.text) : [],
    },
    sitemaps: crawl.sitemaps,
    search,
    searchError,
    changes,
    requests: crawl.requests ?? null,
    ...checks,
    order: orderFindings({ findings: checks.findings, pages: checks.pages, crawl, search, cited: options.cited }),
    speed,
    browser,
    agents,
  };
  return { result, crawl };
}

/* ---------------------------------------------------------------
   The report
   --------------------------------------------------------------- */

const LIMIT = 15;
/** The items the report opens with. */
const TOP = 5;
const cell = (value: string | number) => String(value).replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
const table = (head: string[], rows: (string | number)[][]) =>
  [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`)].join("\n");
const shortUrl = (url: string, site: string) => (url.startsWith(site) ? `/${url.slice(site.length)}` : url);

/** One item of the ordered fix list: what's at stake in numbers, the exact change, how to confirm it worked, and where. */
function itemMarkdown(item: OrderedItem, index: number, result: AuditResult, file: string) {
  const lines = [`### ${index + 1}. ${item.title}`, ""];
  lines.push(`**${BADNESS[item.badness].words}** · ${EFFORT_WORDS[item.effort]}${item.sure < 1 ? " · worth checking by eye first" : ""}`, "");
  lines.push(`**At stake:** ${item.stake.text}`, "");
  lines.push(item.why, "");
  const split = item.fix.indexOf("\n\n");
  if (split === -1) lines.push(`**Fix:** ${item.fix}`);
  else lines.push(`**Fix:** ${item.fix.slice(0, split)}`, "", "```text", item.fix.slice(split + 2), "```");
  lines.push("", `**To confirm:** ${item.confirm}`);
  if (item.pages.length) {
    lines.push("");
    for (const page of item.pages.slice(0, LIMIT)) lines.push(`- ${shortUrl(page.url, result.site)}${page.detail ? `: ${page.detail}` : ""}`);
    if (item.pages.length > LIMIT) lines.push(`- and ${item.pages.length - LIMIT} more (all in ${file})`);
  }
  lines.push("");
  return lines.join("\n");
}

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

const CHANGE_HEADINGS: Record<CrawlChanges["changes"][number]["kind"], string> = {
  hidden: "Now hidden from search engines",
  broken: "Now broken",
  gone: "Gone (not found)",
  redirected: "Now redirected",
  back: "Fixed, or back",
  new: "New pages",
  changed: "Content changed",
};

/** "What changed since the last crawl": the serious changes listed, the rest counted. */
export function changesMarkdown(changes: CrawlChanges, site: string) {
  const out = [`## What changed since ${changes.since.slice(0, 10)}`, ""];
  if (!changes.changes.length && !changes.robotsChanged) {
    out.push("Nothing: every page answers as it did, with the same content.");
    return out.join("\n");
  }
  if (changes.robotsChanged) out.push("- **robots.txt changed.** Check the crawlers' table below.");
  for (const kind of ["hidden", "broken", "gone", "redirected", "back", "new"] as const) {
    const items = changes.changes.filter((change) => change.kind === kind);
    if (!items.length) continue;
    out.push(`- **${CHANGE_HEADINGS[kind]}: ${items.length}**`);
    for (const item of items.slice(0, LIMIT)) out.push(`  - ${shortUrl(item.url, site)}${item.detail ? `: ${item.detail}` : ""}`);
    if (items.length > LIMIT) out.push(`  - and ${items.length - LIMIT} more`);
  }
  if (changes.counts.changed) out.push(`- ${CHANGE_HEADINGS.changed}: ${changes.counts.changed} ${changes.counts.changed === 1 ? "page" : "pages"}.`);
  return out.join("\n");
}

export function auditMarkdown(result: AuditResult, jsonFile = "the JSON file"): string {
  const out: string[] = [];
  const ready = result.pages.filter((page) => page.ready).length;
  const html = result.pages.filter((page) => page.status === 200 && page.words !== null).length;
  out.push(`# Site audit: ${result.site}`, "");
  out.push(`Audited ${result.startedAt.slice(0, 16).replace("T", " ")} UTC: ${result.pagesAudited} addresses fetched${result.local ? " from a copy running on this computer" : ""}${result.requests?.notModified ? `, ${result.requests.notModified} of them unchanged since the last crawl` : ""}.`);
  out.push("");
  if (result.changes) out.push(changesMarkdown(result.changes, result.site), "");
  if (result.order) {
    out.push("## What to fix first", "");
    out.push(result.order.items.length ? result.order.explanation : "Nothing to fix.", "");
    result.order.items.slice(0, TOP).forEach((item, index) => out.push(itemMarkdown(item, index, result, jsonFile)));
  }
  out.push(`## Readiness: ${result.score}/100`, "");
  out.push("A readiness assessment: how ready the site is for search engines and AI assistants to read, understand and cite. It is not a prediction of rankings.");
  out.push("");
  out.push(`${ready} of ${html} pages are ready. To fix: ${SEVERITIES.map((severity) => `${result.counts[severity]} ${severity}`).join(", ")}.`);

  out.push("", "## Can they read you?", "");
  out.push(
    `robots.txt: ${{ present: "present", missing: "missing", error: `error (${result.robots.status})`, html: "returns a web page" }[result.robots.state] ?? result.robots.state}. ` +
      `Sitemap: ${result.sitemaps.filter((file) => file.kind === "urlset" || file.kind === "index").map((file) => `${shortUrl(file.url, result.site)} (${file.urls} ${file.kind === "index" ? "sitemaps" : "pages"})`).join(", ") || "none found"}.`,
  );
  if (result.robots.aiUse?.length) out.push("", `robots.txt says how AI may use the content (a signal, which crawlers may or may not honour): ${result.robots.aiUse.map((line) => `\`${line}\``).join("; ")}.`);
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

  if (result.speed) {
    const { origin, pages, asked } = result.speed;
    out.push("", "## Speed for real visitors", "");
    out.push("From Google's Chrome UX Report: what Chrome users saw over the last 28 days, at the 75th percentile, as Google's Core Web Vitals measure it.", "");
    const rows = [...(origin ? [{ url: "The whole site", ...origin }] : []), ...pages.map((page) => ({ ...page, url: shortUrl(page.url, result.site) }))];
    if (rows.length) out.push(table(["Address", "Largest paint (LCP)", "Response to clicks (INP)", "Layout shift (CLS)", "Rating"], rows.map((row) => [row.url, row.lcp === null ? "" : `${(row.lcp / 1000).toFixed(1)} s`, row.inp === null ? "" : `${Math.round(row.inp)} ms`, row.cls === null ? "" : row.cls.toFixed(2), row.rating ?? ""])));
    else out.push("Too few visits for Google to have data yet.");
    if (asked > pages.length) out.push("", `${asked - pages.length} of the ${asked} pages asked about have too few visits for data.`);
  }

  if (result.browser?.pages.length) {
    out.push("", "## What a browser sees", "");
    out.push(`Pages whose HTML holds few words, read again in ${result.browser.browser} on this computer, as a person sees them. Most AI crawlers read only the HTML.`, "");
    out.push(table(["Address", "Words in the HTML", `Words in ${result.browser.browser}`], result.browser.pages.map((page) => [shortUrl(page.url, result.site), page.html, page.browser ?? `couldn't read it (${page.error ?? "no answer"})`])));
  }
  if (result.agents) out.push("", agentFilesMarkdown(result.agents).trimEnd());

  if (result.order) {
    if (result.order.items.length > TOP) out.push("", "## The rest of the fix list", "");
    else out.push("");
    result.order.items.slice(TOP).forEach((item, index) => out.push(itemMarkdown(item, index + TOP, result, jsonFile)));
  } else {
    out.push("", "## Fix list", "");
    if (!result.findings.length) out.push("Nothing to fix.", "");
    result.findings.forEach((finding, index) => out.push(findingMarkdown(finding, index, result, jsonFile)));
  }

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
