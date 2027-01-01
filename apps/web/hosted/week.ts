import { loadPlan, weekPlan, type Scorecard, type Week, type WeekItem, type WeekOutcome } from "@answerkit/core";
import type { Sql } from "./lib/db.ts";
import { approvalBlocks, planItems, readJson, screenOrg, type DraftRights, type PlanItem, type ScreenOrg } from "./drafts.ts";
import { hasWorkspace } from "./workspaces.ts";

/* ---------------------------------------------------------------
   Content → This week: the week's new pages and improvements, each with
   why it's in the plan and its figures, and what became of the week
   before's. The list is the kit's own (`answerkit plan --week`), so the
   screen, the Monday email and the command can't disagree.
   --------------------------------------------------------------- */

export type WeekRow = PlanItem & {
  why: string;
  evidence: string[];
  /** What a swap would bring in. */
  next: WeekItem["next"];
  page: string | null;
  /** Waiting for review: why it can't be approved as it stands. */
  blocked: string[];
};
export type LastRow = { id: string; title: string; kind: PlanItem["kind"]; state: WeekOutcome["state"]; url: string | null };
export type WeekScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  from: string;
  to: string;
  items: WeekRow[];
  /** Last week's, without those still on this week's list. */
  last: { from: string; to: string; items: LastRow[] };
  /** False before the first plan is made. */
  planned: boolean;
};

const EMPTY = { from: "", to: "", items: [], last: { from: "", to: "", items: [] } };

/** The brand's week, read as the signed-in user: the database decides whether the brand exists for them. */
export async function loadWeekScreen(sql: Sql, slug: string, now = new Date()): Promise<WeekScreen | null> {
  const found = await screenOrg(sql, slug);
  if (!found) return null;
  const { org, rights, dir } = found;
  // planItems first: it refuses a plan or a content folder that is a link, before anything is read.
  const items = hasWorkspace(org.id) ? new Map(planItems(dir).map((item) => [item.id, item])) : null;
  const plan = items && loadPlan(dir);
  if (!items || !plan) return { org, rights, ...EMPTY, planned: false };
  const week: Week = weekPlan(dir, plan, now);
  const listed = new Set(week.items.map(({ piece }) => piece.id));
  return {
    org,
    rights,
    from: week.from,
    to: week.to,
    items: week.items.map(({ piece, why, evidence, next }) => {
      const item = items.get(piece.id)!;
      const blocked = item.status === "review" && !item.ready ? approvalBlocks(piece, readJson<Scorecard>(dir, `content/${piece.id}/scorecard.json`), item.openComments) : [];
      return { ...item, why, evidence, next, page: piece.page, blocked };
    }),
    last: { from: week.last.from, to: week.last.to, items: week.last.items.filter(({ piece }) => !listed.has(piece.id)).map(({ piece, state, url }) => ({ id: piece.id, title: piece.title, kind: piece.kind, state, url })) },
    planned: true,
  };
}
