/**
 * Checks through a provider's queue: the daily job posts the
 * questions and leaves, and the next day's run collects the answers.
 *
 * - Day one: the questions are posted, nothing is waited for, the brand's
 *   next check stays a week away, and nobody is emailed.
 * - Day two, with no check due: the run goes ahead only to collect; the
 *   check is finished, paid for once, and its summary goes out then.
 * - Day three: nothing left to collect, so nothing runs.
 * - A check due while the last one waits: the run collects that one, then posts
 *   its own; the email is about the check that was finished. A plan checked
 *   daily tracks every day, so each day has its own check.
 *
 * DataForSEO, OpenAI and the email sender are stood in for: no AI is
 * asked and nothing leaves this computer but the database's own calls.
 * Everything in the database is rolled back; the workspaces are deleted.
 *
 *   npm run test:queue
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

for (const name of ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY"]) process.env[name] = "";
// Made up, and set before anything reads this computer's own.
Object.assign(process.env, { OPENAI_API_KEY: "test-key", DATAFORSEO_LOGIN: "test", DATAFORSEO_PASSWORD: "test" });
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "queue-test-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);

/* ---------- The stand-ins ---------- */

const tasks: { id: string; tag: string; keyword: string; ready: boolean; collected: boolean }[] = [];
let live = 0;
const elsewhere: string[] = [];
globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://api.openai.com/")) {
    if (!init.body) return Response.json({ data: [] });
    const asked = JSON.parse(String(init.body)) as { model: string };
    const data = { mentions: [{ name: "Acme Books", tracked: "Acme Books", no_information: false, kind: "software", recommended: true, snippet: "Acme Books", tone: "neutral", points: [] }] };
    return Response.json({ id: "r", model: asked.model, status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(data), annotations: [] }] }], usage: { input_tokens: 400, output_tokens: 60 } });
  }
  if (!url.startsWith("https://api.dataforseo.com/v3/")) {
    elsewhere.push(url);
    return new Response("", { status: 404 });
  }
  const reply = (list: unknown[]) => Response.json({ status_code: 20000, status_message: "Ok.", tasks: list });
  if (url.endsWith("/task_post")) {
    return reply((JSON.parse(String(init.body)) as { tag: string; keyword: string }[]).map((task) => {
      const id = `task-${tasks.length + 1}`;
      tasks.push({ id, tag: task.tag, keyword: task.keyword, ready: false, collected: false });
      return { id, status_code: 20100, status_message: "Task Created.", cost: 0.0012, data: { tag: task.tag }, result: null };
    }));
  }
  if (url.endsWith("/tasks_ready")) return reply([{ status_code: 20000, result: tasks.filter((task) => task.ready && !task.collected).map(({ id, tag }) => ({ id, tag })) }]);
  const task = tasks.find((item) => url.endsWith(`/task_get/advanced/${item.id}`));
  if (task) {
    if (!task.ready) return reply([{ id: task.id, status_code: 40602, status_message: "Task In Queue.", result: null }]);
    task.collected = true;
    return reply([{ id: task.id, status_code: 20000, cost: 0, result: [{ model: "app", location_code: 2840, markdown: `**Acme Books** suits this: ${task.keyword}`, sources: [], items: [] }] }]);
  }
  if (url.includes("/live/")) live++;
  return reply([{ status_code: 40401, status_message: "Not Found.", result: null }]);
}) as typeof fetch;
const settle = () => tasks.forEach((task) => (task.ready = true));

const kit = await import("@answerkit/core");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
type Rendered = import("../lib/email.ts").Rendered;
type Sender = import("../lib/email.ts").Sender;
const { runWorkspace } = await import("../runner.ts");
const { ensureWorkspace } = await import("../workspaces.ts");
const { hostedSettingsYaml, PLANS } = await import("../plans.ts");

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2000).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
class Done extends Error {}

const sent: Rendered[] = [];
const send = (async (email: Rendered) => {
  sent.push(email);
  return { id: `test-${sent.length}` };
}) as unknown as Sender;
const day = (date: number, hour = 7) => new Date(2027, 1, date, hour);
const steps = (run: Awaited<ReturnType<typeof runWorkspace>>) => (run.report?.steps ?? []).filter((step) => step.job === "check").map((step) => `${step.check} ${step.outcome}`).join(", ");

const sql = await connectReady();
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const tag = randomBytes(4).toString("hex");
    const brand = async (name: string, cadence: "weekly" | "monthly", plan: "managed" | "starter") => {
      const [org] = await tx`
        insert into organizations (slug, name, kind, website) values (${`queue-${name}-${tag}`}, ${`${name} (queue test)`}, 'client', ${`https://${name}-${tag}.example`})
        returning id, slug, name, kind, website`;
      const userId = randomUUID();
      const email = `queue-${name}-${tag}@example.com`;
      await tx`insert into auth.users (id, email, aud, role) values (${userId}, ${email}, 'authenticated', 'authenticated')`;
      await tx`insert into organization_members (organization_id, user_id, role) values (${org.id}, ${userId}, 'client_admin')`;
      await tx`insert into workspaces (organization_id, plan, status, setup_done_at) values (${org.id}, ${plan}, 'active', now()) on conflict (organization_id) do update set plan = excluded.plan`;
      if (plan === "managed") {
        await tx`
          insert into check_schedules (organization_id, cadence, surfaces, samples, monthly_budget_usd, next_run_at)
          values (${org.id}, ${cadence}, ${["chatgpt-app"]}, 1, 5, ${day(1, 6)})
          on conflict (organization_id) do update set cadence = excluded.cadence, surfaces = excluded.surfaces, samples = excluded.samples, next_run_at = excluded.next_run_at`;
      }
      const { dir } = await ensureWorkspace(tx, org as never);
      fs.writeFileSync(path.join(dir, "profile.yaml"), `name: Acme Books\nsite: https://${name}-${tag}.example\ndomains: [${name}-${tag}.example]\nlanguages: [en]\n`);
      fs.writeFileSync(path.join(dir, "questions.yaml"), 'questions:\n  - text: "Which bookkeeping tool suits a small shop?"\n  - text: "What does online bookkeeping cost?"\n');
      return { id: org.id as string, dir, email };
    };
    const daily = (id: string, now: Date) => runWorkspace(tx, id, { now, untilMs: Date.now() + 270_000, holder: "queue test", send });
    const nextRun = async (id: string) => new Date((await tx`select next_run_at from check_schedules where organization_id = ${id}`)[0].next_run_at).toISOString().slice(0, 10);

    section("A weekly check, posted one day and collected the next");
    const A = await brand("weekly", "weekly", "managed");
    const store = new kit.FileCheckStore(A.dir);
    const started = Date.now();
    const one = await daily(A.id, day(1));
    check(one.outcome === "ran" && steps(one) === "2027-02-01 stopped", "day one: the check is started, and left with its answers still to come", { outcome: one.outcome, detail: one.detail, steps: one.report?.steps });
    check(tasks.length === 2 && live === 0 && Date.now() - started < 120_000, "both questions posted to the queue, none asked at the live price, nothing waited for", { tasks: tasks.length, live });
    check(sent.length === 0, "nobody is emailed about a check that isn't finished");
    check((await nextRun(A.id)) === "2027-02-08", "the next check stays a week away", await nextRun(A.id));
    settle();
    const two = await daily(A.id, day(2));
    check(two.outcome === "ran" && steps(two) === "2027-02-01 done", "day two, no check due: the run collects what the day before posted", { outcome: two.outcome, detail: two.detail, steps: two.report?.steps });
    const records = await store.records("2027-02-01");
    check(tasks.length === 2 && records.answers.length === 2 && records.calls.filter((call) => call.stage === "answer").length === 2, "one paid call a question, and an answer to each", records.calls);
    check(sent.length === 1 && sent[0].to === A.email && /what AI said/.test(sent[0].subject), "its admin gets the summary then", sent.map((email) => email.subject));
    check((await nextRun(A.id)) === "2027-02-08", "and the next check is still a week from the first day");
    const three = await daily(A.id, day(3));
    check(three.outcome === "skipped", "day three: nothing to collect and nothing due, so nothing runs", { outcome: three.outcome, detail: three.detail });

    section("Daily settings, and a check due while the last one waits");
    const settings = kit.parseSettings(hostedSettingsYaml({ ...PLANS.starter, checks: "daily" }, { trackToday: "monday", daily: true })).value;
    check(settings.schedule.track.length === 7, "its settings say every day, so the day before's check never stands in for today's", settings.schedule.track);
    check(kit.parseSettings(hostedSettingsYaml(PLANS.starter, { trackToday: "monday" })).value.schedule.track.join() === "monday", "a weekly or monthly plan's say the day, as before");
    const B = await brand("daily", "weekly", "managed");
    const again = async (date: number) => {
      await tx`update check_schedules set next_run_at = ${day(date, 6)} where organization_id = ${B.id}`;
      return daily(B.id, day(date));
    };
    sent.length = 0;
    const before = tasks.length;
    await again(10);
    settle();
    const next = await again(17);
    check(steps(next) === "2027-02-10 done, 2027-02-17 stopped", "the earlier answers first, then today's questions", next.report?.steps);
    check(tasks.length === before + 4, "each question posted once a check", tasks.length - before);
    check(sent.length === 1 && JSON.stringify(sent[0]).includes("2027-02-10"), "the email is about the check that was finished, not the one just posted", sent);
    const trend = await kit.loadTrend(new kit.FileCheckStore(B.dir));
    check(trend.map((point) => point.id).join() === "2027-02-10", "and the portal's latest check is that one too", trend.map((point) => point.id));

    section("A month's answers, on a plan");
    // Both of its questions on ChatGPT each day, and room for three answers in the month.
    await tx`update billing_plans set limits = ${tx.json({ assistants: ["chatgpt-app"], answersPerMonth: 3, perWeek: 0, fixes: false })} where key = 'starter'`;
    const D = await brand("month", "weekly", "starter");
    const asked = async (date: number) => {
      const had = tasks.length;
      const run = await daily(D.id, day(date));
      settle();
      return { posted: tasks.length - had, run };
    };
    const firstDay = await asked(20);
    const secondDay = await asked(21);
    const thirdDay = await asked(22);
    check(firstDay.posted === 2 && secondDay.posted === 1, "both questions the first day, one the second: the month's three answers are used", { first: firstDay.posted, second: secondDay.posted, steps: secondDay.run.report?.steps });
    check(thirdDay.posted === 0 && live === 0, "the answer past the plan's number is not asked, at any price", { posted: thirdDay.posted, live, steps: thirdDay.run.report?.steps });
    const newMonth = tasks.length;
    await runWorkspace(tx, D.id, { now: new Date(2027, 2, 2, 7), untilMs: Date.now() + 270_000, holder: "queue test", send });
    check(tasks.length === newMonth + 2, "and a new month asks again", tasks.length - newMonth);

    check(!elsewhere.some((url) => /openai|dataforseo|resend/.test(url)), "no other provider was called", elsewhere);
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

console.log(failures ? `\n${failures} check(s) failed` : "\nWhat one day posts, the next collects, paid for once. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
