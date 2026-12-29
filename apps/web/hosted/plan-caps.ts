import type { Limits, PaidPlan } from "./plans.ts";

/**
 * The dollar caps on a plan's AI spending, a run and a month. The paid
 * plans' can be changed in Admin → Plans; a deployment can replace this file.
 */
export const PLAN_CAPS: Record<PaidPlan | "trial" | "free_check", Limits["caps"]> = {
  starter: { perRunUsd: 5, perMonthUsd: 50 },
  growth: { perRunUsd: 10, perMonthUsd: 100 },
  pro: { perRunUsd: 25, perMonthUsd: 250 },
  trial: { perRunUsd: 5, perMonthUsd: 5 },
  free_check: { perRunUsd: 5, perMonthUsd: 5 },
};
