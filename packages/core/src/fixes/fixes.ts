import fs from "node:fs";
import path from "node:path";
import { latestAudit, type AuditResult } from "../audit/audit.ts";
import { SEVERITIES } from "../audit/checks.ts";
import type { CrawledPage } from "../audit/crawl.ts";
import { matchKey, RULES } from "../audit/order.ts";
import { noindexOf } from "../audit/page.ts";
import { latestCrawl } from "../audit/store.ts";
import { buildLlms } from "../llms/build.ts";
import { allPublished } from "../publishing/publish.ts";
import { repoSnapshot, repoTokens, sendChangesToRepo, type RepoChange, type RepoSnapshot, type RepoTokens } from "../publishing/repo.ts";
import { readablePage } from "../safe-fetch.ts";
import type { Fetcher } from "../site.ts";
import { localDay } from "../tracking/run.ts";
import { appendLog } from "../workspace/files.ts";
import { slugify } from "../workspace/sources.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { breadcrumbJsonLd, faqFrom, faqJsonLd, markdownHeader, pageFile, redirectFor, redirectLines, redirectsChange, servedFolder, setHead, setHeader } from "./site-files.ts";

/**
 * A fix a day. The latest audit's findings, most severe first and one
 * page at a time, become a queue. Each day one goes out: plain steps
 * with the exact change (a suggested title and description, the
 * structured data to paste, a ready robots.txt or sitemap.xml), or a
 * draft pull request when it's a file the site's repository serves as
 * it is. A later audit that no longer finds it marks it done.
 */

export const FIXES_DIR = "fixes";
const FIXES_FILE = path.join(FIXES_DIR, "fixes.json");
const PAGES_PER_FINDING = 20;

export type FixItem = { id: string; finding: string; severity: string; title: string; why: string; how: string; url: string | null; detail: string | null };
export type FixRecord = FixItem & {
  status: "open" | "sent" | "done" | "dismissed";
  foundAt: string;
  sentAt?: string;
  delivery?: { kind: "steps" | "pull request"; file: string; pullRequest?: string | null; branch?: string };
  doneAt?: string;
  /** The day of the audit that no longer found it, once it was marked done or sent: the fix worked. */
  confirmedAt?: string;
  /** The day of an audit that still found it after it was marked done: it's open again. */
  reopenedAt?: string;
};
type FixesFile = { format: 1; audit: string | null; fixes: FixRecord[] };

export function loadFixes(workspace: string): FixesFile {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(workspace, FIXES_FILE), "utf8")) as FixesFile;
    return { format: 1, audit: data.audit ?? null, fixes: data.fixes ?? [] };
  } catch {
    return { format: 1, audit: null, fixes: [] };
  }
}

function saveFixes(workspace: string, data: FixesFile) {
  fs.mkdirSync(path.join(workspace, FIXES_DIR), { recursive: true });
  fs.writeFileSync(path.join(workspace, FIXES_FILE), `${JSON.stringify(data, null, 2)}\n`);
}

/** The latest audit's file name (YYYY-MM-DD.json) and contents, or null. */
/**
 * The queue, in the audit's order of what is at stake: one fix per
 * site-wide item and per template (fixed once for all its pages), one
 * per page for the rest. An older audit without an order: most severe
 * first.
 */
export function fixQueue(audit: Pick<AuditResult, "findings" | "order">): FixItem[] {
  if (audit.order) {
    const severity = new Map(audit.findings.map((finding) => [finding.id, finding.severity]));
    const items: FixItem[] = [];
    // A rewrite of a page's text goes to the content plan as a refresh, never here: nothing is listed twice.
    for (const item of audit.order.items.filter((entry) => entry.effort !== "rewrite")) {
      const base = { finding: item.finding, severity: severity.get(item.finding) ?? "medium", title: item.title, why: item.why ?? "", how: item.fix ?? "" };
      if (item.scope === "site" || !item.pages.length) items.push({ ...base, id: item.finding, url: null, detail: null });
      else if (item.scope === "template") items.push({ ...base, id: item.id, url: null, detail: `${item.pages.length} pages under ${item.template!.replace("*", "")}, sharing a template` });
      else for (const page of item.pages.slice(0, PAGES_PER_FINDING)) items.push({ ...base, id: `${item.finding}:${page.url}`, url: page.url, detail: page.detail ?? null });
    }
    return items;
  }
  const order = (severity: string) => {
    const index = SEVERITIES.indexOf(severity as never);
    return index === -1 ? SEVERITIES.length : index;
  };
  const items: FixItem[] = [];
  const findings = [...audit.findings].filter((finding) => RULES[finding.id]?.effort !== "rewrite").map((finding, index) => ({ finding, index })).sort((a, b) => order(a.finding.severity) - order(b.finding.severity) || a.index - b.index);
  for (const { finding } of findings) {
    const base = { finding: finding.id, severity: finding.severity, title: finding.title, why: finding.why ?? "", how: finding.fix ?? "" };
    const pages = (finding.pages ?? []) as { url: string; detail?: string }[];
    if (finding.scope === "site" || !pages.length) items.push({ ...base, id: finding.id, url: null, detail: null });
    else for (const page of pages.slice(0, PAGES_PER_FINDING)) items.push({ ...base, id: `${finding.id}:${page.url}`, url: page.url, detail: page.detail ?? null });
  }
  return items;
}

/**
 * Brings fixes.json up to date with the latest audit: new findings join
 * the queue; ones sent (or still open) that the audit no longer finds are
 * done; the file follows the audit's order, so the next fix is the one
 * with the most at stake.
 */
export function syncFixes(workspace: string, now = new Date()) {
  const audit = latestAudit(workspace);
  const data = loadFixes(workspace);
  if (!audit) return { data, added: 0, done: 0 };
  const queue = fixQueue(audit.result);
  const ids = new Set(queue.map((item) => item.id));
  // A fix is done only when its fault is gone, not when it moved (a page's fix now part of a template's, say).
  const found = new Map((audit.result.findings ?? []).map((finding) => [finding.id, (finding.pages ?? []).map((page) => page.url)]));
  const stillThere = (record: FixRecord) => {
    const pages = found.get(record.finding);
    if (!pages) return false;
    if (record.id === record.finding) return true;
    const template = record.id.match(/:template:(\/[^*]*)\*$/)?.[1];
    if (template) return pages.some((url) => { try { return new URL(url).pathname.startsWith(template); } catch { return false; } });
    return record.url ? pages.includes(record.url) : true;
  };
  const auditDay = audit.name.slice(0, 10);
  let done = 0;
  // Only an audit newer than the one the queue came from can say a fix landed, or that one marked done didn't.
  const newer = Boolean(data.audit && data.audit < audit.name);
  if (newer) {
    for (const record of data.fixes) {
      if (ids.has(record.id) || stillThere(record)) continue;
      if (record.status === "sent" || record.status === "open") {
        record.status = "done";
        record.doneAt = auditDay;
        record.confirmedAt = auditDay;
        done++;
      } else if (record.status === "done" && !record.confirmedAt) {
        // Marked done by hand, and this audit agrees.
        record.confirmedAt = auditDay;
      }
    }
  }
  // An open fix the queue now makes another way (its page is part of a template's fix, say) gives way to that one.
  data.fixes = data.fixes.filter((record) => record.status !== "open" || ids.has(record.id));
  let added = 0;
  for (const item of queue) {
    const record = data.fixes.find((existing) => existing.id === item.id);
    if (record?.status === "open") Object.assign(record, item);
    if (!record) {
      data.fixes.push({ ...item, status: "open", foundAt: auditDay });
      added++;
    } else if (record.status === "done" && newer) {
      // Back again (or marked done, and a later audit still finds it): it needs fixing again.
      Object.assign(record, item, { status: "open", foundAt: auditDay, reopenedAt: auditDay });
      delete record.doneAt;
      delete record.confirmedAt;
      added++;
    }
  }
  const position = new Map(queue.map((item, index) => [item.id, index]));
  data.fixes.sort((a, b) => (position.get(a.id) ?? queue.length) - (position.get(b.id) ?? queue.length));
  data.audit = audit.name;
  saveFixes(workspace, data);
  appendLog(workspace, { command: "fixes", audit: audit.name, added, done }, now);
  return { data, added, done };
}

/* ---------- Making one fix ---------- */

export type Suggest = (page: { url: string; title: string; description: string; headings: string[]; text: string }, brand: string) => Promise<{ title: string; description: string; costUsd: number }>;

/** Without a model: the page's main heading for the title, its opening sentences for the description. */
export function plainSuggestion(page: { title: string; headings: string[]; text: string }, brand: string) {
  const heading = (page.headings[0] || page.title || brand).trim();
  const title = (heading.length + brand.length + 3 <= 60 && !heading.toLowerCase().includes(brand.toLowerCase()) ? `${heading} | ${brand}` : heading).slice(0, 60).trim();
  let description = "";
  for (const sentence of page.text.split(/(?<=[.!?])\s+/)) {
    if (sentence.length < 25) continue;
    if ((description + " " + sentence).trim().length > 155) break;
    description = `${description} ${sentence}`.trim();
  }
  return { title, description: description || page.text.slice(0, 150).trim() };
}

function sitemapXml(audit: AuditResult, extra: string[]) {
  const urls = new Set<string>();
  for (const page of (audit as AuditResult & { pages?: { url: string; status: number; labels?: string[] }[] }).pages ?? []) {
    if (page.status === 200 && !(page.labels ?? []).some((label) => /noindex|canonical points/i.test(label))) urls.add(page.url);
  }
  for (const url of extra) urls.add(url);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...urls].sort().map((url) => `  <url><loc>${url.replace(/&/g, "&amp;")}</loc></url>`).join("\n")}\n</urlset>\n`;
}

const fence = (language: string, text: string) => `\`\`\`${language}\n${text.trimEnd()}\n\`\`\``;
const jsonLdBlock = (value: unknown) => `<script type="application/ld+json">\n${JSON.stringify(value, null, 2)}\n</script>`;
const DESCRIPTION_KEYS = ["description", "excerpt", "summary", "metaDescription", "meta_description"];
/** Most templates add the brand after the title; the page's own part without it. */
const withoutBrand = (title: string, brand: string) => title.replace(new RegExp(`\\s*[|\\-–—:·]\\s*${brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i"), "").trim();
const cut = (text: string, max: number) => (text.length <= max ? text : text.slice(0, max + 1).replace(/\s+\S*$/, "").trim());

/**
 * The title to put in a Markdown page's header. When the site's template
 * adds to it (" | Brand"), the header gets the page's own part, short
 * enough that the whole title stays within 60 characters. Null when the
 * template's addition leaves too little room, or nothing would change.
 */
export function headerTitle(shown: string, current: string, suggested: string, brand: string): string | null {
  let value = suggested.trim();
  if (current && shown && shown !== current && shown.toLowerCase().includes(current.toLowerCase())) {
    const room = 60 - (shown.length - current.length);
    if (room < 20) return null;
    value = cut(withoutBrand(value, brand), room);
  } else {
    value = cut(value, 60);
  }
  return value && value !== current ? value : null;
}

export type MakeFixOptions = {
  now?: Date;
  /** Reads a page live, for its current title and text when the crawl on file doesn't have it. */
  fetcher?: Fetcher;
  suggest?: Suggest | null;
  /** Push the branch and open a draft pull request (the schedule's publish targets include repo). */
  push?: boolean;
  /** The repository host's token for the pull request (a service's own); left out, the environment's. */
  token?: RepoTokens;
  repoFetcher?: typeof fetch;
  /** The site's repository, checked out (a service clones it for the fix); left out, answerkit.yaml's publish: repo. */
  repo?: { path: string; contentDir?: string | null; base?: string | null; format?: "markdown" | "html" } | null;
};

/**
 * The findings makeFix can change in the site's repository as a draft
 * pull request, when the repository has what it changes: robots.txt and
 * sitemap.xml in a static site's folder, a page's title or description
 * in its own file, structured data in a static page's head, and
 * redirects for addresses that no longer work. Anything else goes as
 * steps.
 */
export const REPOSITORY_FIXES: ReadonlySet<string> = new Set([
  "robots-missing",
  "robots-html",
  "robots-error",
  "sitemap-missing",
  "sitemap-broken",
  "not-in-sitemap",
  "structured-data-none",
  "breadcrumbs-missing",
  "faq-markup-missing",
  "broken-pages",
  "title-long",
  "title-missing",
  "title-duplicate",
  "description-missing",
  "description-long",
  "description-duplicate",
]);

/**
 * Makes the next open fix (or the one named): writes fixes/<date>-<name>.md
 * with the exact change, and, when the site's repository is set up, makes
 * the change there as a draft pull request: robots.txt and sitemap.xml in
 * a static site's folder; a page's title or description in its own file
 * (a static HTML file, or a Markdown file's header); structured data in a
 * static page's head; redirects for addresses that no longer work, in the
 * redirects file the site has.
 */
export async function makeFix(workspace: string, options: MakeFixOptions & { id?: string } = {}) {
  const now = options.now ?? new Date();
  const { data } = syncFixes(workspace, now);
  const record = options.id ? data.fixes.find((item) => item.id === options.id) : data.fixes.find((item) => item.status === "open");
  if (!record) return null;
  const audit = latestAudit(workspace)!.result;
  const loaded = loadWorkspace(workspace);
  const brand = loaded.profile.name || "the business";
  const site = audit.site.replace(/\/+$/, "");
  const live = allPublished(workspace).flatMap((item) => (item.live ? [item.live.url] : []));
  let costUsd = 0;
  const change: string[] = [];
  /** A whole file for a static site's folder (robots.txt, sitemap.xml). */
  let file: { path: string; text: string } | null = null;
  /** Files in the repository, changed, and a line on each for the pull request. */
  const edits: RepoChange[] = [];
  const summary: string[] = [];
  /** Other open fixes this one settles (one redirects file covers every broken address). */
  const covers: string[] = [];

  const given = options.repo ? { path: options.repo.path, contentDir: options.repo.contentDir ?? null, base: options.repo.base ?? null, format: options.repo.format ?? ("markdown" as const) } : null;
  const repo = given ?? loaded.settings.publish.repo;
  let snapshot: RepoSnapshot | null = null;
  let repoNote: string | null = null;
  const openRepo = () => {
    if (!snapshot && repo && !repoNote) {
      try {
        snapshot = repoSnapshot(path.resolve(workspace, repo.path), repo.base ?? undefined);
      } catch (error) {
        repoNote = `The repository couldn't be read: ${(error as Error).message}`;
      }
    }
    return snapshot;
  };

  // The crawl on file has every page's title, description, headings and opening lines.
  const crawl = latestCrawl(workspace)?.crawl ?? null;
  const crawled = new Map<string, CrawledPage>();
  for (const page of crawl?.pages ?? []) for (const address of [page.url, page.finalUrl]) if (!crawled.has(matchKey(address))) crawled.set(matchKey(address), page);
  const keptPage = (url: string) => {
    const page = crawled.get(matchKey(url));
    return page?.status === 200 && page.facts ? page : null;
  };
  const pageFacts = async (url = record.url) => {
    if (!url) return null;
    const kept = keptPage(url)?.facts;
    if (kept) return { url, title: kept.titles[0] ?? "", description: kept.descriptions[0] ?? "", headings: [...kept.h1, ...(kept.headings ?? []).map((heading) => heading.text)], text: kept.opening || kept.visibleText || "", h1: kept.h1[0] ?? "" };
    if (!options.fetcher) return null;
    try {
      const page = await options.fetcher(url);
      const read = readablePage(page.html, 4000);
      return { url, ...read, h1: page.html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim() ?? "" };
    } catch {
      return null;
    }
  };
  const seenOf = (url: string) => {
    const kept = keptPage(url)?.facts;
    return kept ? { title: kept.titles[0] ?? "", h1: kept.h1[0] ?? "" } : null;
  };
  /** The pages a template's fix covers. */
  const templatePages = () => audit.order?.items.find((item) => item.id === record.id)?.pages.map((page) => page.url) ?? [];
  /** Adds a structured data block to each page's own file, on a static site. */
  const addToHeads = (blocks: { url: string; json: unknown }[], what: string) => {
    if (repo?.format !== "html" || !openRepo()) return;
    for (const block of blocks.slice(0, 50)) {
      const seen = seenOf(block.url);
      const found = seen && pageFile(snapshot!, block.url, seen, { format: "html", contentDir: repo.contentDir });
      const updated = found && setHead(found.text, { jsonLd: block.json });
      if (found && updated) {
        edits.push({ path: found.file, text: updated });
        summary.push(`\`${found.file}\`: ${what} added to its head.`);
      }
    }
    if (!edits.length) repoNote ??= "The pages' own files weren't found for sure in the repository, so this goes as steps.";
  };

  switch (record.finding) {
    case "robots-missing":
    case "robots-html":
    case "robots-error": {
      const text = `User-agent: *\nAllow: /\n\nSitemap: ${site}/sitemap.xml\n`;
      change.push("Serve this as a plain-text file at /robots.txt:", "", fence("text", text));
      file = { path: "robots.txt", text };
      break;
    }
    case "llms-missing":
    case "llms-format":
    case "llms-dead-links":
    case "llms-stale":
    case "llms-disagrees": {
      // One file, kept current by its own step (and its own pull request), so the fix is to run it.
      const built = await buildLlms(workspace);
      change.push(
        "Run `npx answerkit llms`: it writes llms.txt from the latest crawl and facts.md, checks every link, and says where each line comes from (llms/report.md). With `publish: repo:` set, `npx answerkit llms --send` sends it to the site's repository as a draft pull request, and the daily run keeps it current. As it would be today:",
        "",
        fence("markdown", built.text),
      );
      break;
    }
    case "sitemap-missing":
    case "sitemap-broken":
    case "not-in-sitemap": {
      const text = sitemapXml(audit, live);
      change.push("Serve this at /sitemap.xml (it lists every page the audit found that should be indexed, and the published pieces), and name it in robots.txt with `Sitemap: " + site + "/sitemap.xml`:", "", fence("xml", text));
      file = { path: "sitemap.xml", text };
      break;
    }
    case "structured-data-none": {
      const json = { "@context": "https://schema.org", "@type": "Organization", name: brand, url: loaded.profile.site || site, ...(loaded.profile.summary ? { description: loaded.profile.summary } : {}) };
      change.push(`Add this to the <head> of ${record.url ?? "the home page"}; add "logo" and "sameAs" (links to the official profiles) if you have them:`, "", fence("html", jsonLdBlock(json)));
      addToHeads([{ url: record.url ?? `${site}/`, json }], "the organisation's structured data");
      break;
    }
    case "breadcrumbs-missing": {
      const urls = record.url ? [record.url] : templatePages();
      const nameOf = (address: string) => {
        const kept = keptPage(address)?.facts;
        return kept ? kept.h1[0] || withoutBrand(kept.titles[0] ?? "", brand) || null : null;
      };
      const blocks = urls.flatMap((url) => {
        const json = breadcrumbJsonLd(url, nameOf, brand);
        return json ? [{ url, json }] : [];
      });
      if (!blocks.length) {
        change.push(record.how);
        break;
      }
      change.push(
        record.url
          ? `Add this to the <head> of ${record.url}: the path from the home page down, each level named as its page names itself:`
          : `Add a block like this to the template of these pages (this one is for ${blocks[0].url}), each level named as its page names itself:`,
        "",
        fence("html", jsonLdBlock(blocks[0].json)),
      );
      addToHeads(blocks, "breadcrumb markup");
      break;
    }
    case "faq-markup-missing": {
      if (!record.url) {
        change.push(record.how);
        break;
      }
      // The questions and answers exactly as the page shows them: from its own file on a static site, else the live page.
      let html: string | null = null;
      const seen = seenOf(record.url);
      const own = repo?.format === "html" && seen && openRepo() ? pageFile(snapshot!, record.url, seen, { format: "html", contentDir: repo.contentDir }) : null;
      if (own) html = own.text;
      else if (options.fetcher) {
        try {
          html = (await options.fetcher(record.url)).html;
        } catch {
          html = null;
        }
      }
      const items = html ? faqFrom(html) : [];
      if (items.length < 2) {
        change.push(record.how);
        break;
      }
      const json = faqJsonLd(items);
      change.push(`Add this to the <head> of ${record.url}: each question and its answer as the page shows them. Change it whenever the answers on the page change.`, "", fence("html", jsonLdBlock(json)));
      addToHeads([{ url: record.url, json }], `FAQ markup (${items.length} questions)`);
      break;
    }
    case "broken-pages": {
      const broken = ((audit.findings.find((finding) => finding.id === "broken-pages")?.pages ?? []) as { url: string; detail?: string }[]).filter((page) => {
        try {
          return new URL(page.url).origin === new URL(site).origin && !new URL(page.url).search;
        } catch {
          return false;
        }
      });
      const livePaths = (crawl?.pages ?? []).filter((page) => page.status === 200 && page.facts && !noindexOf(page.facts, page.xRobotsTag)).map((page) => new URL(page.finalUrl).pathname);
      const redirects = broken.flatMap((page) => {
        const from = new URL(page.url).pathname;
        const to = redirectFor(from, livePaths);
        return to ? [{ from, to }] : [];
      });
      if (!redirects.length) {
        change.push(record.how);
        break;
      }
      change.push("Send each address that no longer works to the page that took its place, with a permanent (301) redirect, then change the site's own links to point to the new address:", "", ...redirects.map((item) => `- ${item.from} → ${item.to}`));
      const left = broken.filter((page) => !redirects.some((item) => item.from === new URL(page.url).pathname));
      if (left.length) change.push("", "No live page fits these; restore them, or remove the links to them and their sitemap entries:", "", ...left.map((page) => `- ${page.url}${page.detail ? ` (${page.detail})` : ""}`));
      const made = repo && openRepo() ? redirectsChange(snapshot!, redirects, repo.format === "html" ? servedFolder(repo.contentDir) : null) : null;
      if (made) {
        edits.push({ path: made.path, text: made.text });
        summary.push(`\`${made.path}\`: ${made.added.length} permanent redirect${made.added.length === 1 ? "" : "s"}, first, so no catch-all rule comes before them.`);
      } else {
        const lines = redirectLines(redirects);
        change.push("", "As your host writes them:", "", "Netlify or Cloudflare Pages (`_redirects`):", "", fence("text", lines.netlify), "", "Vercel (`vercel.json`):", "", fence("json", lines.vercel), "", "Apache (`.htaccess`):", "", fence("apache", lines.apache), "", "Nginx:", "", fence("nginx", lines.nginx));
        if (repo && snapshot) repoNote ??= "The repository has no redirects file (`_redirects`, `netlify.toml`, `vercel.json` or `.htaccess`), so this goes as steps.";
      }
      const redirected = new Set(redirects.map((item) => item.from));
      covers.push(...data.fixes.filter((other) => other.finding === "broken-pages" && other.id !== record.id && other.url && redirected.has(new URL(other.url).pathname)).map((other) => other.id));
      break;
    }
    case "title-long":
    case "title-missing":
    case "title-duplicate":
    case "description-missing":
    case "description-long":
    case "description-duplicate":
    case "h1-missing": {
      const page = await pageFacts();
      if (!page) {
        change.push(record.how);
        break;
      }
      let suggestion = plainSuggestion(page, brand);
      if (options.suggest) {
        try {
          const made = await options.suggest(page, brand);
          costUsd += made.costUsd;
          suggestion = { title: made.title || suggestion.title, description: made.description || suggestion.description };
        } catch {}
      }
      const isTitle = record.finding.startsWith("title");
      const isDescription = record.finding.startsWith("description");
      const detail = record.detail ? ` (${record.detail})` : "";
      const current = isTitle
        ? `Its title now: "${page.title || "(none)"}"${detail}.`
        : record.finding === "description-missing"
          ? "It has no meta description."
          : isDescription
            ? `Its description now: "${page.description}"${detail}.`
            : "It has no <h1>.";
      change.push(current, "");
      if (record.finding === "h1-missing") change.push(`Add one main heading at the top of the content, such as:`, "", fence("html", `<h1>${suggestion.title.replace(/\s*\|.*$/, "")}</h1>`));
      else if (record.finding === "description-missing") change.push("Add to the page's <head>:", "", fence("html", `<meta name="description" content="${suggestion.description.replace(/"/g, "&quot;")}">`));
      else if (isDescription) change.push("Change the page's description to (about 150 characters, what this page offers in plain words):", "", fence("html", `<meta name="description" content="${suggestion.description.replace(/"/g, "&quot;")}">`));
      else change.push("Change the page's title to (about 60 characters, the main words first):", "", fence("html", `<title>${suggestion.title}</title>`));
      // The page's own file in the repository: its title or description changed there.
      if (record.finding !== "h1-missing" && repo && openRepo()) {
        const found = pageFile(snapshot!, page.url, { title: page.title, h1: page.h1 }, { format: repo.format, contentDir: repo.contentDir });
        if (found?.kind === "html") {
          const updated = setHead(found.text, isTitle ? { title: suggestion.title } : { description: suggestion.description });
          if (updated && updated !== found.text) {
            edits.push({ path: found.file, text: updated });
            summary.push(isTitle ? `\`${found.file}\`: its title, "${page.title}" → "${suggestion.title}".` : `\`${found.file}\`: its description, now "${suggestion.description}".`);
          }
        } else if (found) {
          const header = markdownHeader(found.text) ?? {};
          if (isTitle) {
            const was = typeof header.title === "string" ? header.title : "";
            const value = headerTitle(page.title, was, suggestion.title, brand);
            const updated = value ? setHeader(found.text, { title: value }) : null;
            if (updated) {
              edits.push({ path: found.file, text: updated });
              summary.push(`\`${found.file}\`: the header's title, "${was}" → "${value}"${page.title !== was ? ` (the site's template adds the rest, so the page shows about ${page.title.length - was.length + value!.length} characters)` : ""}.`);
            }
          } else {
            const key = DESCRIPTION_KEYS.find((name) => typeof header[name] === "string") ?? "description";
            const updated = setHeader(found.text, { [key]: suggestion.description });
            if (updated && updated !== found.text) {
              edits.push({ path: found.file, text: updated });
              summary.push(`\`${found.file}\`: the header's ${key}, now "${suggestion.description}".`);
            }
          }
        }
        if (!edits.length) repoNote ??= found ? "The page's file has it in a form Answerkit doesn't change by itself, so this goes as steps." : "The page's own file wasn't found for sure in the repository, so this goes as steps.";
      }
      break;
    }
    default:
      change.push(record.how);
  }

  // Into the site's repository, as a draft pull request.
  let delivery: NonNullable<FixRecord["delivery"]> = { kind: "steps", file: "" };
  if (file && repo?.format === "html") {
    const target = [servedFolder(repo.contentDir), file.path].filter(Boolean).join("/");
    const exists = openRepo()?.files.includes(target);
    edits.push({ path: target, text: file.text });
    summary.push(`${exists ? "Replaces" : "Adds"} \`${target}\`.`);
  }
  if (edits.length && repo && openRepo()) {
    const where = record.url ? `-${slugify(new URL(record.url).pathname, "home").slice(0, 40)}` : record.id.includes(":template:") ? `-${slugify(record.id.split(":template:")[1], "pages").slice(0, 30)}` : "";
    try {
      const sent = await sendChangesToRepo({
        repoPath: snapshot!.root,
        base: repo.base ?? undefined,
        branch: `answerkit/fix-${slugify(record.finding, "fix")}${where}`.slice(0, 90),
        changes: edits,
        message: `Fix: ${record.title}`,
        push: Boolean(options.push),
        pullRequest: {
          title: `Fix: ${record.title}`,
          body: [
            "A fix from Answerkit's site audit.",
            "",
            `- Found: ${record.title}`,
            `- Where: ${record.url ?? record.detail ?? "the whole site"}`,
            `- Why it matters: ${record.why}`,
            "",
            ...summary.map((line) => `- ${line}`),
            "",
            "Merge when it looks right: the next audit checks that it worked.",
          ].join("\n"),
        },
        token: options.token ?? repoTokens(),
        fetcher: options.repoFetcher,
      });
      delivery = { kind: "pull request", file: "", pullRequest: sent.pullRequest?.url ?? sent.compareUrl ?? null, branch: sent.branch };
      change.push("", `Sent as a draft pull request: ${sent.pullRequest?.url ?? `branch ${sent.branch}${sent.pushed ? "" : " (not pushed)"}`}.`, "", ...summary.map((line) => `- ${line}`));
    } catch (error) {
      change.push("", `(It couldn't go to the repository as a pull request: ${(error as Error).message})`);
    }
  } else if (repoNote) {
    change.push("", `(${repoNote})`);
  }

  const day = localDay(now);
  const name = `${day}-${slugify(record.finding, "fix")}${record.url ? `-${slugify(new URL(record.url).pathname, "home").slice(0, 40)}` : ""}.md`;
  const text = [
    `# Fix: ${record.title}`,
    "",
    `- Where: ${record.url ?? record.detail ?? "the whole site"}${record.url && record.detail ? ` (${record.detail})` : ""}`,
    `- How urgent: ${record.severity}`,
    `- From the audit of ${(data.audit ?? "").slice(0, 10)}`,
    "",
    "## Why it matters",
    "",
    record.why,
    "",
    "## The change",
    "",
    ...change,
    "",
    "## Done when",
    "",
    "The next audit (`npx answerkit audit`) no longer lists it; Answerkit then marks it done.",
    "",
  ].join("\n");
  fs.mkdirSync(path.join(workspace, FIXES_DIR), { recursive: true });
  fs.writeFileSync(path.join(workspace, FIXES_DIR, name), text);
  delivery.file = `${FIXES_DIR}/${name}`;
  Object.assign(record, { status: "sent", sentAt: day, delivery });
  for (const id of covers) {
    const other = data.fixes.find((item) => item.id === id);
    if (other?.status === "open") Object.assign(other, { status: "sent", sentAt: day, delivery: { ...delivery } });
  }
  saveFixes(workspace, data);
  appendLog(workspace, { command: "fix", fix: record.id, delivery: delivery.kind, ...(covers.length ? { covers: covers.length } : {}), ...(costUsd ? { spentUsd: Number(costUsd.toFixed(6)) } : {}) }, now);
  return { record, file: path.join(workspace, FIXES_DIR, name), costUsd };
}

/**
 * Marks a fix done, dismissed or open again (brought back) by hand, by
 * its exact id (fixes.json's, as `fixes --json` shows them). One marked
 * done stays done until an audit newer than the queue says otherwise:
 * one that no longer finds it confirms it (confirmedAt), one that still
 * does opens it again (reopenedAt).
 */
export function setFixStatus(workspace: string, id: string, status: "done" | "dismissed" | "open", now = new Date()) {
  const data = loadFixes(workspace);
  const record = data.fixes.find((item) => item.id === id);
  if (!record) return null;
  record.status = status;
  delete record.confirmedAt;
  delete record.reopenedAt;
  if (status === "done") record.doneAt = localDay(now);
  else delete record.doneAt;
  saveFixes(workspace, data);
  return record;
}

/** The fixes whose id starts with what was typed (for a command line, where the ids are long): the exact one alone when there is one. */
export function fixesMatching(workspace: string, typed: string): FixRecord[] {
  const fixes = loadFixes(workspace).fixes;
  const exact = fixes.filter((item) => item.id === typed);
  return exact.length ? exact : typed ? fixes.filter((item) => item.id.startsWith(typed)) : [];
}
