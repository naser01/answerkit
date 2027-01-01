/**
 * The screens over a workspace change it exactly as the kit's own
 * commands do.
 *
 * A temporary Starter account gets a workspace whose first piece has
 * been drafted by a scheduled run (with a pretend writer and pretend
 * assistants: no AI calls) and waits for the owner. A copy of it is
 * kept. Then the same steps are taken twice, at the same moments:
 * through the portal's functions on the account's workspace (what the
 * browser's forms call), and through the kit's own functions on the copy
 * (what `answerkit comment`, `revise` and `plan <piece> --status` call):
 *
 *   comment → revise → dismiss → bring back (to review) → approve.
 *
 * After each step every file of the two workspaces must be byte for byte
 * the same. Along the way: what can't be done yet is refused (approving
 * with a comment open, commenting on an approved draft ...), the
 * database records who did each step, and the client's screens show the
 * result.
 *
 * Then the client's control of their content, the same way
 * against `answerkit plan --pace`, `plan --add`, `plan <piece> --date`,
 * `plan <piece> --next`, `edit --by-hand` and `comment --done`: a lower
 * pace (a higher one than the plan's refused, and never written into a
 * run's settings), two topics of their own (kept by a plan refresh and
 * written by the run on the next writing day), a draft changed by hand,
 * several approved at once, and hands-off approval (never with an open
 * comment, nor soon after a touch; recorded as the run's).
 *
 * Everything in the database is rolled back; the workspaces are deleted.
 *
 *   npm run test:drafts
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-drafts-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);

const kit = await import("@answerkit/core");
type Writer = import("@answerkit/core").Writer;
type Asker = import("@answerkit/core").Asker;
type Extractor = import("@answerkit/core").Extractor;
const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const drafts = await import("../drafts.ts");
const control = await import("../content-control.ts");
const plans = await import("../plans.ts");
const { workspacesRoot } = await import("../workspaces.ts");

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2000).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
class Done extends Error {}

/* ---------- The workspace: as in the kit's own revise test ---------- */

const QUESTION = "How much does bookkeeping cost for a small online shop?";
const at = (day: number, hour = 7, minute = 0) => new Date(2026, 11, day, hour, minute);

function prepare(dir: string) {
  kit.initWorkspace(dir, { site: "https://acme.example" });
  const edit = (file: string, change: (text: string) => string) => fs.writeFileSync(path.join(dir, file), change(fs.readFileSync(path.join(dir, file), "utf8")));
  edit("profile.yaml", (text) => text.replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^languages: \[\]$/m, "languages: [en]"));
  edit("questions.yaml", (text) => text.replace(/^questions: \[\]$/m, `questions:\n  - text: "${QUESTION}"\n    intent: pricing`));
  edit("answerkit.yaml", (text) =>
    `${text.replace(/^answers_per_question: 2$/m, "answers_per_question: 1").replace(/^assistants:\n(?:  - .*\n)+/m, "assistants:\n  - openai-luna-web\n").replace(/^  per_week: 2$/m, "  per_week: 1")}\nkeywords:\n  research: false\n`);
  fs.writeFileSync(path.join(dir, "facts.md"), "# Facts\n\n## Prices\n\n- Acme Books keeps the books of online shops from $49 a month [source: pricing page]\n- The Growth plan is $99 a month [source: pricing page]\n");
}

const ask: Asker = async (surface) => ({
  model: surface.model,
  text: "Bolt Ledger is a common choice for online shops.",
  citations: [{ url: "https://bolt.example/pricing", domain: "bolt.example", title: "Bolt pricing" }],
  usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, reasoningTokens: 0 },
  searchCalls: 1,
  costUsd: 0.02,
  costSource: "estimate",
  latencyMs: 1,
  raw: {},
});
const extract: Extractor = async () => ({ costUsd: 0.001, mentions: [{ name: "Bolt Ledger", kind: "software", recommended: true, snippet: "" }] });
const fetcher = async (url: string) => ({ url, html: "<html><head><title>Bolt pricing</title></head><body><main><h1>Bolt pricing</h1><p>Bolt Ledger costs $59 a month.</p></main></body></html>" });

/**
 * The body of a pretend draft, different for each piece (words picked
 * from the piece's id), so two drafts aren't copies of each other in the
 * editor's eyes: every six words in a row hold at least one picked word.
 */
const WORDS = ("cash stock tax invoices receipts payroll margins refunds fees orders suppliers returns shipping ledgers budgets forecasts deposits payouts subscriptions discounts " +
  "inventory costs revenue expenses accounts statements reports balances transfers deadlines records bills quotes wages bonuses loans interest savings assets equipment " +
  "software licences rent utilities insurance travel samples packaging postage customers").split(" ");
function filler(piece: string) {
  let seed = [...piece].reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) | 0, 7);
  const pick = () => {
    seed = (Math.imul(seed ^ (seed >>> 15), 2246822507) + 0x9e3779b9) | 0;
    return WORDS[(seed >>> 0) % WORDS.length];
  };
  const capital = (word: string) => `${word[0].toUpperCase()}${word.slice(1)}`;
  return Array.from({ length: 40 }, (_, index) => `${capital(pick())} and ${pick()} help shops see ${pick()} and ${pick()} clearly, note ${index}.`).join(" ");
}

/** A pretend writer: drafts a page that passes the editor; a revision adds a sentence. */
const writer: Writer = async ({ kind, input }) => {
  if (kind === "revise") {
    const current = input.slice(input.indexOf("CURRENT DRAFT:\n") + 15, input.indexOf("\nMATERIAL:\n")).trim();
    return { draft: `${current}\n\nFees stay the same each month, which makes cash flow easier to plan.\n`, changes: ["Added how fees work"], costUsd: 0.05, model: "gpt-5.6-terra" };
  }
  const piece = /^PIECE: (.+)$/m.exec(input)![1];
  // The piece's own question (a topic the client added is its own question), so each draft answers what it's for.
  const question = /^TARGET QUESTION: (.+)$/m.exec(input)?.[1] ?? QUESTION;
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

${filler(piece)}
`;
  return { draft, changes: [], costUsd: 0.12, model: "gpt-5.6-terra" };
};

/* ---------- Comparing two workspaces ---------- */

/**
 * A workspace's files, without its cache/ folder: the kit's own scratch
 * (locks, suggestions) and the portal's kept report data (* report-cache.ts), which bundles and backups leave out too.
 */
function files(dir: string) {
  const out = new Map<string, Buffer>();
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      const relative = path.relative(dir, full).replace(/\\/g, "/");
      if (relative === "cache" || relative.startsWith("cache/")) continue;
      if (entry.isDirectory()) walk(full);
      else out.set(relative, fs.readFileSync(full));
    }
  };
  walk(dir);
  return out;
}
function differences(a: string, b: string) {
  const left = files(a);
  const right = files(b);
  const out: string[] = [];
  for (const [name, bytes] of left) if (!right.has(name)) out.push(`only through the portal: ${name}`);
  else if (!bytes.equals(right.get(name)!)) out.push(`differs: ${name}`);
  for (const name of right.keys()) if (!left.has(name)) out.push(`only through the kit: ${name}`);
  return out;
}

const refused = (work: () => Promise<unknown>) => work().then(() => "done", (error) => (error instanceof drafts.DraftRefused ? "refused" : String(error)));

/* ---------- The test ---------- */

const sql = await connectReady();
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const tag = randomBytes(4).toString("hex");
    const [org] = await tx`
      insert into organizations (slug, name, kind, website) values (${`drafts-test-${tag}`}, 'Acme Books (drafts test)', 'client', 'https://acme.example')
      returning id`;
    await tx`insert into workspaces (organization_id, plan) values (${org.id}, 'starter')`;
    const userId = randomUUID();
    await tx`insert into auth.users (id, aud, role, email) values (${userId}, 'authenticated', 'authenticated', ${`client-${tag}@drafts-test.invalid`})`;
    await tx`insert into organization_members (organization_id, user_id, role) values (${org.id}, ${userId}, 'client_admin')`;
    const actor = { userId, byAgency: false };

    const dir = path.join(workspacesRoot(), org.id);
    prepare(dir);
    await kit.runScheduled(dir, { ask, extract, writer, fetcher, now: at(7), envFile: null });
    await kit.runScheduled(dir, { ask, extract, writer, fetcher, now: at(10), envFile: null });
    const plan = kit.loadPlan(dir)!;
    const piece = plan.pieces.find((item) => item.status === "review")?.id;
    if (!piece) throw new Error(`The scheduled runs left no draft waiting for review: ${plan.pieces.map((item) => `${item.id} ${item.status}`).join(", ")}`);
    const twin = path.join(temp, "twin");
    fs.cpSync(dir, twin, { recursive: true });
    console.log(`A Starter account with a draft waiting for review (${piece}); its twin is worked on through the kit.`);

    section("The same steps, through the portal and through the kit");
    check(!differences(dir, twin).length, "they start the same");

    check((await drafts.reviseRefusal(tx, org.id, piece)) === "There are no open comments to answer. Add one first.", "revising with nothing to answer is refused before anything runs");

    await drafts.commentOnPiece(tx, org.id, piece, "  Say how   the fees work  ", actor, at(10, 9, 15));
    kit.commentPiece(twin, piece, "  Say how   the fees work  ", at(10, 9, 15));
    check(!differences(dir, twin).length, "a comment: the same files as `answerkit comment`", differences(dir, twin));

    check((await refused(() => drafts.approvePiece(tx, org.id, piece, actor, at(10, 9, 20)))) === "refused", "approving while a comment is open is refused");
    check(!differences(dir, twin).length, "and changes nothing");
    check((await drafts.reviseRefusal(tx, org.id, piece)) === null, "with a comment open, a revision may start");

    const portal = await drafts.revisePieceNow(tx, org.id, piece, actor, { writer, now: at(10, 9, 30) });
    const own = await kit.revisePiece(twin, piece, { writer, model: "gpt-5.6-terra", now: at(10, 9, 30) });
    check(portal.outcome === "done" && JSON.stringify(portal) === JSON.stringify(own), `a revision: ${portal.detail}, as \`answerkit revise\` reports it`, { portal, own });
    check(!differences(dir, twin).length, "a revision: the same draft, versions, scorecard, ticked comment, plan and log", differences(dir, twin));

    check((await refused(() => drafts.restorePiece(tx, org.id, piece, actor, at(10, 9, 45)))) === "refused", "bringing back a piece that isn't dismissed is refused");
    check((await refused(() => drafts.dismissPiece(tx, org.id, piece, " ", actor, at(10, 9, 50)))) === "refused", "skipping without a reason is refused");
    await drafts.dismissPiece(tx, org.id, piece, "not now", actor, at(10, 9, 50));
    kit.skipPiece(twin, piece, "not now", at(10, 9, 50));
    check(!differences(dir, twin).length, "skipping: the same files as `answerkit plan <piece> --skip \"not now\"`", differences(dir, twin));
    check((await refused(() => drafts.commentOnPiece(tx, org.id, piece, "One more thing", actor, at(10, 9, 55)))) === "refused", "commenting on a dismissed piece is refused");

    await drafts.restorePiece(tx, org.id, piece, actor, at(10, 9, 58));
    const skipped = kit.loadPlan(twin)!.pieces.find((item) => item.id === piece)!;
    kit.changePiece(twin, piece, { status: "review" }, at(10, 9, 58));
    kit.takeBackSkip(twin, skipped);
    check(kit.loadPlan(dir)!.pieces.find((item) => item.id === piece)?.status === "review", "bringing back a draft that passes the editor puts it back in review");
    check(!differences(dir, twin).length, "bringing it back: the same files as `answerkit plan <piece> --status review`", differences(dir, twin));

    await drafts.approvePiece(tx, org.id, piece, actor, at(10, 10));
    kit.changePiece(twin, piece, { status: "approved" }, at(10, 10));
    check(!differences(dir, twin).length, "approving: the same files as `answerkit plan <piece> --status approved`", differences(dir, twin));

    check((await refused(() => drafts.commentOnPiece(tx, org.id, piece, "One more thing", actor, at(10, 10, 5)))) === "refused", "commenting on an approved draft is refused");
    check((await refused(() => drafts.dismissPiece(tx, org.id, piece, "not now", actor, at(10, 10, 5)))) === "refused", "dismissing an approved draft is refused");
    check((await refused(() => drafts.approvePiece(tx, org.id, piece, actor, at(10, 10, 5)))) === "refused", "approving it twice is refused");
    check(!differences(dir, twin).length, "and none of those changed anything");

    section("Who did what, and what the client sees");
    const events = await tx`select action, actor, by_agency, piece, detail from workspace_events where organization_id = ${org.id} order by id`;
    check(
      JSON.stringify(events.map((row) => row.action)) === JSON.stringify(["comment", "revise", "dismiss", "restore", "approve"]) &&
        events.every((row) => row.actor === userId && row.by_agency === false && row.piece === piece),
      "the database records each step, by the client admin",
      events,
    );
    check(events[1].detail.version === portal.version && events[1].detail.answered === 1 && events[2].detail.from === "review" && events[3].detail.to === "review", "with what each did (the version made, what the piece was and became)", events.map((row) => row.detail));

    await (tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> })
      .savepoint(async (sp) => {
        const db = sp as Sql;
        await actAs(db, { role: "authenticated", sub: userId });
        const screen = await drafts.loadPieceScreen(db, `drafts-test-${tag}`, piece, null);
        check(screen?.piece.status === "approved" && screen.rights.approve && !screen.rights.staff, "the client admin's screen: approved, and theirs to approve");
        const answered = screen?.comments.find((comment) => comment.text === "Say how the fees work");
        check(Boolean(answered && !answered.open && answered.answer?.version === portal.version && answered.answer.change === "Added how fees work"), "the comment shows as answered, by which version and with what change", screen?.comments);
        check(screen?.events.length === 5 && screen.events.every((event) => event.who === "you"), "the piece's history: five steps, each by \"you\"", screen?.events);
        check(Boolean(screen?.diff && screen.diff.to === portal.version && screen.diff.added > 0), "what the revision changed is shown", screen?.diff);
        const planScreen = await drafts.loadPlanScreen(db, `drafts-test-${tag}`);
        check(planScreen?.items.find((item) => item.id === piece)?.status === "approved", "the plan shows it approved");
        throw new Done();
      })
      .catch((error) => {
        if (!(error instanceof Done)) throw error;
      });

    /* ---------- Control of the content ---------- */

    section("The pace, through the portal and through the kit");
    const same = (line: string) => {
      const found = differences(dir, twin);
      check(!found.length, line, found);
    };
    same("they're still the same");
    const limits = await plans.limitsFor(tx, org.id, "starter");
    const tooFast = await refused(() => control.savePace(tx, org.id, { perWeek: limits.perWeek + 1, days: ["monday"] }, actor, at(10, 11)));
    check(tooFast === "refused", `a pace above the plan's (${limits.perWeek} a week) is refused`, tooFast);
    same("and changes nothing");
    check((await refused(() => control.savePace(tx, org.id, { perWeek: 2, days: [] }, actor, at(10, 11)))) === "refused", "a pace with no day to write on is refused");
    await control.savePace(tx, org.id, { perWeek: 2, days: ["monday"] }, actor, at(10, 11));
    kit.setPace(twin, { perWeek: 2, days: ["monday"] }, at(10, 11));
    same("a lower pace: the same answerkit.yaml, plan and log as `answerkit plan --pace 2 --days monday`");
    const preferences = async () => plans.readPreferences((await tx`select preferences from workspaces where organization_id = ${org.id}`)[0].preferences);
    check(JSON.stringify(await preferences()) === JSON.stringify({ perWeek: 2, days: ["monday"], handsOffDays: null }), "kept in the account's preferences", await preferences());
    const written = (choice: import("../plans.ts").ContentPreferences) => kit.parseSettings(plans.hostedSettingsYaml(limits, { trackToday: null, preferences: choice })).value.content;
    const lower = written(await preferences());
    const higher = written({ perWeek: limits.perWeek + 5, days: ["monday", "sunday"], handsOffDays: null });
    check(lower.perWeek === 2 && lower.days.join() === "monday" && higher.perWeek === limits.perWeek, "every run after writes the lower pace into answerkit.yaml, and never more than the plan's", { lower, higher });

    section("Topics of their own, written next, moved");
    const TOPIC = "A bookkeeping checklist for a new online shop";
    const SECOND = "Year-end tax deadlines for ecommerce sellers";
    const added = await control.addTopicToPlan(tx, org.id, `  ${TOPIC}  `, actor, at(10, 11, 5));
    const twinAdded = kit.addTopic(twin, `  ${TOPIC}  `, at(10, 11, 5));
    check(added.added && added.piece.source === "owner" && JSON.stringify(added) === JSON.stringify(twinAdded), "a topic of their own is added as `answerkit plan --add` adds it", { added, twinAdded });
    same("the same plan, plan.md and log");
    const topic = added.piece.id;
    const again = await control.addTopicToPlan(tx, org.id, TOPIC.toLowerCase(), actor, at(10, 11, 6));
    check(!again.added && again.piece.id === topic, "the same topic again isn't added twice");
    same("and changes nothing");
    check((await refused(() => control.addTopicToPlan(tx, org.id, "x", actor, at(10, 11, 6)))) === "refused", "a topic with nothing to it is refused, as the kit says");

    await control.movePiece(tx, org.id, topic, "2026-12-21", actor, at(10, 11, 15));
    kit.changePiece(twin, topic, { date: "2026-12-21" }, at(10, 11, 15));
    same("Move to…: the same files as `answerkit plan <piece> --date 2026-12-21`");
    check(kit.loadPlan(dir)!.pieces.some((item) => item.id === topic && item.date === "2026-12-21" && item.pinned), "and it's fixed to that day");
    await control.movePiece(tx, org.id, topic, null, actor, at(10, 11, 20));
    kit.changePiece(twin, topic, { date: null }, at(10, 11, 20));
    same("given back to the plan: the same files as `--date none`");
    check((await refused(() => control.movePiece(tx, org.id, topic, "2026-12-10", actor, at(10, 11, 25)))) === "refused", "moving it to today is refused (today's writing may be done)");
    check((await refused(() => control.movePiece(tx, org.id, piece, "2026-12-21", actor, at(10, 11, 25)))) === "refused", "moving a draft already written is refused");
    check((await refused(() => control.movePiece(tx, org.id, topic, null, actor, at(10, 11, 25)))) === "refused", "giving back a piece the plan already dates is refused");
    check((await refused(() => control.writeNextPiece(tx, org.id, piece, actor, at(10, 11, 25)))) === "refused", "writing an approved draft next is refused, as the kit says");
    same("and none of those changed anything");

    const second = (await control.addTopicToPlan(tx, org.id, SECOND, actor, at(10, 11, 30))).piece.id;
    kit.addTopic(twin, SECOND, at(10, 11, 30));
    const next = await control.writeNextPiece(tx, org.id, topic, actor, at(10, 11, 35));
    kit.writeNext(twin, topic, at(10, 11, 35));
    await control.writeNextPiece(tx, org.id, second, actor, at(10, 11, 40));
    kit.writeNext(twin, second, at(10, 11, 40));
    same("Write this next: the same files as `answerkit plan <piece> --next`");
    const monday = kit.nextWritingDay({ perWeek: 2, days: ["monday"] }, at(10, 11, 35));
    check(next.date === monday && next.pinned, `written on the next writing day (${monday}), fixed there`, next);

    // A plan refresh keeps them, and the run on that day writes them.
    await kit.makePlan(dir, { now: at(14, 6) });
    check([topic, second].every((id) => kit.loadPlan(dir)!.pieces.some((item) => item.id === id && item.source === "owner" && item.status === "planned")), "a plan refresh keeps both topics");
    await kit.runScheduled(dir, { ask, extract, writer, fetcher, now: at(14), envFile: null });
    const written14 = kit.loadPlan(dir)!.pieces.filter((item) => item.id === topic || item.id === second);
    const failing = (id: string) => (JSON.parse(fs.readFileSync(path.join(dir, "content", id, "scorecard.json"), "utf8")) as import("@answerkit/core").Scorecard).checks.filter((item) => item.status === "fail");
    check(written14.length === 2 && written14.every((item) => item.status === "review" && item.source === "owner"), `the run on ${monday} writes both, and they wait for review`, written14.map((item) => ({ piece: item.id, status: item.status, failing: item.status === "review" ? [] : failing(item.id) })));
    if (!written14.every((item) => item.status === "review")) throw new Error("The rest needs both topics written and waiting for review.");
    fs.rmSync(twin, { recursive: true, force: true });
    fs.cpSync(dir, twin, { recursive: true });

    section("A draft changed by hand, through the portal and through the kit");
    const draftFile = path.join(dir, "content", topic, "draft.md");
    const text = fs.readFileSync(draftFile, "utf8");
    const body = text.slice(text.indexOf("\n---\n", 4) + 5);
    const description = /^description: "(.*)"$/m.exec(text)?.[1] ?? "";
    const links = async () => ({ status: 200 });
    const change = { title: "A bookkeeping checklist for a new online shop | Acme Books", description, body: `${body.trimEnd()}\n\nKeep every receipt from the first day: it saves hours at the year's end.\n` };
    const portalEdit = await control.saveDraftEdit(tx, org.id, topic, { ...change, answers: [] }, actor, { now: at(14, 9), checkLink: links });
    const kitEdit = await kit.saveEdit(twin, topic, change, { answers: [], checkLink: links, now: at(14, 9) });
    // The saved file's path names its own workspace: everything else must match.
    const withoutFile = (saved: { file: string }) => Object.fromEntries(Object.entries(saved).filter(([key]) => key !== "file"));
    check(portalEdit.changed && portalEdit.version.by === "person" && JSON.stringify(withoutFile(portalEdit)) === JSON.stringify(withoutFile(kitEdit)), `saved as v${portalEdit.version.n}, marked as the person's, as \`answerkit edit --by-hand\` reports it`, { portalEdit: withoutFile(portalEdit), kitEdit: withoutFile(kitEdit) });
    same("the same draft, versions, scorecard, plan and log as `answerkit edit <piece> --by-hand`");

    await drafts.commentOnPiece(tx, org.id, topic, "Add a line about receipts", actor, at(14, 9, 10));
    kit.commentPiece(twin, topic, "Add a line about receipts", at(14, 9, 10));
    const answering = { ...change, body: `${change.body.trimEnd()}\nScan paper receipts the day they come in.\n` };
    const portalAnswer = await control.saveDraftEdit(tx, org.id, topic, { ...answering, answers: [1] }, actor, { now: at(14, 9, 20), checkLink: links });
    const kitAnswer = await kit.saveEdit(twin, topic, answering, { answers: [1], checkLink: links, now: at(14, 9, 20) });
    check(portalAnswer.answered === 1 && JSON.stringify(withoutFile(portalAnswer)) === JSON.stringify(withoutFile(kitAnswer)), "a change that answers a comment ticks it, with its version");
    same("the same files, the comment ticked as the kit ticks it");
    const unchanged = await control.saveDraftEdit(tx, org.id, topic, { ...answering, answers: [] }, actor, { now: at(14, 9, 25), checkLink: links });
    await kit.saveEdit(twin, topic, answering, { answers: [], checkLink: links, now: at(14, 9, 25) });
    check(!unchanged.changed && unchanged.version.n === portalAnswer.version.n, "saving without a change keeps no new version");
    same("and leaves the same files as the kit does");

    await drafts.commentOnPiece(tx, org.id, topic, "Say which receipts matter", actor, at(14, 9, 30));
    kit.commentPiece(twin, topic, "Say which receipts matter", at(14, 9, 30));
    await control.answerCommentByHand(tx, org.id, topic, 2, "  Covered in the receipts   paragraph ", actor, at(14, 9, 35));
    kit.answerComment(twin, topic, 2, "Covered in the receipts paragraph", at(14, 9, 35));
    same("Mark answered: the same files as `answerkit comment <piece> --done 2`");

    check((await refused(() => control.saveDraftEdit(tx, org.id, piece, { ...change, answers: [] }, actor, { now: at(14, 9, 40), checkLink: links }))) === "refused", "changing an approved draft is refused");
    check((await refused(() => control.saveDraftEdit(tx, org.id, topic, { ...change, title: "  ", answers: [] }, actor, { now: at(14, 9, 40), checkLink: links }))) === "refused", "a draft without a title is refused");
    check((await refused(() => control.saveDraftEdit(tx, org.id, topic, { ...change, answers: [1] }, actor, { now: at(14, 9, 40), checkLink: links }))) === "refused", "ticking a comment that's already answered is refused, as the kit says");
    same("and none of those changed anything");

    section("Approving several, and hands-off approval");
    const several = await control.approvePieces(tx, org.id, [second, "no-such-piece", second], actor, at(14, 11));
    kit.changePiece(twin, second, { status: "approved" }, at(14, 11));
    check(JSON.stringify(several.approved) === JSON.stringify([second]) && several.refused.length === 1 && several.refused[0].piece === "no-such-piece", "approving several approves each that passes and says which it couldn't", several);
    same("the same files as `answerkit plan <piece> --status approved` for each");

    check((await refused(() => control.saveHandsOff(tx, org.id, 4, actor))) === "refused", "hands-off after 4 days isn't a choice");
    await control.saveHandsOff(tx, org.id, 3, actor);
    const chosen = await preferences();
    check(chosen.handsOffDays === 3 && chosen.perWeek === 2, "hands-off approval after 3 days is kept, beside the pace", chosen);

    await drafts.commentOnPiece(tx, org.id, topic, "One more look at the intro", actor, at(14, 12));
    kit.commentPiece(twin, topic, "One more look at the intro", at(14, 12));
    const DAY = 86_400_000;
    check(!(await control.approveHandsOff(tx, org.id, dir, chosen, new Date(Date.now() + 30 * DAY))).length, "a draft with an open comment is never approved hands-off");
    const blocked = await control.approvePieces(tx, org.id, [topic], actor, at(14, 12, 2));
    check(!blocked.approved.length && blocked.refused[0]?.piece === topic, "nor among several", blocked);
    same("and nothing changed");
    await control.answerCommentByHand(tx, org.id, topic, 3, "", actor, at(14, 12, 5));
    kit.answerComment(twin, topic, 3, "settled without a change", at(14, 12, 5));
    same("a comment settled without a note: the kit's words");
    check(!(await control.approveHandsOff(tx, org.id, dir, { ...chosen, handsOffDays: null }, new Date(Date.now() + 30 * DAY))).length, "with hands-off off, nothing is approved");
    check(!(await control.approveHandsOff(tx, org.id, dir, chosen, new Date(Date.now() + 2 * DAY))).length, "touched today (the comment marked answered), it isn't approved two days later");
    const when = new Date(Date.now() + 4 * DAY);
    const handsOff = await control.approveHandsOff(tx, org.id, dir, chosen, when);
    kit.changePiece(twin, topic, { status: "approved" }, when);
    check(JSON.stringify(handsOff) === JSON.stringify([{ piece: topic, days: 3, version: portalAnswer.version.n }]), "untouched for 3 days, it's approved by the daily job", handsOff);
    same("the same files as `answerkit plan <piece> --status approved`");
    const [approval] = await tx`select actor, by_agency, detail from workspace_events where organization_id = ${org.id} and action = 'approve' and piece = ${topic}`;
    check(approval?.actor === null && approval.by_agency === true && approval.detail.by === "run" && approval.detail.handsOff === 3, "recorded as approved hands-off by the run, not by a person", approval);
    // Everything here happens in one transaction, at one moment; the daily job comes days later, so its approval is dated then for the feed's order.
    await tx`update workspace_events set created_at = now() + interval '4 days' where organization_id = ${org.id} and action = 'approve' and piece = ${topic}`;

    const c3 = await tx`select action, actor, detail from workspace_events where organization_id = ${org.id} and id > (select max(id) from workspace_events where organization_id = ${org.id} and action = 'approve' and piece = ${piece}) order by id`;
    const kinds = new Set(c3.map((row) => row.action));
    check(["preferences", "topic", "reschedule", "edit", "answer", "comment", "approve"].every((action) => kinds.has(action)) && c3.filter((row) => row.action === "edit").length === 3, "the database records each change, by whom (three saves: two changes, one without)", c3.map((row) => row.action));

    await (tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> })
      .savepoint(async (sp) => {
        const db = sp as Sql;
        await actAs(db, { role: "authenticated", sub: userId });
        const slug = `drafts-test-${tag}`;
        const planScreen = await drafts.loadPlanScreen(db, slug);
        check([topic, second].every((id) => planScreen?.items.find((item) => item.id === id)?.own), "Content shows both as their own idea");
        const pieceScreen = await drafts.loadPieceScreen(db, slug, topic, null);
        check(Boolean(pieceScreen?.byPerson && pieceScreen.versions.some((version) => version.byPerson)), "the draft says it was edited by a person");
        check(Boolean(pieceScreen?.events.some((event) => event.action === "approve" && event.who === "run")), "its history shows the hands-off approval as the daily run's", pieceScreen?.events);
        const settings = await control.loadContentSettings(db, slug);
        check(settings?.limit?.perWeek === limits.perWeek && settings.pace?.perWeek === 2 && settings.pace.days.join() === "monday" && settings.org.preferences.handsOffDays === 3, "Settings → Content shows the plan's limit, their pace and hands-off", settings && { limit: settings.limit, pace: settings.pace, preferences: settings.org.preferences });
        const home = await drafts.loadHomeScreen(db, slug);
        check(Boolean(home?.feed.some((item) => /approved for you after 3 days/.test(item.text))), "Home's feed says a draft was approved hands-off", home?.feed);
        throw new Done();
      })
      .catch((error) => {
        if (!(error instanceof Done)) throw error;
      });

    section("Managed brands");
    await tx`update workspaces set plan = 'managed' where organization_id = ${org.id}`;
    check(
      (await refused(() => drafts.revisePieceNow(tx, org.id, piece, actor, { writer, now: at(10, 12) }))) === "refused" &&
        /strategist/.test((await drafts.reviseRefusal(tx, org.id, piece)) ?? ""),
      "drafts aren't revised through the writing model for a managed brand (its strategist does it)",
    );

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

console.log(failures ? `\n${failures} check(s) failed` : "\nThe screens change a workspace exactly as the kit's commands do. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
