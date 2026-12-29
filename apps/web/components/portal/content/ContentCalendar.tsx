import Link from "next/link";
import { ButtonLink, Card, EmptyState } from "@/components/portal/ui/parts";
import type { PlanItem, PlanScreen } from "@/hosted/drafts.ts";
import { ScheduledMenu } from "./plan-actions";
import { StatusPill, today } from "./shared";
import styles from "./control.module.css";

/* ---------------------------------------------------------------
   Content as a calendar: a month, Monday first, each
   piece on its day, published ones marked. A scheduled piece is moved
   with its menu ("Move to…"), not by dragging, so it works the same
   with a keyboard and without JavaScript.
   --------------------------------------------------------------- */

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const monthName = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The month asked for (YYYY-MM), or this one. */
export function monthOf(value: string | null | undefined) {
  return value && MONTH.test(value) ? value : today().slice(0, 7);
}

const iso = (date: Date) => date.toISOString().slice(0, 10);
const shift = (month: string, by: number) => {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7);
};

/** The days the month's grid shows: from the Monday on or before the 1st to the Sunday on or after its last day. */
function gridDays(month: string) {
  const [year, number] = month.split("-").map(Number);
  const first = new Date(Date.UTC(year, number - 1, 1));
  const last = new Date(Date.UTC(year, number, 0));
  const start = new Date(first);
  start.setUTCDate(first.getUTCDate() - ((first.getUTCDay() + 6) % 7));
  const end = new Date(last);
  end.setUTCDate(last.getUTCDate() + ((7 - last.getUTCDay()) % 7));
  const days: string[] = [];
  for (const cursor = new Date(start); cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 1)) days.push(iso(cursor));
  return days;
}

const SHOWN: PlanItem["status"][] = ["planned", "researched", "writing", "review", "approved", "published"];

export default function ContentCalendar({ data, basePath, month: asked, preview = false }: { data: PlanScreen; basePath: string; month: string | null; preview?: boolean }) {
  const { org, rights, items } = data;
  const month = monthOf(asked);
  const now = today();
  const canPlan = rights.plan && !preview;
  const open = items.filter((item) => SHOWN.includes(item.status));
  const byDay = new Map<string, PlanItem[]>();
  for (const item of open) {
    if (!item.date) continue;
    byDay.set(item.date, [...(byDay.get(item.date) ?? []), item]);
  }
  const undated = open.filter((item) => !item.date && (item.status === "planned" || item.status === "researched"));
  const days = gridDays(month);
  const back = { from: "plan" as const, view: "calendar" as const, month };

  if (!items.length) {
    return <EmptyState title="Nothing planned yet">The plan is made from your first check: the questions AI doesn&apos;t name you for yet.</EmptyState>;
  }

  return (
    <Card>
      <div className={styles.monthHead}>
        <h2 className={styles.monthName}>{monthName.format(new Date(`${month}-01T12:00:00Z`))}</h2>
        <nav className={styles.monthNav} aria-label="Months">
          <ButtonLink href={`${basePath}/content?view=calendar&month=${shift(month, -1)}`} variant="quiet" size="sm">
            ← Earlier
          </ButtonLink>
          {month !== now.slice(0, 7) && (
            <ButtonLink href={`${basePath}/content?view=calendar`} variant="quiet" size="sm">
              This month
            </ButtonLink>
          )}
          <ButtonLink href={`${basePath}/content?view=calendar&month=${shift(month, 1)}`} variant="quiet" size="sm">
            Later →
          </ButtonLink>
        </nav>
      </div>
      <div className={styles.grid} role="list" aria-label="Pieces by day">
        {WEEKDAYS.map((name) => (
          <div key={name} className={styles.weekday} aria-hidden="true">
            {name}
          </div>
        ))}
        {days.map((day) => {
          const entries = byDay.get(day) ?? [];
          const outside = !day.startsWith(month);
          return (
            <div key={day} role="listitem" className={`${styles.cell} ${outside ? styles.outside : ""} ${day === now ? styles.todayCell : ""}`}>
              <span className={styles.dayNumber} aria-label={day}>
                {Number(day.slice(8))}
              </span>
              {entries.map((item) => {
                const scheduled = item.status === "planned" || item.status === "researched";
                return (
                  <div key={item.id} className={`${styles.entry} ${styles[`entry_${item.status}`] ?? ""}`}>
                    <span>
                      <Link href={`${basePath}/content/${item.id}`}>{item.title}</Link>
                      <span className={styles.entryMeta}>
                        {item.status === "published" ? "published" : scheduled ? (item.pinned ? "fixed day" : item.own ? "your idea" : "scheduled") : <StatusPill status={item.status} />}
                      </span>
                    </span>
                    {canPlan && scheduled && <ScheduledMenu slug={org.slug} piece={item.id} pinned={item.pinned} next={item.kind === "new_page" && !org.paused && org.writes} back={back} />}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {undated.length > 0 && (
        <div className={styles.undated}>
          <h3 className={styles.field}>Not dated yet</h3>
          <ul className={styles.answers}>
            {undated.map((item) => (
              <li key={item.id} className={styles.entry}>
                <Link href={`${basePath}/content/${item.id}`}>{item.title}</Link>
                {canPlan && <ScheduledMenu slug={org.slug} piece={item.id} pinned={item.pinned} next={item.kind === "new_page" && !org.paused && org.writes} back={back} />}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
