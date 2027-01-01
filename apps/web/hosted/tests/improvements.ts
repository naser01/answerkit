/**
 * Improvements of pages the brand has, through the portal.
 *
 * - The plan's numbers: how many pages a week each plan's settings ask
 *   the run to improve, how many of them may be whole rewrites, that one
 *   waiting for approval holds its room, and that the day's fix and the
 *   day's improvement never take more than is left.
 * - One improvement's life on a Growth account, with a pretend writer and
 *   stand-ins for the site (no AI calls): written by a run, shown old
 *   beside new with what changed, why and what was wrong; a comment
 *   revises it; approved, it goes to WordPress as a waiting change and
 *   the post stays published; found live; put back as it was.
 * - Skipped, nothing changes. A change a site can't be given comes as
 *   text with steps. Going live on approval is off unless chosen, and
 *   hands-off approval then leaves improvements alone.
 * - The content API gives an improved article at its own address, with
 *   the day it first went live.
 *
 * Everything in the database is rolled back; the workspaces are deleted.
 *
 *   npm run test:improvements
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-improvements-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);
process.env.CONNECTIONS_KEY = randomBytes(32).toString("base64");

const kit = await import("@answerkit/core");
const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const allowance = await import("../allowance.ts");
const api = await import("../content-api.ts");
const connections = await import("../connections.ts");
const control = await import("../content-control.ts");
const drafts = await import("../drafts.ts");
const plans = await import("../plans.ts");
const { seal } = await import("../secrets.ts");
const { sendDraftEmails } = await import("../tracking.ts");
const { workspacesRoot } = await import("../workspaces.ts");
/** The kit's own stand-ins for improvements (its tests use them too), loaded by address so the portal's typecheck doesn't take in the kit's sources. */
type Fixtures = {
  at: (day: number, hour?: number) => Date;
  PAGE: string;
  OLD_BODY: string;
  OLD_LINES: string[];
  NEW_DESCRIPTION: string;
  pageHtml: (body: string, title?: string, description?: string) => string;
  site: (html: () => string) => (url: string) => Promise<{ url: string; html: string }>;
  workspace: (name: string) => string;
  due: (dir: string, given?: Record<string, unknown>, day?: Date) => Promise<string>;
  run: (dir: string, options?: import("@answerkit/core").RunOptions) => Promise<import("@answerkit/core").RunReport>;
  writer: () => import("@answerkit/core").Writer;
  wordpress: (content: string) => { post: Record<"status" | "title" | "content" | "excerpt" | "modified_gmt", string>; autosaves: Record<"title" | "content" | "excerpt", string>[]; writes: string[]; fetcher: typeof fetch };
};
const site = (await import(pathToFileURL(path.join(import.meta.dirname, "../../../../packages/core/test/fixtures/improving.ts")).href)) as Fixtures;

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2000).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
class Done extends Error {}
const refused = (work: () => Promise<unknown>) => work().then(() => "done", (error) => (error instanceof drafts.DraftRefused ? `refused: ${error.message}` : String(error)));
const { at, PAGE } = site;

section("What each plan asks a run for");
for (const [name, limits, pace] of [["Starter", plans.PLANS.starter, 3], ["Growth", plans.PLANS.growth, 7], ["Pro", plans.PLANS.pro, 14], ["the trial", plans.TRIAL_LIMITS, 7]] as const) {
  const content = kit.parseSettings(plans.hostedSettingsYaml(limits, { trackToday: null })).value.content;
  check(content.improvementsPerWeek === pace && content.perWeek === limits.perWeek && content.improvementsLive === undefined, `${name}: ${pace} pages improved a week beside its articles, waiting on the site`, content);
  check(limits.rewritesPerMonth! > 0 && limits.rewritesPerMonth! < limits.improvementsPerMonth!, "  and some of the month's may be whole rewrites");
}
const choice = { ...plans.NO_PREFERENCES, improvementsPerWeek: 2, improvementsLive: true };
const chosen = kit.parseSettings(plans.hostedSettingsYaml(plans.PLANS.growth, { trackToday: null, preferences: choice })).value.content;
check(chosen.improvementsPerWeek === 2 && chosen.improvementsLive === true, "a client's lower pace, and going live on approval, are written for the run");
check(plans.improvementPace(plans.PLANS.starter, { ...plans.NO_PREFERENCES, improvementsPerWeek: 20 }) === 3, "a pace above the plan's is never written");
check(plans.improvementPace(plans.PLANS.pro, undefined, 3) === 5, "three sites on one plan share its pages");
check(plans.parseLimits({ rewritesPerMonth: 2 }, plans.PLANS.starter).rewritesPerMonth === 2, "the owner can set how many are rewrites");

const sql = await connectReady();
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const tag = randomBytes(4).toString("hex");
    const slug = `improvements-test-${tag}`;
    const [org] = await tx`insert into organizations (slug, name, kind, website) values (${slug}, 'Acme Books (improvements test)', 'client', 'https://acme.example') returning id`;
    await tx`insert into workspaces (organization_id, plan) values (${org.id}, 'growth')`;
    const userId = randomUUID();
    await tx`insert into auth.users (id, aud, role, email) values (${userId}, 'authenticated', 'authenticated', ${`client-${tag}@improvements-test.invalid`})`;
    await tx`insert into organization_members (organization_id, user_id, role) values (${org.id}, ${userId}, 'client_admin')`;
    const actor = { userId, byAgency: false };
    const dir = path.join(workspacesRoot(), org.id);
    fs.cpSync(site.workspace("portal"), dir, { recursive: true });
    const id = await site.due(dir);
    const wp = site.wordpress(site.OLD_BODY);
    let shown = site.pageHtml(site.OLD_BODY);
    const reads = site.site(() => shown);
    /** The piece's screen as the client admin gets it. */
    const screen = async (piece: string) => {
      let found: Awaited<ReturnType<typeof drafts.loadPieceScreen>> = null;
      await (tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> })
        .savepoint(async (sp) => {
          await actAs(sp as Sql, { role: "authenticated", sub: userId });
          found = await drafts.loadPieceScreen(sp as Sql, slug, piece, null);
          throw new Done();
        })
        .catch((error) => {
          if (!(error instanceof Done)) throw error;
        });
      return found as Awaited<ReturnType<typeof drafts.loadPieceScreen>>;
    };
    // Counts are by the calendar month of the day the run is on.
    const allowed = async () => allowance.runAllowance(await allowance.allowanceOf(tx, org.id, at(20)), org.id);

    section("The month's room");
    const fresh = await allowed();
    check(fresh.improvements === 29 && fresh.fixes && fresh.rewrites === plans.PLANS.growth.rewritesPerMonth, "a new month on Growth: room for the day's improvement and the day's fix, and its rewrites", fresh);

    const report = await site.run(dir, { pageFetcher: reads });
    const step = report.steps.find((item) => item.job === "improve");
    check(step?.outcome === "done" && step.piece === id, "the run writes the improvement that's due", report.steps);
    const waiting = await allowed();
    check(waiting.improvements === 28 && waiting.rewrites === plans.PLANS.growth.rewritesPerMonth! - 1, "waiting for approval, it holds its room, and its rewrite is counted", waiting);
    check((await allowance.allowanceOf(tx, org.id, at(20))).used.improvements === 0, "but it isn't used until it's approved");
    const one = { ...(await allowance.allowanceOf(tx, org.id, at(20))) };
    one.limits = { ...one.limits, improvementsPerMonth: 2 };
    one.sites = one.sites.map((item) => ({ ...item, toImprove: 1 }));
    const last = allowance.runAllowance(one, org.id);
    check(last.improvements === 1 && !last.fixes, "with one left and a page due, the page goes before the day's fix", last);
    check(plans.writtenPieces(dir) === (kit.loadPlan(dir)!.pieces.filter((piece) => piece.kind !== "refresh" && ["writing", "review", "approved", "published"].includes(piece.status)).length), "it isn't counted among a trial's articles");

    section("The screen");
    const first = (await screen(id))!;
    const view = first.improvement!;
    check(view.kind === "rewrite" && view.page === PAGE && first.piece.status === "review" && !first.approvalBlocked.length, "a rewrite of the page, ready to approve", first.approvalBlocked);
    check(Boolean(view.before?.body.includes(site.OLD_LINES[0])) && view.before?.title.startsWith("Bookkeeping cost") === true && Boolean(first.draft?.body.includes("$49 a month")), "the page as it was is beside the new one");
    check(view.changes.length === 3 && Boolean(view.why), "with what changed and why", view.changes);
    check(Boolean(view.diagnosis?.missing.includes("what a shop pays each month")) && Boolean(view.diagnosis?.lacks.includes("a list of what to ask")), "and what was wrong with it", view.diagnosis);
    const mails: { subject: string; text: string }[] = [];
    await sendDraftEmails(tx, org.id, report.steps.filter((item) => item.job === "improve"), { now: at(7), send: async (email) => (mails.push(email), { status: "sent" as const, deliveredTo: email.to, id: "test" }) });
    check(mails.length === 1 && /an improvement to a page is ready/.test(mails[0].subject) && /stays as it is until you approve/.test(mails[0].text), "one email says an improvement is ready, and that the page stays as it is until it's approved", mails);

    section("A comment revises it");
    await drafts.commentOnPiece(tx, org.id, id, "Say that refunds are sorted too", actor, at(7, 8));
    check((await refused(() => drafts.approvePiece(tx, org.id, id, actor, at(7, 8)))).startsWith("refused"), "it isn't approved with a comment open");
    const revised = await drafts.revisePieceNow(tx, org.id, id, actor, { writer: site.writer(), now: at(7, 8) });
    const second = (await screen(id))!;
    check(revised.outcome === "done" && Boolean(second.draft?.body.includes("Refunds are sorted")) && second.improvement?.before?.body === view.before?.body, "the new version answers it, and the old page is still beside it", revised);

    section("Approved, it waits on the page");
    await drafts.approvePiece(tx, org.id, id, actor, at(7, 9));
    check((await allowance.allowanceOf(tx, org.id, at(20))).used.improvements === 1, "approved, it uses one improvement");
    await tx`
      insert into website_connections (organization_id, kind, settings, secret, secret_hint)
      values (${org.id}, 'wordpress', ${tx.json({ url: "https://acme.example", user: "u" })}, ${seal("app password", { organizationId: org.id, kind: "wordpress" })}, 'word')`;
    const sent = await connections.sendPiece(tx, org.id, id, "wordpress", actor, { now: at(7, 10), site: wp.fetcher });
    check(sent.way === "waiting" && wp.post.status === "publish" && wp.post.content === site.OLD_BODY && wp.autosaves.length === 1, "WordPress holds the change; the post is published and as it was", { way: sent.way, writes: wp.writes });
    const held = (await screen(id))!;
    check(held.site.sent[0]?.way === "waiting" && /waiting on the post/.test(held.site.sent[0].what) && held.site.sent[0].steps.length > 0 && Boolean(held.site.sent[0].link), "the screen says it's waiting there, with how to publish it", held.site.sent);

    section("Live, then put back");
    // The owner restores the autosave: the page shows it.
    Object.assign(wp.post, { title: wp.autosaves[0].title, content: wp.autosaves[0].content, excerpt: wp.autosaves[0].excerpt, modified_gmt: "2026-12-08T00:00:00" });
    shown = site.pageHtml(wp.post.content, wp.post.title, site.NEW_DESCRIPTION);
    check((await refused(() => control.putBackPage(tx, org.id, id, actor, at(8)))).startsWith("refused"), "a change that isn't live can't be put back");
    const found = await connections.confirmLiveAddress(tx, org.id, id, PAGE, actor, { now: at(8), page: reads });
    check(found.outcome === "live" && (await screen(id))!.piece.status === "published", "it's recorded live at the page's own address", found);
    const back = await control.putBackPage(tx, org.id, id, actor, at(9));
    const undone = (await screen(back.id))!;
    check(back.status === "approved" && undone.improvement?.kind === "back" && undone.improvement.restores === id && (await screen(id))!.improvement?.putBackBy === back.id, "one click makes the version before ready to go back", undone.improvement);
    const returned = await connections.sendPiece(tx, org.id, back.id, "wordpress", actor, { now: at(9, 9), site: wp.fetcher });
    check(returned.way === "waiting" && wp.autosaves[0].content === site.OLD_BODY && wp.autosaves[0].title === "Bookkeeping cost" && wp.post.status === "publish", "it goes back exactly as it was, and the post stays published", wp.autosaves[0]);
    check((await allowance.allowanceOf(tx, org.id, at(20))).used.improvements === 1, "putting a page back uses no improvement");
    const events = (await tx`select action, piece, detail from workspace_events where organization_id = ${org.id} order by id`).map((row) => `${row.action} ${row.piece}`);
    check(events.join() === [`comment ${id}`, `revise ${id}`, `approve ${id}`, `publish ${id}`, `live ${id}`, `restore ${id}`, `approve ${back.id}`, `publish ${back.id}`].join(), "each step is in the history, by whom", events);

    section("Going live on approval, and hands-off");
    const before = (await tx`select preferences from workspaces where organization_id = ${org.id}`)[0].preferences;
    check(plans.readPreferences(before).improvementsLive === undefined, "going live on approval is off unless chosen");
    await control.saveImprovementsLive(tx, org.id, true, actor);
    const next = await site.due(dir, { id: "improve-two", fingerprint: "refresh:two", page: "https://acme.example/guides/other", evidence: {} }, at(9));
    kit.changePiece(dir, next, { status: "dismissed" }, at(9));
    const live = plans.readPreferences((await tx`select preferences from workspaces where organization_id = ${org.id}`)[0].preferences);
    check(live.improvementsLive === true, "chosen, it's kept with the account");
    const plan = kit.loadPlan(dir)!;
    fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify({ ...plan, pieces: plan.pieces.map((piece) => (piece.id === id ? { ...piece, status: "review", updatedAt: at(1).toISOString() } : piece)) }));
    const none = await control.approveHandsOff(tx, org.id, dir, { ...live, handsOffDays: 3 }, new Date(2027, 5, 1));
    check(none.length === 0, "with it on, hands-off approval leaves improvements for a person", none);
    const some = await control.approveHandsOff(tx, org.id, dir, { ...plans.NO_PREFERENCES, handsOffDays: 3 }, new Date(2027, 5, 1));
    check(some.some((item) => item.piece === id), "with it off, one nobody touched is approved, and waits on the site", some);

    section("The pace");
    check((await refused(() => control.savePace(tx, org.id, { perWeek: 2, days: ["monday"], improvementsPerWeek: 8 }, actor, at(10)))).includes("up to 7 pages"), "more pages a week than the plan's is refused");
    const pace = await control.savePace(tx, org.id, { perWeek: 2, days: ["monday"], improvementsPerWeek: 3 }, actor, at(10));
    check(pace.improvementsPerWeek === 3 && kit.loadWorkspace(dir).settings.content.improvementsPerWeek === 3 && kit.loadWorkspace(dir).settings.content.perWeek === 2, "a lower one is kept beside the articles'", pace);

    section("The content API");
    const apiDir = path.join(temp, "api");
    fs.cpSync(site.workspace("api"), apiDir, { recursive: true });
    await site.due(apiDir);
    await site.run(apiDir);
    const stored = kit.loadPlan(apiDir)!;
    const improved = stored.pieces.find((piece) => piece.kind === "refresh")!;
    const article = { ...improved, id: "the-article", kind: "new_page" as const, fingerprint: "question:cost", page: null, status: "published" as const, updatedAt: at(1).toISOString() };
    fs.mkdirSync(path.join(apiDir, "content", "the-article"));
    fs.writeFileSync(path.join(apiDir, "content", "the-article", "draft.md"), `---\ntitle: "Bookkeeping cost"\nslug: /guides/bookkeeping-cost\nlanguage: en\n---\n# Bookkeeping cost\n\n${site.OLD_LINES[0]}\n`);
    const infoFile = path.join(apiDir, "content", improved.id, "improvement.json");
    fs.writeFileSync(infoFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(infoFile, "utf8")), source: "the-article", from: "piece" }));
    const serve = async (status: string) => {
      fs.writeFileSync(path.join(apiDir, "plan.json"), JSON.stringify({ ...stored, pieces: [...stored.pieces.filter((piece) => piece.id !== improved.id), article, { ...improved, status }] }));
      return api.apiArticles(apiDir, { address: null });
    };
    const asIs = await serve("review");
    check(asIs.length === 1 && asIs[0].article.slug === "bookkeeping-cost" && asIs[0].article.markdown.includes(site.OLD_LINES[0]), "an improvement waiting for approval changes nothing");
    const now = await serve("approved");
    check(now.length === 1 && now[0].article.slug === "bookkeeping-cost" && now[0].article.html.includes("$49 a month") && now[0].first === "the-article", "approved, it's the article at the same address, which keeps its first day", now.map((item) => [item.article.slug, item.first]));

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

console.log(failures ? `\n${failures} check(s) failed` : "\nImprovements are written, shown, sent and put back, and no page is unpublished. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
