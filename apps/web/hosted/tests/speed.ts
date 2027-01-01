/**
 * How fast the portal answers, signed in, in a production build.
 *
 *   npm run build
 *   npm run test:speed [-- --port 3320]
 *
 * - Starts the production build (next start, run with node directly so
 *   stopping it leaves nothing on the port) on a spare port, with
 *   PORTAL_TIMING=1, and reads its log: each signed-in transaction logs
 *   its label and how many flights (round trips) it made.
 * - A temporary Starter account gets a copy of the kit's example, and a
 *   temporary client admin; they sign in through the sign-in form.
 * - Every brand page is asked for six times as a full page. The first
 *   ones warm the server: a connection prepares each query the first
 *   time it runs it (one more round trip), and the report's data is
 *   kept after its first drawing. The last three are measured: each
 *   page's time to its first byte and to its last, its size, and the
 *   fewest flights its own transaction and the frame's made.
 * - It fails when a page's own transaction makes more than two flights,
 *   the frame's more than one each, or a page sends more than 200 KB.
 *   Visibility's tabs are pages like the others; its printable copy
 *   is the kit's own report file (its fonts and charts inside it), sent
 *   only when asked for, so its size is said and not held to that.
 *   Site health's tabs, one fix opened, and Settings → Website with its
 *   guided panel open are pages too; llms-full.txt's download is the
 *   whole file, so its size is said and not held to that either.
 * - In headless Chrome (when it's installed), signed in as the same
 *   person, it clicks each item of the brand's sidebar and measures how
 *   soon the page's outline (or the page) shows, and whether the frame
 *   stayed the same element: it fails over 100 ms, or when the
 *   frame was drawn again. Screenshots go to the system's temporary folder.
 * - Results and one followed page under it are pages too; the copy's
 *   proof is worked out first, as the daily run does. A temporary writer,
 *   assigned to the temporary brands only, measures the brand list.
 * - Every page, at 360 px wide in headless Chrome, as the client
 *   admin and as the writer (the agency's screens too): none may scroll
 *   sideways. Screenshots go to the same temporary folder.
 * - It also says whether sign-ins are checked on the server alone
 *   (asymmetric keys) or by asking Supabase on every page.
 *
 * At the end the account, the person and the workspace copy are deleted,
 * and the server is stopped.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { connectReady, withRetry } from "../lib/db.ts";
import { loadEnv, requireEnv } from "../lib/env.ts";
import { questionId } from "@answerkit/core";
import { keyFilesIn, workspaceDir } from "../workspaces.ts";
import { saveSummary } from "../reports.ts";
import { workOutResults } from "../results.ts";
import { addArticle } from "../articles.ts";
import { openChrome } from "./chrome.ts";
import { copyExample, EXAMPLE, reviewDraft } from "./example.ts";
import { instance } from "../../instance.config.ts";

const { values: args } = parseArgs({ options: { port: { type: "string", default: "3320" }, rounds: { type: "string", default: "6" }, verbose: { type: "boolean", default: false } } });
loadEnv();
const SITE = `http://127.0.0.1:${args.port}`;
process.env.BROWSER_SITE = SITE;
const { Browser } = await import("./web.ts");

const LIMIT_BYTES = 200 * 1024;
const OUTLINE_MS = 100;
const PAGE_FLIGHTS = 2;
const FRAME_FLIGHTS = 1;

let failures = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
};
const section = (title: string) => console.log(`\n${title}`);

if (!fs.existsSync(path.join(process.cwd(), ".next", "BUILD_ID"))) {
  console.error("No production build: run npm run build first.");
  process.exit(1);
}

/* ---------- The server, and its log ---------- */

const log: { at: number; line: string }[] = [];
const server = spawn(process.execPath, [path.join("node_modules", "next", "dist", "bin", "next"), "start", "-p", args.port!, "-H", "127.0.0.1"], {
  cwd: process.cwd(),
  env: { ...process.env, PORTAL_TIMING: "1", NODE_ENV: "production" },
  stdio: ["ignore", "pipe", "pipe"],
});
const take = (chunk: Buffer) => {
  for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) log.push({ at: Date.now(), line });
};
server.stdout.on("data", take);
server.stderr.on("data", take);

async function ready() {
  const until = Date.now() + 90_000;
  while (Date.now() < until) {
    const answer = await fetch(`${SITE}/login`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (answer?.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`The production build didn't start on ${SITE}. Its log:\n${log.map((item) => item.line).join("\n")}`);
}

type Timing = { label: string; flights: number; queries: number; total: number };
function timingsSince(from: number): Timing[] {
  return log
    .filter((item) => item.at >= from && item.line.includes("[portal-timing]"))
    .map((item) => {
      const field = (name: string) => item.line.match(new RegExp(`${name}=(\\S+)`))?.[1] ?? "";
      return { label: field("label"), flights: Number(field("flights")), queries: Number(field("queries")), total: Number(field("total").replace("ms", "")) };
    });
}

/* ---------- The test ---------- */

const sql = await connectReady();
const admin = createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false } }).auth.admin;
const tag = randomBytes(4).toString("hex");
const slug = `speed-test-${tag}`;
const made: { orgId?: string; otherId?: string; users: string[]; dir?: string } = { users: [] };

try {
  section(`The production build, on ${SITE}`);
  await ready();
  check(true, "started");

  section(`A temporary Starter account (${slug}) with a copy of the kit's example, ${EXAMPLE.name}`);
  const [org] = await withRetry(() => sql`insert into organizations (slug, name, kind, website) values (${slug}, ${`Speed test (${EXAMPLE.name})`}, 'client', ${EXAMPLE.website}) returning id`);
  made.orgId = org.id;
  await withRetry(() => sql`insert into workspaces (organization_id, plan, status) values (${org.id}, 'starter', 'paused')`);
  const dir = workspaceDir(org.id);
  made.dir = dir;
  copyExample(dir);
  check(!keyFilesIn(dir).length, "the copy holds no key files");
  const piece = await reviewDraft(dir);
  // A question the newest check asked, for its page of answers.
  const checks = fs.existsSync(path.join(dir, "checks")) ? fs.readdirSync(path.join(dir, "checks")).sort() : [];
  const asked = checks.length ? (JSON.parse(fs.readFileSync(path.join(dir, "checks", checks.at(-1)!, "run.json"), "utf8")) as { questions: { text: string }[] }).questions[0] : undefined;
  // The first fix on the latest audit's list, for its opened row.
  const audits = fs.existsSync(path.join(dir, "audit")) ? fs.readdirSync(path.join(dir, "audit")).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort() : [];
  const fix = audits.length ? (JSON.parse(fs.readFileSync(path.join(dir, "audit", audits.at(-1)!), "utf8")) as { order?: { items: { id: string }[] } }).order?.items[0]?.id : undefined;
  // As every run and action does: the summary the home and the lists read.
  await saveSummary(sql, org.id, dir);
  // As the daily run does after a check: the proof Results shows.
  if (checks.length) await workOutResults(dir);
  // A followed page, for its page under Results.
  const article = await addArticle(sql, { organizationId: org.id, url: EXAMPLE.website.replace(/\/?$/, "/speed-test-page"), title: "A speed test page", fetchTitle: false });
  // A second brand, without a workspace, so the brand list has two to show.
  const [other] = await withRetry(() => sql`insert into organizations (slug, name, kind, website) values (${`${slug}-b`}, ${"Speed test (second brand)"}, 'client', ${"https://speed-test-b.example"}) returning id`);
  made.otherId = other.id;

  const password = randomBytes(18).toString("base64url");
  const { data: created, error } = await admin.createUser({ email: `speed-${tag}@browser-test.invalid`, password, email_confirm: true });
  if (error || !created.user) throw new Error(`Couldn't make a test user: ${error?.message}`);
  made.users.push(created.user.id);
  await withRetry(() => sql`insert into organization_members (organization_id, user_id, role) values (${org.id}, ${created.user.id}, 'client_admin')`);

  const browser = new Browser();
  const signedIn = await browser.signIn(created.user.email!, password);
  check(signedIn.status === 303, `signs in (${signedIn.status} → ${signedIn.location})`);

  // A temporary writer, assigned to the two temporary brands only: the brand list as staff see it, and the agency's screens on a phone.
  const staffPassword = randomBytes(18).toString("base64url");
  const { data: writer, error: writerError } = await admin.createUser({ email: `speed-staff-${tag}@browser-test.invalid`, password: staffPassword, email_confirm: true });
  if (writerError || !writer.user) throw new Error(`Couldn't make a test writer: ${writerError?.message}`);
  made.users.push(writer.user.id);
  await withRetry(() => sql`insert into agency_members (user_id, role) values (${writer.user.id}, 'writer')`);
  await withRetry(() => sql`insert into agency_assignments (user_id, organization_id) values (${writer.user.id}, ${org.id}), (${writer.user.id}, ${other.id})`);
  const staff = new Browser();
  const staffIn = await staff.signIn(writer.user.email!, staffPassword);
  check(staffIn.status === 303, `the writer signs in (${staffIn.status} → ${staffIn.location})`);

  // How sign-ins are checked: the session's access token says how it was signed.
  const cookie = [...browser.cookies].filter(([name]) => name.includes("auth-token")).sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value).join("");
  try {
    const raw = decodeURIComponent(cookie).replace(/^base64-/, "");
    const session = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as { access_token?: string };
    const header = JSON.parse(Buffer.from((session.access_token ?? "").split(".")[0], "base64url").toString("utf8")) as { alg?: string };
    const local = Boolean(header.alg && !header.alg.startsWith("HS"));
    console.log(`        sessions are signed with ${header.alg}: ${local ? "checked on the server, against keys kept warm" : "every page asks Supabase (switch to the JWT signing keys in Supabase's dashboard)"}`);
  } catch {
    console.log("        couldn't read how sessions are signed");
  }

  const pages: (readonly [string, string, string] | readonly [string, string, string, "staff"])[] = [
    ["Home", `/portal/${slug}`, "brand:home"],
    ["Content", `/portal/${slug}/content`, "brand:content"],
    ["This week", `/portal/${slug}/content/week`, "brand:week"],
    ...(piece ? [["A draft", `/portal/${slug}/content/${piece}`, "brand:piece"] as const] : []),
    ...(piece ? [["Editing it", `/portal/${slug}/content/${piece}/edit`, "brand:edit"] as const] : []),
    ["Calendar", `/portal/${slug}/content?view=calendar`, "brand:content"],
    ["Settings", `/portal/${slug}/settings/content`, "brand:settings-content"],
    ["Visibility", `/portal/${slug}/visibility`, "brand:visibility"],
    ["Another way", `/portal/${slug}/visibility?days=7&mode=memory`, "brand:visibility"],
    ["Sharing it", `/portal/${slug}/visibility?panel=share`, "brand:visibility"],
    ["Questions", `/portal/${slug}/visibility/questions`, "brand:visibility"],
    ...(asked ? [["A question", `/portal/${slug}/visibility/questions/${questionId(asked.text)}`, "brand:visibility"] as const] : []),
    ["Competitors", `/portal/${slug}/visibility/competitors`, "brand:visibility"],
    ["Sources", `/portal/${slug}/visibility/sources`, "brand:visibility"],
    ["Accuracy", `/portal/${slug}/visibility/accuracy`, "brand:visibility"],
    ["Printable", `/portal/${slug}/visibility/print`, "brand:visibility-print"],
    ["Answers CSV", `/portal/${slug}/visibility/csv?file=answers`, "brand:visibility-csv"],
    ["Emails", `/portal/${slug}/settings/notifications`, "brand:settings-notifications"],
    ["Site health", `/portal/${slug}/health`, "brand:health"],
    ...(fix ? [["A fix", `/portal/${slug}/health?fix=${encodeURIComponent(fix)}`, "brand:health"] as const] : []),
    ["AI crawlers", `/portal/${slug}/health/crawlers`, "brand:health-crawlers"],
    ["llms.txt", `/portal/${slug}/health/llms`, "brand:health-llms"],
    ...(fs.existsSync(path.join(dir, "llms", "llms-full.txt")) ? [["llms-full.txt", `/portal/${slug}/health/llms/download?file=full`, "brand:llms-download"] as const] : []),
    ["Changes", `/portal/${slug}/health/changes`, "brand:health-changes"],
    ["Website", `/portal/${slug}/settings/website`, "brand:settings-website"],
    ["Connecting", `/portal/${slug}/settings/website?connect=wordpress`, "brand:settings-website"],
    // Getting started (the account hasn't finished setup), Settings → Brand, Team, Billing and Workspace, and the person's own account.
    ["Welcome", `/portal/${slug}/welcome`, "brand:welcome"],
    ["Brand", `/portal/${slug}/settings/brand`, "brand:settings-brand"],
    ["Team", `/portal/${slug}/settings/team`, "brand:settings-team"],
    ["Billing", `/portal/${slug}/settings/billing`, "brand:billing"],
    ["Workspace", `/portal/${slug}/settings/workspace`, "brand:settings-workspace"],
    ["Assistants", `/portal/${slug}/settings/assistants`, "brand:settings-assistants"],
    ["Usage", `/portal/${slug}/settings/usage`, "brand:settings-usage"],
    ["Account", "/portal/account", "account"],
    // Results, one followed page under it, and the brand list as staff see it.
    ["Results", `/portal/${slug}/results`, "brand:results"],
    ["An article", `/portal/${slug}/results/articles/${article.id}`, "brand:article"],
    ["Brands", "/portal", "portal:brands", "staff"],
  ];

  const rounds = Math.max(4, Number(args.rounds) || 6);
  section(`Each page, signed in (the best of the last 3 of ${rounds} requests; times include the frame)`);
  console.log(`        ${"page".padEnd(12)} ${"first byte".padStart(10)} ${"all".padStart(8)} ${"size".padStart(8)}  flights: page, frame`);
  for (const [name, url, label, who] of pages) {
    const jar = who === "staff" ? staff.cookies : browser.cookies;
    const results: { status: number; first: number; total: number; bytes: number; timings: Timing[] }[] = [];
    for (let round = 0; round < rounds; round++) {
      const started = Date.now();
      const response = await fetch(`${SITE}${url}`, { headers: { cookie: [...jar].map(([key, value]) => `${key}=${value}`).join("; ") }, redirect: "manual" });
      const first = Date.now() - started;
      const body = await response.arrayBuffer();
      const total = Date.now() - started;
      await new Promise((resolve) => setTimeout(resolve, 300));
      results.push({ status: response.status, first, total, bytes: body.byteLength, timings: timingsSince(started) });
    }
    const warm = results.slice(-3);
    const best = warm.reduce((a, b) => (b.total < a.total ? b : a));
    const flightsOf = (pick: (item: Timing) => boolean) => Math.min(...warm.map((item) => Math.max(0, ...item.timings.filter(pick).map((timing) => timing.flights))));
    const ownFlights = flightsOf((item) => item.label === label);
    const frameFlights = flightsOf((item) => item.label.startsWith("frame:"));
    const result = { ...best, status: warm.every((item) => item.status === 200) ? 200 : warm.find((item) => item.status !== 200)!.status };
    console.log(
      `        ${name.padEnd(12)} ${`${result.first} ms`.padStart(10)} ${`${result.total} ms`.padStart(8)} ${`${Math.round(result.bytes / 1024)} KB`.padStart(8)}  ${ownFlights}, ${frameFlights}`,
    );
    if (args.verbose) for (const timing of best.timings) console.log(`          ${timing.label}: ${timing.flights} flight(s), ${timing.queries} queries, ${timing.total} ms`);
    check(result.status === 200, `${name}: answers 200 (${result.status})`);
    check(ownFlights <= PAGE_FLIGHTS, `${name}: its own reads take ${ownFlights} flight(s), at most ${PAGE_FLIGHTS}`);
    check(frameFlights <= FRAME_FLIGHTS, `${name}: the frame's reads take ${frameFlights} flight(s) each, at most ${FRAME_FLIGHTS}`);
    if (label !== "brand:visibility-print" && label !== "brand:visibility-csv" && label !== "brand:llms-download") check(result.bytes <= LIMIT_BYTES, `${name}: sends ${Math.round(result.bytes / 1024)} KB, at most ${LIMIT_BYTES / 1024}`);
    if (label === "brand:home") {
      const reports = warm.flatMap((item) => item.timings.filter((timing) => timing.label.startsWith("report:")));
      check(!reports.length, `Home: draws no report (its figures come from the saved summary)${reports.length ? `: ${reports.map((item) => item.label).join(", ")}` : ""}`);
    }
  }

  section("At 360 px wide, in Chrome: nothing scrolls sideways");
  const phonePages = pages.filter(([, , label]) => !["brand:visibility-print", "brand:visibility-csv", "brand:llms-download"].includes(label));
  await phoneWidth(browser.cookies, phonePages.filter(([, , , who]) => who !== "staff").map(([name, url]) => [name, url] as const), "client");
  await phoneWidth(
    staff.cookies,
    [
      ...phonePages.filter(([, , , who]) => who === "staff").map(([name, url]) => [name, url] as const),
      ["Brands, filtered", `/portal?q=speed&state=needs`],
      ["Agency", "/portal/admin"],
      ["Question mentions", `/portal/admin/mentions?brand=${slug}`],
      ...(instance.signUps ? [["Sign-ups", "/portal/admin/signups"] as const] : []),
      ["Brand settings", `/portal/admin/brands/${slug}`],
      ["Home, as staff", `/portal/${slug}`],
      ["Visibility, as staff", `/portal/${slug}/visibility`],
    ],
    "staff",
  );

  section("Sign-ups: only where strangers may sign up");
  {
    const cookie = [...staff.cookies].map(([key, value]) => `${key}=${value}`).join("; ");
    const menu = await (await fetch(`${SITE}/portal/admin`, { headers: { cookie } })).text();
    const page = await (await fetch(`${SITE}/portal/admin/signups`, { headers: { cookie } })).text();
    check(menu.includes("/portal/admin/mentions") && menu.includes("/portal/admin/signups") === instance.signUps, `the agency's menu ${instance.signUps ? "has" : "doesn't have"} it`);
    check(page.includes("Where they came from") === instance.signUps, `its page ${instance.signUps ? "opens" : "isn't found"}`);
  }

  section("Moving between pages, in Chrome");
  await clicksInChrome(slug, browser.cookies, piece ?? null, org.id as string);
} finally {
  section("Clean up");
  try {
    if (made.orgId) await withRetry(() => sql`delete from organizations where id = ${made.orgId!}`);
    if (made.otherId) await withRetry(() => sql`delete from organizations where id = ${made.otherId!}`);
    for (const id of made.users) await admin.deleteUser(id);
    if (made.dir) fs.rmSync(made.dir, { recursive: true, force: true });
    console.log(`  the temporary account, ${made.users.length} test user(s) and the workspace copy are deleted`);
  } catch (error) {
    console.error("  cleaning up failed:", error);
    failures++;
  }
  server.kill();
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : "\nEvery page answered within its flights and size, and every click showed its page at once.");
process.exitCode = failures ? 1 : 0;

/* ---------- A phone's width ---------- */

/** Each page at 360 px: the document no wider than the window (a table may scroll inside its own box). */
async function phoneWidth(cookies: Map<string, string>, list: (readonly [string, string])[], who: string) {
  const chrome = await openChrome(SITE, cookies, { width: 360, height: 780 });
  if (!chrome) {
    console.log("        no Chrome or Edge found: skipped");
    return;
  }
  try {
    for (const [name, url] of list) {
      await chrome.navigate(`${SITE}${url}`, 2500);
      const result = await chrome.evaluate<{ scroll: number; inner: number; wide: string[]; path: string }>(`(async () => {
        const start = performance.now();
        while (document.querySelector('main [aria-busy="true"]') && performance.now() - start < 20000) await new Promise((r) => setTimeout(r, 50));
        await new Promise((r) => setTimeout(r, 300));
        const inner = window.innerWidth;
        const clipped = (el) => { for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) { if (/(auto|hidden|scroll|clip)/.test(getComputedStyle(at).overflowX)) return true; } return false; };
        // Something placed absolutely can escape a scrolling box that isn't positioned itself, so it's listed too.
        const placed = (el) => /^(absolute|fixed)$/.test(getComputedStyle(el).position);
        const wide = [...document.querySelectorAll('body *')]
          .filter((el) => el.getBoundingClientRect().right > inner + 1 && (!clipped(el) || placed(el)))
          .slice(0, 4)
          .map((el) => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : '') + ' ' + Math.round(el.getBoundingClientRect().right) + 'px');
        return { scroll: document.documentElement.scrollWidth, inner, wide, path: location.pathname + location.search };
      })()`);
      await chrome.shot(`phone-${who}-${name.replace(/\W+/g, "-").toLowerCase()}`);
      check(result.scroll <= result.inner, `${name} (${who}): ${result.scroll} px wide in a ${result.inner} px window${result.wide.length ? `; too wide: ${result.wide.join(", ")}` : ""}${result.path !== url ? ` (at ${result.path})` : ""}`);
    }
    // The menus in the top bar (the brand switcher, the account) and in the page's own header (Visibility's share
    // menu), opened on the last page: each panel inside the window.
    const menus = await chrome.evaluate<{ label: string; left: number; right: number; scroll: number }[]>(`(async () => {
      const out = [];
      for (const menu of document.querySelectorAll('header details')) {
        const panel = menu.querySelector(':scope > summary + *');
        if (!panel) continue;
        menu.open = true;
        await new Promise((r) => setTimeout(r, 150));
        const box = panel.getBoundingClientRect();
        out.push({ label: menu.querySelector('summary')?.getAttribute('aria-label') ?? 'menu', left: Math.round(box.left), right: Math.round(box.right), scroll: document.documentElement.scrollWidth });
        menu.open = false;
      }
      return out;
    })()`);
    check(menus.length > 0, `menus in the top bar and the page's header (${who}) found to open: ${menus.length}`);
    for (const menu of menus) check(menu.left >= 0 && menu.right <= 360 && menu.scroll <= 360, `${menu.label} (${who}), opened: inside the window (${menu.left} to ${menu.right} px${menu.scroll > 360 ? `, the page ${menu.scroll} px wide` : ""})`);
    console.log(`        screenshots: ${chrome.shots}`);
  } finally {
    await chrome.close();
  }
}

/* ---------- Clicks in a real browser ---------- */

async function clicksInChrome(slug: string, cookies: Map<string, string>, piece: string | null, orgId: string) {
  const chrome = await openChrome(SITE, cookies);
  if (!chrome) {
    console.log("        no Chrome or Edge found: skipped");
    return;
  }
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const { evaluate, shot } = chrome;
  try {
    // Long enough for the page to load and for the sidebar's links to be prefetched.
    await chrome.navigate(`${SITE}/portal/${slug}`, 6000);
    await evaluate("window.__frame = document.querySelector('aside'); true");
    await shot("home");

    for (const label of ["Content", "Visibility", "Site health", "Home", "Website", "Billing"]) {
      const result = await evaluate<{ ms: number; outline: boolean; sameFrame: boolean; found: boolean }>(`(async () => {
        const link = [...document.querySelectorAll('aside a')].find((a) => a.textContent.trim().startsWith(${JSON.stringify(label)}));
        if (!link) return { ms: -1, outline: false, sameFrame: false, found: false };
        const main = document.querySelector('main');
        const before = main.innerHTML;
        const start = performance.now();
        link.click();
        return await new Promise((resolve) => {
          const tick = () => {
            const now = document.querySelector('main');
            if (now && now.innerHTML !== before) resolve({ ms: Math.round(performance.now() - start), outline: Boolean(now.querySelector('[aria-busy="true"]')), sameFrame: document.querySelector('aside') === window.__frame, found: true });
            else if (performance.now() - start > 15000) resolve({ ms: -1, outline: false, sameFrame: document.querySelector('aside') === window.__frame, found: true });
            else requestAnimationFrame(tick);
          };
          tick();
        });
      })()`);
      await shot(`${label.replace(/\W+/g, "-").toLowerCase()}-at-click`);
      // Then wait for the page itself.
      const loaded = await evaluate<number>(`(async () => {
        const start = performance.now();
        while (document.querySelector('main [aria-busy="true"]') && performance.now() - start < 20000) await new Promise((r) => setTimeout(r, 50));
        return Math.round(performance.now() - start);
      })()`);
      await sleep(800);
      await shot(`${label.replace(/\W+/g, "-").toLowerCase()}-loaded`);
      if (!result.found) {
        console.log(`        ${label}: not in the sidebar (skipped)`);
        continue;
      }
      check(result.ms >= 0 && result.ms <= OUTLINE_MS, `${label}: ${result.outline ? "its outline" : "the page"} showed ${result.ms} ms after the click, then the page ${loaded} ms later`);
      check(result.sameFrame, `${label}: the frame stayed as it was`);
    }

    // Sources: a kind's form is drawn when it's opened, and correcting one holds.
    await chrome.navigate(`${SITE}/portal/${slug}/visibility/sources`, 4000);
    const fixed = await evaluate<{ before: number; kinds: number; site: string; to: string } | null>(`(async () => {
      const row = document.querySelector('#sites tbody tr');
      const fold = row?.querySelector('details');
      if (!fold) return null;
      const before = document.querySelectorAll('#sites form, #pages form').length;
      fold.querySelector('summary').click();
      await new Promise((r) => setTimeout(r, 500));
      const select = fold.querySelector('select[name="kind"]');
      if (!select) return { before, kinds: 0, site: '', to: '' };
      const other = [...select.options].find((option) => !option.selected);
      select.value = other.value;
      const result = { before, kinds: select.options.length, site: row.querySelector('td').textContent, to: other.textContent };
      fold.querySelector('button[type="submit"]').click();
      return result;
    })()`);
    check(fixed !== null && fixed.before === 0 && fixed.kinds > 1, `Sources: a kind's form comes when it's opened (${fixed?.before ?? "?"} before, then ${fixed?.kinds ?? 0} kinds to choose from)`);
    if (fixed?.kinds) {
      const held = await evaluate<boolean>(`(async () => {
        const start = performance.now();
        while (performance.now() - start < 20000) {
          const row = [...document.querySelectorAll('#sites tbody tr')].find((tr) => tr.querySelector('td').textContent === ${JSON.stringify(fixed.site)});
          if (row?.querySelector('summary')?.textContent === ${JSON.stringify(fixed.to)}) return true;
          await new Promise((r) => setTimeout(r, 200));
        }
        return false;
      })()`);
      await shot("sources-corrected");
      check(held, `${fixed.site} corrected to “${fixed.to}”: the page says so`);
    }

    // While a revision holds the workspace, the draft's page says so, and redraws itself when it's done: no reload.
    if (piece) {
      await withRetry(() => sql`
        insert into workspace_locks (organization_id, token, holder, locked_until)
        values (${orgId}, gen_random_uuid(), ${`revise ${piece}`}, now() + interval '5 minutes')`);
      await chrome.navigate(`${SITE}/portal/${slug}/content/${piece}`, 4000);
      const shownBusy = await evaluate<boolean>(`document.body.innerText.includes('Being revised now')`);
      await withRetry(() => sql`delete from workspace_locks where organization_id = ${orgId}`);
      const cleared = await evaluate<number>(`(async () => {
        const start = performance.now();
        while (performance.now() - start < 20000) {
          if (!document.body.innerText.includes('Being revised now')) return Math.round(performance.now() - start);
          await new Promise((r) => setTimeout(r, 200));
        }
        return -1;
      })()`);
      check(shownBusy, "while a revision holds the workspace, the draft's page says it's being revised");
      check(cleared >= 0, `when it's done, the page redraws itself, with no reload (${cleared} ms after the workspace was free)`);
    }

    // After an action, nothing kept from before it is shown: approve the draft, then the count and Content say so.
    if (piece) {
      await chrome.navigate(`${SITE}/portal/${slug}/content/${piece}`, 4000);
      const approvable = await evaluate<boolean>(`Boolean([...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Approve'))`);
      if (!approvable) console.log("        the draft can't be approved as it is (skipped the check after an action)");
      else {
        // Visit Content first, so the browser has a copy of it from before the approval.
        await evaluate(`[...document.querySelectorAll('aside a')].find((a) => a.textContent.trim().startsWith('Content')).click()`);
        await sleep(3000);
        await evaluate(`history.back()`);
        await sleep(3000);
        await evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Approve').click()`);
        // Approving takes a few round trips (the check, the lock, the history and the summary): wait until the page says it's done.
        const took = await evaluate<number>(`(async () => {
          const start = performance.now();
          while (performance.now() - start < 30000) {
            const button = [...document.querySelectorAll('button')].find((b) => /^Approv/.test(b.textContent.trim()));
            if (!button) return Math.round(performance.now() - start);
            await new Promise((r) => setTimeout(r, 100));
          }
          return -1;
        })()`);
        console.log(`        approving took ${took} ms here`);
        await sleep(500);
        const count = await evaluate<string | null>(`document.querySelector('aside a[href$="/content"] [aria-label$="waiting"]')?.textContent ?? null`);
        await evaluate(`[...document.querySelectorAll('main a, aside a')].find((a) => a.getAttribute('href')?.endsWith('/content') && a.closest('aside')).click()`);
        await sleep(3000);
        await evaluate(`[...document.querySelectorAll('nav a')].find((a) => a.textContent.trim().startsWith('Approved')).click()`);
        await sleep(3000);
        const approved = await evaluate<boolean>(`Boolean([...document.querySelectorAll('main a')].find((a) => a.getAttribute('href')?.endsWith(${JSON.stringify(`/content/${piece}`)})))`);
        await shot("content-after-approving");
        check(count === null, `after approving, the sidebar's count of drafts waiting is gone (${count ?? "none"})`);
        check(approved, "after approving, Content lists the draft as approved, not the copy from before");
      }
    }
    console.log(`        screenshots: ${chrome.shots}`);
  } finally {
    await chrome.close();
  }
}
