import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import Notice from "@/components/portal/ui/Notice";
import BrandList, { type BrandQuery } from "@/components/portal/brands/BrandList";
import { Solo } from "@/components/portal/shell/Frame";
import { EmptyState, PageHeader } from "@/components/portal/ui/parts";
import { listOrganizations, viewerAccess } from "@/hosted/portal-data.ts";
import { LAST_BRAND_COOKIE } from "@/lib/last-brand";
import { asViewer, requireViewer } from "@/lib/server/auth";
import { instance } from "@/instance.config";

export const metadata: Metadata = {
  title: "Your brands",
  robots: { index: false, follow: false },
};

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value.slice(0, 80) : "");

/* The brand list (a table for staff, with search and filters). A
   client with one brand goes straight to it; just signed in, someone
   with several goes to the one they opened last. */
export default async function PortalHome({ searchParams }: PageProps<"/portal">) {
  const query = await searchParams;
  const viewer = await requireViewer("/portal");
  const [orgs, access] = await asViewer(viewer, (sql) => Promise.all([listOrganizations(sql), viewerAccess(sql, viewer.userId)]), { read: true, label: "portal:brands" });

  // A client with one brand goes straight to it.
  if (!access.agencyRole && orgs.length === 1) redirect(`/portal/${orgs[0].slug}`);
  // Just signed in: the brand used last, if they can still read it. The list itself stays reachable.
  if (query.from === "signin") {
    const last = (await cookies()).get(LAST_BRAND_COOKIE)?.value;
    if (last && orgs.some((org) => org.slug === last)) redirect(`/portal/${last}`);
  }
  const wanted: BrandQuery = { q: one(query.q), kind: one(query.kind), state: one(query.state) };

  return (
    <Solo>
      <Notice text={typeof query.notice === "string" ? query.notice.slice(0, 300) : undefined} />
      {orgs.length ? (
        <BrandList orgs={orgs} staff={Boolean(access.agencyRole)} query={wanted} />
      ) : (
        <>
          <PageHeader title="Nothing here yet" />
          <EmptyState
            title="Your account isn't linked to a brand yet"
            action={
              instance.signUps ? (
                <Link href="/start" className="underline">
                  Start a free trial for your own brand
                </Link>
              ) : undefined
            }
          >
            Ask your {instance.name} contact{instance.support ? ` (${instance.support})` : ""} to add you{instance.signUps ? ", or start a free trial" : ""}.
          </EmptyState>
        </>
      )}
    </Solo>
  );
}
