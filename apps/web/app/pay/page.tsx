import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { screenOrg } from "@/hosted/drafts.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";
import { db } from "@/lib/server/db";

export const metadata: Metadata = { title: "Payment", robots: { index: false, follow: false } };

/* Paddle's default payment link (set in Paddle: Checkout → Checkout
   settings, as https://<site>/pay). A link Paddle sends carries
   ?_ptxn=<transaction>: this opens it on the brand's Billing page, for
   someone who manages that brand's billing. Anyone else gets a 404. */
export default async function PayPage({ searchParams }: PageProps<"/pay">) {
  const { _ptxn } = await searchParams;
  const transaction = typeof _ptxn === "string" && /^txn_[a-z0-9]{26}$/.test(_ptxn) ? _ptxn : null;
  if (!transaction) notFound();
  const viewer = await requireViewer(`/pay?_ptxn=${transaction}`);
  const [checkout] = await db()`
    select o.slug from billing_checkouts c join organizations o on o.id = c.organization_id where c.transaction_id = ${transaction}`;
  if (!checkout) notFound();
  const found = await asViewer(viewer, (sql) => screenOrg(sql, checkout.slug));
  if (!found?.rights.billing) notFound();
  redirect(`/portal/${found.org.slug}/settings/billing?_ptxn=${transaction}`);
}
