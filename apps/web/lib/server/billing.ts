import type { BillingProvider } from "@/hosted/billing.ts";
import { paddleFromEnv } from "@/hosted/paddle.ts";
import { asViewer, type Viewer } from "./auth";

/* The payment provider for this server (Paddle, from its environment). */
let provider: BillingProvider | null = null;
export function billingProvider(): BillingProvider {
  provider ??= paddleFromEnv();
  return provider;
}

/** True only for the agency's owner, asked of the database as the signed-in user. */
export async function isOwner(viewer: Viewer) {
  const [row] = await asViewer(viewer, (sql) => sql`select public.agency_role() as role`);
  return row?.role === "owner";
}
