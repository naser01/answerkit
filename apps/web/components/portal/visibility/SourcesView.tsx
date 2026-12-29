import { PAGE_KIND_LABELS, PAGE_KINDS, placeable, SEARCH_STATE_LABELS, SITE_KIND_LABELS, SITE_KINDS } from "@answerkit/core";
import Submit from "@/components/portal/ui/Submit";
import { Card, Pill } from "@/components/portal/ui/parts";
import type { VisibilityScreen } from "@/hosted/visibility.ts";
import { correctKindAction, takeBackAction, writePageAction } from "@/lib/server/visibility-actions";
import { filtersOf, visibilityHref } from "./address";
import { AnswerForm, plural, RateBar, Section } from "./parts";
import styles from "./visibility.module.css";

/* ---------------------------------------------------------------
   Visibility → Sources: whose pages the answers rely on,
   by kind; the pages that name competitors and not you, with the move
   for each; the sites and pages cited, and yours; the searches the
   assistants ran, with "Write this page" where you have none. A kind
   the kit read wrong is corrected in place, and counts in past checks
   too.
   --------------------------------------------------------------- */

const ROWS = 25;
const shortUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

/** Correct the kind of a site or a page: a small form folded away. */
function KindFix({ address, kinds, current, labels, slug, here }: { address: string; kinds: readonly string[]; current: string | null; labels: Record<string, string>; slug: string; here: string }) {
  return (
    <details className={styles.kindFix}>
      <summary>{current ? labels[current] ?? current : "Not known"}</summary>
      <form action={correctKindAction} className={styles.kindForm}>
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="return" value={here} />
        <input type="hidden" name="address" value={address} />
        <select name="kind" defaultValue={current ?? ""} aria-label="The right kind">
          {kinds.map((kind) => (
            <option key={kind} value={kind}>
              {labels[kind] ?? kind}
            </option>
          ))}
        </select>
        <Submit size="sm" variant="secondary" pending="Saving…">
          Correct
        </Submit>
      </form>
    </details>
  );
}

export default function SourcesView({ data, base, preview = false }: { data: VisibilityScreen; base: string; preview?: boolean }) {
  const d = data.dashboard!;
  const filters = filtersOf(data);
  const can = data.rights.plan && !preview;
  const here = visibilityHref(base, "/sources", filters);
  const slug = data.org.slug;
  const siteLabels = SITE_KIND_LABELS as Record<string, string>;
  const pageLabels = PAGE_KIND_LABELS as Record<string, string>;
  const corrections = [
    ...Object.entries(data.decisions.corrections.sites).map(([address, kind]) => ({ address, kind: siteLabels[kind] ?? kind })),
    ...Object.entries(data.decisions.corrections.pages).map(([address, kind]) => ({ address, kind: pageLabels[kind] ?? kind })),
  ];

  return (
    <div className={styles.stack}>
      {d.sources.kinds && d.sources.kinds.length > 0 && (
        <Card title="Whose pages the answers cite">
          <ul className={styles.kindRows}>
            {d.sources.kinds.map((item) => (
              <li key={item.kind}>
                <span>{siteLabels[item.kind] ?? item.kind}</span>
                <RateBar value={item.share} color="var(--color-cobalt)" you={Boolean(item.own)} />
                <span className={styles.n}>{Math.round(item.share * 100)}%</span>
              </li>
            ))}
          </ul>
          <p className={styles.note}>Share of every citation in the period, by the kind of site. Kinds are read from each site; correct one in the tables below.</p>
        </Card>
      )}

      <Section id="gaps" title="Pages that name competitors and not you" lede="Where the assistants read about your competitors and never about you, by how many answers they cost you; with what to do about each.">
        {d.sources.gaps.length ? (
          <ul className={styles.gaps}>
            {d.sources.gaps.slice(0, 12).map((gap) => (
              <li key={gap.url}>
                <div>
                  <a href={gap.url} target="_blank" rel="noreferrer noopener" className={styles.questionLink}>
                    {gap.title ?? shortUrl(gap.url)}
                  </a>
                  <p className={styles.small}>
                    {gap.domain} · {siteLabels[gap.site] ?? gap.site}, {pageLabels[gap.kind] ?? gap.kind} · names {gap.names.join(", ")} · cited in {plural(gap.answers, "answer")} on {plural(gap.questions, "question")}
                  </p>
                  <p>{gap.move}</p>
                </div>
                {placeable(gap.site, gap.kind, gap.url) && <Pill tone="blue">Worth pursuing</Pill>}
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.muted}>
            {d.sources.read ? "No page read names your competitors without naming you." : "The pages the answers cite haven't been read for names yet: that happens after each check."}
          </p>
        )}
      </Section>

      <Section id="sites" title="Sites cited" lede={`The ${Math.min(ROWS, d.sources.sites.length)} sites the answers cite most, and how many of those answers name you.`}>
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Site</th>
                <th>Kind</th>
                <th className={styles.n}>Answers</th>
                <th className={styles.n}>Name you</th>
                <th className={styles.n}>Questions</th>
                <th>Those answers recommend</th>
              </tr>
            </thead>
            <tbody>
              {d.sources.sites.slice(0, ROWS).map((site) => (
                <tr key={site.domain} className={site.own ? styles.youRow : undefined}>
                  <td>{site.domain}</td>
                  <td>{can ? <KindFix address={site.domain} kinds={SITE_KINDS} current={site.kind} labels={siteLabels} slug={slug} here={here} /> : site.kind ? siteLabels[site.kind] : "–"}</td>
                  <td className={styles.n}>{site.answers}</td>
                  <td className={styles.n}>{site.named}</td>
                  <td className={styles.n}>{site.questions}</td>
                  <td className={styles.small}>{site.recommends.slice(0, 3).map((item) => `${item.name} (${item.n})`).join(", ") || "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="pages" title="Pages cited" lede={`The ${Math.min(ROWS, d.sources.pages.length)} pages the answers cite most.`}>
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Page</th>
                <th>Kind</th>
                <th className={styles.n}>Answers</th>
                <th className={styles.n}>Name you</th>
                <th>It names</th>
              </tr>
            </thead>
            <tbody>
              {d.sources.pages.slice(0, ROWS).map((page) => (
                <tr key={page.url} className={page.own ? styles.youRow : undefined}>
                  <td>
                    <a href={page.url} target="_blank" rel="noreferrer noopener" className={styles.url}>
                      {page.title ?? shortUrl(page.url)}
                    </a>
                    {page.move && <p className={styles.small}>{page.move}</p>}
                  </td>
                  <td>{can ? <KindFix address={page.url} kinds={PAGE_KINDS} current={page.kind} labels={pageLabels} slug={slug} here={here} /> : page.kind ? pageLabels[page.kind] : "–"}</td>
                  <td className={styles.n}>{page.answers}</td>
                  <td className={styles.n}>{page.named}</td>
                  <td className={styles.small}>{page.names === null ? (page.status === "refused" ? "wouldn't be read" : "not read yet") : page.names.join(", ") || "no tracked brand"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Card title="Your own pages cited" id="own">
        {d.sources.own.length ? (
          <ul className={styles.plainList}>
            {d.sources.own.map((page) => (
              <li key={page.url}>
                <a href={page.url} target="_blank" rel="noreferrer noopener" className={styles.url}>
                  {shortUrl(page.url)}
                </a>{" "}
                <span className={styles.small}>
                  cited {page.cited} times on {plural(page.questions, "question")}
                  {page.read ? `, read ${page.read} more` : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.muted}>No answer in the period cites a page on your site.</p>
        )}
      </Card>

      <Section id="searches" title="What the assistants searched for" lede={d.searches.total ? `${plural(d.searches.total, "search", "searches")} in ${plural(d.searches.answersWith, "answer")} (${d.searches.answersFrom.join(", ")} say what they searched).` : "No assistant said what it searched for in this period."}>
        {d.searches.rows.length > 0 && (
          <div className={styles.scroll}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Search</th>
                  <th className={styles.n}>Times</th>
                  <th>Your site</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {d.searches.rows.slice(0, ROWS).map((row) => (
                  <tr key={row.query}>
                    <td>
                      “{row.query}”
                      {row.questions.length > 0 && <p className={styles.small}>for {plural(row.questions.length, "question")}</p>}
                    </td>
                    <td className={styles.n}>{row.times}</td>
                    <td className={styles.small}>
                      {row.state ? SEARCH_STATE_LABELS[row.state] : "–"}
                      {row.page ? ` · ${shortUrl(row.page)}` : ""}
                    </td>
                    <td>
                      {can && data.org.writes && (row.state === "none" || row.state === "page") && (
                        <AnswerForm action={writePageAction} slug={slug} here={here} fields={{ topic: row.query }} label="Write this page" pending="Adding…" />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {corrections.length > 0 && (
        <details className={styles.answers}>
          <summary>Kinds you corrected ({corrections.length})</summary>
          <ul>
            {corrections.map((entry) => (
              <li key={entry.address}>
                <span>
                  {entry.address}: <span className={styles.muted}>{entry.kind}</span>
                </span>
                {can && <AnswerForm action={takeBackAction} slug={slug} here={here} fields={{ list: "kinds", item: entry.address }} label="Take back" variant="quiet" />}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
