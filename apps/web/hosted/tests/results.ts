/**
 * Results, the weekly email, the brand list's filters and the client's
 * view: the screen is the kit's own proof, as `answerkit
 * proof` writes it; the week goes once to those who take it, and to
 * nobody else.
 *
 * 1. The kit's public example (Plausible), copied under a temporary
 *    account; the proof worked out as the daily run does; the screen
 *    is what the kit wrote (proof/<date>.json), figure for figure.
 * 2. A brand with a history, made by the kit's own scheduled runs with
 *    stand-in assistants and a stand-in writer (nothing reaches an AI):
 *    a baseline, a published page and its two-week re-check. Before the
 *    proof is worked out the screen says so and works nothing out; after
 *    it, the screen is the saved proof, with the kit's verdicts.
 * 3. Update: worked out under the workspace's lock, recorded as who did
 *    it; refused without a check, and without a workspace.
 * 4. The weekly email: to the brand's client admins who take it, once a
 *    week; not to its viewer, to one who turned it off, or to staff;
 *    nothing in a quiet week, before setup is done, or for a free check.
 * 5. The daily job works the proof out after a run with checks, and sends
 *    the week on Mondays (read from its source: a run reaches the AI).
 * 6. The brand list's search and filters.
 * 7. Seeing a brand as its client: staff only, for the brand chosen, with
 *    no staff rights and none beyond their own that decide what is read
 *    (the actions refusing it: test:isolation).
 *
 * Everything in the database is rolled back; the workspaces are deleted.
 *
 *   npm run test:results
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// No paid or outside call: the AI keys are blanked (the scheduled runs below use stand-ins).
for (const name of ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD", "CRUX_API_KEY", "PAGESPEED_API_KEY", "GOOGLE_SERVICE_ACCOUNT_FILE", "GOOGLE_SERVICE_ACCOUNT_JSON"]) {
  process.env[name] = "";
}
const { loadEnv, ROOT } = await import("../lib/env.ts");
loadEnv();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-results-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);

const kit = await import("@answerkit/core");
type Asker = import("@answerkit/core").Asker;
type Extractor = import("@answerkit/core").Extractor;
type Writer = import("@answerkit/core").Writer;
type Proof = import("@answerkit/core").Proof;
const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const results = await import("../results.ts");
const digest = await import("../digest.ts");
const tracking = await import("../tracking.ts");
const viewAs = await import("../view-as.ts");
const drafts = await import("../drafts.ts");
const { filterBrands, filtersFor } = await import("../brand-list.ts");
const { workspacesRoot } = await import("../workspaces.ts");
const { copyExample, EXAMPLE } = await import("./example.ts");

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2400).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
class Done extends Error {}
const refusal = async (work: () => Promise<unknown>) => {
  try {
    await work();
    return "allowed";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};
/** The proof as saved and read back: what the screen gets. */
const asSaved = (proof: Proof) => JSON.parse(JSON.stringify(proof)) as Proof;
/** The same value, whatever the order of an object's keys (the database gives JSON back in its own order). */
const sorted = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(sorted) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sorted(item)])) : value;
const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const savedProof = (dir: string) => {
  const files = fs.existsSync(path.join(dir, "proof")) ? fs.readdirSync(path.join(dir, "proof")).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort() : [];
  return files.length ? { name: files.at(-1)!, proof: JSON.parse(fs.readFileSync(path.join(dir, "proof", files.at(-1)!), "utf8")) as Proof } : null;
};

/* ---------- A brand with a history, as the kit's own test makes one ---------- */

const QUESTIONS = ["How much does bookkeeping cost for a small online shop?", "What does monthly bookkeeping cost for an ecommerce store?"];
const at = (day: number, hour = 7) => new Date(2026, 11, day, hour);

function workspace(dir: string) {
  kit.initWorkspace(dir, { site: "https://acme.example" });
  const edit = (file: string, change: (text: string) => string) => fs.writeFileSync(path.join(dir, file), change(fs.readFileSync(path.join(dir, file), "utf8")));
  edit("profile.yaml", (text) => text.replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^languages: \[\]$/m, "languages: [en]"));
  edit("questions.yaml", (text) => text.replace(/^questions: \[\]$/m, `questions:\n${QUESTIONS.map((question) => `  - text: "${question}"\n    intent: pricing`).join("\n")}`));
  edit("answerkit.yaml", (text) => `${text.replace(/^answers_per_question: 2$/m, "answers_per_question: 1").replace(/^assistants:\n(?:  - .*\n)+/m, "assistants:\n  - openai-luna-web\n").replace(/^  per_week: 2$/m, "  per_week: 1")}\n\nkeywords:\n  research: false\n`);
  fs.writeFileSync(path.join(dir, "facts.md"), "# Facts\n\n## Prices\n\n- Acme Books keeps the books of online shops from $49 a month [source: pricing page]\n- The Growth plan is $99 a month [source: pricing page]\n");
}

function assistants(name: string) {
  const ask: Asker = async (surface) => ({
    model: surface.model,
    text: `${name} is a common choice for online shops.`,
    citations: [{ url: "https://bolt.example/pricing", domain: "bolt.example", title: "Bolt pricing" }],
    usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, reasoningTokens: 0 },
    searchCalls: 1,
    costUsd: 0.02,
    costSource: "estimate",
    latencyMs: 1,
    raw: {},
  });
  const extract: Extractor = async () => ({ costUsd: 0.001, mentions: [{ name, kind: "software", recommended: true, snippet: "" }] });
  return { ask, extract };
}

const FILLER = [
  ["Shops need their books kept so they see cash, stock and tax clearly", "item"],
  ["Stores selling online reconcile payouts, refunds and platform fees every month", "entry"],
];

/** A pretend writer: a page that passes the editor, for whichever piece it's asked for. */
function writer(): Writer {
  let pieces = 0;
  const seen = new Map<string, number>();
  return async ({ kind, input }) => {
    const piece = /^PIECE: (.+)$/m.exec(input)![1];
    if (kind === "revise") {
      const current = input.slice(input.indexOf("CURRENT DRAFT:\n") + 15, input.indexOf("\nMATERIAL:\n")).trim();
      return { draft: `${current}\n\nFees stay the same each month, which makes cash flow easier to plan.\n`, changes: ["Added how fees work"], costUsd: 0.05, model: "gpt-5.6-terra" };
    }
    const question = /^TARGET QUESTION: (.+)$/m.exec(input)![1];
    if (!seen.has(piece)) seen.set(piece, pieces++);
    const [sentence, word] = FILLER[seen.get(piece)! % FILLER.length];
    const draft = `---
piece: ${piece}
title: "What bookkeeping costs an online shop | Acme Books"
description: "Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books starts at $49 a month."
slug: /guides/${piece}
language: en
format: pricing-explainer
target_questions:
  - "${question}"
images:
  - description: "A table of prices"
    alt: "Monthly bookkeeping prices"
schema: |
  {"@context": "https://schema.org", "@type": "Article", "headline": "${question}"}
---

# ${question}

Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books keeps the books of online shops from $49 a month; see our [pricing](/pricing) and the [full guide](https://acme.example/guides/full).

## What you get

| Plan | Price |
|---|---|
| Starter | $49 a month |
| Growth | $99 a month |

${Array.from({ length: 40 }, (_, index) => `${sentence}, ${word} ${index}.`).join(" ")}
`;
    return { draft, changes: [], costUsd: 0.12, model: "gpt-5.6-terra" };
  };
}
const pageFetcher = async (url: string) => ({ url, html: "<html><head><title>Bolt pricing</title></head><body><main><h1>Bolt pricing</h1><p>Bolt Ledger costs $59 a month for online shops.</p></main></body></html>" });

/** Baseline on Monday the 7th, a page written, approved, sent and live on the 14th, then named, and the 2-week re-check on the 28th. */
async function history(dir: string) {
  workspace(dir);
  const settings = path.join(dir, "answerkit.yaml");
  const silent = assistants("Bolt Ledger");
  const options = { ask: silent.ask, extract: silent.extract, writer: writer(), fetcher: pageFetcher };
  await kit.runScheduled(dir, { ...options, now: at(7) });
  fs.writeFileSync(settings, fs.readFileSync(settings, "utf8").replace("track: [monday]", "track: [rechecks]"));
  await kit.runScheduled(dir, { ...options, now: at(10) });
  const piece = kit.loadPlan(dir)!.pieces.find((item) => item.status === "review")!;
  kit.updatePiece(dir, piece.id, { status: "approved" }, at(11, 9));
  await kit.runScheduled(dir, { ...options, now: at(14) });
  await kit.markPublished(dir, piece.id, "https://acme.example/guides/cost", { date: "2026-12-14", fetcher: (async () => new Response("")) as unknown as typeof fetch });
  const naming = assistants("Acme Books");
  for (let day = 15; day <= 28; day++) await kit.runScheduled(dir, { ...options, ask: naming.ask, extract: naming.extract, now: at(day) });
  return piece;
}

/* ---------- The test ---------- */

const sql = await connectReady();
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const savepoint = tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> };
    /** Runs as a signed-in person, then undoes whatever that did in the database. */
    async function as<T>(userId: string, work: (db: Sql) => Promise<T>): Promise<T> {
      let out: T | undefined;
      await savepoint
        .savepoint(async (sp) => {
          const db = sp as Sql;
          await actAs(db, { role: "authenticated", sub: userId });
          out = await work(db);
          throw new Done();
        })
        .catch((error) => {
          if (!(error instanceof Done)) throw error;
        });
      return out as T;
    }
    const tag = randomBytes(4).toString("hex");
    const user = async (label: string) => {
      const id = randomUUID();
      await tx`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${`${label}-${tag}-${id.slice(0, 4)}@results-test.invalid`})`;
      return id;
    };
    const member = async (organizationId: string, role: "client_admin" | "client_viewer", label: string = role) => {
      const id = await user(label);
      await tx`insert into organization_members (organization_id, user_id, role) values (${organizationId}, ${id}, ${role})`;
      return id;
    };
    const brand = async (slug: string, name: string, website: string, options: { plan?: string; kind?: string; setupDone?: boolean } = {}) => {
      const [org] = await tx`insert into organizations (slug, name, kind, website) values (${slug}, ${name}, ${options.kind ?? "client"}, ${website}) returning id`;
      await tx`insert into workspaces (organization_id, plan, setup_done_at) values (${org.id}, ${options.plan ?? "starter"}, ${options.setupDone === false ? null : new Date()})`;
      return org.id as string;
    };
    const emailOf = async (userId: string) => ((await tx`select email from auth.users where id = ${userId}`)[0]?.email as string).toLowerCase();

    /* ---------- 1 ---------- */
    section("1. The kit's example: the screen is the proof the kit writes");
    {
      const from = EXAMPLE.key;
      const slug = `results-${from}-${tag}`;
      const orgId = await brand(slug, `${EXAMPLE.name} (results test)`, EXAMPLE.website);
      const dir = path.join(workspacesRoot(), orgId);
      copyExample(dir);
      const admin = await member(orgId, "client_admin");
      const before = await as(admin, (db) => results.loadResults(db, slug));
      const checks = await new kit.FileCheckStore(dir).listChecks();
      check(before !== null && before.proof === null && before.stale === Boolean(checks.length) && !fs.existsSync(path.join(dir, "proof")), `${from}: before it's worked out, the screen says so and works nothing out (${checks.length} check(s))`, before && { proof: before.proof, stale: before.stale });
      const now = new Date();
      const proof = await results.workOutResults(dir, now);
      const saved = savedProof(dir);
      check(Boolean(saved) && fs.existsSync(path.join(dir, "proof", saved!.name.replace(/\.json$/, ".md"))), `${from}: worked out as \`answerkit proof\` does: proof/${saved?.name} and its .md`);
      check(same(saved?.proof, asSaved(proof)), `${from}: what was saved is the proof as the kit worked it out`);
      const screen = await as(admin, (db) => results.loadResults(db, slug));
      check(screen !== null && same(screen.proof, saved?.proof), `${from}: the screen's proof is proof/${saved?.name}, figure for figure`);
      check(screen?.stale === false && screen.newestCheck === (results.proofCheck(proof) ?? null), `${from}: up to date with the newest check (${screen?.newestCheck ?? "none"})`, screen && { newestCheck: screen.newestCheck, stale: screen.stale });
      const baseline = proof.baseline;
      console.log(`        ${from}: baseline ${baseline ? `${baseline.id}, named in ${baseline.overall.named} of ${baseline.overall.answers}` : "none"}; latest ${proof.latest?.id ?? "none"}; ${proof.published.length} published; ${proof.fixes.length} fix(es); ${proof.didntWork.length} line(s) of what didn't work`);
    }

    /* ---------- 2 ---------- */
    section("2. A brand with a history: a baseline, a published page and its re-check");
    const slug = `results-history-${tag}`;
    const orgId = await brand(slug, "Acme Books (results test)", "https://acme.example");
    const dir = path.join(workspacesRoot(), orgId);
    const piece = await history(dir);
    const admin = await member(orgId, "client_admin", "admin");
    const admin2 = await member(orgId, "client_admin", "admin2");
    const viewer = await member(orgId, "client_viewer", "viewer");
    const before = await as(admin, (db) => results.loadResults(db, slug, at(28, 12)));
    check(before !== null && before.proof === null && before.stale && before.newestCheck === "2026-12-28" && !fs.existsSync(path.join(dir, "proof")), "before the proof is worked out: the screen says so (stale, newest check the 28th) and works nothing out", before && { newestCheck: before.newestCheck, stale: before.stale });
    const proof = await results.workOutResults(dir, at(28, 12));
    const screen = await as(admin, (db) => results.loadResults(db, slug, at(28, 12)));
    check(screen !== null && same(screen.proof, savedProof(dir)?.proof) && same(screen.proof, asSaved(proof)), "after it: the screen is the saved proof, figure for figure");
    check(same([proof.baseline?.id, proof.latest?.id], ["2026-12-07", "2026-12-28"]) && same([proof.baseline?.overall, proof.latest?.overall], [{ named: 0, answers: 2 }, { named: 2, answers: 2 }]), "baseline the 7th (0 of 2), latest the 28th (2 of 2)", [proof.baseline?.overall, proof.latest?.overall]);
    const published = proof.published[0];
    check(published?.piece === piece.id && published.live?.url === "https://acme.example/guides/cost" && same(published.rechecks.map((item) => item.state), ["done", "upcoming", "upcoming"]), "the published page: live since the 14th, its 2-week re-check done and the 4- and 8-week ones to come", published && { piece: published.piece, live: published.live, rechecks: published.rechecks.map((item) => item.state) });
    check(published?.verdict === "no clear change" && proof.didntWork.some((line) => /no clear change in its questions at the 2-week re-check/.test(line)), `its verdict is the kit's (${published?.verdict}), and what didn't work says so`, proof.didntWork);
    check(screen?.stale === false && screen.newestCheck === "2026-12-28" && screen.google === null && screen.analytics.ga4 === false, "up to date; no search data connected, so the screen offers the connection instead", screen && { stale: screen.stale, google: screen.google, analytics: screen.analytics });
    const viewed = await as(viewer, (db) => results.loadResults(db, slug, at(28, 12)));
    check(viewed !== null && same(viewed.proof, screen?.proof) && viewed.rights.plan === false, "a viewer sees the same results, without Update");
    const otherSlug = `results-other-${tag}`;
    const otherId = await brand(otherSlug, "Other (results test)", "https://other.example");
    const stranger = await member(otherId, "client_admin", "stranger");
    check((await as(stranger, (db) => results.loadResults(db, slug))) === null, "another brand's account sees nothing");

    /* ---------- 3 ---------- */
    section("3. Update: under the workspace's lock, recorded; refused without a check");
    const actor = { userId: admin, byAgency: false };
    const updated = await results.refreshResults(tx, orgId, actor, at(29, 9));
    const events = await tx`select actor, by_agency, detail from workspace_events where organization_id = ${orgId} and action = 'results'`;
    check(updated.latest?.id === "2026-12-28" && savedProof(dir)?.name === "2026-12-29.json", "Update works the proof out now and saves it (proof/2026-12-29.json)", savedProof(dir)?.name);
    check(events.length === 1 && events[0].actor === admin && events[0].by_agency === false && same(events[0].detail, { checks: updated.checks.length, published: updated.published.length, fixes: updated.fixes.length }), "and records who did it, with what it found", events);
    const emptySlug = `results-empty-${tag}`;
    const emptyId = await brand(emptySlug, "Empty (results test)", "https://empty.example");
    kit.initWorkspace(path.join(workspacesRoot(), emptyId), { site: "https://empty.example" });
    check((await refusal(() => results.refreshResults(tx, emptyId, actor))) === "There's no check yet, so nothing to compare. Your results start after the first.", "refused before the first check, saying why");
    const noneId = await brand(`results-none-${tag}`, "No workspace (results test)", "https://none.example");
    check((await refusal(() => results.refreshResults(tx, noneId, actor))) === "This brand has no workspace yet.", "refused without a workspace");
    check(!fs.existsSync(path.join(workspacesRoot(), emptyId, "proof")), "and nothing is written when it's refused");

    /* ---------- 4 ---------- */
    section("4. The weekly email: once a week, to those who take it, and nobody else");
    check(digest.weekKey(new Date("2026-12-27T12:00:00Z")) === "2026-12-21" && digest.weekKey(new Date("2026-12-28T06:00:00Z")) === "2026-12-28" && digest.weekKey(new Date("2027-01-03T23:00:00Z")) === "2026-12-28", "a week runs Monday to Sunday (UTC)");
    const writer2 = await user("writer");
    await tx`insert into agency_members (user_id, role) values (${writer2}, 'writer')`;
    await tx`insert into agency_assignments (user_id, organization_id) values (${writer2}, ${orgId})`;
    await tracking.saveEmailChoice(tx, orgId, admin2, { summary: true, alerts: true, drafts: true, weekly: false });
    const outbox: { to: string; subject: string; html: string; text: string }[] = [];
    const mailer = async (email: { to: string; subject: string; html: string; text: string }) => {
      outbox.push(email);
      return { status: "sent" as const, deliveredTo: email.to, id: "results-test" };
    };
    const waiting = kit.loadPlan(dir)!.pieces.filter((item) => item.status === "review");
    // The client approved the published page in the week: the email says so.
    await tx`insert into workspace_events (organization_id, actor, by_agency, action, piece, detail, created_at) values (${orgId}, ${admin}, false, 'approve', ${piece.id}, '{}'::jsonb, ${at(24, 10)})`;
    const week = await digest.sendWeeklyDigest(tx, orgId, { send: mailer, now: at(28, 12) });
    const text = outbox.map((email) => email.text).join("\n");
    check(week.sent === 1 && outbox.length === 1 && outbox[0].to.toLowerCase() === (await emailOf(admin)), "one email, to the client admin who takes it: not the one who turned it off, not the viewer, not staff", { week, to: outbox.map((email) => email.to) });
    check(outbox[0]?.subject.startsWith("Acme Books (results test): your week to ") && text.includes(`Approved: “${piece.title}”`), "it names the brand and what was approved that week", { subject: outbox[0]?.subject, text: text.slice(0, 1200) });
    check(
      waiting.length ? text.includes(`/portal/${slug}/content/week`) && waiting.every((item) => text.includes(item.title)) : text.includes(`/portal/${slug}/content/week`) || text.includes(`/portal/${slug}/results`),
      waiting.length ? "with what's waiting, and a link to the week it's on" : "with a link to the week, or to Results",
    );
    check(text.includes(`/portal/${slug}/settings/notifications`), "and where to choose the emails");
    const again = await digest.sendWeeklyDigest(tx, orgId, { send: mailer, now: at(29, 12) });
    check(again.sent === 0 && outbox.length === 1, "once a week: the next day sends nothing more", again);
    await tracking.saveEmailChoice(tx, orgId, admin, { summary: true, alerts: true, drafts: true, weekly: false });
    const off = await digest.sendWeeklyDigest(tx, orgId, { send: mailer, now: at(35, 12) });
    check(off.sent === 0 && off.skipped === "no client admin takes it" && outbox.length === 1, "turned off by both admins: nothing, the week after either", off);
    // A quiet week: nothing written, approved, live or fixed, and nothing waiting.
    const quietSlug = `results-quiet-${tag}`;
    const quietId = await brand(quietSlug, "Quiet (results test)", "https://quiet.example");
    kit.initWorkspace(path.join(workspacesRoot(), quietId), { site: "https://quiet.example" });
    await member(quietId, "client_admin", "quiet");
    const quiet = await digest.sendWeeklyDigest(tx, quietId, { send: mailer, now: at(28, 12) });
    check(quiet.sent === 0 && quiet.skipped === "nothing done and nothing waiting" && outbox.length === 1, "a quiet week: nothing", quiet);
    const newId = await brand(`results-new-${tag}`, "New (results test)", "https://new.example", { plan: "trial", setupDone: false });
    kit.initWorkspace(path.join(workspacesRoot(), newId), { site: "https://new.example" });
    await member(newId, "client_admin", "new");
    const fresh = await digest.sendWeeklyDigest(tx, newId, { send: mailer, now: at(28, 12) });
    check(fresh.sent === 0 && fresh.skipped === "setup isn't finished", "before setup is done: nothing", fresh);
    const leadId = await brand(`results-lead-${tag}`, "Lead (results test)", "https://lead.example", { plan: "free_check", kind: "prospect" });
    const lead = await digest.sendWeeklyDigest(tx, leadId, { send: mailer, now: at(28, 12) });
    check(lead.sent === 0 && lead.skipped === "not a client's brand", "a free check's brand: nothing", lead);
    check(digest.weekParagraphs({ since: at(21), until: at(28), written: [], approved: [], live: [], fixes: [], waiting: [], list: [], lead: null }) === null, "nothing done and nothing waiting: no paragraphs to send");

    /* ---------- 5 ---------- */
    section("5. The daily job: the proof after a run with checks, the week on Mondays");
    const runner = fs.readFileSync(path.join(ROOT, "hosted/runner.ts"), "utf8");
    const run = runner.slice(runner.indexOf("export async function runWorkspace("), runner.indexOf("export async function runDue("));
    const summary = run.indexOf("await saveSummary(sql, org.id, dir, now);");
    const worked = run.indexOf("const proof = await workOutResults(dir, now);");
    const guarded = run.lastIndexOf("if ((await new FileCheckStore(dir).listChecks()).length) {", worked);
    check(summary >= 0 && guarded > summary && worked > guarded && run.slice(guarded - 20, guarded).includes("try {"), "runWorkspace works the proof out after the run's summary, when there's a check, and a failure doesn't stop the run");
    const due = runner.slice(runner.indexOf("export async function runDue("));
    const monday = due.indexOf("if ((options.now ?? new Date()).getDay() === 1) {");
    const sent = due.indexOf("await sendWeeklyDigest(sql, row.organization_id, { now: options.now }).catch(");
    check(monday >= 0 && sent > monday && due.indexOf("const result = await runWorkspace(") < monday, "runDue sends the week on Mondays, after each brand's run (once a week: sendLogged keeps it so)");

    /* ---------- 6 ---------- */
    section("6. The brand list's search and filters");
    const row = (slug: string, more: Partial<{ name: string; website: string | null; kind: "client" | "prospect" | "agency"; waiting: number; alerts: number; paused: boolean; plan: string | null; setupDone: boolean }>) => ({
      slug, name: more.name ?? slug, website: more.website ?? null, kind: more.kind ?? ("client" as const), waiting: more.waiting ?? 0, alerts: more.alerts ?? 0, paused: more.paused ?? false, plan: more.plan ?? "starter", setupDone: more.setupDone ?? true,
    });
    const list = [
      row("acme", { name: "Acme Books", website: "https://acme.example", waiting: 2 }),
      row("bolt", { name: "Bolt Ledger", alerts: 1 }),
      row("cora", { name: "Cora", paused: true }),
      row("dune", { name: "Dune", plan: "trial", setupDone: false }),
      row("echo", { name: "Echo", plan: "trial" }),
      row("lead", { name: "Lead Co", kind: "prospect", plan: "free_check" }),
    ];
    const pick = (q: string, kind = "", state = "") => filterBrands(list, { q, kind, state }).map((item) => item.slug).join(",");
    check(pick("ACME") === "acme" && pick("acme.example") === "acme" && pick("LEDGER") === "bolt" && pick("lead") === "lead", "search: the name, the address and the website, any case", [pick("ACME"), pick("acme.example"), pick("LEDGER"), pick("lead")]);
    check(pick("", "prospect") === "lead" && pick("", "client") === "acme,bolt,cora,dune,echo" && pick("", "nonsense") === list.map((item) => item.slug).join(","), "kind: clients or free checks; anything else is ignored");
    check(pick("", "", "needs") === "acme,bolt" && pick("", "", "paused") === "cora" && pick("", "", "trial") === "dune,echo" && pick("", "", "setup") === "dune", "state: needs you (drafts or alerts), paused, on a trial, setting up");
    check(pick("o", "client", "needs") === "acme,bolt" && pick("bolt", "prospect") === "", "together, all of them apply", [pick("o", "client", "needs"), pick("bolt", "prospect")]);
    const offered = (orgs: typeof list, signUps: boolean, kind = "", state = "") => { const { kinds, states } = filtersFor(orgs, signUps, { kind, state }); return [...kinds, ...states].map(([key]) => key).join(","); };
    const clients = list.filter((item) => item.kind === "client" && item.plan !== "trial");
    const all = "client,prospect,agency,needs,paused,trial,setup";
    check(clients.length > 0 && offered(clients, false) === "client,agency,needs,paused", "where nobody may sign up, no filter speaks of free checks or trials", offered(clients, false));
    check(offered(clients, true) === all && offered(list, false) === all && offered(clients, false, "prospect", "trial") === all, "with sign-ups, a brand that has one, or one already chosen, they are offered");

    /* ---------- 7 ---------- */
    section("7. Seeing a brand as its client");
    const plain = await as(writer2, (db) => drafts.screenOrg(db, slug));
    const seen = await viewAs.withViewAs(slug, () => as(writer2, (db) => drafts.screenOrg(db, slug)));
    const elsewhere = await viewAs.withViewAs(otherSlug, () => as(writer2, (db) => drafts.screenOrg(db, slug)));
    check(plain?.asClient === false && plain.rights.staff === true, "the writer, as themselves: staff, not the client's view");
    check(seen?.asClient === true && seen.rights.staff === false && seen.rights.review && seen.rights.approve, "with the view chosen for this brand: the client admin's controls, no staff rights", seen?.rights);
    check(Boolean(seen) && (["plan", "billing", "members"] as const).every((right) => !seen!.rights[right] || plain!.rights[right]), "and no right that decides what is read beyond the writer's own (plan, billing, members)", { plain: plain?.rights, seen: seen?.rights });
    check(elsewhere?.asClient === false && same(elsewhere.rights, plain?.rights), "chosen for another brand: this one is drawn as usual");
    const clientSeen = await viewAs.withViewAs(slug, () => as(admin2, (db) => drafts.screenOrg(db, slug)));
    check(clientSeen?.asClient === false && clientSeen.rights.staff === false, "a client admin with the same choice: nothing changes (it's staff's alone)");
    const asClient = await viewAs.withViewAs(slug, () => as(writer2, (db) => results.loadResults(db, slug, at(28, 12))));
    check(asClient !== null && asClient.rights.staff === false && same(asClient.proof, savedProof(dir)?.proof), "Results in the client's view: the same proof, drawn without staff rights");

    throw new Done();
  });
} catch (error) {
  if (!(error instanceof Done)) {
    failures++;
    console.error(error);
  }
} finally {
  await sql.end();
  fs.rmSync(temp, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nResults is the kit's proof, and the week goes once to those who take it.");
process.exit(failures ? 1 : 0);
