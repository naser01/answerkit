import { Card, EmptyState, Pill } from "@/components/portal/ui/parts";
import { dayWords, plural } from "@/components/portal/visibility/parts";
import type { HealthScreen } from "@/hosted/health.ts";
import styles from "./health.module.css";

/* Site health → What changed: since the crawl before,
   pages that went missing, broke, were hidden, came back or are new. */

const CHANGE_WORDS: Record<string, string> = {
  hidden: "Now hidden from search engines",
  broken: "Now broken",
  gone: "Gone (not found)",
  redirected: "Now redirected",
  back: "Fixed, or back",
  new: "New pages",
};

export default function ChangesView({ data }: { data: HealthScreen }) {
  const changes = data.changes;
  if (!changes) {
    return <EmptyState title="Nothing to compare yet">What changed shows from the second audit on: pages that went missing, broke, were hidden, came back or are new.</EmptyState>;
  }
  const nothing = !changes.groups.length && !changes.robotsChanged && !changes.changed;
  return (
    <Card title={`Since the crawl of ${dayWords(changes.since)}`}>
      {nothing ? (
        <p className={styles.small}>Nothing: every page answers as it did, with the same content.</p>
      ) : (
        <ul className={styles.changes}>
          {changes.robotsChanged && (
            <li>
              <span className={styles.changeHead}>
                <Pill tone="amber">robots.txt changed</Pill>
              </span>
              <span className={styles.small}>See which AI crawlers may read the site, on the AI crawlers tab.</span>
            </li>
          )}
          {changes.groups.map((group) => (
            <li key={group.kind}>
              <span className={styles.changeHead}>
                <Pill tone={group.kind === "back" || group.kind === "new" ? "green" : group.kind === "redirected" ? "neutral" : "amber"}>{CHANGE_WORDS[group.kind] ?? group.kind}</Pill>
                {plural(group.count, "page")}
              </span>
              <details>
                <summary>Which {group.count === 1 ? "page" : "pages"}</summary>
                <ul>
                  {group.items.map((item) => (
                    <li key={item.url}>
                      {item.url.replace(/^https?:\/\/(www\.)?/, "")}
                      {item.detail ? `: ${item.detail}` : ""}
                    </li>
                  ))}
                  {group.count > group.items.length && <li>and {group.count - group.items.length} more</li>}
                </ul>
              </details>
            </li>
          ))}
          {changes.changed > 0 && (
            <li>
              <span className={styles.changeHead}>
                <Pill>Content changed</Pill>
                {plural(changes.changed, "page")}
              </span>
            </li>
          )}
        </ul>
      )}
    </Card>
  );
}
