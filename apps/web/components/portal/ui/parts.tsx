import Link from "next/link";
import type { ReactNode } from "react";
import styles from "./parts.module.css";

/* ---------------------------------------------------------------
   The portal's shared parts: one look for every screen.
   Server components; the few that need the browser (Submit, Menu)
   are in their own files.
   --------------------------------------------------------------- */

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";

/** The classes for a button or a link that looks like one. */
export function buttonClass(variant: ButtonVariant = "primary", size: "md" | "sm" = "md") {
  return [styles.button, styles[variant], size === "sm" ? styles.small : ""].filter(Boolean).join(" ");
}

export function ButtonLink({ href, children, variant = "primary", size = "md" }: { href: string; children: ReactNode; variant?: ButtonVariant; size?: "md" | "sm" }) {
  return (
    <Link href={href} className={buttonClass(variant, size)}>
      {children}
    </Link>
  );
}

/** A page's header: a link back, a small label, the title, one line of state, and the page's actions on the right. */
export function PageHeader({ back, eyebrow, title, meta, actions }: { back?: { href: string; label: string }; eyebrow?: ReactNode; title: ReactNode; meta?: ReactNode; actions?: ReactNode }) {
  return (
    <header className={styles.header}>
      {back && (
        <Link href={back.href} className={styles.back}>
          ← {back.label}
        </Link>
      )}
      <div className={styles.headerRow}>
        <div className={styles.headerText}>
          {eyebrow && <p className={styles.eyebrow}>{eyebrow}</p>}
          <h1 className={styles.title}>{title}</h1>
          {meta && <div className={styles.meta}>{meta}</div>}
        </div>
        {actions && <div className={styles.headerActions}>{actions}</div>}
      </div>
    </header>
  );
}

export type Tone = "neutral" | "lime" | "blue" | "green" | "amber" | "red" | "dark";

/** A small label: a status, a kind. */
export function Pill({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`${styles.pill} ${styles[`tone_${tone}`]}`}>{children}</span>;
}

/** Tabs that are addresses: each one a link, the current one marked, with a count. */
export function Tabs({ items, label }: { items: { href: string; label: string; count?: number; current: boolean }[]; label: string }) {
  return (
    <nav className={styles.tabs} aria-label={label}>
      {items.map((item) => (
        <Link key={item.href} href={item.href} className={styles.tab} aria-current={item.current ? "page" : undefined} scroll={false}>
          {item.label}
          {item.count !== undefined && <span className={styles.tabCount}>{item.count}</span>}
        </Link>
      ))}
    </nav>
  );
}

/** A panel. */
export function Card({ title, action, children, id, tone, className = "" }: { title?: ReactNode; action?: ReactNode; children: ReactNode; id?: string; tone?: "lime" | "amber"; className?: string }) {
  return (
    <section id={id} className={`${styles.card} ${tone ? styles[`card_${tone}`] : ""} ${className}`}>
      {(title || action) && (
        <div className={styles.cardHead}>
          {title && <h2 className={styles.cardTitle}>{title}</h2>}
          {action && <div className={styles.cardAction}>{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** What will be here, when, and the one thing to do now. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={styles.empty}>
      <p className={styles.emptyTitle}>{title}</p>
      {children && <div className={styles.emptyBody}>{children}</div>}
      {action && <div className={styles.emptyAction}>{action}</div>}
    </div>
  );
}

/** A line across the top of a page: something that matters now. */
export function Banner({ tone = "neutral", children, action }: { tone?: "neutral" | "amber" | "red" | "blue"; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`${styles.banner} ${styles[`banner_${tone}`]}`} role="status">
      <div className={styles.bannerText}>{children}</div>
      {action && <div className={styles.bannerAction}>{action}</div>}
    </div>
  );
}

/** The class for a link or button inside a Menu (here, so server pages can use it too). */
export const menuItemClass = styles.menuItem;

/** A small muted note. */
export function Note({ children }: { children: ReactNode }) {
  return <p className={styles.note}>{children}</p>;
}
