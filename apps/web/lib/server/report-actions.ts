"use server";

import { redirect } from "next/navigation";
import { screenOrg } from "@/hosted/drafts.ts";
import { limitsFor } from "@/hosted/plans.ts";
import { CHOICE_NAMES, createShare, isClientAdmin, saveEmailChoice, ShareRefused, withdrawShare } from "@/hosted/tracking.ts";
import type { PlanKey } from "@/hosted/workspaces.ts";
import { asViewer, requireViewer } from "./auth";
import { db } from "./db";
import { draftOrg } from "./draft-gate";

/* ---------------------------------------------------------------
   Sharing and emails, from the browser: share one report by a link,
   withdraw a link (Visibility's share panel), and choose the
   emails after a check (Settings → Notifications).

   Sharing asks the database, as the signed-in user, for
   can_plan_content (the brand's client admins and managers); the
   emails, whether they are one of the brand's client admins, and only
   ever change their own choice. The server writes only after that, by
   the id the database returned. Every form works without JavaScript.
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;
const CHECK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

const field = (formData: FormData, name: string, max = 200) => String(formData.get(name) ?? "").trim().slice(0, max);

function slugFrom(formData: FormData) {
  const slug = field(formData, "slug", 80);
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  return slug;
}

/** Back to Visibility as it was drawn, the share panel open, with a notice. */
function back(slug: string, formData: FormData, notice: string): never {
  const params = new URLSearchParams();
  const check = field(formData, "check", 80);
  if (CHECK_ID.test(check)) params.set("check", check);
  for (const name of CHOICE_NAMES) {
    const value = field(formData, name, 120);
    if (value) params.set(name, value);
  }
  params.set("panel", "share");
  params.set("notice", notice);
  redirect(`/portal/${slug}/visibility?${params.toString()}`);
}

/** Back to Settings → Notifications, with a notice. */
function backToNotifications(slug: string, notice: string): never {
  redirect(`/portal/${slug}/settings/notifications?notice=${encodeURIComponent(notice)}`);
}

function friendly(error: unknown) {
  if (error instanceof ShareRefused) return error.message;
  if (error instanceof Error && error.message === "Not allowed") return "You don't have permission to do that.";
  console.error(error);
  return "Something went wrong. Try again in a minute.";
}

/** A read-only link to the report as drawn now (its check, period and filters), for 30 days. */
export async function createShareAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const [row] = await db()`select plan from workspaces where organization_id = ${org.id}`;
    const limits = await limitsFor(db(), org.id, ((row?.plan as PlanKey | null) ?? "free_check") as PlanKey);
    await createShare(
      db(),
      org.id,
      field(formData, "check", 80),
      Object.fromEntries(CHOICE_NAMES.map((name) => [name, field(formData, name, 120) || null])),
      limits,
      viewer.userId,
    );
    notice = "Link made. Anyone with it can read this report, and nothing else, for 30 days, unless you withdraw it.";
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, formData, notice);
}

export async function withdrawShareAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const done = await withdrawShare(db(), org.id, field(formData, "token", 80), viewer.userId);
    notice = done ? "Link withdrawn: it no longer opens the report." : "That link had already ended.";
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, formData, notice);
}

/** The signed-in client admin's own emails after a check, for this brand. */
export async function saveReportEmailsAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/settings/notifications`);
  let notice: string;
  try {
    const organizationId = await asViewer(viewer, async (sql) => {
      const found = await screenOrg(sql, slug);
      return found && (await isClientAdmin(sql, found.org.id)) ? found.org.id : null;
    });
    if (!organizationId) throw new Error("Not allowed");
    const choice = { summary: formData.get("summary") === "on", alerts: formData.get("alerts") === "on", drafts: formData.get("drafts") === "on", weekly: formData.get("weekly") === "on" };
    await saveEmailChoice(db(), organizationId, viewer.userId, choice);
    const afterCheck = choice.summary
      ? "the summary after each check"
      : choice.alerts
        ? "an email after a check only when something changes, once a day at most"
        : "no emails after a check";
    notice = `Saved: ${afterCheck}, ${choice.drafts ? "an email when a draft is ready for you" : "no email when a draft is ready"}, and ${choice.weekly ? "your week on Mondays" : "no weekly email"}.`;
  } catch (error) {
    notice = friendly(error);
  }
  backToNotifications(slug, notice);
}
