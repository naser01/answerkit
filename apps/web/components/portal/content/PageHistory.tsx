import { answersLine, CHANGE_WORDS, type PageChange, type PageHistory, type PageState } from "@answerkit/core";
import { Pill, type Tone } from "@/components/portal/ui/parts";
import { onDate, readable } from "./shared";
import styles from "./content.module.css";

/* ---------------------------------------------------------------
   What was done to a page and what came of it: each change with its
   date, what changed, and its figures before and after. Shown on a
   piece's page and in Results, from the kit's own histories.
   --------------------------------------------------------------- */

const STATE: Record<PageState, { label: string; tone: Tone }> = {
  waiting: { label: "Waiting for its re-check", tone: "blue" },
  up: { label: "Moved up", tone: "green" },
  holding: { label: "Holding", tone: "green" },
  "no-change": { label: "No clear change", tone: "neutral" },
  down: { label: "Moved down", tone: "red" },
  "not-measured": { label: "Not measured", tone: "neutral" },
  stopped: { label: "Stopped", tone: "amber" },
  "left-alone": { label: "Left alone", tone: "neutral" },
};

export function PageStatePill({ state }: { state: PageState }) {
  return <Pill tone={STATE[state].tone}>{STATE[state].label}</Pill>;
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function Change({ change }: { change: PageChange }) {
  const { answers, clicks } = change;
  return (
    <li>
      <span className={styles.changeHead}>
        <b>{sentence(CHANGE_WORDS[change.kind])}</b> <span className={styles.muted}>{onDate(change.date)}</span>
      </span>
      {change.changes.length > 0 && (
        <ul className={styles.changeLines}>
          {change.changes.slice(0, 4).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <span className={styles.changeFigures}>{answers ? `${sentence(answersLine(answers))}.` : change.recheck ? `Its questions are asked again on ${onDate(change.recheck)}.` : "No re-check to compare."}</span>
      {clicks && (
        <span className={styles.changeFigures}>
          Google clicks, 28 days: {clicks.before.clicks.toLocaleString("en-GB")} before{clicks.after ? `, ${clicks.after.clicks.toLocaleString("en-GB")} after` : "; the days after aren't in yet"}.
        </span>
      )}
    </li>
  );
}

/** A page's changes, newest first, and what happens next with it. */
export default function PageChanges({ history }: { history: PageHistory }) {
  return (
    <>
      {history.next && <p className={styles.reason}>{readable(history.next)}</p>}
      <ol className={styles.changes}>
        {[...history.changes].reverse().map((change) => (
          <Change key={change.piece} change={change} />
        ))}
      </ol>
    </>
  );
}
