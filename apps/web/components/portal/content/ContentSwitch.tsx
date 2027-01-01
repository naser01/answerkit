import Link from "next/link";
import styles from "./control.module.css";

/** Content's three views, each an address: this week, everything in the plan, and the calendar. */
export default function ContentSwitch({ basePath, current, list = "", month = null }: { basePath: string; current: "week" | "list" | "calendar"; list?: string; month?: string | null }) {
  const views = [
    { id: "week", label: "This week", href: `${basePath}/content/week` },
    { id: "list", label: "All", href: `${basePath}/content${list}` },
    { id: "calendar", label: "Calendar", href: `${basePath}/content?view=calendar${month ? `&month=${month}` : ""}` },
  ] as const;
  return (
    <nav className={styles.viewSwitch} aria-label="Show">
      {views.map((view) => (
        <Link key={view.id} href={view.href} aria-current={view.id === current ? "page" : undefined} scroll={false}>
          {view.label}
        </Link>
      ))}
    </nav>
  );
}
