import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NEEDS_JAVASCRIPT, NEEDS_JAVASCRIPT_TEXT, type AuditChecks, type PageStatus } from "./checks.ts";
import { readPage } from "./page.ts";

/**
 * What a browser sees, when it differs. For a site that draws its content
 * with JavaScript, a few key pages are also read through the browser
 * already on the computer (Chrome, Edge or Chromium; none is shipped with
 * the kit), so the audit can say "AI crawlers get 40 words of this page;
 * a person gets 1,200". Optional: with no browser found, the audit says
 * what the HTML shows and nothing more. ANSWERKIT_BROWSER names a browser
 * to use, or "none" for none.
 */

export type BrowserInfo = { name: string; path: string };
/** Reads a page as a browser draws it: the HTML after its scripts ran. */
export type Renderer = (url: string) => Promise<string>;
export type BrowserSample = { browser: string; pages: { url: string; html: number; browser: number | null; error?: string }[] };

/** At most this many pages are read through the browser in one audit. */
export const BROWSER_PAGES = 5;
/** A key page with fewer words than this in its HTML may be drawn by JavaScript: worth a look. */
const FEW_WORDS = 300;
const KEY_KINDS = ["home", "pricing", "offer", "compare", "faq", "proof", "about", "audience"];

const CANDIDATES: Record<string, { name: string; paths: (env: NodeJS.ProcessEnv) => string[] }[]> = {
  win32: [
    { name: "Chrome", paths: (env) => [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean).map((root) => path.win32.join(root!, "Google", "Chrome", "Application", "chrome.exe")) },
    { name: "Edge", paths: (env) => [env["PROGRAMFILES(X86)"], env.PROGRAMFILES].filter(Boolean).map((root) => path.win32.join(root!, "Microsoft", "Edge", "Application", "msedge.exe")) },
  ],
  darwin: [
    { name: "Chrome", paths: () => ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"] },
    { name: "Edge", paths: () => ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"] },
    { name: "Chromium", paths: () => ["/Applications/Chromium.app/Contents/MacOS/Chromium"] },
  ],
  linux: [
    { name: "Chrome", paths: (env) => ["google-chrome", "google-chrome-stable"].flatMap((command) => onPath(command, env)) },
    { name: "Chromium", paths: (env) => ["chromium", "chromium-browser"].flatMap((command) => onPath(command, env)) },
    { name: "Edge", paths: (env) => ["microsoft-edge", "microsoft-edge-stable"].flatMap((command) => onPath(command, env)) },
  ],
};

/** Where a command would be found on a Linux PATH. */
function onPath(command: string, env: NodeJS.ProcessEnv) {
  return (env.PATH ?? "").split(":").filter(Boolean).map((folder) => path.posix.join(folder, command));
}

/** The browser on this computer, or null. */
export function findBrowser(options: { env?: NodeJS.ProcessEnv; platform?: string; exists?: (file: string) => boolean } = {}): BrowserInfo | null {
  const env = options.env ?? process.env;
  const exists = options.exists ?? ((file: string) => fs.existsSync(file));
  const chosen = env.ANSWERKIT_BROWSER?.trim();
  if (chosen) return /^(none|off|no)$/i.test(chosen) ? null : exists(chosen) ? { name: path.basename(chosen).replace(/\.exe$/i, ""), path: chosen } : null;
  for (const candidate of CANDIDATES[options.platform ?? process.platform] ?? []) {
    const found = candidate.paths(env).find(exists);
    if (found) return { name: candidate.name, path: found };
  }
  return null;
}

/** Reads pages through the browser, headless, in a profile of its own that is removed afterwards. */
export function browserRenderer(browser: BrowserInfo, options: { timeoutMs?: number } = {}): Renderer {
  return (url) =>
    new Promise((resolve, reject) => {
      if (!/^https?:\/\//i.test(url)) return reject(new Error("Only http and https addresses are read."));
      const profile = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-browser-"));
      const args = [
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--mute-audio",
        `--user-data-dir=${profile}`,
        // Up to ten seconds of the page's own time for its scripts to draw it.
        "--virtual-time-budget=10000",
        ...(typeof process.getuid === "function" && process.getuid() === 0 ? ["--no-sandbox"] : []),
        "--dump-dom",
        url,
      ];
      execFile(browser.path, args, { timeout: options.timeoutMs ?? 45_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: "utf8" }, (error, stdout) => {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        if (error && !stdout) return reject(new Error(error.killed ? "the browser took too long" : error.message.split("\n")[0]));
        resolve(stdout);
      });
    });
}

/** The pages worth reading in a browser: those that look drawn by JavaScript, then key pages with few words in their HTML. */
export function samplePages(checks: AuditChecks, limit = BROWSER_PAGES) {
  const shells = (checks.findings.find((finding) => finding.id === NEEDS_JAVASCRIPT)?.pages ?? []).map((page) => page.url);
  const few = checks.pages
    .filter((page) => page.status === 200 && page.words !== null && page.words < FEW_WORDS && KEY_KINDS.includes(page.kind) && !page.labels.some((label) => /^(Not indexable|Canonical points to)/.test(label)))
    .sort((a, b) => (KEY_KINDS.indexOf(a.kind) - KEY_KINDS.indexOf(b.kind)) || a.words! - b.words!)
    .map((page) => page.url);
  return [...new Set([...shells, ...few])].slice(0, limit);
}

/** Reads the sample through the browser and counts the words a person sees. */
export async function readInBrowser(checks: AuditChecks, render: Renderer, name: string, limit = BROWSER_PAGES): Promise<BrowserSample | null> {
  const urls = samplePages(checks, limit);
  if (!urls.length) return null;
  const byUrl = new Map(checks.pages.map((page) => [page.url, page]));
  const pages: BrowserSample["pages"] = [];
  for (const url of urls) {
    const html = byUrl.get(url)?.words ?? 0;
    try {
      pages.push({ url, html, browser: readPage(await render(url), url).words });
    } catch (error) {
      pages.push({ url, html, browser: null, error: (error as Error).message.slice(0, 200) });
    }
  }
  return { browser: name, pages };
}

/** Whether a person sees much more than the HTML gives crawlers. */
export const differs = (html: number, browser: number) => browser >= html * 2 && browser - html >= 150;

const JS_LABEL = "Needs JavaScript to show its content";
const relabel = (page: PageStatus, needs: boolean) => {
  page.labels = page.labels.filter((label) => label !== JS_LABEL);
  if (needs) page.labels.push(JS_LABEL);
  page.ready = page.status === 200 && page.words !== null && page.labels.length === 0;
};

/**
 * Puts what the browser saw into the findings: a page that shows far more
 * in the browser needs JavaScript for its content, with both counts; a
 * page the HTML alone called empty but the browser shows the same is
 * taken off that finding (it's short, not drawn by JavaScript).
 */
export function applyBrowserSample(checks: AuditChecks, sample: BrowserSample) {
  let finding = checks.findings.find((item) => item.id === NEEDS_JAVASCRIPT) ?? null;
  const byUrl = new Map(checks.pages.map((page) => [page.url, page]));
  for (const page of sample.pages) {
    if (page.browser === null) continue;
    const status = byUrl.get(page.url);
    if (differs(page.html, page.browser)) {
      if (!finding) {
        finding = { ...NEEDS_JAVASCRIPT_FINDING, pages: [] };
        checks.findings.push(finding);
      }
      const detail = `AI crawlers get ${page.html.toLocaleString("en-US")} words of this page; a person gets ${page.browser.toLocaleString("en-US")} (read in ${sample.browser})`;
      const listed = finding.pages.find((item) => item.url === page.url);
      if (listed) listed.detail = detail;
      else finding.pages.push({ url: page.url, detail });
      if (status) relabel(status, true);
    } else if (finding?.pages.some((item) => item.url === page.url)) {
      finding.pages = finding.pages.filter((item) => item.url !== page.url);
      if (status) relabel(status, false);
    }
  }
  if (finding && !finding.pages.length) checks.findings.splice(checks.findings.indexOf(finding), 1);
}

const NEEDS_JAVASCRIPT_FINDING = { id: NEEDS_JAVASCRIPT, severity: "high" as const, scope: "pages" as const, ...NEEDS_JAVASCRIPT_TEXT };
