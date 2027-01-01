/**
 * Plans and payments.
 *
 *   npm run billing -- plans                 the plans: price, shown or hidden, Paddle price, limits
 *   npm run billing -- setup                 makes a Paddle product and monthly price for each plan without one
 *                                            (at the plan's price) and saves its id; run once per Paddle account
 *                                            (sandbox first: PADDLE_ENVIRONMENT=sandbox)
 *   npm run billing -- show --org acme       a brand's subscription, checkouts and notices
 *   npm run billing -- sync                  asks Paddle for every subscription we know (the daily job does this too)
 *   npm run billing -- refund --org acme --reason "asked within 14 days"
 *                                            refunds the latest payment in full and ends the plan now (work pauses)
 *
 * Plans are shown, hidden, priced and limited in Admin → Plans.
 */
import { parseArgs } from "node:util";
import { connectReady, withRetry } from "../lib/db.ts";
import { listPlans, refund, syncSubscriptions } from "../billing.ts";
import { paddleFromEnv } from "../paddle.ts";
import { moneyLine } from "../plan-money.ts";
import { instance } from "../../instance.config.ts";

const { positionals, values: args } = parseArgs({
  allowPositionals: true,
  options: { org: { type: "string" }, reason: { type: "string" } },
});
const [command = "plans"] = positionals;
const sql = await connectReady();
const provider = paddleFromEnv();
const money = (cents: number, currency: string) => `${(cents / 100).toFixed(2)} ${currency}`;

async function orgBySlug(slug: string | undefined) {
  if (!slug) throw new Error("Add --org <slug>.");
  const [org] = await withRetry(() => sql`select id, name, slug from organizations where slug = ${slug}`);
  if (!org) throw new Error(`No brand with slug "${slug}".`);
  return org;
}

try {
  switch (command) {
    case "plans": {
      console.log(`Payments: ${provider.configured ? `Paddle (${provider.checkout?.environment})` : "not set up (PADDLE_API_KEY, PADDLE_CLIENT_TOKEN)"}\n`);
      for (const plan of await listPlans(sql)) {
        const { limits } = plan;
        console.log(`${plan.name} (${plan.key}): ${money(plan.priceCents, plan.currency)} a month${plan.regularPriceCents ? `, regularly ${money(plan.regularPriceCents, plan.currency)}` : ""}; ${plan.shown ? "shown" : "hidden"}; Paddle price ${plan.providerPriceId ?? "none"}`);
        console.log(
          `  ${limits.questions} questions on ${limits.assistants.join(", ")}, ${limits.checks}; ${limits.articlesPerMonth} articles (at most ${limits.perWeek} a week), ${limits.fixes ? limits.improvementsPerMonth : 0} improvements (at most ${limits.fixes ? limits.rewritesPerMonth : 0} rewrites) and ${limits.answersPerMonth} answers a month; ` +
            `${limits.sites} site(s), ${limits.places} place(s), ${limits.competitors} competitors; caps $${limits.caps.perRunUsd} a run, $${limits.caps.perMonthUsd} a month${plan.overrides ? " (changed in Admin → Plans)" : ""}`,
        );
        const line = moneyLine(limits, plan.priceCents);
        if (line) console.log(`  ${line}`);
        if (plan.limitsProblem) console.log(`  saved limits can't be used (${plan.limitsProblem}); the defaults apply`);
      }
      break;
    }

    case "setup": {
      if (!provider.configured) throw new Error("Set PADDLE_API_KEY and PADDLE_CLIENT_TOKEN in .env first (see docs/self-hosting.md).");
      console.log(`Paddle ${provider.checkout?.environment}:`);
      for (const plan of await listPlans(sql)) {
        if (plan.providerPriceId) {
          const price = await provider.getPrice(plan.providerPriceId);
          const matches = price.active && price.monthly && price.amountCents === plan.priceCents && price.currency === plan.currency;
          console.log(`  ${plan.name}: has ${plan.providerPriceId} (${money(price.amountCents, price.currency)}${price.monthly ? " monthly" : ""}${price.active ? "" : ", archived"})${matches ? "" : "  <- doesn't match the plan's price"}`);
          continue;
        }
        const priceId = await provider.createPrice({ name: `${instance.name} ${plan.name}`, description: plan.summary || `${plan.name} plan`, amountCents: plan.priceCents, currency: plan.currency });
        await withRetry(() => sql`update billing_plans set provider_price_id = ${priceId}, updated_at = now() where key = ${plan.key}`);
        console.log(`  ${plan.name}: made ${priceId} (${money(plan.priceCents, plan.currency)} monthly)`);
      }
      break;
    }

    case "show": {
      const org = await orgBySlug(args.org);
      const [subscription] = await withRetry(() => sql`select * from billing_subscriptions where organization_id = ${org.id}`);
      const [workspace] = await withRetry(() => sql`select plan, status, paused_by from workspaces where organization_id = ${org.id}`);
      console.log(`${org.name} (${org.slug}): ${workspace?.plan ?? "no workspace"}${workspace?.status === "paused" ? `, paused by ${workspace.paused_by ?? "staff"}` : ""}`);
      console.log(
        subscription
          ? `  subscription ${subscription.subscription_id}: ${subscription.plan}, ${subscription.status}` +
              `${subscription.current_period_end ? `, period ends ${new Date(subscription.current_period_end).toISOString().slice(0, 10)}` : ""}` +
              `${subscription.cancel_at ? `, cancels ${new Date(subscription.cancel_at).toISOString().slice(0, 10)}` : ""}`
          : "  no subscription",
      );
      const checkouts = await withRetry(() => sql`select plan, transaction_id, completed_at, created_at from billing_checkouts where organization_id = ${org.id} order by created_at desc limit 10`);
      for (const row of checkouts) console.log(`  checkout ${new Date(row.created_at).toISOString().slice(0, 16)} ${row.plan} ${row.transaction_id ?? "(not made)"}${row.completed_at ? " paid" : ""}`);
      const events = await withRetry(() => sql`select event_type, outcome, received_at from billing_events where organization_id = ${org.id} order by received_at desc limit 20`);
      for (const row of events) console.log(`  ${new Date(row.received_at).toISOString().slice(0, 16)} ${row.event_type}: ${row.outcome}`);
      break;
    }

    case "sync": {
      if (!provider.configured) throw new Error("Payments aren't set up here (PADDLE_API_KEY).");
      const result = await syncSubscriptions(sql, provider, console.log);
      console.log(`${result.checked} subscription(s) checked, ${result.changed} changed.`);
      break;
    }

    case "refund": {
      const org = await orgBySlug(args.org);
      const done = await refund(sql, provider, { organizationId: org.id, reason: args.reason ?? "", by: "owner (command line)" });
      console.log(`${org.name}: refund ${done.adjustmentId} for ${done.transactionId} is ${done.status}; ${done.result.outcome}.`);
      break;
    }

    default:
      console.error("Usage: npm run billing -- <plans|setup|show|sync|refund> …");
      process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
