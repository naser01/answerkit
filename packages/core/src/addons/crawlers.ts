import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import type { CrawlerKind } from "../audit/robots.ts";

/**
 * Optional add-on: the AI crawler report. From the site's server or CDN
 * access logs, which search and AI crawlers fetched which pages, with what
 * result. Only crawler requests are counted; visitor numbers are kept
 * out. A request is "verified" when it came from the addresses the
 * crawler's owner publishes, "not from its addresses" when it didn't (a
 * fake, or a list out of date), and "by name only" when the owner
 * publishes none (or the lists couldn't be fetched).
 *
 * Reads Apache and nginx "combined" logs, W3C logs with a #Fields line
 * (IIS, CloudFront), and JSON lines (Cloudflare, Vercel, nginx JSON),
 * plain or gzipped.
 */

export type CrawlerInfo = { token: string; name: string; owner: string; kind: CrawlerKind; ranges?: string[] };

/** The crawlers the report recognises, and where their owners publish their addresses. */
export const LOG_CRAWLERS: CrawlerInfo[] = [
  { token: "Googlebot", name: "Google Search", owner: "Google", kind: "search", ranges: ["https://developers.google.com/static/search/apis/ipranges/googlebot.json"] },
  { token: "bingbot", name: "Bing (and Copilot)", owner: "Microsoft", kind: "search", ranges: ["https://www.bing.com/toolbox/bingbot.json"] },
  { token: "Applebot", name: "Apple (Siri, Spotlight, Apple Intelligence)", owner: "Apple", kind: "search", ranges: ["https://search.developer.apple.com/applebot.json"] },
  { token: "OAI-SearchBot", name: "ChatGPT search", owner: "OpenAI", kind: "search", ranges: ["https://openai.com/searchbot.json"] },
  { token: "PerplexityBot", name: "Perplexity", owner: "Perplexity", kind: "search", ranges: ["https://www.perplexity.ai/perplexitybot.json"] },
  { token: "Claude-SearchBot", name: "Claude search", owner: "Anthropic", kind: "search" },
  { token: "ChatGPT-User", name: "ChatGPT reading a page for a person", owner: "OpenAI", kind: "user", ranges: ["https://openai.com/chatgpt-user.json"] },
  { token: "Perplexity-User", name: "Perplexity reading a page for a person", owner: "Perplexity", kind: "user", ranges: ["https://www.perplexity.ai/perplexity-user.json"] },
  { token: "Claude-User", name: "Claude reading a page for a person", owner: "Anthropic", kind: "user" },
  { token: "MistralAI-User", name: "Mistral reading a page for a person", owner: "Mistral", kind: "user" },
  { token: "DuckAssistBot", name: "DuckDuckGo AI answers", owner: "DuckDuckGo", kind: "user" },
  { token: "meta-externalfetcher", name: "Meta AI reading a page for a person", owner: "Meta", kind: "user" },
  { token: "GPTBot", name: "OpenAI model training", owner: "OpenAI", kind: "training", ranges: ["https://openai.com/gptbot.json"] },
  { token: "ClaudeBot", name: "Anthropic model training", owner: "Anthropic", kind: "training" },
  { token: "meta-externalagent", name: "Meta AI training", owner: "Meta", kind: "training" },
  { token: "Amazonbot", name: "Amazon (Alexa, Rufus)", owner: "Amazon", kind: "training" },
  { token: "Bytespider", name: "ByteDance training", owner: "ByteDance", kind: "training" },
  { token: "CCBot", name: "Common Crawl (used to train many models)", owner: "Common Crawl", kind: "training" },
];

/* ---------- Reading log lines ---------- */

export type LogHit = { ip: string; time: string | null; path: string; status: number; userAgent: string };

const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
const COMBINED = /^(\S+) \S+ \S+ \[([^\]]+)\] "(?:[A-Z]+ )?(\S+)[^"]*" (\d{3}) \S+(?: "(?:[^"\\]|\\.)*" "((?:[^"\\]|\\.)*)")?/;

/** "10/Oct/2026:13:55:36 +0000" → ISO time. */
function clfTime(value: string) {
  const match = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{2})(\d{2})$/.exec(value.trim());
  if (!match || !MONTHS[match[2].toLowerCase()]) return null;
  const date = new Date(`${match[3]}-${MONTHS[match[2].toLowerCase()]}-${match[1]}T${match[4]}:${match[5]}:${match[6]}${match[7]}:${match[8]}`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function jsonTime(value: unknown) {
  if (typeof value === "number") return new Date(value > 1e17 ? value / 1e6 : value > 1e14 ? value / 1e3 : value > 1e11 ? value : value * 1000).toISOString();
  if (typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return null;
}

const pick = (record: Record<string, unknown>, names: string[]) => {
  const lower = new Map(Object.entries(record).map(([key, value]) => [key.toLowerCase(), value]));
  for (const name of names) {
    const value = lower.get(name.toLowerCase());
    if (value !== undefined && value !== null && value !== "") return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
};

function jsonHit(line: string): LogHit | null {
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  // Vercel log drains put the request under "proxy".
  if (record.proxy && typeof record.proxy === "object") record = { ...record, ...(record.proxy as Record<string, unknown>) };
  const ip = pick(record, ["ClientIP", "clientIp", "remote_addr", "ip", "client_ip", "c-ip"]);
  const userAgent = pick(record, ["ClientRequestUserAgent", "userAgent", "user_agent", "http_user_agent", "ua"]);
  const target = pick(record, ["ClientRequestURI", "ClientRequestPath", "path", "request_uri", "uri", "url"]);
  const status = pick(record, ["EdgeResponseStatus", "statusCode", "status", "response_status", "OriginResponseStatus"]);
  const time = pick(record, ["EdgeStartTimestamp", "timestamp", "time", "time_iso8601", "date"]);
  if (typeof userAgent !== "string" || target === undefined) return null;
  let pathPart = String(target);
  try {
    if (/^https?:\/\//i.test(pathPart)) pathPart = new URL(pathPart).pathname;
  } catch {}
  return { ip: String(ip ?? ""), time: jsonTime(time), path: pathPart.split("?")[0] || "/", status: Number(status ?? 0) || 0, userAgent };
}

/** Reads log lines one at a time; W3C logs need their #Fields line, so this keeps state. */
export class LogReader {
  private fields: string[] | null = null;
  read = 0;
  understood = 0;

  line(raw: string): LogHit | null {
    const line = raw.trim();
    if (!line) return null;
    if (line.startsWith("#")) {
      if (/^#Fields:/i.test(line)) this.fields = line.replace(/^#Fields:\s*/i, "").split(/\s+/);
      return null;
    }
    this.read++;
    const hit = line.startsWith("{") ? jsonHit(line) : this.fields ? this.w3c(line) : this.combined(line);
    if (hit) this.understood++;
    return hit;
  }

  private combined(line: string): LogHit | null {
    const match = COMBINED.exec(line);
    if (!match) return null;
    let target = match[3];
    try {
      if (/^https?:\/\//i.test(target)) target = new URL(target).pathname;
    } catch {}
    return { ip: match[1], time: clfTime(match[2]), path: target.split("?")[0] || "/", status: Number(match[4]), userAgent: (match[5] ?? "").replace(/\\"/g, '"') };
  }

  private w3c(line: string): LogHit | null {
    const values = line.split(/\t|\s+/);
    const field = (name: string) => {
      const index = this.fields!.findIndex((item) => item.toLowerCase() === name);
      return index === -1 ? undefined : values[index];
    };
    const userAgent = field("cs(user-agent)");
    const target = field("cs-uri-stem");
    if (!userAgent || !target) return null;
    const date = field("date");
    const time = field("time");
    const decode = (text: string) => {
      try {
        return decodeURIComponent(text.replace(/\+/g, " "));
      } catch {
        return text;
      }
    };
    return {
      ip: field("c-ip") ?? "",
      time: date && time ? jsonTime(`${date}T${time}Z`) : null,
      path: target,
      status: Number(field("sc-status") ?? 0) || 0,
      // CloudFront encodes the user agent twice.
      userAgent: decode(decode(userAgent)),
    };
  }
}

/** The crawler a user agent names, or null for anything else (visitors, other bots). */
export function crawlerFor(userAgent: string): CrawlerInfo | null {
  for (const crawler of LOG_CRAWLERS) {
    const escaped = crawler.token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|[^a-z0-9-])${escaped}($|[^a-z0-9-])`, "i").test(userAgent)) return crawler;
  }
  return null;
}

/* ---------- Addresses ---------- */

/** An IPv4 or IPv6 address as a number, with its bit length; null if it isn't one. */
export function ipValue(ip: string): { value: bigint; bits: 32 | 128 } | null {
  const text = ip.trim().replace(/^\[|\]$/g, "").split("%")[0];
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    if (parts.some((part) => part > 255)) return null;
    return { value: parts.reduce((sum, part) => (sum << 8n) + BigInt(part), 0n), bits: 32 };
  }
  if (!text.includes(":")) return null;
  // IPv4-mapped IPv6 (::ffff:1.2.3.4) counts as the IPv4 address.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(text);
  if (mapped) return ipValue(mapped[1]);
  const [head, tail] = text.split("::");
  if (text.split("::").length > 2) return null;
  const left = head ? head.split(":") : [];
  const right = tail !== undefined && tail ? tail.split(":") : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (tail === undefined && missing !== 0)) return null;
  const groups = [...left, ...Array(tail === undefined ? 0 : missing).fill("0"), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) return null;
  return { value: groups.reduce((sum, group) => (sum << 16n) + BigInt(parseInt(group, 16)), 0n), bits: 128 };
}

export type Range = { value: bigint; bits: 32 | 128; prefix: number };

export function parseRange(cidr: string): Range | null {
  const [address, length] = cidr.trim().split("/");
  const ip = ipValue(address);
  if (!ip) return null;
  const prefix = length === undefined ? ip.bits : Number(length);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > ip.bits) return null;
  return { ...ip, prefix };
}

export function inRanges(ip: string, ranges: Range[]) {
  const address = ipValue(ip);
  if (!address) return false;
  return ranges.some((range) => {
    if (range.bits !== address.bits) return false;
    const shift = BigInt(range.bits - range.prefix);
    return address.value >> shift === range.value >> shift;
  });
}

/** The published lists as { prefixes: [{ ipv4Prefix | ipv6Prefix }] }. */
export function rangesFromList(json: unknown): Range[] {
  const prefixes = (json as { prefixes?: { ipv4Prefix?: string; ipv6Prefix?: string }[] })?.prefixes ?? [];
  return prefixes.map((item) => parseRange(item.ipv4Prefix ?? item.ipv6Prefix ?? "")).filter((range): range is Range => range !== null);
}

const RANGES_CACHE = path.join("cache", "crawler-ranges.json");
const RANGES_MAX_AGE_MS = 7 * 86_400_000;

/**
 * Each crawler's published addresses, by token. Kept in cache/ for a week.
 * A list that can't be fetched is left out, so its crawler is "by name only".
 */
export async function loadRanges(workspace: string, options: { fetcher?: typeof fetch; now?: Date; offline?: boolean } = {}) {
  const now = options.now ?? new Date();
  const file = path.join(workspace, RANGES_CACHE);
  let cached: { fetchedAt: string; lists: Record<string, unknown> } | null = null;
  try {
    cached = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  const fresh = cached && now.getTime() - Date.parse(cached.fetchedAt) < RANGES_MAX_AGE_MS;
  const lists: Record<string, unknown> = fresh || options.offline ? { ...(cached?.lists ?? {}) } : {};
  const failed: string[] = [];
  if (!fresh && !options.offline) {
    const fetcher = options.fetcher ?? fetch;
    const urls = [...new Set(LOG_CRAWLERS.flatMap((crawler) => crawler.ranges ?? []))];
    await Promise.all(
      urls.map(async (url) => {
        try {
          const response = await fetcher(url, { signal: AbortSignal.timeout(20_000), headers: { Accept: "application/json" } });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          lists[url] = await response.json();
        } catch {
          failed.push(url);
          if (cached?.lists[url]) lists[url] = cached.lists[url];
        }
      }),
    );
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ fetchedAt: now.toISOString(), lists }));
  }
  const byToken = new Map<string, Range[]>();
  for (const crawler of LOG_CRAWLERS) {
    const ranges = (crawler.ranges ?? []).flatMap((url) => (lists[url] ? rangesFromList(lists[url]) : []));
    if (ranges.length) byToken.set(crawler.token, ranges);
  }
  return { byToken, failed };
}

/* ---------- The report ---------- */

export type CrawlerRow = {
  token: string;
  name: string;
  owner: string;
  kind: CrawlerKind;
  requests: number;
  verified: number;
  notFromItsAddresses: number;
  byNameOnly: number;
  status: { ok: number; redirect: number; clientError: number; serverError: number };
  pages: { path: string; requests: number; errors: number }[];
  firstSeen: string | null;
  lastSeen: string | null;
};

export type CrawlerReport = {
  createdAt: string;
  files: string[];
  lines: number;
  understood: number;
  from: string | null;
  to: string | null;
  crawlerRequests: number;
  crawlers: CrawlerRow[];
  /** Lists that couldn't be fetched this time. */
  listsMissing: string[];
  /** Fetches of the files written for AI and agents (llms.txt, llms-full.txt, Markdown copies), by anyone; older reports have none. */
  agentFiles?: AgentFileRow[];
};

export type AgentFileRow = { file: string; requests: number; ok: number; who: { name: string; requests: number }[] };

/** Which of the files for AI and agents an address is, or null. */
export function agentFileOf(address: string): string | null {
  const pathname = address.split(/[?#]/)[0].toLowerCase();
  if (pathname === "/llms.txt") return "/llms.txt";
  if (pathname === "/llms-full.txt") return "/llms-full.txt";
  if (pathname.endsWith(".md")) return "Markdown copies (*.md)";
  return null;
}

const TOOL = /bot|crawl|spider|agent|fetch|python|curl|wget|node|undici|go-http|axios|httpx|okhttp|java|ruby|php|openai|anthropic|claude|gpt|perplexity|cohere|mistral|llm/i;

/** Who sent a request, briefly: the crawler's token, else the tool's own name (curl, python-requests), else "browsers and others". */
export function requesterOf(userAgent: string): string {
  const crawler = crawlerFor(userAgent);
  if (crawler) return crawler.token;
  const products = [...userAgent.matchAll(/([A-Za-z][\w.-]*)\/[\w.]+/g)].map((match) => match[1]).filter((name) => !/^(Mozilla|AppleWebKit|Chrome|Safari|Gecko|Firefox|Version|Mobile|Edg|OPR)$/i.test(name));
  const tool = products.find((name) => TOOL.test(name)) ?? userAgent.match(/compatible;\s*([^;/)]+)/i)?.[1]?.trim();
  if (tool && TOOL.test(`${tool} ${userAgent}`)) return tool.slice(0, 40);
  return userAgent.trim() ? "browsers and others" : "no user agent";
}

const AGENT_FILES = ["/llms.txt", "/llms-full.txt", "Markdown copies (*.md)"];

/** Counts fetches of the files for AI and agents. Exported for tests. */
export function newFileTally() {
  const rows = new Map<string, { requests: number; ok: number; who: Map<string, number> }>();
  return {
    add(hit: LogHit) {
      const file = agentFileOf(hit.path);
      if (!file) return;
      const row = rows.get(file) ?? { requests: 0, ok: 0, who: new Map<string, number>() };
      row.requests++;
      if (hit.status >= 200 && hit.status < 300) row.ok++;
      const name = requesterOf(hit.userAgent);
      row.who.set(name, (row.who.get(name) ?? 0) + 1);
      rows.set(file, row);
    },
    finish(): AgentFileRow[] {
      return AGENT_FILES.flatMap((file) => {
        const row = rows.get(file);
        if (!row) return [];
        const who = [...row.who.entries()].map(([name, requests]) => ({ name, requests })).sort((a, b) => b.requests - a.requests || a.name.localeCompare(b.name));
        return [{ file, requests: row.requests, ok: row.ok, who }];
      });
    },
  };
}

const TOP_PAGES = 15;

/** Counts crawler requests from a stream of lines. Exported for tests. */
export function newTally() {
  const rows = new Map<string, CrawlerRow & { pageMap: Map<string, { requests: number; errors: number }> }>();
  let from: string | null = null;
  let to: string | null = null;
  return {
    add(hit: LogHit, crawler: CrawlerInfo, verdict: "verified" | "not" | "name") {
      let row = rows.get(crawler.token);
      if (!row) {
        rows.set(
          crawler.token,
          (row = {
            token: crawler.token,
            name: crawler.name,
            owner: crawler.owner,
            kind: crawler.kind,
            requests: 0,
            verified: 0,
            notFromItsAddresses: 0,
            byNameOnly: 0,
            status: { ok: 0, redirect: 0, clientError: 0, serverError: 0 },
            pages: [],
            firstSeen: null,
            lastSeen: null,
            pageMap: new Map(),
          }),
        );
      }
      row.requests++;
      if (verdict === "verified") row.verified++;
      else if (verdict === "not") row.notFromItsAddresses++;
      else row.byNameOnly++;
      const bucket = hit.status >= 500 ? "serverError" : hit.status >= 400 ? "clientError" : hit.status >= 300 ? "redirect" : "ok";
      row.status[bucket]++;
      const page = row.pageMap.get(hit.path) ?? { requests: 0, errors: 0 };
      page.requests++;
      if (hit.status >= 400) page.errors++;
      row.pageMap.set(hit.path, page);
      if (hit.time) {
        if (!row.firstSeen || hit.time < row.firstSeen) row.firstSeen = hit.time;
        if (!row.lastSeen || hit.time > row.lastSeen) row.lastSeen = hit.time;
        if (!from || hit.time < from) from = hit.time;
        if (!to || hit.time > to) to = hit.time;
      }
    },
    finish() {
      const order: Record<CrawlerKind, number> = { search: 0, user: 1, training: 2 };
      const crawlers = [...rows.values()]
        .map(({ pageMap, ...row }) => ({
          ...row,
          pages: [...pageMap.entries()]
            .map(([pagePath, counts]) => ({ path: pagePath, ...counts }))
            .sort((a, b) => b.requests - a.requests || a.path.localeCompare(b.path))
            .slice(0, TOP_PAGES),
        }))
        .sort((a, b) => order[a.kind] - order[b.kind] || b.requests - a.requests);
      return { crawlers, from, to };
    },
    /** For time ranges of lines that aren't crawlers: the log's whole span. */
    seen(time: string | null) {
      if (!time) return;
      if (!from || time < from) from = time;
      if (!to || time > to) to = time;
    },
  };
}

async function* linesOf(file: string) {
  const raw = file === "-" ? process.stdin : fs.createReadStream(file);
  const stream = file.endsWith(".gz") ? (raw as Readable).pipe(createGunzip()) : raw;
  yield* readline.createInterface({ input: stream, crlfDelay: Infinity });
}

export async function crawlerReport(workspace: string, files: string[], options: { fetcher?: typeof fetch; now?: Date; offline?: boolean } = {}): Promise<CrawlerReport> {
  const now = options.now ?? new Date();
  const { byToken, failed } = await loadRanges(workspace, options);
  const reader = new LogReader();
  const tally = newTally();
  const fileTally = newFileTally();
  let crawlerRequests = 0;
  for (const file of files) {
    for await (const line of linesOf(file)) {
      const hit = reader.line(line);
      if (!hit) continue;
      tally.seen(hit.time);
      fileTally.add(hit);
      const crawler = crawlerFor(hit.userAgent);
      if (!crawler) continue;
      crawlerRequests++;
      const ranges = byToken.get(crawler.token);
      tally.add(hit, crawler, ranges ? (inRanges(hit.ip, ranges) ? "verified" : "not") : "name");
    }
  }
  const { crawlers, from, to } = tally.finish();
  return {
    createdAt: now.toISOString(),
    files: files.map((file) => (file === "-" ? "standard input" : path.basename(file))),
    lines: reader.read,
    understood: reader.understood,
    from,
    to,
    crawlerRequests,
    crawlers,
    listsMissing: failed,
    agentFiles: fileTally.finish(),
  };
}

/** The report's lines on the files for AI and agents: who fetched them, by anyone. */
function agentFileLines(report: CrawlerReport) {
  const rows = report.agentFiles ?? [];
  const out = ["## Files for AI and agents", ""];
  if (!rows.length) {
    out.push("Nothing fetched /llms.txt, /llms-full.txt or a Markdown copy (*.md) in these logs.");
    return out;
  }
  out.push("Who fetched the files written for AI and agents (anyone, not only the crawlers above):", "", "| File | Requests | OK | Who |", "|---|---:|---:|---|");
  for (const row of rows) {
    const who = row.who.slice(0, 8).map((item) => `${item.name} ${item.requests}`);
    if (row.who.length > 8) who.push(`${row.who.length - 8} more`);
    out.push(`| ${row.file} | ${row.requests} | ${row.ok} | ${who.join(", ")} |`);
  }
  return out;
}

const KIND_TEXT: Record<CrawlerKind, string> = { search: "Search", user: "Reading for a person", training: "Training" };

export function crawlerMarkdown(report: CrawlerReport) {
  const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "?");
  const out = [`# AI crawler report, ${day(report.createdAt)}`, ""];
  out.push(
    `From ${report.files.join(", ")}: ${report.lines} lines, ${report.understood} understood, covering ${day(report.from)} to ${day(report.to)}. ` +
      `${report.crawlerRequests} requests came from the crawlers below; everything else (visitors and other bots) is left out.`,
    "",
  );
  if (report.lines && report.understood < report.lines * 0.5) out.push(`Most lines weren't understood: this reads Apache and nginx combined logs, W3C logs (IIS, CloudFront) and JSON lines (Cloudflare, Vercel).`, "");
  if (!report.crawlers.length) {
    out.push("No search or AI crawler appears in these logs.", "", ...agentFileLines(report));
    return `${out.join("\n")}\n`;
  }
  out.push("| Crawler | Owner | For | Requests | Verified | Not from its addresses | By name only | OK | Redirects | 4xx | 5xx | Last seen |", "|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|");
  for (const row of report.crawlers) {
    out.push(
      `| ${row.token} (${row.name}) | ${row.owner} | ${KIND_TEXT[row.kind]} | ${row.requests} | ${row.verified} | ${row.notFromItsAddresses} | ${row.byNameOnly} | ${row.status.ok} | ${row.status.redirect} | ${row.status.clientError} | ${row.status.serverError} | ${day(row.lastSeen)} |`,
    );
  }
  out.push(
    "",
    "Verified: from the addresses the crawler's owner publishes. Not from its addresses: it used the crawler's name but came from somewhere else, usually a fake. By name only: the owner publishes no addresses, so the name can't be checked.",
  );
  const blocked = report.crawlers.filter((row) => row.status.clientError + row.status.serverError > 0 && row.verified + row.byNameOnly > 0);
  if (blocked.length) {
    out.push("", "## Errors crawlers got", "");
    for (const row of blocked) {
      const pages = row.pages.filter((page) => page.errors).slice(0, 5);
      out.push(`- ${row.token}: ${row.status.clientError} client errors, ${row.status.serverError} server errors${pages.length ? ` (${pages.map((page) => `${page.path} ${page.errors}`).join(", ")})` : ""}`);
    }
  }
  out.push("", ...agentFileLines(report));
  for (const row of report.crawlers) {
    out.push("", `## ${row.token}: pages fetched most`, "");
    for (const page of row.pages) out.push(`- ${page.path}: ${page.requests}${page.errors ? ` (${page.errors} errors)` : ""}`);
  }
  if (report.listsMissing.length) out.push("", `Couldn't fetch ${report.listsMissing.length} published address list(s) this time; those crawlers count as "by name only" unless an earlier copy was kept.`);
  return `${out.join("\n")}\n`;
}

export const CRAWLERS_DIR = "crawlers";

export function saveCrawlerReport(workspace: string, report: CrawlerReport) {
  const dir = path.join(workspace, CRAWLERS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, report.createdAt.slice(0, 10));
  fs.writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(`${base}.md`, crawlerMarkdown(report));
  return { json: `${base}.json`, markdown: `${base}.md` };
}
