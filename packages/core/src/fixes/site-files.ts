import path from "node:path";
import { parseDocument } from "yaml";
import { decodeEntities } from "../audit/page.ts";
import type { RepoChange, RepoSnapshot } from "../publishing/repo.ts";

/**
 * Fixes made in the site's own files, for a pull request: finding the
 * file that makes a page (a static HTML file at its address, or a
 * Markdown file whose header names it), changing its title, description
 * or structured data there, and adding redirects to the redirects file
 * the site already has. Each step gives up (returns null) rather than
 * guess: a fix it can't make for sure goes out as plain steps instead.
 */

const clean = (text: string) => decodeEntities(text.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const same = (a: string, b: string) => clean(a).toLowerCase() === clean(b).toLowerCase();
const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const eolOf = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");

export type PageFile = { file: string; kind: "markdown" | "html"; text: string };
/** What the live page shows, to confirm a file is the one that makes it. */
export type SeenPage = { title: string; h1: string };

/** The folder a static site serves as it is. */
export const servedFolder = (contentDir: string | null) => (contentDir ?? "public").replace(/\\/g, "/").replace(/^\.?\/|\/$/g, "");

/** A Markdown file's header, read as YAML; null when it has none (or TOML, or YAML that doesn't parse). */
export function markdownHeader(text: string): Record<string, unknown> | null {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return null;
  try {
    const value = parseDocument(match[1]).toJS();
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const IGNORED = /(^|\/)(node_modules|\.github|\.changeset|vendor)\/|(^|\/)(README|CHANGELOG|LICENSE|CONTRIBUTING|CODE_OF_CONDUCT)[^/]*$/i;

/**
 * The file in the repository that makes a page. A static site: the HTML
 * file at its address in the served folder. Otherwise a Markdown (or MDX)
 * file named by the address's last part (or index.md in a folder of that
 * name), or whose header's slug or permalink is the address. Either way
 * only when it shows the page's title (or main heading), and only when
 * exactly one file does.
 */
export function pageFile(repo: RepoSnapshot, url: string, seen: SeenPage, options: { format: "markdown" | "html"; contentDir: string | null }): PageFile | null {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url).pathname);
  } catch {
    return null;
  }
  const files = new Set(repo.files);
  if (options.format === "html") {
    const folder = servedFolder(options.contentDir);
    const inFolder = (name: string) => (folder ? `${folder}/${name}` : name);
    const bare = pathname.replace(/^\/+|\/+$/g, "");
    const candidates = bare ? (/\.html?$/i.test(bare) ? [bare] : [`${bare}.html`, `${bare}/index.html`]) : ["index.html"];
    const found = candidates.map(inFolder).filter((name) => files.has(name));
    if (found.length !== 1) return null;
    const text = repo.read(found[0]);
    if (text === null) return null;
    const title = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "";
    // The file must show what the live page shows: else something builds the page from it, and the change may not land.
    if (!same(title, seen.title)) return null;
    return { file: found[0], kind: "html", text };
  }

  const segments = pathname.split("/").filter(Boolean);
  const last = segments.at(-1)?.toLowerCase();
  if (!last) return null;
  const markdown = (name: string) => /\.mdx?$/i.test(name) && !IGNORED.test(name);
  const stem = (name: string) => path.posix.basename(name).replace(/\.mdx?$/i, "").replace(/^\d{4}-\d{2}-\d{2}-/, "").toLowerCase();
  const byName = repo.files.filter((name) => markdown(name) && (stem(name) === last || (stem(name) === "index" && path.posix.basename(path.posix.dirname(name)).toLowerCase() === last)));
  const byHeader = repo.grep(last, ["*.md", "*.mdx"]).filter(markdown).slice(0, 60);
  const wanted = `/${segments.join("/")}`.toLowerCase();
  const confirmed: PageFile[] = [];
  for (const name of new Set([...byName, ...byHeader])) {
    const text = repo.read(name);
    if (text === null) continue;
    const header = markdownHeader(text);
    if (!header) continue;
    const named = byName.includes(name) || ["slug", "permalink", "url", "path"].some((key) => {
      const value = header[key];
      if (typeof value !== "string" || !value.trim()) return false;
      const given = value.trim().toLowerCase().replace(/\/+$/, "");
      return given === last || given === wanted || `/${given.replace(/^\/+/, "")}` === wanted;
    });
    if (!named) continue;
    const title = typeof header.title === "string" ? header.title : "";
    const heading = text.slice(text.indexOf("---", 3) + 3).match(/^\s*#\s+(.+)$/m)?.[1] ?? "";
    const shows = title ? clean(seen.title).toLowerCase().includes(clean(title).toLowerCase()) || same(title, seen.h1) : Boolean(heading && same(heading, seen.h1));
    if (shows) confirmed.push({ file: name, kind: "markdown", text });
  }
  return confirmed.length === 1 ? confirmed[0] : null;
}

/**
 * Sets keys in a Markdown file's header, each on one line. A key whose
 * value runs over several lines is left alone (null): the owner changes
 * it. A key not there is added at the end of the header.
 */
export function setHeader(text: string, values: Record<string, string>): string | null {
  const match = text.match(/^---(\r?\n)([\s\S]*?)\r?\n---(\r?\n|$)/);
  if (!match) return null;
  const eol = match[1];
  const lines = match[2].split(/\r?\n/);
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}: ${JSON.stringify(value)}`;
    const index = lines.findIndex((item) => new RegExp(`^${escapeRegex(key)}\\s*:`).test(item));
    if (index === -1) {
      lines.push(line);
      continue;
    }
    const rest = lines[index].replace(/^[^:]+:\s*/, "");
    if (!rest || /^[|>]/.test(rest) || /^\s+\S/.test(lines[index + 1] ?? "")) return null;
    lines[index] = line;
  }
  return `---${eol}${lines.join(eol)}${eol}---${match[3]}${text.slice(match[0].length)}`;
}

/** Changes an HTML file's head: its title, its description, or a structured data block added before </head>. Null when it has no head. */
export function setHead(html: string, change: { title?: string; description?: string; jsonLd?: unknown }): string | null {
  const eol = eolOf(html);
  if (!/<head[\s>]/i.test(html) || !/<\/head>/i.test(html)) return null;
  let out = html;
  const indent = html.match(/([ \t]*)<\/head>/i)?.[1] ?? "";
  const inner = `${indent}${indent ? indent.slice(0, 2) || "  " : "  "}`;
  if (change.title !== undefined) {
    const tag = `<title>${escapeHtml(change.title)}</title>`;
    out = /<title[^>]*>[\s\S]*?<\/title>/i.test(out) ? out.replace(/<title[^>]*>[\s\S]*?<\/title>/i, () => tag) : out.replace(/(<head[^>]*>)/i, (head) => `${head}${eol}${inner}${tag}`);
  }
  if (change.description !== undefined) {
    const tag = `<meta name="description" content="${escapeHtml(change.description)}">`;
    const existing = /<meta\b[^>]*\bname=["']description["'][^>]*>/i;
    if (existing.test(out)) out = out.replace(existing, () => tag);
    else if (/<\/title>/i.test(out)) out = out.replace(/(<\/title>)/i, (end) => `${end}${eol}${inner}${tag}`);
    else out = out.replace(/(<head[^>]*>)/i, (head) => `${head}${eol}${inner}${tag}`);
  }
  if (change.jsonLd !== undefined) {
    const json = JSON.stringify(change.jsonLd, null, 2).replace(/<\//g, "<\\/").split("\n").map((line) => `${inner}${line}`).join(eol);
    out = out.replace(/([ \t]*)<\/head>/i, (end, space: string) => `${inner}<script type="application/ld+json">${eol}${json}${eol}${inner}</script>${eol}${space}</head>`);
  }
  return out;
}

/* ---------- Structured data from the page ---------- */

export const QUESTION_HEADING = /\?\s*$/;

/** A page's questions and their answers as the page shows them: each question heading (h2 or h3) and the text up to the next heading. */
export function faqFrom(html: string): { question: string; answer: string }[] {
  const body = (html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? html.match(/<body[\s\S]*<\/body>/i)?.[0] ?? html).replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, " ");
  const items: { question: string; answer: string }[] = [];
  const headings = [...body.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi)];
  headings.forEach((match, index) => {
    if (!["2", "3"].includes(match[1])) return;
    const question = clean(match[2]);
    if (!QUESTION_HEADING.test(question)) return;
    const start = match.index! + match[0].length;
    const end = headings[index + 1]?.index ?? body.length;
    let answer = clean(body.slice(start, end));
    if (!answer) return;
    if (answer.length > 1200) answer = answer.slice(0, 1200).replace(/[^.!?]*$/, "").trim() || `${answer.slice(0, 1197)}...`;
    items.push({ question, answer });
  });
  return items;
}

export function faqJsonLd(items: { question: string; answer: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({ "@type": "Question", name: item.question, acceptedAnswer: { "@type": "Answer", text: item.answer } })),
  };
}

/** The path from the home page down: each level that is a live page, named as it names itself, then the page. */
export function breadcrumbJsonLd(url: string, nameOf: (address: string) => string | null, homeName: string) {
  const address = new URL(url);
  const origin = address.origin;
  const segments = address.pathname.split("/").filter(Boolean);
  const items: { name: string; item: string }[] = [{ name: homeName, item: `${origin}/` }];
  for (let depth = 1; depth < segments.length; depth++) {
    const level = `${origin}/${segments.slice(0, depth).join("/")}`;
    const name = nameOf(level) ?? nameOf(`${level}/`);
    if (name) items.push({ name, item: level });
  }
  const own = nameOf(url);
  if (!own) return null;
  items.push({ name: own, item: `${origin}${address.pathname}` });
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((entry, index) => ({ "@type": "ListItem", position: index + 1, name: entry.name, item: entry.item })),
  };
}

/* ---------- Redirects for addresses that no longer work ---------- */

export type Redirect = { from: string; to: string };

const FILLER = new Set(["the", "and", "for", "with", "our", "your", "you", "how", "what", "why", "who", "are", "from", "html", "htm", "php", "asp", "aspx", "index", "www", "page", "post"]);
const words = (segment: string) => segment.toLowerCase().split(/[\-_.+~]+/).filter((word) => word.length >= 3 && !/^\d+$/.test(word) && !FILLER.has(word));
const lastSegment = (pathname: string) => pathname.replace(/\/+$/, "").split("/").pop() ?? "";

/**
 * Where an address that no longer works should send people: the live page
 * whose last part shares more than half the words of its last part (in
 * the same folder first), else its parent when that is a live page. Null
 * when nothing fits: better a 404 than a redirect to a page about
 * something else.
 */
export function redirectFor(broken: string, live: string[]): string | null {
  const from = words(lastSegment(broken));
  const folder = broken.replace(/\/+$/, "").replace(/\/[^/]*$/, "");
  let best: { path: string; score: number } | null = null;
  for (const candidate of live) {
    if (candidate === "/" || candidate === broken) continue;
    const to = new Set(words(lastSegment(candidate)));
    const shared = from.filter((word) => to.has(word)).length;
    if (!from.length || shared / from.length <= 0.5) continue;
    const score = shared / from.length + (candidate.replace(/\/[^/]*$/, "") === folder ? 0.1 : 0) - to.size * 0.001;
    if (!best || score > best.score || (score === best.score && candidate.length < best.path.length)) best = { path: candidate, score };
  }
  if (best) return best.path;
  return folder && live.includes(folder) ? folder : null;
}

const pick = (files: string[], name: string, preferred: string[]) => preferred.map((folder) => (folder ? `${folder}/${name}` : name)).find((file) => files.includes(file)) ?? files.find((file) => path.posix.basename(file) === name && !IGNORED.test(file)) ?? null;

/**
 * The redirects added to the file the site already has for them:
 * _redirects (Netlify, Cloudflare Pages), netlify.toml, vercel.json or
 * .htaccess (Apache). Ours go first, before any catch-all, and an address
 * already redirected there is left as it is. Null when the site has none
 * of these (the steps then give each host's line).
 */
export function redirectsChange(repo: RepoSnapshot, redirects: Redirect[], folder: string | null): (RepoChange & { kind: string; added: Redirect[] }) | null {
  const preferred = [folder ?? "", "public", "static", ""];
  const files = repo.files;
  const plain = pick(files, "_redirects", preferred);
  if (plain) {
    const text = repo.read(plain) ?? "";
    const eol = eolOf(text);
    const taken = new Set(text.split(/\r?\n/).map((line) => line.trim().split(/\s+/)[0]).filter(Boolean));
    const added = redirects.filter((item) => !taken.has(item.from));
    if (!added.length) return null;
    const lines = text.split(/\r?\n/);
    const top = lines.findIndex((line) => line.trim() && !line.trim().startsWith("#"));
    const at = top === -1 ? lines.length : top;
    lines.splice(at, 0, "# Addresses that no longer work, sent to the page that replaced them (Answerkit)", ...added.map((item) => `${item.from} ${item.to} 301`), ...(top === -1 ? [] : [""]));
    return { path: plain, text: lines.join(eol), kind: "_redirects", added };
  }
  if (files.includes("netlify.toml")) {
    const text = repo.read("netlify.toml") ?? "";
    const eol = eolOf(text);
    const added = redirects.filter((item) => !new RegExp(`from\\s*=\\s*["']${escapeRegex(item.from)}["']`).test(text));
    if (!added.length) return null;
    const blocks = added.map((item) => ["[[redirects]]", `  from = ${JSON.stringify(item.from)}`, `  to = ${JSON.stringify(item.to)}`, "  status = 301", ""].join(eol)).join(eol);
    const first = text.search(/^\[\[redirects\]\]/m);
    const updated = first === -1 ? `${text.replace(/\s*$/, "")}${eol}${eol}${blocks}` : `${text.slice(0, first)}${blocks}${eol}${text.slice(first)}`;
    return { path: "netlify.toml", text: updated, kind: "netlify.toml", added };
  }
  if (files.includes("vercel.json")) {
    const text = repo.read("vercel.json") ?? "";
    let config: Record<string, unknown>;
    try {
      config = JSON.parse(text);
    } catch {
      return null;
    }
    // Vercel's older "routes" can't be mixed with "redirects".
    if (!config || typeof config !== "object" || Array.isArray(config) || "routes" in config) return null;
    const existing = Array.isArray(config.redirects) ? (config.redirects as { source?: string }[]) : [];
    const added = redirects.filter((item) => !existing.some((rule) => rule.source === item.from));
    if (!added.length) return null;
    config.redirects = [...added.map((item) => ({ source: item.from, destination: item.to, permanent: true })), ...existing];
    const indent = text.match(/\n([ \t]+)"/)?.[1] ?? "  ";
    return { path: "vercel.json", text: `${JSON.stringify(config, null, indent).split("\n").join(eolOf(text))}${eolOf(text)}`, kind: "vercel.json", added };
  }
  const apache = pick(files, ".htaccess", preferred);
  if (apache) {
    const text = repo.read(apache) ?? "";
    const eol = eolOf(text);
    const added = redirects.filter((item) => !new RegExp(`^\\s*Redirect(?:Permanent|\\s+30[18])?\\s+${escapeRegex(item.from)}\\s`, "mi").test(text));
    if (!added.length) return null;
    const lines = ["# Addresses that no longer work, sent to the page that replaced them (Answerkit)", ...added.map((item) => `Redirect 301 ${item.from} ${item.to}`)];
    return { path: apache, text: `${text.replace(/\s*$/, "")}${eol}${eol}${lines.join(eol)}${eol}`, kind: ".htaccess", added };
  }
  return null;
}

/** The same redirects as each common host writes them, for the steps when the site has no redirects file. */
export function redirectLines(redirects: Redirect[]) {
  return {
    netlify: redirects.map((item) => `${item.from} ${item.to} 301`).join("\n"),
    vercel: JSON.stringify({ redirects: redirects.map((item) => ({ source: item.from, destination: item.to, permanent: true })) }, null, 2),
    apache: redirects.map((item) => `Redirect 301 ${item.from} ${item.to}`).join("\n"),
    nginx: redirects.map((item) => `location = ${item.from} { return 301 ${item.to}; }`).join("\n"),
  };
}
