"use server";

import { redirect } from "next/navigation";
import { addTopicToPlan } from "@/hosted/content-control.ts";
import { DraftRefused } from "@/hosted/drafts.ts";
import {
  addTrackedQuestion,
  ANSWER_LISTS,
  confirmWrongStatement,
  correctKind,
  differentBrands,
  keepQuestion,
  notAQuestion,
  notCompetitor,
  pauseTrackedQuestion,
  sameBrand,
  statementIsRight,
  takeBackAnswer,
  trackCompetitor,
  type AnswerList,
} from "@/hosted/visibility.ts";
import { WorkspaceAccessError, WorkspaceBusy } from "@/hosted/workspaces.ts";
import { requireViewer } from "./auth";
import { db } from "./db";
import { draftOrg } from "./draft-gate";
import { frameChanged } from "./frame";

/* ---------------------------------------------------------------
   Visibility, from the browser: every proposal the
   report makes, answered in place. Track a brand or say it isn't a
   competitor; one brand or two spellings; ask a question or turn it
   down; pause one or keep asking it; confirm a wrong statement or say
   it's right; correct a source's kind; write a page for a question or a
   search; take an answer back.

   Each first asks the database, as the signed-in user, for
   can_plan_content (the brand's client admins and managers, and staff);
   the server then changes the workspace through the kit's own writers
   (hosted/visibility.ts), by the id the database returned, and records
   who did it. Every form works without JavaScript, and goes back to
   the screen it was sent from.
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;
const PATH = /^[A-Za-z0-9/_.-]+$/;

const field = (formData: FormData, name: string, max = 300) => String(formData.get(name) ?? "").trim().slice(0, max);

function slugFrom(formData: FormData) {
  const slug = field(formData, "slug", 80);
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  return slug;
}

/** Back to the screen the form was on (only a Visibility screen of this brand), with a notice. */
function back(formData: FormData, slug: string, notice: string): never {
  const base = `/portal/${slug}/visibility`;
  let target = base;
  let query = new URLSearchParams();
  try {
    const url = new URL(field(formData, "return", 800) || base, "http://portal.invalid");
    if (url.origin === "http://portal.invalid" && PATH.test(url.pathname) && !url.pathname.includes("..") && (url.pathname === base || url.pathname.startsWith(`${base}/`))) {
      target = url.pathname;
      query = url.searchParams;
    }
  } catch {
    // Anything else goes back to the Summary.
  }
  query.delete("notice");
  query.set("notice", notice);
  redirect(`${target}?${query.toString()}`);
}

function friendly(error: unknown) {
  if (error instanceof DraftRefused) return error.message;
  if (error instanceof WorkspaceBusy) return "Your workspace is busy (a scheduled run or another change). Try again in a few minutes.";
  if (error instanceof WorkspaceAccessError) return "This workspace can't be changed from here right now. Please contact us.";
  if (error instanceof Error && error.message === "Not allowed") return "You don't have permission to do that.";
  console.error(error);
  return "Something went wrong. Try again in a minute.";
}

const dayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const quoted = (text: string) => `“${text.length > 90 ? `${text.slice(0, 88)}…` : text}”`;

/** Track a brand the answers name: competitors.yaml, with the spellings proposed for it. Gate: plan. */
export async function trackBrandAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility/competitors`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const aliases = formData.getAll("alias").map((value) => String(value).slice(0, 80));
    const added = await trackCompetitor(db(), org.id, field(formData, "name", 80), aliases, org.actor);
    notice = `Tracking ${added.name}: it's counted in every check in the report, past ones included. Add its website in Brand and questions so its pages are told apart.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/** Not a competitor: tracking.yaml stops proposing it. Gate: plan. */
export async function notCompetitorAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility/competitors`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const name = field(formData, "name", 80);
    const changed = await notCompetitor(db(), org.id, name, org.actor);
    notice = changed ? `Noted: ${name} isn't a competitor, so it won't be proposed again.` : `${name} was already set aside.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/** One brand: the spelling becomes one of its aliases. Gate: plan. */
export async function sameBrandAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility/competitors`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const brand = field(formData, "brand", 80);
    const alias = field(formData, "alias", 80);
    const result = await sameBrand(db(), org.id, brand, alias, org.actor);
    notice = result.added ? `Noted: “${alias}” is ${brand}, and is counted as ${brand} from now on, in past checks too.` : `${brand} already goes by “${alias}”.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/** Two brands: the spellings aren't proposed as one again. Gate: plan. */
export async function differentBrandsAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility/competitors`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const brand = field(formData, "brand", 80);
    const alias = field(formData, "alias", 80);
    const changed = await differentBrands(db(), org.id, brand, alias, org.actor);
    notice = changed ? `Noted: “${alias}” isn't ${brand}.` : `That was noted already.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/** Ask a question from the next check: questions.yaml. Gate: plan. */
export async function askQuestionAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility/questions`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const added = await addTrackedQuestion(
      db(),
      org.id,
      { text: field(formData, "text", 300), intent: field(formData, "intent", 20) || null, topic: field(formData, "topic", 80) || null, from: field(formData, "from", 20) || null },
      org.actor,
    );
    notice = `Added ${quoted(added.text)}: the next check asks it.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/** A proposed question turned down: not proposed again. Gate: plan. */
export async function declineQuestionAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility/questions`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const changed = await notAQuestion(db(), org.id, field(formData, "key", 300), org.actor);
    notice = changed ? "Noted: that question won't be proposed again." : "That question was already turned down.";
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/** Pause a question: new checks leave it out. Gate: plan. */
export async function pauseQuestionAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility/questions`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const text = field(formData, "text", 300);
    // By its id when the page has it: the same words can be asked in two countries.
    const changed = await pauseTrackedQuestion(db(), org.id, field(formData, "id", 40) || text, org.actor);
    notice = changed ? `Paused ${quoted(text)}: new checks leave it out, and its past answers stay counted.` : `${quoted(text)} was paused already.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/** Keep asking a question proposed for pausing. Gate: plan. */
export async function keepQuestionAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility/questions`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const text = field(formData, "text", 300);
    const changed = await keepQuestion(db(), org.id, text, org.actor);
    notice = changed ? `Noted: ${quoted(text)} stays asked, and won't be proposed for pausing again.` : `${quoted(text)} was kept already.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/** Confirm a proposed wrong statement: its check's statements.yaml. Gate: plan. */
export async function confirmStatementAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility/accuracy`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const changed = await confirmWrongStatement(
      db(),
      org.id,
      {
        check: field(formData, "check", 80),
        answer: field(formData, "answer", 200),
        says: field(formData, "says", 600),
        fact: field(formData, "fact", 600) || null,
        why: field(formData, "why", 600),
        kind: field(formData, "kind", 20),
      },
      org.actor,
    );
    notice = changed ? "Confirmed: it's counted as wrong in the report, and in what to do next." : "That statement was confirmed already.";
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/** A proposed wrong statement that is right: not proposed again. Gate: plan. */
export async function statementRightAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility/accuracy`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const changed = await statementIsRight(db(), org.id, field(formData, "says", 600), org.actor);
    notice = changed ? "Noted: that statement is right, and won't be proposed again." : "That was noted already.";
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/** The kind of a cited site or page, where the kit read it wrong. Gate: plan. */
export async function correctKindAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility/sources`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const set = await correctKind(db(), org.id, field(formData, "address", 500), field(formData, "kind", 20), org.actor);
    notice = `Saved: ${set.key} is counted as ${set.kind.replace(/-/g, " ")}, in past checks too.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/** Write a page for a question or a search the assistants ran: a topic in the content plan (as on Content). Gate: plan. */
export async function writePageAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const { piece, added } = await addTopicToPlan(db(), org.id, field(formData, "topic", 400), org.actor);
    notice = added ? `Added “${piece.title}” to your content plan${piece.date ? `, to be written on ${dayFormat.format(new Date(`${piece.date}T12:00:00Z`))}` : ""}.` : `“${piece.title}” is already in your content plan.`;
  } catch (error) {
    notice = friendly(error);
  }
  frameChanged();
  back(formData, slug, notice);
}

/** Take an answer back: what it turned down can be proposed again, or the kit's own kind holds again. Gate: plan. */
export async function takeBackAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/visibility`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const list = field(formData, "list", 20) as AnswerList;
    if (!ANSWER_LISTS.includes(list)) throw new DraftRefused("There's no such answer.");
    const changed = await takeBackAnswer(db(), org.id, list, field(formData, "item", 600), org.actor);
    notice = changed ? "Taken back." : "That answer wasn't there any more.";
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}
