import { WEEKDAYS } from "../planning/plan.ts";
import type { Workspace } from "../workspace/load.ts";
import { costHistory, createRun, jobStates, planFromWorkspace, quoteJobs } from "./run.ts";
import type { CheckRecords } from "./store.ts";

/* ---------------------------------------------------------------
   Tracking's pace, priced. A check is quoted as `check` quotes it
   (from what earlier answers cost, else list prices), and a month
   holds 52 / 12 of each weekday. Daily tracking is seven of them:
   about 30 checks a month, so it's quoted before it's turned on.
   --------------------------------------------------------------- */

export const CHECKS_A_MONTH_PER_DAY = 52 / 12;

export type PaceQuote = {
  /** The weekdays a check runs on. */
  days: string[];
  checksPerMonth: number;
  perCheck: { answers: number; typicalUsd: number; maxUsd: number; measured: boolean };
  perMonth: { typicalUsd: number; maxUsd: number };
  /** per_month_usd in answerkit.yaml, which every paid call counts against. */
  capUsd: number;
  /** About how many checks a month the cap pays for at the usual cost (writing and the rest aside). */
  checksWithinCap: number;
  /** The usual month fits under the cap. */
  fits: boolean;
};

/** The weekdays in `schedule: track:` ("daily" already read as all seven; "rechecks" isn't a weekday). */
export function trackingDays(track: string[]) {
  return WEEKDAYS.filter((day) => track.includes(day));
}

/**
 * The fewest days between two tracking days, at most 7: a tracking day
 * skips its check when one finished fewer days ago than this (or 4).
 */
export function trackingGap(track: string[]) {
  const days = trackingDays(track).map((day) => WEEKDAYS.indexOf(day));
  if (days.length < 2) return 7;
  let gap = 7;
  days.forEach((day, index) => {
    const next = days[(index + 1) % days.length];
    gap = Math.min(gap, (next - day + 7) % 7 || 7);
  });
  return gap;
}

/** What tracking costs a month on these weekdays (default: the schedule's), each check quoted from the workspace. */
export function quotePace(workspace: Workspace, history: CheckRecords[], track: string[] = workspace.settings.schedule.track): PaceQuote {
  const planned = planFromWorkspace(workspace);
  const run = createRun({ id: "quote", ...planned });
  const states = jobStates(run, { calls: [], answers: [], extractions: [], failures: [], damaged: 0 });
  const quote = quoteJobs(states, run.extractModel, costHistory(history));
  const days = trackingDays(track);
  const checksPerMonth = days.length * CHECKS_A_MONTH_PER_DAY;
  const capUsd = workspace.settings.caps.perMonthUsd;
  return {
    days,
    checksPerMonth,
    perCheck: { answers: quote.toAsk, typicalUsd: quote.typicalUsd, maxUsd: quote.maxUsd, measured: quote.perAssistant.some((item) => item.measured) },
    perMonth: { typicalUsd: checksPerMonth * quote.typicalUsd, maxUsd: checksPerMonth * quote.maxUsd },
    capUsd,
    checksWithinCap: quote.typicalUsd > 0 ? Math.floor(capUsd / quote.typicalUsd) : 0,
    fits: checksPerMonth * quote.typicalUsd <= capUsd,
  };
}
