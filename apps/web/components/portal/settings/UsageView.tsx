import { sellsPlans } from "@/hosted/selling.ts";
import Link from "next/link";
import type { ReactNode } from "react";
import { Card, PageHeader } from "@/components/portal/ui/parts";
import type { UsageScreen } from "@/hosted/usage.ts";
import styles from "./settings.module.css";

/* ---------------------------------------------------------------
   Settings → Usage: this month's answers, articles and
   page improvements against the plan's most, and for the agency's
   staff what they cost (data.cost is null for everyone else).
   --------------------------------------------------------------- */

const monthFormat = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
const count = (value: number) => value.toLocaleString("en");
const usd = (value: number) => `$${value.toFixed(2)}`;

export function Meter({ value, of }: { value: number; of: number | null }) {
  if (!of) return null;
  const share = Math.max(0, Math.min(1, value / of));
  return (
    <div className={styles.meter} role="img" aria-label={`${value} of ${of}`}>
      <span style={{ width: `${Math.round(share * 100)}%` }} />
    </div>
  );
}

function Used({ label, used, of, here, note }: { label: string; used: number; of: number | null; /** This site's part, when the plan covers several. */ here: number | null; note: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {count(used)}
        {of ? <span className={styles.muted}> of up to {count(of)}</span> : null}
      </dd>
      <Meter value={used} of={of} />
      <span className={styles.fieldNote}>
        {here !== null && `${count(here)} by this site. `}
        {note}
      </span>
    </div>
  );
}

export default function UsageView({ data, base }: { data: UsageScreen; base: string }) {
  const { answers, articles, improvements, questions, pages, cost } = data;
  const several = data.sites > 1;
  const selling = sellsPlans();
  const here = (value: number) => (several ? value : null);
  // What a finished number stops, said once it has: nothing is charged past it.
  const reached = (item: { used: number; of: number | null }) => Boolean(item.of) && item.used >= item.of!;
  const again = data.trial ? "Choose a plan to carry on." : `They start again on ${dayFormat.format(data.until)}.`;
  return (
    <>
      <PageHeader eyebrow="Settings" title="Usage" meta={`${monthFormat.format(data.since)}, in UTC. The counts start again on ${dayFormat.format(data.until)}`} />
      <div className={styles.grid}>
        <Card id="usage" title={several ? `This month, across ${selling ? "the plan's " : ""}${data.sites} sites` : "This month"} action={data.rights.billing && (selling || data.covers > 1) ? <Link href={`${base}/settings/billing`}>{selling ? "Your plan" : "Its sites"} →</Link> : undefined}>
          <dl className={styles.usage}>
            <Used label="Answers" used={answers.used} of={answers.of} here={here(answers.here)} note={reached(answers) ? `This month's answers are used, so checks wait. ${again}` : "Each question on each assistant, each time it's asked. Those still on their way count too."} />
            <Used label="Questions asked" used={questions.used} of={questions.of} here={here(questions.here)} note="Asked now, the paused ones left out." />
            <Used
              label={data.trial ? "Articles, in the trial" : "Articles"}
              used={articles.used}
              of={articles.of}
              here={here(articles.here)}
              note={articles.of === 0 ? selling ? "This plan doesn't write articles." : "The limits have no articles." : reached(articles) ? `All of them are written. ${again}` : "New articles written. A revision doesn't count again."}
            />
            <Used
              label="Page improvements"
              used={improvements.used}
              of={improvements.of}
              here={here(improvements.here)}
              note={improvements.of === 0 && !improvements.used ? selling ? "This plan doesn't include them." : "The limits have none." : reached(improvements) ? `All of them are made. ${again}` : `${improvements.refreshes} ${improvements.refreshes === 1 ? "page" : "pages"} updated and approved, ${improvements.fixes} ${improvements.fixes === 1 ? "fix" : "fixes"} from the audit made.`}
            />
            <div>
              <dt>Pages in the last audit</dt>
              <dd>
                {pages.used === null ? "Not yet" : count(pages.used)}
                {pages.used !== null && pages.of ? <span className={styles.muted}> of up to {count(pages.of)}</span> : null}
              </dd>
              {pages.used !== null && <Meter value={pages.used} of={pages.of} />}
              <span className={styles.fieldNote}>Each audit counts on its own.</span>
            </div>
          </dl>
        </Card>
        {cost && (
          <Card id="cost" title="What it cost" action={data.org.plan === "local" ? undefined : <span className={styles.muted}>Staff only</span>}>
            <dl className={styles.usage}>
              <div>
                <dt>In all</dt>
                <dd>
                  {usd(cost.total)}
                  {cost.capUsd !== null && <span className={styles.muted}> of a {usd(cost.capUsd)} cap</span>}
                </dd>
                <Meter value={cost.total} of={cost.capUsd} />
              </div>
              <div>
                <dt>Checks</dt>
                <dd>{usd(cost.checks)}</dd>
              </div>
              <div>
                <dt>Writing and fixes</dt>
                <dd>{usd(cost.writing)}</dd>
              </div>
              <div>
                <dt>Keyword data</dt>
                <dd>{usd(cost.keywords)}</dd>
              </div>
            </dl>
          </Card>
        )}
      </div>
    </>
  );
}
