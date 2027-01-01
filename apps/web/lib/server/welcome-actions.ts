"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { DraftRefused } from "@/hosted/drafts.ts";
import { waitForBrief } from "@/hosted/brief.ts";
import { startFirstAudit, waitForFirstAudit } from "@/hosted/first-audit.ts";
import { runWorkspace } from "@/hosted/runner.ts";
import { saveWelcomeStep, startTrial, type WelcomeInput, type WelcomeStep } from "@/hosted/signup.ts";
import { WorkspaceAccessError, WorkspaceBusy } from "@/hosted/workspaces.ts";
import { requireViewer } from "./auth";
import { db } from "./db";
import { draftOrg } from "./draft-gate";
import { frameChanged } from "./frame";

/* ---------------------------------------------------------------
   Getting started, from the browser: the four welcome
   steps, the site's first audit asked for by hand, and the trial's
   start.

   Each asks the database, as the signed-in user, for can_plan_content
   (the brand's client admins and managers) before the workspace is
   touched, by the id the database returned. A step saves whenever it's
   left (Next, Back, or a step in the progress line), so nothing typed
   is lost; Start my free trial saves the last step, starts the trial,
   and starts the first run after the reply, once the first audit has
   finished (so the run doesn't audit the site twice) and the site has
   been read for the brief (so the first article is written from it).
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;

const field = (formData: FormData, name: string, max = 300) => String(formData.get(name) ?? "").trim().slice(0, max);
const all = (formData: FormData, name: string, max = 300) =>
  formData
    .getAll(name)
    .map((value) => String(value).trim().slice(0, max))
    .filter(Boolean)
    .slice(0, 300);

function friendly(error: unknown) {
  if (error instanceof DraftRefused) return error.message;
  if (error instanceof WorkspaceBusy) return "Your workspace is busy for a moment. Try again in a minute.";
  if (error instanceof WorkspaceAccessError) return "This workspace can't be changed from here right now. Please contact us.";
  if (error instanceof Error && error.message === "Not allowed") return "You don't have permission to do that.";
  console.error(error);
  return "Something went wrong. Try again in a minute.";
}

const stepOf = (value: string): WelcomeStep | null => (value === "1" || value === "2" || value === "3" || value === "4" ? (Number(value) as WelcomeStep) : null);

function inputFor(step: WelcomeStep, formData: FormData): WelcomeInput {
  if (step === 1) return { step, summary: field(formData, "summary"), audience: field(formData, "audience") };
  if (step === 2) return { step, questions: all(formData, "question", 200) };
  if (step === 3) return { step, competitors: all(formData, "competitor", 80) };
  return { step, prices: field(formData, "prices", 400), why: field(formData, "why", 400), never: field(formData, "never", 4000).split(/\r?\n/) };
}

const welcome = (slug: string, step: WelcomeStep, notice?: string) =>
  `/portal/${slug}/welcome?step=${step}${notice ? `&notice=${encodeURIComponent(notice)}` : ""}`;

/** Saves the step being left, then goes to the one asked for (or starts the trial). */
export async function saveWelcomeAction(formData: FormData) {
  const slug = field(formData, "slug", 80);
  const step = stepOf(field(formData, "step", 2));
  if (!SLUG.test(slug) || !step) throw new Error("Not allowed");
  const goto = field(formData, "goto", 8);
  const next = goto === "start" ? "start" : (stepOf(goto) ?? step);
  const viewer = await requireViewer(`/portal/${slug}/welcome`);
  let to: string;
  // The form says whether it's a trial: only its words, nothing is decided by it.
  const trial = field(formData, "trial", 3) !== "no";
  try {
    const org = await draftOrg(viewer, slug, "plan");
    await saveWelcomeStep(db(), org.id, inputFor(step, formData), org.actor);
    if (next !== "start") {
      to = welcome(slug, next);
    } else if (await startTrial(db(), org.id)) {
      // The first run takes a few minutes (the check, the plan and the first article); Home shows each part as it goes.
      after(async () => {
        await Promise.all([waitForFirstAudit(db(), org.id), waitForBrief(org.id)]);
        const result = await runWorkspace(db(), org.id, { holder: "first run", waitMs: 60_000 });
        if (result.outcome !== "ran") console.error(`first run for ${slug}: ${result.outcome}, ${result.detail}`);
      });
      frameChanged();
      to = `/portal/${slug}?notice=${encodeURIComponent(`${trial ? "Your free trial has started" : "It's set up"}. Your first article is on its way.`)}`;
    } else {
      to = `/portal/${slug}/settings/brand?notice=${encodeURIComponent(trial ? "Your trial had started already." : "It was set up already.")}`;
    }
  } catch (error) {
    to = welcome(slug, step, friendly(error));
  }
  redirect(to);
}

/** The site's first audit, when it hasn't started on its own (an account from before the welcome steps, or a failed one). */
export async function readSiteNowAction(formData: FormData) {
  const slug = field(formData, "slug", 80);
  const step = stepOf(field(formData, "step", 2)) ?? 1;
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  const viewer = await requireViewer(`/portal/${slug}/welcome`);
  let to: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    after(async () => {
      const audited = await startFirstAudit(db(), org.id).catch((error: unknown) => ({ outcome: "failed", detail: error instanceof Error ? error.message : String(error) }));
      if (audited.outcome === "failed") console.error(`first audit for ${slug}: ${audited.detail}`);
    });
    to = `${welcome(slug, step)}&reading=1`;
  } catch (error) {
    to = welcome(slug, step, friendly(error));
  }
  redirect(to);
}
