"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { ConnectionRefused } from "@/hosted/connections.ts";
import { DraftRefused } from "@/hosted/drafts.ts";
import { answerFix, auditNow, auditRefusal, makeFixNow, type FixDecision } from "@/hosted/health.ts";
import { WorkspaceAccessError, WorkspaceBusy } from "@/hosted/workspaces.ts";
import { requireViewer } from "./auth";
import { db } from "./db";
import { draftOrg } from "./draft-gate";

/* ---------------------------------------------------------------
   Site health, from the browser: a fix marked done,
   ignored or brought back; a fix made now, as a pull request in the
   connected repository; and Check again, the audit alone, after the
   page has answered, once a day.

   Each first asks the database, as the signed-in user, for
   can_plan_content (the brand's client admins and managers, and
   staff); the server then changes the workspace through the kit's own
   functions (hosted/health.ts), by the id the database returned, and
   records who did it. Every form works without JavaScript, and goes
   back to the screen it was sent from.
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;
const PATH = /^[A-Za-z0-9/_.-]+$/;
const ITEM = /^[\w.:/*-]{1,300}$/;

const field = (formData: FormData, name: string, max = 300) => String(formData.get(name) ?? "").trim().slice(0, max);

function slugFrom(formData: FormData) {
  const slug = field(formData, "slug", 80);
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  return slug;
}

/** Back to the screen the form was on (only a Site health screen of this brand), with a notice; ?started=audit when Check again has begun. */
function back(formData: FormData, slug: string, notice: string, extra: Record<string, string> = {}, anchor = ""): never {
  const base = `/portal/${slug}/health`;
  let target = base;
  let query = new URLSearchParams();
  try {
    const url = new URL(field(formData, "return", 800) || base, "http://portal.invalid");
    if (url.origin === "http://portal.invalid" && PATH.test(url.pathname) && !url.pathname.includes("..") && (url.pathname === base || url.pathname.startsWith(`${base}/`))) {
      target = url.pathname;
      query = url.searchParams;
    }
  } catch {
    // Anything else goes back to the fix list.
  }
  query.delete("notice");
  query.delete("started");
  query.set("notice", notice);
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  redirect(`${target}?${query.toString()}${anchor ? `#${anchor}` : ""}`);
}

function friendly(error: unknown) {
  if (error instanceof DraftRefused || error instanceof ConnectionRefused) return error.message;
  if (error instanceof WorkspaceBusy) return "Your workspace is busy (a scheduled run or another change). Try again in a few minutes.";
  if (error instanceof WorkspaceAccessError) return "This workspace can't be changed from here right now. Please contact us.";
  if (error instanceof Error && error.message === "Not allowed") return "You don't have permission to do that.";
  console.error(error);
  return "Something went wrong. Try again in a minute.";
}

const DECISIONS: Record<string, FixDecision> = { done: "done", ignore: "dismissed", open: "open" };

const DONE_WORDS: Record<FixDecision, (title: string, count: number) => string> = {
  done: (title, count) => `Marked done: ${title}${count > 1 ? ` (${count} pages)` : ""}. The next audit confirms it, or puts it back on the list.`,
  dismissed: (title) => `Ignored: ${title}. It stays under Ignored; bring it back any time.`,
  open: (title) => `Back on your list: ${title}.`,
};

/** Mark done, Ignore, Bring back: the kit's setFixStatus for each of the row's fixes. Gate: plan. */
export async function fixStatusAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/health`);
  const item = field(formData, "item");
  let notice: string;
  try {
    const decision = DECISIONS[field(formData, "decision", 20)];
    if (!decision || !ITEM.test(item)) throw new DraftRefused("That isn't one of your fixes.");
    const org = await draftOrg(viewer, slug, "plan");
    const changed = await answerFix(db(), org.id, item, decision, org.actor);
    notice = DONE_WORDS[decision](changed.title, changed.count);
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/** Open a pull request: the kit's makeFix for the row's next fix, in the connected repository. Gate: plan. */
export async function makeFixAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/health`);
  const item = field(formData, "item");
  let notice: string;
  try {
    if (!ITEM.test(item)) throw new DraftRefused("That isn't one of your fixes.");
    const org = await draftOrg(viewer, slug, "plan");
    const made = await makeFixNow(db(), org.id, item, org.actor);
    const rest = made.others > 0 ? ` The other ${made.others === 1 ? "page follows" : `${made.others} pages follow`}, one a day.` : "";
    notice = made.pullRequest
      ? `Pull request opened: ${made.title}${made.url ? ` (${made.url.replace(/^https?:\/\/(www\.)?/, "")})` : ""}. Merge it when it looks right; the next audit confirms it.${rest}`
      : made.delivery === "pull request"
        ? `A branch with the fix is in your repository: ${made.title}. Open a pull request from it there.${rest}`
        : `It couldn't go to your repository as a pull request, so its steps are on the fix: ${made.title}.${rest}`;
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice);
}

/**
 * Check again: the audit alone, after the page has answered (a crawl
 * takes minutes), once a day; the page follows it (?started=audit).
 * Free. Gate: plan.
 */
export async function auditNowAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/health`);
  let notice: string;
  let started = false;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const refused = await auditRefusal(db(), org.id);
    if (refused) {
      notice = refused;
    } else {
      started = true;
      after(async () => {
        try {
          const result = await auditNow(db(), org.id, org.actor);
          if (result.outcome !== "done") console.error(`check again for ${slug}: ${result.outcome}, ${result.detail}`);
        } catch (error) {
          console.error(`check again for ${slug}:`, error instanceof Error ? error.message : error);
        }
      });
      notice = "Reading your site now. It takes a few minutes; this page follows it.";
    }
  } catch (error) {
    notice = friendly(error);
  }
  back(formData, slug, notice, started ? { started: "audit" } : {});
}
