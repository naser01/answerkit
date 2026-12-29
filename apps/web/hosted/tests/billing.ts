/**
 * Payments, plans and limits, against a pretend Paddle.
 *
 * The real Paddle client (hosted/paddle.ts) talks to a stand-in for
 * Paddle's API (Billing v1: transactions, subscriptions, prices,
 * adjustments, portal sessions), and notices are signed exactly as Paddle
 * signs them (Paddle-Signature: ts=..;h1=HMAC-SHA256 of "ts:body").
 *
 * - Plans are settings: prices, shown or hidden, Paddle prices that must
 *   match, and limits that replace the defaults only after every value is
 *   checked. A hidden plan leaves the page and can't be bought.
 * - Paying creates the right plan and limits; a made-up, unpaid or other
 *   brand's payment doesn't (the "success page" is never trusted).
 * - A repeated notice changes nothing; an older one never undoes a newer
 *   state; notices with a bad signature, an old time, an unknown price or
 *   another brand's id change nothing; managed brands are never touched.
 * - Changing plan; cancelling (work continues to the period's end, then
 *   pauses and keeps everything); keeping; paying again resumes; a failed
 *   payment pauses; a pause by staff is never lifted by billing.
 * - Refunds end the plan now; a missed notice is caught by the daily sync.
 * - What a plan costs at full use, worked out again from the measured prices
 *   (at least 60% left); its sites, questions, countries, competitors,
 *   articles and improvements, counted across its sites.
 * - Who sees and does what: the brand's client admins and the owner only.
 *
 * Everything in the database is rolled back; the workspaces are deleted.
 * No AI is used, and nothing reaches Paddle.
 *
 *   npm run test:billing
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "billing-test-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);

const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const billing = await import("../billing.ts");
const { paddle, paddleSignature } = await import("../paddle.ts");
const plans = await import("../plans.ts");
const { parseSettings, initWorkspace, saveVersion, writeQuestions } = await import("@answerkit/core");
const drafts = await import("../drafts.ts");
const allowance = await import("../allowance.ts");
const usage = await import("../usage.ts");
const visibility = await import("../visibility.ts");
const { runWorkspace } = await import("../runner.ts");
const { ensureWorkspace, keyFilesIn, workspaceDir } = await import("../workspaces.ts");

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
        error instanceof billing.BillingRefused
          ? `refused: ${error.message}`
          : error instanceof plans.LimitsError
            ? `limits: ${error.message}`
            : error instanceof Error
              ? `${error.constructor.name}: ${error.message}`
              : String(error),
    );

/* ---------- A pretend Paddle ---------- */

const pid = (prefix: string) => `${prefix}_${Array.from(randomBytes(26), (byte) => "abcdefghijklmnopqrstuvwxyz0123456789"[byte % 36]).join("")}`;
const API_KEY = `pdl_sdbx_apikey_${randomBytes(12).toString("hex")}`;
const SECRET = `pdl_ntfset_${randomBytes(16).toString("hex")}`;

type FakeSubscription = {
  id: string;
  status: string;
  customer_id: string;
  items: { status: string; price: { id: string } }[];
  custom_data: Record<string, unknown> | null;
  current_billing_period: { starts_at: string; ends_at: string };
  scheduled_change: { action: string; effective_at: string } | null;
  created_at: string;
  updated_at: string;
};
type FakeTransaction = { id: string; status: string; customer_id: string | null; subscription_id: string | null; items: { price: { id: string } }[]; custom_data: Record<string, unknown> | null };

let clock = Date.now() - 60_000;
const tick = () => new Date((clock += 1000)).toISOString();
const store = {
  prices: new Map<string, { amount: string; currency: string; interval: string; status: string }>(),
  transactions: new Map<string, FakeTransaction>(),
  subscriptions: new Map<string, FakeSubscription>(),
  adjustments: [] as { id: string; transaction_id: string; reason: string }[],
  requests: [] as { method: string; path: string; auth: string | null }[],
};

const fetcher: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  store.requests.push({ method, path: url.pathname + url.search, auth: new Headers(init?.headers).get("authorization") });
  const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status, headers: { "content-type": "application/json" } });
  const fail = (status: number, code: string) => new Response(JSON.stringify({ error: { code, detail: code } }), { status });
  if (url.origin !== "https://sandbox-api.paddle.com") return fail(400, "wrong host");
  if (new Headers(init?.headers).get("authorization") !== `Bearer ${API_KEY}`) return fail(403, "forbidden");
  const parts = url.pathname.split("/").filter(Boolean);
  const sub = parts[0] === "subscriptions" ? store.subscriptions.get(parts[1]) : undefined;

  if (method === "POST" && url.pathname === "/products") return ok({ id: pid("pro") }, 201);
  if (method === "POST" && url.pathname === "/prices") {
    const id = pid("pri");
    store.prices.set(id, { amount: body.unit_price.amount, currency: body.unit_price.currency_code, interval: body.billing_cycle.interval, status: "active" });
    return ok({ id }, 201);
  }
  if (method === "GET" && parts[0] === "prices") {
    const price = store.prices.get(parts[1]);
    return price ? ok({ id: parts[1], unit_price: { amount: price.amount, currency_code: price.currency }, billing_cycle: { interval: price.interval, frequency: 1 }, status: price.status }) : fail(404, "not_found");
  }
  if (method === "POST" && url.pathname === "/transactions") {
    const id = pid("txn");
    store.transactions.set(id, { id, status: "ready", customer_id: null, subscription_id: null, items: body.items.map((item: { price_id: string }) => ({ price: { id: item.price_id } })), custom_data: body.custom_data });
    return ok(store.transactions.get(id), 201);
  }
  if (method === "GET" && url.pathname === "/transactions") {
    const list = [...store.transactions.values()].filter((t) => t.subscription_id === url.searchParams.get("subscription_id") && t.status === url.searchParams.get("status")).reverse();
    return ok(list.slice(0, 1));
  }
  if (method === "GET" && parts[0] === "transactions") return store.transactions.has(parts[1]) ? ok(store.transactions.get(parts[1])) : fail(404, "not_found");
  if (parts[0] === "subscriptions" && !sub) return fail(404, "not_found");
  if (method === "GET" && sub) return ok(sub);
  if (method === "PATCH" && sub) {
    if (body.items) sub.items = [{ status: "active", price: { id: body.items[0].price_id } }];
    if ("scheduled_change" in body && body.scheduled_change === null) sub.scheduled_change = null;
    sub.updated_at = tick();
    return ok(sub);
  }
  if (method === "POST" && sub && parts[2] === "cancel") {
    if (body.effective_from === "immediately") {
      sub.status = "canceled";
      sub.scheduled_change = null;
    } else sub.scheduled_change = { action: "cancel", effective_at: sub.current_billing_period.ends_at };
    sub.updated_at = tick();
    return ok(sub);
  }
  if (method === "POST" && parts[0] === "customers" && parts[2] === "portal-sessions") {
    return ok({ urls: { general: { overview: `https://sandbox-customer-portal.paddle.com/cpl_${randomBytes(8).toString("hex")}?action=overview` } } }, 201);
  }
  if (method === "POST" && url.pathname === "/adjustments") {
    const adjustment = { id: pid("adj"), transaction_id: body.transaction_id, reason: body.reason };
    store.adjustments.push(adjustment);
    return ok({ ...adjustment, status: "pending_approval", action: body.action }, 201);
  }
  return fail(404, "not_found");
};

/** The buyer pays in Paddle's checkout: the transaction completes and Paddle makes the subscription, carrying our custom data. */
function pay(transactionId: string) {
  const transaction = store.transactions.get(transactionId)!;
  const subscription: FakeSubscription = {
    id: pid("sub"),
    status: "active",
    customer_id: pid("ctm"),
    items: [{ status: "active", price: { id: transaction.items[0].price.id } }],
    custom_data: transaction.custom_data,
    current_billing_period: { starts_at: new Date().toISOString(), ends_at: new Date(Date.now() + 30 * 86_400_000).toISOString() },
    scheduled_change: null,
    created_at: tick(),
    updated_at: tick(),
  };
  store.subscriptions.set(subscription.id, subscription);
  Object.assign(transaction, { status: "completed", customer_id: subscription.customer_id, subscription_id: subscription.id });
  return subscription;
}

const provider = paddle({ apiKey: API_KEY, clientToken: "test_clienttoken", webhookSecret: SECRET, environment: "sandbox", fetcher });
const unconfigured = paddle({ apiKey: null, clientToken: null, webhookSecret: null, environment: "sandbox", fetcher });

/** A notice as Paddle sends it: its raw body and signature header. */
function notice(type: string, data: unknown, options: { id?: string; at?: Date; secret?: string } = {}) {
  const raw = JSON.stringify({ event_id: options.id ?? pid("evt"), event_type: type, occurred_at: new Date().toISOString(), notification_id: pid("ntf"), data });
  return { raw, header: paddleSignature(options.secret ?? SECRET, raw, options.at ?? new Date()) };
}

const sql = await connectReady();
try {
  /* ---------- Limits, checked ---------- */
  section("Limits saved in Admin → Plans are checked before use");
  {
    const growth = plans.PLANS.growth;
    const parsed = plans.parseLimits({ questions: 60, caps: { perRunUsd: 9, perMonthUsd: 40 } }, growth);
    check(parsed.questions === 60 && parsed.caps.perMonthUsd === 40 && parsed.assistants.join() === growth.assistants.join() && parsed.writerModel === growth.writerModel, "a saved value replaces the default; the rest stay");
    check(plans.parseLimits(null, growth).questions === growth.questions && plans.parseLimits(null, growth) !== growth, "nothing saved: the defaults (as a copy)");
    for (const [value, why] of [
      [{ questions: 0 }, "no questions"],
      [{ questions: 501 }, "over 500 questions"],
      [{ questions: 2.5 }, "a fraction"],
      [{ assistants: ["chatgpt-app", "made-up-app"] }, "an assistant the kit doesn't have"],
      [{ assistants: [] }, "no assistants"],
      [{ checks: "hourly" }, "a cadence that doesn't exist"],
      [{ citedPages: -1 }, "fewer than no cited pages"],
      [{ citedPages: 201 }, "more cited pages than a check reads (200)"],
      [{ reportDays: 30 }, "a period the report doesn't offer"],
      [{ perWeek: 15 }, "more than two pieces a day"],
      [{ sites: 0 }, "no sites"],
      [{ competitors: 51 }, "over 50 competitors"],
      [{ articlesPerMonth: 201 }, "over 200 articles a month"],
      [{ languages: 2 }, "languages (they're counted with countries now)"],
      [{ caps: { perRunUsd: 50, perMonthUsd: 20 } }, "a run's cap over the month's"],
      [{ caps: { perRunUsd: 1, perMonthUsd: 5000 } }, "a month's cap over $500"],
      [{ writerModel: "gpt-9-giant" }, "the writing model (not a setting)"],
      [{ crawlPages: 49 }, "an audit of fewer than 50 pages"],
      [{ crawlPages: 5001 }, "an audit of more pages than the kit reads (5,000)"],
      [[], "a list instead of named values"],
    ] as const) {
      check((await outcome(() => plans.parseLimits(value, growth))).startsWith("limits:"), `refused: ${why}`);
    }
    check(plans.parseLimits({ crawlPages: 800 }, growth).crawlPages === 800, "the pages the audit reads can be set");

    // The cited pages read per check, the periods the report offers, and a daily pace.
    const tracked = plans.parseLimits({ checks: "daily", citedPages: 0, reportDays: 90 }, growth);
    check(tracked.checks === "daily" && tracked.citedPages === 0 && tracked.reportDays === 90, "a daily pace, no cited pages and a 90-day report can be set");
    const { starter, pro } = plans.PLANS;
    check(starter.citedPages <= growth.citedPages && growth.citedPages <= pro.citedPages && starter.reportDays <= growth.reportDays && growth.reportDays <= pro.reportDays,
      `cited pages and the report's longest period grow with the plan (${starter.citedPages}/${growth.citedPages}/${pro.citedPages} pages, ${starter.reportDays}/${growth.reportDays}/${pro.reportDays} days)`);
    check(plans.FREE_CHECK.citedPages === 0, "a free check reads no cited pages");
  }

  section("What a plan's numbers add up to");
  for (const key of plans.PAID_PLANS) {
    check(plans.PLANS[key].questions * plans.PLANS[key].assistants.length * 31 === plans.PLANS[key].answersPerMonth, `${key}: its ${plans.PLANS[key].answersPerMonth} answers are every question, on every assistant, each day of a 31-day month`);
  }
  check(plans.TRIAL_LIMITS.articlesPerMonth === 3 && plans.TRIAL_LIMITS.improvementsPerMonth === 3, "a trial has 3 articles and 3 page improvements");

  section("The audit: the plan's pages, a week after the last, llms.txt kept in the workspace");
  {
    const { starter, growth, pro } = plans.PLANS;
    check(starter.crawlPages >= 500 && starter.crawlPages <= growth.crawlPages && growth.crawlPages <= pro.crawlPages, `the pages grow with the plan, none below the free kit's 500 (${starter.crawlPages}, ${growth.crawlPages}, ${pro.crawlPages})`);
    for (const key of plans.PAID_PLANS) {
      const settings = parseSettings(plans.hostedSettingsYaml(plans.PLANS[key], { trackToday: null, auditToday: "tuesday" })).value;
      check(
        settings.audit?.pages === plans.PLANS[key].crawlPages && settings.schedule.audit.join() === "tuesday" && settings.llms?.send === "off",
        `${key}: the kit reads up to ${plans.PLANS[key].crawlPages} pages on the day the audit is due, and sends llms.txt nowhere by itself`,
      );
    }
    check(parseSettings(plans.hostedSettingsYaml(plans.PLANS.pro, { trackToday: null })).value.schedule.audit.length === 0, "no audit day unless one is due");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ga-audit-due-"));
    try {
      const now = new Date("2026-12-14T06:00:00Z");
      check(plans.auditDue(dir, now), "no audit yet: due");
      fs.mkdirSync(path.join(dir, "audit"));
      fs.writeFileSync(path.join(dir, "audit", "2026-12-10.json"), JSON.stringify({ startedAt: "2026-12-10T05:00:00Z" }));
      check(!plans.auditDue(dir, now), "four days after the last: not due");
      check(plans.auditDue(dir, new Date("2026-12-17T05:00:00Z")), "a week after the last (a day missed included): due");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const tag = randomBytes(4).toString("hex");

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

    const user = async (name: string) => {
      const id = randomUUID();
      await tx`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${`${name}-${tag}@billing-test.invalid`})`;
      return id;
    };
    const brand = async (name: string, plan: string, kind = "client") => {
      const [org] = await tx`
        insert into organizations (slug, name, kind, website) values (${`billing-${name}-${tag}`}, ${`${name} (billing test)`}, ${kind}, ${`https://${name}-${tag}.example`})
        returning id, slug, name, kind, website`;
      await ensureWorkspace(tx, org, { plan: plan as never });
      return org as { id: string; slug: string; name: string };
    };
    const workspace = async (id: string) => (await tx`select plan, status, paused_by, updated_at from workspaces where organization_id = ${id}`)[0];
    const subscriptionRow = async (id: string) => (await tx`select * from billing_subscriptions where organization_id = ${id}`)[0];
    const deliver = async (raw: string, header: string | null) => {
      const event = provider.verifyWebhook(raw, header);
      if (!event) return { status: 401 as const };
      return { status: 200 as const, ...(await billing.handleEvent(tx, provider, event)) };
    };
    const subscriptionNotice = (type: string, id: string, options: { id?: string } = {}) => notice(type, store.subscriptions.get(id), options);

    const owner = await user("owner");
    await tx`insert into agency_members (user_id, role) values (${owner}, 'owner') on conflict (user_id) do nothing`;
    const strategist = await user("strategist");
    await tx`insert into agency_members (user_id, role) values (${strategist}, 'strategist')`;
    const adminA = await user("admin-a");
    const viewerA = await user("viewer-a");
    const adminB = await user("admin-b");
    const A = await brand("acme", "trial");
    const B = await brand("bolt", "trial");
    const C = await brand("cove", "starter");
    const managed = await brand("mgd", "managed");
    const prospect = await brand("pros", "free_check", "prospect");
    await tx`insert into organization_members (organization_id, user_id, role) values
      (${A.id}, ${adminA}, 'client_admin'), (${A.id}, ${viewerA}, 'client_viewer'), (${B.id}, ${adminB}, 'client_admin'), (${C.id}, ${adminB}, 'client_admin')`;
    await tx`update workspaces set trial_started_at = now(), setup_done_at = now() where organization_id = ${B.id}`;
    await tx`update workspaces set trial_started_at = now() where organization_id = ${A.id}`;
    // A plan.json in A's workspace, to show cancelling keeps it.
    fs.writeFileSync(path.join(workspaceDir(A.id), "plan.json"), JSON.stringify({ format: 1, updatedAt: new Date().toISOString(), basedOn: { check: null }, pace: { perWeek: 7, days: [] }, facts: [], pieces: [] }));

    // This suite is a server that sells plans (its provider is a stand-in; these reach nothing).
    process.env.PADDLE_API_KEY = process.env.PADDLE_CLIENT_TOKEN = "stand-in";

    /* ---------- Plans as settings ---------- */
    section("Starter, Growth and Pro are settings");
    const listed = await billing.listPlans(tx);
    check(
      listed.map((plan) => `${plan.key} ${plan.priceCents} ${plan.shown}`).join(", ") === "starter 3900 true, growth 9900 true, pro 24900 true",
      "three plans, at $39, $99 and $249, all shown",
      listed.map((plan) => ({ key: plan.key, price: plan.priceCents, shown: plan.shown })),
    );
    check(listed.every((plan) => JSON.stringify(plan.limits) === JSON.stringify(plans.PLANS[plan.key])), "with the limits in plans.ts until changed");
    /** The limits as Admin → Plans' form sends them (the writing model, audit and days aren't settings). */
    const editable = ({ questions, assistants, answersPerQuestion, checks, perWeek, fixes, sites, places, competitors, answersPerMonth, articlesPerMonth, improvementsPerMonth, caps }: import("../plans.ts").Limits) => ({ questions, assistants, answersPerQuestion, checks, perWeek, fixes, sites, places, competitors, answersPerMonth, articlesPerMonth, improvementsPerMonth, caps });
    const input = (key: string, change: Partial<import("../billing.ts").PlanSettingInput> = {}) => {
      const plan = listed.find((item) => item.key === key)!;
      return {
        key,
        name: plan.name,
        summary: plan.summary,
        priceCents: plan.priceCents,
        regularPriceCents: plan.regularPriceCents,
        shown: plan.shown,
        position: plan.position,
        providerPriceId: plan.providerPriceId,
        limits: editable(plan.limits),
        ...change,
      };
    };
    const priceOf: Record<string, string> = {};
    for (const plan of listed) priceOf[plan.key] = await provider.createPrice({ name: plan.name, description: plan.summary, amountCents: plan.priceCents, currency: plan.currency });
    const wrongPrice = await provider.createPrice({ name: "Growth", description: "", amountCents: 6900, currency: "USD" });
    check(
      (await outcome(() => billing.savePlanSetting(tx, unconfigured, input("growth", { providerPriceId: priceOf.growth }), owner))).includes("Set up Paddle"),
      "a Paddle price can't be set before Paddle is set up on the server",
    );
    check(
      /That Paddle price is 69.00 USD a month; the plan says 99.00 USD/.test(await outcome(() => billing.savePlanSetting(tx, provider, input("growth", { providerPriceId: wrongPrice }), owner))),
      "a Paddle price for another amount is refused (the page never shows one price while Paddle charges another)",
    );
    check((await outcome(() => billing.savePlanSetting(tx, provider, input("growth", { regularPriceCents: 5000 }), owner))).includes("more than the price"), "a 'regular' price below the price is refused");
    check((await outcome(() => billing.savePlanSetting(tx, provider, input("growth", { limits: { ...editable(plans.PLANS.growth), questions: 9999 } }), owner))).includes("questions must be"), "limits out of range are refused on save");
    for (const key of ["starter", "growth", "pro"]) {
      await billing.savePlanSetting(tx, provider, input(key, { providerPriceId: priceOf[key], ...(key === "growth" ? { limits: { ...editable(plans.PLANS.growth), questions: 60 } } : {}) }), owner);
    }
    check(
      (await outcome(() => billing.savePlanSetting(tx, provider, input("starter", { providerPriceId: priceOf.growth }), owner))).includes("already growth's"),
      "one Paddle price can't belong to two plans",
    );
    const saved = await billing.listPlans(tx);
    const growth = saved.find((plan) => plan.key === "growth")!;
    check(saved.every((plan) => plan.providerPriceId === priceOf[plan.key]), "each plan has its own Paddle price, checked with Paddle");
    check(JSON.stringify(growth.overrides) === JSON.stringify({ questions: 60 }) && growth.limits.questions === 60, "only the changed limit is stored (questions: 60)", growth.overrides);
    const growthLimits = await plans.limitsFor(tx, B.id, "growth");
    check(growthLimits.questions === 60 && growthLimits.caps.perMonthUsd === plans.PLANS.growth.caps.perMonthUsd, "and the server's limits for Growth follow it (what each run is given)");
    check(new RegExp(`per_month_usd: ${plans.PLANS.growth.caps.perMonthUsd}[\\s\\S]*answers_per_month: 6200`).test(plans.hostedSettingsYaml(growthLimits, { trackToday: null })), "the kit's settings are written from those limits (its caps a second guard)");
    await tx`update billing_plans set limits = '{"questions": 9999}'::jsonb where key = 'starter'`;
    const quiet = console.error;
    console.error = () => {};
    const fallback = await plans.limitsFor(tx, C.id, "starter");
    console.error = quiet;
    check(fallback.questions === plans.PLANS.starter.questions, "limits saved some other way that can't be used: the defaults apply, never the odd value");
    await tx`update billing_plans set limits = null where key = 'starter'`;

    section("A server that sells no plans has limits, and nothing about paying");
    {
      const { sellsPlans } = await import("../selling.ts");
      const { checkCompetitorRoom, checkPlaces } = await import("../allowance.ts");
      const paddle = { key: process.env.PADDLE_API_KEY, token: process.env.PADDLE_CLIENT_TOKEN };
      const refusals = async () => [
        await outcome(async () => checkCompetitorRoom(plans.PLANS.starter, 3)),
        await outcome(async () => checkPlaces(plans.PLANS.starter, [], { country: "DE", language: null })),
      ];
      process.env.PADDLE_API_KEY = process.env.PADDLE_CLIENT_TOKEN = "stand-in";
      const sold = await refusals();
      check(sellsPlans() && sold.every((line) => /plan/i.test(line) || /Growth or Pro/.test(line)), "with Paddle set up it sells plans, and a refusal names a bigger one", sold);
      delete process.env.PADDLE_CLIENT_TOKEN;
      const half = sellsPlans();
      delete process.env.PADDLE_API_KEY;
      const { instance } = await import("../../instance.config.ts");
      check(sellsPlans() === instance.signUps && half === instance.signUps, "without it, or with half of it, only open sign-ups make it a shop");
      if (!sellsPlans()) {
        const limited = await refusals();
        check(limited.every((line) => /[Ll]imit/.test(line) && /ask whoever runs this server/i.test(line) && !/plan|Growth|Pro\b/.test(line)), "then a refusal speaks of limits and names no plan", limited);
      }
      const before = (await billing.listPlans(tx)).find((plan) => plan.key === "pro")!;
      const after = await billing.saveLimits(tx, "pro", { ...editable(before.limits), questions: 77 }, owner);
      const kept = ({ name, summary, priceCents, regularPriceCents, shown, position, providerPriceId }: typeof before) => JSON.stringify([name, summary, priceCents, regularPriceCents, shown, position, providerPriceId]);
      check(after.limits.questions === 77 && kept(after) === kept(before), "saving limits changes the limits alone: the price, its Paddle price and the rest stay", after);
      check((await outcome(() => billing.saveLimits(tx, "pro", { ...editable(before.limits), questions: 9999 }, owner))).includes("questions must be"), "limits out of range are refused there too");
      check((await outcome(() => billing.saveLimits(tx, "managed", editable(before.limits), owner))).includes("isn't one of"), "and so is a set that doesn't exist");
      await billing.saveLimits(tx, "pro", editable(before.limits), owner);
      if (paddle.key) process.env.PADDLE_API_KEY = paddle.key;
      if (paddle.token) process.env.PADDLE_CLIENT_TOKEN = paddle.token;
    }

    section("Hiding a plan takes it off the page, with no code change");
    await billing.savePlanSetting(tx, provider, input("pro", { providerPriceId: priceOf.pro, shown: false }), owner);
    const pageForA = await asUser(adminA, (db) => billing.loadBillingScreen(db, A.slug, provider));
    check(!(pageForA instanceof Error) && pageForA?.plans.map((plan) => plan.key).join() === "starter,growth", "the billing page offers Starter and Growth (Pro is hidden)", pageForA instanceof Error ? pageForA.message : pageForA?.plans.map((plan) => plan.key));
    check(!(pageForA instanceof Error) && pageForA?.plans.find((plan) => plan.key === "growth")?.limits.questions === 60, "and shows each plan's limits as they are set");
    check((await billing.offeredPlans(tx)).every((plan) => plan.key !== "pro"), "every list of offered plans leaves it out");
    check((await outcome(() => billing.startCheckout(tx, provider, { organizationId: B.id, userId: adminB, plan: "pro" }))) === "refused: That plan isn't offered.", "and a hidden plan can't be bought by asking for it directly");

    /* ---------- Paying ---------- */
    section("Paying creates the right plan and limits");
    check((await outcome(() => billing.startCheckout(tx, unconfigured, { organizationId: B.id, userId: adminB, plan: "growth" }))).includes("Payments aren't open"), "without Paddle set up, no checkout is made");
    check((await outcome(() => billing.startCheckout(tx, provider, { organizationId: A.id, userId: adminA, plan: "growth" }))) === "refused: Finish setup first, then choose a plan.", "a trial that hasn't finished setup is asked to finish it first");
    check((await outcome(() => billing.startCheckout(tx, provider, { organizationId: managed.id, userId: owner, plan: "growth" }))).includes("managed"), "a managed brand isn't put on a self-serve plan");
    check((await outcome(() => billing.startCheckout(tx, provider, { organizationId: B.id, userId: adminB, plan: "platinum" }))) === "refused: That isn't one of the plans.", "a plan that doesn't exist is refused");
    const checkoutB = await billing.startCheckout(tx, provider, { organizationId: B.id, userId: adminB, plan: "growth" });
    const txnB = store.transactions.get(checkoutB.transactionId)!;
    check(
      txnB.custom_data?.organization_id === B.id && txnB.custom_data?.checkout === checkoutB.checkoutId && txnB.items[0].price.id === priceOf.growth,
      "the server makes the checkout at Paddle: Growth's price, carrying the brand and checkout ids",
    );
    check(store.requests.every((request) => request.auth === `Bearer ${API_KEY}`), "with the server's API key (never sent to the browser)");
    const [row] = await tx`select organization_id, user_id, plan, transaction_id, completed_at from billing_checkouts where id = ${checkoutB.checkoutId}`;
    check(row.organization_id === B.id && row.user_id === adminB && row.plan === "growth" && row.transaction_id === checkoutB.transactionId && !row.completed_at, "and keeps who started it, for which brand and plan");

    section("A forged success page doesn't");
    check((await billing.confirmCheckout(tx, provider, { organizationId: B.id, transactionId: checkoutB.transactionId })).state === "waiting", "'paid' before Paddle says so: nothing changes (waiting)");
    check((await workspace(B.id)).plan === "trial" && !(await subscriptionRow(B.id)), "still on the trial, no subscription");
    check((await outcome(() => billing.confirmCheckout(tx, provider, { organizationId: A.id, transactionId: checkoutB.transactionId }))).includes("isn't a payment of ours for this brand"), "another brand's payment can't be claimed");
    check((await outcome(() => billing.confirmCheckout(tx, provider, { organizationId: B.id, transactionId: pid("txn") }))).includes("isn't a payment of ours"), "a made-up payment id is refused");
    check((await outcome(() => billing.confirmCheckout(tx, provider, { organizationId: B.id, transactionId: "txn_<script>" }))).includes("isn't a payment of ours"), "so is something that isn't an id");
    const sideTxn = pid("txn");
    store.transactions.set(sideTxn, { id: sideTxn, status: "ready", customer_id: null, subscription_id: null, items: [{ price: { id: priceOf.pro } }], custom_data: { organization_id: B.id } });
    pay(sideTxn);
    check((await outcome(() => billing.confirmCheckout(tx, provider, { organizationId: B.id, transactionId: sideTxn }))).includes("isn't a payment of ours"), "a payment made at Paddle but not started here isn't taken on its word");

    const subB = pay(checkoutB.transactionId);
    const confirmed = await billing.confirmCheckout(tx, provider, { organizationId: B.id, transactionId: checkoutB.transactionId });
    check(confirmed.state === "done", `once Paddle has it paid, the server confirms it with Paddle (${confirmed.state === "done" ? confirmed.outcome : "waiting"})`);
    const afterB = await workspace(B.id);
    const subRowB = await subscriptionRow(B.id);
    check(afterB.plan === "growth" && afterB.status === "active", "the brand is on Growth, running");
    check(subRowB?.subscription_id === subB.id && subRowB.plan === "growth" && subRowB.status === "active" && subRowB.customer_id === subB.customer_id, "with its Paddle subscription kept");
    check((await plans.limitsFor(tx, B.id, afterB.plan)).questions === 60, "and Growth's limits, as set (60 questions)");
    check(Boolean((await tx`select completed_at from billing_checkouts where id = ${checkoutB.checkoutId}`)[0].completed_at), "the checkout is marked paid");
    check((await outcome(() => billing.startCheckout(tx, provider, { organizationId: B.id, userId: adminB, plan: "starter" }))).includes("already has a plan"), "a brand with a plan isn't sold a second one (it changes plan instead)");

    section("Paddle's notices");
    const created = subscriptionNotice("subscription.created", subB.id);
    const first = await deliver(created.raw, created.header);
    check(first.status === 200 && !("duplicate" in first && first.duplicate), `a signed notice is applied (${"outcome" in first ? first.outcome : ""})`);
    const before = await workspace(B.id);
    const eventsBefore = (await tx`select count(*)::int as n from billing_events`)[0].n;
    const repeat = await deliver(created.raw, created.header);
    check(repeat.status === 200 && "duplicate" in repeat && repeat.duplicate, "the same notice again (Paddle retries): answered, as a repeat");
    check(
      (await tx`select count(*)::int as n from billing_events`)[0].n === eventsBefore && String((await workspace(B.id)).updated_at) === String(before.updated_at),
      "and it changes nothing: no second record, the workspace untouched",
    );
    const [stored] = await tx`select event_type, outcome, organization_id from billing_events where event_id = ${JSON.parse(created.raw).event_id}`;
    check(stored.event_type === "subscription.created" && stored.organization_id === B.id && stored.outcome.startsWith("applied"), "each notice is kept once, with what was done with it");

    const tampered = created.raw.replace('"active"', '"canceled"');
    check((await deliver(tampered, created.header)).status === 401, "a notice changed after signing is refused (401)");
    const forged = subscriptionNotice("subscription.canceled", subB.id);
    check((await deliver(forged.raw, paddleSignature("not-the-secret", forged.raw))).status === 401, "one signed with another secret is refused");
    const stale = notice("subscription.updated", store.subscriptions.get(subB.id), { at: new Date(Date.now() - 10 * 60_000) });
    check((await deliver(stale.raw, stale.header)).status === 401, "one signed ten minutes ago (a replay) is refused");
    check((await deliver(created.raw, null)).status === 401, "one without a signature is refused");
    check(unconfigured.verifyWebhook(created.raw, created.header) === null, "and with no secret set on the server, nothing is accepted");
    check((await workspace(B.id)).plan === "growth" && (await workspace(B.id)).status === "active", "none of those changed anything");

    const older = notice("subscription.updated", { ...store.subscriptions.get(subB.id), status: "past_due", updated_at: new Date(clock - 3_600_000).toISOString() });
    const olderResult = await deliver(older.raw, older.header);
    check("outcome" in olderResult && /older/.test(olderResult.outcome) && (await workspace(B.id)).status === "active", "an older notice arriving late never undoes a newer state");
    const unknownPrice = notice("subscription.updated", { ...store.subscriptions.get(subB.id), items: [{ status: "active", price: { id: pid("pri") } }], updated_at: tick() });
    const unknownResult = await deliver(unknownPrice.raw, unknownPrice.header);
    check("outcome" in unknownResult && /isn't a plan's; kept growth/.test(unknownResult.outcome) && (await workspace(B.id)).plan === "growth", "a subscription we have, moved by hand to a price that isn't a plan's, keeps its plan (and says so)");
    const strayTxn = pid("txn");
    store.transactions.set(strayTxn, { id: strayTxn, status: "ready", customer_id: null, subscription_id: null, items: [{ price: { id: pid("pri") } }], custom_data: { organization_id: C.id } });
    const straySub = pay(strayTxn);
    const stray = subscriptionNotice("subscription.created", straySub.id);
    const strayResult = await deliver(stray.raw, stray.header);
    check("outcome" in strayResult && /isn't one of the plans/.test(strayResult.outcome) && !(await subscriptionRow(C.id)), "a new subscription on a price that isn't a plan's is ignored");
    const otherBrand = notice("subscription.updated", { ...store.subscriptions.get(subB.id), custom_data: { organization_id: A.id }, updated_at: tick() });
    const otherResult = await deliver(otherBrand.raw, otherBrand.header);
    check("outcome" in otherResult && /another brand/.test(otherResult.outcome) && (await workspace(A.id)).plan === "trial", "a subscription that names another brand than its own changes neither");

    for (const [target, why] of [
      [managed, "a managed brand (invoiced outside Paddle)"],
      [prospect, "a free check's prospect"],
    ] as const) {
      const txnId = pid("txn");
      store.transactions.set(txnId, { id: txnId, status: "ready", customer_id: null, subscription_id: null, items: [{ price: { id: priceOf.starter } }], custom_data: { organization_id: target.id } });
      const sub = pay(txnId);
      const before = await workspace(target.id);
      const sent = subscriptionNotice("subscription.created", sub.id);
      const result = await deliver(sent.raw, sent.header);
      const after = await workspace(target.id);
      check("outcome" in result && result.outcome.startsWith("ignored") && after.plan === before.plan && !(await subscriptionRow(target.id)), `a paid subscription for ${why} changes nothing`);
    }

    section("A notice alone (no return to the page) is enough");
    await tx`update workspaces set setup_done_at = now() where organization_id = ${A.id}`;
    const checkoutA = await billing.startCheckout(tx, provider, { organizationId: A.id, userId: adminA, plan: "starter" });
    const subA = pay(checkoutA.transactionId);
    const paidNotice = notice("transaction.completed", store.transactions.get(checkoutA.transactionId));
    const paid = await deliver(paidNotice.raw, paidNotice.header);
    check("outcome" in paid && paid.outcome.startsWith("applied") && (await workspace(A.id)).plan === "starter", `transaction.completed: the server asks Paddle for the subscription and applies it (${"outcome" in paid ? paid.outcome : ""})`);
    check(Boolean((await tx`select completed_at from billing_checkouts where id = ${checkoutA.checkoutId}`)[0].completed_at), "and marks the checkout paid");
    check((await billing.confirmCheckout(tx, provider, { organizationId: A.id, transactionId: checkoutA.transactionId })).state === "done" && (await workspace(A.id)).plan === "starter", "the page confirming afterwards changes nothing more");
    const second = pid("txn");
    store.transactions.set(second, { id: second, status: "ready", customer_id: null, subscription_id: null, items: [{ price: { id: priceOf.growth } }], custom_data: { organization_id: A.id } });
    const secondSub = pay(second);
    const secondNotice = subscriptionNotice("subscription.created", secondSub.id);
    const secondResult = await deliver(secondNotice.raw, secondNotice.header);
    check("outcome" in secondResult && /already has subscription/.test(secondResult.outcome) && (await subscriptionRow(A.id)).subscription_id === subA.id, "a second subscription for a brand that has one is ignored (and kept in the notices for the owner)");

    /* ---------- Changing, cancelling ---------- */
    section("Changing plan");
    check((await outcome(() => billing.changePlan(tx, provider, { organizationId: A.id, userId: adminA, plan: "pro" }))) === "refused: That plan isn't offered.", "not to a hidden plan");
    check((await outcome(() => billing.changePlan(tx, provider, { organizationId: A.id, userId: adminA, plan: "starter" }))) === "refused: That's your plan already.", "not to the plan it's on");
    const changed = await billing.changePlan(tx, provider, { organizationId: A.id, userId: adminA, plan: "growth" });
    check(changed.applied && (await workspace(A.id)).plan === "growth" && store.subscriptions.get(subA.id)!.items[0].price.id === priceOf.growth, "to Growth: Paddle's subscription and the brand's plan both change");
    check((await plans.limitsFor(tx, A.id, "growth")).questions === 60, "with Growth's limits");
    check((await billing.billingPortal(tx, provider, A.id)).startsWith("https://sandbox-customer-portal.paddle.com/"), "Card and invoices opens Paddle's own page for the brand");

    section("Settings → Billing: this period's work, the renewal date, the plan marked");
    {
      const screenA = await asUser(adminA, (db) => billing.loadBillingScreen(db, A.slug, provider));
      const ends = new Date(store.subscriptions.get(subA.id)!.current_billing_period.ends_at);
      const monthBefore = new Date(ends);
      monthBefore.setUTCMonth(monthBefore.getUTCMonth() - 1);
      check(
        !(screenA instanceof Error) && screenA?.plan === "growth" && screenA.subscription?.plan === "growth" && screenA.subscription.status === "active" && screenA.subscription.periodEnd?.getTime() === ends.getTime(),
        "the brand's plan is Growth, held, renewing when Paddle's period ends",
        screenA instanceof Error ? screenA.message : screenA && { plan: screenA.plan, subscription: screenA.subscription },
      );
      const growthLimits = await plans.limitsFor(tx, A.id, "growth");
      check(
        !(screenA instanceof Error) && screenA?.usage?.since.getTime() === monthBefore.getTime() && screenA.usage.questionLimit === 60 && screenA.usage.articlesOf === 30 && screenA.usage.pageLimit === (growthLimits.audit ? growthLimits.crawlPages : null),
        "this period starts a month before it renews, and is measured against Growth's numbers",
        screenA instanceof Error ? screenA.message : screenA?.usage,
      );
      check(!(screenA instanceof Error) && screenA?.recommended === "growth" && screenA.plans.some((plan) => plan.key === screenA.recommended), "Growth is shown as the plan most brands choose, and it's one offered");

      // Articles count from their first version: one written before the period, one in it, one only planned.
      const dir = fs.mkdtempSync(path.join(temp, "usage-"));
      initWorkspace(dir, { site: "https://usage.example" });
      writeQuestions(dir, Array.from({ length: 70 }, (_, index) => ({ text: `Which usage example question is number ${index + 1}?`, intent: null, language: null, source: "test", paused: false })));
      const at = (days: number) => new Date(monthBefore.getTime() + days * 86_400_000);
      const piece = (id: string, status: string) => ({
        id, fingerprint: id, kind: "new_page", source: "ai-gap", title: id, targetQuestions: [], format: "guide", reason: "", score: 1, intent: null, page: null,
        evidence: {}, status, date: null, pinned: false, addedAt: at(-40).toISOString(), updatedAt: at(-40).toISOString(), research: null,
      });
      fs.writeFileSync(
        path.join(dir, "plan.json"),
        JSON.stringify({ format: 1, updatedAt: at(0).toISOString(), basedOn: { check: null }, pace: { perWeek: 2, days: [] }, facts: [], pieces: [piece("before", "published"), piece("during", "review"), piece("revised", "approved"), piece("planned", "planned")] }),
      );
      saveVersion(dir, "before", "# Before\n\nWritten last period.\n", { words: 4, passes: true }, at(-3));
      saveVersion(dir, "during", "# During\n\nWritten this period.\n", { words: 4, passes: true }, at(2));
      saveVersion(dir, "revised", "# Revised\n\nFirst written last period.\n", { words: 5, passes: true }, at(-10));
      saveVersion(dir, "revised", "# Revised\n\nChanged this period.\n", { words: 4, passes: true }, at(5));
      const usage = billing.usageOf(dir, monthBefore, growthLimits, "2026-12-20T09:00:00.000Z");
      check(usage.articles === 1, `articles: only the one first written this period (a revision of an older one doesn't count) (${usage.articles})`);
      check(usage.questions === 60 && usage.questionLimit === 60 && usage.lastCheck === "2026-12-20T09:00:00.000Z" && usage.pages === null, "questions: those asked, never more than the plan allows; no audit yet", usage);
      fs.rmSync(path.join(dir, "content"), { recursive: true, force: true });
      try {
        fs.symlinkSync(path.join(temp, "workspaces"), path.join(dir, "content"), "junction");
        const linked = (() => {
          try {
            billing.usageOf(dir, monthBefore, growthLimits, null);
            return "read";
          } catch {
            return "refused";
          }
        })();
        check(linked === "refused", "a workspace whose content is a link elsewhere isn't read");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }

    section("A new price for a plan keeps the people on the old one");
    const newGrowth = await provider.createPrice({ name: "Growth", description: "", amountCents: 10900, currency: "USD" });
    await billing.savePlanSetting(tx, provider, input("growth", { priceCents: 10900, providerPriceId: newGrowth, limits: { ...editable(plans.PLANS.growth), questions: 60 } }), owner);
    const [growthRow] = await tx`select provider_price_id, previous_price_ids from billing_plans where key = 'growth'`;
    check(growthRow.provider_price_id === newGrowth && growthRow.previous_price_ids.includes(priceOf.growth), "Growth at $109: the new Paddle price, and the old one remembered");
    Object.assign(store.subscriptions.get(subA.id)!, { updated_at: tick() });
    const onOld = subscriptionNotice("subscription.updated", subA.id);
    const onOldResult = await deliver(onOld.raw, onOld.header);
    check("outcome" in onOldResult && onOldResult.outcome.startsWith("applied: growth") && !/kept/.test(onOldResult.outcome), "a notice for someone on the old price is still read as Growth");
    check((await outcome(() => billing.savePlanSetting(tx, provider, input("starter", { providerPriceId: priceOf.growth }), owner))).includes("already growth's"), "and the old price can't be given to another plan");

    section("Cancelling pauses work and keeps history");
    const cancelled = await billing.cancelPlan(tx, provider, { organizationId: A.id, userId: adminA });
    const pending = await subscriptionRow(A.id);
    check(Boolean(pending.cancel_at) && cancelled.endsAt?.toISOString() === new Date(store.subscriptions.get(subA.id)!.current_billing_period.ends_at).toISOString(), "cancelling sets it to end with the period paid for");
    check((await workspace(A.id)).status === "active", "work continues until then");
    check((await outcome(() => billing.cancelPlan(tx, provider, { organizationId: A.id, userId: adminA }))).includes("already set to end"), "cancelling twice says it's already set");
    await billing.keepPlan(tx, provider, { organizationId: A.id, userId: adminA });
    check(!(await subscriptionRow(A.id)).cancel_at && !store.subscriptions.get(subA.id)!.scheduled_change, "Keep my plan undoes it, at Paddle too");
    await billing.cancelPlan(tx, provider, { organizationId: A.id, userId: adminA });
    const endA = store.subscriptions.get(subA.id)!;
    Object.assign(endA, { status: "canceled", scheduled_change: null, updated_at: tick() });
    const ended = subscriptionNotice("subscription.canceled", subA.id);
    const endResult = await deliver(ended.raw, ended.header);
    const pausedA = await workspace(A.id);
    check(pausedA.status === "paused" && pausedA.paused_by === "billing" && pausedA.plan === "growth", `at the period's end Paddle's notice pauses the work (${"outcome" in endResult ? endResult.outcome : ""})`);
    check(fs.existsSync(path.join(workspaceDir(A.id), "plan.json")) && fs.existsSync(path.join(workspaceDir(A.id), "questions.yaml")), "and everything in the workspace stays");
    const skipped = await runWorkspace(tx, A.id, { holder: "billing test" });
    check(skipped.outcome === "skipped" && /paused/.test(skipped.detail), `the daily run skips it (${skipped.outcome}: ${skipped.detail})`);
    check(/plan ended/.test((await drafts.reviseRefusal(tx, A.id, "any-piece")) ?? ""), "and drafts aren't revised by the writing model (it costs us)");
    const homeA = await asUser(adminA, (db) => drafts.loadHomeScreen(db, A.slug));
    check(!(homeA instanceof Error) && homeA?.org.pausedBy === "billing" && homeA.rights.billing, "the home page says billing paused it, with the way to Billing");
    const billingA = await asUser(adminA, (db) => billing.loadBillingScreen(db, A.slug, provider));
    check(!(billingA instanceof Error) && billingA?.subscription?.status === "canceled" && billingA.cantBuy === null, "the billing page shows it ended, and plans can be chosen again");

    section("Paying again resumes what billing paused");
    const again = await billing.startCheckout(tx, provider, { organizationId: A.id, userId: adminA, plan: "starter" });
    const subA2 = pay(again.transactionId);
    await billing.confirmCheckout(tx, provider, { organizationId: A.id, transactionId: again.transactionId });
    const resumed = await workspace(A.id);
    check(resumed.status === "active" && resumed.paused_by === null && resumed.plan === "starter" && (await subscriptionRow(A.id)).subscription_id === subA2.id, "a new subscription replaces the ended one, and work resumes on Starter");

    section("A failed payment pauses; settling it resumes");
    Object.assign(store.subscriptions.get(subA2.id)!, { status: "past_due", updated_at: tick() });
    const pastDue = subscriptionNotice("subscription.past_due", subA2.id);
    await deliver(pastDue.raw, pastDue.header);
    check((await workspace(A.id)).status === "paused" && (await workspace(A.id)).paused_by === "billing", "past due: paused by billing");
    check((await outcome(() => billing.changePlan(tx, provider, { organizationId: A.id, userId: adminA, plan: "growth" }))).includes("Settle the payment first"), "and the plan can't be changed until the payment is settled");
    Object.assign(store.subscriptions.get(subA2.id)!, { status: "active", updated_at: tick() });
    const settled = subscriptionNotice("subscription.updated", subA2.id);
    await deliver(settled.raw, settled.header);
    check((await workspace(A.id)).status === "active", "paid: running again");

    section("A pause by staff is never lifted by billing");
    await tx`update workspaces set status = 'paused', paused_by = 'staff' where organization_id = ${B.id}`;
    Object.assign(store.subscriptions.get(subB.id)!, { updated_at: tick() });
    const activeAgain = subscriptionNotice("subscription.updated", subB.id);
    await deliver(activeAgain.raw, activeAgain.header);
    check((await workspace(B.id)).status === "paused" && (await workspace(B.id)).paused_by === "staff", "a paid notice leaves a staff pause in place");
    Object.assign(store.subscriptions.get(subB.id)!, { status: "canceled", updated_at: tick() });
    const cancelB = subscriptionNotice("subscription.canceled", subB.id);
    await deliver(cancelB.raw, cancelB.header);
    check((await workspace(B.id)).paused_by === "staff", "and an ended plan doesn't relabel it as billing's (resuming stays with staff)");

    section("Refunds, and a missed notice");
    const refunded = await billing.refund(tx, provider, { organizationId: A.id, reason: "asked within 14 days", by: "test" });
    check(store.adjustments.at(-1)?.transaction_id === again.transactionId && refunded.status === "pending_approval", "a refund is asked of Paddle for the latest payment, in full");
    check((await workspace(A.id)).status === "paused" && (await subscriptionRow(A.id)).status === "canceled", "and the plan ends now: work pauses, everything stays");
    check((await tx`select count(*)::int as n from billing_events where organization_id = ${A.id} and event_type = 'ours.refund'`)[0].n === 1, "the refund is in the owner's billing history");
    check((await outcome(() => billing.refund(tx, provider, { organizationId: A.id, reason: "", by: "test" }))).includes("reason"), "a refund needs a reason (it goes to Paddle)");

    const checkoutC = await (async () => {
      const made = await billing.startCheckout(tx, provider, { organizationId: C.id, userId: adminB, plan: "starter" });
      pay(made.transactionId);
      await billing.confirmCheckout(tx, provider, { organizationId: C.id, transactionId: made.transactionId });
      return made;
    })();
    const subC = (await subscriptionRow(C.id)).subscription_id as string;
    check(Boolean(checkoutC) && (await workspace(C.id)).status === "active", "another brand pays for Starter");
    Object.assign(store.subscriptions.get(subC)!, { status: "past_due", updated_at: tick() });
    const synced = await billing.syncSubscriptions(tx, provider);
    check(synced.changed >= 1 && (await workspace(C.id)).status === "paused", `its payment fails and the notice never arrives: the daily sync asks Paddle and pauses it (${synced.checked} checked, ${synced.changed} changed)`);
    check((await billing.syncSubscriptions(tx, unconfigured)).checked === 0, "with Paddle not set up, the sync does nothing");

    /* ---------- Several sites, and the month's numbers ---------- */
    section("Pro's three sites share its numbers");
    await billing.savePlanSetting(tx, provider, input("pro", { providerPriceId: priceOf.pro, shown: true }), owner);
    const adminP = await user("admin-p");
    const viewerP = await user("viewer-p");
    const P = await brand("prime", "trial");
    await tx`insert into organization_members (organization_id, user_id, role) values (${P.id}, ${adminP}, 'client_admin'), (${P.id}, ${viewerP}, 'client_viewer')`;
    const actorP = { userId: adminP, byAgency: false };
    const site = (n: number) => ({ organizationId: P.id, name: `Prime site ${n}`, website: `prime-${n}-${tag}.example` });
    check((await outcome(() => billing.addSite(tx, site(2), actorP))).includes("once the plan is paid for"), "a trial can't take a second site");
    await tx`update workspaces set trial_started_at = now(), setup_done_at = now() where organization_id = ${P.id}`;
    const madeP = await billing.startCheckout(tx, provider, { organizationId: P.id, userId: adminP, plan: "growth" });
    const subP = pay(madeP.transactionId);
    await billing.confirmCheckout(tx, provider, { organizationId: P.id, transactionId: madeP.transactionId });
    check((await outcome(() => billing.addSite(tx, site(2), actorP))) === "refused: Your plan covers one site. Pro covers up to 3.", "Growth covers one site");
    await billing.changePlan(tx, provider, { organizationId: P.id, userId: adminP, plan: "pro" });
    for (const [website, why] of [["not a site", "something that isn't an address"], [`https://prime-${tag}.example/shop`, "the site that pays"], [`www.acme-${tag}.example`, "another account's site"]] as const) {
      check((await outcome(() => billing.addSite(tx, { ...site(2), website }, actorP))).startsWith("refused:"), `${why} can't be added`);
    }
    const second2 = await billing.addSite(tx, site(2), actorP);
    const third = await billing.addSite(tx, site(3), actorP);
    // Everything here is one transaction, so both were made at the same now(): told apart, as two real additions are.
    await tx`update workspaces set created_at = created_at + interval '1 second' where organization_id = ${second2.id}`;
    await tx`update workspaces set created_at = created_at + interval '2 seconds' where organization_id = ${third.id}`;
    const [secondRow] = await tx`select w.plan, w.status, w.covered_by, w.setup_done_at, o.kind, (select role from organization_members m where m.organization_id = o.id and m.user_id = ${adminP}) as role from workspaces w join organizations o on o.id = w.organization_id where o.id = ${second2.id}`;
    check(secondRow.plan === "pro" && secondRow.status === "active" && secondRow.covered_by === P.id && secondRow.kind === "client" && secondRow.role === "client_admin", "a second and a third site: each its own brand and workspace on Pro, run by who added it", secondRow);
    const fourth = await outcome(() => billing.addSite(tx, site(4), actorP));
    check(fourth === "refused: Your plan covers 3 sites, and 3 are set up. Write to us if you need more.", `a fourth is refused, saying why (${fourth})`);
    const [{ n: orgsP }] = await tx`select count(*)::int as n from workspaces where covered_by = ${P.id}`;
    check(orgsP === 2, "and leaves nothing behind", orgsP);
    check((await outcome(() => billing.addSite(tx, { ...site(5), organizationId: second2.id }, actorP))).includes("the one that pays"), "nor from a site that doesn't pay");
    const waits = await runWorkspace(tx, second2.id, { holder: "billing test" });
    check(waits.outcome === "skipped" && /setup isn't finished/.test(waits.detail), `a site added runs only once it's set up (${waits.detail})`);
    for (const [work, why] of [
      [() => billing.startCheckout(tx, provider, { organizationId: second2.id, userId: adminP, plan: "starter" }), "bought a plan of its own"],
      [() => billing.changePlan(tx, provider, { organizationId: second2.id, userId: adminP, plan: "growth" }), "moved to another"],
      [() => billing.cancelPlan(tx, provider, { organizationId: second2.id, userId: adminP }), "cancelled by itself"],
    ] as const) check((await outcome(work)).includes("Another of your sites pays"), `a covered site can't be ${why}`);
    const pageP = await asUser(adminP, (db) => billing.loadBillingScreen(db, P.slug, provider));
    check(!(pageP instanceof Error) && pageP?.sites?.used === 3 && pageP.sites.covers === 3 && pageP.sites.open.map((item) => item.slug).join() === `${second2.slug},${third.slug}`, "Billing lists them: 3 of 3", pageP instanceof Error ? pageP.message : pageP?.sites);
    const page2 = await asUser(adminP, (db) => billing.loadBillingScreen(db, second2.slug, provider));
    check(!(page2 instanceof Error) && page2?.coveredBy?.slug === P.slug && Boolean(page2.cantBuy) && page2.sites === null, "a covered site's Billing names the one that pays", page2 instanceof Error ? page2.message : page2?.coveredBy);
    const only2 = await user("only-two");
    await tx`insert into organization_members (organization_id, user_id, role) values (${second2.id}, ${only2}, 'client_admin')`;
    const pageOnly = await asUser(only2, (db) => billing.loadBillingScreen(db, second2.slug, provider));
    check(!(pageOnly instanceof Error) && pageOnly?.coveredBy !== null && pageOnly?.coveredBy?.name === null && pageOnly.coveredBy.slug === null && !JSON.stringify(pageOnly).includes(P.name), "to someone on that site alone, without its name");
    const strangers = await asUser(adminB, async (db) => (await db`select * from public.plan_sites(${P.id})`).length);
    check(strangers === 0, "another brand's admin learns nothing about the plan's sites", strangers);

    section("Questions, across the sites");
    const ids = [P.id, second2.id, third.id];
    const ask = (id: string, count: number) => writeQuestions(workspaceDir(id), Array.from({ length: count }, (_, index) => ({ text: `Which prime product suits buyer number ${index + 1}?`, intent: null, language: null, source: "test", paused: false })));
    ask(P.id, 100);
    ask(second2.id, 30);
    ask(third.id, 19);
    check((await outcome(() => visibility.addTrackedQuestion(tx, third.id, { text: "Which is the hundred-and-fiftieth question?" }, actorP))) === "done", "the plan's 150th question is asked");
    const past = await outcome(() => visibility.addTrackedQuestion(tx, second2.id, { text: "Which is the hundred-and-fifty-first question?" }, actorP));
    check(past.includes("Your plan asks 150 questions a day across its 3 sites, and 150 are asked. Pause one first"), `the 151st is refused, on any site, with the numbers (${past})`);
    const allowed = async (id: string) => allowance.runAllowance(await allowance.allowanceOf(tx, id), id);
    check((await allowed(P.id)).limits.questions === 150 && (await allowed(second2.id)).limits.questions === 50 && (await allowed(third.id)).limits.questions === 20, "and each site's run asks at most what those before it leave");
    await tx`update workspaces set status = 'paused', paused_by = 'staff' where organization_id = ${second2.id}`;
    check((await allowance.allowanceOf(tx, P.id)).used.questions === 120, "a paused site's questions are free for the others");
    await tx`update workspaces set status = 'active', paused_by = null where organization_id = ${second2.id}`;

    section("Countries and competitors");
    ask(third.id, 5);
    const from = (country: string, n: number) => outcome(() => visibility.addTrackedQuestion(tx, third.id, { text: `Which prime product is sold in place ${n}?`, country, language: null }, actorP));
    check((await from("DE", 1)) === "done" && (await from("FR", 2)) === "done" && (await from("ES", 3)) === "done" && (await from("IT", 4)) === "done" && (await from("DE", 5)) === "done", "Pro asks from the usual country and four more");
    const sixth = await from("PT", 6);
    check(sixth.includes("Your plan covers 5 countries and languages, and 5 are in use"), `a sixth is refused (${sixth})`);
    const oneOnly = await outcome(() => visibility.addTrackedQuestion(tx, C.id, { text: "Which cove product suits a buyer abroad?", country: "DE" }, { userId: adminB, byAgency: false }));
    check(oneOnly.includes("one country and language"), `Starter's one place is the usual one (${oneOnly})`);
    const track = (id: string, n: number, actor: { userId: string; byAgency: boolean }) => outcome(() => visibility.addOwnCompetitor(tx, id, `Rival number ${n}x`, [], actor));
    for (let n = 1; n <= 3; n++) await track(C.id, n, { userId: adminB, byAgency: false });
    const fourthRival = await track(C.id, 4, { userId: adminB, byAgency: false });
    check(fourthRival.includes("Your plan tracks 3 competitors, and 3 are tracked"), `Starter's fourth competitor is refused (${fourthRival})`);

    section("Articles and improvements: what uses one, and what doesn't");
    const nowAt = new Date();
    const old = new Date(Date.UTC(nowAt.getUTCFullYear(), nowAt.getUTCMonth() - 1, 3)).toISOString();
    const dirP = workspaceDir(P.id);
    const planned = (id: string, kind: string, status: string) => ({
      id, fingerprint: id, kind, source: "ai-gap", title: id, targetQuestions: [], format: "guide", reason: "", score: 1, intent: null, page: kind === "refresh" ? "https://prime.example/a" : null,
      evidence: {}, status, date: null, pinned: false, addedAt: old, updatedAt: nowAt.toISOString(), research: null,
    });
    const put = (pieces: unknown[]) => fs.writeFileSync(path.join(dirP, "plan.json"), JSON.stringify({ format: 1, updatedAt: old, basedOn: { check: null }, pace: { perWeek: 14, days: [] }, facts: [], pieces }));
    const fixes = (list: unknown[]) => {
      fs.mkdirSync(path.join(dirP, "fixes"), { recursive: true });
      fs.writeFileSync(path.join(dirP, "fixes", "fixes.json"), JSON.stringify({ format: 1, audit: null, fixes: list }));
    };
    const fix = (id: string, status: string) => ({ id, title: id, status, foundAt: old, ...(status === "done" ? { doneAt: nowAt.toISOString() } : {}) });
    const used = async () => (await allowance.allowanceOf(tx, second2.id)).used;
    put([planned("one", "new_page", "review")]);
    saveVersion(dirP, "one", "# One\n\nWords.\n", { words: 2, passes: true }, nowAt);
    check((await used()).articles === 1, "an article written on one site counts for the plan, seen from another");
    saveVersion(dirP, "one", "# One\n\nWords, revised.\n", { words: 3, passes: true }, nowAt);
    check((await used()).articles === 1, "a revision doesn't count again");
    put([planned("one", "new_page", "review"), planned("failed", "new_page", "writing")]);
    check((await used()).articles === 1, "nor an article whose writing failed");
    fixes([fix("unchanged", "open")]);
    put([planned("one", "new_page", "review"), planned("same", "refresh", "review")]);
    check((await used()).improvements === 0, "a page left as it was uses no improvement: an open fix, or an update nobody approved");
    fixes([fix("made", "done"), fix("unchanged", "open")]);
    check((await used()).improvements === 1, "a fix made uses one");
    check((await allowed(second2.id)).newPieces === 59 && (await allowed(second2.id)).fixes, "each site's next run may write what's left: 59 of 60 articles");
    fixes([...Array.from({ length: 59 }, (_, index) => fix(`made-${index}`, "done")), fix("on-its-way", "sent")]);
    check(!(await allowed(third.id)).fixes && (await used()).improvements === 59, "59 made and one waiting for you: no more are prepared, on any site");
    put(Array.from({ length: 60 }, (_, index) => planned(`a-${index}`, "new_page", "review")));
    for (let index = 0; index < 60; index++) saveVersion(dirP, `a-${index}`, "# A\n\nWords.\n", { words: 2, passes: true }, nowAt);
    check((await allowed(second2.id)).newPieces === 0 && (await allowed(P.id)).newPieces === 0, "60 written: no site's run writes another this month");
    const [usageP, usageOnly] = [await asUser(adminP, (db) => usage.loadUsage(db, P.slug)), await asUser(only2, (db) => usage.loadUsage(db, second2.slug))];
    check(!(usageP instanceof Error) && usageP?.articles.used === 60 && usageP.articles.of === 60 && usageP.articles.here === 60 && usageP.sites === 3, "Usage shows the plan's count and this site's part", usageP instanceof Error ? usageP.message : usageP?.articles);
    check(!(usageOnly instanceof Error) && usageOnly?.articles.used === 60 && usageOnly.articles.here === 0 && !JSON.stringify(usageOnly).includes(P.name), "and on another site the same total, naming nobody", usageOnly instanceof Error ? usageOnly.message : usageOnly?.articles);

    section("The sites follow the plan");
    await tx`update workspaces set setup_done_at = now() where organization_id in ${tx(ids)}`;
    const statuses = async () => (await tx`select status, paused_by, plan from workspaces where organization_id in ${tx(ids)} order by array_position(${ids}::uuid[], organization_id)`).map((item) => `${item.plan} ${item.status}${item.paused_by ? ` (${item.paused_by})` : ""}`).join(", ");
    await billing.changePlan(tx, provider, { organizationId: P.id, userId: adminP, plan: "growth" });
    check((await statuses()) === "growth active, growth paused (billing), growth paused (billing)", "down to Growth: the site that pays runs on, the other two pause and keep everything", await statuses());
    check(fs.existsSync(path.join(workspaceDir(third.id), "questions.yaml")), "  (their files stay)");
    await billing.changePlan(tx, provider, { organizationId: P.id, userId: adminP, plan: "pro" });
    check((await statuses()) === "pro active, pro active, pro active", "back to Pro: all three run", await statuses());
    Object.assign(store.subscriptions.get(subP.id)!, { status: "past_due", updated_at: tick() });
    const lateP = subscriptionNotice("subscription.past_due", subP.id);
    await deliver(lateP.raw, lateP.header);
    check((await statuses()) === "pro paused (billing), pro paused (billing), pro paused (billing)", "a failed payment pauses them all", await statuses());

    /* ---------- Who sees and does what ---------- */
    section("Who sees billing");
    const asViewer = await asUser(viewerA, (db) => billing.loadBillingScreen(db, A.slug, provider));
    check(asViewer === null, "the brand's viewer gets no billing page");
    const otherAdmin = await asUser(adminB, (db) => billing.loadBillingScreen(db, A.slug, provider));
    check(otherAdmin === null, "another brand's admin gets none for this brand");
    const ownerPage = await asUser(owner, (db) => billing.loadBillingScreen(db, A.slug, provider));
    check(!(ownerPage instanceof Error) && ownerPage !== null, "the owner can open it");
    const strategistPage = await asUser(strategist, (db) => billing.loadBillingScreen(db, A.slug, provider));
    check(strategistPage === null || strategistPage instanceof Error, "other staff can't");
    const seen = await asUser(adminA, async (db) => ({
      subscriptions: (await db`select organization_id from billing_subscriptions`).map((r) => r.organization_id),
      events: (await db`select count(*)::int as n from billing_events`)[0].n,
      checkouts: (await db`select count(*)::int as n from billing_checkouts`)[0].n,
      plans: (await db`select count(*)::int as n from billing_plans`)[0].n,
    }));
    check(
      !(seen instanceof Error) && seen.subscriptions.join() === A.id && seen.events === 0 && seen.checkouts === 0 && seen.plans === 3,
      "a client admin reads their own subscription and the plans, and no notices or checkouts",
      seen,
    );
    const viewerSees = await asUser(viewerA, async (db) => (await db`select count(*)::int as n from billing_subscriptions`)[0].n);
    check(viewerSees === 0, "the viewer reads no subscription");
    const adminView = await asUser(owner, (db) => billing.loadPlansAdmin(db, provider));
    check(!(adminView instanceof Error) && adminView.subscriptions.some((s) => s.slug === A.slug) && adminView.events.length > 0, "the owner's Admin → Plans shows who pays and Paddle's notices");
    const strategistView = await asUser(strategist, (db) => billing.loadPlansAdmin(db, provider));
    check(!(strategistView instanceof Error) && strategistView.subscriptions.length === 0 && strategistView.events.length === 0, "other staff see no subscriptions or notices there", strategistView instanceof Error ? strategistView.message : strategistView);
    for (const [statement, why] of [
      [(db: Sql) => db`update billing_plans set price_cents = 100 where key = 'growth'`, "change a price"],
      [(db: Sql) => db`update billing_plans set shown = true where key = 'pro'`, "show a hidden plan"],
      [(db: Sql) => db`update billing_subscriptions set status = 'active', plan = 'pro'`, "change their subscription"],
      [(db: Sql) => db`insert into billing_subscriptions (organization_id, subscription_id, customer_id, plan, status, provider_updated_at) values (${B.id}, ${pid("sub")}, ${pid("ctm")}, 'pro', 'active', now())`, "give themselves one"],
      [(db: Sql) => db`insert into billing_events (event_id, event_type) values ('x', 'subscription.created')`, "write a notice"],
      [(db: Sql) => db`update workspaces set plan = 'pro', status = 'active' where organization_id = ${A.id}`, "change their workspace's plan"],
    ] as const) {
      for (const [who, id] of [["a client admin", adminA], ["the owner, signed in", owner]] as const) {
        const result = await asUser(id, async (db) => {
          const changed = await statement(db);
          return changed.count;
        });
        check(result instanceof Error || result === 0, `${who} can't ${why} from the portal's connection`);
      }
    }

    /* ---------- The trial, and keys ---------- */
    section("The trial's end, and keys");
    await tx`update workspaces set trial_started_at = now() - interval '30 days' where organization_id = ${(await brand("late", "trial")).id}`;
    const [late] = await tx`select organization_id from workspaces w join organizations o on o.id = w.organization_id where o.slug = ${`billing-late-${tag}`}`;
    check(/free trial is over/.test((await drafts.reviseRefusal(tx, late.organization_id, "any-piece")) ?? ""), "after the trial, drafts aren't revised until a plan is chosen");
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
    const everything = [A, B, C].flatMap((org) => files(workspaceDir(org.id))).map((file) => fs.readFileSync(file, "utf8")).join("\n");
    check(!everything.includes(API_KEY) && !everything.includes(SECRET) && !/pdl_(sdbx|live)_apikey/.test(everything), "no workspace holds Paddle's keys");
    check([A, B, C].every((org) => keyFilesIn(workspaceDir(org.id)).length === 0), "nor any key file");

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

console.log(failures ? `\n${failures} check(s) failed` : "\nPlans, payments and limits work as planned: only what Paddle confirms changes a plan. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
