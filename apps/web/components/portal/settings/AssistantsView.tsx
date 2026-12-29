import { sellsPlans } from "@/hosted/selling.ts";
import Link from "next/link";
import { Card, EmptyState, PageHeader, Pill } from "@/components/portal/ui/parts";
import { ageWords } from "@/components/portal/visibility/parts";
import type { AssistantsScreen } from "@/hosted/usage.ts";
import styles from "./settings.module.css";

/* ---------------------------------------------------------------
   Settings → Assistants: the assistants the plan asks,
   how each is asked, and how complete its answers are. The plan decides
   which; nothing here changes them.
   --------------------------------------------------------------- */

const HOW: Record<AssistantsScreen["assistants"][number]["mode"], string> = {
  app: "Read from the product people use, through a data provider.",
  search: "Asked through its API, with web search on. What a person sees in the app can differ.",
  memory: "Asked without search: what the model already knows.",
};
const PACE = { daily: "every day", weekly: "every week", monthly: "every month", off: null } as const;

export default function AssistantsView({ data, base }: { data: AssistantsScreen; base: string }) {
  const { org, assistants, answersPerQuestion } = data;
  const pace = data.checks ? PACE[data.checks] : null;
  return (
    <>
      <PageHeader eyebrow="Settings" title="Assistants" meta={`Who ${org.name}'s questions are put to, and how`} />
      <div className={styles.grid}>
        <Card id="assistants" title={org.plan === "local" ? "In your settings" : sellsPlans() ? "On your plan" : "Asked for you"} action={<Link href={`${base}/visibility`}>What they say →</Link>}>
          {assistants.length ? (
            <div className={styles.form}>
              <p className={styles.fieldNote}>
                {pace
                  ? `${data.questions === null ? "Every question that isn't paused" : `Up to ${data.questions} questions`}, ${pace}, ${answersPerQuestion === 1 ? "once" : `${answersPerQuestion} times`} on each.`
                  : org.plan === "local" ? "No checks are scheduled: npx answerkit check asks them, and npx answerkit schedule sets the days." : "No checks are scheduled."}{" "}
                {org.plan === "local" && "Which assistants are asked is set in answerkit.yaml. "}
                Each way of asking is counted on its own, never added to another.
              </p>
              <ul className={styles.assistantList}>
                {assistants.map((item) => (
                  <li key={item.key}>
                    <p className={styles.assistantLine}>
                      <b>{item.name}</b> <Pill>{item.modeLabel}</Pill>
                    </p>
                    <p className={styles.fieldNote}>{HOW[item.mode]}</p>
                    <p className={styles.fieldNote}>
                      {item.health
                        ? `${item.health.collected} of ${item.health.expected} answers collected in the last ${data.days} days${item.health.failed ? `, ${item.health.failed} failed` : ""}${item.health.waiting ? `, ${item.health.waiting} waiting` : ""}. Newest: ${ageWords(item.health.newest, data.today)}.`
                        : "Not asked yet: the next check asks it."}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <EmptyState title="No plan yet">The assistants asked depend on the plan.</EmptyState>
          )}
        </Card>
      </div>
    </>
  );
}
