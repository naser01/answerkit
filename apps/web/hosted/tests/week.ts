/**
 * Content → This week, through the portal: the week's list and what can
 * be done with it.
 *
 * - A brand with nothing connected but its checks, a page whose re-check
 *   showed no rise, and a plan: the week lists its new pages and its
 *   improvement, each with why and its figures, and what became of last
 *   week's.
 * - Approve all that are ready, and no other; swap a piece for the next
 *   in line; skip one with a reason, which the plan and the topic pick
 *   then know, whatever the words; bring it back.
 * - A page's history with its figures, on its piece and in Results; left
 *   alone, nothing is proposed for it, until it's allowed again.
 * - The Monday email has the same list, and goes to the week.
 *
 * Everything in the database is rolled back; the workspaces are deleted.
 * No AI is used.
 *
 *   npm run test:week
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-week-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);

const kit = await import("@answerkit/core");
const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const control = await import("../content-control.ts");
const digest = await import("../digest.ts");
const drafts = await import("../drafts.ts");
const results = await import("../results.ts");
const weeks = await import("../week.ts");
const { workspacesRoot } = await import("../workspaces.ts");
type Piece = import("@answerkit/core").Piece;
type Plan = import("@answerkit/core").Plan;
/** The kit's own made-up page and workspace, loaded by address so the portal's typecheck doesn't take in the kit's sources. */
type Fixtures = { PAGE: string; QUESTION: string; workspace: (name: string, settings?: string, improvements?: number | null) => string };
const { PAGE, QUESTION, workspace } = (await import(pathToFileURL(path.join(import.meta.dirname, "../../../../packages/core/test/fixtures/improving.ts")).href)) as Fixtures;

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2000).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
class Done extends Error {}
const refused = (work: () => Promise<unknown>) => work().then(() => "done", (error) => (error instanceof drafts.DraftRefused ? `refused: ${error.message}` : String(error)));

/** A Monday; the week runs 4 to 10 January 2027. */
const NOW = new Date(2027, 0, 4, 9);
const day = (offset: number) => `${new Date(Date.UTC(2027, 0, 4 + offset)).toISOString().slice(0, 10)}`;
const Q = kit.questionId(QUESTION);
const piece = (given: Partial<Piece> & { id: string; title: string }): Piece => ({
  fingerprint: `question:${given.id}`, kind: "new_page", source: "ai-gap", targetQuestions: [{ id: null, text: given.title }], format: "Answer page", reason: "AI named Acme Books in 0 of 4 answers.",
  score: 50, intent: null, page: null, evidence: { named: 0, total: 4, runAt: day(-7) }, status: "planned", date: null, pinned: false, addedAt: NOW.toISOString(), updatedAt: NOW.toISOString(), research: null, ...given,
});

/** A page live 30 days whose four-week re-check showed no rise, two drafts ready and one with a comment open, and three topics of the owner's own waiting. */
function given(dir: string) {
  const plan: Plan = {
    format: 1, updatedAt: NOW.toISOString(), basedOn: { check: null }, pace: { perWeek: 1, days: ["wednesday"], improvementsPerWeek: 1 }, facts: [],
    pieces: [
      piece({ id: "cost", title: "What does bookkeeping cost?", fingerprint: `question:${Q}`, targetQuestions: [{ id: Q, text: QUESTION }], status: "published", date: day(-33), addedAt: `${day(-40)}T09:00:00.000Z`, updatedAt: `${day(-30)}T09:00:00.000Z` }),
      piece({ id: "sent", title: "How to reconcile marketplace payouts", status: "approved", date: day(-5), updatedAt: `${day(-4)}T09:00:00.000Z` }),
      piece({ id: "ready-one", title: "Sales tax rules for sellers abroad", status: "review", date: day(-3) }),
      piece({ id: "ready-two", title: "Choosing an inventory valuation method", status: "review", date: day(-2) }),
      piece({ id: "asked", title: "Handling refunds in your ledger", status: "review", date: day(-1) }),
      piece({ id: "payroll", source: "owner", title: "How to run payroll for warehouse staff", score: 80 }),
      piece({ id: "invoices", source: "owner", title: "Chasing unpaid wholesale invoices", score: 60 }),
      piece({ id: "forecast", source: "owner", title: "Forecasting cash for the holiday season", score: 40 }),
    ],
  };
  fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan));
  const write = (id: string, files: Record<string, unknown>) => {
    fs.mkdirSync(path.join(dir, "content", id), { recursive: true });
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, "content", id, name), typeof body === "string" ? body : JSON.stringify(body));
  };
  const scorecard = { passes: true, toConfirm: 0, humanReview: false, counts: { pass: 1, warn: 0, fail: 0 }, checks: [], checkedAt: NOW.toISOString() };
  for (const id of ["ready-one", "ready-two", "asked"]) write(id, { "draft.md": `---\ntitle: ${id}\n---\n# ${id}\n\nText.\n`, "scorecard.json": scorecard });
  kit.commentPiece(dir, "asked", "Say who this is for", NOW);
  write("sent", { "publish.json": { piece: "sent", publishDate: day(-4), targets: { wordpress: { at: `${day(-4)}T09:00:00.000Z` } }, baseline: [], rechecks: [], live: null } });
  write("cost", {
    "publish.json": {
      piece: "cost", publishDate: day(-30), targets: { wordpress: { at: `${day(-30)}T09:00:00.000Z` } }, live: { url: PAGE, date: day(-30), indexnow: null },
      baseline: [{ question: QUESTION, questionId: Q, named: 1, total: 12, check: "base" }],
      rechecks: [{ weeks: 2, due: day(-16), check: null, results: null }, { weeks: 4, due: day(-2), check: "later", results: [{ question: QUESTION, named: 2, total: 12 }] }, { weeks: 8, due: day(26), check: null, results: null }],
    },
  });
}

const sql = await connectReady();
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const tag = randomBytes(4).toString("hex");
    const slug = `week-test-${tag}`;
    const [org] = await tx`insert into organizations (slug, name, kind, website) values (${slug}, 'Acme Books (week test)', 'client', 'https://acme.example') returning id`;
    await tx`insert into workspaces (organization_id, plan, setup_done_at) values (${org.id}, 'growth', now())`;
    const person = async (role: string) => {
      const id = randomUUID();
      await tx`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${`${role}-${tag}@week-test.invalid`})`;
      await tx`insert into organization_members (organization_id, user_id, role) values (${org.id}, ${id}, ${role})`;
      return id;
    };
    const admin = await person("client_admin");
    const viewer = await person("client_viewer");
    const actor = { userId: admin, byAgency: false };
    const dir = path.join(workspacesRoot(), org.id);
    fs.cpSync(workspace("week", "", 1), dir, { recursive: true });
    given(dir);
    const remake = async (now = NOW) => (await kit.makePlan(dir, { now })).plan;
    await remake();
    /** What a person's screen gets, as the signed-in user. */
    async function as<T>(userId: string, load: (db: Sql) => Promise<T>): Promise<T> {
      let out: T | undefined;
      await (tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> })
        .savepoint(async (sp) => {
          await actAs(sp as Sql, { role: "authenticated", sub: userId });
          out = await load(sp as Sql);
          throw new Done();
        })
        .catch((error) => {
          if (!(error instanceof Done)) throw error;
        });
      return out as T;
    }
    const week = async (userId = admin, now = NOW) => (await as(userId, (db) => weeks.loadWeekScreen(db, slug, now)))!;
    const ids = (screen: Awaited<ReturnType<typeof week>>) => screen.items.map((item) => item.id);

    section("The week's list");
    const first = await week();
    const improvement = first.items.find((item) => item.kind === "refresh");
    check(first.from === day(0) && first.to === day(6), "it runs Monday to Sunday", [first.from, first.to]);
    check(ids(first).slice(0, 3).sort().join() === "asked,ready-one,ready-two" && ids(first).includes("payroll") && !ids(first).includes("invoices"), "what waits for the owner first, then the week's new page", ids(first));
    check(improvement?.page === PAGE && improvement.why === "Its re-check showed no rise" && improvement.evidence.some((line) => /named in 1 of 12 answers before it and 2 of 12 at its 4-week re-check/.test(line)), "with nothing connected, the page whose re-check showed no rise is improved, on its figures", improvement);
    check(first.items.every((item) => item.why && item.evidence.length), "each says why it's there, with its figures", first.items.map((item) => [item.id, item.why, item.evidence]));
    check(first.items.find((item) => item.id === "payroll")?.next?.id === "invoices", "and what a swap would bring in", first.items.map((item) => [item.id, item.next]));
    const asked = first.items.find((item) => item.id === "asked")!;
    check(!asked.ready && /comment is still open/.test(asked.blocked.join()), "one with a comment open isn't ready, and says so", asked.blocked);
    check(first.last.items.some((item) => item.id === "sent" && item.state === "site"), "last week's: sent, and waiting on the site", first.last);
    const theirs = await week(viewer);
    check(ids(theirs).join() === ids(first).join() && !theirs.rights.plan && !theirs.rights.approve, "a viewer sees the same list, with nothing to change", theirs.rights);

    section("The Monday email");
    const outbox: { to: string; text: string }[] = [];
    const sent = await digest.sendWeeklyDigest(tx, org.id, { now: NOW, send: async (email) => (outbox.push(email), { status: "sent" as const, deliveredTo: email.to, id: "test" }) });
    const mail = outbox[0]?.text ?? "";
    check(sent.sent === 1 && first.items.every((item) => mail.includes(item.title) && mail.includes(item.why)), "the same list, each with why", mail);
    check(mail.includes(`/portal/${slug}/content/week`), "and a link to the week");
    const stopped = digest.weekIn(dir, NOW, [], null, true);
    check(stopped.list.length === 3 && stopped.list.every((item) => item.ready), "with nothing being written (paused, a trial over), only what waits is listed", stopped.list);

    section("Approve all");
    const approved = await control.approvePieces(tx, org.id, first.items.filter((item) => item.ready).map((item) => item.id), actor, NOW);
    check(approved.approved.sort().join() === "ready-one,ready-two" && !approved.refused.length, "all that are ready, at once", approved);
    check((await control.approvePieces(tx, org.id, ["asked"], actor, NOW)).refused.length === 1, "and never one with something in the way");

    section("Swap");
    const swapped = await control.swapInPlan(tx, org.id, "payroll", actor, NOW);
    const after = await week();
    check(swapped.in.id === "invoices" && ids(after).includes("invoices") && !ids(after).includes("payroll"), "the next in line takes its place this week", ids(after));
    check(after.items.find((item) => item.id === "invoices")?.date === first.items.find((item) => item.id === "payroll")?.date, "on the same day", after.items.find((item) => item.id === "invoices"));
    check((await refused(() => control.swapInPlan(tx, org.id, "asked", actor, NOW))).startsWith("refused"), "a draft already written isn't swapped");

    section("Skip, with a reason");
    check((await refused(() => drafts.dismissPiece(tx, org.id, "invoices", "  ", actor, NOW))).startsWith("refused"), "not without one");
    const skipped = await drafts.dismissPiece(tx, org.id, "invoices", "not our customer", actor, NOW);
    check(skipped.skipped?.why === "not our customer" && !ids(await week()).includes("invoices"), "it's off the week, with why", skipped.skipped);
    const plan = kit.loadPlan(dir)!;
    fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify({ ...plan, pieces: plan.pieces.filter((item) => item.id !== "invoices") }));
    const topics = kit.existingTopics(dir, NOW).join("\n");
    check(/Chasing unpaid wholesale invoices/.test(topics), "the next topic pick is told of it, even with the piece gone", topics);
    fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan));
    await drafts.restorePiece(tx, org.id, "invoices", actor, NOW);
    check(kit.loadPlan(dir)!.pieces.find((item) => item.id === "invoices")?.status === "planned" && !kit.loadTracking(dir).value.notTopics.length, "brought back, the skip is taken back too", kit.loadTracking(dir).value.notTopics);

    section("A page's history, and leaving it alone");
    const shown = (await as(admin, (db) => drafts.loadPieceScreen(db, slug, "cost", null)))!;
    check(shown.history?.state === "no-change" && shown.history.changes[0].answers?.before.named === 1 && shown.history.changes[0].answers.after.named === 2, "on the piece: what went live and when, with its figures before and after", shown.history);
    const planned = (await as(admin, (db) => drafts.loadPieceScreen(db, slug, improvement!.id, null)))!;
    check(planned.history?.root === "cost" && planned.evidence.length > 0, "and on the improvement planned for it", planned.history);
    const saved = (await as(admin, (db) => results.loadResults(db, slug, NOW)))!;
    check(saved.pages.length === 1 && saved.pages[0].url === PAGE, "and in Results", saved.pages);
    const left = await control.leavePageAlone(tx, org.id, PAGE, actor, NOW);
    check(left.gone.join() === improvement!.id && !(await week()).items.some((item) => item.kind === "refresh"), "left alone: its improvement is off the week", left);
    check((await as(admin, (db) => results.loadResults(db, slug, NOW)))!.pages[0].state === "left-alone", "Results says so at once");
    check(!(await remake()).pieces.some((item) => item.kind === "refresh"), "and the next plan proposes nothing for it");
    check((await refused(() => control.leavePageAlone(tx, org.id, "https://elsewhere.example/page", actor, NOW))).startsWith("refused"), "a page of another site is refused");
    await control.leavePageAlone(tx, org.id, "https://acme.example/about", actor, NOW);
    check((await as(admin, (db) => results.loadResults(db, slug, NOW)))!.leftAlone.join() === "https://acme.example/about", "a page with no history is listed, to be allowed again");
    await control.allowPageAgain(tx, org.id, PAGE, actor, NOW);
    check((await remake()).pieces.some((item) => item.kind === "refresh" && item.page === PAGE), "allowed again, the next plan proposes it");
    check((await refused(() => control.allowPageAgain(tx, org.id, PAGE, actor, NOW))).startsWith("refused"), "allowing one that isn't left alone is refused");

    section("Who did it");
    const events = await tx`select action, piece, detail, actor from workspace_events where organization_id = ${org.id} order by id`;
    const line = events.map((row) => `${row.action} ${row.piece ?? "-"}`).join(", ");
    check(line === "approve ready-one, approve ready-two, reschedule invoices, dismiss invoices, restore invoices, preferences -, preferences -, preferences -" && events.every((row) => row.actor === admin), "each step is kept, by whom", line);
    check(events[2].detail.insteadOf === "payroll" && events[3].detail.why === "not our customer" && events[5].detail.leaveAlone === PAGE && events[7].detail.allow === PAGE, "with what each did", events.map((row) => row.detail));
    const feed = (await as(admin, (db) => drafts.loadHomeScreen(db, slug)))!.feed.map((item) => item.text);
    check(feed.some((text) => /You skipped “.*”: not our customer/.test(text)) && feed.some((text) => /left alone/.test(text)) && feed.some((text) => /in place of/.test(text)), "and Home says so", feed);

    throw new Done();
  });
} catch (error) {
  if (!(error instanceof Done)) {
    console.error(error instanceof Error ? error.stack : error);
    failures++;
  }
} finally {
  await sql.end();
  fs.rmSync(temp, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nThe week lists what's planned and why, and each answer to it is kept. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
