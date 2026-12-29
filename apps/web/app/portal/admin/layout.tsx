import { notFound } from "next/navigation";
import { Workspace, adminNav } from "@/components/portal/shell/Frame";
import Sidebar from "@/components/portal/shell/Sidebar";
import { viewerAccess } from "@/hosted/portal-data.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* The agency's screens, for staff: their own sidebar. Anyone who isn't
   agency staff gets a plain 404 here, and again on every page (staffPage),
   since a layout isn't drawn again on every move. */

export default async function AdminLayout({ children }: LayoutProps<"/portal/admin">) {
  const viewer = await requireViewer("/portal/admin");
  const access = await asViewer(viewer, (sql) => viewerAccess(sql, viewer.userId), { read: true, label: "frame:admin" });
  if (!access.agencyRole) notFound();
  return <Workspace sidebar={<Sidebar label="Agency" sections={adminNav("/portal", access.agencyRole === "owner")} />}>{children}</Workspace>;
}
