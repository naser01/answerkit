import Link from "next/link";
import { Card, Note } from "@/components/portal/ui/parts";
import styles from "./staff.module.css";
import type { SignupRow } from "@/hosted/signup.ts";

const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

const STATUS: Record<string, string> = {
  pending: "Email not confirmed",
  confirmed: "Account made",
  refused: "Refused",
  exists: "Already had an account",
};

/* Who signed up, and where they came from (the kit's links say which
   moment: kit-report, kit-doctor-keys, kit-schedule, kit-cap; the free
   check's report says free-check). The owner sees every sign-up; other
   staff only those of brands they work on (row level security). */
export default function SignupsView({ rows, portalBase = "/portal" }: { rows: SignupRow[]; portalBase?: string }) {
  const origins = new Map<string, { total: number; accounts: number }>();
  for (const row of rows) {
    const key = row.origin ?? "unknown";
    const entry = origins.get(key) ?? { total: 0, accounts: 0 };
    entry.total++;
    if (row.status === "confirmed") entry.accounts++;
    origins.set(key, entry);
  }
  return (
    <>
      <Card title="Where they came from">
        {origins.size ? (
          <ul className={styles.compact}>
            {[...origins].sort((a, b) => b[1].total - a[1].total).map(([origin, counts]) => (
              <li key={origin}>
                {origin}: {counts.total} sign-up{counts.total === 1 ? "" : "s"}, {counts.accounts} account{counts.accounts === 1 ? "" : "s"}
              </li>
            ))}
          </ul>
        ) : (
          <Note>No sign-ups yet.</Note>
        )}
      </Card>
      {rows.length > 0 && (
        <Card title="Every sign-up">
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">When (UTC)</th>
                  <th scope="col">Brand</th>
                  <th scope="col">Email</th>
                  <th scope="col">From</th>
                  <th scope="col">What happened</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>{when.format(row.createdAt)}</td>
                    <td>
                      {row.org ? <Link href={`${portalBase}/${row.org.slug}`}>{row.org.name}</Link> : row.brand}
                      <br />
                      <span className={styles.muted}>{row.website.replace(/^https?:\/\//, "")}</span>
                    </td>
                    <td>{row.email}</td>
                    <td>
                      {row.origin ?? "–"}
                      {row.fromFreeCheck ? " (its free check)" : ""}
                    </td>
                    <td>
                      {STATUS[row.status] ?? row.status}
                      {row.status === "refused" && row.detail ? `: ${row.detail}` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
