"use server";

import { redirect } from "next/navigation";
import { DraftRefused } from "@/hosted/drafts.ts";
import { refreshResults } from "@/hosted/results.ts";
import { WorkspaceAccessError, WorkspaceBusy } from "@/hosted/workspaces.ts";
import { requireViewer } from "./auth";
import { db } from "./db";
import { draftOrg } from "./draft-gate";

/* ---------------------------------------------------------------
   Results, from the browser: Update, the kit's proof
   worked out now, as the daily job does after its run (free: no AI).

   It first asks the database, as the signed-in user, for
   can_plan_content (the brand's client admins and managers, and
   staff); the server then works it out under the workspace's lock, by
   the id the database returned, and records who did it. The form works
   without JavaScript, and goes back to Results.
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;

function friendly(error: unknown) {
  if (error instanceof DraftRefused) return error.message;
  if (error instanceof WorkspaceBusy) return "Your workspace is busy (a scheduled run or another change). Try again in a few minutes.";
  if (error instanceof WorkspaceAccessError) return "This workspace can't be changed from here right now. Please contact us.";
  if (error instanceof Error && error.message === "Not allowed") return "You don't have permission to do that.";
  console.error(error);
  return "Something went wrong. Try again in a minute.";
}

/** Update: the brand's results worked out now. Gate: plan. */
export async function refreshResultsAction(formData: FormData) {
  const slug = String(formData.get("slug") ?? "").trim().slice(0, 80);
  if (!SLUG.test(slug)) redirect("/portal");
  const viewer = await requireViewer(`/portal/${slug}/results`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const proof = await refreshResults(db(), org.id, org.actor);
    notice = `Up to date: ${proof.checks.length} check${proof.checks.length === 1 ? "" : "s"}, ${proof.published.length} published article${proof.published.length === 1 ? "" : "s"} followed.`;
  } catch (error) {
    notice = friendly(error);
  }
  redirect(`/portal/${slug}/results?notice=${encodeURIComponent(notice)}`);
}
