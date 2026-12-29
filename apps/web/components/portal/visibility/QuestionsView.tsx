import { planWords } from "@/hosted/selling.ts";
import Link from "next/link";
import type { ReactNode } from "react";
import { answerMarkers, answerParts, type Dashboard, type QuestionView } from "@answerkit/core";
import Submit from "@/components/portal/ui/Submit";
import { buttonClass, Card, EmptyState, Pill } from "@/components/portal/ui/parts";
import { questionAddress, questionAddressIn, questionAt, type VisibilityScreen } from "@/hosted/visibility.ts";
import { askQuestionAction, declineQuestionAction, keepQuestionAction, pauseQuestionAction, takeBackAction, writePageAction } from "@/lib/server/visibility-actions";
import { filterParams, filtersOf, visibilityHref } from "./address";
import { AnswerForm, dayWords, ordinal, pct, plural, RateBar, Section, SidePanel } from "./parts";
import styles from "./visibility.module.css";

/* ---------------------------------------------------------------
   Visibility → Questions: every question against every
   assistant (a grid by topic, or a list to search), the questions worth
   adding and worth pausing, answered in place, against the plan's
   questions a check; and a question's own panel with every answer in
   full, at an address of its own.
   --------------------------------------------------------------- */

export type QuestionFilters = { view: "grid" | "list"; q: string; named: "" | "yes" | "no"; intent: string; tag: string };

const oneOf = (value: string | string[] | undefined) => (typeof value === "string" ? value : null);

/** The list's own filters, from the address. */
export function questionFilters(query: Record<string, string | string[] | undefined>): QuestionFilters {
  const named = oneOf(query.named);
  return {
    view: oneOf(query.view) === "list" ? "list" : "grid",
    q: (oneOf(query.q) ?? "").slice(0, 120),
    named: named === "yes" || named === "no" ? named : "",
    intent: (oneOf(query.intent) ?? "").slice(0, 40),
    tag: (oneOf(query.tag) ?? "").slice(0, 80),
  };
}

/** The same, as the parts of the address to keep when the other filters change. */
export function questionKeep(filters: QuestionFilters) {
  const keep: Record<string, string> = {};
  if (filters.view === "list") keep.view = "list";
  for (const name of ["q", "named", "intent", "tag"] as const) if (filters[name]) keep[name] = filters[name];
  return keep;
}

const FROM_WORDS: Record<string, string> = { searches: "from the assistants' searches", console: "from Google Search Console", competitor: "asked about a competitor", gap: "a gap in your questions" };
const INTENT_WORDS: Record<string, string> = { recommendation: "Recommendation", comparison: "Comparison", alternatives: "Alternatives", pricing: "Pricing", problem: "Problem" };

/** A cell's shade: one hue, light to dark with the rate. */
function heat(n: number, of: number) {
  if (!of) return { className: styles.heatEmpty, style: undefined, text: "–" };
  const value = n / of;
  return {
    className: `${styles.heat} ${value > 0.55 ? styles.heatDark : ""}`,
    style: { background: `color-mix(in srgb, var(--color-cobalt) ${Math.round(14 + value * 86)}%, #fff)` },
    text: `${Math.round(value * 100)}%`,
  };
}

function matches(question: QuestionView, filters: QuestionFilters) {
  if (filters.q && !question.text.toLowerCase().includes(filters.q.toLowerCase())) return false;
  if (filters.named === "yes" && !question.you.n) return false;
  if (filters.named === "no" && question.you.n) return false;
  if (filters.intent && question.intent !== filters.intent) return false;
  if (filters.tag && !question.tags.includes(filters.tag)) return false;
  return true;
}

export default function QuestionsView({
  data,
  base,
  filters: asked,
  open,
  preview = false,
}: {
  data: VisibilityScreen;
  base: string;
  filters: QuestionFilters;
  /** The question whose panel is open, by its address. */
  open: string | null;
  preview?: boolean;
}) {
  const d = data.dashboard!;
  const filters = filtersOf(data);
  const can = data.rights.plan && !preview;
  const keep = questionKeep(asked);
  const listHref = visibilityHref(base, "/questions", filters, keep);
  const here = open ? visibilityHref(base, `/questions/${open}`, filters, keep) : listHref;
  const questionHref = (text: string) => visibilityHref(base, `/questions/${questionAddress(text)}`, filters, keep);
  // A listed question's own page: the same words can be asked in two countries.
  const ownHref = (question: { text: string; question: string; earlier: boolean }) => visibilityHref(base, `/questions/${questionAddressIn(question, d.questions)}`, filters, keep);
  const rowQuestion = new Map(d.questions.map((question) => [question.id, question]));
  const { active, limit } = data.questions;
  const full = limit !== null && active >= limit;
  const intents = [...new Set(d.questions.map((question) => question.intent).filter((intent): intent is string => Boolean(intent)))];
  const tags = [...new Set(d.questions.flatMap((question) => question.tags))].sort();
  const shown = d.questions.filter((question) => matches(question, asked));
  const topics = [...new Set(d.grid.rows.map((row) => row.topic ?? ""))];
  const answered = [...data.decisions.notQuestions.map((item) => ({ list: "not_questions", item, words: "Turned down" })), ...data.decisions.keepAsking.map((item) => ({ list: "keep_asking", item, words: "Kept asking" }))];
  const panelQuestion = open ? questionAt(d.questions, open) : null;

  return (
    <div className={styles.stack}>
      {limit !== null && (
        <div className={styles.meter}>
          <p>
            <b>
              {active} of {limit}
            </b>{" "}
            questions {planWords().on} are asked each check{full ? ": pause one to add another." : "."}
          </p>
          <RateBar value={limit ? active / limit : 0} />
        </div>
      )}

      {d.suggest.add.length > 0 && (
        <Card title="Worth adding" action={<span className={styles.muted}>{plural(d.suggest.add.length, "proposal")}</span>}>
          <ul className={styles.proposals}>
            {d.suggest.add.map((candidate) => (
              <li key={candidate.key}>
                <div>
                  <p className={styles.strong}>{candidate.text ?? (candidate.intent ? `A ${candidate.intent} question` : `A question on ${candidate.topic ?? "a topic"}`)}</p>
                  <p className={styles.small}>
                    {FROM_WORDS[candidate.from] ?? candidate.from} · {candidate.evidence}
                    {candidate.impressions ? ` · ${candidate.impressions.toLocaleString("en")} Google impressions` : ""}
                  </p>
                </div>
                {can && (
                  <div className={styles.answerButtons}>
                    {candidate.text ? (
                      <AnswerForm
                        action={askQuestionAction}
                        slug={data.org.slug}
                        here={here}
                        fields={{ text: candidate.text, intent: candidate.intent, topic: candidate.topic, from: candidate.from }}
                        label="Add"
                        pending="Adding…"
                        variant="primary"
                      />
                    ) : (
                      <form action={askQuestionAction} className={styles.wordIt}>
                        <input type="hidden" name="slug" value={data.org.slug} />
                        <input type="hidden" name="return" value={here} />
                        {candidate.intent && <input type="hidden" name="intent" value={candidate.intent} />}
                        {candidate.topic && <input type="hidden" name="topic" value={candidate.topic} />}
                        <input type="hidden" name="from" value={candidate.from} />
                        <input name="text" required minLength={8} maxLength={300} placeholder="Word it as a buyer would ask" aria-label="The question" />
                        <Submit size="sm" pending="Adding…">
                          Add
                        </Submit>
                      </form>
                    )}
                    <AnswerForm action={declineQuestionAction} slug={data.org.slug} here={here} fields={{ key: candidate.key }} label="No" variant="quiet" />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {d.suggest.pause.length > 0 && (
        <Card title="Worth pausing" action={<span className={styles.muted}>{plural(d.suggest.pause.length, "question")}</span>}>
          <ul className={styles.proposals}>
            {d.suggest.pause.map((candidate) => (
              <li key={candidate.text}>
                <div>
                  <Link href={questionHref(candidate.text)} className={styles.questionLink} scroll={false}>
                    {candidate.text}
                  </Link>
                  <p className={styles.small}>{candidate.evidence}</p>
                </div>
                {can && (
                  <div className={styles.answerButtons}>
                    <AnswerForm action={pauseQuestionAction} slug={data.org.slug} here={here} fields={{ text: candidate.text }} label="Pause" pending="Pausing…" />
                    <AnswerForm action={keepQuestionAction} slug={data.org.slug} here={here} fields={{ text: candidate.text }} label="Keep" variant="quiet" />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Section
        title="Every question"
        lede={`${plural(d.questions.length, "question")} in the period, ${d.grid.assistants.length === 1 ? "on one assistant" : `on ${d.grid.assistants.length} assistants`}: the share of answers that name you.`}
        action={
          <nav className={styles.toggle} aria-label="Show as">
            <Link href={visibilityHref(base, "/questions", filters)} aria-current={asked.view === "grid" ? "page" : undefined} scroll={false}>
              Grid
            </Link>
            <Link href={visibilityHref(base, "/questions", filters, { view: "list" })} aria-current={asked.view === "list" ? "page" : undefined} scroll={false}>
              List
            </Link>
          </nav>
        }
      >
        {asked.view === "grid" ? (
          <div className={styles.scroll}>
            <table className={`${styles.table} ${styles.grid}`}>
              <thead>
                <tr>
                  <th>Question</th>
                  {d.grid.assistants.map((name) => (
                    <th key={name} className={styles.n}>
                      {name}
                    </th>
                  ))}
                  <th className={styles.n}>All</th>
                </tr>
              </thead>
              {topics.map((topic) => (
                <tbody key={topic || "none"}>
                  {topics.length > 1 && (
                    <tr className={styles.groupRow}>
                      <th colSpan={d.grid.assistants.length + 2}>{topic || "No topic"}</th>
                    </tr>
                  )}
                  {d.grid.rows
                    .filter((row) => (row.topic ?? "") === topic)
                    .map((row) => {
                      const all = heat(row.all.n, row.all.of);
                      return (
                        <tr key={row.id}>
                          <td>
                            <Link href={rowQuestion.has(row.id) ? ownHref(rowQuestion.get(row.id)!) : questionHref(row.text)} className={styles.questionLink} scroll={false}>
                              {row.text}
                            </Link>
                            {row.branded && <span className={styles.small}> · names you</span>}
                            {row.note && <span className={styles.small}> · {row.note}</span>}
                          </td>
                          {row.cells.map((cell, index) => {
                            const shade = heat(cell.n, cell.of);
                            return (
                              <td key={index} className={shade.className} style={shade.style} title={cell.of ? `${d.grid.assistants[index]}: ${cell.n} of ${cell.of}${cell.top ? `; named most: ${cell.top}` : ""}` : `${d.grid.assistants[index]}: not asked`}>
                                {shade.text}
                              </td>
                            );
                          })}
                          <td className={all.className} style={all.style} title={`${row.all.n} of ${row.all.of}`}>
                            {all.text}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              ))}
            </table>
          </div>
        ) : (
          <>
            <form method="get" action={`${base}/visibility/questions`} className={styles.search}>
              <input type="hidden" name="view" value="list" />
              {[...filterParams(filters)].map(([name, value]) => (
                <input key={name} type="hidden" name={name} value={value} />
              ))}
              <input type="search" name="q" defaultValue={asked.q} placeholder="Search the questions" aria-label="Search the questions" />
              <select name="named" defaultValue={asked.named} aria-label="Named">
                <option value="">Named or not</option>
                <option value="yes">Names you</option>
                <option value="no">Never names you</option>
              </select>
              {intents.length > 1 && (
                <select name="intent" defaultValue={asked.intent} aria-label="Intent">
                  <option value="">Any intent</option>
                  {intents.map((intent) => (
                    <option key={intent} value={intent}>
                      {INTENT_WORDS[intent] ?? intent}
                    </option>
                  ))}
                </select>
              )}
              {tags.length > 0 && (
                <select name="tag" defaultValue={asked.tag} aria-label="Tag">
                  <option value="">Any tag</option>
                  {tags.map((tag) => (
                    <option key={tag} value={tag}>
                      {tag}
                    </option>
                  ))}
                </select>
              )}
              <button type="submit" className={buttonClass("secondary", "sm")}>
                Search
              </button>
            </form>
            {shown.length ? (
              <ul className={styles.questionList}>
                {shown.map((question) => (
                  <li key={question.id}>
                    <div>
                      <Link href={ownHref(question)} className={styles.questionLink} scroll={false}>
                        {question.text}
                      </Link>
                      <p className={styles.small}>
                        {[question.earlier ? "earlier wording" : null, question.place, question.intent ? INTENT_WORDS[question.intent] ?? question.intent : null, question.topic, ...question.tags].filter(Boolean).join(" · ")}
                        {question.top.length ? `${question.earlier || question.place || question.intent || question.topic || question.tags.length ? " · " : ""}named most: ${question.top.slice(0, 3).map((item) => item.name).join(", ")}` : ""}
                      </p>
                    </div>
                    <span className={styles.rateCell}>
                      <b>{pct(question.you.n, question.you.of)}</b>
                      <span className={styles.small}>
                        {question.you.n} of {question.you.of}
                      </span>
                    </span>
                    {question.piece && <Pill tone="blue">Page: {question.piece.status}</Pill>}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No question matches">Try fewer filters.</EmptyState>
            )}
          </>
        )}
      </Section>

      {answered.length > 0 && (
        <details className={styles.answers}>
          <summary>Your answers about questions ({answered.length})</summary>
          <ul>
            {answered.map((entry) => (
              <li key={`${entry.list}:${entry.item}`}>
                <span>
                  <span className={styles.muted}>{entry.words}:</span> {entry.item}
                </span>
                {can && <AnswerForm action={takeBackAction} slug={data.org.slug} here={here} fields={{ list: entry.list, item: entry.item }} label="Take back" variant="quiet" />}
              </li>
            ))}
          </ul>
        </details>
      )}

      {open && (
        <SidePanel
          title={panelQuestion?.text ?? "Not in this view"}
          eyebrow={panelQuestion ? [panelQuestion.intent ? INTENT_WORDS[panelQuestion.intent] ?? panelQuestion.intent : null, panelQuestion.topic].filter(Boolean).join(" · ") || "Question" : "Question"}
          close={listHref}
          wide
        >
          {panelQuestion ? (
            <QuestionPanel d={d} question={panelQuestion} data={data} here={here} can={can} />
          ) : (
            <p className={styles.muted}>This question wasn&apos;t asked in this period, or isn&apos;t in the topic or assistant chosen. Try another period, or every assistant and topic.</p>
          )}
        </SidePanel>
      )}
    </div>
  );
}

/** An answer's text, its brands marked as the kit marks them. */
function AnswerText({ text, markers }: { text: string; markers: ReturnType<typeof answerMarkers> }) {
  return (
    <div className={styles.answerText}>
      {answerParts(text, markers).map((part, index) => {
        let node: ReactNode = part.text;
        if (part.brand) {
          node = part.brand.you ? (
            <mark className={styles.you}>{part.text}</mark>
          ) : (
            <span className={part.brand.color ? styles.rival : styles.otherBrand} style={part.brand.color ? { textDecorationColor: part.brand.color } : undefined}>
              {part.text}
            </span>
          );
        }
        if (part.strong || part.heading) node = <strong className={part.heading ? styles.answerHeading : undefined}>{node}</strong>;
        if (part.ref) node = (
          <span className={styles.ref} title={part.ref}>
            {node}
          </span>
        );
        return <span key={index}>{node}</span>;
      })}
    </div>
  );
}

function QuestionPanel({ d, question, data, here, can }: { d: Dashboard; question: QuestionView; data: VisibilityScreen; here: string; can: boolean }) {
  const markers = answerMarkers(d);
  const base = `/portal/${data.org.slug}`;
  return (
    <div className={styles.stack}>
      <div className={styles.panelFigures}>
        <p>
          <span className={styles.panelBig}>{pct(question.you.n, question.you.of)}</span> of answers name you{" "}
          <span className={styles.small}>
            ({question.you.n} of {question.you.of}
            {question.before ? `; ${pct(question.before.n, question.before.of)} in the period before` : ""})
          </span>
        </p>
        <ul className={styles.byAssistant}>
          {question.byAssistant.map((cell, index) => (
            <li key={d.grid.assistants[index]}>
              <span>{d.grid.assistants[index]}</span>
              <RateBar value={cell.of ? cell.n / cell.of : 0} you />
              <span className={styles.small}>{cell.of ? `${cell.n} of ${cell.of}` : "not asked"}</span>
            </li>
          ))}
        </ul>
        {question.top.length > 0 && (
          <p className={styles.small}>
            Named most:{" "}
            {question.top.map((item, index) => (
              <span key={item.name}>
                {index ? " · " : ""}
                {item.you ? <mark className={styles.you}>{item.name}</mark> : item.name} {item.n}
              </span>
            ))}
          </p>
        )}
      </div>

      {question.piece ? (
        <p className={styles.writing}>
          {data.org.plan === "local" ? "In your plan: " : <>We&apos;re writing: </>}<Link href={`${base}/content/${question.piece.id}`}>{question.piece.title}</Link> <Pill tone="blue">{question.piece.status}</Pill>
        </p>
      ) : can && data.org.writes ? (
        <AnswerForm action={writePageAction} slug={data.org.slug} here={here} fields={{ topic: question.text }} label="Write a page for this" pending="Adding to your plan…" variant="primary" />
      ) : null}

      <div>
        <h3 className={styles.h3}>
          Every answer in the check of {dayWords(question.latest.slice(0, 10))} ({plural(question.answers.length, "answer")})
        </h3>
        <ul className={styles.answerList}>
          {question.answers.map((answer) => (
            <li key={`${answer.surface}-${answer.attempt}`} className={styles.answer}>
              <p className={styles.answerHead}>
                <b>{answer.assistant}</b>
                <span className={styles.small}>
                  {answer.model} · {dayWords(answer.day)}
                  {answer.attempt > 1 ? ` · ask ${answer.attempt}` : ""}
                </span>
                {answer.named ? <Pill tone="lime">Names you{answer.position ? `, ${ordinal(answer.position)}` : ""}</Pill> : <Pill>Doesn&apos;t name you</Pill>}
              </p>
              {answer.brands.length > 0 && (
                <p className={styles.small}>
                  Brands, in order:{" "}
                  {answer.brands.map((brand, index) => (
                    <span key={brand.name}>
                      {index ? ", " : ""}
                      {brand.you ? <mark className={styles.you}>{brand.name}</mark> : brand.name}
                      {brand.recommended ? "" : " (named, not recommended)"}
                    </span>
                  ))}
                </p>
              )}
              <AnswerText text={answer.text} markers={markers} />
              {answer.cited.length > 0 && (
                <details className={styles.cited}>
                  <summary>{plural(answer.cited.length, "page")} cited</summary>
                  <ul>
                    {answer.cited.map((page) => (
                      <li key={page.url}>
                        <a href={page.url} target="_blank" rel="noreferrer noopener">
                          {page.title ?? page.url.replace(/^https?:\/\/(www\.)?/, "")}
                        </a>
                        {page.own && <Pill tone="lime">Your site</Pill>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {answer.searches.length > 0 && <p className={styles.small}>Searched for: {answer.searches.map((search) => `“${search}”`).join(", ")}</p>}
            </li>
          ))}
        </ul>
      </div>

      {can && (
        <div className={styles.panelFoot}>
          <AnswerForm action={pauseQuestionAction} slug={data.org.slug} here={here} fields={{ text: question.text, id: question.earlier ? "" : question.question }} label="Pause this question" pending="Pausing…" variant="quiet" />
          <span className={styles.small}>New checks leave a paused question out; its past answers stay counted.</span>
        </div>
      )}
    </div>
  );
}
