import { notFound } from "next/navigation";
import type { Sql } from "@/hosted/lib/db.ts";
import { listOrganizations, viewerAccess } from "@/hosted/portal-data.ts";
import { asViewer, requireViewer } from "./auth";

/**
 * Loads an agency page as the signed-in staff member. Anyone who isn't
 * agency staff gets a plain 404; what staff see is limited by row level
 * security (strategists and writers only see their assigned brands).
 * The brands, the person's role and the page's data are asked for
 * together, in one read.
 */
export async function staffPage<T>(path: string, load: (sql: Sql, userId: string) => Promise<T>) {
  const viewer = await requireViewer(path);
  const [orgs, access, data] = await asViewer(viewer, (sql) => Promise.all([listOrganizations(sql), viewerAccess(sql, viewer.userId), load(sql, viewer.userId)]), {
    read: true,
    label: `staff:${path.replace(/^\/portal\/admin\/?/, "") || "brands"}`,
  });
  if (!access.agencyRole) notFound();
  return { viewer, orgs, access, data };
}
