/**
 * A new person signs up, confirms their email, sets up and starts their
 * trial, on the running site (npm run dev on port 3100), as a browser
 * with JavaScript off would.
 *
 * - The form at /start: a bot's filled-in hidden field and a short
 *   password make nothing.
 * - The account: made with Supabase's real admin API (startSignup, as the
 *   form does; the email is captured here, not sent). Signing in before
 *   confirming doesn't work.
 * - Its real confirmation link signs the person in and lands on getting
 *   started: the questions drafted from the site (about $0.001 of
 *   AI) while the site's first audit runs.
 * - A signed-in stranger gets a 404 for it, and their post of a step
 *   changes nothing.
 * - The four steps, each saved when it's left; without three facts the
 *   trial doesn't start, and what was typed stays.
 * - The audit's result on the last step, before they start.
 * - Start my free trial: the first run (a check of the questions on
 *   ChatGPT and Google, the plan and the first article: real AI, within the trial's
 *   cap of $1.50; the site isn't audited again), its progress shown live
 *   (the status route and Home's list), then Home shows the trial.
 *
 * At the end the brand, both people and the workspace are deleted
 * (--keep keeps the brand, paused, and its people, to look at).
 *
 *   npm run test:signup-live [-- --site https://simpleanalytics.com --brand "Simple Analytics"] [-- --keep]
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { FileCheckStore, latestAudit, loadPlan, loadWorkspace, sourcedFacts } from "@answerkit/core";
import { connectReady, withRetry } from "../lib/db.ts";
import type { Rendered } from "../lib/email.ts";
import { loadEnv, requireEnv } from "../lib/env.ts";
import { startSignup, supabaseAuthAdmin } from "../signup.ts";
import { keyFilesIn, workspaceDir } from "../workspaces.ts";
import { Browser, decode, notice, SITE, text } from "./web.ts";

const { values: args } = parseArgs({
  options: {
    site: { type: "string", default: "https://simpleanalytics.com" },
    brand: { type: "string", default: "Simple Analytics" },
    keep: { type: "boolean", default: false },
  },
});
loadEnv();

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2000).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const sql = await connectReady();
const admin = createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false } }).auth.admin;
const tag = randomBytes(4).toString("hex");
const email = `trial-${tag}@signup-test.invalid`;
const password = randomBytes(18).toString("base64url");
const made: { orgId?: string; users: string[]; dir?: string } = { users: [] };
let spent = 0;

try {
  const probe = await fetch(`${SITE}/login`, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
  if (!probe || !(await probe.text()).includes("/portal")) throw new Error(`The site isn't running at ${SITE} (npm run dev -- --port 3100).`);
  const taken = await withRetry(() => sql`select slug, website from organizations where kind in ('client', 'agency') and website is not null`);
  const host = new URL(args.site!).hostname.replace(/^www\./, "");
  if (taken.some((org) => new URL(org.website).hostname.replace(/^www\./, "") === host)) throw new Error(`${args.site} already has a client account; pick another --site.`);

  section("The sign-up form, on the site");
  const browser = new Browser();
  const form = await browser.get("/start?from=kit-report");
  check(form.status === 200 && text(form.html).includes("Start your free trial") && form.html.includes('value="kit-report"'), "/start shows the form, carrying where the visitor came from");
  const isForm = (html: string) => html.includes('name="password"') && html.includes('name="website"');
  const nothingFor = async (address: string) => {
    const [row] = await withRetry(() => sql`select (select count(*)::int from signups where email = ${address}) + (select count(*)::int from auth.users where email = ${address}) as n`);
    return row.n === 0;
  };
  const bot = `bot-${tag}@signup-test.invalid`;
  const trapped = await browser.submit("/start?from=kit-report", form.html, isForm, { email: bot, password, brand: "Bot Brand", website: "bot-brand.example", company_size: "11-50" });
  check(trapped.status === 200 && text(trapped.html).includes("Check your email"), "a bot that fills in the hidden field is told to check its email, like everyone");
  check(await nothingFor(bot), "and nothing is made for it");
  const weak = `weak-${tag}@signup-test.invalid`;
  const short = await browser.submit("/start?from=kit-report", form.html, isForm, { email: weak, password: "short", brand: "Weak Brand", website: "weak-brand.example" });
  check(short.status === 200 && text(short.html).includes("at least 10 characters") && !text(short.html).includes("Check your email"), "a short password is refused on the form, with what to do");
  check(await nothingFor(weak), "and nothing is made for it");

  section("The account, from Supabase's admin API");
  const sent: Rendered[] = [];
  await startSignup(
    sql,
    { email, password, brand: args.brand!, website: args.site!, origin: "kit-report", ip: `203.0.113.${Math.floor(Math.random() * 250) + 1}` },
    { auth: supabaseAuthAdmin(), send: async (message) => (sent.push(message), { status: "sent", deliveredTo: message.to, id: "captured by the test" }) },
  );
  const [user] = await withRetry(() => sql`select id, email_confirmed_at from auth.users where email = ${email}`);
  if (user) made.users.push(user.id);
  check(Boolean(user && !user.email_confirmed_at), "the account is made, its email not yet confirmed");
  const link = sent[0]?.html.match(/href="([^"]*\/auth\/confirm\?[^"]*)"/)?.[1];
  check(sent.length === 1 && sent[0].to === email && Boolean(link), "the confirmation link is in the email to them");
  const early = await new Browser().signIn(email, password);
  check(!(early.status === 303 && (early.location ?? "").endsWith("/portal")), `signing in before confirming doesn't work (${early.status})`);
  if (!link) throw new Error("No confirmation link.");

  section("Confirming, in the browser");
  const confirmUrl = (() => {
    const url = new URL(decode(link));
    return `${url.pathname}${url.search}`;
  })();
  const confirmPage = await browser.get(confirmUrl);
  check(confirmPage.status === 200 && text(confirmPage.html).includes("Confirm your email"), "the link opens a page to confirm on (mail scanners that open links don't use it up)");
  const confirmed = await browser.submit(confirmUrl, confirmPage.html, (html) => html.includes("token_hash"));
  const slug = confirmed.location?.match(/^\/portal\/([a-z0-9-]+)\/welcome\?reading=1$/)?.[1];
  check(confirmed.status === 303 && Boolean(slug), `confirming signs them in and lands on getting started, the site already being read (${confirmed.status} → ${confirmed.location})`);
  if (!slug) throw new Error("No brand.");
  const [org] = await withRetry(() => sql`
    select o.id, o.kind, o.origin, o.website, w.plan, w.setup_done_at from organizations o join workspaces w on w.organization_id = o.id where o.slug = ${slug}`);
  made.orgId = org.id;
  made.dir = workspaceDir(org.id);
  check(org.kind === "client" && org.plan === "trial" && !org.setup_done_at && org.origin === "kit-report" && org.website === new URL(args.site!).origin, `the brand /portal/${slug}: a client on the trial, not started, from kit-report`);
  const members = await withRetry(() => sql`select user_id, role from organization_members where organization_id = ${org.id}`);
  check(members.length === 1 && members[0].user_id === user.id && members[0].role === "client_admin", "they are its client admin, and its only member");

  // The welcome steps' form: the one with the step and the buttons that move between steps.
  const isStep = (html: string) => html.includes('name="step"') && html.includes('name="goto"') && !html.includes('name="code"');
  const welcome = `/portal/${slug}/welcome`;
  const valuesOf = (html: string, name: string) =>
    [...html.matchAll(/<input\b[^>]*>/g)].map(([tag]) => tag).filter((tag) => tag.includes(` name="${name}"`)).map((tag) => decode(tag.match(/\svalue="([^"]*)"/)?.[1] ?? "")).filter(Boolean);
  const first = await browser.get(`${welcome}?reading=1`);
  check(first.status === 200 && text(first.html).includes("Your business") && text(first.html).includes("Questions") && isStep(first.html), "getting started opens on its first step, with the four steps shown");
  check(/Reading [^ ]+ while you answer|We've read \d/.test(text(first.html)), "and says the site is being read while they answer", text(first.html).match(/(Reading|We've read)[^.]*\./)?.[0]);
  let stepTwo = await browser.get(`${welcome}?step=2`);
  const drafting = Date.now();
  while (!valuesOf(stepTwo.html, "question").length && Date.now() - drafting < 180_000) {
    await wait(5_000);
    stepTwo = await browser.get(`${welcome}?step=2`);
  }
  const questions = valuesOf(stepTwo.html, "question");
  check(stepTwo.status === 200 && questions.length >= 3 && questions.length <= 10, `the questions are drafted from the site in ${Math.round((Date.now() - drafting) / 1000)}s: ${questions.length} of them`, questions);
  const portal = await browser.get("/portal");
  check(portal.status === 307 || portal.status === 303 || portal.status === 200, `the portal opens for them (${portal.status})`);

  section("A stranger");
  const strangerEmail = `stranger-${tag}@signup-test.invalid`;
  const { data: strangerData, error: strangerError } = await admin.createUser({ email: strangerEmail, password, email_confirm: true });
  if (strangerError || !strangerData.user) throw new Error(`Couldn't make a test user: ${strangerError?.message}`);
  made.users.push(strangerData.user.id);
  const stranger = new Browser();
  await stranger.signIn(strangerEmail, password);
  const theirs = await stranger.get(welcome);
  check(theirs.status === 404, `a signed-in stranger gets a 404 for getting started (${theirs.status})`);
  const before = fs.readFileSync(`${made.dir}/questions.yaml`, "utf8");
  const posted = await stranger.submit(`${welcome}?step=2`, stepTwo.html, isStep, { question: "Who is the best at everything, really?", goto: "start" });
  const [afterStranger] = await withRetry(() => sql`select setup_done_at from workspaces where organization_id = ${org.id}`);
  check(fs.readFileSync(`${made.dir}/questions.yaml`, "utf8") === before && !afterStranger.setup_done_at, `their post of a step changes nothing, and starts nothing (${posted.status} → ${notice(posted.location) || posted.location})`);

  section("The four steps, each saved when it's left");
  const stepOne = await browser.get(`${welcome}?step=1`);
  const summary = valuesOf(stepOne.html, "summary")[0] ?? "";
  const one = await browser.submit(`${welcome}?step=1`, stepOne.html, isStep, { summary: summary || "Privacy-first website analytics, without cookies", goto: "2" });
  check(one.status === 303 && one.location === `${welcome}?step=2`, `Your business: saved, on to Questions (${one.location})`);
  const two = await browser.submit(`${welcome}?step=2`, (await browser.get(`${welcome}?step=2`)).html, isStep, { goto: "3" });
  check(two.status === 303 && two.location === `${welcome}?step=3`, `Questions: the drafted ones kept, on to Competitors (${two.location})`);
  const stepThree = await browser.get(`${welcome}?step=3`);
  const competitors = valuesOf(stepThree.html, "competitor");
  const three = await browser.submit(`${welcome}?step=3`, stepThree.html, isStep, { goto: "4" });
  check(three.status === 303 && three.location === `${welcome}?step=4`, `Competitors: ${competitors.length} drafted, kept, on to What only you know (${three.location})`);
  const stepFour = await browser.get(`${welcome}?step=4`);
  check(text(stepFour.html).includes("Start my free trial"), "the last step offers Start my free trial");
  // Without the three facts a page that compares needs: refused, the answers kept, nothing started.
  const factsShort = await browser.submit(`${welcome}?step=4`, stepFour.html, isStep, { prices: "", why: "No cookie banner needed; data stays in the EU", never: "the cheapest", goto: "start" });
  const [notStarted] = await withRetry(() => sql`select setup_done_at from workspaces where organization_id = ${org.id}`);
  check(
    factsShort.status === 303 && (factsShort.location ?? "").startsWith(`${welcome}?step=4&`) && /need at least 3 facts about your business, and we have 2/.test(notice(factsShort.location)) && !notStarted.setup_done_at,
    `without their prices, it doesn't start, and says why: "${notice(factsShort.location)}"`,
  );
  const kept = await browser.get(`${welcome}?step=4`);
  check(text(kept.html).includes("No cookie banner needed"), "what they typed is still there");

  section("The audit's result, before they start");
  const reading = Date.now();
  let audited = await withRetry(() => sql`select first_audit from workspaces where organization_id = ${org.id}`).then(([row]) => row.first_audit as { state?: string; pages?: number; score?: number } | null);
  while (audited?.state !== "done" && audited?.state !== "failed" && Date.now() - reading < 600_000) {
    await wait(10_000);
    audited = await withRetry(() => sql`select first_audit from workspaces where organization_id = ${org.id}`).then(([row]) => row.first_audit);
  }
  check(audited?.state === "done" && (audited.pages ?? 0) > 0, `the first audit, started when they confirmed, read ${audited?.pages ?? 0} pages (${audited?.state ?? "not started"}, ${Math.round((Date.now() - drafting) / 1000)}s after confirming)`, audited);
  const result = await browser.get(`${welcome}?step=4`);
  check(
    text(result.html).includes(`We've read ${(audited?.pages ?? 0).toLocaleString("en")} pages of ${host}`) && (audited?.score === undefined || text(result.html).includes(`${audited.score} readiness`)),
    `the last step shows it before they start: "${text(result.html).match(/We've read [^.]*\./)?.[0] ?? "nothing"}"`,
  );

  section("Start, then the first run, live");
  const answers = { prices: "From $9 a month, billed yearly", why: "No cookie banner needed; data stays in the EU", never: "the cheapest" };
  const start = await browser.submit(`${welcome}?step=4`, kept.html, isStep, { ...answers, goto: "start" });
  check(start.status === 303 && Boolean(start.location?.startsWith(`/portal/${slug}?`)) && notice(start.location).startsWith("Your free trial has started"), `starts the trial, on to Home: "${notice(start.location)}"`);
  const [startedRow] = await withRetry(() => sql`select setup_done_at, trial_started_at from workspaces where organization_id = ${org.id}`);
  check(Boolean(startedRow.setup_done_at && startedRow.trial_started_at), "setup is done and the trial's start kept");
  const facts = fs.readFileSync(`${made.dir}/facts.md`, "utf8");
  check(facts.includes(`${answers.prices} [source: the owner, at setup]`) && facts.includes("- the cheapest") && sourcedFacts(loadWorkspace(made.dir!).facts) >= 3, "their answers are in facts.md, from the owner: enough to start");

  // What the page asks while the run goes (the status route), and Home's live list, until the run lets go of the workspace.
  const running = Date.now();
  const words: string[] = [];
  let homeLive = "";
  let lastRun: { spentUsd?: number; steps?: { job: string; outcome: string; detail: string; piece?: string }[] } | null = null;
  while (Date.now() - running < 900_000) {
    await wait(4_000);
    const status = await browser.get(`/portal/${slug}/status`);
    const busy = status.status === 200 ? ((JSON.parse(status.html) as { busy: string | null }).busy ?? null) : null;
    if (busy && words.at(-1) !== busy) words.push(busy);
    if (busy && !homeLive) {
      const home = await browser.get(`/portal/${slug}`);
      if (text(home.html).includes("Asking ChatGPT and Google your")) homeLive = text(home.html).match(/Reading your site.*?Writing your first article/)?.[0] ?? "the live list";
    }
    const [row] = await withRetry(() => sql`select last_run, last_run_at, public.workspace_busy(organization_id) as busy from workspaces where organization_id = ${org.id}`);
    if (row.last_run_at && !row.busy) {
      lastRun = row.last_run;
      break;
    }
  }
  spent = Number(lastRun?.spentUsd ?? 0);
  check(Boolean(lastRun), `the first run finished (${Math.round((Date.now() - running) / 1000)}s, $${spent.toFixed(4)})`, lastRun);
  for (const step of lastRun?.steps ?? []) console.log(`        ${step.job}${step.piece ? ` ${step.piece}` : ""}: ${step.outcome}, ${step.detail}`);
  console.log(`        the page saw: ${words.join(" → ") || "nothing"}`);
  check(words.some((word) => /^first run: check \d+ of \d+$/.test(word)) && new Set(words.filter((word) => word.startsWith("first run"))).size >= 2, "while it ran, the page was told how far it had got (the first run's check, question by question, then its next part)", words);
  check(Boolean(homeLive), `and Home showed it as a live list (${homeLive.slice(0, 160)})`);
  const dir = made.dir!;
  const plan = loadPlan(dir);
  const written = (plan?.pieces ?? []).filter((piece) => ["writing", "review", "approved", "published"].includes(piece.status));
  const audits = fs.readdirSync(`${dir}/audit`).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name));
  check(Boolean(latestAudit(dir)) && audits.length === 1 && !(lastRun?.steps ?? []).some((step) => step.job === "audit" && step.outcome === "ran"), "the site was audited once: the first run used the audit from getting started", { audits, steps: lastRun?.steps?.map((step) => `${step.job}: ${step.outcome}`) });
  check((await new FileCheckStore(dir).listChecks()).length === 1, "what AI says about them was checked");
  check(written.length === 1, `the first article was written (${written.map((piece) => `${piece.id}: ${piece.status}`).join(", ") || "none"})`);
  check(spent <= 1.5, "within the trial's cap for a run");
  check(!keyFilesIn(dir).length && loadWorkspace(dir).questions.length === questions.length, "the workspace holds no keys, and the questions they saved");

  const home = await browser.get(`/portal/${slug}`);
  check(home.status === 200 && text(home.html).includes("Free trial") && text(home.html).includes(`${written.length} of 3 articles written`) && !text(home.html).includes("Asking ChatGPT and Google your"), "Home shows the trial and where it stands, and the live list is gone");
  const settled = await browser.get(welcome);
  const brandPage = `/portal/${slug}/settings/brand`;
  check(
    (settled.status === 307 && settled.location === brandPage) || (settled.status === 200 && settled.html.includes(`url=${brandPage}`)),
    `getting started, once done, sends them to Settings → Brand (${settled.status} → ${settled.location ?? "in the page"})`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.stack : error);
  failures++;
} finally {
  try {
    if (args.keep && made.orgId) {
      await withRetry(() => sql`update workspaces set status = 'paused' where organization_id = ${made.orgId!}`);
      console.log(`\nKept, paused: the brand (${made.orgId}) and its people (password in this run only).`);
    } else {
      if (made.orgId) {
        // The first run may still hold the workspace if it was cut short; wait for it before deleting.
        for (let tries = 0; tries < 60; tries++) {
          const [row] = await withRetry(() => sql`select public.workspace_busy(${made.orgId!}) as busy`);
          if (!row.busy) break;
          await wait(10_000);
        }
        await withRetry(() => sql`delete from signups where organization_id = ${made.orgId!}`);
        await withRetry(() => sql`delete from organizations where id = ${made.orgId!}`);
      }
      for (const id of made.users) await admin.deleteUser(id);
      await withRetry(() => sql`delete from email_log where to_email like ${`%-${tag}@signup-test.invalid`}`);
      if (made.dir) fs.rmSync(made.dir, { recursive: true, force: true, maxRetries: 3 });
    }
  } finally {
    await sql.end();
  }
}

console.log(`\nAI spent: $${spent.toFixed(4)} on the first run, and about $0.001 drafting setup.`);
console.log(failures ? `${failures} check(s) failed` : "A new person reached a working trial without us, and only they can see it.");
process.exitCode = failures ? 1 : 0;
