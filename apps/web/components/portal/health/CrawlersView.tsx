import { Card, Pill } from "@/components/portal/ui/parts";
import type { HealthScreen } from "@/hosted/health.ts";
import styles from "./health.module.css";

/* Site health → AI crawlers: one sentence, then each
   crawler, a blocked one first with the robots.txt line to change. */

const KIND_WORDS: Record<string, string> = { search: "Search", user: "Fetches for a person", training: "Training" };
const LIVE_WORDS: Record<string, string> = { ok: "Reached the home page", refused: "Refused at the door", "not checked": "Not tried" };

export default function CrawlersView({ data }: { data: HealthScreen }) {
  const crawlers = data.crawlers ?? [];
  const blocked = crawlers.filter((crawler) => crawler.robots === "blocked");
  const partly = crawlers.filter((crawler) => crawler.robots === "partly blocked");
  const refused = crawlers.filter((crawler) => crawler.live === "refused");
  const sentence = !crawlers.length
    ? "The audit didn't check AI crawlers."
    : !blocked.length && !partly.length && !refused.length
      ? `All ${crawlers.length} AI crawlers can read your site.`
      : [
          blocked.length ? `${blocked.length} of ${crawlers.length} AI crawlers are blocked by robots.txt` : "",
          partly.length ? `${partly.length} can't read some key pages` : "",
          refused.length ? `${refused.length} ${refused.length === 1 ? "was" : "were"} refused at the door` : "",
        ]
          .filter(Boolean)
          .join(", ") + ".";
  return (
    <Card>
      <p className={styles.lede}>{sentence}</p>
      {blocked.some((crawler) => crawler.kind === "training") && !blocked.some((crawler) => crawler.kind !== "training") && (
        <p className={styles.small}>Blocking training crawlers is a choice many sites make: it doesn&apos;t stop assistants finding and citing you.</p>
      )}
      {crawlers.length > 0 && (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Crawler</th>
                <th scope="col">What for</th>
                <th scope="col">robots.txt</th>
                <th scope="col">When we tried</th>
              </tr>
            </thead>
            <tbody>
              {crawlers.map((crawler) => (
                <tr key={crawler.name} className={crawler.robots === "blocked" ? styles.blockedRow : undefined}>
                  <td>
                    <strong>{crawler.name}</strong> <span className={styles.muted}>{crawler.owner}</span>
                  </td>
                  <td>{KIND_WORDS[crawler.kind] ?? crawler.kind}</td>
                  <td>
                    <Pill tone={crawler.robots === "blocked" ? "red" : crawler.robots === "partly blocked" ? "amber" : "green"}>{crawler.robots === "no rules" ? "allowed" : crawler.robots}</Pill>
                    {crawler.rule && crawler.robots !== "allowed" && crawler.robots !== "no rules" && (
                      <div>
                        <span className={styles.small}>Change or remove this line in robots.txt:</span>
                        <br />
                        <code className={styles.rule}>{crawler.rule}</code>
                      </div>
                    )}
                    {crawler.blockedPages.length > 0 && <p className={styles.small}>Can&apos;t read: {crawler.blockedPages.map((page) => page.replace(/^https?:\/\/[^/]+/, "") || "/").join(", ")}</p>}
                  </td>
                  <td className={crawler.live === "refused" ? undefined : styles.muted}>{LIVE_WORDS[crawler.live] ?? crawler.live}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
