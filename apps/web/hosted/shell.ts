import type { Sql } from "./lib/db.ts";
import { listVersions, loadWorkspace } from "@answerkit/core";
import { PIECE_ID, screenOrg, trialRowFor } from "./drafts.ts";
import { listOrganizations, viewerAccess } from "./portal-data.ts";
import { trialState, type TrialState } from "./plans.ts";
import { hasWorkspace, type PlanKey } from "./workspaces.ts";

/* ---------------------------------------------------------------
   What the portal's frame shows: the top bar for
   the signed-in person, and the sidebar for one brand. Both are read
   as that person (the caller runs them inside asViewer), so a brand
   they can't read gives nothing, as on every page.

   They're read once when the frame is first drawn; moving between a
   brand's pages doesn't read them again (Next.js keeps a layout), and
   an action that changes what they show redraws them.
   --------------------------------------------------------------- */

export type FrameBrand = { slug: string; name: string; kind: "agency" | "client" | "prospect" };

export type TopFrame = {
  email: string | null;
  agencyRole: string | null;
  /** The brands the person can read, for the switcher: clients first. */
  brands: FrameBrand[];
};

/** The top bar: who's signed in, their agency role if any, and the brands they can switch between. */
export async function loadTopFrame(sql: Sql, userId: string, email: string | null): Promise<TopFrame> {
  const [orgs, access] = await Promise.all([listOrganizations(sql), viewerAccess(sql, userId)]);
  return { email, agencyRole: access.agencyRole, brands: orgs.map((org) => ({ slug: org.slug, name: org.name, kind: org.kind })) };
}

export type BrandFrame = {
  slug: string;
  name: string;
  kind: "agency" | "client" | "prospect";
  website: string | null;
  plan: PlanKey | null;
  selfServe: boolean;
  /** Drafts waiting for review: the count on Content. */
  waiting: number;
  paused: boolean;
  pausedBy: "staff" | "billing" | null;
  busy: string | null;
  /** What the frame offers this person: Settings items (content: the pace and hands-off approval), and the staff's tools. */
  can: { plan: boolean; billing: boolean; staff: boolean; content: boolean; members: boolean };
  /** On the free trial: whether setup is done, and where the trial stands. */
  trial: { setupDone: boolean; state: TrialState } | null;
  /** A staff member seeing the brand as its client admins do; the frame says so and offers the way back. */
  asClient: boolean;
};

/** The brand's sidebar, or null when the person can't read the brand. One flight: the brand row and its trial row go together. */
export async function loadBrandFrame(sql: Sql, slug: string, now = new Date()): Promise<BrandFrame | null> {
  const [found, row] = await Promise.all([screenOrg(sql, slug), trialRowFor(sql, slug)]);
  if (!found) return null;
  const { org, rights, dir } = found;
  const trial =
    org.plan === "trial" && row && hasWorkspace(org.id)
      ? { setupDone: Boolean(row.setup_done_at), state: trialState(dir, row.trial_started_at ? new Date(row.trial_started_at) : null, now, row.trial_written_before ?? 0) }
      : null;
  return {
    slug: org.slug,
    name: org.name,
    kind: org.kind,
    website: org.website,
    plan: org.plan,
    selfServe: org.selfServe,
    waiting: org.waiting,
    paused: org.paused,
    pausedBy: org.pausedBy,
    busy: org.busy,
    can: { plan: rights.plan, billing: rights.billing && org.selfServe, staff: rights.staff, content: (rights.plan || rights.approve) && org.writes && org.plan !== "local", members: rights.members },
    trial,
    asClient: found.asClient,
  };
}

export type BrandStatus = {
  /** What holds the workspace now ("scheduled run", "revise <piece>"…), or null. */
  busy: string | null;
  waiting: number;
  paused: boolean;
  /** For a piece asked about: its latest version's number (a revision adds one). */
  version?: number | null;
  /** The site's first audit, while it runs and once it's done: how many pages it has read, and its score. */
  firstAudit: { state: "running" | "done" | "failed"; pages: number; score: number | null } | null;
  /** Before the welcome steps are done: whether the questions have been drafted from the site yet. */
  drafted?: boolean;
};

/**
 * What the browser asks while something is running (/portal/<brand>/status):
 * whether a run or a revision still holds the workspace, and the count
 * of drafts waiting. Null when the person can't read the brand.
 */
export async function loadStatus(sql: Sql, slug: string, piece: string | null = null): Promise<BrandStatus | null> {
  if (piece !== null && !PIECE_ID.test(piece)) return null;
  const found = await screenOrg(sql, slug);
  if (!found) return null;
  const audit = found.firstAudit;
  const status: BrandStatus = {
    busy: found.org.busy,
    waiting: found.org.waiting,
    paused: found.org.paused,
    firstAudit: audit ? { state: audit.state, pages: audit.pages, score: audit.score ?? null } : null,
  };
  if (piece && hasWorkspace(found.org.id)) status.version = listVersions(found.dir, piece).at(-1)?.n ?? null;
  if (!found.setupDone && found.org.selfServe && hasWorkspace(found.org.id)) status.drafted = loadWorkspace(found.dir).questions.length > 0;
  return status;
}
