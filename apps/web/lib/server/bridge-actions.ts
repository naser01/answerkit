"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { handOver, makeConnectCode, requestHandover } from "@/hosted/bridge.ts";
import { DraftRefused, screenOrg } from "@/hosted/drafts.ts";
import { BillingRefused } from "@/hosted/billing.ts";
import { PAID_PLANS, type PaidPlan } from "@/hosted/plans.ts";
import { runWorkspace } from "@/hosted/runner.ts";
import { startTrial } from "@/hosted/signup.ts";
import { WorkspaceAccessError, WorkspaceBusy } from "@/hosted/workspaces.ts";
import { asViewer, requireViewer } from "./auth";
import { billingProvider, isOwner } from "./billing";
import { db } from "./db";
import { draftOrg } from "./draft-gate";
import { frameChanged } from "./frame";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   The bridge, from the browser.

   - makeConnectCodeAction: a brand's client admins and managers (the
     database decides, as them) get a one-time code for `answerkit
     connect`, shown once and never put in a URL.
   - startFromKitAction: the same people start the trial on a workspace
     that came from the kit (its questions are the kit's, so setup's
     editor isn't needed first).
   - requestHandoverAction: whoever manages the brand's billing asks for
     it to be managed by this server.
   - handOverAction: the owner only hands a brand over to Managed.
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const field = (formData: FormData, name: string, max = 300) => String(formData.get(name) ?? "").trim().slice(0, max);

function friendly(error: unknown) {
  if (error instanceof DraftRefused || error instanceof BillingRefused) return error.message;
  if (error instanceof WorkspaceBusy) return "The workspace is busy for a moment. Try again in a minute.";
  if (error instanceof WorkspaceAccessError) return "This workspace can't be changed from here right now. Please contact us.";
  if (error instanceof Error && error.message === "Not allowed") return "You don't have permission to do that.";
  console.error(error);
  return "Something went wrong. Try again in a minute.";
}

export type ConnectCodeState = { code?: string; command?: string; expiresAt?: string; error?: string };

export async function makeConnectCodeAction(slug: string): Promise<ConnectCodeState> {
  if (typeof slug !== "string" || !SLUG.test(slug)) return { error: "You don't have permission to do that." };
  const viewer = await requireViewer(`/portal/${slug}/welcome`);
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const made = await makeConnectCode(db(), org.id, viewer.userId);
    return { code: made.code, command: made.command, expiresAt: made.expiresAt.toISOString() };
  } catch (error) {
    return { error: friendly(error) };
  }
}

export async function startFromKitAction(formData: FormData) {
  const slug = field(formData, "slug", 80);
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  const viewer = await requireViewer(`/portal/${slug}/welcome`);
  let notice: string;
  let started = false;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    if (await startTrial(db(), org.id)) {
      started = true;
      after(async () => {
        const result = await runWorkspace(db(), org.id, { holder: "first run", waitMs: 60_000 });
        if (result.outcome !== "ran") console.error(`first run for ${slug}: ${result.outcome}, ${result.detail}`);
      });
    }
    notice = started ? "Your trial has started on your Answerkit workspace. The first run is working now: it takes a few minutes." : "It had started already.";
  } catch (error) {
    notice = friendly(error);
  }
  frameChanged();
  redirect(started ? `/portal/${slug}?notice=${encodeURIComponent(notice)}` : `/portal/${slug}/welcome?notice=${encodeURIComponent(notice)}`);
}

export async function requestHandoverAction(formData: FormData) {
  const slug = field(formData, "slug", 80);
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  const viewer = await requireViewer(`/portal/${slug}/settings/billing`);
  let notice: string;
  try {
    if (!instance.managed) throw new DraftRefused("Nobody manages brands on this server.");
    const org = await draftOrg(viewer, slug, "billing");
    const result = await requestHandover(db(), org.id, org.actor);
    notice = result.already ? "We have your request already. We'll be in touch within a working day." : "Thanks. We'll be in touch within a working day to talk it through. Nothing changes until you agree.";
  } catch (error) {
    notice = friendly(error);
  }
  redirect(`/portal/${slug}/settings/billing?notice=${encodeURIComponent(notice)}`);
}

export async function handOverAction(formData: FormData) {
  const slug = field(formData, "slug", 80);
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  const viewer = await requireViewer(`/portal/admin/brands/${slug}`);
  let notice: string;
  try {
    if (!(await isOwner(viewer))) throw new Error("Not allowed");
    const strategist = field(formData, "strategist", 40);
    const from = field(formData, "from", 20);
    if (!UUID.test(strategist)) throw new DraftRefused("Pick one of the agency's strategists.");
    if (from && !PAID_PLANS.includes(from as PaidPlan)) throw new DraftRefused("Pick a plan to keep writing as, or checks only.");
    const found = await asViewer(viewer, (sql) => screenOrg(sql, slug));
    if (!found) throw new Error("Not allowed");
    const result = await handOver(db(), billingProvider(), { organizationId: found.org.id, strategistId: strategist, from: (from || null) as PaidPlan | null, by: viewer.userId });
    const day = (date: Date) => date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    notice = `Handed over to Managed: ${result.cadence} checks, $${result.budgetUsd} a month.${result.endsAt ? ` Its Paddle plan ends on ${day(result.endsAt)}.` : ""}`;
  } catch (error) {
    notice = friendly(error);
  }
  redirect(`/portal/admin/brands/${slug}?notice=${encodeURIComponent(notice)}#handover`);
}
