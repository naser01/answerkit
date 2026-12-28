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
  /** Checks on each of them: one, or as many as `times:` has. */
  perDay: number;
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

/**
 * The time of day a run started now belongs to: the latest of `times`
 * that has come (null before the first). Each is one check.
 */
export function trackingWindow(times: string[], now: Date): { time: string; start: Date } | null {
  let window: { time: string; start: Date } | null = null;
  for (const time of times) {
    const [hour, minute] = time.split(":").map(Number);
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
    if (start <= now) window = { time, start };
  }
  return window;
}

/** What tracking costs a month on these weekdays and times (default: the schedule's), each check quoted from the workspace. */
export function quotePace(workspace: Workspace, history: CheckRecords[], track: string[] = workspace.settings.schedule.track, times: string[] = workspace.settings.schedule.times ?? []): PaceQuote {
  const planned = planFromWorkspace(workspace);
  const run = createRun({ id: "quote", ...planned });
  const states = jobStates(run, { calls: [], answers: [], extractions: [], failures: [], damaged: 0 });
  const quote = quoteJobs(states, run.extractModel, costHistory(history), { queued: true });
  const days = trackingDays(track);
  const perDay = Math.max(1, times.length);
  const checksPerMonth = days.length * perDay * CHECKS_A_MONTH_PER_DAY;
  const capUsd = workspace.settings.caps.perMonthUsd;
  return {
    days,
    perDay,
    checksPerMonth,
    perCheck: { answers: quote.toAsk, typicalUsd: quote.typicalUsd, maxUsd: quote.maxUsd, measured: quote.perAssistant.some((item) => item.measured) },
    perMonth: { typicalUsd: checksPerMonth * quote.typicalUsd, maxUsd: checksPerMonth * quote.maxUsd },
    capUsd,
    checksWithinCap: quote.typicalUsd > 0 ? Math.floor(capUsd / quote.typicalUsd) : 0,
    fits: checksPerMonth * quote.typicalUsd <= capUsd,
  };
}
