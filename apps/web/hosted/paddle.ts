import { createHmac, timingSafeEqual } from "node:crypto";
import { loadEnv } from "./lib/env.ts";
import type { BillingEvent, BillingProvider, ProviderSubscription, ProviderTransaction, SubscriptionStatus } from "./billing.ts";

/* ---------------------------------------------------------------
   Paddle (Billing API v1), behind the BillingProvider interface in
   billing.ts: the only file that knows Paddle's addresses, ids, payloads
   and signatures. Moving to another provider means another file like
   this one.

   - The server makes each checkout as a Paddle transaction, carrying the
     brand, plan and checkout it is for (custom_data); Paddle copies that
     to the subscription it creates. The browser only opens it (Paddle.js).
   - Notices (webhooks) count only with a valid Paddle-Signature: an
     HMAC-SHA256 of "<ts>:<body>" with the notification secret, within
     five minutes of its time.
   - Keys come from this server's environment: PADDLE_API_KEY,
     PADDLE_CLIENT_TOKEN (the browser's, for Paddle.js), PADDLE_WEBHOOK_SECRET
     and PADDLE_ENVIRONMENT (sandbox unless "production").
   --------------------------------------------------------------- */

const id = (prefix: string) => new RegExp(`^${prefix}_[a-z0-9]{26}$`);
export const PADDLE_ID = {
  price: id("pri"),
  product: id("pro"),
  subscription: id("sub"),
  customer: id("ctm"),
  transaction: id("txn"),
  event: id("evt"),
  adjustment: id("adj"),
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES: SubscriptionStatus[] = ["active", "trialing", "past_due", "paused", "canceled"];
const SIGNATURE_TOLERANCE_S = 300;

export class PaddleError extends Error {
  status: number;
  code: string | null;
  constructor(message: string, status: number, code: string | null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type PaddleConfig = {
  apiKey: string | null;
  clientToken: string | null;
  webhookSecret: string | null;
  environment: "sandbox" | "production";
  /** Stands in for the network in tests. */
  fetcher?: typeof fetch;
};

/* eslint-disable @typescript-eslint/no-explicit-any -- Paddle's JSON, read field by field and checked */
const date = (value: unknown) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? new Date(value) : null);
const text = (value: unknown, pattern?: RegExp) => (typeof value === "string" && (!pattern || pattern.test(value)) ? value : null);

function subscriptionFrom(data: any): ProviderSubscription | null {
  const subscriptionId = text(data?.id, PADDLE_ID.subscription);
  const customerId = text(data?.customer_id, PADDLE_ID.customer);
  const status = STATUSES.find((item) => item === data?.status);
  if (!subscriptionId || !customerId || !status) return null;
  const items: any[] = Array.isArray(data.items) ? data.items : [];
  const item = items.find((entry) => entry?.status !== "inactive") ?? items[0];
  return {
    id: subscriptionId,
    customerId,
    status,
    priceId: text(item?.price?.id, PADDLE_ID.price),
    organizationId: text(data.custom_data?.organization_id, UUID),
    periodEnd: date(data.current_billing_period?.ends_at),
    cancelAt: data.scheduled_change?.action === "cancel" ? date(data.scheduled_change.effective_at) : null,
    updatedAt: date(data.updated_at) ?? date(data.created_at) ?? new Date(0),
  };
}

function transactionFrom(data: any): ProviderTransaction | null {
  const transactionId = text(data?.id, PADDLE_ID.transaction);
  if (!transactionId) return null;
  const items: any[] = Array.isArray(data.items) ? data.items : [];
  return {
    id: transactionId,
    status: text(data.status) ?? "unknown",
    customerId: text(data.customer_id, PADDLE_ID.customer),
    subscriptionId: text(data.subscription_id, PADDLE_ID.subscription),
    organizationId: text(data.custom_data?.organization_id, UUID),
    checkoutId: text(data.custom_data?.checkout, UUID),
    priceId: text(items[0]?.price?.id ?? items[0]?.price_id, PADDLE_ID.price),
  };
}

function eventFrom(body: any): BillingEvent | null {
  const eventId = text(body?.event_id, PADDLE_ID.event);
  const type = text(body?.event_type, /^[a-z_]+\.[a-z_]+$/);
  if (!eventId || !type) return null;
  const data = body.data;
  return {
    id: eventId,
    type,
    occurredAt: date(body.occurred_at),
    subscription: type.startsWith("subscription.") ? subscriptionFrom(data) : null,
    transaction: type.startsWith("transaction.") ? transactionFrom(data) : null,
    adjustment: type.startsWith("adjustment.") && text(data?.id, PADDLE_ID.adjustment)
      ? {
          id: data.id,
          action: text(data.action) ?? "unknown",
          status: text(data.status) ?? "unknown",
          transactionId: text(data.transaction_id, PADDLE_ID.transaction),
          subscriptionId: text(data.subscription_id, PADDLE_ID.subscription),
        }
      : null,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The Paddle-Signature header for a body (tests sign their notices with this, as Paddle does). */
export function paddleSignature(secret: string, raw: string, at = new Date()) {
  const ts = Math.floor(at.getTime() / 1000);
  return `ts=${ts};h1=${createHmac("sha256", secret).update(`${ts}:${raw}`).digest("hex")}`;
}

export function paddle(config: PaddleConfig): BillingProvider {
  const base = config.environment === "production" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com";
  const fetcher = config.fetcher ?? fetch;

  async function call<T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
    if (!config.apiKey) throw new PaddleError("Payments aren't set up on this server yet (PADDLE_API_KEY).", 503, null);
    const response = await fetcher(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json", "Paddle-Version": "1" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await response.json().catch(() => null)) as { data?: T; error?: { code?: string; detail?: string } } | null;
    if (!response.ok) throw new PaddleError(json?.error?.detail ?? `Paddle answered ${response.status}.`, response.status, json?.error?.code ?? null);
    return json?.data as T;
  }
  const subscriptionOrThrow = (data: unknown) => {
    const subscription = subscriptionFrom(data);
    if (!subscription) throw new PaddleError("Paddle returned a subscription this server can't read.", 502, null);
    return subscription;
  };
  const checkId = (value: string, pattern: RegExp, what: string) => {
    if (!pattern.test(value)) throw new PaddleError(`That isn't a Paddle ${what} id.`, 400, null);
    return value;
  };

  return {
    name: "paddle",
    configured: Boolean(config.apiKey && config.clientToken),
    checkout: config.clientToken ? { script: "https://cdn.paddle.com/paddle/v2/paddle.js", environment: config.environment, token: config.clientToken } : null,

    async createCheckout({ priceId, organizationId, plan, checkoutId }) {
      const data = await call<{ id: string }>("POST", "/transactions", {
        items: [{ price_id: checkId(priceId, PADDLE_ID.price, "price"), quantity: 1 }],
        custom_data: { organization_id: organizationId, plan, checkout: checkoutId },
      });
      return { transactionId: checkId(String(data?.id), PADDLE_ID.transaction, "transaction") };
    },
    async getTransaction(transactionId) {
      try {
        return transactionFrom(await call("GET", `/transactions/${checkId(transactionId, PADDLE_ID.transaction, "transaction")}`));
      } catch (error) {
        if (error instanceof PaddleError && error.status === 404) return null;
        throw error;
      }
    },
    async getSubscription(subscriptionId) {
      try {
        return subscriptionFrom(await call("GET", `/subscriptions/${checkId(subscriptionId, PADDLE_ID.subscription, "subscription")}`));
      } catch (error) {
        if (error instanceof PaddleError && error.status === 404) return null;
        throw error;
      }
    },
    async changePlan(subscriptionId, priceId) {
      return subscriptionOrThrow(
        await call("PATCH", `/subscriptions/${checkId(subscriptionId, PADDLE_ID.subscription, "subscription")}`, {
          items: [{ price_id: checkId(priceId, PADDLE_ID.price, "price"), quantity: 1 }],
          proration_billing_mode: "prorated_immediately",
        }),
      );
    },
    async cancelAtPeriodEnd(subscriptionId) {
      return subscriptionOrThrow(await call("POST", `/subscriptions/${checkId(subscriptionId, PADDLE_ID.subscription, "subscription")}/cancel`, { effective_from: "next_billing_period" }));
    },
    async keep(subscriptionId) {
      return subscriptionOrThrow(await call("PATCH", `/subscriptions/${checkId(subscriptionId, PADDLE_ID.subscription, "subscription")}`, { scheduled_change: null }));
    },
    async portalUrl(customerId, subscriptionId) {
      const data = await call<{ urls?: { general?: { overview?: string } } }>("POST", `/customers/${checkId(customerId, PADDLE_ID.customer, "customer")}/portal-sessions`, {
        subscription_ids: [checkId(subscriptionId, PADDLE_ID.subscription, "subscription")],
      });
      const url = data?.urls?.general?.overview;
      if (!url || !/^https:\/\/[^/]*paddle\.(com|io)\//.test(url)) throw new PaddleError("Paddle didn't return a billing page.", 502, null);
      return url;
    },
    async refundLatest(subscriptionId, reason) {
      const sub = checkId(subscriptionId, PADDLE_ID.subscription, "subscription");
      const paid = await call<{ id: string }[]>("GET", `/transactions?subscription_id=${sub}&status=completed&order_by=billed_at[DESC]&per_page=1`);
      const transactionId = Array.isArray(paid) && paid[0] ? checkId(String(paid[0].id), PADDLE_ID.transaction, "transaction") : null;
      if (!transactionId) throw new PaddleError("There's no completed payment to refund.", 404, null);
      const adjustment = await call<{ id: string; status: string }>("POST", "/adjustments", { action: "refund", type: "full", transaction_id: transactionId, reason: reason.slice(0, 200) });
      const subscription = subscriptionOrThrow(await call("POST", `/subscriptions/${sub}/cancel`, { effective_from: "immediately" }));
      return { adjustmentId: String(adjustment?.id), status: String(adjustment?.status), transactionId, subscription };
    },
    async createPrice({ name, description, amountCents, currency }) {
      const product = await call<{ id: string }>("POST", "/products", { name, description, tax_category: "saas" });
      const price = await call<{ id: string }>("POST", "/prices", {
        product_id: checkId(String(product?.id), PADDLE_ID.product, "product"),
        description: `${name}, monthly`,
        unit_price: { amount: String(amountCents), currency_code: currency },
        billing_cycle: { interval: "month", frequency: 1 },
        quantity: { minimum: 1, maximum: 1 },
      });
      return checkId(String(price?.id), PADDLE_ID.price, "price");
    },
    async getPrice(priceId) {
      const data = await call<{ unit_price?: { amount?: string; currency_code?: string }; billing_cycle?: { interval?: string; frequency?: number } | null; status?: string }>(
        "GET",
        `/prices/${checkId(priceId, PADDLE_ID.price, "price")}`,
      );
      return {
        amountCents: Number(data?.unit_price?.amount ?? NaN),
        currency: String(data?.unit_price?.currency_code ?? ""),
        monthly: data?.billing_cycle?.interval === "month" && data.billing_cycle.frequency === 1,
        active: data?.status !== "archived",
      };
    },

    verifyWebhook(raw, header, now = new Date()) {
      if (!config.webhookSecret || !header || raw.length > 1_000_000) return null;
      const parts = header.split(";").map((part) => part.trim().split("="));
      const ts = parts.find(([key]) => key === "ts")?.[1] ?? "";
      const signatures = parts.filter(([key]) => key === "h1").map(([, value]) => value ?? "");
      if (!/^\d{9,12}$/.test(ts) || Math.abs(now.getTime() / 1000 - Number(ts)) > SIGNATURE_TOLERANCE_S) return null;
      const expected = createHmac("sha256", config.webhookSecret).update(`${ts}:${raw}`).digest();
      if (!signatures.some((signature) => /^[0-9a-f]{64}$/.test(signature) && timingSafeEqual(Buffer.from(signature, "hex"), expected))) return null;
      try {
        return eventFrom(JSON.parse(raw));
      } catch {
        return null;
      }
    },
  };
}

/** Paddle as this server's environment sets it up. */
export function paddleFromEnv(fetcher?: typeof fetch): BillingProvider {
  loadEnv();
  const value = (name: string) => process.env[name]?.trim() || null;
  return paddle({
    apiKey: value("PADDLE_API_KEY"),
    clientToken: value("PADDLE_CLIENT_TOKEN"),
    webhookSecret: value("PADDLE_WEBHOOK_SECRET"),
    environment: value("PADDLE_ENVIRONMENT") === "production" ? "production" : "sandbox",
    fetcher,
  });
}
