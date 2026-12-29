import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache, type CSSProperties } from "react";
import Logo from "@/components/site/Logo";
import { loadLinkedReport } from "@/hosted/report-links.ts";
import { fixesFor } from "@/hosted/reports.ts";
import { Highlighted, plainParagraphs } from "@/components/report/AnswerText";
import { db } from "@/lib/server/db";
import styles from "./Report.module.css";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   The private report a prospect gets after a free check.
   Unlisted: reachable only through its random link, never indexed,
   and links out without passing the address on as a referrer.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

const getReport = cache(async (token: string) => loadLinkedReport(db(), token));

export async function generateMetadata({ params }: PageProps<"/r/[token]">): Promise<Metadata> {
  const { token } = await params;
  const report = await getReport(token);
  return {
    title: report ? `AI visibility report: ${report.brand.name}` : "Report not found",
    robots: { index: false, follow: false, nocache: true },
    referrer: "no-referrer",
  };
}

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
const percent = (value: number) => `${Math.round(value * 100)}%`;

export default async function ReportPage({ params }: PageProps<"/r/[token]">) {
  const { token } = await params;
  const report = await getReport(token);
  if (!report) notFound();

  if (report.expired) {
    return (
      <main className={styles.page}>
        <div className={styles.shell}>
          <header className={styles.top}>
            <Logo className="h-7 w-auto" eager />
          </header>
          <section className={styles.empty}>
            <h1 className={styles.emptyTitle}>This report has expired.</h1>
            <p>Reports stay online for 60 days. Ask us for a fresh check: answers change quickly.</p>
          </section>
        </div>
      </main>
    );
  }

  const brand = report.brand.name;
  const { answers, named, questions, samples } = report.totals;
  const finished = report.finishedAt ?? report.createdAt;
  // Only a run that is still working will gain answers; a stopped run is final as shown.
  const pending = report.status === "queued" || report.status === "running";
  const assistantNames = report.assistants.map((assistant) => assistant.assistant);
  const maxShare = Math.max(0.0001, ...report.leaderboard.map((entry) => entry.share));
  const board = report.leaderboard.slice(0, 10);
  const self = report.leaderboard.find((entry) => entry.isSelf);
  if (self && !board.includes(self)) board.push(self);
  const fixes = fixesFor(report);

  return (
    <main className={styles.page}>
      <div className={styles.shell}>
        <header className={styles.top}>
          <Link href="/" aria-label={`${instance.name} home`}>
            <Logo className="h-7 w-auto" eager />
          </Link>
          <span className={styles.private}>
            <span className={styles.privateDot} aria-hidden="true" />
            Private report
          </span>
        </header>

        {/* Verdict */}
        <section className={styles.hero}>
          <p className={styles.kicker}>
            Free AI visibility check · {dateFormat.format(new Date(finished))}
          </p>
          <h1 className={styles.title}>
            {named > 0 ? (
              <>
                AI named <mark className={styles.mark}>{brand}</mark> in {named} of {answers} answers.
              </>
            ) : (
              <>
                AI didn&apos;t name <mark className={styles.mark}>{brand}</mark> in any of {answers} answers.
              </>
            )}
          </h1>
          <p className={styles.lede}>
            We asked {questions} questions your buyers ask, on {assistantNames.join(", ").replace(/, ([^,]*)$/, " and $1")}
            {samples > 1 ? `, ${samples} times each` : ""}, and recorded every brand the answers recommended and every page they cited.
          </p>
          {pending && (
            <p className={styles.notice}>Some answers are still being collected. Refresh this page in a few minutes.</p>
          )}
        </section>

        {/* Per assistant */}
        <section className={styles.tiles} aria-label="Results by assistant">
          {report.assistants.map((assistant) => (
            <article key={assistant.key} className={styles.tile}>
              <p className={styles.tileName}>{assistant.assistant}</p>
              <p className={styles.tileScore}>
                {assistant.named}
                <span>/{assistant.answers}</span>
              </p>
              <p className={styles.tileLabel}>answers named you</p>
              <div className={styles.meter} aria-hidden="true">
                <span style={{ "--w": percent(assistant.answers ? assistant.named / assistant.answers : 0) } as CSSProperties} />
              </div>
              <p className={styles.tileMeta}>
                {assistant.avgPosition ? `Usually #${Math.round(assistant.avgPosition)} when named` : "Not named yet"}
                {" · "}
                {assistant.ownSiteCited
                  ? `your site cited ${assistant.ownSiteCited}×`
                  : "your site not cited"}
              </p>
            </article>
          ))}
        </section>

        <div className={styles.columns}>
          {/* Leaderboard */}
          <section className={styles.panel}>
            <h2 className={styles.h2}>Who AI recommends instead</h2>
            <p className={styles.panelNote}>Share of all {answers} answers that recommended each brand.</p>
            <ol className={styles.board}>
              {board.map((entry, index) => (
                <li key={entry.name} className={`${styles.boardRow} ${entry.isSelf ? styles.boardSelf : ""}`}>
                  <span className={styles.rank}>{entry.isSelf && index >= 10 ? "–" : index + 1}</span>
                  <span className={styles.boardName}>
                    {entry.name}
                    {entry.isSelf && <span className={styles.youTag}>you</span>}
                  </span>
                  <span className={styles.boardBar} aria-hidden="true">
                    <span style={{ "--w": percent(entry.share / maxShare) } as CSSProperties} />
                  </span>
                  <span className={styles.boardValue}>{percent(entry.share)}</span>
                </li>
              ))}
            </ol>
          </section>

          {/* Sources */}
          <section className={styles.panel}>
            <h2 className={styles.h2}>Sites AI relied on</h2>
            <p className={styles.panelNote}>How many answers cited each site.</p>
            {report.sites.length ? (
              <ul className={styles.sites}>
                {report.sites.slice(0, 12).map((site) => (
                  <li key={site.domain} className={site.isOwn ? styles.siteOwn : undefined}>
                    <span>{site.domain}</span>
                    {site.isOwn && <span className={styles.youTag}>your site</span>}
                    <span className={styles.siteCount}>{site.answers}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.panelNote}>No answers cited sources.</p>
            )}
          </section>
        </div>

        {/* What to do */}
        {fixes.length > 0 && (
          <section className={styles.fixes}>
            <h2 className={styles.h2}>What we&apos;d fix first</h2>
            <ol className={styles.fixList}>
              {fixes.map((fix, index) => (
                <li key={fix.title}>
                  <span className={styles.fixNum}>{index + 1}</span>
                  <div>
                    <h3>{fix.title}</h3>
                    <p>{fix.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}

        {/* Question by question */}
        <section className={styles.questions}>
          <h2 className={styles.h2}>Question by question</h2>
          {report.questions.map((question, qIndex) => (
            <article key={question.id} className={styles.question}>
              <header className={styles.questionHead}>
                <span className={styles.qNum}>{String(qIndex + 1).padStart(2, "0")}</span>
                <h3>{question.text}</h3>
                <span className={`${styles.pill} ${question.named ? styles.pillYes : ""}`}>
                  Named in {question.named}/{question.total}
                </span>
              </header>
              <div className={styles.answers}>
                {question.answers.map((answer) => (
                  <div key={`${answer.surfaceKey}-${answer.attempt}`} className={styles.answer}>
                    <div className={styles.answerTop}>
                      <span className={styles.assistant}>
                        {answer.assistant}
                        {samples > 1 ? <span className={styles.attempt}> · run {answer.attempt}</span> : null}
                      </span>
                      <span className={answer.named ? styles.namedYes : styles.namedNo}>
                        {answer.named ? (answer.position ? `Named #${answer.position}` : "Named") : "Not named"}
                      </span>
                    </div>
                    {answer.recommended.length > 0 && (
                      <p className={styles.recommended}>
                        <span>Recommended:</span> {answer.recommended.slice(0, 6).join(", ")}
                        {answer.recommended.length > 6 ? ` and ${answer.recommended.length - 6} more` : ""}
                      </p>
                    )}
                    {answer.citations.length > 0 && (
                      <p className={styles.cited}>
                        <span>Cited:</span>{" "}
                        {[...new Set(answer.citations.map((citation) => citation.domain))].slice(0, 5).join(", ")}
                      </p>
                    )}
                    <details className={styles.details}>
                      <summary>Read the full answer</summary>
                      <div className={styles.answerText}>
                        {plainParagraphs(answer.text).map((paragraph, index) => (
                          <p key={index}>
                            <Highlighted text={paragraph} brand={brand} className={styles.inlineMark} />
                          </p>
                        ))}
                      </div>
                      {answer.citations.length > 0 && (
                        <ul className={styles.links}>
                          {answer.citations.slice(0, 8).map((citation) => (
                            <li key={citation.url}>
                              <a href={citation.url} target="_blank" rel="noreferrer noopener nofollow">
                                {citation.title || citation.domain}
                              </a>
                            </li>
                          ))}
                        </ul>
                      )}
                    </details>
                  </div>
                ))}
              </div>
            </article>
          ))}
        </section>

        {/* Method */}
        <section className={styles.method}>
          <h2 className={styles.h2}>How we measured</h2>
          <ul>
            <li>
              Each question was asked through each company&apos;s API with web search on, the way their assistants answer
              buyers. Answers in the consumer apps can differ, and can vary by location and account.
            </li>
            <li>
              AI answers change from one run to the next, so treat this as a sample, not a ranking. Our monthly tracking asks
              every question several times a week.
            </li>
            <li>
              Assistants used: {report.assistants.map((assistant) => assistant.label).join("; ")}.
            </li>
          </ul>
        </section>

        {instance.signUps && (
        <section className={styles.cta}>
          <div>
            <h2 className={styles.ctaTitle}>Want AI to name {brand}?</h2>
            <p>
              Start a free trial: we audit your site and write your first three articles, built on this check.
              {instance.links.howItWorks && (
                <>
                  {" "}
                  Or <Link href={instance.links.howItWorks}>see how we&apos;d do it for you</Link>.
                </>
              )}
            </p>
          </div>
          <Link href={`/start?from=free-check&report=${encodeURIComponent(token)}`} className={styles.ctaButton}>
            Start a free trial
          </Link>
        </section>
        )}
      </div>
    </main>
  );
}
