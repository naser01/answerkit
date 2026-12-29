import { after } from "next/server";
import { startFirstAudit } from "@/hosted/first-audit.ts";
import { draftForSignup } from "@/hosted/signup.ts";
import { db } from "./db";

/* ---------------------------------------------------------------
   What a new brand gets while its welcome steps are filled in, after
   the reply: the steps drafted from its site, and the site's first
   audit (decision 10): free, public pages only. Side by side: the audit
   works on a copy and never files back what the drafting writes. For a
   sign-up just confirmed (finish-signup.ts) and for a site added to a
   plan (billing-actions.ts), once each has made the brand. Not a server
   action.
   --------------------------------------------------------------- */

export function beginFirstSteps(slug: string, organizationId: string) {
  after(async () => {
    await Promise.all([
      draftForSignup(db(), organizationId).then(
        (drafted) => {
          if (drafted.drafted) console.log(`setup drafted for ${slug} ($${(drafted.costUsd ?? 0).toFixed(4)})`);
        },
        // The steps ask for questions by hand when the site couldn't be read.
        (error: unknown) => console.error(`drafting for ${slug} failed:`, error instanceof Error ? error.message : error),
      ),
      startFirstAudit(db(), organizationId).then(
        (audited) => {
          if (audited.outcome !== "done") console.error(`first audit for ${slug}: ${audited.outcome}, ${audited.detail}`);
        },
        (error: unknown) => console.error(`first audit for ${slug} failed:`, error instanceof Error ? error.message : error),
      ),
    ]);
  });
}
