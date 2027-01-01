import Link from "next/link";
import type { Proof, ProofPiece } from "@answerkit/core";
import Notice from "@/components/portal/ui/Notice";
import Submit from "@/components/portal/ui/Submit";
import { Banner, ButtonLink, buttonClass, EmptyState, Note, PageHeader, Pill, type Tone } from "@/components/portal/ui/parts";
import BrandLines, { type ChartEvent } from "@/components/portal/visibility/BrandLines";
import { dayWords, plural, Section, shortDay } from "@/components/portal/visibility/parts";
import type { ArticleSummary } from "@/hosted/portal-data.ts";
import type { ResultsScreen } from "@/hosted/results.ts";
import PageChanges, { PageStatePill } from "@/components/portal/content/PageHistory";
import { readable } from "@/components/portal/content/shared";
import { LeavePage } from "@/components/portal/content/plan-actions";
import { refreshResultsAction } from "@/lib/server/results-actions";
import styles from "./results.module.css";

/* ---------------------------------------------------------------
   Results: "is this working?", in five parts, each from
   the kit's own proof (`answerkit proof`, saved after each run):
   since you started, the published articles with their re-checks and
   verdicts, the fixes and what moved after them, search and AI visits,
   and what didn't work. "No clear change yet" is a result: changes
   inside the usual variation are said to be so, as the kit says them.
   --------------------------------------------------------------- */

type Rate = { named: number; answers: number };
const share = (value: Rate | null) => (value && value.answers ? Math.round((value.named / value.answers) * 100) : null);
const pctOf = (value: Rate | null) => (share(value) === null ? "–" : `${share(value)}%`);
const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : "±"}${Math.abs(Math.round(value))}`;
const keyOf = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();

const VERDICT: Record<ProofPiece["verdict"], { tone: Tone; text: string }> = {
  "moved up": { tone: "green", text: "Moved up" },
  "moved down": { tone: "red", text: "Moved down" },
  "no clear change": { tone: "neutral", text: "No clear change" },
  "waiting for re-checks": { tone: "blue", text: "Waiting for re-checks" },
  "not live yet": { tone: "amber", text: "Not live yet" },
  "improved since": { tone: "neutral", text: "Improved since" },
};

/** A change in points, with whether it's more than the usual variation. */
function Moved({ change, clear, margin }: { change: number | null; clear: boolean; margin?: number }) {
  if (change === null) return <span className={styles.muted}>–</span>;
  const tone = !clear ? styles.flat : change > 0 ? styles.up : styles.down;
  return (
    <span className={`${styles.moved} ${tone}`} title={clear ? "More than the usual variation" : `Within the usual variation${margin ? ` (±${Math.round(margin)} points)` : ""}`}>
      {signed(change)} pts{clear ? "" : " · not clear"}
    </span>
  );
}

function UpdateForm({ slug, label = "Update" }: { slug: string; label?: string }) {
  return (
    <form action={refreshResultsAction}>
      <input type="hidden" name="slug" value={slug} />
      <Submit variant="secondary" size="sm" pending="Working them out…">
        {label}
      </Submit>
    </form>
  );
}

export default function ResultsView({ data, base, notice, preview = false }: { data: ResultsScreen; base: string; notice?: string | string[]; preview?: boolean }) {
  const { org, rights, proof } = data;
  const canUpdate = rights.plan && !preview && Boolean(data.newestCheck);
  const header = (
    <PageHeader
      title="Results"
      meta={proof ? `Since ${proof.baseline ? dayWords(proof.baseline.date) : "you started"} · worked out ${dayWords(proof.createdAt)}` : `What changed for ${org.name} since you started`}
      actions={canUpdate && proof ? <UpdateForm slug={org.slug} /> : undefined}
    />
  );

  if (!proof) {
    return (
      <>
        {header}
        <Notice text={notice} />
        {data.newestCheck ? (
          <EmptyState
            title="Your results haven't been worked out yet"
            action={canUpdate ? <UpdateForm slug={org.slug} label="Work them out now" /> : undefined}
          >
            They&apos;re worked out after each daily run: the first check against the latest, each article&apos;s re-checks, and what moved after each fix.
          </EmptyState>
        ) : (
          <EmptyState title="Your results start after your first check">
            The first check is the baseline: everything after it is compared with it, and re-checked at two, four and eight weeks for each article that goes live.
          </EmptyState>
        )}
      </>
    );
  }

  const tracked = new Map(data.articles.map((article) => [keyOf(article.url), article]));
  const matched = new Set<string>();
  const published = proof.published.map((piece) => {
    const article = piece.live ? tracked.get(keyOf(piece.live.url)) : undefined;
    if (article) matched.add(article.id);
    return { piece, article };
  });
  const otherPages = data.articles.filter((article) => !matched.has(article.id));

  return (
    <>
      {header}
      <Notice text={notice} />
      {data.stale && (
        <Banner tone="blue" action={canUpdate ? <UpdateForm slug={org.slug} /> : undefined}>
          There&apos;s a newer check than these results ({data.newestCheck ? shortDay(data.newestCheck.slice(0, 10)) : "since"}).{" "}
          {canUpdate ? "Update them now, or they're brought up to date after the next daily run." : "They're brought up to date after the next daily run."}
        </Banner>
      )}
      <div className={styles.stack}>
        <SinceYouStarted proof={proof} brand={org.name} />
        <Published proof={proof} rows={published} base={base} other={otherPages} />
        <Pages data={data} base={base} preview={preview} />
        <Fixes proof={proof} base={base} />
        <SearchAndVisits data={data} base={base} />
        <Section id="didnt-work" title="What didn't work" lede="Said plainly: it's why the rest can be believed.">
          {proof.didntWork.length ? (
            <ul className={styles.plainList}>
              {proof.didntWork.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <Note>Nothing recorded as not working. Check that enough time has passed: re-checks run at two, four and eight weeks after an article goes live.</Note>
          )}
          <p className={styles.caveat}>
            AI answers vary from one ask to the next, and small samples move by chance. A change marked &ldquo;not clear&rdquo; is within the usual variation: treat it as no change.
          </p>
        </Section>
      </div>
    </>
  );
}

function SinceYouStarted({ proof, brand }: { proof: Proof; brand: string }) {
  const { baseline, latest, overall } = proof;
  const days = proof.checks.map((check) => check.date);
  const values = proof.checks.map((check) => (check.answers ? check.named / check.answers : null));
  const events: ChartEvent[] = [
    ...proof.published.filter((piece) => piece.live).map((piece) => ({ day: piece.live!.date, kind: "page" as const, label: `Live: ${piece.title}` })),
    ...proof.fixes.map((fix) => ({ day: fix.doneAt.slice(0, 10), kind: "fix" as const, label: `Fixed: ${fix.title.replace(/\.$/, "")}` })),
  ].filter((event) => days.length && event.day >= days[0]);
  const verdict = !overall
    ? null
    : overall.clear
      ? overall.change > 0
        ? "Named more often than at the baseline: a clear change."
        : "Named less often than at the baseline: a clear change."
      : `No clear change yet: within the usual variation (±${Math.round(overall.margin)} points) for these samples.`;
  return (
    <Section id="since" title="Since you started" lede="How often AI assistants named you in their answers: your first check against your latest.">
      <div className={styles.lead}>
        <div className={styles.leadFigure}>
          <p className={styles.leadLabel}>At the baseline{baseline ? `, ${dayWords(baseline.date)}` : ""}</p>
          <p className={styles.leadValue}>{baseline ? pctOf(baseline.overall) : "–"}</p>
          <p className={styles.leadDetail}>{baseline ? `${baseline.overall.named} of ${plural(baseline.overall.answers, "answer")}` : "No counted check yet"}</p>
        </div>
        <div className={styles.leadFigure}>
          <p className={styles.leadLabel}>Latest{latest ? `, ${dayWords(latest.date)}` : ""}</p>
          <p className={styles.leadValue}>{latest ? pctOf(latest.overall) : "–"}</p>
          <p className={styles.leadDetail}>{latest ? `${latest.overall.named} of ${plural(latest.overall.answers, "answer")}` : "No later check yet"}</p>
        </div>
        <div className={styles.leadVerdict}>
          {overall ? (
            <>
              <Moved change={overall.change} clear={overall.clear} margin={overall.margin} />
              <p>{verdict}</p>
            </>
          ) : (
            <p>{proof.checks.length ? "Only one check so far: the next one is compared with it." : "No check yet."}</p>
          )}
        </div>
      </div>
      {days.length > 1 && <BrandLines days={days} lines={[{ name: brand, color: "var(--color-obsidian)", you: true, values }]} events={events} />}
      {proof.assistants.length > 0 && (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <caption className={styles.caption}>By assistant</caption>
            <thead>
              <tr>
                <th scope="col">Assistant</th>
                <th scope="col" className={styles.n}>Baseline</th>
                <th scope="col" className={styles.n}>Latest</th>
                <th scope="col" className={styles.n}>Change</th>
              </tr>
            </thead>
            <tbody>
              {proof.assistants.map((item) => (
                <tr key={item.assistant}>
                  <th scope="row">{item.assistant}</th>
                  <td className={styles.n}>{pctOf(item.before)}</td>
                  <td className={styles.n}>{pctOf(item.after)}</td>
                  <td className={styles.n}>
                    <Moved change={item.change} clear={item.clear} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {proof.questions.length > 0 && (
        <details className={styles.more}>
          <summary>
            By question ({proof.questions.length}
            {proof.questions.some((item) => item.clear) ? `, ${proof.questions.filter((item) => item.clear).length} with a clear change` : ""})
          </summary>
          <ul className={styles.questions}>
            {[...proof.questions]
              .sort((a, b) => Number(b.clear) - Number(a.clear) || Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0))
              .map((item) => (
                <li key={item.question}>
                  <span className={styles.question}>{item.question}</span>
                  <span className={styles.questionFigures}>
                    {pctOf(item.before)} → {pctOf(item.after)} <Moved change={item.change} clear={item.clear} />
                  </span>
                </li>
              ))}
          </ul>
        </details>
      )}
      {proof.rivals.length > 0 && (
        <p className={styles.small}>
          Recommended instead, baseline → latest: {proof.rivals.map((rival) => `${rival.name} ${rival.before ?? 0} → ${rival.after}`).join("; ")}.
        </p>
      )}
    </Section>
  );
}

const STATE_WORDS: Record<string, string> = { done: "", due: "due", upcoming: "on" };

function Published({ proof, rows, base, other }: { proof: Proof; rows: { piece: ProofPiece; article: ArticleSummary | undefined }[]; base: string; other: ArticleSummary[] }) {
  return (
    <Section id="published" title="Published articles" lede="Each article's questions at the day it went live, and again at two, four and eight weeks.">
      {!rows.length && !other.length && <Note>Nothing published yet. Each article you approve is followed here once it&apos;s live on your site.</Note>}
      {rows.length > 0 && (
        <ul className={styles.pieces}>
          {rows.map(({ piece, article }) => {
            const verdict = VERDICT[piece.verdict];
            return (
              <li key={piece.piece} className={styles.piece}>
                <div className={styles.pieceHead}>
                  <div className={styles.pieceTitle}>
                    <Link href={`${base}/content/${piece.piece}`}>{piece.title}</Link>
                    <p className={styles.small}>
                      {piece.live ? (
                        <>
                          Live since {dayWords(piece.live.date)} ·{" "}
                          <a href={piece.live.url} target="_blank" rel="noreferrer noopener" className={styles.url}>
                            {piece.live.url.replace(/^https?:\/\/(www\.)?/, "")}
                          </a>
                        </>
                      ) : (
                        "Sent to your site, not recorded as live yet"
                      )}
                    </p>
                  </div>
                  <Pill tone={verdict.tone}>{verdict.text}</Pill>
                </div>
                {piece.rechecks.length > 0 && (
                  <ol className={styles.rechecks}>
                    {piece.rechecks.map((recheck) => {
                      const before = recheck.results.reduce((sum, item) => ({ named: sum.named + (item.before?.named ?? 0), answers: sum.answers + (item.before?.answers ?? 0) }), { named: 0, answers: 0 });
                      const after = recheck.results.reduce((sum, item) => ({ named: sum.named + (item.after?.named ?? 0), answers: sum.answers + (item.after?.answers ?? 0) }), { named: 0, answers: 0 });
                      return (
                        <li key={recheck.weeks} className={styles.recheck}>
                          <span className={styles.recheckWeeks}>{recheck.weeks} weeks</span>
                          {recheck.state === "done" ? (
                            <span>
                              {pctOf(before)} → <b>{pctOf(after)}</b>
                            </span>
                          ) : (
                            <span className={styles.muted}>
                              {STATE_WORDS[recheck.state] ?? recheck.state} {shortDay(recheck.due)}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                )}
                {piece.rechecks[0]?.results.length ? (
                  <p className={styles.small}>Its questions: {piece.rechecks[0].results.map((item) => `“${item.question}”`).join(", ")}</p>
                ) : null}
                {article && <ArticleFigures article={article} base={base} />}
              </li>
            );
          })}
        </ul>
      )}
      {other.length > 0 && (
        <>
          <h3 className={styles.subhead}>{rows.length ? "Other pages we follow" : "Pages we follow"}</h3>
          <ul className={styles.pieces}>
            {other.map((article) => (
              <li key={article.id} className={styles.piece}>
                <div className={styles.pieceTitle}>
                  <Link href={`${base}/results/articles/${article.id}`}>{article.title ?? article.url.replace(/^https?:\/\/(www\.)?/, "")}</Link>
                  <p className={styles.small}>{article.publishedOn ? `Published ${dayWords(article.publishedOn)}` : article.url.replace(/^https?:\/\/(www\.)?/, "")}</p>
                </div>
                <ArticleFigures article={article} base={base} />
              </li>
            ))}
          </ul>
        </>
      )}
      {proof.published.length > 0 && <p className={styles.small}>{Object.entries(proof.pieces).map(([status, count]) => `${count} ${status}`).join(" · ")} in your content plan.</p>}
    </Section>
  );
}

const shortUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "");

/** Every page worked on: what was done to it, its figures before and after, and what happens next. */
function Pages({ data, base, preview }: { data: ResultsScreen; base: string; preview: boolean }) {
  const { pages, leftAlone, org } = data;
  const canPlan = data.rights.plan && !preview;
  if (!pages.length && !leftAlone.length) return null;
  return (
    <Section id="pages" title="What was done to each page" lede="Each change with its figures before and after, and what happens next.">
      <ul className={styles.pieces}>
        {pages.map((page) => (
          <li key={page.root} className={styles.piece}>
            <div className={styles.pieceHead}>
              <div className={styles.pieceTitle}>
                <Link href={`${base}/content/${page.root}`}>{page.title}</Link>
                <p className={styles.small}>{readable(page.next)}</p>
              </div>
              <PageStatePill state={page.state} />
            </div>
            <details className={styles.more}>
              <summary>{plural(page.changes.length, "change")}</summary>
              <PageChanges history={{ ...page, next: "" }} />
              {canPlan && (
                <div className={styles.pageControl}>
                  <LeavePage slug={org.slug} page={page.url} back="results" allow={page.state === "left-alone"} className={buttonClass("secondary", "sm")} />
                </div>
              )}
            </details>
          </li>
        ))}
        {leftAlone.map((url) => (
          <li key={url} className={styles.piece}>
            <div className={styles.pieceHead}>
              <div className={styles.pieceTitle}>
                <span className={styles.url}>{shortUrl(url)}</span>
                <p className={styles.small}>You asked for it to be left alone: no change to it is suggested.</p>
              </div>
              {canPlan ? <LeavePage slug={org.slug} page={url} back="results" allow className={buttonClass("secondary", "sm")} /> : <PageStatePill state="left-alone" />}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function ArticleFigures({ article, base }: { article: ArticleSummary; base: string }) {
  const figure = (value: number | null, missing: string) => (value === null ? <span className={styles.muted}>{missing}</span> : value.toLocaleString("en"));
  return (
    <dl className={styles.figures}>
      <div>
        <dt>Cited in AI answers</dt>
        <dd>{article.citedAnswers.toLocaleString("en")}</dd>
      </div>
      <div>
        <dt>AI visits, 28 days</dt>
        <dd>{figure(article.aiVisits, "not connected")}</dd>
      </div>
      <div>
        <dt>Google clicks, 28 days</dt>
        <dd>{figure(article.googleClicks, "not connected")}</dd>
      </div>
      <div className={styles.figureLink}>
        <Link href={`${base}/results/articles/${article.id}`}>Day by day →</Link>
      </div>
    </dl>
  );
}

function Fixes({ proof, base }: { proof: Proof; base: string }) {
  const audit = proof.audit;
  return (
    <Section id="fixes" title="Fixes, and what moved" lede="Each fix marked done, and its pages' visits from Google in the 28 days before and after.">
      {audit && (
        <p className={styles.small}>
          Readiness {audit.first.score}/100 on {dayWords(audit.first.date)}
          {audit.latest.date !== audit.first.date ? `, ${audit.latest.score}/100 on ${dayWords(audit.latest.date)}` : " (one audit so far)"}
          {audit.latest.date !== audit.first.date ? `; ${plural(audit.fixed.length, "finding")} fixed since, ${audit.stillOpen.length} still open.` : "."}
        </p>
      )}
      {proof.fixes.length ? (
        <ul className={styles.fixes}>
          {proof.fixes.map((fix) => (
            <li key={fix.id}>
              <div>
                <b>{fix.title.replace(/\.$/, "")}</b>
                <p className={styles.small}>
                  {fix.where} · done {dayWords(fix.doneAt.slice(0, 10))}
                </p>
              </div>
              <div className={styles.fixFigures}>
                {fix.state === "no search data" ? (
                  <span className={styles.muted}>No search data to compare</span>
                ) : fix.state === "watching" || !fix.before || !fix.after ? (
                  <span className={styles.muted}>Watching: the 28 days after are in on {dayWords(fix.readyOn)}</span>
                ) : (
                  <>
                    <span>
                      {fix.before.clicks.toLocaleString("en")} → <b>{fix.after.clicks.toLocaleString("en")}</b> clicks
                    </span>
                    {fix.change && (
                      <span className={`${styles.moved} ${!fix.change.clear ? styles.flat : fix.change.clicks >= 0 ? styles.up : styles.down}`}>
                        {fix.change.clear ? "more than the usual variation" : "within the usual variation"}
                      </span>
                    )}
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Note>
          No fix marked done yet. Mark one done in <Link href={`${base}/health`}>Site health</Link> and its visits are followed here for the 28 days after.
        </Note>
      )}
      {proof.fixes.length > 0 && <p className={styles.caveat}>Visits move with the season, Google&apos;s updates and everything else on the site: this is what moved after each fix, not what the fix caused.</p>}
    </Section>
  );
}

function SearchAndVisits({ data, base }: { data: ResultsScreen; base: string }) {
  const { google, visits, rights } = data;
  if (!google && !visits) {
    return (
      <Section id="search" title="Search and AI visits" lede="Google's clicks and showings, and the visits AI assistants send you, by page.">
        <Note>
          Connect Search Console and Google Analytics to see them here, beside each article.{" "}
          {rights.plan ? <Link href={`${base}/settings/website#search-data`}>Connect search data →</Link> : "An admin of your brand can connect them in Settings → Website."}
        </Note>
      </Section>
    );
  }
  const change = (now: number, before: number | null) => (before === null ? null : now - before);
  return (
    <Section id="search" title="Search and AI visits" lede={`The 28 days to your latest check${data.newestCheck ? `, ${shortDay(data.newestCheck.slice(0, 10))}` : ""}, against the 28 days before it.`}>
      <div className={styles.searchGrid}>
        {google && (
          <div className={styles.searchCard}>
            <h3 className={styles.subhead}>Google</h3>
            <dl className={styles.figures}>
              <div>
                <dt>Clicks</dt>
                <dd>
                  {google.clicks.toLocaleString("en")}
                  {change(google.clicks, google.clicksBefore) !== null && <span className={styles.delta}> {signed(change(google.clicks, google.clicksBefore)!)}</span>}
                </dd>
              </div>
              <div>
                <dt>Showings</dt>
                <dd>
                  {google.impressions.toLocaleString("en")}
                  {change(google.impressions, google.impressionsBefore) !== null && <span className={styles.delta}> {signed(change(google.impressions, google.impressionsBefore)!)}</span>}
                </dd>
              </div>
              <div>
                <dt>Average place</dt>
                <dd>{google.position ? google.position.toFixed(1) : "–"}</dd>
              </div>
            </dl>
            {google.pages.length > 0 && (
              <ul className={styles.pages}>
                {google.pages.map((page) => (
                  <li key={page.page}>
                    <span className={styles.url}>{page.page}</span>
                    <span className={styles.n}>
                      {page.clicks.toLocaleString("en")}
                      {page.before !== null && <span className={styles.delta}> {signed(page.clicks - page.before)}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {visits && (
          <div className={styles.searchCard}>
            <h3 className={styles.subhead}>Visits AI assistants sent</h3>
            <dl className={styles.figures}>
              <div>
                <dt>From AI assistants</dt>
                <dd>
                  {visits.ai.toLocaleString("en")}
                  {visits.aiBefore !== null && <span className={styles.delta}> {signed(visits.ai - visits.aiBefore)}</span>}
                </dd>
              </div>
              <div>
                <dt>All visits</dt>
                <dd>{visits.total.toLocaleString("en")}</dd>
              </div>
            </dl>
            {visits.by.length > 0 && (
              <ul className={styles.pages}>
                {visits.by.map((item) => (
                  <li key={item.name}>
                    <span>{item.name}</span>
                    <span className={styles.n}>{item.n.toLocaleString("en")}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className={styles.small}>Assistants that hide where a visit came from show up as direct visits, so these are a floor, not a total.</p>
          </div>
        )}
      </div>
      {!google && rights.plan && (
        <p className={styles.small}>
          Search Console isn&apos;t connected. <Link href={`${base}/settings/website#search-data`}>Connect it →</Link>
        </p>
      )}
      {!visits && rights.plan && (
        <p className={styles.small}>
          Google Analytics isn&apos;t connected. <Link href={`${base}/settings/website#search-data`}>Connect it →</Link>
        </p>
      )}
      <ButtonLink href={`${base}/visibility`} variant="quiet" size="sm">
        More in Visibility →
      </ButtonLink>
    </Section>
  );
}

