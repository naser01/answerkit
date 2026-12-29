/**
 * Settings → Brand and Settings → Team.
 *
 * - Brand: the business; a question added, paused, asked again and
 *   reworded; a competitor added and removed; a fact added, corrected and
 *   taken out. Each goes through the hosted writer its action calls, and
 *   the next check's plan (the kit's own planFromWorkspace: no AI) asks
 *   the questions and tracks the brands as changed; the writer reads the
 *   facts as changed. A question past the plan's number, or the brand as
 *   its own competitor, is refused. Who did each is recorded.
 * - Team: an invitation (a new address gets a link to set up access,
 *   someone who can sign in a note), ten people a brand, nobody twice;
 *   roles; the last admin is never removed or made a viewer; an
 *   invitation sent again only to someone who hasn't set up their access,
 *   three a day; someone removed no longer sees the brand; who did what
 *   is recorded without anyone's address.
 *
 * Supabase's account API and the email sender are stood in for.
 * Everything in the database is rolled back; the workspaces are deleted.
 * No AI is used.
 *
 *   npm run test:team
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "team-test-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);

const kit = await import("@answerkit/core");
const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
type Rendered = import("../lib/email.ts").Rendered;
type Sender = import("../lib/email.ts").Sender;
const team = await import("../team.ts");
const brandSettings = await import("../brand-settings.ts");
const visibility = await import("../visibility.ts");
const brandFiles = await import("../brand-files.ts");
const drafts = await import("../drafts.ts");
const plans = await import("../plans.ts");
const { ensureWorkspace, workspaceDir } = await import("../workspaces.ts");

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2000).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
class Done extends Error {}
const outcome = (work: () => Promise<unknown> | unknown) =>
  Promise.resolve()
    .then(work)
    .then(
      () => "done",
      (error) => (error instanceof drafts.DraftRefused ? `refused: ${error.message}` : error instanceof Error ? `${error.constructor.name}: ${error.message}` : String(error)),
    );

const tag = randomBytes(4).toString("hex");
const address = (who: string) => `${who}-${tag}@team-test.invalid`;
const BRAND = "Kettlebrook";

const sql = await connectReady();
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;

    /** Runs `work` as a signed-in portal user, then undoes everything it did. */
    const asUser = async <T>(userId: string, work: (db: Sql) => Promise<T>): Promise<T | Error> => {
      let result: T | Error = new Error("not run");
      await (tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> })
        .savepoint(async (sp) => {
          const db = sp as Sql;
          await actAs(db, { role: "authenticated", sub: userId });
          try {
            result = await work(db);
          } catch (error) {
            result = error as Error;
          }
          throw new Done();
        })
        .catch((error) => {
          if (!(error instanceof Done)) throw error;
        });
      return result;
    };
    const person = async (who: string, canSignIn = false) => {
      const id = randomUUID();
      await tx`insert into auth.users (id, aud, role, email, last_sign_in_at) values (${id}, 'authenticated', 'authenticated', ${address(who)}, ${canSignIn ? new Date() : null})`;
      return id;
    };

    const [org] = await tx`
      insert into organizations (slug, name, kind, website) values (${`team-test-${tag}`}, ${BRAND}, 'client', ${`https://kettlebrook-${tag}.example`})
      returning id, slug, name, kind, website`;
    await ensureWorkspace(tx, org as never, { plan: "starter" });
    const id = org.id as string;
    const dir = workspaceDir(id);
    kit.writeProfile(dir, { ...kit.loadWorkspace(dir).profile, name: BRAND });
    const admin = await person("admin", true);
    await tx`insert into organization_members (organization_id, user_id, role) values (${id}, ${admin}, 'client_admin')`;
    const actor = { userId: admin, byAgency: false };

    /* ---------- Settings → Brand ---------- */
    section("Settings → Brand: each change is what the next check and the writer read");
    {
      check((await brandSettings.saveBusiness(tx, id, { summary: "Small-batch\n kettles, made in Sheffield", audience: "Home cooks" }, actor)) === true, "the business saved");
      check((await brandSettings.saveBusiness(tx, id, { summary: "Small-batch kettles, made in Sheffield", audience: "Home cooks" }, actor)) === false, "saving it unchanged changes nothing");
      check(kit.loadWorkspace(dir).profile.summary === "Small-batch kettles, made in Sheffield", "on one line, in profile.yaml");
      check((await outcome(() => brandSettings.saveBusiness(tx, id, { summary: " ", audience: "" }, actor))).startsWith("refused:"), "what it sells can't be left empty");

      const asked = ["Which kettle brand lasts the longest?", "Which electric kettle boils fastest?", "Where can I buy a quiet kettle in the UK?"];
      kit.writeQuestions(dir, asked.map((text) => ({ text, intent: text.includes("buy") ? "pricing" : "comparison", language: null, source: "setup", paused: false })));
      const next = () => kit.planFromWorkspace(kit.loadWorkspace(dir));
      const askedNext = () => next().questions.map((question) => question.text);

      const added = await visibility.addTrackedQuestion(tx, id, { text: "Is a stainless steel kettle better than glass?", intent: "comparison", topic: null }, actor);
      check(askedNext().includes(added.text), "a question added: the next check asks it", askedNext());
      check(await visibility.pauseTrackedQuestion(tx, id, asked[0], actor), "a question paused");
      check(!askedNext().includes(asked[0]) && kit.loadWorkspace(dir).questions.some((question) => question.text === asked[0] && question.paused), "the next check leaves it out; it stays in questions.yaml, paused");
      check(await visibility.resumeTrackedQuestion(tx, id, asked[0], actor), "asked again");
      check(askedNext().includes(asked[0]), "the next check asks it again");
      check((await visibility.resumeTrackedQuestion(tx, id, asked[0], actor)) === false, "asking again one that isn't paused changes nothing");
      const reworded = "Which electric kettle boils water the fastest?";
      check(await visibility.rewordTrackedQuestion(tx, id, asked[1], reworded, actor), "a question reworded");
      const rewordedQuestion = kit.loadWorkspace(dir).questions.find((question) => question.text === reworded);
      check(askedNext().includes(reworded) && !askedNext().includes(asked[1]) && rewordedQuestion?.intent === "comparison", "the next check asks the new words, not the old, and the question keeps its intent", askedNext());
      const kept = kit.questionId(asked[1]);
      check(kit.questionIdOf(rewordedQuestion!) === kept && rewordedQuestion?.was?.[0] === asked[1] && next().questions.find((question) => question.text === reworded)?.id === kept, "it is the same question: its id and earlier words are kept, and the next check stores its answers under that id");
      check(brandFiles.questionsById(id, [kept])[0]?.text === reworded && brandFiles.activeQuestions(id).some((question) => question.id === kept), "an article linked to it stays linked, in its new words");
      const rows = [{ text: asked[1], question: kept, earlier: true }, { text: reworded, question: kept, earlier: false }];
      check(visibility.questionAt(rows, visibility.questionAddress(reworded))?.text === reworded && visibility.questionAt(rows.slice(1), visibility.questionAddress(asked[1]))?.text === reworded, "its page opens by its new words, and an address from before it was reworded still opens it");

      // The plan's number of questions: a check asks only the first ones not paused.
      const limit = (await plans.limitsFor(tx, id, "starter")).questions;
      const present = kit.loadWorkspace(dir).questions;
      kit.writeQuestions(dir, [
        ...present,
        ...Array.from({ length: limit - present.length }, (_, index) => ({ text: `Which kettle should I buy, option ${index + 1}?`, intent: null, language: null, source: "setup", paused: false })),
      ]);
      const full = await outcome(() => visibility.addTrackedQuestion(tx, id, { text: "Which kettle is best for a small kitchen?" }, actor));
      check(full.startsWith("refused:") && full.includes(String(limit)), `with the plan's ${limit} questions asked, another is refused (${full})`);
      await visibility.pauseTrackedQuestion(tx, id, asked[2], actor);
      check((await outcome(() => visibility.addTrackedQuestion(tx, id, { text: "Which kettle is best for a small kitchen?" }, actor))) === "done", "pausing one makes room for another");
      const resumeFull = await outcome(() => visibility.resumeTrackedQuestion(tx, id, asked[2], actor));
      check(resumeFull.startsWith("refused:"), `and the paused one can't be asked again while the plan's questions are all asked (${resumeFull})`);
      check(next().questions.length === limit, `the next check asks exactly the plan's ${limit}`);

      // The same words asked in two countries are two questions, each with its own address, paused by its id.
      await tx`update workspaces set plan = 'pro' where organization_id = ${id}`;
      const words = "Which kettle is best for hard water?";
      await visibility.addTrackedQuestion(tx, id, { text: words }, actor);
      await visibility.addTrackedQuestion(tx, id, { text: words, country: "DE", language: "de" }, actor);
      const both = async () => kit.loadWorkspace(dir).questions.filter((question) => question.text === words);
      const german = (await both()).find((question) => question.market?.country === "DE")!;
      const home = (await both()).find((question) => !question.market)!;
      check(Boolean(german && home) && kit.questionIdOf(german) !== kit.questionIdOf(home) && german.language === "de", "the same words asked from Germany too: a second question, in German", await both());
      const listedTwice = (await both()).map((question) => ({ text: words, question: kit.questionIdOf(question), earlier: false }));
      const addresses = listedTwice.map((question) => visibility.questionAddressIn(question, listedTwice));
      check(new Set(addresses).size === 2 && listedTwice.every((question, index) => visibility.questionAt(listedTwice, addresses[index])?.question === question.question), "each has its own address, which opens it", addresses);
      check(await visibility.pauseTrackedQuestion(tx, id, kit.questionIdOf(german), actor), "the German one paused, by its id");
      check((await both()).filter((question) => question.paused).map((question) => question.market?.country).join() === "DE", "and only that one");
      const [paused] = await tx`select detail from workspace_events where organization_id = ${id} and action = 'question' order by created_at desc, id desc limit 1`;
      check(paused.detail?.text === words, "the history says its words, not its id", paused.detail);
      await visibility.pauseTrackedQuestion(tx, id, kit.questionIdOf(home), actor);
      await tx`update workspaces set plan = 'starter' where organization_id = ${id}`;

      const competitor = await visibility.addOwnCompetitor(tx, id, "Steamline", ["Steam Line", "steamline.co"], actor);
      const steamline = next().brands.find((brand) => brand.name === "Steamline");
      check(competitor.name === "Steamline" && Boolean(steamline) && steamline!.aliases.includes("Steam Line"), "a competitor added, with its other spellings: the next check tracks it", next().brands.map((brand) => brand.name));
      const self = await outcome(() => visibility.addOwnCompetitor(tx, id, "kettlebrook", [], actor));
      check(self.startsWith("refused:") && !next().brands.some((brand) => brand.name.toLowerCase() === "kettlebrook" && brand.name !== BRAND), `the brand itself can't be its own competitor (${self})`);
      const twice = await outcome(() => visibility.addOwnCompetitor(tx, id, "Steam Line", [], actor));
      check(twice.startsWith("refused:"), `nor a competitor added twice under another spelling (${twice})`);
      await visibility.removeTrackedCompetitor(tx, id, "Steamline", actor);
      check(!next().brands.some((brand) => brand.name === "Steamline"), "removed: the next check no longer tracks it");

      const fact = await brandSettings.addBrandFact(tx, id, { section: "Prices", text: "Kettles from £39", source: "" }, actor, new Date("2026-12-26T10:00:00Z"));
      const factsNow = () => kit.loadWorkspace(dir).facts;
      const addedFact = factsNow().find((item) => item.text === "Kettles from £39");
      check(Boolean(addedFact) && addedFact!.section === "Prices" && /the owner, 26 December 2026/.test(addedFact!.source ?? ""), "a fact added to its section, with the owner as its source when none is given", addedFact);
      const sourcedBefore = kit.sourcedFacts(factsNow());
      const changed = await brandSettings.changeBrandFact(tx, id, brandSettings.factKey(addedFact!), { text: "Kettles from £45", source: "The 2027 price list" }, actor);
      const corrected = factsNow().find((item) => item.section === "Prices");
      check(changed.changed && corrected?.text === "Kettles from £45" && corrected.source === "The 2027 price list" && !factsNow().some((item) => item.text === "Kettles from £39"), "corrected: the writer reads the new words and source, not the old", corrected);
      check(kit.sourcedFacts(factsNow()) === sourcedBefore, "still one sourced fact, not two");
      const stale = await outcome(() => brandSettings.changeBrandFact(tx, id, brandSettings.factKey(addedFact!), { text: "Kettles from £50", source: "" }, actor));
      check(stale.startsWith("refused:") && corrected?.text === "Kettles from £45", `a correction made from an old page (the fact has changed since) is refused (${stale})`);
      await brandSettings.removeBrandFact(tx, id, brandSettings.factKey(corrected!), actor);
      check(!factsNow().some((item) => item.text.includes("Kettles from")), "taken out: the writer no longer reads it");
      check(fact.section === "Prices", "(the fact went where it was asked to)");

      const events = await tx`select action, detail from workspace_events where organization_id = ${id} order by id`;
      const said = events.map((event) => `${event.action}:${event.detail?.decision ?? (event.detail?.changed ? "changed" : "")}`);
      const expected = ["business:changed", "question:add", "question:pause", "question:resume", "question:reword", "question:pause", "question:add", "question:add", "question:add", "question:pause", "question:pause", "track:track", "track:remove", "fact:add", "fact:change", "fact:remove"];
      check(JSON.stringify(said) === JSON.stringify(expected), "each change is recorded, with who made it", said);
      check(events.length > 0 && (await tx`select count(*)::int as n from workspace_events where organization_id = ${id} and actor = ${admin}`)[0].n === events.length, "all by the admin who made them");
    }

    /* ---------- Settings → Team ---------- */
    section("Settings → Team: invitations, roles and the last admin");
    const sent: Rendered[] = [];
    const send: Sender = async (email) => {
      sent.push(email);
      return { status: "sent", deliveredTo: email.to, id: `test-${sent.length}` };
    };
    const asked: string[] = [];
    const auth: import("../team.ts").TeamAuth = {
      async accessLink(email) {
        asked.push(email);
        const [existing] = await tx`select id from auth.users where lower(email) = ${email}`;
        if (existing) return { userId: existing.id as string, tokenHash: randomBytes(28).toString("hex"), type: "recovery" };
        const userId = randomUUID();
        await tx`insert into auth.users (id, aud, role, email) values (${userId}, 'authenticated', 'authenticated', ${email})`;
        return { userId, tokenHash: randomBytes(28).toString("hex"), type: "invite" };
      },
    };
    const invite = (who: string, role = "client_viewer") => team.inviteMember(tx, id, { email: address(who), role }, actor, { auth, send });
    const roleOf = async (userId: string) => (await tx`select role from organization_members where organization_id = ${id} and user_id = ${userId}`)[0]?.role as string | undefined;
    {
      const first = await invite("Viewer");
      const mail = sent.at(-1);
      check(first.link && (await roleOf(first.userId)) === "client_viewer", "a new address: an account waiting for them, on the team as a viewer");
      check(mail?.to === address("viewer") && /\/auth\/confirm\?token_hash=[0-9a-f]+&(amp;)?type=invite/.test(mail.html) && mail.subject.includes(BRAND), "emailed a link to set up their access, naming the brand", mail && { to: mail.to, subject: mail.subject });
      check((await outcome(() => invite("viewer"))).includes("on the team already"), "the same address again (in any case): refused");
      await person("colleague", true);
      const known = await invite("colleague", "client_admin");
      check(!known.link && (await roleOf(known.userId)) === "client_admin" && /now have access/.test(sent.at(-1)!.subject), "someone who can sign in already: added as an admin, and sent a note rather than a link");
      check((await outcome(() => invite("someone", "owner"))).startsWith("refused:"), "a role that isn't admin or viewer: refused");
      check((await outcome(() => team.inviteMember(tx, id, { email: "not an address", role: "client_viewer" }, actor, { auth, send }))).startsWith("refused:"), "an address that isn't one: refused");

      const [{ n: before }] = await tx`select count(*)::int as n from organization_members where organization_id = ${id}`;
      for (let index = before; index < team.TEAM_LIMIT; index++) await invite(`person${index}`);
      const [{ n: atLimit }] = await tx`select count(*)::int as n from organization_members where organization_id = ${id}`;
      const askedBefore = asked.length;
      const eleventh = await outcome(() => invite("one-too-many"));
      check(atLimit === team.TEAM_LIMIT && eleventh.includes(`${team.TEAM_LIMIT} people`), `${team.TEAM_LIMIT} people a brand; the next is refused (${eleventh})`);
      check(asked.length === askedBefore && !(await tx`select 1 from auth.users where lower(email) = ${address("one-too-many")}`).length, "and no account is made for them");

      // The last admin. The colleague is the second admin: demoting both is refused at the last.
      check((await outcome(() => team.changeMemberRole(tx, id, known.userId, "client_viewer", actor))) === "done", "with two admins, one can be made a viewer");
      const demoteLast = await outcome(() => team.changeMemberRole(tx, id, admin, "client_viewer", actor));
      const removeLast = await outcome(() => team.removeMember(tx, id, admin, actor));
      check(demoteLast.includes("only admin") && removeLast.includes("only admin") && (await roleOf(admin)) === "client_admin", "the brand's only admin can't be made a viewer, or removed", { demoteLast, removeLast });
      check((await team.changeMemberRole(tx, id, admin, "client_admin", actor)) === false, "making someone what they are already changes nothing");
      await team.changeMemberRole(tx, id, first.userId, "client_admin", actor);
      check((await outcome(() => team.removeMember(tx, id, admin, actor))) === "done" && !(await roleOf(admin)), "with another admin, the first can leave");
      check((await outcome(() => team.removeMember(tx, id, first.userId, { userId: first.userId, byAgency: false }))).includes("only admin"), "and then the one left can't");
      await tx`insert into organization_members (organization_id, user_id, role) values (${id}, ${admin}, 'client_admin')`;

      // Someone removed no longer sees the brand.
      const removed = (await tx`select user_id from organization_members where organization_id = ${id} and role = 'client_viewer' and user_id <> ${known.userId} limit 1`)[0].user_id as string;
      check((await asUser(removed, (db) => drafts.screenOrg(db, org.slug))) !== null, "a viewer sees the brand");
      await team.removeMember(tx, id, removed, actor);
      check((await asUser(removed, (db) => drafts.screenOrg(db, org.slug))) === null, "removed: they no longer do");
      check((await outcome(() => team.removeMember(tx, id, removed, actor))).includes("isn't on the team"), "removing them again says they've gone");

      // Invitations sent again: only to someone who hasn't set up their access; three a day, the first included.
      check((await outcome(() => team.resendInvite(tx, id, known.userId, actor, { auth, send }))).includes("can sign in already"), "not to someone who can sign in");
      const waiting = (await tx`
        select m.user_id from organization_members m join auth.users u on u.id = m.user_id
        where m.organization_id = ${id} and u.last_sign_in_at is null and lower(u.email) like ${`person%-${tag}@team-test.invalid`} limit 1`)[0].user_id as string;
      const sentBefore = sent.length;
      check((await outcome(() => team.resendInvite(tx, id, waiting, actor, { auth, send }))) === "done" && sent.length === sentBefore + 1 && /\/auth\/confirm\?token_hash=[0-9a-f]+&(amp;)?type=(invite|recovery)/.test(sent.at(-1)!.html), "to someone still waiting: a new link (an invitation, or for an account Supabase has already, a link to choose a password)");
      await team.resendInvite(tx, id, waiting, actor, { auth, send });
      const fourth = await outcome(() => team.resendInvite(tx, id, waiting, actor, { auth, send }));
      check(fourth.includes("invitations today") && sent.length === sentBefore + 2, `three invitations a day to one person, the first included (${fourth})`);

      // Who did what: decisions and user ids, never an address.
      const members = await tx`select detail from workspace_events where organization_id = ${id} and action = 'member' order by id`;
      const decisions = [...new Set(members.map((event) => event.detail.decision))];
      check(JSON.stringify(decisions) === JSON.stringify(["invite", "role", "remove", "resend"]) && members.every((event) => !JSON.stringify(event.detail).includes("@")), "each change to the team is recorded, without anyone's address", decisions);

      // What the admin sees: the list, through brand_members(), and the count Home uses for its checklist.
      const screen = await asUser(admin, (db) => team.loadTeam(db, org.slug, admin));
      const [{ n: now }] = await tx`select count(*)::int as n from organization_members where organization_id = ${id}`;
      check(!(screen instanceof Error) && screen !== null && screen.members.length === now && screen.members.some((member) => member.you && member.role === "client_admin") && screen.limit === team.TEAM_LIMIT, "the admin's Team page lists everyone, marks them, and says the limit", screen instanceof Error ? screen.message : screen?.members.length);
      const home = await asUser(admin, (db) => drafts.loadHomeScreen(db, org.slug));
      check(!(home instanceof Error) && home?.members === now, "Home counts the team (for Invite a teammate)", home instanceof Error ? home.message : home?.members);
    }

    throw new Done();
  });
} catch (error) {
  if (!(error instanceof Done)) {
    console.error(error instanceof Error ? error.stack : error);
    failures++;
  }
} finally {
  await sql.end();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nSettings → Brand and Team work as planned. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
