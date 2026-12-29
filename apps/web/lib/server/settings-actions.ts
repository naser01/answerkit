"use server";

import { redirect } from "next/navigation";
import { addBrandFact, changeBrandFact, removeBrandFact, saveBusiness } from "@/hosted/brand-settings.ts";
import { DraftRefused } from "@/hosted/drafts.ts";
import { addOwnCompetitor, addTrackedQuestion, pauseTrackedQuestion, removeTrackedCompetitor, resumeTrackedQuestion, rewordTrackedQuestion } from "@/hosted/visibility.ts";
import { WorkspaceAccessError, WorkspaceBusy } from "@/hosted/workspaces.ts";
import { requireViewer } from "./auth";
import { db } from "./db";
import { draftOrg } from "./draft-gate";

/* ---------------------------------------------------------------
   Settings → Brand, from the browser: what the brand
   sells and who buys it; its questions (add, pause, resume, reword);
   its competitors (add, remove); its facts (add, correct, remove).

   Each first asks the database, as the signed-in user, for
   can_plan_content (the brand's client admins and managers, and staff);
   the server then changes the workspace through the kit's own writers,
   by the id the database returned, and records who did it. Every form
   works without JavaScript and comes back to its part of the page.
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;
const PARTS = new Set(["business", "questions", "competitors", "facts"]);

const field = (formData: FormData, name: string, max = 300) => String(formData.get(name) ?? "").trim().slice(0, max);

function slugFrom(formData: FormData) {
  const slug = field(formData, "slug", 80);
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  return slug;
}

function friendly(error: unknown) {
  if (error instanceof DraftRefused) return error.message;
  if (error instanceof WorkspaceBusy) return "Your workspace is busy (a scheduled run or another change). Try again in a few minutes.";
  if (error instanceof WorkspaceAccessError) return "This workspace can't be changed from here right now. Please contact us.";
  if (error instanceof Error && error.message === "Not allowed") return "You don't have permission to do that.";
  console.error(error);
  return "Something went wrong. Try again in a minute.";
}

/** Asks the database, changes the workspace, and goes back to the page's part with what happened. */
async function brandChange(formData: FormData, part: string, work: (organizationId: string, actor: Awaited<ReturnType<typeof draftOrg>>["actor"]) => Promise<string>) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/settings/brand`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    notice = await work(org.id, org.actor);
  } catch (error) {
    notice = friendly(error);
  }
  redirect(`/portal/${slug}/settings/brand?notice=${encodeURIComponent(notice)}#${PARTS.has(part) ? part : "business"}`);
}

export async function saveBusinessAction(formData: FormData) {
  await brandChange(formData, "business", async (id, actor) => ((await saveBusiness(db(), id, { summary: field(formData, "summary"), audience: field(formData, "audience") }, actor)) ? "Saved." : "Nothing had changed."));
}

export async function addBrandQuestionAction(formData: FormData) {
  await brandChange(formData, "questions", async (id, actor) => {
    const added = await addTrackedQuestion(db(), id, { text: field(formData, "text"), intent: field(formData, "intent", 20) || null, topic: field(formData, "topic", 80) || null, country: field(formData, "country", 2) || null, language: field(formData, "language", 12) || null }, actor);
    return `Added "${added.text}". The next check asks it.`;
  });
}

/** The question a form is about: its id (the same words can be asked in two countries), else its words. */
const questionNamed = (formData: FormData) => field(formData, "id", 40) || field(formData, "text");

export async function pauseBrandQuestionAction(formData: FormData) {
  await brandChange(formData, "questions", async (id, actor) => ((await pauseTrackedQuestion(db(), id, questionNamed(formData), actor)) ? "Paused: new checks leave it out, and its past answers stay counted." : "It was paused already."));
}

export async function resumeBrandQuestionAction(formData: FormData) {
  await brandChange(formData, "questions", async (id, actor) => ((await resumeTrackedQuestion(db(), id, questionNamed(formData), actor)) ? "Asked again from the next check." : "It wasn't paused."));
}

export async function rewordBrandQuestionAction(formData: FormData) {
  await brandChange(formData, "questions", async (id, actor) =>
    (await rewordTrackedQuestion(db(), id, questionNamed(formData), field(formData, "wording"), actor)) ? "Reworded. It keeps its history, and its result starts again from the next check." : "That's how it's worded already.",
  );
}

export async function addBrandCompetitorAction(formData: FormData) {
  await brandChange(formData, "competitors", async (id, actor) => {
    const aliases = field(formData, "aliases", 600).split(/[,\n]/);
    const added = await addOwnCompetitor(db(), id, field(formData, "name", 80), aliases, actor);
    return `${added.name} is tracked from the next check.`;
  });
}

export async function removeBrandCompetitorAction(formData: FormData) {
  await brandChange(formData, "competitors", async (id, actor) => {
    const name = field(formData, "name", 80);
    await removeTrackedCompetitor(db(), id, name, actor);
    return `${name} is no longer tracked. Past checks keep their answers.`;
  });
}

export async function addFactAction(formData: FormData) {
  await brandChange(formData, "facts", async (id, actor) => {
    const fact = await addBrandFact(db(), id, { section: field(formData, "section", 80), text: field(formData, "text", 600), source: field(formData, "source", 200) }, actor);
    return `Added to ${fact.section}.`;
  });
}

export async function changeFactAction(formData: FormData) {
  await brandChange(formData, "facts", async (id, actor) => ((await changeBrandFact(db(), id, field(formData, "fact", 520), { text: field(formData, "text", 600), source: field(formData, "source", 200) }, actor)).changed ? "Corrected." : "Nothing had changed."));
}

export async function removeFactAction(formData: FormData) {
  await brandChange(formData, "facts", async (id, actor) => {
    const fact = await removeBrandFact(db(), id, field(formData, "fact", 520), actor);
    return `Taken out of ${fact.section}.`;
  });
}
