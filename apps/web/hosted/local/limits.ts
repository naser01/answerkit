import { DEFAULT_AUDIT_PAGES, loadWorkspace } from "@answerkit/core";
import type { Cadence, Limits } from "../plans.ts";

/* ---------------------------------------------------------------
   What a workspace on the person's own computer may do: whatever its
   own answerkit.yaml says. There is no plan; the money is theirs, spent
   with their keys, and the kit keeps to the caps they set. The app
   never writes that file from here.
   --------------------------------------------------------------- */

export function localLimits(dir: string): Limits {
  const { settings } = loadWorkspace(dir);
  const days = settings.schedule.track.length;
  const checks: Cadence = days >= 7 ? "daily" : days ? "weekly" : "off";
  return {
    questions: Infinity,
    assistants: settings.assistants,
    answersPerQuestion: settings.answersPerQuestion,
    checks,
    perWeek: settings.content.perWeek,
    writeDays: settings.content.days,
    fixes: settings.schedule.fix.length > 0,
    audit: true,
    crawlPages: settings.audit?.pages ?? DEFAULT_AUDIT_PAGES,
    citedPages: 50,
    reportDays: 365,
    sites: 1,
    places: Infinity,
    competitors: null,
    answersPerMonth: settings.caps.answersPerMonth ?? null,
    articlesPerMonth: null,
    improvementsPerMonth: null,
    rewritesPerMonth: null,
    caps: { perRunUsd: settings.caps.perRunUsd, perMonthUsd: settings.caps.perMonthUsd },
    writerModel: settings.schedule.writerModel,
  };
}
