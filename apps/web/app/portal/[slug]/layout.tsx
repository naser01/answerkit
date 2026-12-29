import { notFound } from "next/navigation";
import { PlanLine, Workspace, brandNav } from "@/components/portal/shell/Frame";
import Sidebar from "@/components/portal/shell/Sidebar";
import { ClientView, SeeAsClient } from "@/components/portal/shell/ViewAs";
import { loadBrandFrame } from "@/hosted/shell.ts";
import { asViewer, requireViewer } from "@/lib/server/auth";

/* ---------------------------------------------------------------
   A brand's frame: its sidebar, beside every page of the
   brand. It's read once, as the signed-in person, when the brand is
   entered; moving between the brand's pages doesn't read it again (the
   pages' own loading outlines show at once instead), and an action
   that changes it redraws it.

   A brand the person can't read is a plain 404 here, before anything
   is sent. Each page still checks the session and asks the database
   for itself: a layout isn't drawn again on every move, so it can't be
   the only check.

   A staff member can see the brand as its client admins do: the
   frame is then drawn with their rights, and the page under a bar that
   says so, read-only, until they go back.
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;

export default async function BrandLayout({ children, params }: LayoutProps<"/portal/[slug]">) {
  const { slug } = await params;
  if (!SLUG.test(slug)) notFound();
  const viewer = await requireViewer(`/portal/${slug}`);
  const frame = await asViewer(viewer, (sql) => loadBrandFrame(sql, slug), { read: true, label: "frame:brand" });
  if (!frame) notFound();
  const base = `/portal/${slug}`;
  const footer = (
    <>
      {frame.can.staff && <SeeAsClient slug={frame.slug} />}
      <PlanLine frame={frame} base={base} />
    </>
  );
  return (
    <Workspace sidebar={<Sidebar label={frame.name} slug={frame.slug} sections={brandNav(frame, base)} footer={footer} />}>
      {frame.asClient ? (
        <ClientView slug={frame.slug} name={frame.name}>
          {children}
        </ClientView>
      ) : (
        children
      )}
    </Workspace>
  );
}
