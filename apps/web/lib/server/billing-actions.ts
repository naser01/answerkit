"use server";

import { redirect } from "next/navigation";
import { addSite, BillingRefused, billingPortal, cancelPlan, changePlan, confirmCheckout, keepPlan, saveLimits, savePlanSetting, startCheckout } from "@/hosted/billing.ts";
import { sellsPlans } from "@/hosted/selling.ts";
import { PaddleError } from "@/hosted/paddle.ts";
import { requireViewer } from "./auth";
import { billingProvider, isOwner } from "./billing";
import { db } from "./db";
import { draftOrg } from "./draft-gate";
import { beginFirstSteps } from "./first-steps";
import { frameChanged } from "./frame";

/* ---------------------------------------------------------------
   Plans and payment, from the browser.

   Each action asks the database, as the signed-in user, whether they
   manage the brand's billing (can_manage_billing: its client admins and
   the owner), then works by the organization id the database returned.
   A plan changes only from what Paddle confirms (hosted/billing.ts);
   nothing the browser sends can set one. Plan settings are the owner's.
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;
const PLAN = /^[a-z]{2,20}$/;
const TRANSACTION = /^txn_[a-z0-9]{26}$/;

const field = (formData: FormData, name: string, max = 300) => String(formData.get(name) ?? "").trim().slice(0, max);

function slugOf(value: unknown) {
  const slug = String(value ?? "");
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  return slug;
}

function friendly(error: unknown) {
  if (error instanceof BillingRefused) return error.message;
  if (error instanceof Error && error.message === "Not allowed") return "You don't have permission to do that.";
  if (error instanceof PaddleError) {
    console.error(`paddle: ${error.status} ${error.code ?? ""} ${error.message}`);
    return error.status === 503 ? "Payments aren't open yet. Try again soon, or write to us." : "Our payment provider didn't accept that just now. Try again in a minute.";
  }
  console.error(error);
  return "Something went wrong. Try again in a minute.";
}

function back(slug: string, notice: string): never {
  frameChanged();
  redirect(`/portal/${slug}/settings/billing?notice=${encodeURIComponent(notice)}`);
}

/** Makes the checkout for a plan; the page then opens it with Paddle.js. */
export async function startCheckoutAction(slugValue: string, planValue: string): Promise<{ transactionId?: string; error?: string }> {
  if (!SLUG.test(String(slugValue ?? ""))) return { error: friendly(new Error("Not allowed")) };
  const slug = String(slugValue);
  // Signed out: to sign in (outside the try, so the redirect isn't caught).
  const viewer = await requireViewer(`/portal/${slug}/settings/billing`);
  try {
    const plan = String(planValue ?? "");
    if (!PLAN.test(plan)) throw new BillingRefused("That isn't one of the plans.");
    const org = await draftOrg(viewer, slug, "billing");
    const { transactionId } = await startCheckout(db(), billingProvider(), { organizationId: org.id, userId: viewer.userId, plan });
    return { transactionId };
  } catch (error) {
    return { error: friendly(error) };
  }
}

/** After Paddle's checkout says it's done: the server asks Paddle whether it was paid. */
export async function confirmCheckoutAction(slugValue: string, transactionValue: string): Promise<{ state?: "done" | "waiting"; error?: string }> {
  if (!SLUG.test(String(slugValue ?? ""))) return { error: friendly(new Error("Not allowed")) };
  const slug = String(slugValue);
  const viewer = await requireViewer(`/portal/${slug}/settings/billing`);
  try {
    const transactionId = String(transactionValue ?? "");
    if (!TRANSACTION.test(transactionId)) throw new BillingRefused("That isn't a payment of ours.");
    const org = await draftOrg(viewer, slug, "billing");
    const result = await confirmCheckout(db(), billingProvider(), { organizationId: org.id, transactionId });
    return { state: result.state };
  } catch (error) {
    return { error: friendly(error) };
  }
}

export async function changePlanAction(formData: FormData) {
  const slug = slugOf(field(formData, "slug", 80));
  const viewer = await requireViewer(`/portal/${slug}/settings/billing`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "billing");
    const result = await changePlan(db(), billingProvider(), { organizationId: org.id, userId: viewer.userId, plan: field(formData, "plan", 20) });
    notice = result.applied ? "Your plan is changed. Paddle charges or credits the difference." : "Paddle has the change; it shows here in a minute.";
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice);
}

export async function cancelPlanAction(formData: FormData) {
  const slug = slugOf(field(formData, "slug", 80));
  const viewer = await requireViewer(`/portal/${slug}/settings/billing`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "billing");
    const result = await cancelPlan(db(), billingProvider(), { organizationId: org.id, userId: viewer.userId });
    const day = result.endsAt ? result.endsAt.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "the end of the period";
    notice = `Your plan ends on ${day}. Work continues until then, and everything you have stays readable afterwards.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice);
}

export async function keepPlanAction(formData: FormData) {
  const slug = slugOf(field(formData, "slug", 80));
  const viewer = await requireViewer(`/portal/${slug}/settings/billing`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "billing");
    await keepPlan(db(), billingProvider(), { organizationId: org.id, userId: viewer.userId });
    notice = "Your plan continues.";
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice);
}

/** Opens Paddle's page for the card and invoices. */
export async function billingPortalAction(formData: FormData) {
  const slug = slugOf(field(formData, "slug", 80));
  const viewer = await requireViewer(`/portal/${slug}/settings/billing`);
  let url: string;
  try {
    const org = await draftOrg(viewer, slug, "billing");
    url = await billingPortal(db(), billingProvider(), org.id);
  } catch (error) {
    back(slug, friendly(error));
  }
  redirect(url);
}

/** Another site on the plan (Pro): its own brand and workspace, set up in the welcome steps before its first run. */
export async function addSiteAction(formData: FormData) {
  const slug = slugOf(field(formData, "slug", 80));
  const viewer = await requireViewer(`/portal/${slug}/settings/billing`);
  let added: { id: string; slug: string };
  try {
    const org = await draftOrg(viewer, slug, "billing");
    added = await addSite(db(), { organizationId: org.id, name: field(formData, "name", 80), website: field(formData, "website", 200) }, org.actor);
  } catch (error) {
    back(slug, friendly(error));
  }
  beginFirstSteps(added.slug, added.id);
  frameChanged();
  redirect(`/portal/${added.slug}/welcome?reading=1`);
}

const cents = (value: string) => {
  if (!value) return null;
  const number = Number(value.replace(/[$,\s]/g, ""));
  return Number.isFinite(number) ? Math.round(number * 100) : NaN;
};
const whole = (value: string) => (value === "" ? undefined : Number(value));

/** One plan's settings, from Admin → Plans (the owner only). */
export async function savePlanSettingAction(formData: FormData) {
  const viewer = await requireViewer("/portal/admin/plans");
  const key = field(formData, "key", 20);
  let notice: string;
  try {
    if (!(await isOwner(viewer))) throw new Error("Not allowed");
    const run = Number(field(formData, "cap_run", 12));
    const month = Number(field(formData, "cap_month", 12));
    const limits = {
      questions: whole(field(formData, "questions", 6)),
      assistants: formData.getAll("assistants").map(String),
      answersPerQuestion: whole(field(formData, "answers", 2)),
      checks: field(formData, "checks", 10),
      perWeek: whole(field(formData, "per_week", 2)),
      fixes: formData.get("fixes") === "on",
      crawlPages: whole(field(formData, "crawl_pages", 5)),
      citedPages: whole(field(formData, "cited_pages", 4)),
      reportDays: whole(field(formData, "report_days", 4)),
      sites: whole(field(formData, "sites", 2)),
      places: whole(field(formData, "places", 2)),
      competitors: whole(field(formData, "competitors", 2)),
      answersPerMonth: whole(field(formData, "answers_month", 6)),
      articlesPerMonth: whole(field(formData, "articles_month", 3)),
      improvementsPerMonth: whole(field(formData, "improvements_month", 3)),
      rewritesPerMonth: whole(field(formData, "rewrites_month", 3)),
      caps: { perRunUsd: run, perMonthUsd: month },
    };
    // Without plans to sell the form has limits alone, and a price sent with it is ignored.
    const saved = !sellsPlans() ? await saveLimits(db(), key, limits, viewer.userId) : await savePlanSetting(
      db(),
      billingProvider(),
      {
        key,
        name: field(formData, "name", 60),
        summary: field(formData, "summary", 400),
        priceCents: cents(field(formData, "price", 20)) ?? NaN,
        regularPriceCents: cents(field(formData, "regular_price", 20)),
        shown: formData.get("shown") === "on",
        position: Number(field(formData, "position", 4) || 0),
        providerPriceId: field(formData, "price_id", 40) || null,
        limits,
      },
      viewer.userId,
    );
    notice = `${saved.name} saved${saved.shown || !sellsPlans() ? "" : " (hidden: not offered)"}.`;
  } catch (error) {
    notice = friendly(error);
  }
  redirect(`/portal/admin/plans?notice=${encodeURIComponent(notice)}#plan-${encodeURIComponent(key)}`);
}
