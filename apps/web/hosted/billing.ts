import { randomUUID } from "node:crypto";
import { withRetry, type Sql } from "./lib/db.ts";
import { domainOf, latestAudit, loadWorkspace } from "@answerkit/core";
import { LimitsError, limitsFor, PAID_PLANS, paidPlanLimits, parseLimits, PLANS, trialState, type Limits, type PaidPlan, type TrialState } from "./plans.ts";
import { cantOffer } from "./plan-money.ts";
import { noLinks, record, screenOrg, type Actor, type DraftRights, type ScreenOrg } from "./drafts.ts";
import { freeSlug } from "./signup.ts";
import { articlesSince } from "./usage.ts";
import { ensureWorkspace, hasWorkspace, type PlanKey } from "./workspaces.ts";
import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   Payments, plans and limits.

   - Starter, Growth and Pro are settings (billing_plans): name, price,
     whether each is offered, the provider's price, and limits that
     replace the defaults in plans.ts once checked.
   - A brand's plan changes only from what the payment provider itself
     says: a signed notice (handleEvent), or its API answering this
     server (confirmCheckout, changePlan, cancelPlan, syncSubscriptions).
     Never from the page a buyer lands on after paying, and never from an
     organization id the browser sends: each checkout is made here, for
     the brand the database allowed, and the provider carries its id back.
   - Each notice is stored once (billing_events); a repeat changes
     nothing, and an older one never undoes a newer state.
   - A cancelled, unpaid or paused subscription pauses the workspace's runs
     (paused_by "billing") and keeps everything in it; paying again resumes
     only what billing paused. Managed brands are never touched.
   - One subscription can cover several sites (three on Pro). Each is
     a brand of its own, tied to the one that pays (workspaces.covered_by),
     and takes its plan and pauses from it; when the plan covers fewer,
     the newest ones pause and keep everything.
   - The provider sits behind BillingProvider; paddle.ts is the only file
     that knows Paddle.
   --------------------------------------------------------------- */

export type SubscriptionStatus = "active" | "trialing" | "past_due" | "paused" | "canceled";
export type { PaidPlan };

export type ProviderSubscription = {
  id: string;
  customerId: string;
  status: SubscriptionStatus;
  priceId: string | null;
  /** The brand the checkout was made for (carried by the provider from our checkout). */
  organizationId: string | null;
  periodEnd: Date | null;
  /** A cancellation asked for, taking effect then. */
  cancelAt: Date | null;
  updatedAt: Date;
};

export type ProviderTransaction = {
  id: string;
  /** Paddle: draft, ready, billed, paid, completed, canceled, past_due. */
  status: string;
  customerId: string | null;
  subscriptionId: string | null;
  organizationId: string | null;
  checkoutId: string | null;
  priceId: string | null;
};

export type ProviderAdjustment = { id: string; action: string; status: string; transactionId: string | null; subscriptionId: string | null };

export type BillingEvent = {
  id: string;
  type: string;
  occurredAt: Date | null;
  subscription: ProviderSubscription | null;
  transaction: ProviderTransaction | null;
  adjustment: ProviderAdjustment | null;
};

/** What the browser needs to open the provider's checkout (the client token is meant to be public). */
export type CheckoutScript = { script: string; environment: "sandbox" | "production"; token: string };

export type BillingProvider = {
  name: "paddle";
  /** Keys are set: checkouts can be made. */
  configured: boolean;
  checkout: CheckoutScript | null;
  createCheckout(input: { priceId: string; organizationId: string; plan: PaidPlan; checkoutId: string }): Promise<{ transactionId: string }>;
  getTransaction(transactionId: string): Promise<ProviderTransaction | null>;
  getSubscription(subscriptionId: string): Promise<ProviderSubscription | null>;
  changePlan(subscriptionId: string, priceId: string): Promise<ProviderSubscription>;
  cancelAtPeriodEnd(subscriptionId: string): Promise<ProviderSubscription>;
  /** Undoes a cancellation asked for (before it takes effect). */
  keep(subscriptionId: string): Promise<ProviderSubscription>;
  /** A page at the provider to change the card and see invoices. */
  portalUrl(customerId: string, subscriptionId: string): Promise<string>;
  /** Refunds the latest payment in full and ends the subscription now. */
  refundLatest(subscriptionId: string, reason: string): Promise<{ adjustmentId: string; status: string; transactionId: string; subscription: ProviderSubscription }>;
  createPrice(input: { name: string; description: string; amountCents: number; currency: string }): Promise<string>;
  getPrice(priceId: string): Promise<{ amountCents: number; currency: string; monthly: boolean; active: boolean }>;
  /** The notice, if its signature is valid and recent; otherwise null. */
  verifyWebhook(raw: string, header: string | null, now?: Date): BillingEvent | null;
};

/** A user-facing reason a billing action was refused (said as it is). */
export class BillingRefused extends Error {}

const LIVE: SubscriptionStatus[] = ["active", "trialing"];
/** A subscription the brand still holds (it may be unpaid or paused for now). */
const HELD: SubscriptionStatus[] = ["active", "trialing", "past_due", "paused"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRANSACTION = /^txn_[a-z0-9]{26}$/;
const PRICE = /^pri_[a-z0-9]{26}$/;
const CHECKOUTS_PER_HOUR = 10;

async function inTransaction<T>(sql: Sql, work: (tx: Sql) => Promise<T>): Promise<T> {
  const handle = sql as unknown as { begin?: (fn: (tx: unknown) => Promise<T>) => Promise<T>; savepoint: (fn: (tx: unknown) => Promise<T>) => Promise<T> };
  return typeof handle.begin === "function" ? handle.begin((tx) => work(tx as Sql)) : handle.savepoint((tx) => work(tx as Sql));
}

const isPaid = (plan: unknown): plan is PaidPlan => typeof plan === "string" && (PAID_PLANS as string[]).includes(plan);

/* ---------- Plans as settings ---------- */

export type PlanSetting = {
  key: PaidPlan;
  name: string;
  summary: string;
  priceCents: number;
  regularPriceCents: number | null;
  currency: string;
  shown: boolean;
  position: number;
  providerPriceId: string | null;
  /** The limits that apply: the saved ones over the defaults. */
  limits: Limits;
  /** The saved changes to the defaults, if any. */
  overrides: Partial<Limits> | null;
  /** Saved limits that can't be used (the defaults apply meanwhile). */
  limitsProblem: string | null;
  updatedAt: Date;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a billing_plans row
function planFrom(row: any): PlanSetting {
  const key = row.key as PaidPlan;
  let limits: Limits;
  let limitsProblem: string | null = null;
  try {
    limits = parseLimits(row.limits ?? null, PLANS[key]);
  } catch (error) {
    limitsProblem = (error as Error).message;
    limits = parseLimits(null, PLANS[key]);
  }
  return {
    key,
    name: row.name,
    summary: row.summary,
    priceCents: row.price_cents,
    regularPriceCents: row.regular_price_cents ?? null,
    currency: row.currency,
    shown: row.shown,
    position: row.position,
    providerPriceId: row.provider_price_id ?? null,
    limits,
    overrides: row.limits ?? null,
    limitsProblem,
    updatedAt: new Date(row.updated_at),
  };
}

/** Every plan, in the order shown. */
export async function listPlans(sql: Sql): Promise<PlanSetting[]> {
  const rows = await withRetry(() => sql`select * from billing_plans order by position, key`);
  return rows.map(planFrom).filter((plan) => isPaid(plan.key));
}

/** The plans offered to buyers: the ones shown. Hiding a plan in Admin → Plans takes it off every page that lists plans. */
export async function offeredPlans(sql: Sql) {
  return (await listPlans(sql)).filter((plan) => plan.shown);
}

export type PlanSettingInput = {
  key: string;
  name: string;
  summary: string;
  priceCents: number;
  regularPriceCents: number | null;
  shown: boolean;
  position: number;
  providerPriceId: string | null;
  /** The limits as the form gave them (all fields); only the ones that differ from the defaults are kept. */
  limits: Record<string, unknown>;
};

// Every field the owner can change in Admin → Plans (cited pages and the report's period were missing, so changes to them were dropped).
const LIMIT_FIELDS = ["questions", "assistants", "answersPerQuestion", "checks", "perWeek", "fixes", "crawlPages", "citedPages", "reportDays", "sites", "places", "competitors", "answersPerMonth", "articlesPerMonth", "improvementsPerMonth", "rewritesPerMonth", "caps"] as const;

/** The fields of `limits` that differ from the defaults, or null when none do. */
export function limitOverrides(limits: Limits, defaults: Limits): Partial<Limits> | null {
  const changed: Record<string, unknown> = {};
  for (const field of LIMIT_FIELDS) {
    if (JSON.stringify(limits[field]) !== JSON.stringify(defaults[field])) changed[field] = limits[field];
  }
  return Object.keys(changed).length ? (changed as Partial<Limits>) : null;
}

/**
 * Saves one plan's settings (the owner, from Admin → Plans; the caller
 * checks who they are). Every value is checked here; a price id must be
 * the provider's monthly price for the same amount, so the page never
 * shows one price while the checkout charges another.
 */
export async function savePlanSetting(sql: Sql, provider: BillingProvider | null, input: PlanSettingInput, userId: string | null) {
  if (!isPaid(input.key)) throw new BillingRefused("That isn't one of the plans.");
  const name = input.name.trim();
  const summary = input.summary.trim();
  if (name.length < 2 || name.length > 40) throw new BillingRefused("The name needs 2 to 40 characters.");
  if (summary.length > 300) throw new BillingRefused("Keep the summary to 300 characters.");
  if (!Number.isInteger(input.priceCents) || input.priceCents < 100 || input.priceCents > 1_000_000) throw new BillingRefused("The price must be from $1 to $10,000 a month.");
  if (input.regularPriceCents !== null && (!Number.isInteger(input.regularPriceCents) || input.regularPriceCents <= input.priceCents || input.regularPriceCents > 1_000_000)) {
    throw new BillingRefused("A regular price, if any, must be more than the price.");
  }
  if (!Number.isInteger(input.position) || input.position < 0 || input.position > 99) throw new BillingRefused("The order must be a number from 0 to 99.");
  let limits: Limits;
  try {
    limits = parseLimits(input.limits, PLANS[input.key]);
  } catch (error) {
    if (error instanceof LimitsError) throw new BillingRefused(error.message);
    throw error;
  }
  // A deployment that works out what its plans cost refuses one that doesn't pay for itself.
  const cant = input.shown ? cantOffer(limits, input.priceCents) : null;
  if (cant) throw new BillingRefused(cant);
  const priceId = input.providerPriceId?.trim() || null;
  if (priceId) {
    if (!PRICE.test(priceId)) throw new BillingRefused("A Paddle price id looks like pri_ followed by 26 letters and digits.");
    if (!provider?.configured) throw new BillingRefused("Set up Paddle on the server first (see docs/self-hosting.md); then its prices can be checked.");
    const [taken] = await sql`select key from billing_plans where (provider_price_id = ${priceId} or ${priceId} = any(previous_price_ids)) and key <> ${input.key}`;
    if (taken) throw new BillingRefused(`That Paddle price is already ${taken.key}'s.`);
    const [current] = await sql`select currency from billing_plans where key = ${input.key}`;
    const price = await provider.getPrice(priceId);
    if (!price.active) throw new BillingRefused("That Paddle price is archived.");
    if (!price.monthly) throw new BillingRefused("That Paddle price isn't billed monthly.");
    if (price.amountCents !== input.priceCents || price.currency !== current?.currency) {
      throw new BillingRefused(`That Paddle price is ${(price.amountCents / 100).toFixed(2)} ${price.currency} a month; the plan says ${(input.priceCents / 100).toFixed(2)} ${current?.currency}. Make them match (npm run billing -- setup makes a new price).`);
    }
  }
  const overrides = limitOverrides(limits, PLANS[input.key]);
  // A replaced price is remembered: people paying it keep this plan.
  const [row] = await sql`
    update billing_plans set
      name = ${name}, summary = ${summary}, price_cents = ${input.priceCents}, regular_price_cents = ${input.regularPriceCents},
      shown = ${input.shown}, position = ${input.position},
      previous_price_ids = case
        when provider_price_id is not null and provider_price_id is distinct from ${priceId} and not (provider_price_id = any(previous_price_ids))
        then array_remove(previous_price_ids, ${priceId}) || provider_price_id
        else array_remove(previous_price_ids, ${priceId}) end,
      provider_price_id = ${priceId},
      limits = ${overrides ? sql.json(overrides as never) : null}, updated_at = now(), updated_by = ${userId}
    where key = ${input.key}
    returning *`;
  return planFrom(row);
}

/**
 * Saves one set of limits on a server that doesn't sell plans (the owner,
 * from Admin → Limits). Its name, price and place in the shop stay as they
 * are, ready for the day it does.
 */
export async function saveLimits(sql: Sql, key: string, input: unknown, userId: string | null) {
  if (!isPaid(key)) throw new BillingRefused("That isn't one of the sets of limits.");
  let limits: Limits;
  try {
    limits = parseLimits(input as PlanSettingInput["limits"], PLANS[key]);
  } catch (error) {
    if (error instanceof LimitsError) throw new BillingRefused(error.message);
    throw error;
  }
  const overrides = limitOverrides(limits, PLANS[key]);
  const [row] = await sql`
    update billing_plans set limits = ${overrides ? sql.json(overrides as never) : null}, updated_at = now(), updated_by = ${userId}
    where key = ${key}
    returning *`;
  return planFrom(row);
}

/* ---------- What the provider says ---------- */

export type Applied = { applied: boolean; outcome: string; organizationId: string | null };

/**
 * Brings a brand's plan and workspace in line with a subscription the
 * provider gave us (a signed notice, or its API's answer). In the caller's
 * transaction; the workspace row is locked so notices for one brand are
 * applied one at a time.
 */
async function applySubscription(sql: Sql, subscription: ProviderSubscription): Promise<Applied> {
  const ignored = (outcome: string, organizationId: string | null = null): Applied => ({ applied: false, outcome, organizationId });
  const [known] = await sql`select organization_id from billing_subscriptions where subscription_id = ${subscription.id}`;
  const organizationId: string | null = known?.organization_id ?? subscription.organizationId;
  if (!organizationId || !UUID.test(organizationId)) return ignored("ignored: no brand on this subscription");
  if (known && subscription.organizationId && subscription.organizationId !== known.organization_id) {
    return ignored("ignored: the subscription names another brand than the one it belongs to", known.organization_id);
  }

  const [workspace] = await sql`
    select w.plan, w.status, w.paused_by, w.covered_by, o.kind
    from workspaces w join organizations o on o.id = w.organization_id
    where w.organization_id = ${organizationId}
    for update of w`;
  if (!workspace) return ignored("ignored: the brand has no workspace", null);
  if (workspace.kind !== "client") return ignored(`ignored: not a client brand (${workspace.kind})`, organizationId);
  if (workspace.plan === "managed") return ignored("ignored: a managed brand (invoiced outside the provider)", organizationId);
  if (workspace.covered_by) return ignored("ignored: another brand's subscription covers this one", organizationId);

  const [current] = await sql`select * from billing_subscriptions where organization_id = ${organizationId} for update`;
  if (current && current.subscription_id !== subscription.id) {
    if (HELD.includes(current.status)) return ignored(`ignored: the brand already has subscription ${current.subscription_id} (${current.status})`, organizationId);
    if (!LIVE.includes(subscription.status)) return ignored("ignored: not the brand's current subscription", organizationId);
    // A new subscription after a cancelled one replaces it.
  }
  if (current && current.subscription_id === subscription.id && subscription.updatedAt < new Date(current.provider_updated_at)) {
    return ignored("ignored: older than the state we have", organizationId);
  }

  // The plan is the one whose price it is (now or before). A subscription we already have, on a price that
  // isn't a plan's (one set by hand at Paddle), keeps its plan; a new one on such a price is ignored.
  const [priced] = subscription.priceId
    ? await sql`select key from billing_plans where provider_price_id = ${subscription.priceId} or ${subscription.priceId} = any(previous_price_ids)`
    : [];
  const ours = current?.subscription_id === subscription.id;
  const plan: PaidPlan | null = priced?.key ?? (ours ? current.plan : null);
  if (!plan || !isPaid(plan)) return ignored(`ignored: price ${subscription.priceId ?? "(none)"} isn't one of the plans`, organizationId);
  const note = !priced && subscription.priceId ? ` (price ${subscription.priceId} isn't a plan's; kept ${plan})` : "";

  await sql`
    insert into billing_subscriptions
      (organization_id, provider, subscription_id, customer_id, plan, status, current_period_end, cancel_at, provider_updated_at)
    values
      (${organizationId}, 'paddle', ${subscription.id}, ${subscription.customerId}, ${plan}, ${subscription.status},
       ${subscription.periodEnd}, ${subscription.cancelAt}, ${subscription.updatedAt})
    on conflict (organization_id) do update set
      subscription_id = excluded.subscription_id, customer_id = excluded.customer_id, plan = excluded.plan,
      status = excluded.status, current_period_end = excluded.current_period_end, cancel_at = excluded.cancel_at,
      provider_updated_at = excluded.provider_updated_at, updated_at = now()`;

  if (LIVE.includes(subscription.status)) {
    // Paid: the plan applies, and work paused by billing resumes (a pause by staff stays).
    const resume = workspace.status === "paused" && workspace.paused_by === "billing";
    await sql`
      update workspaces set plan = ${plan},
        status = ${resume ? "active" : workspace.status}, paused_by = ${resume ? null : workspace.paused_by}, updated_at = now()
      where organization_id = ${organizationId}`;
    await followPlan(sql, organizationId, plan);
    const was = workspace.plan === plan ? "" : ` (was ${workspace.plan})`;
    return { applied: true, outcome: `applied: ${plan}${was}, ${subscription.status}${resume ? ", resumed" : ""}${subscription.cancelAt ? `, ends ${subscription.cancelAt.toISOString().slice(0, 10)}` : ""}${note}`, organizationId };
  }
  // Unpaid, paused or cancelled: runs stop; everything in the workspace stays.
  const pause = workspace.status !== "paused";
  await sql`
    update workspaces set status = 'paused', paused_by = ${pause ? "billing" : workspace.paused_by}, updated_at = now()
    where organization_id = ${organizationId}`;
  await followPlan(sql, organizationId, null);
  return { applied: true, outcome: `applied: ${plan}, ${subscription.status}, ${pause ? "paused" : `already paused by ${workspace.paused_by ?? "staff"}`}${note}`, organizationId };
}

/**
 * The other sites of a subscription, after it changed: on a live plan
 * they take it, and as many as it covers run (the oldest first); with
 * none (null), all pause. A pause by staff stays, and nothing is deleted.
 */
async function followPlan(sql: Sql, organizationId: string, plan: PaidPlan | null) {
  const covered = plan ? (await paidPlanLimits(sql, plan)).sites - 1 : 0;
  await sql`
    with ranked as (
      select organization_id, row_number() over (order by created_at, organization_id) <= ${covered} as runs
      from workspaces where covered_by = ${organizationId} and plan <> 'managed'
    )
    update workspaces w set
      plan = coalesce(${plan}::text, w.plan),
      status = case when not ranked.runs then 'paused' when w.paused_by = 'billing' then 'active' else w.status end,
      paused_by = case when not ranked.runs then coalesce(w.paused_by, 'billing') when w.paused_by = 'billing' then null else w.paused_by end,
      updated_at = now()
    from ranked where ranked.organization_id = w.organization_id`;
}

const eventDetail = (event: BillingEvent) => ({
  subscription: event.subscription ? { id: event.subscription.id, status: event.subscription.status, priceId: event.subscription.priceId, updatedAt: event.subscription.updatedAt } : undefined,
  transaction: event.transaction ? { id: event.transaction.id, status: event.transaction.status, subscriptionId: event.transaction.subscriptionId } : undefined,
  adjustment: event.adjustment ?? undefined,
});

/**
 * One verified notice from the provider. Stored once: a repeat (the
 * provider retries until it hears 200) changes nothing. The notice and
 * what it changes are saved together, so a failure part way leaves no
 * trace and the provider's retry applies it.
 */
export async function handleEvent(sql: Sql, provider: BillingProvider, event: BillingEvent): Promise<{ duplicate: boolean } & Applied> {
  const [seen] = await withRetry(() => sql`select outcome, organization_id from billing_events where provider = 'paddle' and event_id = ${event.id}`);
  if (seen) return { duplicate: true, applied: false, outcome: `repeat (first: ${seen.outcome})`, organizationId: seen.organization_id };

  // A completed payment: the subscription's state comes from the provider's API, the latest there is.
  let subscription = event.subscription;
  const paidTransaction = event.transaction && (event.transaction.status === "completed" || event.transaction.status === "paid") ? event.transaction : null;
  if (!subscription && paidTransaction?.subscriptionId) subscription = await provider.getSubscription(paidTransaction.subscriptionId);

  return inTransaction(sql, async (tx) => {
    const [stored] = await tx`
      insert into billing_events (provider, event_id, event_type, occurred_at, subscription_id, detail)
      values ('paddle', ${event.id}, ${event.type}, ${event.occurredAt}, ${subscription?.id ?? event.transaction?.subscriptionId ?? event.adjustment?.subscriptionId ?? null},
              ${tx.json(eventDetail(event) as never)})
      on conflict (provider, event_id) do nothing
      returning id`;
    if (!stored) return { duplicate: true, applied: false, outcome: "repeat", organizationId: null };

    let result: Applied;
    if (subscription) {
      result = await applySubscription(tx, subscription);
    } else if (event.adjustment) {
      const [owner] = event.adjustment.subscriptionId ? await tx`select organization_id from billing_subscriptions where subscription_id = ${event.adjustment.subscriptionId}` : [];
      result = { applied: false, outcome: `noted: ${event.adjustment.action} ${event.adjustment.status}`, organizationId: owner?.organization_id ?? null };
    } else {
      result = { applied: false, outcome: "noted: not used", organizationId: event.transaction?.organizationId && UUID.test(event.transaction.organizationId) ? event.transaction.organizationId : null };
    }
    if (paidTransaction?.checkoutId) {
      await tx`update billing_checkouts set completed_at = coalesce(completed_at, now()) where id = ${paidTransaction.checkoutId} and transaction_id = ${paidTransaction.id}`;
    }
    const [org] = result.organizationId ? await tx`select id from organizations where id = ${result.organizationId}` : [];
    await tx`update billing_events set outcome = ${result.outcome.slice(0, 300)}, organization_id = ${org?.id ?? null} where id = ${stored.id}`;
    return { duplicate: false, ...result };
  });
}

/** Records something done here (a plan change, a refund) beside the provider's notices, for the owner's history. */
async function recordAction(sql: Sql, organizationId: string, type: string, outcome: string, detail: Record<string, unknown>) {
  await sql`
    insert into billing_events (provider, event_id, event_type, occurred_at, organization_id, subscription_id, outcome, detail)
    values ('paddle', ${`ours_${randomUUID()}`}, ${`ours.${type}`}, now(), ${organizationId}, ${(detail.subscriptionId as string | undefined) ?? null},
            ${outcome.slice(0, 300)}, ${sql.json(detail as never)})`;
}

async function applyFromProvider(sql: Sql, subscription: ProviderSubscription) {
  return inTransaction(sql, (tx) => applySubscription(tx, subscription));
}

/* ---------- Checkout ---------- */

async function billingState(sql: Sql, organizationId: string) {
  const [row] = await withRetry(() => sql`
    select o.kind, w.plan, w.status, w.paused_by, w.setup_done_at, w.covered_by, s.subscription_id, s.customer_id, s.plan as subscribed, s.status as subscription_status, s.cancel_at
    from organizations o left join workspaces w on w.organization_id = o.id left join billing_subscriptions s on s.organization_id = o.id
    where o.id = ${organizationId}`);
  if (!row) throw new BillingRefused("That brand doesn't exist.");
  return row;
}

/**
 * Starts paying for a plan: a checkout row here (who, which brand and
 * plan), then the provider's transaction carrying its id. The browser
 * only opens it. The caller has checked, as the user, that they manage
 * this brand's billing.
 */
export async function startCheckout(sql: Sql, provider: BillingProvider, input: { organizationId: string; userId: string; plan: string }) {
  if (!provider.configured) throw new BillingRefused("Payments aren't open yet. Try again soon, or write to us.");
  if (!isPaid(input.plan)) throw new BillingRefused("That isn't one of the plans.");
  const state = await billingState(sql, input.organizationId);
  if (state.kind !== "client" || !state.plan) throw new BillingRefused("This brand can't be put on a plan here.");
  if (state.plan === "managed") throw new BillingRefused(`This brand is managed by ${instance.name} and invoiced separately.`);
  if (state.covered_by) throw new BillingRefused("Another of your sites pays for this one's plan. Change it there.");
  if (state.plan === "trial" && !state.setup_done_at) throw new BillingRefused("Finish setup first, then choose a plan.");
  if (state.subscription_id && HELD.includes(state.subscription_status)) throw new BillingRefused("This brand already has a plan. Change it below instead.");
  const [plan] = await withRetry(() => sql`select shown, provider_price_id from billing_plans where key = ${input.plan}`);
  if (!plan?.shown || !plan.provider_price_id) throw new BillingRefused("That plan isn't offered.");
  const [recent] = await withRetry(() => sql`select count(*)::int as count from billing_checkouts where organization_id = ${input.organizationId} and created_at > now() - interval '1 hour'`);
  if (recent.count >= CHECKOUTS_PER_HOUR) throw new BillingRefused("That's a lot of checkouts in an hour. Try again later.");

  const [checkout] = await withRetry(() => sql`
    insert into billing_checkouts (organization_id, user_id, plan) values (${input.organizationId}, ${input.userId}, ${input.plan}) returning id`);
  const { transactionId } = await provider.createCheckout({ priceId: plan.provider_price_id, organizationId: input.organizationId, plan: input.plan, checkoutId: checkout.id });
  await withRetry(() => sql`update billing_checkouts set transaction_id = ${transactionId} where id = ${checkout.id}`);
  return { transactionId, checkoutId: checkout.id as string };
}

export type Confirmed = { state: "done"; outcome: string } | { state: "waiting" };

/**
 * After the checkout says it's done, asks the provider itself: the
 * payment must be one this brand started here, and paid. A made-up or
 * unpaid one changes nothing ("waiting": the notice will settle it).
 */
export async function confirmCheckout(sql: Sql, provider: BillingProvider, input: { organizationId: string; transactionId: string }): Promise<Confirmed> {
  if (!TRANSACTION.test(input.transactionId)) throw new BillingRefused("That isn't a payment of ours.");
  const [checkout] = await withRetry(() => sql`
    select id from billing_checkouts where organization_id = ${input.organizationId} and transaction_id = ${input.transactionId}`);
  if (!checkout) throw new BillingRefused("That isn't a payment of ours for this brand.");
  const transaction = await provider.getTransaction(input.transactionId);
  const paid = transaction && (transaction.status === "completed" || transaction.status === "paid");
  if (!paid || transaction.organizationId !== input.organizationId || transaction.checkoutId !== checkout.id || !transaction.subscriptionId) return { state: "waiting" };
  const subscription = await provider.getSubscription(transaction.subscriptionId);
  if (!subscription) return { state: "waiting" };
  const result = await applyFromProvider(sql, subscription);
  await withRetry(() => sql`update billing_checkouts set completed_at = coalesce(completed_at, now()) where id = ${checkout.id}`);
  if (!result.applied) {
    console.error(`billing: a paid checkout for ${input.organizationId} wasn't applied: ${result.outcome}`);
    await recordAction(sql, input.organizationId, "confirm", result.outcome, { transactionId: input.transactionId, subscriptionId: subscription.id });
    return { state: "waiting" };
  }
  return { state: "done", outcome: result.outcome };
}

/* ---------- Changing a plan ---------- */

async function heldSubscription(sql: Sql, organizationId: string) {
  const state = await billingState(sql, organizationId);
  if (state.covered_by) throw new BillingRefused("Another of your sites pays for this one's plan. Change it there.");
  if (!state.subscription_id || !HELD.includes(state.subscription_status)) throw new BillingRefused("This brand has no plan to change. Choose one first.");
  return state;
}

/** Moves to another plan now; the provider charges or credits the difference. */
export async function changePlan(sql: Sql, provider: BillingProvider, input: { organizationId: string; userId: string; plan: string }) {
  if (!isPaid(input.plan)) throw new BillingRefused("That isn't one of the plans.");
  const state = await heldSubscription(sql, input.organizationId);
  if (!LIVE.includes(state.subscription_status)) throw new BillingRefused("Settle the payment first (Update card), then change the plan.");
  if (state.subscribed === input.plan) throw new BillingRefused("That's your plan already.");
  const [plan] = await withRetry(() => sql`select shown, provider_price_id from billing_plans where key = ${input.plan}`);
  if (!plan?.shown || !plan.provider_price_id) throw new BillingRefused("That plan isn't offered.");
  const subscription = await provider.changePlan(state.subscription_id, plan.provider_price_id);
  const result = await applyFromProvider(sql, subscription);
  await recordAction(sql, input.organizationId, "change", result.outcome, { by: input.userId, from: state.subscribed, to: input.plan, subscriptionId: state.subscription_id });
  return result;
}

/** Cancels at the end of the period paid for; work continues until then. */
export async function cancelPlan(sql: Sql, provider: BillingProvider, input: { organizationId: string; userId: string }) {
  const state = await heldSubscription(sql, input.organizationId);
  if (state.cancel_at) throw new BillingRefused("It's already set to end.");
  const subscription = await provider.cancelAtPeriodEnd(state.subscription_id);
  const result = await applyFromProvider(sql, subscription);
  await recordAction(sql, input.organizationId, "cancel", result.outcome, { by: input.userId, subscriptionId: state.subscription_id });
  return { ...result, endsAt: subscription.cancelAt ?? subscription.periodEnd };
}

/** Keeps a plan that was set to end. */
export async function keepPlan(sql: Sql, provider: BillingProvider, input: { organizationId: string; userId: string }) {
  const state = await heldSubscription(sql, input.organizationId);
  if (!state.cancel_at) throw new BillingRefused("Your plan isn't set to end.");
  const subscription = await provider.keep(state.subscription_id);
  const result = await applyFromProvider(sql, subscription);
  await recordAction(sql, input.organizationId, "keep", result.outcome, { by: input.userId, subscriptionId: state.subscription_id });
  return result;
}

/** The provider's page for this brand's card and invoices. */
export async function billingPortal(sql: Sql, provider: BillingProvider, organizationId: string) {
  const state = await billingState(sql, organizationId);
  if (!state.subscription_id) throw new BillingRefused("There's no plan to manage yet.");
  return provider.portalUrl(state.customer_id, state.subscription_id);
}

/**
 * Refunds a brand's latest payment in full and ends its subscription now,
 * which pauses its work (the owner, from the command line; see section 7
 * of the plan for the policy).
 */
export async function refund(sql: Sql, provider: BillingProvider, input: { organizationId: string; reason: string; by: string }) {
  const state = await billingState(sql, input.organizationId);
  if (!state.subscription_id) throw new BillingRefused("That brand has no subscription.");
  const reason = input.reason.trim();
  if (reason.length < 3) throw new BillingRefused("Give a reason (it goes to Paddle).");
  const done = await provider.refundLatest(state.subscription_id, reason);
  const result = await applyFromProvider(sql, done.subscription);
  await recordAction(sql, input.organizationId, "refund", `refund ${done.status}; ${result.outcome}`, {
    by: input.by,
    reason,
    adjustmentId: done.adjustmentId,
    transactionId: done.transactionId,
    subscriptionId: state.subscription_id,
  });
  return { ...done, result };
}

/** Asks the provider for each subscription we know, in case a notice was missed (daily). */
export async function syncSubscriptions(sql: Sql, provider: BillingProvider, log: (line: string) => void = () => {}) {
  if (!provider.configured) return { checked: 0, changed: 0 };
  const rows = await withRetry(() => sql`
    select organization_id, subscription_id, status, plan, cancel_at from billing_subscriptions
    where status <> 'canceled' or updated_at > now() - interval '3 days'`);
  let changed = 0;
  for (const row of rows) {
    try {
      const subscription = await provider.getSubscription(row.subscription_id);
      if (!subscription) {
        log(`  ${row.subscription_id}: not found at the provider`);
        continue;
      }
      const result = await applyFromProvider(sql, subscription);
      const [after] = await withRetry(() => sql`select status, plan, cancel_at from billing_subscriptions where organization_id = ${row.organization_id}`);
      const moved = after && (after.status !== row.status || after.plan !== row.plan || String(after.cancel_at) !== String(row.cancel_at));
      if (moved) {
        changed++;
        await recordAction(sql, row.organization_id, "sync", result.outcome, { subscriptionId: row.subscription_id, was: { status: row.status, plan: row.plan } });
      }
      log(`  ${row.subscription_id}: ${result.outcome}${moved ? " (changed)" : ""}`);
    } catch (error) {
      log(`  ${row.subscription_id}: ${(error as Error).message}`);
    }
  }
  return { checked: rows.length, changed };
}

/* ---------- Several sites under one plan ---------- */

/**
 * Adds a site to a brand's plan: a brand of its own, with an empty
 * workspace on the same plan, set up in the same four steps before its
 * first run. The caller has checked, as the user, that they manage the
 * paying brand's billing. The person becomes its client admin; the
 * agency's own people see it as they see any brand.
 */
export async function addSite(sql: Sql, input: { organizationId: string; name: string; website: string }, actor: Actor): Promise<{ id: string; slug: string }> {
  const name = input.name.replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 80) throw new BillingRefused("Give the site's brand a name of 2 to 80 characters.");
  let website: string;
  let domain: string;
  try {
    const url = new URL(/^https?:\/\//i.test(input.website.trim()) ? input.website.trim() : `https://${input.website.trim()}`);
    if (!/^https?:$/.test(url.protocol) || !url.hostname.includes(".") || url.username || url.password || url.port) throw new Error("not a site");
    website = url.origin;
    domain = domainOf(website);
  } catch {
    throw new BillingRefused("That doesn't look like a website's address. Write it like example.com.");
  }
  const added = await inTransaction(sql, async (tx) => {
    // The paying brand's row is held, so two sites added at once can't both take the last place.
    const [main] = await tx`
      select w.plan, w.status, w.covered_by, s.status as subscription_status
      from workspaces w left join billing_subscriptions s on s.organization_id = w.organization_id
      where w.organization_id = ${input.organizationId} for update of w`;
    if (!main) throw new BillingRefused("That brand doesn't exist.");
    if (main.covered_by) throw new BillingRefused("Add sites from the one that pays for the plan.");
    if (!isPaid(main.plan) || !LIVE.includes(main.subscription_status)) throw new BillingRefused("Other sites can be added once the plan is paid for.");
    const { sites } = await paidPlanLimits(tx, main.plan);
    const [{ count }] = await tx`select count(*)::int as count from workspaces where covered_by = ${input.organizationId}`;
    if (count + 1 >= sites) {
      throw new BillingRefused(sites === 1 ? "Your plan covers one site. Pro covers up to 3." : `Your plan covers ${sites} sites, and ${count + 1} are set up. Write to us if you need more.`);
    }
    const taken = await tx`select website from organizations where kind in ('client', 'agency') and website is not null`;
    if (taken.some((org) => { try { return domainOf(org.website) === domain; } catch { return false; } })) throw new BillingRefused(`That website already has an account on ${instance.name}.`);
    const slug = await freeSlug(tx, name);
    const [org] = await tx`insert into organizations (slug, name, kind, website, origin) values (${slug}, ${name}, 'client', ${website}, 'added-site') returning id, kind, website`;
    await ensureWorkspace(tx, org, { plan: main.plan });
    await tx`update workspaces set covered_by = ${input.organizationId} where organization_id = ${org.id}`;
    if (!actor.byAgency) {
      await tx`insert into organization_members (organization_id, user_id, role) values (${org.id}, ${actor.userId}, 'client_admin') on conflict (organization_id, user_id) do nothing`;
    }
    return { id: org.id as string, slug };
  });
  await record(sql, input.organizationId, actor, "site", null, { added: name, website });
  return added;
}

/* ---------- The billing page ---------- */

export type OfferedPlan = Pick<PlanSetting, "key" | "name" | "summary" | "priceCents" | "regularPriceCents" | "currency" | "limits"> & {
  /** It has a price at the provider: it can be paid for. */
  buyable: boolean;
};

export type BillingScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  plan: PlanKey | null;
  paused: boolean;
  pausedBy: "staff" | "billing" | null;
  trial: { setupDone: boolean; state: TrialState } | null;
  subscription: { plan: PaidPlan; status: SubscriptionStatus; periodEnd: Date | null; cancelAt: Date | null } | null;
  /** The plans offered, each with its limits. */
  plans: OfferedPlan[];
  /** Why a plan can't be bought now, or null. */
  cantBuy: string | null;
  checkout: CheckoutScript | null;
  /** When the client asked for this server to manage the brand, or null. */
  handoverRequestedAt: Date | null;
  /** This period's work against the plan's numbers, or null without a workspace. */
  usage: Usage | null;
  /** The plan shown as the one most brands choose. */
  recommended: PaidPlan;
  /** The sites on this plan that the person may open, and how many it covers; null unless this brand pays for a plan with several. */
  sites: { covers: number; used: number; open: { slug: string; name: string }[] } | null;
  /** This brand's plan is paid for by another: its name when the person may open it. */
  coveredBy: { slug: string | null; name: string | null } | null;
};

export type Usage = {
  /** Where the period starts: the paid month's, the trial's, or the calendar month's. */
  since: Date;
  /** Articles first written since then. */
  articles: number;
  /** New articles a month on the plan (null: it sets no number). */
  articlesOf: number | null;
  /** Questions each check asks, and how many it may. */
  questions: number;
  questionLimit: number | null;
  /** The latest check's time, if any. */
  lastCheck: string | null;
  /** Pages the latest audit read, and how many it may. */
  pages: number | null;
  pageLimit: number | null;
};

/** The period's work, read from the workspace: articles first written since `since`, the questions asked, the last check and the last audit. */
export function usageOf(dir: string, since: Date, limits: Limits | null, lastCheck: string | null): Usage {
  for (const file of ["plan.json", "content", "questions.yaml", "audit"]) noLinks(dir, file);
  const articles = articlesSince(dir, since);
  const audit = latestAudit(dir);
  return {
    since,
    articles,
    articlesOf: limits ? limits.articlesPerMonth : null,
    questions: Math.min(loadWorkspace(dir).questions.filter((question) => !question.paused).length, limits?.questions ?? Infinity),
    questionLimit: limits?.questions ?? null,
    lastCheck,
    pages: audit ? audit.result.pagesAudited : null,
    pageLimit: limits?.audit ? limits.crawlPages : null,
  };
}

/** A month before a paid period's end: where it started. */
function monthBefore(end: Date) {
  const start = new Date(end);
  start.setUTCMonth(start.getUTCMonth() - 1);
  return start;
}

/** The billing page, read as the signed-in user: only the brand's client admins and the owner see it. */
export async function loadBillingScreen(sql: Sql, slug: string, provider: BillingProvider): Promise<BillingScreen | null> {
  // One flight: the brand and the rest, found by its address. Row level security applies to each, and nothing is
  // used unless the brand row says this person manages its billing.
  const [found, [workspace], [subscription], offered, others] = await Promise.all([
    screenOrg(sql, slug),
    sql`select w.plan, w.status, w.paused_by, w.setup_done_at, w.trial_started_at, w.trial_written_before, w.handover_requested_at, w.covered_by, m.slug as payer_slug, m.name as payer_name,
               (select count(*)::int from public.plan_sites(w.organization_id)) as sites
        from workspaces w left join organizations m on m.id = w.covered_by join organizations o on o.id = w.organization_id where o.slug = ${slug}`,
    sql`select s.plan, s.status, s.current_period_end, s.cancel_at
        from billing_subscriptions s join organizations o on o.id = s.organization_id where o.slug = ${slug}`,
    offeredPlans(sql),
    sql`select s.slug, s.name from workspaces w join organizations o on o.id = w.covered_by join organizations s on s.id = w.organization_id where o.slug = ${slug} order by w.created_at`,
  ]);
  if (!found || !found.rights.billing) return null;
  const { org, rights, dir } = found;
  const plans: OfferedPlan[] = offered.map((plan) => ({
    key: plan.key,
    name: plan.name,
    summary: plan.summary,
    priceCents: plan.priceCents,
    regularPriceCents: plan.regularPriceCents,
    currency: plan.currency,
    limits: plan.limits,
    buyable: Boolean(plan.providerPriceId),
  }));
  const trial = org.plan === "trial" && hasWorkspace(org.id)
    ? { setupDone: Boolean(workspace?.setup_done_at), state: trialState(dir, workspace?.trial_started_at ? new Date(workspace.trial_started_at) : null, new Date(), workspace?.trial_written_before ?? 0) }
    : null;
  const cantBuy = !provider.configured
    ? "Payments open soon."
    : org.kind !== "client" || !org.plan
      ? "This brand can't be put on a plan here."
      : org.plan === "managed"
        ? `Your plan is managed by ${instance.name} and invoiced separately.`
        : workspace?.covered_by
          ? "Another of your sites pays for this one's plan. Change it there."
        : trial && !trial.setupDone
          ? "Finish setup first, then choose a plan."
          : null;
  // The second flight: the plan's numbers, for this period's work against them.
  const limits = org.plan && hasWorkspace(org.id) ? await limitsFor(sql, org.id, org.plan) : null;
  const periodEnd = subscription?.current_period_end ? new Date(subscription.current_period_end) : null;
  const now = new Date();
  const since =
    subscription && subscription.status !== "canceled" && periodEnd
      ? monthBefore(periodEnd)
      : trial?.state.startedAt ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return {
    org,
    rights,
    plan: org.plan,
    paused: org.paused,
    pausedBy: (workspace?.paused_by as "staff" | "billing" | null) ?? null,
    trial,
    subscription: subscription
      ? { plan: subscription.plan, status: subscription.status, periodEnd: subscription.current_period_end ? new Date(subscription.current_period_end) : null, cancelAt: subscription.cancel_at ? new Date(subscription.cancel_at) : null }
      : null,
    plans,
    cantBuy,
    checkout: provider.checkout,
    handoverRequestedAt: workspace?.handover_requested_at ? new Date(workspace.handover_requested_at) : null,
    usage: hasWorkspace(org.id) ? usageOf(dir, since, limits, found.summary?.latest?.at ?? null) : null,
    recommended: "growth",
    sites:
      limits && limits.sites > 1 && !workspace?.covered_by && subscription && LIVE.includes(subscription.status)
        ? { covers: limits.sites, used: Number(workspace?.sites ?? 1), open: others.map((site) => ({ slug: site.slug as string, name: site.name as string })) }
        : null,
    coveredBy: workspace?.covered_by ? { slug: (workspace.payer_slug as string | null) ?? null, name: (workspace.payer_name as string | null) ?? null } : null,
  };
}

/** Whether a brand's subscription still holds (for the staff pause command and the home page). */
export function subscriptionHolds(status: string | null | undefined) {
  return Boolean(status && HELD.includes(status as SubscriptionStatus));
}

/* ---------- Admin → Plans (the owner) ---------- */

export type PlansAdmin = {
  plans: PlanSetting[];
  subscriptions: { slug: string; name: string; plan: PaidPlan; status: SubscriptionStatus; periodEnd: Date | null; cancelAt: Date | null; workspace: string | null }[];
  events: { at: Date; type: string; outcome: string; slug: string | null }[];
  configured: boolean;
  environment: string | null;
};

/** Read as the signed-in user: the subscriptions and notices are the owner's to see (row level security), so other staff see none. */
export async function loadPlansAdmin(sql: Sql, provider: BillingProvider): Promise<PlansAdmin> {
  const [plans, subscriptions, events] = await Promise.all([
    listPlans(sql),
    sql`
      select o.slug, o.name, s.plan, s.status, s.current_period_end, s.cancel_at, w.status as workspace, w.paused_by
      from billing_subscriptions s join organizations o on o.id = s.organization_id left join workspaces w on w.organization_id = s.organization_id
      order by s.updated_at desc limit 200`,
    sql`
      select e.received_at, e.event_type, e.outcome, o.slug
      from billing_events e left join organizations o on o.id = e.organization_id
      order by e.received_at desc limit 50`,
  ]);
  return {
    plans,
    subscriptions: subscriptions.map((row) => ({
      slug: row.slug,
      name: row.name,
      plan: row.plan,
      status: row.status,
      periodEnd: row.current_period_end ? new Date(row.current_period_end) : null,
      cancelAt: row.cancel_at ? new Date(row.cancel_at) : null,
      workspace: row.workspace === "paused" ? `paused by ${row.paused_by ?? "staff"}` : row.workspace,
    })),
    events: events.map((row) => ({ at: new Date(row.received_at), type: row.event_type, outcome: row.outcome, slug: row.slug ?? null })),
    configured: provider.configured,
    environment: provider.checkout?.environment ?? null,
  };
}
