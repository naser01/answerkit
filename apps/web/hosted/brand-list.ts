import type { OrgListItem } from "./portal-data.ts";

/* The brand list's search and filters, in the address: ?q=, ?kind=
   and ?state=. Apart from the list (components/portal/brands) so
   test:results can check them. */

export type BrandQuery = { q: string; kind: string; state: string };

export const KINDS: Record<string, string> = { client: "Clients", prospect: "Free checks", agency: "Agency" };
export const STATES: Record<string, string> = { needs: "Needs you", paused: "Paused", trial: "On a trial", setup: "Setting up" };

/** The filters to offer. Free checks and trials come from people signing up: where nobody may,
    their filters show only when a brand has one (or one is already chosen). */
export function filtersFor(orgs: Pick<OrgListItem, "kind" | "plan">[], signUps: boolean, query: Pick<BrandQuery, "kind" | "state">) {
  const checks = signUps || query.kind === "prospect" || orgs.some((org) => org.kind === "prospect");
  const trials = signUps || query.state === "trial" || query.state === "setup" || orgs.some((org) => org.plan === "trial");
  return {
    kinds: Object.entries(KINDS).filter(([key]) => key !== "prospect" || checks),
    states: Object.entries(STATES).filter(([key]) => (key !== "trial" && key !== "setup") || trials),
  };
}

/** The brands the query asks for, in the list's order. */
export function filterBrands<T extends Pick<OrgListItem, "name" | "slug" | "website" | "kind" | "waiting" | "alerts" | "paused" | "plan" | "setupDone">>(orgs: T[], query: BrandQuery) {
  const words = query.q.trim().toLowerCase();
  return orgs.filter((org) => {
    if (words && !`${org.name} ${org.slug} ${org.website ?? ""}`.toLowerCase().includes(words)) return false;
    if (query.kind in KINDS && org.kind !== query.kind) return false;
    if (query.state === "needs" && !(org.waiting > 0 || org.alerts > 0)) return false;
    if (query.state === "paused" && !org.paused) return false;
    if (query.state === "trial" && org.plan !== "trial") return false;
    if (query.state === "setup" && !(org.plan === "trial" && !org.setupDone)) return false;
    return true;
  });
}
