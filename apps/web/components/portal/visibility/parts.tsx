import Link from "next/link";
import type { Mode } from "@answerkit/core";
import type { ReactNode } from "react";
import Submit from "@/components/portal/ui/Submit";
import type { ButtonVariant } from "@/components/portal/ui/parts";
import styles from "./visibility.module.css";

/* ---------------------------------------------------------------
   Small parts the Visibility screens share. Server
   components: the forms are plain forms, sent to the server actions in
   lib/server/visibility-actions.ts.
   --------------------------------------------------------------- */

export const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "–");
export const rate = (value: number | null) => (value === null ? "–" : `${Math.round(value * 100)}%`);
export const plural = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString("en")} ${count === 1 ? word : many}`;
export const ordinal = (place: number) => {
  const n = Math.round(place);
  const tail = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${tail}`;
};

const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const shortFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
/** 12 Dec 2026, from a day (YYYY-MM-DD) or a time. */
export const dayWords = (value: string | Date) => dayFormat.format(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00Z`) : new Date(value));
export const shortDay = (value: string) => shortFormat.format(new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00Z` : value));

/** How long ago a day was, seen from another: "today", "3 days ago". */
export function ageWords(day: string | null, today: string) {
  if (!day) return "none yet";
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}

/** The ways of asking, as the switch names them. */
export const MODE_TABS: Record<Mode, string> = { app: "In the apps", search: "Through the API", memory: "From memory" };
/** The same inside a sentence: "through the API". */
export const modeWords = (mode: Mode) => MODE_TABS[mode].charAt(0).toLowerCase() + MODE_TABS[mode].slice(1);

export const PERIOD_WORDS: Record<number, string> = { 7: "7 days", 28: "28 days", 90: "90 days", 365: "A year" };
export const periodWords = (days: number) => PERIOD_WORDS[days] ?? `${days} days`;

/** A line of a figure at each check: no axes, the last point marked. */
export function Spark({ values, lowerIsBetter = false, label, width = 120, height = 32 }: { values: (number | null)[]; lowerIsBetter?: boolean; label: string; width?: number; height?: number }) {
  const known = values.map((value, index) => ({ value, index })).filter((point): point is { value: number; index: number } => typeof point.value === "number");
  if (known.length < 2) return null;
  const low = Math.min(...known.map((point) => point.value));
  const high = Math.max(...known.map((point) => point.value));
  const span = high - low || 1;
  const x = (index: number) => 3 + (index / Math.max(1, values.length - 1)) * (width - 6);
  const y = (value: number) => {
    const share = (value - low) / span;
    return 3 + (lowerIsBetter ? share : 1 - share) * (height - 6);
  };
  const path = known.map((point, index) => `${index ? "L" : "M"}${x(point.index).toFixed(1)},${y(point.value).toFixed(1)}`).join(" ");
  const last = known.at(-1)!;
  return (
    <svg className={styles.spark} width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(last.index)} cy={y(last.value)} r="3" className={styles.sparkDot} />
    </svg>
  );
}

/** A bar of a rate from 0 to 1, in the brand's colour (or the ink). */
export function RateBar({ value, color, you = false }: { value: number; color?: string; you?: boolean }) {
  return (
    <span className={styles.rateBar} aria-hidden="true">
      <span style={{ width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`, background: you ? "var(--color-signal)" : (color ?? "var(--color-obsidian)") }} />
    </span>
  );
}

/** A change, as the kit words it, with its note on hover. */
export function Change({ change }: { change: { tone: "up" | "down" | "flat"; arrow: string; text: string; note: string } | null }) {
  if (!change) return <span className={styles.muted}>–</span>;
  return (
    <span className={`${styles.change} ${styles[`change_${change.tone}`]}`} title={change.note}>
      {change.arrow ? `${change.arrow} ` : ""}
      {change.text}
    </span>
  );
}

/**
 * A panel at the side of the page, over it: an address of its own
 * (?panel=, ?brand=, /questions/<id>), closed by the link back.
 */
export function SidePanel({ title, eyebrow, close, children, wide = false }: { title: ReactNode; eyebrow?: ReactNode; close: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={styles.panelLayer}>
      <Link href={close} className={styles.panelBackdrop} aria-label="Close" scroll={false} />
      <aside className={`${styles.panel} ${wide ? styles.panelWide : ""}`} aria-label={typeof title === "string" ? title : undefined}>
        <header className={styles.panelHead}>
          <div>
            {eyebrow && <p className={styles.panelEyebrow}>{eyebrow}</p>}
            <h2 className={styles.panelTitle}>{title}</h2>
          </div>
          <Link href={close} className={styles.panelClose} scroll={false}>
            Close
          </Link>
        </header>
        <div className={styles.panelBody}>{children}</div>
      </aside>
    </div>
  );
}

/**
 * One answer to a proposal: a small form with its fields, sent to a
 * server action that goes back to this screen.
 */
export function AnswerForm({
  action,
  slug,
  here,
  fields,
  label,
  pending,
  variant = "secondary",
  className,
}: {
  action: (formData: FormData) => Promise<void>;
  slug: string;
  here: string;
  fields: Record<string, string | string[] | null | undefined>;
  label: string;
  pending?: string;
  variant?: ButtonVariant;
  className?: string;
}) {
  return (
    <form action={action} className={className ?? styles.inlineForm}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="return" value={here} />
      {Object.entries(fields).flatMap(([name, value]) =>
        value === null || value === undefined ? [] : (Array.isArray(value) ? value : [value]).map((item, index) => <input key={`${name}-${index}`} type="hidden" name={name} value={item} />),
      )}
      <Submit variant={variant} size="sm" pending={pending}>
        {label}
      </Submit>
    </form>
  );
}

/** A header row inside a card: a title, a line under it, and actions. */
export function Section({ title, lede, children, id, action }: { title: string; lede?: ReactNode; children: ReactNode; id?: string; action?: ReactNode }) {
  return (
    <section className={styles.section} id={id}>
      <div className={styles.sectionHead}>
        <div>
          <h2 className={styles.sectionTitle}>{title}</h2>
          {lede && <p className={styles.sectionLede}>{lede}</p>}
        </div>
        {action && <div className={styles.sectionAction}>{action}</div>}
      </div>
      {children}
    </section>
  );
}
