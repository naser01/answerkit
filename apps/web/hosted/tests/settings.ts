/**
 * Checks who can change a brand's settings from the portal, and what the
 * changes may be. Questions, competitors and the brand's
 * own names live in its workspace (questions.yaml, competitors.yaml,
 * profile.yaml): the database decides, as the signed-in person, whether
 * they may manage the brand (manageableOrg, the rule its policies used
 * before), and the server makes the change. Articles, the Google
 * connection and the check schedule stay in the database, changed as the
 * person (row level security).
 *
 * The database work happens in one transaction that is always rolled
 * back; the workspaces are made in a temporary folder and deleted.
 *
 *   npm run test:settings
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type postgres from "postgres";
import { loadWorkspace, nameKey, questionId } from "@answerkit/core";
import { actAs } from "../lib/access.ts";
import { connectReady, type Sql } from "../lib/db.ts";
import * as brandFiles from "../brand-files.ts";
import { ensureWorkspace } from "../workspaces.ts";

process.env.WORKSPACES_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-settings-"));

type Tx = postgres.TransactionSql;
type Result = { ok: true; count: number } | { ok: false; error: string };
class Rollback extends Error {}

let failures = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
};

/** Runs one statement as a portal user; kept if it succeeds (until the final rollback). */
async function as(tx: Tx, userId: string, work: (sql: Sql) => Promise<{ count: number }>): Promise<Result> {
  try {
    const count = await tx.savepoint(async (sp) => {
      const sql = sp as unknown as Sql;
      await actAs(sql, { role: "authenticated", sub: userId });
      const result = await work(sql);
      await sp.unsafe("reset role");
      await sp`select set_config('request.jwt.claims', '', true)`;
      return result.count;
    });
    return { ok: true, count: count as number };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
const allowed = (result: Result) => result.ok && result.count > 0;
const refused = (result: Result) => !result.ok || result.count === 0;

/** The portal's gate for workspace changes: the brand, if this person may manage it (as them). */
async function gate(tx: Tx, userId: string, slug: string) {
  const result = await as(tx, userId, async (sql) => ({ count: (await brandFiles.manageableOrg(sql, slug)) ? 1 : 0 }));
  return allowed(result);
}
/** A workspace change that must be refused (EditError), not done. */
const editRefused = (work: () => Promise<unknown>) =>
  work().then(
    () => false,
    (error) => error instanceof brandFiles.EditError,
  );

const sql = await connectReady();
try {
  await sql.begin(async (tx) => {
    const db = tx as unknown as Sql;
    const orgs = await tx`select id::text, slug, name, kind, website from organizations order by created_at, slug limit 2`;
    if (orgs.length < 2) throw new Error("Need two brands.");
    const [orgA, orgB] = orgs;
    const people = { strategistA: randomUUID(), writerA: randomUUID(), clientAdminA: randomUUID() };
    for (const [name, id] of Object.entries(people)) {
      await tx`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${`${name}-${id.slice(0, 8)}@settings-test.invalid`})`;
    }
    await tx`insert into agency_members (user_id, role) values (${people.strategistA}, 'strategist'), (${people.writerA}, 'writer')`;
    await tx`insert into agency_assignments (user_id, organization_id) values (${people.strategistA}, ${orgA.id}), (${people.writerA}, ${orgA.id})`;
    await tx`insert into organization_members (organization_id, user_id, role) values (${orgA.id}, ${people.clientAdminA}, 'client_admin')`;
    const { strategistA, writerA, clientAdminA } = people;
    console.log(`Brand A: ${orgA.name}   Brand B: ${orgB.name}   (workspaces in a temporary folder)\n`);

    // Fresh workspaces for both brands, each with its own name and one question.
    const dirs: Record<string, string> = {};
    for (const org of [orgA, orgB]) {
      const { dir } = await ensureWorkspace(db, org);
      dirs[org.id] = dir;
      await brandFiles.brandProfile(db, org.id, { name: org.name, website: org.website ?? `https://${org.slug}.example` });
      await brandFiles.addQuestion(db, org.id, { text: `Which agency should ${org.name} compare in a settings test?`, intent: "comparison" });
    }
    const questionsOf = (org: { id?: string }) => loadWorkspace(dirs[org.id!]).questions;
    const competitorsOf = (org: { id?: string }) => loadWorkspace(dirs[org.id!]).competitors;

    console.log("Who may change a brand's workspace (questions, competitors, its names)");
    check(await gate(tx, strategistA, orgA.slug), "the assigned strategist may");
    check(!(await gate(tx, strategistA, orgB.slug)), "but not for a brand they aren't assigned");
    check(!(await gate(tx, writerA, orgA.slug)), "a writer may not");
    check(!(await gate(tx, clientAdminA, orgA.slug)), "a client may not");

    console.log("\nQuestions");
    const text = "Settings test question for the strategist?";
    const added = await brandFiles.addQuestion(db, orgA.id, { text, intent: "recommendation" });
    check(added.added && questionsOf(orgA).some((question) => question.text === text), "the strategist adds a question");
    await brandFiles.setQuestionPaused(db, orgA.id, added.id, true);
    check(questionsOf(orgA).find((question) => question.text === text)?.paused === true, "and pauses it (its past answers stay in the reports)");
    const reworded = await brandFiles.addQuestion(db, orgA.id, { text: "Settings test question, reworded?", intent: "recommendation" });
    check(reworded.added && questionsOf(orgA).some((question) => question.text === text), "rewording adds a new question; the old one keeps its wording and history");
    const exports = Object.keys(brandFiles);
    check(!exports.some((name) => /delete|remove.*question|rename|reword|edit.*question/i.test(name)), "nobody deletes or rewords questions (the portal has no way to)");
    check(await editRefused(() => brandFiles.setQuestionPaused(db, orgA.id, questionId(questionsOf(orgB)[0].text), true)), "a question of brand B can't be paused through brand A");
    check(brandFiles.questionsById(orgA.id, [questionId(questionsOf(orgB)[0].text)]).length === 0, "nor linked to A's articles");

    console.log("\nCompetitors");
    await brandFiles.addCompetitor(db, orgA.id, { name: "Settings Test Rival", aliases: [], domains: ["rival.example"] });
    check(competitorsOf(orgA).some((item) => item.name === "Settings Test Rival"), "the strategist adds a competitor");
    await brandFiles.updateBrand(db, orgA.id, nameKey("Settings Test Rival"), { aliases: ["STR"], domains: ["rival.example"] });
    check(competitorsOf(orgA).find((item) => item.name === "Settings Test Rival")?.aliases.join() === "STR", "edits its aliases");
    await brandFiles.removeCompetitor(db, orgA.id, nameKey("Settings Test Rival"));
    check(!competitorsOf(orgA).some((item) => item.name === "Settings Test Rival"), "and removes it (past answers still show its name)");
    check(await editRefused(() => brandFiles.addCompetitor(db, orgA.id, { name: orgA.name, aliases: [], domains: [] })), "a second 'self' brand can't be added (the brand's own name isn't a competitor)");
    await brandFiles.updateBrand(db, orgA.id, "self", { aliases: ["Settings Alias"], domains: ["settings-a.example"] });
    const profile = loadWorkspace(dirs[orgA.id]).profile;
    check(profile.name === orgA.name && !competitorsOf(orgA).some((item) => nameKey(item.name) === nameKey(orgA.name)), "the brand can't be turned into a competitor (editing it changes its aliases and sites only)");
    check(
      (await editRefused(() => brandFiles.removeCompetitor(db, orgA.id, "self"))) && (await editRefused(() => brandFiles.removeCompetitor(db, orgA.id, nameKey(orgA.name)))),
      "the brand itself can't be removed",
    );
    await brandFiles.addCompetitor(db, orgB.id, { name: "Brand B Only Rival", aliases: [], domains: [] });
    check(await editRefused(() => brandFiles.removeCompetitor(db, orgA.id, nameKey("Brand B Only Rival"))), "B's competitor can't be removed through A");
    check(!(await gate(tx, clientAdminA, orgA.slug)), "a client can't add competitors");

    console.log("\nArticles");
    const url = "https://settings-test.example/post";
    check(allowed(await as(tx, writerA, (db) => db`insert into articles (organization_id, url, url_key, title) values (${orgA.id}, ${url}, public.url_key(${url}), 'Test')`)), "a writer registers an article");
    const [targetA] = brandFiles.questionsById(orgA.id, [questionId(questionsOf(orgA)[0].text)]);
    check(allowed(await as(tx, writerA, (db) => db`
      insert into article_targets (article_id, question_id, question_text)
      select id, ${targetA.id}, ${targetA.text} from articles where url = ${url}`)), "links it to one of the brand's questions");
    const urlB = "https://settings-test.example/b-post";
    await tx`insert into articles (organization_id, url, url_key, title) values (${orgB.id}, ${urlB}, public.url_key(${urlB}), 'B')`;
    check(refused(await as(tx, writerA, (db) => db`
      insert into article_targets (article_id, question_id, question_text)
      select id, ${targetA.id}, ${targetA.text} from articles where url = ${urlB}`)), "but not another brand's article");
    check(allowed(await as(tx, writerA, (db) => db`update articles set status = 'retired' where url = ${url}`)), "and retires it");
    check(refused(await as(tx, writerA, (db) => db`update articles set url = 'https://other.example/x', url_key = 'other.example/x' where url = ${url}`)), "an article's address can't change");
    check(refused(await as(tx, clientAdminA, (db) => db`insert into articles (organization_id, url, url_key) values (${orgA.id}, 'https://c.example/a', 'c.example/a')`)), "a client can't register articles");
    check(refused(await as(tx, clientAdminA, (db) => db`delete from article_targets where article_id in (select id from articles where url = ${url})`)), "nor unlink its questions");

    console.log("\nGoogle connection");
    await tx`delete from analytics_connections where organization_id = ${orgA.id}`;
    check(refused(await as(tx, writerA, (db) => db`insert into analytics_connections (organization_id, ga4_property_id) values (${orgA.id}, '123456789')`)), "a writer can't connect Google");
    check(allowed(await as(tx, strategistA, (db) => db`insert into analytics_connections (organization_id, ga4_property_id) values (${orgA.id}, '123456789')`)), "the strategist connects it");
    check(allowed(await as(tx, strategistA, (db) => db`update analytics_connections set gsc_site_url = 'sc-domain:example.com' where organization_id = ${orgA.id}`)), "and changes it");
    check(refused(await as(tx, strategistA, (db) => db`update analytics_connections set last_sync = '{"ga4":{"status":"ok"}}' where organization_id = ${orgA.id}`)), "but can't fake a sync result");

    console.log("\nCheck schedules and plans");
    await tx`delete from check_schedules where organization_id in (${orgA.id}, ${orgB.id})`;
    check(refused(await as(tx, writerA, (db) => db`insert into check_schedules (organization_id, cadence) values (${orgA.id}, 'weekly')`)), "a writer can't schedule checks");
    check(refused(await as(tx, clientAdminA, (db) => db`insert into check_schedules (organization_id, cadence) values (${orgA.id}, 'weekly')`)), "a client can't schedule checks");
    check(allowed(await as(tx, strategistA, (db) => db`insert into check_schedules (organization_id, cadence, monthly_budget_usd) values (${orgA.id}, 'weekly', 5)`)), "the strategist schedules weekly checks");
    check(allowed(await as(tx, strategistA, (db) => db`update check_schedules set monthly_budget_usd = 8 where organization_id = ${orgA.id}`)), "and changes the monthly cap");
    check(refused(await as(tx, strategistA, (db) => db`update check_schedules set monthly_budget_usd = 10000 where organization_id = ${orgA.id}`)), "the cap can't exceed $500");
    check(refused(await as(tx, strategistA, (db) => db`insert into check_schedules (organization_id, cadence) values (${orgB.id}, 'weekly')`)), "nor schedule a brand they aren't assigned");
    check(refused(await as(tx, strategistA, (db) => db`update workspaces set plan = 'pro' where organization_id = ${orgA.id}`)), "staff can't change a brand's plan (the server does, from billing)");
    const clientReads = await tx.savepoint(async (sp) => {
      await actAs(sp as unknown as Sql, { role: "authenticated", sub: clientAdminA });
      const rows = await sp`select 1 from check_schedules`;
      throw Object.assign(new Error("read"), { rows: rows.length });
    }).catch((error) => (error as { rows?: number }).rows ?? -1);
    check(clientReads === 0, "clients don't see check schedules");

    throw new Rollback();
  });
} catch (error) {
  if (!(error instanceof Rollback)) {
    console.error(error instanceof Error ? error.stack : error);
    failures++;
  }
} finally {
  await sql.end();
  fs.rmSync(process.env.WORKSPACES_DIR!, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll settings checks passed. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
