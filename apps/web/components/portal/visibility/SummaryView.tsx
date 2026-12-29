import Link from "next/link";
import type { Dashboard, TodoTarget } from "@answerkit/core";
import { ButtonLink, Card } from "@/components/portal/ui/parts";
import { moveWords, questionAddress, summaryOf, type MeasureLine, type VisibilityScreen } from "@/hosted/visibility.ts";
import { filtersOf, visibilityHref, type Filters } from "./address";
import BrandLines from "./BrandLines";
import { ageWords, Change, dayWords, modeWords, pct, plural, RateBar, Spark } from "./parts";
import styles from "./visibility.module.css";

/* ---------------------------------------------------------------
   Visibility → Summary: the headline, the figures with
   their change and line, the other figures, what's new since the
   last check, you against your competitors over time, each assistant on
   one scale, each way of asking, Google's AI Overviews, each country and
   language (where there are any), the three things to do first, the
   questions that moved and how complete the answers are. Every
   figure is the
   kit's, as summaryOf() gives it (test:visibility holds it against the
   kit's own report).
   --------------------------------------------------------------- */

/** Where a thing to do takes the owner. */
export function targetHref(base: string, target: TodoTarget, filters: Filters) {
  switch (target.kind) {
    case "fix":
    case "audit":
      return { href: `${base}/health`, label: "Open Site health" };
    case "piece":
      return { href: `${base}/content/${target.id}`, label: "Open the piece" };
    case "question":
      return { href: visibilityHref(base, `/questions/${questionAddress(target.text)}`, filters), label: "See the answers" };
    case "page":
      return target.piece ? { href: `${base}/content/${target.piece}`, label: "Open the piece" } : { href: `${visibilityHref(base, "/sources", filters)}#pages`, label: "See the pages" };
    case "site":
      return { href: `${visibilityHref(base, "/sources", filters)}#sites`, label: "See the sites" };
    case "search":
      return { href: `${visibilityHref(base, "/sources", filters)}#searches`, label: "See the searches" };
    case "statement":
      return { href: visibilityHref(base, "/accuracy", filters), label: "Check it" };
  }
}

function Headline({ d }: { d: Dashboard }) {
  return (
    <p className={styles.headline}>
      {d.headlineParts.map((part, index) =>
        part.mark ? (
          <mark key={index} className={styles.you}>
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </p>
  );
}

/** The kit's rows for one group of measures: each thing on its own, never added to another. */
function Measures({ head, lines, named }: { head: string; lines: MeasureLine[]; named: (line: MeasureLine) => string }) {
  return (
    <div className={styles.scroll}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>{head}</th>
            <th className={styles.n}>Names you</th>
            <th>It rests on</th>
            <th className={styles.n}>Before</th>
            <th className={styles.n}>Change</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={`${line.mode}-${line.name}`}>
              <td>{named(line)}</td>
              <td className={`${styles.n} ${styles.strong}`}>{line.value}</td>
              <td className={styles.restsOn}>{line.detail}</td>
              <td className={styles.n}>{line.before ?? "–"}</td>
              <td className={styles.n}>
                <Change change={line.change} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** How complete the period's answers are: what was asked for, and what came. */
function Collected({ health, today }: { health: ReturnType<typeof summaryOf>["health"]; today: string }) {
  const sum = (pick: (row: (typeof health.rows)[number]) => number) => health.rows.reduce((total, row) => total + pick(row), 0);
  const newest = health.rows.map((row) => row.newest).filter((day): day is string => Boolean(day)).sort().at(-1) ?? null;
  return (
    <Card title="Answers collected" action={<span className={styles.muted}>Newest answer: {ageWords(newest, today)}</span>}>
      <p className={styles.muted}>
        {sum((row) => row.collected).toLocaleString("en")} of {plural(sum((row) => row.expected), "answer")} collected. {health.definition}
      </p>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Assistant</th>
              <th className={styles.n}>Expected</th>
              <th className={styles.n}>Collected</th>
              <th className={styles.n}>Failed</th>
              <th className={styles.n}>Waiting</th>
              <th className={styles.n}>Newest</th>
            </tr>
          </thead>
          <tbody>
            {health.rows.map((row) => (
              <tr key={row.key}>
                <td>{row.assistant}</td>
                <td className={styles.n}>{row.expected}</td>
                <td className={styles.n}>{row.collected}</td>
                <td className={styles.n}>{row.failed}</td>
                <td className={styles.n}>{row.waiting}</td>
                <td className={styles.n}>{ageWords(row.newest, today)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export default function SummaryView({ data, base }: { data: VisibilityScreen; base: string }) {
  const d = data.dashboard!;
  const filters = filtersOf(data);
  const summary = summaryOf(d);
  const lines = d.series.lines;
  const one = d.series.days.length < 2;

  return (
    <div className={styles.stack}>
      <Headline d={d} />

      <div className={styles.tiles}>
        {summary.tiles.map((tile, index) => (
          <div key={tile.key} className={`${styles.tile} ${index === 0 ? styles.tileLead : ""}`}>
            <p className={styles.tileLabel}>
              {tile.label}
              <span className={styles.info} tabIndex={0} aria-label={tile.definition} data-tip={tile.definition}>
                ?
              </span>
            </p>
            <p className={styles.tileValue}>{index === 0 ? <mark className={styles.you}>{tile.value}</mark> : tile.value}</p>
            <p className={styles.tileDetail}>{tile.detail}</p>
            {tile.change && (
              <p className={styles.tileChange}>
                <Change change={tile.change} /> <span className={styles.muted}>{`${tile.from}${tile.change.note}`}</span>
              </p>
            )}
            <Spark values={tile.trend} lowerIsBetter={tile.lowerIsBetter} label={`${tile.label} at each check`} width={index === 0 ? 220 : 120} />
          </div>
        ))}
      </div>

      {summary.possible && <p className={styles.note}>{summary.possible}</p>}

      {summary.more.length > 0 && (
        <Card title="Other ways to look at it">
          <div className={styles.more}>
            {summary.more.map((tile) => (
              <div key={tile.key}>
                <p className={styles.tileLabel}>{tile.label}</p>
                <p className={styles.assistantValue}>{tile.value}</p>
                <p className={styles.tileDetail}>{tile.detail}</p>
                {tile.change && (
                  <p className={styles.tileChange}>
                    <Change change={tile.change} /> <span className={styles.muted}>{`${tile.from}${tile.change.note}`}</span>
                  </p>
                )}
                <details className={styles.what}>
                  <summary>What it is</summary>
                  <p className={styles.small}>{tile.definition}</p>
                </details>
              </div>
            ))}
          </div>
        </Card>
      )}

      {summary.alerts.length > 0 && (
        <Card title="New since the last check">
          <ul className={styles.alerts}>
            {summary.alerts.map((alert) => (
              <li key={alert.title}>
                <p className={styles.alertTitle}>{alert.title}</p>
                <p className={styles.muted}>{alert.detail}</p>
                {alert.causes.length > 0 && <p className={styles.small}>Alongside it: {alert.causes.join("; ")}.</p>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="You against your competitors" action={<Link href={visibilityHref(base, "/competitors", filters)}>Every brand →</Link>}>
        {one ? (
          <p className={styles.muted}>One check so far: the lines start with the next check. For now, each brand&apos;s visibility in it is on the Competitors tab.</p>
        ) : (
          <>
            <BrandLines days={d.series.days} lines={lines} events={d.series.events} />
            <details className={styles.tableView}>
              <summary>Show the numbers</summary>
              <div className={styles.scroll}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Check</th>
                      {lines.map((line) => (
                        <th key={line.name} className={styles.n}>
                          {line.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {d.series.days.map((day, index) => (
                      <tr key={`${day}-${index}`}>
                        <td>{dayWords(day)}</td>
                        {lines.map((line) => (
                          <td key={line.name} className={styles.n}>
                            {line.values[index] === null ? "–" : `${Math.round(line.values[index]! * 100)}%`}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
      </Card>

      {d.assistants.length > 0 && (
        <Card title="By assistant">
          <div className={styles.assistants}>
            {d.assistants.map((card) => (
              <div key={card.key} className={styles.assistant}>
                <p className={styles.assistantName}>{card.assistant}</p>
                <p className={styles.assistantValue}>
                  {pct(card.you.n, card.you.of)} <span className={styles.muted}>named you</span>
                </p>
                <p className={styles.small}>
                  {card.you.n} of {plural(card.you.of, "answer")} · your site cited in {card.cited.n}
                  {card.moved ? (
                    <>
                      {" · "}
                      <Change change={moveWords(card.moved)} />
                    </>
                  ) : null}
                </p>
                <ul className={styles.assistantBrands}>
                  {card.brands.slice(0, 5).map((brand) => (
                    <li key={brand.name}>
                      <span className={brand.you ? styles.strong : undefined}>{brand.name}</span>
                      <RateBar value={brand.rate} color={brand.color} you={brand.you} />
                      <span className={styles.n}>{Math.round(brand.rate * 100)}%</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <p className={styles.note}>Bars on one scale, 0 to 100%: the share of each assistant&apos;s answers that name each brand.</p>
        </Card>
      )}

      {summary.ways.length > 0 && (
        <Card title="Ways of asking">
          <Measures head="Asked" lines={summary.ways} named={(line) => `${line.mode}: ${line.name.replace(/^Visibility, /, "")}`} />
          <p className={styles.note}>Each is its own series: the figures above count one ({modeWords(d.mode)}), and none is added to another.</p>
        </Card>
      )}

      {summary.overviews && (
        <Card title="Google's AI Overviews">
          <div className={styles.more}>
            {summary.overviews.rows.map((row) => (
              <div key={row.name}>
                <p className={styles.tileLabel}>{row.name}</p>
                <p className={styles.assistantValue}>{row.value}</p>
                <p className={styles.tileDetail}>{row.detail}</p>
              </div>
            ))}
          </div>
          <p className={styles.note}>{summary.overviews.definition}</p>
        </Card>
      )}

      {summary.countries.length > 0 && (
        <Card title="By country">
          <Measures head="Asked from" lines={summary.countries} named={(line) => line.name} />
          <p className={styles.note}>Each on its own: a question in one country is never compared with a question in another.</p>
        </Card>
      )}

      {summary.languages.length > 0 && (
        <Card title="By language">
          <Measures head="Language" lines={summary.languages} named={(line) => line.name} />
        </Card>
      )}

      {summary.todo.length > 0 && (
        <Card title="What to do next">
          <ol className={styles.todo}>
            {d.todo.slice(0, 3).map((item, index) => {
              const to = targetHref(base, item.target, filters);
              return (
                <li key={index}>
                  <div>
                    <p className={styles.todoTitle}>{item.title}</p>
                    <p className={styles.muted}>{item.evidence}</p>
                  </div>
                  <ButtonLink href={to.href} variant="secondary" size="sm">
                    {to.label}
                  </ButtonLink>
                </li>
              );
            })}
          </ol>
          {d.todo.length > 3 && <p className={styles.note}>{plural(d.todo.length - 3, "more thing", "more things")} in the printable report.</p>}
        </Card>
      )}

      <Card title="Questions that moved">
        {d.moved.length ? (
          <ul className={styles.moved}>
            {d.moved.map((item) => (
              <li key={item.text}>
                <Link href={visibilityHref(base, `/questions/${questionAddress(item.text)}`, filters)} className={styles.questionLink}>
                  {item.text}
                </Link>
                <span>
                  <Change change={moveWords({ change: item.change, margin: item.margin, clear: true })} />{" "}
                  <span className={styles.small}>
                    {item.before.n} of {item.before.of} before, {item.now.n} of {item.now.of} now
                  </span>
                </span>
                {item.visible && (
                  <p className={styles.small}>
                    {[
                      item.live.length ? `Your page went live: ${item.live.map((page) => page.title).join(", ")}` : "",
                      item.newlyRecommended.length ? `newly recommended: ${item.newlyRecommended.join(", ")}` : "",
                      item.noLongerRecommended.length ? `no longer recommended: ${item.noLongerRecommended.join(", ")}` : "",
                      item.newlyCited.length ? `newly cited: ${item.newlyCited.map((page) => page.title ?? page.url).slice(0, 3).join(", ")}` : "",
                      item.models.length ? `model changed: ${item.models.map((model) => model.assistant).join(", ")}` : "",
                    ]
                      .filter(Boolean)
                      .join("; ")}
                  </p>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.muted}>{d.period.before ? "No question moved by more than the usual variation." : "There's no period before this one yet, so nothing to compare."}</p>
        )}
      </Card>

      {summary.health.rows.length > 0 && <Collected health={summary.health} today={data.today} />}
    </div>
  );
}
