import fs from "node:fs";
import path from "node:path";
import { AUDIT_DIR, type AuditResult } from "../audit/audit.ts";
import { SEVERITIES } from "../audit/checks.ts";
import { allPublished } from "../publishing/publish.ts";
import { publishToRepo } from "../publishing/repo.ts";
import { readablePage } from "../safe-fetch.ts";
import type { Fetcher } from "../site.ts";
import { localDay } from "../tracking/run.ts";
import { appendLog } from "../workspace/files.ts";
import { slugify } from "../workspace/sources.ts";
import { loadWorkspace } from "../workspace/load.ts";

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
    for (const item of audit.order.items) {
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
  const findings = [...audit.findings].map((finding, index) => ({ finding, index })).sort((a, b) => order(a.finding.severity) - order(b.finding.severity) || a.index - b.index);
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
  // Only an audit newer than the one the queue came from can say a fix landed.
  if (data.audit && data.audit < audit.name) {
    for (const record of data.fixes) {
      if ((record.status === "sent" || record.status === "open") && !ids.has(record.id) && !stillThere(record)) {
        record.status = "done";
        record.doneAt = auditDay;
        done++;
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
    } else if (record.status === "done") {
      // Back again: it needs fixing again.
      Object.assign(record, item, { status: "open", foundAt: auditDay });
      delete record.doneAt;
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

export type MakeFixOptions = {
  now?: Date;
  /** Reads a page live, for its current title and text. */
  fetcher?: Fetcher;
  suggest?: Suggest | null;
  /** Push the branch and open a draft pull request (the schedule's publish targets include repo). */
  push?: boolean;
  repoFetcher?: typeof fetch;
};

/** Makes the next open fix (or the one named): writes fixes/<date>-<name>.md, and a draft pull request where it can. */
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
  let file: { path: string; text: string } | null = null;

  const pageFacts = async () => {
    if (!record.url || !options.fetcher) return null;
    try {
      const page = await options.fetcher(record.url);
      return { url: record.url, ...readablePage(page.html, 4000) };
    } catch {
      return null;
    }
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
      change.push(`Add this to the <head> of ${record.url ?? "the home page"}; add "logo" and "sameAs" (links to the official profiles) if you have them:`, "", fence("html", `<script type="application/ld+json">\n${JSON.stringify(json, null, 2)}\n</script>`));
      break;
    }
    case "title-long":
    case "title-missing":
    case "title-duplicate":
    case "description-missing":
    case "h1-missing": {
      const page = await pageFacts();
      if (page) {
        let suggestion = plainSuggestion(page, brand);
        if (options.suggest) {
          try {
            const made = await options.suggest(page, brand);
            costUsd += made.costUsd;
            suggestion = { title: made.title || suggestion.title, description: made.description || suggestion.description };
          } catch {}
        }
        const now_ = record.finding.startsWith("title") ? `Its title now: "${page.title || "(none)"}"${record.detail ? ` (${record.detail})` : ""}.` : record.finding === "description-missing" ? "It has no meta description." : "It has no <h1>.";
        change.push(now_, "");
        if (record.finding === "h1-missing") change.push(`Add one main heading at the top of the content, such as:`, "", fence("html", `<h1>${suggestion.title.replace(/\s*\|.*$/, "")}</h1>`));
        else if (record.finding === "description-missing") change.push("Add to the page's <head>:", "", fence("html", `<meta name="description" content="${suggestion.description.replace(/"/g, "&quot;")}">`));
        else change.push("Change the page's title to (about 60 characters, the main words first):", "", fence("html", `<title>${suggestion.title}</title>`));
      } else {
        change.push(record.how);
      }
      break;
    }
    default:
      change.push(record.how);
  }

  // A file the site's repository serves as it is (a static folder): send it as a draft pull request.
  let delivery: NonNullable<FixRecord["delivery"]> = { kind: "steps", file: "" };
  const repo = loaded.settings.publish.repo;
  if (file && repo?.format === "html") {
    const folder = (repo.contentDir ?? "public").replace(/\\/g, "/").replace(/^\.?\/|\/$/g, "");
    try {
      const sent = await publishToRepo({
        repoPath: path.resolve(workspace, repo.path),
        base: repo.base ?? undefined,
        branch: `answerkit/fix-${slugify(record.finding, "fix")}`.slice(0, 80),
        page: { title: `${file.path} for search engines and AI crawlers`, description: record.title, slug: file.path, date: localDay(now), body: "", heading: null },
        push: Boolean(options.push),
        pullRequest: { title: `Fix: ${record.title}`, body: `A fix from Answerkit's site audit.\n\n- Found: ${record.title}\n- Why it matters: ${record.why}\n\nAdds \`${folder}/${file.path}\`. Merge when it looks right.` },
        token: process.env.GITHUB_TOKEN,
        fetcher: options.repoFetcher,
        file: { path: `${folder}/${file.path}`, text: file.text },
      });
      delivery = { kind: "pull request", file: "", pullRequest: sent.pullRequest?.url ?? sent.compareUrl ?? null, branch: sent.branch };
      change.push("", `Sent as a draft pull request: ${sent.pullRequest?.url ?? `branch ${sent.branch}${sent.pushed ? "" : " (not pushed)"}`}.`);
    } catch (error) {
      change.push("", `(It couldn't go to the repository as a pull request: ${(error as Error).message})`);
    }
  }

  const day = localDay(now);
  const name = `${day}-${slugify(record.finding, "fix")}${record.url ? `-${slugify(new URL(record.url).pathname, "home").slice(0, 40)}` : ""}.md`;
  const text = [
    `# Fix: ${record.title}`,
    "",
    `- Where: ${record.url ?? "the whole site"}${record.detail ? ` (${record.detail})` : ""}`,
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
  saveFixes(workspace, data);
  appendLog(workspace, { command: "fix", fix: record.id, delivery: delivery.kind, ...(costUsd ? { spentUsd: Number(costUsd.toFixed(6)) } : {}) }, now);
  return { record, file: path.join(workspace, FIXES_DIR, name), costUsd };
}

/** Marks a fix done or dismissed by hand. */
export function setFixStatus(workspace: string, id: string, status: "done" | "dismissed" | "open", now = new Date()) {
  const data = loadFixes(workspace);
  const record = data.fixes.find((item) => item.id === id || item.id.startsWith(id));
  if (!record) return null;
  record.status = status;
  if (status === "done") record.doneAt = localDay(now);
  saveFixes(workspace, data);
  return record;
}
