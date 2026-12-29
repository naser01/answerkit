"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Icon, type IconName } from "./icons";
import { useWaiting } from "./live";
import styles from "./Shell.module.css";

/* The sidebar: the brand's (or the agency's) places, the current one
   marked from the address, a count where something waits, and a small
   mark on a link while its page loads. It draws at once, with no data
   of its own: the server hands it the items. */

export type NavItem = {
  href: string;
  label: string;
  icon?: IconName;
  count?: number;
  /** Indented under the item before it. */
  sub?: boolean;
  /** Marked only on its own address, not the pages under it (Home). */
  exact?: boolean;
  /** Other addresses under which it is the current item. */
  also?: string[];
  /** Its count is the brand's drafts waiting, kept current by the pages (live.tsx). */
  waiting?: boolean;
};

export type NavSection = { label?: string; items: NavItem[] };

const pathOf = (href: string) => href.split(/[?#]/)[0];

function current(pathname: string, item: NavItem) {
  const prefixes = [pathOf(item.href), ...(item.also ?? [])];
  return prefixes.some((prefix) => pathname === prefix || (!item.exact && pathname.startsWith(`${prefix}/`)));
}

function Pending() {
  const { pending } = useLinkStatus();
  return <span className={`${styles.pending} ${pending ? styles.pendingOn : ""}`} aria-hidden="true" />;
}

export default function Sidebar({ sections, footer, label, slug = "" }: { sections: NavSection[]; footer?: ReactNode; label: string; slug?: string }) {
  const pathname = usePathname() ?? "";
  const waitingItem = sections.flatMap((section) => section.items).find((item) => item.waiting);
  const waiting = useWaiting(slug, waitingItem?.count ?? 0);
  // The most specific match wins, so Content stays marked on a draft but Home doesn't.
  const all = sections.flatMap((section) => section.items);
  const matches = all.filter((item) => current(pathname, item));
  const chosen = matches.sort((a, b) => pathOf(b.href).length - pathOf(a.href).length)[0];
  return (
    <aside className={styles.side}>
      <nav className={styles.nav} aria-label={label}>
        {sections.map((section, index) => (
          <div key={section.label ?? index} style={{ display: "contents" }}>
            {section.label && <p className={styles.group}>{section.label}</p>}
            {section.items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={`${styles.item} ${item.sub ? styles.sub : ""}`}
                aria-current={item === chosen ? "page" : undefined}
              >
                {item.icon && !item.sub && <Icon name={item.icon} className={styles.icon} />}
                <span className={styles.itemLabel}>{item.label}</span>
                {(() => {
                  const count = item.waiting ? waiting : item.count;
                  return count ? (
                    <span className={styles.count} aria-label={`${count} waiting`}>
                      {count}
                    </span>
                  ) : null;
                })()}
                <Pending />
              </Link>
            ))}
          </div>
        ))}
      </nav>
      {footer && <div className={styles.sideFoot}>{footer}</div>}
    </aside>
  );
}
