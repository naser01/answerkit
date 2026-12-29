import { DraftRefused, screenOrg, type Actor, type DraftRights } from "@/hosted/drafts.ts";
import { asViewer, type Viewer } from "./auth";

/**
 * The brand, if the signed-in user has this right there (asked of the
 * database, as them): review (comment, revise), approve, or plan
 * (dismiss and restore pieces, connect the website, send drafts to it).
 * Throws "Not allowed" otherwise, before anything else is touched.
 */
export async function draftOrg(viewer: Viewer, slug: string, right: keyof Omit<DraftRights, "staff">) {
  // A read (one round trip): the change itself is made afterwards, with the id the database returned.
  const found = await asViewer(viewer, (sql) => screenOrg(sql, slug), { read: true, label: "gate" });
  if (!found || !found.rights[right]) throw new Error("Not allowed");
  // Seeing the brand as its client does is read-only: nothing changes until the staff view is back.
  if (found.asClient) throw new DraftRefused("You're seeing this as the client does, so nothing can be changed. Go back to the staff view first.");
  const actor: Actor = { userId: viewer.userId, byAgency: found.rights.staff };
  return { id: found.org.id, actor };
}
