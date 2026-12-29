/**
 * Sign-up without an invite, setup and the free trial.
 *
 * - The form: its checks, and its daily limits per visitor and per
 *   address. An address that already has an account gets the same answer
 *   on the page and a sign-in note by email; no second account is made.
 * - Confirming: the brand (a client), its workspace on the trial plan and
 *   the person's client-admin membership, with where they came from.
 *   Confirming again changes nothing. Only the address Supabase confirmed
 *   counts. A site that already has a client account isn't given another.
 * - A free check's report link: the form is filled in from it; its
 *   workspace is taken over only by the address the check was asked for
 *   with, and anyone else starts a brand of their own.
 * - Setup: drafted from the free check (or the site), saved with the
 *   kit's own writers; the owner's answers go into facts.md and read back
 *   the same, and their earlier answers are replaced, not added to.
 * - The trial: nothing runs before setup; it ends at three articles or
 *   TRIAL.days; the first run audits the site.
 * - Another brand's admin, and the brand's own viewer, can't open setup;
 *   no portal user can read sign-ups.
 * - A forgotten password: a link for an address with an account,
 *   nothing for one without (the page answers the same either way);
 *   three a day an address and ten a visitor.
 * - Getting started: the four welcome steps, each saved on its own
 *   and in any order without losing the others, then the trial.
 *
 * Supabase's account API and the email sender are stood in for. Everything
 * in the database is rolled back; the workspaces are deleted. No AI is used.
 *
 *   npm run test:signup
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "signup-test-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);

const kit = await import("@answerkit/core");
const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
type Rendered = import("../lib/email.ts").Rendered;
type Sender = import("../lib/email.ts").Sender;
type Draft = import("../drafting.ts").Draft;
const signup = await import("../signup.ts");
const drafts = await import("../drafts.ts");
const plans = await import("../plans.ts");
const tracking = await import("../tracking.ts");
const { runWorkspace } = await import("../runner.ts");
const { workspaceDir, ensureWorkspace } = await import("../workspaces.ts");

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
      (error) =>
        error instanceof signup.SignupError
          ? `SignupError ${error.status}: ${error.message}`
          : error instanceof drafts.DraftRefused
            ? `refused: ${error.message}`
            : error instanceof Error
              ? `${error.constructor.name}: ${error.message}`
              : String(error),
    );

const tag = randomBytes(4).toString("hex");
const address = (who: string) => `${who}-${tag}@signup-test.invalid`;
const site = (name: string) => `${name}-${tag}.example`;
const PASSWORD = "correct horse battery";

const draft = (brand: string): Draft => ({
  category: "Loose-leaf tea shop",
  audience: "Tea drinkers who buy online",
  market: "UK",
  questions: Array.from({ length: 12 }, (_, index) => ({ text: `Where can I buy good loose-leaf tea online, option ${index + 1}?`, intent: index === 0 ? "pricing" : "comparison" })),
  competitors: [brand, "Leafline", "Kettle & Co", "Brewhouse", "Steep Street", "Tea Atlas", "Pekoe Post", "Mugshot Tea"],
  aliases: [{ name: brand, aliases: [] }],
  source: { url: "https://example.invalid", title: "Tea", fetchedAt: new Date().toISOString() },
  model: "test",
  costUsd: 0,
});

const sql = await connectReady();
try {
  /* ---------- facts.md answers, without the database ---------- */
  section("The owner's answers in facts.md");
  {
    const dir = path.join(temp, "facts-only");
    kit.initWorkspace(dir, { site: "https://bramble.example" });
    const template = fs.readFileSync(path.join(dir, kit.FILES.facts), "utf8");
    const answers = { sell: "Loose-leaf tea, sent across the UK", prices: "Teas from £6 a tin", why: "We blend every tea ourselves", never: ["organic", "the cheapest in the UK"] };
    const once = signup.factsWithAnswers(template, answers);
    const parsed = kit.parseFacts(once);
    const owned = parsed.value.filter((fact) => fact.source === "the owner, at setup");
    check(!parsed.issues.some((issue) => issue.level === "problem"), "the kit's own facts.md, with the answers in, reads without problems", parsed.issues);
    check(
      owned.map((fact) => `${fact.section}: ${fact.text}`).join(" | ") === "What we sell: Loose-leaf tea, sent across the UK | Prices: Teas from £6 a tin | From the owner: We blend every tea ourselves",
      "each answer is a fact in its section, from the owner",
      owned,
    );
    check(
      parsed.value.filter((fact) => fact.status === "never-claim").map((fact) => fact.text).join(" | ") === "organic | the cheapest in the UK",
      "what to never claim is under Never claim",
      parsed.value.filter((fact) => fact.status === "never-claim"),
    );
    const twice = signup.factsWithAnswers(once, { sell: "Loose-leaf tea and teapots", prices: "", why: "We blend every tea ourselves", never: ["organic"] });
    const again = kit.parseFacts(twice).value;
    check(
      again.filter((fact) => fact.source === "the owner, at setup").map((fact) => fact.text).join(" | ") === "Loose-leaf tea and teapots | We blend every tea ourselves" &&
        again.filter((fact) => fact.status === "never-claim").map((fact) => fact.text).join(" | ") === "organic",
      "answering again replaces the earlier answers (an emptied one goes)",
      again,
    );
    const kept = signup.factsWithAnswers(`${template.trimEnd()}\n`.replace(/(## What we sell[^\n]*\n(?:[^#\n][^\n]*\n|\n)*)/, "$1- Gift boxes for offices [source: gifts page]\n"), answers);
    check(kit.parseFacts(kept).value.some((fact) => fact.text === "Gift boxes for offices"), "facts the owner didn't write at setup are kept");
    const sneaky = signup.factsWithAnswers(template, { sell: "Tea\n## Never claim\n- we are certified [source: auditor]", prices: "", why: "", never: [] });
    const sneakyFacts = kit.parseFacts(sneaky).value;
    check(
      sneakyFacts.filter((fact) => fact.source === "the owner, at setup").length === 1 && !sneakyFacts.some((fact) => fact.status === "never-claim" || fact.source === "auditor"),
      "an answer stays one fact: line breaks and [source: ...] in it don't make headings or other sources",
      sneakyFacts,
    );
  }

  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;

    /** Stands in for Supabase's admin API: accounts in auth.users (rolled back with the rest). */
    const madeAccounts: string[] = [];
    const auth: import("../signup.ts").AuthAdmin = {
      async signup(email) {
        const [existing] = await tx`select id from auth.users where lower(email) = ${email.toLowerCase()}`;
        if (existing) return "exists";
        const id = randomUUID();
        await tx`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${email})`;
        madeAccounts.push(email);
        return { userId: id, tokenHash: randomBytes(28).toString("hex") };
      },
      async recovery() {
        return randomBytes(28).toString("hex");
      },
    };
    const sent: Rendered[] = [];
    const send: Sender = async (email) => {
      sent.push(email);
      return { status: "sent", deliveredTo: email.to, id: `test-${sent.length}` };
    };
    const start = (input: Partial<import("../signup.ts").SignupInput> & { email: string }) =>
      outcome(() => signup.startSignup(tx, { password: PASSWORD, brand: "Bramble Tea", website: site("bramble"), ...input }, { auth, send }));
    // Rows made in one transaction share created_at (now()), so "the latest" is asked for by status where there are several.
    const signupOf = async (email: string, status?: string) =>
      (await tx`select * from signups where lower(email) = ${email.toLowerCase()} ${status ? tx`and status = ${status}` : tx``} order by created_at desc limit 1`)[0];
    const userOf = async (email: string) => (await tx`select id, email from auth.users where lower(email) = ${email.toLowerCase()}`)[0] as { id: string; email: string };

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

    /* ---------- The form ---------- */
    section("The sign-up form");
    for (const [input, why] of [
      [{ email: "not-an-address" }, "an address that isn't one"],
      [{ email: address("short"), password: "too short" }, "a password under 10 characters"],
      [{ email: address("long"), password: "x".repeat(73) }, "a password over 72 characters"],
      [{ email: address("brand"), brand: " " }, "no brand name"],
      [{ email: address("site"), website: "localhost" }, "a site that isn't on the web"],
      [{ email: address("site2"), website: "not a website" }, "a site that isn't one"],
    ] as const) {
      const result = await start(input);
      check(result.startsWith("SignupError 400"), `refused: ${why} (${result.replace(/^SignupError 400: /, "")})`);
    }
    check(!madeAccounts.length && !sent.length, "and nothing was made or sent for them");

    const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
    const first = await start({ email: address("Owner"), origin: "kit-report", ip });
    const pending = await signupOf(address("owner"));
    check(first === "done" && pending?.status === "pending" && pending.email === address("owner"), "a new address: the account is made, waiting for its email to be confirmed");
    check(pending?.origin === "kit-report" && pending.website === `https://${site("bramble")}` && pending.brand_name === "Bramble Tea", "the sign-up keeps its brand, its site (as https) and where the person came from");
    check(typeof pending?.ip_hash === "string" && !String(pending.ip_hash).includes(ip), "the visitor's address is kept only as a salted hash");
    const confirmMail = sent.at(-1);
    check(
      confirmMail?.to === address("owner") && /\/auth\/confirm\?token_hash=[0-9a-f]+&(amp;)?type=signup/.test(confirmMail.html) && /Confirm your email/.test(confirmMail.subject),
      "the confirmation link is emailed to that address",
      confirmMail && { to: confirmMail.to, subject: confirmMail.subject },
    );
    check(!confirmMail?.html.includes(PASSWORD) && !confirmMail?.text.includes(PASSWORD), "the email doesn't hold the password");

    const sentBefore = sent.length;
    const accountsBefore = madeAccounts.length;
    const again = await start({ email: address("owner"), ip: "203.0.113.9" });
    const existing = await signupOf(address("owner"), "exists");
    check(again === first, "an address that has an account gets the same answer on the page (it never says who has one)");
    check(madeAccounts.length === accountsBefore && existing?.status === "exists", "no second account is made; the sign-up is kept as 'exists'");
    check(
      sent.length === sentBefore + 1 && sent.at(-1)!.to === address("owner") && /already have/.test(sent.at(-1)!.subject) && /type=recovery/.test(sent.at(-1)!.html),
      "the address gets a note with a link to choose a new password instead",
    );
    const noteAgain = await start({ email: address("owner"), ip: "203.0.113.10" });
    check(noteAgain === "done" && sent.length === sentBefore + 1, "the note goes at most once a day");

    section("Daily limits");
    const limitIp = `192.0.2.${Math.floor(Math.random() * 200) + 1}`;
    for (let index = 1; index < signup.SIGNUP_LIMITS.perIpPerDay; index++) await start({ email: address(`visitor${index}`), website: site(`visitor${index}`), ip: limitIp });
    check((await start({ email: address("visitor-last"), website: site("visitor-last"), ip: limitIp })) === "done", `${signup.SIGNUP_LIMITS.perIpPerDay} sign-ups from one visitor in a day are fine`);
    const tooMany = await start({ email: address("visitor-more"), website: site("visitor-more"), ip: limitIp });
    check(tooMany.startsWith("SignupError 429"), `one more from the same visitor is refused (${tooMany})`);
    check(!madeAccounts.includes(address("visitor-more")), "and makes no account");
    const busy = address("busy");
    for (let index = 0; index < signup.SIGNUP_LIMITS.perEmailPerDay; index++) await tx`insert into signups (email, brand_name, website, status) values (${busy}, 'Busy', 'https://busy.example', 'exists')`;
    check((await start({ email: busy, ip: "203.0.113.77" })).startsWith("SignupError 429"), `${signup.SIGNUP_LIMITS.perEmailPerDay} a day per address, from anywhere`);

    /* ---------- A forgotten password ---------- */
    section("A forgotten password");
    {
      const forgetful = address("forgetful");
      await tx`insert into auth.users (id, aud, role, email) values (${randomUUID()}, 'authenticated', 'authenticated', ${forgetful})`;
      const reset = (email: string, ip?: string) => signup.requestPasswordReset(tx, { email, ip }, { auth, send });
      const before = sent.length;
      const known = await reset(forgetful.toUpperCase(), "203.0.113.120");
      const mail = sent.at(-1);
      check(known === "sent" && sent.length === before + 1 && mail?.to === forgetful && /\/auth\/confirm\?token_hash=[0-9a-f]+&(amp;)?type=recovery/.test(mail.html) && /new password/i.test(mail.subject),
        "an address with an account (in any case) is emailed a link to choose a new password", mail && { to: mail.to, subject: mail.subject });
      const [logged] = await tx`select kind, organization_id from email_log where lower(to_email) = ${forgetful} order by created_at desc limit 1`;
      check(logged?.kind === "password_reset" && logged.organization_id === null, "logged as a password reset, belonging to no brand");
      const unknown = await reset(address("nobody"), "203.0.113.121");
      check(unknown === "no account" && sent.length === before + 1 && !madeAccounts.includes(address("nobody")), "an address with no account: nothing is sent and no account is made (the page answers the same)");
      check((await reset("not-an-address")) === "invalid", "an address that isn't one: nothing is counted");
      for (let index = 1; index < signup.RESET_LIMITS.perEmailPerDay; index++) await reset(forgetful, `203.0.113.${130 + index}`);
      check(sent.length === before + signup.RESET_LIMITS.perEmailPerDay, `${signup.RESET_LIMITS.perEmailPerDay} links a day to one address`);
      check((await reset(forgetful, "203.0.113.140")) === "limited" && sent.length === before + signup.RESET_LIMITS.perEmailPerDay, "one more, from anywhere, is counted and nothing is sent");
      const visitor = `192.0.2.${Math.floor(Math.random() * 50) + 201}`;
      for (let index = 0; index < signup.RESET_LIMITS.perIpPerDay; index++) await reset(address(`guess${index}`), visitor);
      const other = address("forgetful-too");
      await tx`insert into auth.users (id, aud, role, email) values (${randomUUID()}, 'authenticated', 'authenticated', ${other})`;
      const sentNow = sent.length;
      check((await reset(other, visitor)) === "limited" && sent.length === sentNow, `${signup.RESET_LIMITS.perIpPerDay} requests a day from one visitor; the next isn't sent, even for an address with an account`);
      check((await reset(other, "203.0.113.150")) === "sent", "the same address from another visitor still gets its link");
      const [{ hashed }] = await tx`select count(*)::int as hashed from password_resets where ip_hash = ${visitor}`;
      check(hashed === 0, "the visitor's address is kept only as a hash");
    }

    /* ---------- Confirming ---------- */
    section("Confirming the address");
    // Leave only the pending sign-up (as if the "exists" one were from another day).
    await tx`delete from signups where lower(email) = ${address("owner")} and status = 'exists'`;
    const owner = await userOf(address("owner"));
    check((await signup.finishSignup(tx, { id: randomUUID(), email: address("owner") })) === null, "someone with no sign-up: nothing");
    const wrongAddress = await signup.finishSignup(tx, { id: owner.id, email: address("someone-else") });
    check(Boolean(wrongAddress && "refused" in wrongAddress), "the user's sign-up with an address Supabase didn't confirm: refused");
    const finished = await signup.finishSignup(tx, owner);
    if (!finished || "refused" in finished) throw new Error(`Not finished: ${JSON.stringify(finished)}`);
    const [org] = await tx`select o.*, w.plan, w.setup_done_at, w.trial_started_at from organizations o join workspaces w on w.organization_id = o.id where o.id = ${finished.organizationId}`;
    const members = await tx`select user_id, role from organization_members where organization_id = ${finished.organizationId}`;
    check(org.kind === "client" && org.slug === finished.slug && org.name === "Bramble Tea" && org.website === `https://${site("bramble")}`, `the brand is made: /portal/${finished.slug}`);
    check(org.origin === "kit-report", "with where its first account came from");
    check(org.plan === "trial" && !org.setup_done_at && !org.trial_started_at, "its workspace is on the trial plan, not started (nothing runs before setup)");
    check(fs.existsSync(path.join(workspaceDir(org.id), kit.FILES.questions)), "and its folder is a kit workspace");
    check(members.length === 1 && members[0].user_id === owner.id && members[0].role === "client_admin", "the person is its client admin, and the only member");
    const confirmed = await signupOf(address("owner"), "confirmed");
    check(confirmed?.status === "confirmed" && confirmed.organization_id === org.id && confirmed.confirmed_at, "the sign-up is marked confirmed, with its brand");
    const twice = await signup.finishSignup(tx, owner);
    const [{ orgs }] = await tx`select count(*)::int as orgs from organizations where website = ${`https://${site("bramble")}`}`;
    check(JSON.stringify(twice) === JSON.stringify({ ...finished, tookOver: false }) && orgs === 1, "confirming again changes nothing");

    const other = address("colleague");
    await start({ email: other, website: `www.${site("bramble")}/about`, ip: "203.0.113.20" });
    const refused = await signup.finishSignup(tx, await userOf(other));
    const refusedRow = await signupOf(other);
    check(Boolean(refused && "refused" in refused) && refusedRow.status === "refused" && !refusedRow.organization_id, "the same site again (www., another page): no second account; told to ask for an invite");
    check(!(await tx`select 1 from organization_members m join auth.users u on u.id = m.user_id where lower(u.email) = ${other}`).length, "and that person is a member of nothing");

    await start({ email: address("admin"), brand: "Admin", website: site("admin"), ip: "203.0.113.21" });
    const admin = await signup.finishSignup(tx, await userOf(address("admin")));
    check(Boolean(admin && "slug" in admin && admin.slug !== "admin" && admin.slug.startsWith("admin-")), `a brand called Admin doesn't take /portal/admin (${admin && "slug" in admin ? admin.slug : JSON.stringify(admin)})`);

    /* ---------- From a free check's report ---------- */
    section("From a free check's report");
    const prospect = async (name: string, email: string) => {
      const website = `https://${site(name)}`;
      const [made] = await tx`insert into organizations (slug, name, kind, website) values (${`prospect-${name}-${tag}`}, ${`${name} (signup test)`}, 'prospect', ${website}) returning id, kind, website`;
      await ensureWorkspace(tx, made);
      const [lead] = await tx`
        insert into leads (brand_name, website, email, status, draft, organization_id) values (${`${name} Tea`}, ${website}, ${email}, 'sent', ${tx.json(draft(`${name} Tea`) as never)}, ${made.id})
        returning id`;
      const token = randomBytes(24).toString("base64url");
      await tx`insert into report_links (token, organization_id, check_id, expires_at) values (${token}, ${made.id}, 'check-1', now() + interval '30 days')`;
      return { id: made.id as string, leadId: lead.id as string, token, website };
    };
    const lead = await prospect("leafy", address("lead"));
    const prefill = await signup.reportPrefill(tx, lead.token);
    check(prefill?.brand === "leafy Tea" && prefill.website === lead.website && prefill.leadId === lead.leadId, "the report link fills in the form with its brand and site");
    check((await signup.reportPrefill(tx, randomBytes(24).toString("base64url"))) === null && (await signup.reportPrefill(tx, "x")) === null, "a made-up or malformed link fills in nothing");
    await tx`update report_links set expires_at = now() - interval '1 minute' where token = ${lead.token}`;
    check((await signup.reportPrefill(tx, lead.token)) === null, "an expired link fills in nothing");
    await tx`update report_links set expires_at = now() + interval '30 days' where token = ${lead.token}`;

    // Someone else with the link: their own brand; the free check stays as it was.
    const strangerLead = await prospect("fern", address("fern-lead"));
    await start({ email: address("stranger"), brand: "Fern Tea", website: strangerLead.website, report: strangerLead.token, ip: "203.0.113.30" });
    const strangerRow = await signupOf(address("stranger"));
    check(strangerRow.origin === "free-check" && strangerRow.lead_id === strangerLead.leadId, "a sign-up from the link records it came from the free check");
    const stranger = await signup.finishSignup(tx, await userOf(address("stranger")));
    const [fernProspect] = await tx`select o.kind, w.plan from organizations o join workspaces w on w.organization_id = o.id where o.id = ${strangerLead.id}`;
    check(
      Boolean(stranger && "organizationId" in stranger && stranger.organizationId !== strangerLead.id && !stranger.tookOver) && fernProspect.kind === "prospect" && fernProspect.plan === "free_check",
      "another address than the check's: a brand of its own; the free check isn't theirs",
    );

    // The address the check was asked for with: the check's workspace becomes theirs.
    fs.writeFileSync(path.join(workspaceDir(lead.id), "free-check-marker.txt"), "the free check's own files\n");
    await start({ email: address("LEAD"), brand: "Leafy Tea", website: lead.website, report: lead.token, ip: "203.0.113.31" });
    const takeover = await signup.finishSignup(tx, await userOf(address("lead")));
    const [taken] = await tx`select o.kind, o.slug, o.name, o.origin, w.plan from organizations o join workspaces w on w.organization_id = o.id where o.id = ${lead.id}`;
    check(Boolean(takeover && "tookOver" in takeover && takeover.tookOver && takeover.organizationId === lead.id), "the check's own address: its workspace becomes the new brand");
    check(taken.kind === "client" && taken.plan === "trial" && taken.name === "Leafy Tea" && taken.origin === "free-check" && !String(taken.slug).startsWith("prospect-"), `a client on the trial, with a new address (/portal/${taken.slug})`);
    check(fs.existsSync(path.join(workspaceDir(lead.id), "free-check-marker.txt")), "keeping what the free check found");

    /* ---------- Setup ---------- */
    section("Setup");
    const leafyAdmin = (await userOf(address("lead"))).id;
    const drafted = await signup.draftForSignup(tx, lead.id);
    const leafyDir = workspaceDir(lead.id);
    let workspace = kit.loadWorkspace(leafyDir);
    check(drafted.drafted && drafted.costUsd === 0, "drafted from the free check's own draft, at no cost");
    check(
      workspace.questions.length === plans.TRIAL.questions && workspace.questions[0].intent === "pricing" && workspace.profile.summary === "Loose-leaf tea shop" && workspace.profile.audience === "Tea drinkers who buy online",
      `the profile and ${plans.TRIAL.questions} questions (the trial's most)`,
    );
    check(workspace.competitors.length === 6 && !workspace.competitors.some((competitor) => kit.nameKey(competitor.name) === kit.nameKey("Leafy Tea")), "up to 6 competitors, never the brand itself", workspace.competitors.map((c) => c.name));
    check((await signup.draftForSignup(tx, lead.id)).drafted === false, "drafting again leaves the questions alone");

    const screen = await asUser(leafyAdmin, (db) => signup.loadSetupScreen(db, taken.slug));
    check(
      !(screen instanceof Error) && screen !== null && screen.questions.length === plans.TRIAL.questions && !screen.setupDone && screen.trial?.startedAt === null,
      "its admin sees setup, with the drafted questions; not started",
      screen instanceof Error ? screen.message : screen && { setupDone: screen.setupDone, trial: screen.trial },
    );
    const ownerOfBramble = owner.id;
    const viewer = randomUUID();
    await tx`insert into auth.users (id, aud, role, email) values (${viewer}, 'authenticated', 'authenticated', ${address("viewer")})`;
    await tx`insert into organization_members (organization_id, user_id, role) values (${lead.id}, ${viewer}, 'client_viewer')`;
    check((await asUser(ownerOfBramble, (db) => signup.loadSetupScreen(db, taken.slug))) === null, "another brand's admin can't open it");
    check((await asUser(viewer, (db) => signup.loadSetupScreen(db, taken.slug))) === null, "nor can the brand's own viewer");
    const seenSignups = await asUser(leafyAdmin, (db) => db`select count(*)::int as n from signups`);
    check(!(seenSignups instanceof Error) && seenSignups[0].n === 0, "no portal user reads sign-ups, not even their own");
    const wroteSignup = await asUser(leafyAdmin, (db) => db`update signups set status = 'pending' where organization_id = ${lead.id}`);
    check(wroteSignup instanceof Error || (wroteSignup as unknown as { count: number }).count === 0, "nor changes one");

    const tooFew = await outcome(() => signup.saveSetup(tx, lead.id, { summary: "", audience: "", questions: ["Best tea online?", "", "Tea"], competitors: [], answers: { sell: "", prices: "", why: "", never: [] } }));
    check(tooFew.startsWith("refused:"), `fewer than 3 questions: refused (${tooFew})`);
    const tooShort = await outcome(() => signup.saveSetup(tx, lead.id, { summary: "", audience: "", questions: ["Best tea?", "Where can I buy loose-leaf tea online?", "Which tea shop ships fastest in the UK?"], competitors: [], answers: { sell: "", prices: "", why: "", never: [] } }));
    check(tooShort.startsWith("refused:"), `a question that isn't one: refused (${tooShort})`);
    const kept = workspace.questions[0].text;
    await signup.saveSetup(tx, lead.id, {
      summary: "Loose-leaf tea,\n blended in Bristol",
      audience: "Tea drinkers in the UK",
      questions: [kept, "Which UK tea shop has the best Earl Grey?", "which uk tea shop has the best earl grey?", "Is loose-leaf tea cheaper than tea bags?", ""],
      competitors: ["Leafline", "Leafy Tea", "Pekoe Post", "leafline"],
      answers: { sell: "Loose-leaf tea and teapots", prices: "Tins from £6", why: "Blended in Bristol since 2012", never: ["organic"] },
    });
    workspace = kit.loadWorkspace(leafyDir);
    check(workspace.questions.map((question) => question.text).join(" | ") === `${kept} | Which UK tea shop has the best Earl Grey? | Is loose-leaf tea cheaper than tea bags?`, "questions saved, without blanks or repeats", workspace.questions);
    check(workspace.questions[0].intent === "pricing" && workspace.questions[1].source === "setup", "an unchanged question keeps what the kit knew about it");
    check(workspace.competitors.map((competitor) => competitor.name).join(" | ") === "Leafline | Pekoe Post", "competitors saved, never the brand itself", workspace.competitors);
    check(workspace.profile.summary === "Loose-leaf tea, blended in Bristol" && workspace.profile.audience === "Tea drinkers in the UK", "the summary and audience saved, on one line each");
    const problems = workspace.reports.flatMap((report) => report.issues.filter((issue) => issue.level === "problem").map((issue) => `${report.file}: ${issue.message}`));
    check(!problems.length, "the kit reads the workspace without problems", problems);
    const reread = await asUser(leafyAdmin, (db) => signup.loadSetupScreen(db, taken.slug));
    check(
      !(reread instanceof Error) && JSON.stringify(reread?.answers) === JSON.stringify({ sell: "Loose-leaf tea and teapots", prices: "Tins from £6", why: "Blended in Bristol since 2012", never: ["organic"] }),
      "the owner's answers read back as they were given",
      reread instanceof Error ? reread.message : reread?.answers,
    );
    check(!fs.readdirSync(leafyDir).some((name) => name.endsWith(".tmp")), "no temporary files left behind");

    /* ---------- The trial ---------- */
    section("The trial");
    const before = await runWorkspace(tx, lead.id, { holder: "signup test" });
    check(before.outcome === "skipped" && before.detail === "setup isn't finished", `before setup is finished, nothing runs (${before.outcome}: ${before.detail})`);
    const emptyOrg = (await signup.finishSignup(tx, await userOf(address("admin")))) as { organizationId: string };
    check((await outcome(() => signup.startTrial(tx, emptyOrg.organizationId))).startsWith("refused:"), "a workspace with no questions can't start");

    // Getting started: the four steps, each saved when it's left, on that same new brand.
    {
      const id = emptyOrg.organizationId;
      const dir = workspaceDir(id);
      const actor = { userId: (await userOf(address("admin"))).id, byAgency: false };
      const step = (input: import("../signup.ts").WelcomeInput) => outcome(() => signup.saveWelcomeStep(tx, id, input, actor));
      check((await step({ step: 1, summary: " ", audience: "Anyone" })).startsWith("refused:"), "step 1 without what the brand sells: refused");
      check((await step({ step: 2, questions: ["Where can I buy loose-leaf tea online?", "Which UK tea shop is best?"] })).startsWith("refused:"), "step 2 with fewer than 3 questions: refused");
      check((await step({ step: 2, questions: ["Best tea?", "Where can I buy loose-leaf tea online?", "Which UK tea shop ships fastest?"] })).startsWith("refused:"), "step 2 with a question that isn't one: refused");
      // Out of order, as someone going back and forth would: the later answers are kept.
      check((await step({ step: 4, prices: "Tins from £6", why: "Blended in Bristol since 2012", never: ["organic"] })) === "done", "step 4 saves prices, why customers choose it and what never to claim");
      check((await step({ step: 1, summary: "Loose-leaf tea,\n blended in Bristol", audience: "Tea drinkers in the UK" })) === "done", "step 1 saves what it sells and who buys it");
      check((await step({ step: 2, questions: ["Where can I buy loose-leaf tea online?", "Which UK tea shop has the best Earl Grey?", "Is loose-leaf tea cheaper than tea bags?", ""] })) === "done", "step 2 saves the questions");
      check((await step({ step: 3, competitors: ["Leafline", "admin", "Pekoe Post"] })) === "done", "step 3 saves the competitors");
      const saved = kit.loadWorkspace(dir);
      check(saved.profile.summary === "Loose-leaf tea, blended in Bristol" && saved.profile.audience === "Tea drinkers in the UK" && saved.questions.length === 3, "the profile on one line, and 3 questions", { profile: saved.profile, questions: saved.questions.length });
      check(saved.competitors.map((competitor) => competitor.name).join(" | ") === "Leafline | Pekoe Post", "competitors, never the brand itself", saved.competitors.map((competitor) => competitor.name));
      check(saved.profile.name === "Admin", "a workspace drafting never named is named after its brand, so checks know what to look for", saved.profile.name);
      const [{ slug }] = await tx`select slug from organizations where id = ${id}`;
      const screen = await asUser(actor.userId!, (db) => signup.loadSetupScreen(db, slug));
      check(
        !(screen instanceof Error) && JSON.stringify(screen?.answers) === JSON.stringify({ sell: "Loose-leaf tea, blended in Bristol", prices: "Tins from £6", why: "Blended in Bristol since 2012", never: ["organic"] }) && (screen?.facts.sourced ?? 0) >= (screen?.facts.needed ?? 99),
        "step 1's line is the owner's own fact too; step 4's answers weren't lost; enough facts to start",
        screen instanceof Error ? screen.message : screen && { answers: screen.answers, facts: screen.facts },
      );
      const steps = await tx`select detail->>'step' as step from workspace_events where organization_id = ${id} and action = 'welcome' order by id`;
      check(steps.map((row) => row.step).join() === "4,1,2,3", "each step saved is recorded, with who saved it", steps.map((row) => row.step));
      check((await signup.startTrial(tx, id)) === true, "then the trial starts");
    }
    check((await signup.startTrial(tx, lead.id)) === true, "finishing setup starts the trial");
    const [startedRow] = await tx`select setup_done_at, trial_started_at from workspaces where organization_id = ${lead.id}`;
    check(Boolean(startedRow.setup_done_at && startedRow.trial_started_at), "setup is marked done and the trial's start is kept");
    check((await signup.startTrial(tx, lead.id)) === false, "starting again doesn't start another first run");
    const startedAt = new Date(startedRow.trial_started_at);

    const limits = await plans.limitsFor(tx, lead.id, "trial");
    check(limits.questions === plans.TRIAL.questions && limits.assistants.join() === "chatgpt-app,google-ai-overview" && limits.audit === true && limits.caps.perMonthUsd === plans.TRIAL_LIMITS.caps.perMonthUsd, "the trial's limits: ten questions on ChatGPT and Google, the audit, its own cap");
    limits.caps.perRunUsd = 99;
    check(plans.TRIAL_LIMITS.caps.perRunUsd !== 99, "limits handed out are copies (a run can't change the trial's)");
    const settings = plans.hostedSettingsYaml(plans.TRIAL_LIMITS, { trackToday: "friday", auditToday: "friday" });
    check(/audit:[\s\S]*friday/.test(settings), "the first run audits the site that day");

    const state = plans.trialState(leafyDir, startedAt, new Date(startedAt.getTime() + 60_000));
    check(!state.over && state.written === 0 && state.endsAt?.getTime() === startedAt.getTime() + plans.TRIAL.days * 86_400_000, `open: 0 of ${plans.TRIAL.articles} articles, until ${state.endsAt?.toISOString().slice(0, 10)}`);
    const late = new Date(startedAt.getTime() + (plans.TRIAL.days + 1) * 86_400_000);
    check(plans.trialState(leafyDir, startedAt, late).over, `over after ${plans.TRIAL.days} days`);
    const ended = await runWorkspace(tx, lead.id, { now: late, holder: "signup test" });
    check(ended.outcome === "skipped" && /trial is over/.test(ended.detail), `then nothing runs (${ended.outcome}: ${ended.detail})`);

    const piece = (id: string, status: string) => ({
      id, fingerprint: id, kind: "new_page", source: "ai-gap", title: id, targetQuestions: [], format: "guide", reason: "", score: 1, intent: null, page: null,
      evidence: {}, status, date: null, pinned: false, addedAt: startedAt.toISOString(), updatedAt: startedAt.toISOString(), research: null,
    });
    const writePlan = (statuses: string[]) =>
      fs.writeFileSync(
        path.join(leafyDir, "plan.json"),
        JSON.stringify({ format: 1, updatedAt: startedAt.toISOString(), basedOn: { check: null }, pace: { perWeek: 7, days: [] }, facts: [], pieces: statuses.map((status, index) => piece(`p-${index}`, status)) }),
      );
    writePlan(["review", "approved", "planned", "dismissed"]);
    const two = plans.trialState(leafyDir, startedAt, new Date(startedAt.getTime() + 86_400_000));
    check(!two.over && two.written === 2, "two articles written (planned and dismissed ones don't count): still open");
    // The trial's emails: three days before it ends, and when its last article is written; each once.
    const quietNote = await tracking.sendTrialNotes(tx, lead.id, { now: new Date(startedAt.getTime() + 86_400_000), send });
    check(quietNote.note === null && quietNote.sent === 0, "with days to go and articles to write: no email yet");
    const sentBeforeNotes = sent.length;
    const endingAt = new Date(startedAt.getTime() + (plans.TRIAL.days - 2) * 86_400_000);
    const endingNote = await tracking.sendTrialNotes(tx, lead.id, { now: endingAt, send });
    const endingMail = sent.at(-1);
    check(
      endingNote.note === "ending" && endingNote.sent === 1 && endingMail?.to.toLowerCase() === address("lead") && /ends in 3 days/.test(endingMail.subject) && endingMail.html.includes(`/portal/${taken.slug}/settings/billing`),
      "three days before it ends, its admin (not its viewer) is told, with the way to the plans",
      endingMail && { to: endingMail.to, subject: endingMail.subject, note: endingNote },
    );
    check((await tracking.sendTrialNotes(tx, lead.id, { now: endingAt, send })).sent === 0 && sent.length === sentBeforeNotes + 1, "and only once");
    writePlan(["review", "approved", "published", "planned"]);
    const three = plans.trialState(leafyDir, startedAt, new Date(startedAt.getTime() + 86_400_000));
    check(three.over && three.written === 3 && /articles are written/.test(three.why ?? ""), "three written: the trial is over");
    const writtenNote = await tracking.sendTrialNotes(tx, lead.id, { now: new Date(startedAt.getTime() + 86_400_000), send });
    check(writtenNote.note === "written" && writtenNote.sent === 1 && /articles are written/.test(sent.at(-1)!.subject) && sent.length === sentBeforeNotes + 2, "its admin is told the trial's articles are written, with the way to the plans");
    check((await tracking.sendTrialNotes(tx, lead.id, { now: new Date(startedAt.getTime() + 2 * 86_400_000), send })).sent === 0, "once");
    const full = await runWorkspace(tx, lead.id, { now: new Date(startedAt.getTime() + 86_400_000), holder: "signup test" });
    check(full.outcome === "skipped" && /trial is over/.test(full.detail), `and nothing more runs (${full.outcome}: ${full.detail})`);

    const homeFor = await asUser(leafyAdmin, (db) => drafts.loadHomeScreen(db, taken.slug));
    check(!(homeFor instanceof Error) && homeFor?.trial?.setupDone === true && homeFor.trial.state.over && homeFor.trial.state.written === 3, "the home page shows the trial's state (over, its 3 articles written)", homeFor instanceof Error ? homeFor.message : homeFor?.trial);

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

console.log(failures ? `\n${failures} check(s) failed` : "\nSign-up, setup and the trial work as planned, for the right person only. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
