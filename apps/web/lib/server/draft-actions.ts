"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { confirmLiveAddress, isKind, KIND_NAMES, sendPiece } from "@/hosted/connections.ts";
import { contentApiSetUp, syncContentApi } from "@/hosted/content-api.ts";
import { addTopicToPlan, allowPageAgain, answerCommentByHand, approvePieces, leavePageAlone, movePiece, putBackPage, saveDraftEdit, saveHandsOff, saveImprovementsLive, savePace, swapInPlan, writeNextPiece } from "@/hosted/content-control.ts";
import { approvePiece, commentOnPiece, dismissPiece, DraftRefused, PIECE_ID, restorePiece, revisePieceNow, reviseRefusal } from "@/hosted/drafts.ts";
import { SecretsUnavailable } from "@/hosted/secrets.ts";
import { WorkspaceAccessError, WorkspaceBusy } from "@/hosted/workspaces.ts";
import { requireViewer } from "./auth";
import { db } from "./db";
import { draftOrg } from "./draft-gate";
import { frameChanged } from "./frame";

/* ---------------------------------------------------------------
   The content plan and drafts, from the browser: comment, revise,
   approve, skip with a reason, bring back, send an approved draft to the brand's
   website, and say where it's live; and edit a draft by hand,
   tick a comment answered, add a topic, write a piece next, move it or swap it, leave a page alone,
   approve several at once, put a page back as it was before an
   improvement, and the content settings (pace, hands-off, whether an
   approved improvement goes live at once).

   Each action first asks the database, as the signed-in user, whether
   they may (can_review_drafts, can_approve_drafts, can_plan_content);
   the server then makes the change in the brand's workspace through
   the kit's own functions, by the id the database returned, and
   records who did it. Every form works without JavaScript.
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;

const field = (formData: FormData, name: string, max = 300) => String(formData.get(name) ?? "").trim().slice(0, max);

function slugFrom(formData: FormData) {
  const slug = field(formData, "slug", 80);
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  return slug;
}
function pieceFrom(formData: FormData) {
  const piece = field(formData, "piece", 80);
  if (!PIECE_ID.test(piece)) throw new Error("Not allowed");
  return piece;
}

/**
 * Back to the piece (or Content, for actions taken there), with a notice.
 * After asking for a revision, ?revising=1 tells the page to wait for the
 * new version and redraw itself when it's there.
 */
function back(slug: string, piece: string, notice: string, where: "piece" | "plan", anchor = "", revising = false): never {
  const page = where === "plan" ? `/portal/${slug}/content` : `/portal/${slug}/content/${piece}`;
  frameChanged();
  redirect(`${page}?notice=${encodeURIComponent(notice)}${revising ? "&revising=1" : ""}${anchor ? `#${anchor}` : ""}`);
}

/** The revision, after the page has answered (it takes a minute or two); the page waits for it. */
function reviseAfter(organizationId: string, piece: string, actor: Parameters<typeof revisePieceNow>[3]) {
  after(async () => {
    try {
      const result = await revisePieceNow(db(), organizationId, piece, actor);
      if (result.outcome !== "done") console.error(`revise ${piece}: ${result.outcome}, ${result.detail}`);
    } catch (error) {
      console.error(`revise ${piece}:`, error instanceof Error ? error.message : error);
    }
  });
}
const whereFrom = (formData: FormData) => (field(formData, "from", 10) === "plan" ? "plan" : "piece");

function friendly(error: unknown) {
  if (error instanceof DraftRefused) return error.message;
  if (error instanceof SecretsUnavailable) {
    console.error(error.message);
    return "Website connections aren't available right now. Please contact us.";
  }
  if (error instanceof WorkspaceBusy) return "Your workspace is busy (a scheduled run or another change). Try again in a few minutes.";
  if (error instanceof WorkspaceAccessError) return "This workspace can't be changed from here right now. Please contact us.";
  if (error instanceof Error && error.message === "Not allowed") return "You don't have permission to do that.";
  console.error(error);
  return "Something went wrong. Try again in a minute.";
}

export async function commentDraftAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const text = field(formData, "comment", 2100);
  const viewer = await requireViewer(`/portal/${slug}/content/${piece}`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "review");
    await commentOnPiece(db(), org.id, piece, text, org.actor);
    notice = "Note saved. Ask for the changes when you're ready, or it's answered on the next writing day.";
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, piece, notice, "piece", "request");
}

/**
 * Asks for a change in one step: the comment, then the revision that
 * answers it, after the page has answered. Where the browser can't
 * revise (a managed brand, a paused one, a trial that's over), the
 * comment is kept and the page says who answers it.
 */
export async function requestChangesAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const text = field(formData, "comment", 2100);
  const viewer = await requireViewer(`/portal/${slug}/content/${piece}`);
  let notice: string;
  let revising = false;
  try {
    const org = await draftOrg(viewer, slug, "review");
    await commentOnPiece(db(), org.id, piece, text, org.actor);
    const refusal = await reviseRefusal(db(), org.id, piece);
    if (refusal) {
      notice = `Your comment is saved. ${refusal}`;
    } else {
      reviseAfter(org.id, piece, org.actor);
      revising = true;
      notice = "Revising: the writer is answering your comment. The new version appears here in a minute or two.";
    }
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, piece, notice, "piece", revising ? "" : "request", revising);
}

/**
 * Checks permission and whether there's anything to revise, then has the
 * writing model revise the draft after the page has answered (it takes
 * a minute); the page shows it's under way until it's done.
 */
export async function reviseDraftAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/content/${piece}`);
  let notice: string;
  let revising = false;
  try {
    const org = await draftOrg(viewer, slug, "review");
    const refusal = await reviseRefusal(db(), org.id, piece);
    if (refusal) {
      notice = refusal;
    } else {
      reviseAfter(org.id, piece, org.actor);
      revising = true;
      notice = "Revising: the writer is answering the open comments. The new version appears here in a minute or two.";
    }
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, piece, notice, "piece", revising ? "" : "request", revising);
}

export async function approveDraftAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/content/${piece}`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "approve");
    // Asked together: approving, and whether the site reads its articles through the content API (for the notice).
    const [approved, viaApi] = await Promise.all([approvePiece(db(), org.id, piece, org.actor), contentApiSetUp(db(), org.id)]);
    // A site that reads its articles through the content API is told to build again (its hook, once), after the page has answered.
    after(async () => {
      try {
        await syncContentApi(db(), org.id);
      } catch (error) {
        console.error(`content API after approving ${piece}:`, error instanceof Error ? error.message : error);
      }
    });
    notice = approved.kind === "refresh"
      ? "Approved. It goes to your site as a change to the page, which stays published as it is meanwhile."
      : viaApi
      ? "Approved. Your site's code can read it from the API now, and your build hook is called if you've set one."
      : "Approved. It's ready to go to your site as a draft; nothing goes live without you.";
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, piece, notice, "piece");
}

/** Skip, with why: one of the reasons offered, or the person's own words. Gate: plan. */
export async function dismissPieceAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const where = whereFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/content`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const asked = field(formData, "why", 200);
    const why = asked && asked !== "own" ? asked : field(formData, "words", 200);
    if (!why) throw new DraftRefused("Say why you're skipping it: the next plan goes by your reason.");
    const skipped = await dismissPiece(db(), org.id, piece, why, org.actor);
    const reason = skipped.skipped?.why ?? why;
    notice =
      reason === "not now"
        ? "Skipped for now: it may come back in eight weeks. It's under Skipped until then."
        : skipped.kind === "refresh"
          ? `Skipped (${reason}). The page stays as it is; the change is under Skipped if you want it back.`
          : `Skipped (${reason}). Nothing on the same topic is suggested again; it's under Skipped if you want it back.`;
  } catch (error) {
    notice = friendly(error);
  }
  if (where === "plan") backToContent(formData, slug, notice);
  back(slug, piece, notice, where);
}

export async function restorePieceAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const where = whereFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/content`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    await restorePiece(db(), org.id, piece, org.actor);
    notice = "Back in the plan.";
  } catch (error) {
    notice = friendly(error);
  }
  if (where === "plan") backToContent(formData, slug, notice);
  back(slug, piece, notice, where);
}

/** The page as it was before an improvement, put back: a change of its own, approved, to go to the site as the improvement did. Gate: approve. */
export async function putBackAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/content/${piece}`);
  let notice: string;
  let to = piece;
  try {
    const org = await draftOrg(viewer, slug, "approve");
    const made = await putBackPage(db(), org.id, piece, org.actor);
    to = made.id;
    after(async () => {
      try {
        await syncContentApi(db(), org.id);
      } catch (error) {
        console.error(`content API after putting back ${piece}:`, error instanceof Error ? error.message : error);
      }
    });
    notice = "The version before is ready to go back. Send it to your site below, or the next run does.";
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, to, notice, "piece", "site");
}

/* ---------- Control of the content ---------- */

/** What the editor's form gets back when a save is refused: the reason, and what was typed, so nothing is lost. */
export type EditState = { error: string; values: { title: string; description: string; body: string; answers: number[] } } | null;

const numbers = (formData: FormData, name: string) =>
  formData
    .getAll(name)
    .map((value) => Number(value))
    .filter((n) => Number.isInteger(n) && n > 0);

/**
 * A draft changed by hand (Edit): saved as a new version marked as a
 * person's, the editor's check run on it, and the comments it answers
 * ticked. Gate: approve. On success, back to the draft; refused, the form
 * keeps what was typed and says why.
 */
export async function saveDraftEditAction(_state: EditState, formData: FormData): Promise<EditState> {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const values = {
    title: String(formData.get("title") ?? "").slice(0, 400),
    description: String(formData.get("description") ?? "").slice(0, 800),
    body: String(formData.get("body") ?? "").slice(0, 130_000),
    answers: numbers(formData, "answers"),
  };
  const viewer = await requireViewer(`/portal/${slug}/content/${piece}/edit`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "approve");
    const saved = await saveDraftEdit(db(), org.id, piece, values, org.actor, { staff: org.actor.byAgency });
    const ticked = saved.answered ? ` ${plural(saved.answered, "comment")} marked answered.` : "";
    notice = !saved.changed
      ? `Nothing in the article changed, so no new version was kept.${ticked}`
      : saved.status === "review"
        ? `Saved as v${saved.version.n}, edited by you. It passed the editor's check.${ticked}`
        : `Saved as v${saved.version.n}, edited by you. The editor's check found ${plural(saved.scorecard.counts.fail, "thing")} to fix (beside the article); it can be approved once they're fixed.${ticked}`;
  } catch (error) {
    return { error: friendly(error), values };
  }
  back(slug, piece, notice, "piece");
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** A comment settled without a change, ticked by hand. Gate: review (who may comment). */
export async function answerCommentAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const n = Number(field(formData, "comment", 4));
  const note = field(formData, "note", 300);
  const viewer = await requireViewer(`/portal/${slug}/content/${piece}`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "review");
    await answerCommentByHand(db(), org.id, piece, n, note, org.actor);
    notice = "Marked as answered.";
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, piece, notice, "piece", "request");
}

/** Content's "What should we write about?": a topic of the client's own, written first. Gate: plan. */
export async function addTopicAction(formData: FormData) {
  const slug = slugFrom(formData);
  const topic = field(formData, "topic", 400);
  const viewer = await requireViewer(`/portal/${slug}/content`);
  let notice: string;
  let tab = "scheduled";
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const { piece, added } = await addTopicToPlan(db(), org.id, topic, org.actor);
    notice = added
      ? `Added "${piece.title}"${piece.date ? `: it's written ${dayWords(piece.date)}` : ""}. It stays in the plan until you skip it.`
      : `"${piece.title}" is already in the plan (${statusLabel(piece.status)}).`;
    if (!added && piece.status === "review") tab = "review";
  } catch (error) {
    notice = friendly(error);
  }
  frameChanged();
  redirect(`/portal/${slug}/content?tab=${tab}&notice=${encodeURIComponent(notice)}`);
}

const dayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const dayWords = (day: string) => `on ${dayFormat.format(new Date(`${day}T12:00:00Z`))}`;
const statusLabel = (status: string) => ({ planned: "scheduled", researched: "scheduled", writing: "being written", review: "waiting for your review", approved: "approved", published: "published", dismissed: "skipped" })[status] ?? status;

/** Back to Content (its week, list or calendar), with a notice. */
function backToContent(formData: FormData, slug: string, notice: string): never {
  if (field(formData, "view", 10) === "week") {
    frameChanged();
    redirect(`/portal/${slug}/content/week?notice=${encodeURIComponent(notice)}`);
  }
  const view = field(formData, "view", 10) === "calendar" ? "calendar" : null;
  const month = field(formData, "month", 7);
  const query = view ? `view=calendar${/^\d{4}-\d{2}$/.test(month) ? `&month=${month}` : ""}` : `tab=${encodeURIComponent(field(formData, "tab", 12) || "scheduled")}`;
  frameChanged();
  redirect(`/portal/${slug}/content?${query}&notice=${encodeURIComponent(notice)}`);
}

/** Write this next: the piece fixed to the next writing day. Gate: plan. */
export async function writeNextAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/content`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const moved = await writeNextPiece(db(), org.id, piece, org.actor);
    notice = `It's written next, ${moved.date ? dayWords(moved.date) : "on the next writing day"}.`;
  } catch (error) {
    notice = friendly(error);
  }
  if (field(formData, "from", 10) === "piece") back(slug, piece, notice, "piece");
  backToContent(formData, slug, notice);
}

/** Move to…: a piece not written yet moved to a day, or given back to the plan (`date` = "none"). Gate: plan. */
export async function movePieceAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const date = field(formData, "date", 10);
  const viewer = await requireViewer(`/portal/${slug}/content`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const moved = await movePiece(db(), org.id, piece, date === "none" ? null : date, org.actor);
    notice = date === "none" ? `Back to the plan's choosing${moved.date ? `: ${dayWords(moved.date)} for now` : ""}.` : `Moved: it's written ${dayWords(date)}.`;
  } catch (error) {
    notice = friendly(error);
  }
  if (field(formData, "from", 10) === "piece") back(slug, piece, notice, "piece");
  backToContent(formData, slug, notice);
}

/** Swap: the next in line takes the piece's place this week. Gate: plan. */
export async function swapPieceAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/content/week`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const swapped = await swapInPlan(db(), org.id, piece, org.actor);
    notice = `Swapped: "${swapped.in.title}" is written ${swapped.in.date ? dayWords(swapped.in.date) : "this week"}, and "${swapped.out.title}" waits for a later week.`;
  } catch (error) {
    notice = friendly(error);
  }
  backToContent(formData, slug, notice);
}

/** Leave this page alone, or allow changes to it again (`allow`), from Results, This week or a piece. Gate: plan. */
export async function leavePageAction(formData: FormData) {
  const slug = slugFrom(formData);
  const url = field(formData, "page", 2000);
  const from = field(formData, "from", 10);
  const viewer = await requireViewer(`/portal/${slug}/results`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const page = url.replace(/^https?:\/\/(www\.)?/, "");
    if (formData.get("allow")) {
      await allowPageAgain(db(), org.id, url, org.actor);
      notice = `Changes to ${page} may be suggested again, from the next plan.`;
    } else {
      const left = await leavePageAlone(db(), org.id, url, org.actor);
      notice = `${page} is left alone: no change to it is suggested until you allow it again under Results.${left.gone.length ? " The change planned for it is off the plan." : ""}`;
    }
  } catch (error) {
    notice = friendly(error);
  }
  if (from === "results") {
    frameChanged();
    redirect(`/portal/${slug}/results?notice=${encodeURIComponent(notice)}#pages`);
  }
  backToContent(formData, slug, notice);
}

/** Approve several drafts at once, from This week or To review; each passes the same checks as one approved alone. Gate: approve. */
export async function approveSeveralAction(formData: FormData) {
  const slug = slugFrom(formData);
  const pieces = formData
    .getAll("pieces")
    .map((value) => String(value))
    .filter((value) => PIECE_ID.test(value));
  const viewer = await requireViewer(`/portal/${slug}/content`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "approve");
    const result = await approvePieces(db(), org.id, pieces, org.actor);
    if (result.approved.length) {
      after(async () => {
        try {
          await syncContentApi(db(), org.id);
        } catch (error) {
          console.error("content API after approving several:", error instanceof Error ? error.message : error);
        }
      });
    }
    notice = [
      result.approved.length ? `Approved ${plural(result.approved.length, "draft")}. They go to your site next, new pages as drafts.` : "",
      result.refused.length ? `${plural(result.refused.length, "draft")} couldn't be approved: ${result.refused.map((item) => `${item.piece} (${item.reason})`).join("; ")}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
  } catch (error) {
    notice = friendly(error);
  }
  if (field(formData, "view", 10) === "week") backToContent(formData, slug, notice);
  frameChanged();
  redirect(`/portal/${slug}/content?tab=review&notice=${encodeURIComponent(notice)}`);
}

/** Settings → Content: back, with a notice. */
function backToSettings(slug: string, notice: string, anchor: string): never {
  frameChanged();
  redirect(`/portal/${slug}/settings/content?notice=${encodeURIComponent(notice)}#${anchor}`);
}

/** The pace: articles a week, up to the plan's, and which days. Gate: plan. */
export async function savePaceAction(formData: FormData) {
  const slug = slugFrom(formData);
  const perWeek = Number(field(formData, "perWeek", 3));
  const days = formData.getAll("days").map((value) => String(value).slice(0, 12));
  const improvements = field(formData, "improvements", 3);
  const viewer = await requireViewer(`/portal/${slug}/settings/content`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const pace = await savePace(db(), org.id, { perWeek, days, ...(improvements ? { improvementsPerWeek: Number(improvements) } : {}) }, org.actor);
    const pages = improvements && pace.improvementsPerWeek ? ` and ${plural(pace.improvementsPerWeek, "page")} improved` : "";
    notice = pace.perWeek || pages ? `Saved: ${pace.perWeek ? plural(pace.perWeek, "article") : "no new articles"}${pages} a week. The plan's dates have moved to match.` : "Saved: no new articles for now. Drafts already written stay yours to review.";
  } catch (error) {
    notice = friendly(error);
  }
  backToSettings(slug, notice, "pace");
}

/** Hands-off approval: off, or after 3, 5 or 7 days without a comment. Gate: approve. */
export async function saveHandsOffAction(formData: FormData) {
  const slug = slugFrom(formData);
  const choice = field(formData, "handsOff", 3);
  const viewer = await requireViewer(`/portal/${slug}/settings/content`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "approve");
    const days = choice === "off" ? null : Number(choice);
    await saveHandsOff(db(), org.id, days, org.actor);
    notice = days ? `Saved: a draft nobody has commented on for ${days} days is approved for you. It still goes to your site as a draft, never live.` : "Saved: every draft waits for your approval.";
  } catch (error) {
    notice = friendly(error);
  }
  backToSettings(slug, notice, "hands-off");
}

/** Whether an approved improvement goes live on the site at once. Gate: approve. */
export async function saveImprovementsLiveAction(formData: FormData) {
  const slug = slugFrom(formData);
  const live = field(formData, "improvementsLive", 3) === "on";
  const viewer = await requireViewer(`/portal/${slug}/settings/content`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "approve");
    await saveImprovementsLive(db(), org.id, live, org.actor);
    notice = live ? "Saved: an improvement you approve goes live on WordPress or Webflow when it's sent." : "Saved: an approved improvement waits on your site until you publish it there.";
  } catch (error) {
    notice = friendly(error);
  }
  backToSettings(slug, notice, "improvements");
}

/** Sends an approved draft to the brand's connected website as a draft (or makes its Word document). */
export async function sendPieceAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const to = field(formData, "to", 20);
  const viewer = await requireViewer(`/portal/${slug}/content/${piece}`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    if (to !== "document" && !isKind(to)) throw new Error("Not allowed");
    const sent = await sendPiece(db(), org.id, piece, to, org.actor);
    notice =
      to === "document"
        ? "The Word document is ready."
        : sent.way === "document"
          ? `${KIND_NAMES[to]} can't be given this change. The new text and the steps to put it on the page are below.`
          : sent.way === "live"
            ? `The change is live on ${KIND_NAMES[to]}.`
            : sent.way === "waiting"
              ? `Sent to ${KIND_NAMES[to]} as a change to the page. The page stays as it is until you publish the change there.`
              : `Sent to ${KIND_NAMES[to]} as a draft${sent.result.updated ? " (its earlier draft there was updated)" : ""}. Nothing is published until you publish it there.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, piece, notice, "piece", "site");
}

/** "It's live at": checks the page shows the article on the brand's site, then records it as published. */
export async function markLiveAction(formData: FormData) {
  const slug = slugFrom(formData);
  const piece = pieceFrom(formData);
  const address = field(formData, "url", 2000);
  const viewer = await requireViewer(`/portal/${slug}/content/${piece}`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const found = await confirmLiveAddress(db(), org.id, piece, address, org.actor);
    notice =
      found.outcome === "live"
        ? "Recorded as live. Its re-checks are counted from today."
        : "Recorded as live, but the article's words aren't in the page's HTML, so AI assistants can't read it. See below.";
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, piece, notice, "piece", "site");
}
