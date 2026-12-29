"use server";

import { redirect } from "next/navigation";
import { DraftRefused } from "@/hosted/drafts.ts";
import { changeMemberRole, inviteMember, removeMember, resendInvite, supabaseTeamAuth } from "@/hosted/team.ts";
import { requireViewer } from "./auth";
import { db } from "./db";
import { draftOrg } from "./draft-gate";
import { frameChanged } from "./frame";

/* ---------------------------------------------------------------
   Settings → Team, from the browser: invite someone,
   change a role, remove someone, send an invitation again.

   Each first asks the database, as the signed-in user, for
   can_manage_members (the brand's client admins, and the agency's
   owner); the server then changes organization_members with its own
   connection, by the id the database returned (hosted/team.ts keeps the
   limit of ten and never leaves the brand without an admin). Someone
   who removes themselves, or stops being an admin, goes where they
   still can.
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const field = (formData: FormData, name: string, max = 300) => String(formData.get(name) ?? "").trim().slice(0, max);

function friendly(error: unknown) {
  if (error instanceof DraftRefused) return error.message;
  if (error instanceof Error && error.message === "Not allowed") return "You don't have permission to do that.";
  console.error(error);
  return "Something went wrong. Try again in a minute.";
}

type Done = { notice: string; to?: string };

async function teamChange(formData: FormData, work: (organizationId: string, actor: Awaited<ReturnType<typeof draftOrg>>["actor"], userId: string) => Promise<Done>) {
  const slug = field(formData, "slug", 80);
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  const viewer = await requireViewer(`/portal/${slug}/settings/team`);
  let done: Done;
  try {
    const org = await draftOrg(viewer, slug, "members");
    done = await work(org.id, org.actor, viewer.userId);
  } catch (error) {
    done = { notice: friendly(error) };
  }
  if (done.to) frameChanged();
  redirect(`${done.to ?? `/portal/${slug}/settings/team`}?notice=${encodeURIComponent(done.notice)}`);
}

function member(formData: FormData) {
  const id = field(formData, "member", 40);
  if (!UUID.test(id)) throw new DraftRefused("That person isn't on the team any more.");
  return id;
}

export async function inviteMemberAction(formData: FormData) {
  await teamChange(formData, async (id, actor) => {
    const email = field(formData, "email", 254).toLowerCase();
    const sent = await inviteMember(db(), id, { email, role: field(formData, "role", 20) }, actor, { auth: supabaseTeamAuth() });
    const how = sent.link ? "an invitation to set up their access" : "a note that they have access";
    return { notice: sent.emailed === "failed" ? `${email} is on the team, but the email didn't go. Send the invitation again.` : `Invited ${email}: they've been sent ${how}.` };
  });
}

export async function changeRoleAction(formData: FormData) {
  const slug = field(formData, "slug", 80);
  await teamChange(formData, async (id, actor, self) => {
    const target = member(formData);
    const role = field(formData, "role", 20);
    const changed = await changeMemberRole(db(), id, target, role, actor);
    const notice = changed ? (role === "client_admin" ? "They're an admin now." : "They're a viewer now: they can see everything and change nothing.") : "Their role was that already.";
    // Someone who made themselves a viewer can't manage the team any more.
    return changed && target === self && role !== "client_admin" ? { notice, to: `/portal/${slug}` } : { notice };
  });
}

export async function removeMemberAction(formData: FormData) {
  await teamChange(formData, async (id, actor, self) => {
    const target = member(formData);
    await removeMember(db(), id, target, actor);
    return target === self ? { notice: "You've left the brand.", to: "/portal" } : { notice: "Removed: they no longer see this brand." };
  });
}

export async function resendInviteAction(formData: FormData) {
  await teamChange(formData, async (id, actor) => {
    const sent = await resendInvite(db(), id, member(formData), actor, { auth: supabaseTeamAuth() });
    return { notice: sent.emailed === "failed" ? "The email didn't go. Try again in a minute." : "Sent again, with a new link." };
  });
}
