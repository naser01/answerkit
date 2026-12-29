import Link from "next/link";
import type { CSSProperties } from "react";
import { Card, Note } from "@/components/portal/ui/parts";
import type { MentionsMatrix, OverviewRow } from "@/hosted/portal-data.ts";
import styles from "./staff.module.css";

/* The agency's screens: brands side by side and the question mentions. */

const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const percent = (value: number) => `${Math.round(value * 100)}%`;

/* ---------- Brands side by side ---------- */

/** The change on the period before, in points, as the report gives it (null when there's no period before). */
const change = (row: OverviewRow) => (row.answers && row.moved ? Math.round(row.moved.change) : null);
/** A fall past the usual variation, as the report judges it. */
const dropped = (row: OverviewRow) => Boolean(row.moved?.clear && row.moved.change < 0);

export function Overview({ rows, base, portalBase }: { rows: OverviewRow[]; base: string; portalBase: string }) {
  const drops = rows.filter(dropped);
  return (
    <>
      {drops.length > 0 && (
        <Card title="Needs attention" tone="amber">
          <ul className={styles.attentionList}>
            {drops.map((row) => (
              <li key={`drop-${row.id}`}>
                <span className={styles.flag}>▼</span> <Link href={`${portalBase}/${row.slug}`}>{row.name}</Link> fell {Math.abs(change(row) ?? 0)} points on the {row.days ?? 28} days before, more than the usual variation.
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Every brand">
        <Note>As each brand&apos;s report has it: the usual period to its latest check, against the period before on the same questions and assistants. A fall past the usual variation is flagged.</Note>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Brand</th>
                <th scope="col">Last check</th>
                <th scope="col" className={styles.num}>Named</th>
                <th scope="col" className={styles.num}>Change</th>
                <th scope="col" className={styles.num}>Articles</th>
                <th scope="col">
                  <span className={styles.srOnly}>Settings</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const delta = change(row);
                return (
                  <tr key={row.id}>
                    <th scope="row">
                      <Link href={`${portalBase}/${row.slug}`} className={styles.rowLink}>
                        {row.name}
                      </Link>
                      <span className={styles.kind}>{row.kind === "prospect" ? "free check" : row.kind}</span>
                    </th>
                    <td>{row.lastAt ? shortDate.format(new Date(row.lastAt)) : "–"}</td>
                    <td className={styles.num}>{row.answers ? `${row.value ?? percent(row.named / row.answers)} (${row.named}/${row.answers})` : "–"}</td>
                    <td className={`${styles.num} ${dropped(row) ? styles.drop : ""}`}>
                      {delta === null ? "–" : delta === 0 ? "0" : `${delta > 0 ? "+" : "−"}${Math.abs(delta)} pts`}
                    </td>
                    <td className={styles.num}>{row.articles}</td>
                    <td>
                      <Link href={`${base}/brands/${row.slug}`} className={styles.manageLink}>
                        Settings
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

/* ---------- Question mentions ---------- */

export function MentionsView({
  matrix,
  brands,
  brand,
  base,
}: {
  matrix: MentionsMatrix | null;
  brands: { slug: string; name: string }[];
  brand: string | null;
  base: string;
}) {
  return (
    <Card>
      <div className={styles.chipRow} aria-label="Brand">
        {brands.map((item) => (
          <Link key={item.slug} href={`${base}/mentions?brand=${item.slug}`} className={brand === item.slug ? styles.chipActive : styles.chip}>
            {item.name}
          </Link>
        ))}
      </div>
      {!matrix ? (
        <p className={styles.empty}>{brand ? "This brand has no finished check yet." : "Pick a brand."}</p>
      ) : (
        <>
          <Note>
            Share of answers to each question that recommended each brand, in the check of {shortDate.format(new Date(matrix.at))} ({matrix.answers}{" "}
            answers). Darker means more often. Hover a cell for the count.
          </Note>
          <div className={styles.tableWrap}>
            <table className={styles.heatmap}>
              <thead>
                <tr>
                  <th scope="col" className={styles.questionCol}>
                    Question
                  </th>
                  {matrix.columns.map((column) => (
                    <th key={column.key} scope="col" className={column.isSelf ? styles.selfCol : undefined}>
                      {column.name}
                      {column.isSelf && <span className={styles.youTag}>you</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {matrix.rows.map((row) => (
                  <tr key={row.id}>
                    <th scope="row" className={styles.questionCol}>
                      {row.text}
                    </th>
                    {row.cells.map((cell, index) => (
                      <td
                        key={matrix.columns[index].key}
                        title={`${matrix.columns[index].name}: ${cell.count} of ${row.total} answers`}
                        className={`${cell.share >= 0.55 ? styles.cellDark : ""} ${matrix.columns[index].isSelf ? styles.selfCell : ""}`}
                        style={{ "--share": `${Math.round(cell.share * 85)}%` } as CSSProperties}
                      >
                        {cell.count ? percent(cell.share) : "–"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={styles.legend} aria-hidden="true">
            <span>0%</span>
            <span className={styles.legendRamp} />
            <span>100% of answers</span>
          </div>
        </>
      )}
    </Card>
  );
}
