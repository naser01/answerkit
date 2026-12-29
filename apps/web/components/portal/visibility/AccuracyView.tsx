import { Card, EmptyState, Pill } from "@/components/portal/ui/parts";
import type { VisibilityScreen } from "@/hosted/visibility.ts";
import { confirmStatementAction, statementRightAction, takeBackAction } from "@/lib/server/visibility-actions";
import { filtersOf, visibilityHref } from "./address";
import { AnswerForm, dayWords, plural } from "./parts";
import styles from "./visibility.module.css";

/* ---------------------------------------------------------------
   Visibility → Accuracy: what the answers say about you
   that may be wrong. Prices, numbers and product names a rule found
   that facts.md doesn't have, or has differently: confirm it's wrong
   (it goes into its check's statements.yaml) or say it's right (not
   proposed again). Below, the statements confirmed so far.
   --------------------------------------------------------------- */

const KIND_WORDS: Record<string, string> = { wrong: "Contradicts your facts", unsupported: "Not in your facts", outdated: "Outdated" };

export default function AccuracyView({ data, base, preview = false }: { data: VisibilityScreen; base: string; preview?: boolean }) {
  const d = data.dashboard!;
  const can = data.rights.plan && !preview;
  const here = visibilityHref(base, "/accuracy", filtersOf(data));
  const slug = data.org.slug;

  return (
    <div className={styles.stack}>
      <Card title="Possibly wrong" action={d.proposed?.length ? <span className={styles.muted}>{plural(d.proposed.length, "statement")} to check</span> : null}>
        {d.proposed === null ? (
          <p className={styles.muted}>The answers in this period haven&apos;t been read for the points they make yet, so nothing is proposed.</p>
        ) : d.proposed.length ? (
          <ul className={styles.proposals}>
            {d.proposed.slice(0, 30).map((item) => (
              <li key={`${item.check}:${item.answer}:${item.says}`}>
                <div>
                  <p>
                    <b>“{item.says}”</b>
                  </p>
                  <p className={styles.small}>
                    {item.assistant}, {dayWords(item.day)}, asked “{item.question}”
                  </p>
                  <p>
                    <Pill tone={item.kind === "wrong" ? "red" : "amber"}>{KIND_WORDS[item.kind] ?? item.kind}</Pill> {item.why}
                  </p>
                  {item.fact && <p className={styles.small}>Your facts: {item.fact}</p>}
                  {item.source && <p className={styles.small}>Probably from {item.source}</p>}
                </div>
                {can && (
                  <div className={styles.answerButtons}>
                    <AnswerForm
                      action={confirmStatementAction}
                      slug={slug}
                      here={here}
                      fields={{ check: item.check, answer: item.answer, says: item.says, fact: item.fact, why: item.why, kind: item.kind }}
                      label="Confirm it's wrong"
                      pending="Confirming…"
                    />
                    <AnswerForm action={statementRightAction} slug={slug} here={here} fields={{ says: item.says }} label="It's right" variant="quiet" />
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.muted}>Nothing proposed: every price, number and product name the answers gave matches your facts, or isn&apos;t about you.</p>
        )}
      </Card>

      <Card title="Confirmed wrong">
        {d.statements === null ? (
          <EmptyState title="None confirmed yet">When you confirm a statement above, it&apos;s counted here and in what to do next, with the fact it contradicts.</EmptyState>
        ) : d.statements.length ? (
          <ul className={styles.plainList}>
            {d.statements.map((statement, index) => (
              <li key={index} className={styles.statement}>
                <p>
                  <b>“{statement.says}”</b> <Pill tone="red">{KIND_WORDS[statement.kind] ?? statement.kind}</Pill>
                </p>
                <p className={styles.small}>
                  {statement.assistant}, {dayWords(statement.day)}, asked “{statement.question}”
                </p>
                <p className={styles.small}>The fact: {statement.fact}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.muted}>The checks in this period were reviewed, and no statement was wrong.</p>
        )}
      </Card>

      {data.decisions.notWrong.length > 0 && (
        <details className={styles.answers}>
          <summary>Statements you said are right ({data.decisions.notWrong.length})</summary>
          <ul>
            {data.decisions.notWrong.map((says) => (
              <li key={says}>
                <span>“{says}”</span>
                {can && <AnswerForm action={takeBackAction} slug={slug} here={here} fields={{ list: "not_wrong", item: says }} label="Take back" variant="quiet" />}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
