import Link from "next/link";
import { Card, Note, PageHeader, Pill } from "@/components/portal/ui/parts";
import { ARTICLE_WINDOW_DAYS, type AnalyticsStatus, type ArticleDetail } from "@/hosted/portal-data.ts";
import DayChart from "./DayChart";
import styles from "./results.module.css";

/* ---------------------------------------------------------------
   One followed page, day by day (Results → an article,
   was /articles/<id>): its last 28 days of views, AI visits and Google
   clicks, where its AI visits came from, the AI answers in the checks
   that cited it, and the questions it's meant to win.
   --------------------------------------------------------------- */

const longDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const sum = (values: (number | null)[]) => values.reduce<number>((total, value) => total + (value ?? 0), 0);
const displayPath = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");

/** The last N calendar days, oldest first, with whatever was measured on each. */
function lastDays(detail: ArticleDetail, count: number) {
  const byDay = new Map(detail.days.map((day) => [day.day, day]));
  const today = Date.now();
  return Array.from({ length: count }, (_, index) => {
    const day = new Date(today - (count - 1 - index) * 86_400_000).toISOString().slice(0, 10);
    return byDay.get(day) ?? { day, views: null, sessions: null, aiVisits: null, aiSources: null, clicks: null, impressions: null, position: null };
  });
}

function Sources({ analytics }: { analytics: AnalyticsStatus }) {
  const chip = (name: string, connected: boolean, sync?: AnalyticsStatus["lastSync"]["ga4"]) => {
    if (!connected) return <Pill key={name}>{name}: not connected</Pill>;
    if (!sync) return <Pill key={name}>{name}: first update pending</Pill>;
    if (sync.status === "error") return <Pill key={name} tone="amber">{name}: last update failed, we&apos;re on it</Pill>;
    return (
      <Pill key={name} tone="green">
        {name}: updated {shortDate.format(new Date(sync.at))}
      </Pill>
    );
  };
  return <div className={styles.chips}>{[chip("Google Analytics", analytics.ga4, analytics.lastSync.ga4), chip("Search Console", analytics.gsc, analytics.lastSync.gsc)]}</div>;
}

const Measured = ({ value }: { value: number | null }) => (value === null ? <span className={styles.muted}>–</span> : <>{value.toLocaleString("en-GB")}</>);

export default function ArticleView({ detail, base }: { detail: ArticleDetail; base: string }) {
  const { article, analytics, citations, totalAnswers, targets } = detail;
  const period = lastDays(detail, ARTICLE_WINDOW_DAYS);
  const gaMeasured = period.some((day) => day.views !== null);
  const gscMeasured = period.some((day) => day.clicks !== null);
  const impressions = sum(period.map((day) => day.impressions));
  const positionWeighted = period.reduce((total, day) => total + (day.position ?? 0) * (day.impressions ?? 0), 0);
  const avgPosition = impressions ? positionWeighted / impressions : null;
  const sources = new Map<string, number>();
  for (const day of period) for (const [assistant, count] of Object.entries(day.aiSources ?? {})) sources.set(assistant, (sources.get(assistant) ?? 0) + count);
  const sourceList = [...sources.entries()].sort((a, b) => b[1] - a[1]);
  const maxSource = Math.max(1, ...sourceList.map(([, count]) => count));
  const measuredThrough = [...period].reverse().find((day) => day.views !== null)?.day;

  return (
    <>
      <PageHeader
        back={{ href: `${base}/results#published`, label: "Results" }}
        eyebrow="A page we follow"
        title={article.title ?? displayPath(article.url)}
        meta={
          <>
            <a href={article.url} target="_blank" rel="noreferrer noopener" className={styles.url}>
              {displayPath(article.url)}
            </a>
            {article.publishedOn && <> · Published {longDate.format(new Date(article.publishedOn))}</>}
          </>
        }
      />
      <div className={styles.stack}>
        <Sources analytics={analytics} />
        <Card title={`The last ${ARTICLE_WINDOW_DAYS} days`}>
          <dl className={styles.figures}>
            <div>
              <dt>Cited in AI answers</dt>
              <dd>
                {article.citedAnswers.toLocaleString("en-GB")} <span className={styles.delta}>of {totalAnswers.toLocaleString("en-GB")} in our checks</span>
              </dd>
            </div>
            <div>
              <dt>AI visits</dt>
              <dd>
                <Measured value={article.aiVisits} />
              </dd>
            </div>
            <div>
              <dt>Views</dt>
              <dd>
                <Measured value={article.views} />
              </dd>
            </div>
            <div>
              <dt>Google clicks</dt>
              <dd>
                <Measured value={article.googleClicks} />
                {article.googleClicks !== null && impressions > 0 && (
                  <span className={styles.delta}>
                    {" "}
                    {impressions.toLocaleString("en-GB")} showings{avgPosition ? `, place ${avgPosition.toFixed(1)}` : ""}
                  </span>
                )}
              </dd>
            </div>
          </dl>
          {(article.aiVisits === null || article.googleClicks === null) && (
            <p className={styles.small}>
              {article.aiVisits === null ? "Google Analytics" : "Search Console"}
              {article.aiVisits === null && article.googleClicks === null ? " and Search Console aren't" : " isn't"} connected for this brand.
            </p>
          )}
        </Card>
        <div className={styles.columns}>
          <Card title="Views, day by day">
            {gaMeasured ? (
              <>
                <p className={styles.small}>
                  Through {measuredThrough ? shortDate.format(new Date(`${measuredThrough}T00:00:00Z`)) : "yesterday"}. Point at a day for its number.
                </p>
                <DayChart days={period.map((day) => ({ day: day.day, value: day.views }))} unit="views" />
                <details className={styles.more}>
                  <summary>Show as a table</summary>
                  <div className={styles.tableWrap}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th scope="col">Day</th>
                          <th scope="col" className={styles.n}>Views</th>
                          <th scope="col" className={styles.n}>AI visits</th>
                          <th scope="col" className={styles.n}>Google clicks</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...period].reverse().map((day) => (
                          <tr key={day.day}>
                            <td>{shortDate.format(new Date(`${day.day}T00:00:00Z`))}</td>
                            <td className={styles.n}>{day.views ?? "–"}</td>
                            <td className={styles.n}>{day.aiVisits ?? "–"}</td>
                            <td className={styles.n}>{gscMeasured ? (day.clicks ?? "–") : "–"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </>
            ) : (
              <Note>Appears once Google Analytics is connected and its first update has run.</Note>
            )}
          </Card>
          <Card title="Where AI visits came from">
            <p className={styles.small}>Visits that started on this page, by assistant. Assistants that hide where a visit came from show up as direct visits, so these are a floor, not a total.</p>
            {sourceList.length ? (
              <ul className={styles.meters}>
                {sourceList.map(([assistant, count]) => (
                  <li key={assistant}>
                    <div className={styles.meterHead}>
                      <span>{assistant}</span>
                      <span className={styles.n}>{count}</span>
                    </div>
                    <span className={styles.meter} aria-hidden="true">
                      <span style={{ width: `${Math.round((count / maxSource) * 100)}%` }} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <Note>{gaMeasured ? "No AI visits recorded in this period." : "Not measured yet."}</Note>
            )}
          </Card>
        </div>
        <Card title="Where AI cited it">
          <p className={styles.small}>Answers in our checks that listed this page among their sources, newest check first.</p>
          {citations.length ? (
            <ul className={styles.cites}>
              {citations.map((citation) => (
                <li key={citation.answerId}>
                  <span>{citation.question}</span>
                  <span className={styles.muted}>
                    {citation.assistant} · {shortDate.format(new Date(citation.at))} · source {citation.position}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Note>No AI answer in our checks has cited this page yet.</Note>
          )}
        </Card>
        {targets.length > 0 && (
          <Card title="Questions it's meant to win">
            <p className={styles.small}>How each one did in the latest check that asked it.</p>
            <ul className={styles.cites}>
              {targets.map((target) => (
                <li key={target.id}>
                  <span>{target.text}</span>
                  <span className={styles.chips}>
                    <Pill tone={target.named ? "green" : "neutral"}>
                      Named {target.named} of {target.total}
                    </Pill>
                    <Pill tone={target.cited ? "green" : "neutral"}>Cited {target.cited}×</Pill>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}
        <p className={styles.caveat}>
          Views and AI visits come from your Google Analytics, which counts a visit as AI when it came from an assistant we recognise or its &ldquo;AI Assistant&rdquo; channel. Google clicks come from Search Console; Google
          doesn&apos;t share AI Overviews figures with other tools, so those aren&apos;t included. Citations come from the AI answers in your checks: a sample of what assistants say, not every answer they give.{" "}
          <Link href={`${base}/results`}>Back to Results</Link>
        </p>
      </div>
    </>
  );
}
