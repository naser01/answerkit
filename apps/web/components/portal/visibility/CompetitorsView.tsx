import Link from "next/link";
import type { BrandRow } from "@answerkit/core";
import { Card, Pill } from "@/components/portal/ui/parts";
import { moveWords, type VisibilityScreen } from "@/hosted/visibility.ts";
import { differentBrandsAction, notCompetitorAction, sameBrandAction, takeBackAction, trackBrandAction } from "@/lib/server/visibility-actions";
import { filtersOf, visibilityHref } from "./address";
import { AnswerForm, Change, pct, plural, RateBar, Section, SidePanel } from "./parts";
import styles from "./visibility.module.css";

/* ---------------------------------------------------------------
   Visibility → Competitors: every tracked brand, sorted
   by any column (?sort=), with a brand's own panel (?brand=): what the
   answers say about it, by theme with their words, and where it's
   cited. Below: brands named often that aren't tracked (Track, or Not
   a competitor) and spellings that look like one brand (Same brand,
   or Different), answered in place.
   --------------------------------------------------------------- */

export const BRAND_SORTS = ["visibility", "change", "share", "position", "tracked", "first", "recommended", "cited", "sentiment", "score"] as const;
export type BrandSort = (typeof BRAND_SORTS)[number];

const SORT_LABEL: Record<BrandSort, string> = {
  visibility: "Visibility",
  change: "Change",
  share: "Share of voice",
  position: "Position",
  tracked: "Among tracked",
  first: "First place",
  recommended: "Recommended",
  cited: "Site cited",
  sentiment: "Sentiment",
  score: "Sentiment score",
};

const ratio = (tally: { n: number; of: number }) => (tally.of ? tally.n / tally.of : -1);

function sortValue(brand: BrandRow, sort: BrandSort) {
  switch (sort) {
    case "visibility":
      return ratio(brand.visibility);
    case "change":
      return brand.moved?.change ?? -Infinity;
    case "share":
      return brand.share;
    case "position":
      // Lower is better: first place sorts first; never ranked sorts last.
      return brand.position === null ? -Infinity : -brand.position;
    case "tracked":
      return brand.trackedPosition === null ? -Infinity : -brand.trackedPosition;
    case "first":
      return ratio(brand.first);
    case "recommended":
      return ratio(brand.recommended);
    case "cited":
      return ratio(brand.cited);
    case "sentiment":
      return brand.sentiment?.score ?? -Infinity;
    case "score":
      return brand.sentimentScore?.score ?? -Infinity;
  }
}

export default function CompetitorsView({ data, base, sort, brand: open, preview = false }: { data: VisibilityScreen; base: string; sort: BrandSort; brand: string | null; preview?: boolean }) {
  const d = data.dashboard!;
  const filters = filtersOf(data);
  const can = data.rights.plan && !preview;
  const keep = sort === "visibility" ? {} : { sort };
  const here = visibilityHref(base, "/competitors", filters, { ...keep, ...(open ? { brand: open } : {}) });
  const listHref = visibilityHref(base, "/competitors", filters, keep);
  const brands = [...d.brands].sort((a, b) => sortValue(b, sort) - sortValue(a, sort) || a.name.localeCompare(b.name));
  const brand = open ? d.brands.find((item) => item.name.toLowerCase() === open.toLowerCase()) ?? null : null;
  const said = brand ? d.said.find((item) => item.brand.toLowerCase() === brand.name.toLowerCase()) ?? null : null;
  const citedOn = brand ? d.sources.sites.filter((site) => site.recommends.some((item) => item.name.toLowerCase() === brand.name.toLowerCase())).slice(0, 10) : [];
  const answered = [
    ...data.decisions.notCompetitors.map((item) => ({ list: "not_competitors", item, words: "Not a competitor" })),
    ...data.decisions.notAliases.map(([a, b]) => ({ list: "not_aliases", item: `${a} = ${b}`, words: "Different brands" })),
  ];

  return (
    <div className={styles.stack}>
      <Section title="Every tracked brand" lede={`Over the period: ${plural(d.totals.answers, "answer")}. Choose a column to sort by it, and a brand to see what the answers say about it. Position is among every brand an answer names; “among tracked”, among you and your competitors alone.`}>
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Brand</th>
                {BRAND_SORTS.map((key) => (
                  <th key={key} className={styles.n} aria-sort={key === sort ? "descending" : undefined}>
                    <Link href={visibilityHref(base, "/competitors", filters, key === "visibility" ? {} : { sort: key })} scroll={false} className={key === sort ? styles.sorted : undefined}>
                      {SORT_LABEL[key]}
                    </Link>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {brands.map((row) => (
                <tr key={row.name} className={row.you ? styles.youRow : undefined}>
                  <td>
                    <Link href={visibilityHref(base, "/competitors", filters, { ...keep, brand: row.name })} scroll={false} className={styles.brandCell}>
                      <span className={row.you ? styles.swatchYou : styles.swatch} style={row.you ? undefined : { background: row.color }} aria-hidden="true" />
                      {row.name}
                      {row.you && <span className={styles.muted}> (you)</span>}
                    </Link>
                  </td>
                  <td className={styles.n}>
                    <span className={styles.barCell}>
                      <RateBar value={Math.max(0, ratio(row.visibility))} color={row.color} you={row.you} />
                      {pct(row.visibility.n, row.visibility.of)}
                    </span>
                  </td>
                  <td className={styles.n}>{row.moved ? <Change change={moveWords(row.moved)} /> : "–"}</td>
                  <td className={styles.n}>{`${Math.round(row.share * 100)}%`}</td>
                  <td className={styles.n}>{row.position === null ? "–" : row.position.toFixed(1)}</td>
                  <td className={styles.n}>{row.trackedPosition === null ? "–" : row.trackedPosition.toFixed(1)}</td>
                  <td className={styles.n}>{pct(row.first.n, row.first.of)}</td>
                  <td className={styles.n}>{pct(row.recommended.n, row.recommended.of)}</td>
                  <td className={styles.n}>{pct(row.cited.n, row.cited.of)}</td>
                  <td className={styles.n}>{row.sentiment ? row.sentiment.score : "–"}</td>
                  <td className={styles.n}>{row.sentimentScore ? row.sentimentScore.score : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      {d.untracked.length > 0 && (
        <Card title="Named often, not tracked" action={<span className={styles.muted}>Tracked brands are counted in every check, past ones included</span>}>
          <ul className={styles.proposals}>
            {d.untracked.map((item) => (
              <li key={item.name}>
                <div>
                  <p className={styles.strong}>{item.name}</p>
                  <p className={styles.small}>
                    Recommended in {plural(item.recommended, "answer")}, named in {item.named}, on {plural(item.questions, "question")}
                    {item.aliases?.length ? ` · also written ${item.aliases.join(", ")}` : ""}
                  </p>
                </div>
                {can && (
                  <div className={styles.answerButtons}>
                    <AnswerForm action={trackBrandAction} slug={data.org.slug} here={here} fields={{ name: item.name, alias: item.aliases ?? [] }} label="Track" pending="Tracking…" variant="primary" />
                    <AnswerForm action={notCompetitorAction} slug={data.org.slug} here={here} fields={{ name: item.name }} label="Not a competitor" variant="quiet" />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {d.aliases.length > 0 && (
        <Card title="Spellings that look like one brand">
          <ul className={styles.proposals}>
            {d.aliases.map((item) => (
              <li key={`${item.brand}:${item.alias}`}>
                <div>
                  <p>
                    <b>“{item.alias}”</b> <span className={styles.muted}>looks like</span> <b>{item.brand}</b>
                  </p>
                  <p className={styles.small}>Written this way in {plural(item.answers, "answer")}</p>
                </div>
                {can && (
                  <div className={styles.answerButtons}>
                    <AnswerForm action={sameBrandAction} slug={data.org.slug} here={here} fields={{ brand: item.brand, alias: item.alias }} label="Same brand" pending="Saving…" />
                    <AnswerForm action={differentBrandsAction} slug={data.org.slug} here={here} fields={{ brand: item.brand, alias: item.alias }} label="Different" variant="quiet" />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {answered.length > 0 && (
        <details className={styles.answers}>
          <summary>Your answers about brands ({answered.length})</summary>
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
        <SidePanel title={brand ? `${brand.name}${brand.you ? " (you)" : ""}` : "Not tracked"} eyebrow="Brand" close={listHref} wide>
          {brand ? (
            <div className={styles.stack}>
              <ul className={styles.brandFigures}>
                <li>
                  <b>{pct(brand.visibility.n, brand.visibility.of)}</b> visibility
                </li>
                <li>
                  <b>{`${Math.round(brand.share * 100)}%`}</b> share of voice
                </li>
                <li>
                  <b>{brand.position === null ? "–" : brand.position.toFixed(1)}</b> position
                </li>
                <li>
                  <b>{pct(brand.recommended.n, brand.recommended.of)}</b> recommended
                </li>
                <li>
                  <b>{pct(brand.cited.n, brand.cited.of)}</b> its site cited
                </li>
              </ul>
              <div>
                <h3 className={styles.h3}>What the answers say</h3>
                {said && said.points.length ? (
                  <ul className={styles.said}>
                    {said.points.map((point) => (
                      <li key={point.point} className={styles[`tone_${point.tone}`]}>
                        <p>
                          <b>{point.point}</b>{" "}
                          <span className={styles.small}>
                            {point.theme} · {point.tone} · {plural(point.n, "answer")}
                          </span>
                        </p>
                        {point.quotes.slice(0, 3).map((quote, index) => (
                          <p key={index} className={styles.quote} title={`${quote.assistant}, asked “${quote.question}”`}>
                            “{quote.quote}”
                          </p>
                        ))}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={styles.muted}>
                    {d.reading.toned ? "No answer read for tone says anything about this brand in the period." : "The answers in this period haven't been read for tone and points yet."}
                  </p>
                )}
                {said && said.judged > 0 && <p className={styles.small}>Favourable in {said.favourable} of {plural(said.judged, "answer")} that judge it.</p>}
              </div>
              <div>
                <h3 className={styles.h3}>Where it&apos;s cited</h3>
                {citedOn.length ? (
                  <ul className={styles.plainList}>
                    {citedOn.map((site) => (
                      <li key={site.domain}>
                        <span>{site.domain}</span> <span className={styles.small}>cited in {plural(site.answers, "answer")} that recommend it {site.recommends.find((item) => item.name.toLowerCase() === brand.name.toLowerCase())?.n ?? 0} times</span>
                        {site.own && <Pill tone="lime">Your site</Pill>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={styles.muted}>No cited site in the period recommends it.</p>
                )}
              </div>
            </div>
          ) : (
            <p className={styles.muted}>That brand isn&apos;t tracked. Brands named often appear under “Named often, not tracked”, to track in a click.</p>
          )}
        </SidePanel>
      )}
    </div>
  );
}
