/**
 * The bridge: a kit workspace in, a workspace out, and a
 * hosted account handed over to Managed.
 *
 * - Connect codes: made for a brand's own self-serve account before its
 *   first run, stored only as a hash, one at a time, once, for an hour,
 *   and no more than ten a day.
 * - Receiving: a workspace from `answerkit connect` arrives with its
 *   history; a code that's wrong, used or expired, a bundle too big (sent
 *   or unpacked), with a key in it, with a crafted path, for another
 *   site, or that isn't a workspace changes nothing and leaves the code
 *   usable. The account's starting workspace is kept aside.
 * - The trial counts only the articles it writes; the kit's spending in
 *   the month it arrived doesn't use up the plan's cap.
 * - Export: the same bundle format, which unpacks into the identical
 *   workspace; never with keys; a restore puts it back.
 * - Handover: the workspace's files don't change; the strategist gets the
 *   staff tools; writing carries on as on the plan it came from; a Paddle
 *   plan ends at the close of the period paid for (and nothing changes if
 *   Paddle can't be told). A client's request reaches the staff, once a day.
 *
 * Everything in the database is rolled back; the workspaces are deleted.
 * No AI is used, and nothing reaches Paddle.
 *
 *   npm run test:bridge
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-test-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);

const kit = await import("@answerkit/core");
const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const bridge = await import("../bridge.ts");
const billing = await import("../billing.ts");
const plans = await import("../plans.ts");
const drafts = await import("../drafts.ts");
const signup = await import("../signup.ts");
const portal = await import("../portal-data.ts");
const { paddle } = await import("../paddle.ts");
const { ensureWorkspace, workspaceDir, workspacesRoot } = await import("../workspaces.ts");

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

/** Every file under a folder, with its checksum (the folder's exact state). */
function snapshot(dir: string) {
  const files: Record<string, string> = {};
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      // cache/ holds copies the portal and the kit can rebuild; a bundle leaves it out.
      if (folder === dir && entry.name === "cache") continue;
      if (entry.isDirectory()) walk(full);
      else files[path.relative(dir, full).split(path.sep).join("/")] = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return files;
}
const same = (a: Record<string, string>, b: Record<string, string>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
/** The files that differ, or are only on one side: said when a check on whole folders fails. */
const differing = (a: Record<string, string>, b: Record<string, string>) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((file) => a[file] !== b[file]).map((file) => `${file}${a[file] ? "" : " (only in the second)"}${b[file] ? "" : " (only in the first)"}`);

/** A bundle made by hand, in the kit's format (for ones `pack` would never make). */
function craft(files: { path: string; text: string }[], extra: Record<string, unknown> = {}) {
  const entries = files.map((file) => {
    const data = Buffer.from(file.text);
    return { path: file.path, size: data.length, sha256: createHash("sha256").update(data).digest("hex"), data: data.toString("base64") };
  });
  return gzipSync(JSON.stringify({ format: kit.BUNDLE_FORMAT, version: kit.BUNDLE_VERSION, kit: "test", createdAt: new Date().toISOString(), name: "crafted", files: entries, ...extra }));
}

const NOW = new Date();
const piece = (id: string, status: string) => ({
  id, fingerprint: id, kind: "new_page", source: "ai-gap", title: `Piece ${id}`, targetQuestions: [], format: "guide", reason: "", score: 1, intent: null, page: null,
  evidence: {}, status, date: null, pinned: false, addedAt: NOW.toISOString(), updatedAt: NOW.toISOString(), research: null,
});

/** A workspace as the kit leaves it on a laptop: 14 questions, a check, a plan with drafts, sources, spending this month, and a .env. */
async function kitWorkspace(dir: string, site: string) {
  kit.initWorkspace(dir, { site });
  const workspace = kit.loadWorkspace(dir);
  kit.writeProfile(dir, { ...workspace.profile, name: "Acme Kit", summary: "Bookkeeping for online shops", audience: "Shop owners" });
  kit.writeQuestions(dir, Array.from({ length: 14 }, (_, index) => ({ text: `Which bookkeeping service is best for online shops, case ${index + 1}?`, intent: "recommendation" as never, language: null, source: "kit", paused: index === 13 })));
  kit.writeCompetitors(dir, [{ name: "Ledgerly", aliases: [], domains: ["ledgerly.example"], source: "kit" }]);
  fs.writeFileSync(
    path.join(dir, "plan.json"),
    JSON.stringify({ format: 1, updatedAt: NOW.toISOString(), basedOn: { check: null }, pace: { perWeek: 7, days: [] }, facts: [], pieces: [piece("kit-one", "review"), piece("kit-two", "review"), piece("kit-three", "published"), piece("kit-four", "planned"), piece("kit-five", "planned")] }),
  );
  for (const id of ["kit-one", "kit-two", "kit-three"]) {
    fs.mkdirSync(path.join(dir, "content", id), { recursive: true });
    fs.writeFileSync(path.join(dir, "content", id, "draft.md"), `# Piece ${id}\n\nWritten on the laptop.\n`);
  }
  fs.mkdirSync(path.join(dir, "sources"), { recursive: true });
  fs.writeFileSync(path.join(dir, "sources", "acme-home.md"), "A copy of the home page.\n");
  fs.writeFileSync(path.join(dir, ".env"), `OPENAI_API_KEY=sk-proj-${"x".repeat(40)}\n`);
  // A check three days ago, with what it cost; and writing this month, with the person's own keys.
  const store = new kit.FileCheckStore(dir);
  const at = new Date(NOW.getTime() - 3 * 86_400_000);
  const id = `${at.toISOString().slice(0, 10)}-check`;
  await store.saveCheck({
    format: kit.CHECK_FORMAT, id, label: "Kit check", createdAt: at.toISOString(), finishedAt: at.toISOString(), status: "done", notes: "bridge test", extractModel: "test",
    brands: [{ name: "Acme Kit", aliases: [], domains: [new URL(site).hostname], role: "self" }],
    questions: [{ id: "q-1", text: "Which bookkeeping service is best for online shops, case 1?", intent: "recommendation", language: null }],
    plan: [{ surface: "openai-luna-web", attempts: 1, questions: ["q-1"] }],
  } as never);
  const job = kit.jobKey("openai-luna-web", "q-1", 1);
  await store.addCall(id, { call: "c1", job, stage: "answer", at: at.toISOString(), maxUsd: 0.5 });
  await store.addAnswer(id, {
    call: "c1", job, question: "q-1", surface: "openai-luna-web", attempt: 1, at: at.toISOString(), model: "test", text: "Ledgerly.", citations: [],
    usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 }, searchCalls: 0, costUsd: 0.25, costSource: "estimate", latencyMs: 0,
  } as never);
  kit.appendLog(dir, { command: "write", piece: "kit-one", spentUsd: 0.5 }, NOW);
}

const fakeSend = (sent: string[]) => async (email: { to: string }) => {
  sent.push(email.to);
  return { status: "sent" as const, deliveredTo: email.to, id: "test" };
};

const sql = await connectReady();
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const tag = randomBytes(4).toString("hex");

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
    /** Runs `work` and undoes it (for a statement the database must refuse): its error, or null. */
    const undone = async (work: (db: Sql) => Promise<unknown>) => {
      let failed: Error | null = null;
      await (tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> })
        .savepoint(async (sp) => {
          try {
            await work(sp as Sql);
          } catch (error) {
            failed = error as Error;
          }
          throw new Done();
        })
        .catch((error) => {
          if (!(error instanceof Done)) throw error;
        });
      return failed as Error | null;
    };

    const user = async (name: string) => {
      const id = randomUUID();
      await tx`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${`${name}-${tag}@bridge-test.invalid`})`;
      return id;
    };
    const brand = async (name: string, plan: string) => {
      const [org] = await tx`
        insert into organizations (slug, name, kind, website) values (${`bridge-${name}-${tag}`}, ${`${name} (bridge test)`}, 'client', ${`https://${name}-${tag}.example`})
        returning id, slug, name, kind, website`;
      await ensureWorkspace(tx, org, { plan: plan as never });
      return org as { id: string; slug: string; name: string; website: string };
    };
    const row = async (id: string) => (await tx`select * from workspaces where organization_id = ${id}`)[0];

    const owner = await user("owner");
    await tx`insert into agency_members (user_id, role) values (${owner}, 'owner') on conflict (user_id) do nothing`;
    const strategist = await user("strategist");
    await tx`insert into agency_members (user_id, role) values (${strategist}, 'strategist')`;
    const writer = await user("writer");
    await tx`insert into agency_members (user_id, role) values (${writer}, 'writer')`;
    const adminA = await user("admin-a");
    const viewerA = await user("viewer-a");
    const adminB = await user("admin-b");
    const A = await brand("acme", "trial");
    const B = await brand("bolt", "trial");
    const C = await brand("cove", "starter");
    const E = await brand("echo", "growth");
    const M = await brand("mgd", "managed");
    const F = await brand("fern", "trial");
    await tx`insert into organization_members (organization_id, user_id, role) values
      (${A.id}, ${adminA}, 'client_admin'), (${A.id}, ${viewerA}, 'client_viewer'), (${B.id}, ${adminB}, 'client_admin'), (${E.id}, ${adminB}, 'client_admin')`;
    await tx`update workspaces set setup_done_at = now() where organization_id in (${C.id}, ${E.id})`;
    // A's starting workspace, as sign-up left it (drafted from the site).
    kit.writeQuestions(workspaceDir(A.id), [{ text: "Which bookkeeping service do shops use?", intent: null, language: null, source: "drafted from the website", paused: false }]);
    fs.writeFileSync(path.join(workspaceDir(A.id), "starting-marker.txt"), "the account's starting workspace\n");

    /* ---------- Connect codes ---------- */
    section("Connect codes");
    const first = await bridge.makeConnectCode(tx, A.id, adminA);
    check(/^gak_[A-Za-z0-9_-]{32}$/.test(first.code) && first.command === `npx answerkit connect --code ${first.code} --yes`, "a code, and the command to run with it");
    check(Math.abs(first.expiresAt.getTime() - Date.now() - 3_600_000) < 60_000, "it works for an hour");
    const stored = await tx`select * from kit_connect_codes where organization_id = ${A.id}`;
    check(stored.length === 1 && stored[0].code_hash === createHash("sha256").update(first.code).digest("hex") && !JSON.stringify(stored).includes(first.code), "only its hash is kept");
    const readCodes = await asUser(adminA, (db) => db`select * from kit_connect_codes`);
    check(readCodes instanceof Error && /permission denied/.test(readCodes.message), "nobody reads codes through the portal's database access, not even the brand's admin", readCodes instanceof Error ? readCodes.message : readCodes);
    check((await outcome(() => bridge.makeConnectCode(tx, M.id, owner))).startsWith("refused:"), "a managed brand gets no code (staff bring its workspace in)");
    check((await outcome(() => bridge.makeConnectCode(tx, C.id, owner))).startsWith("refused:"), "nor an account that has started its runs");
    const second = await bridge.makeConnectCode(tx, A.id, adminA);
    check((await bridge.receiveBundle(tx, { code: first.code, body: craft([]) })).status === 401, "a new code stops the older one working");
    for (let index = 0; index < bridge.CONNECT.perDay; index++) await bridge.makeConnectCode(tx, B.id, adminB);
    check((await outcome(() => bridge.makeConnectCode(tx, B.id, adminB))).startsWith("refused:"), `no more than ${bridge.CONNECT.perDay} a day for one brand`);

    /* ---------- Receiving a workspace ---------- */
    section("Receiving a workspace from the kit");
    const kitDir = path.join(temp, "laptop", "acme");
    await kitWorkspace(kitDir, A.website);
    const packed = kit.packWorkspace(kitDir, { kit: "test", withSources: true });
    const before = snapshot(workspaceDir(A.id));
    const unchanged = () => same(before, snapshot(workspaceDir(A.id)));
    const usable = async (code: string) => Boolean((await tx`select 1 from kit_connect_codes where code_hash = ${createHash("sha256").update(code).digest("hex")} and used_at is null and expires_at > now()`)[0]);

    const refusals: [string, Buffer, number, string?][] = [
      ["a body that isn't a bundle", Buffer.from("not gzip at all"), 422],
      ["a bundle over the size limit as sent", Buffer.alloc(bridge.CONNECT.maxBodyBytes + 1), 413],
      ["a bundle that unpacks to more than the limit", gzipSync(Buffer.alloc(bridge.CONNECT.maxUnpackedBytes + 1024)), 413],
      ["a key in a file (sent anyway, by hand)", craft([{ path: kit.FILES.settings, text: "format: 1\n" }, { path: "notes/keys.txt", text: `OPENROUTER_API_KEY=sk-or-v1-${"y".repeat(40)}\n` }]), 422, "notes/keys.txt"],
      ["a crafted path out of the folder", craft([{ path: kit.FILES.settings, text: "format: 1\n" }, { path: "../escape.md", text: "out" }]), 422, "unsafe"],
      ["a key file by name", craft([{ path: kit.FILES.settings, text: "format: 1\n" }, { path: "google/service-account.json", text: "{}" }]), 422, "key files"],
      ["no answerkit.yaml: not a workspace", craft([{ path: "notes.md", text: "hello" }]), 422, "isn't a workspace"],
      ["another site's workspace", craft([{ path: kit.FILES.settings, text: "format: 1\n" }, { path: kit.FILES.profile, text: "name: Other\nsite: https://other-site.example\n" }]), 422, "other-site.example"],
      ["a bundle from a newer kit", craft([], { version: 99 }), 422, "update Answerkit"],
    ];
    for (const [why, body, status, words] of refusals) {
      const answer = await bridge.receiveBundle(tx, { code: second.code, body });
      check(answer.status === status && (!words || answer.body.message.includes(words)) && unchanged() && (await usable(second.code)), `${why}: ${status}, nothing changes, the code still works`, answer);
    }
    check(!fs.existsSync(path.join(workspacesRoot(), ".incoming", "escape.md")) && !fs.existsSync(path.join(workspacesRoot(), "escape.md")), "nothing was written outside the folder");
    check(!fs.readdirSync(path.join(workspacesRoot(), ".incoming")).length, "nothing is left half-unpacked");
    check((await bridge.receiveBundle(tx, { code: `gak_${randomBytes(24).toString("base64url")}`, body: packed.buffer })).status === 401 && unchanged(), "a made-up code: 401, nothing changes");
    check((await bridge.receiveBundle(tx, { code: "not a code", body: packed.buffer })).status === 401, "a malformed one: 401");
    const expired = await bridge.makeConnectCode(tx, A.id, adminA, new Date(Date.now() - 2 * 3_600_000));
    check((await bridge.receiveBundle(tx, { code: expired.code, body: packed.buffer })).status === 401 && unchanged(), "an expired one: 401");

    const code = (await bridge.makeConnectCode(tx, A.id, adminA)).code;
    const taken = await bridge.receiveBundle(tx, { code, body: packed.buffer, kit: "0.10.0" });
    check(taken.status === 200 && taken.body.account?.endsWith(`/portal/${A.slug}/welcome`) === true && /1 check\(s\), 13 question\(s\), 5 piece\(s\)/.test(taken.body.message), "a valid one: taken, with the account's getting started address", taken);
    const laptop = snapshot(kitDir);
    delete laptop[".env"];
    check(same(laptop, snapshot(workspaceDir(A.id))), "the workspace is the kit's, file for file: its history, plan, drafts and sources", differing(laptop, snapshot(workspaceDir(A.id))));
    check(!fs.existsSync(path.join(workspaceDir(A.id), ".env")), "without its .env (keys never leave the laptop)");
    const aside = fs.readdirSync(path.join(workspacesRoot(), ".replaced")).filter((name) => name.startsWith(A.id));
    check(aside.length === 1 && fs.existsSync(path.join(workspacesRoot(), ".replaced", aside[0], "starting-marker.txt")), "the account's starting workspace is kept aside, not deleted");
    const arrived = await row(A.id);
    check(Boolean(arrived.connected_at) && Math.abs(Number(arrived.connected_spend_usd) - 0.75) < 0.0001 && !arrived.setup_done_at, "the arrival and the kit's spending this month ($0.75) are recorded; setup isn't done yet", arrived);
    const [event] = await tx`select * from workspace_events where organization_id = ${A.id} and action = 'kit_connect'`;
    check(event?.actor === adminA && event.by_agency === false && event.piece === null && event.detail.checks === 1 && event.detail.kit === "0.10.0", "the history says who brought it in, and what came", event);
    check((await bridge.receiveBundle(tx, { code, body: packed.buffer })).status === 401, "the same code again: 401 (it works once)");

    const screen = await asUser(adminA, (db) => signup.loadSetupScreen(db, A.slug));
    check(
      !(screen instanceof Error) && screen?.fromKit?.checks === 1 && screen.fromKit.questions === 13 && screen.fromKit.written === 3 && screen.maxQuestions === plans.TRIAL.questions && screen.canConnect,
      "its admin's getting started shows what came (13 questions, 1 check, 3 drafts) and that each trial check asks 10",
      screen instanceof Error ? screen.message : screen && { fromKit: screen.fromKit, max: screen.maxQuestions },
    );
    check((await asUser(viewerA, (db) => signup.loadSetupScreen(db, A.slug))) === null, "a client viewer doesn't get getting started");

    /* ---------- Setup and the trial ---------- */
    section("Setup keeps the kit's questions; the trial counts only its own articles");
    await signup.saveSetup(tx, A.id, { summary: "Bookkeeping", audience: "Shop owners", questions: kit.loadWorkspace(workspaceDir(A.id)).questions.filter((q) => !q.paused).map((q) => q.text), competitors: ["Ledgerly"], answers: { sell: "Bookkeeping for online shops", prices: "From $49 a month", why: "Books closed in two days", never: [] } });
    const saved = kit.loadWorkspace(workspaceDir(A.id)).questions;
    check(saved.length === 14 && saved.filter((q) => q.paused).length === 1 && saved.every((q) => q.intent === "recommendation"), "saving setup keeps all 14 questions (13 asked, 1 paused), with what the kit knew about them", saved.length);
    check((await signup.startTrial(tx, A.id)) === true, "the trial starts on the kit's workspace");
    const started = await row(A.id);
    check(started.trial_written_before === 3, "the 3 drafts it brought are noted", started.trial_written_before);
    const trial = plans.trialState(workspaceDir(A.id), new Date(started.trial_started_at), new Date(), started.trial_written_before);
    check(!trial.over && trial.written === 0, `the trial is open: 0 of ${plans.TRIAL.articles} of its own articles (without the baseline it would be over)`, trial);
    check(plans.trialState(workspaceDir(A.id), new Date(started.trial_started_at)).over, "(the same workspace without the baseline: over)");
    check((await outcome(() => bridge.makeConnectCode(tx, A.id, adminA))).startsWith("refused:"), "once the runs have started, no more codes");
    const late = await bridge.makeConnectCode(tx, F.id, owner);
    await tx`update workspaces set setup_done_at = now() where organization_id = ${F.id}`;
    const tooLate = await bridge.receiveBundle(tx, { code: late.code, body: packed.buffer });
    check(tooLate.status === 409 && (await usable(late.code)), "a code made before the runs started, used after: 409, nothing taken", tooLate);

    const thisMonth = await plans.limitsFor(tx, A.id, "trial", new Date());
    const nextMonth = await plans.limitsFor(tx, A.id, "trial", new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() + 1, 2)));
    check(thisMonth.caps.perMonthUsd === plans.TRIAL_LIMITS.caps.perMonthUsd + 0.75 && nextMonth.caps.perMonthUsd === plans.TRIAL_LIMITS.caps.perMonthUsd, `this month's cap is raised by what the kit spent ($${thisMonth.caps.perMonthUsd}); next month it's the plan's ($${nextMonth.caps.perMonthUsd})`);
    check(thisMonth.caps.perRunUsd === plans.TRIAL_LIMITS.caps.perRunUsd, "a run's cap isn't raised");
    check(plans.hostedSettingsYaml(thisMonth, { trackToday: null }).includes(`per_month_usd: ${thisMonth.caps.perMonthUsd}\n`), "and the kit is given that cap in answerkit.yaml");

    /* ---------- Export ---------- */
    section("Export: the same format, back as it was");
    const actorA = { userId: adminA, byAgency: false };
    const exported = await bridge.exportWorkspace(tx, A.id, actorA);
    check(exported.filename === `${A.slug}-answerkit-${new Date().toISOString().slice(0, 10)}.answerkit.gz`, `named ${exported.filename}`);
    const out = path.join(temp, "unpacked");
    kit.unpackBundle(exported.buffer, out);
    check(same(snapshot(out), snapshot(workspaceDir(A.id))), "unpacked with the kit, it's the workspace, file for file (sources included)", differing(snapshot(out), snapshot(workspaceDir(A.id))));
    check(kit.loadWorkspace(out).questions.length === 14 && (await new kit.FileCheckStore(out).listChecks()).length === 1, "and the kit reads it: its questions and its check");
    const [exportEvent] = await tx`select * from workspace_events where organization_id = ${A.id} and action = 'export'`;
    check(exportEvent?.actor === adminA && exportEvent.piece === null, "the export is in the history");
    fs.writeFileSync(path.join(workspaceDir(B.id), ".env"), "OPENAI_API_KEY=whatever-value-here\n");
    check((await outcome(() => bridge.exportWorkspace(tx, B.id, { userId: adminB, byAgency: false }))).startsWith("refused:"), "a workspace holding a key file isn't exported");
    fs.rmSync(path.join(workspaceDir(B.id), ".env"));
    await tx`insert into workspace_events (organization_id, actor, by_agency, action, piece) select ${B.id}, ${adminB}, false, 'export', null from generate_series(1, ${bridge.EXPORTS_PER_HOUR})`;
    check((await outcome(() => bridge.exportWorkspace(tx, B.id, { userId: adminB, byAgency: false }))).startsWith("refused:"), `no more than ${bridge.EXPORTS_PER_HOUR} downloads an hour`);
    const restored = await bridge.restoreWorkspace(tx, C.id, exported.buffer);
    check(restored.files > 0 && same(snapshot(workspaceDir(C.id)), snapshot(workspaceDir(A.id))), "staff can put an export back (here into an empty workspace)", differing(snapshot(workspaceDir(C.id)), snapshot(workspaceDir(A.id))));
    check((await outcome(() => bridge.restoreWorkspace(tx, C.id, exported.buffer))).includes("--replace"), "not over a workspace with checks, unless asked to replace it");

    /* ---------- Handover ---------- */
    section("Handover to Managed: the workspace doesn't change");
    const files = snapshot(workspaceDir(A.id));
    const manages = async (who: string) => {
      const result = await asUser(who, (db) => portal.brandSettings(db, A.slug));
      return !(result instanceof Error) && Boolean(result?.canManage);
    };
    check(!(await manages(strategist)), "before: the strategist has no staff tools for the brand");
    const none = paddle({ apiKey: null, clientToken: null, webhookSecret: null, environment: "sandbox" });
    check((await outcome(() => bridge.handOver(tx, none, { organizationId: A.id, strategistId: writer, from: "growth", by: owner }))).startsWith("refused:"), "only to a strategist (not a writer)");
    check((await outcome(() => bridge.handOver(tx, none, { organizationId: M.id, strategistId: strategist, from: "growth", by: owner }))).startsWith("refused:"), "a managed brand can't be handed over again");
    const result = await bridge.handOver(tx, none, { organizationId: A.id, strategistId: strategist, from: "growth", by: owner });
    check(same(files, snapshot(workspaceDir(A.id))), "every file in the workspace is as it was");
    const growth = await plans.paidPlanLimits(tx, "growth");
    const handed = await row(A.id);
    check(handed.plan === "managed" && handed.managed_from === "growth" && Boolean(handed.managed_since) && handed.status === "active", "the plan is Managed, writing as on Growth");
    check(await manages(strategist), "the strategist now has the staff tools");
    const [schedule] = await tx`select * from check_schedules where organization_id = ${A.id}`;
    const due = new Date(schedule.next_run_at).getTime() - Date.now();
    check(schedule.cadence === (growth.checks === "daily" ? "weekly" : growth.checks) && schedule.surfaces.join() === growth.assistants.join() && Number(schedule.monthly_budget_usd) === growth.caps.perMonthUsd && due > 3.5 * 86_400_000 && due < 4.5 * 86_400_000,
      "checks follow Growth's, weekly (staff schedules have no daily one): 4 assistants, its monthly cap, the next one a week after the last", { cadence: schedule.cadence, surfaces: schedule.surfaces, budget: schedule.monthly_budget_usd, next: schedule.next_run_at });
    check(result.cadence === "weekly" && result.endsAt === null, "no Paddle plan to end");
    const limits = await plans.limitsFor(tx, A.id, "managed");
    check(limits.perWeek === growth.perWeek && limits.fixes && limits.audit && limits.writerModel === growth.writerModel && limits.questions === growth.questions, "writing, fixes and the audit carry on as on Growth");
    check(limits.caps.perMonthUsd === Math.round((growth.caps.perMonthUsd + 0.75) * 100) / 100 && limits.caps.perRunUsd <= limits.caps.perMonthUsd, "within the schedule's monthly budget (plus this month's kit allowance)", limits.caps);
    const seen = await asUser(adminA, (db) => drafts.screenOrg(db, A.slug));
    check(!(seen instanceof Error) && seen?.org.writes === true && seen.org.managedFrom === "growth" && !seen.org.selfServe, "the client still sees their workspace home (it writes), without Billing", seen instanceof Error ? seen.message : seen?.org);
    const refusal = await drafts.reviseRefusal(tx, A.id, "kit-one");
    check(!/strategist/.test(refusal ?? ""), "and drafts are still revised by the writing model", refusal);
    const [handoverEvent] = await tx`select * from workspace_events where organization_id = ${A.id} and action = 'handover'`;
    check(handoverEvent?.actor === owner && handoverEvent.by_agency && handoverEvent.detail.writesAs === "growth", "the handover is in the history");
    const badRow = await undone((db) => db`update workspaces set managed_from = 'growth' where organization_id = ${B.id}`);
    check(badRow instanceof Error, "the database refuses 'managed from' on a brand that isn't managed");

    section("Handover with a Paddle plan");
    const pid = (prefix: string) => `${prefix}_${Array.from(randomBytes(26), (byte) => "abcdefghijklmnopqrstuvwxyz0123456789"[byte % 36]).join("")}`;
    const subscriptionId = pid("sub");
    const customerId = pid("ctm");
    await tx`insert into billing_subscriptions (organization_id, provider, subscription_id, customer_id, plan, status, current_period_end, provider_updated_at)
      values (${E.id}, 'paddle', ${subscriptionId}, ${customerId}, 'growth', 'active', ${new Date(Date.now() + 20 * 86_400_000)}, ${new Date(Date.now() - 60_000)})`;
    check((await outcome(() => bridge.handOver(tx, none, { organizationId: E.id, strategistId: strategist, from: "growth", by: owner }))).includes("End its plan at Paddle first"), "Paddle can't be told: refused");
    check((await row(E.id)).plan === "growth" && !(await tx`select 1 from agency_assignments where organization_id = ${E.id}`).length, "and nothing changed (it would be billed twice)");
    const periodEnd = new Date(Date.now() + 20 * 86_400_000);
    const cancelled: string[] = [];
    const stub = {
      ...none,
      configured: true,
      async cancelAtPeriodEnd(id: string) {
        cancelled.push(id);
        return { id, customerId, status: "active" as const, priceId: null, organizationId: E.id, periodEnd, cancelAt: periodEnd, updatedAt: new Date() };
      },
    };
    const paid = await bridge.handOver(tx, stub, { organizationId: E.id, strategistId: strategist, from: null, by: owner });
    const [subscription] = await tx`select cancel_at from billing_subscriptions where organization_id = ${E.id}`;
    check(cancelled.join() === subscriptionId && paid.endsAt?.getTime() === periodEnd.getTime() && new Date(subscription.cancel_at).getTime() === periodEnd.getTime(), "its Paddle plan is set to end at the close of the period paid for");
    const eLimits = await plans.limitsFor(tx, E.id, "managed");
    check((await row(E.id)).plan === "managed" && eLimits.perWeek === 0 && eLimits.writerModel === "none", "'checks only': Managed without writing, as managed brands were");

    /* ---------- Asking for it ---------- */
    section("A client asks for Managed");
    const sent: string[] = [];
    const asked = await bridge.requestHandover(tx, B.id, { userId: adminB, byAgency: false }, { send: fakeSend(sent) });
    const owners = (await tx`select u.email from agency_members a join auth.users u on u.id = a.user_id where a.role = 'owner'`).map((r) => r.email as string);
    check(!asked.already && owners.length > 0 && owners.every((address) => sent.includes(address)) && !sent.some((address) => address.includes("strategist-")), "the owner is emailed (staff not on the brand aren't)", sent);
    check(Boolean((await row(B.id)).handover_requested_at), "the request is on the brand");
    const again = await bridge.requestHandover(tx, B.id, { userId: adminB, byAgency: false }, { send: fakeSend(sent) });
    check(again.already && sent.length === owners.length, "asking again the same day sends nothing more");
    const billingScreen = await asUser(adminB, (db) => billing.loadBillingScreen(db, B.slug, none));
    check(!(billingScreen instanceof Error) && billingScreen?.handoverRequestedAt instanceof Date, "Billing shows that they asked");
    check((await outcome(() => bridge.requestHandover(tx, M.id, { userId: owner, byAgency: true }, { send: fakeSend(sent) }))).startsWith("refused:"), "a managed brand can't ask");
    const settings = await asUser(owner, (db) => portal.brandSettings(db, B.slug));
    check(!(settings instanceof Error) && settings?.handover.requestedAt instanceof Date, "the owner sees it on the brand's settings");
    const choices = await bridge.strategistChoices(tx);
    check(choices.some((choice) => choice.id === strategist) && !choices.some((choice) => choice.id === writer || choice.id === owner), "the handover form lists strategists only");

    /* ---------- History ---------- */
    section("History");
    const history = await asUser(adminA, (db) => db`select action, piece from workspace_events where organization_id = ${A.id} and piece is null order by id`);
    check(!(history instanceof Error) && JSON.stringify(history.map((r) => r.action)) === JSON.stringify(["kit_connect", "export", "handover"]), "the brand's admin reads its history: in, out, handed over", history);
    const otherHistory = await asUser(adminB, (db) => db`select 1 from workspace_events where organization_id = ${A.id}`);
    check(!(otherHistory instanceof Error) && otherHistory.length === 0, "another brand's admin reads none of it");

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

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
