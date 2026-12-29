import type { ReactNode } from "react";
import type { OrgListItem } from "@/hosted/portal-data.ts";
import type { BrandFrame } from "@/hosted/shell.ts";
import type { ScreenOrg } from "@/hosted/drafts.ts";
import { AppFrame, PlanLine, Solo, Workspace, adminNav, brandNav } from "./Frame";
import Sidebar from "./Sidebar";
import { TopBarView } from "./TopBar";

/* ---------------------------------------------------------------
   The development preview's frame (/dev/portal, development only):
   the same top bar and sidebar as the portal, from the preview's own
   data, since the preview sits outside app/portal's layouts. Every
   Settings and staff item is shown, as for the agency's owner.
   --------------------------------------------------------------- */

const BASE = "/dev/portal";

type BrandLike = Pick<ScreenOrg, "slug" | "name"> & Partial<Pick<ScreenOrg, "kind" | "website" | "plan" | "selfServe" | "waiting" | "paused" | "pausedBy" | "busy">>;

function previewBrand(org: BrandLike, orgs: OrgListItem[]): BrandFrame {
  return {
    slug: org.slug,
    name: org.name,
    kind: org.kind ?? orgs.find((item) => item.slug === org.slug)?.kind ?? "client",
    website: org.website ?? null,
    plan: org.plan ?? null,
    selfServe: org.selfServe ?? false,
    waiting: org.waiting ?? 0,
    paused: org.paused ?? false,
    pausedBy: org.pausedBy ?? null,
    busy: org.busy ?? null,
    can: { plan: true, billing: true, staff: true, content: true, members: true },
    trial: null,
    asClient: false,
  };
}

export default function PreviewFrame({ orgs, brand, admin = false, children }: { orgs: OrgListItem[]; brand?: BrandLike | null; admin?: boolean; children: ReactNode }) {
  const top = { email: null, agencyRole: null, brands: orgs.map((org) => ({ slug: org.slug, name: org.name, kind: org.kind })) };
  const frame = brand ? previewBrand(brand, orgs) : null;
  const base = frame ? `${BASE}/${frame.slug}` : BASE;
  return (
    <AppFrame top={<TopBarView data={top} base={BASE} preview />}>
      {frame ? (
        <Workspace sidebar={<Sidebar label={frame.name} slug={frame.slug} sections={brandNav(frame, base)} footer={<PlanLine frame={frame} base={base} />} />}>{children}</Workspace>
      ) : admin ? (
        <Workspace sidebar={<Sidebar label="Agency" sections={adminNav(BASE, true)} />}>{children}</Workspace>
      ) : (
        <Solo>{children}</Solo>
      )}
    </AppFrame>
  );
}
