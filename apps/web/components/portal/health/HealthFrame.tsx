import { planWords } from "@/hosted/selling.ts";
import type { ReactNode } from "react";
import Notice from "@/components/portal/ui/Notice";
import LiveStatus from "@/components/portal/ui/LiveStatus";
import Submit from "@/components/portal/ui/Submit";
import { buttonClass, EmptyState, PageHeader, Tabs } from "@/components/portal/ui/parts";
import { dayWords, plural, Spark } from "@/components/portal/visibility/parts";
import type { HealthScreen, HealthTab } from "@/hosted/health.ts";
import { auditNowAction } from "@/lib/server/health-actions";
import Crawling from "./Crawling";
import styles from "./health.module.css";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   What every Site health screen shares: the readiness
   score with its line over past audits, the last and next crawl, Check
   again (once a day; the audit is free), a crawl under way, live, and
   the four tabs.
   --------------------------------------------------------------- */

const TAB_PLACE: Record<HealthTab, string> = { fixes: "", crawlers: "/crawlers", llms: "/llms", changes: "/changes" };
const TAB_LABEL: Record<HealthTab, string> = { fixes: "Fixes", crawlers: "AI crawlers", llms: "llms.txt", changes: "What changed" };

export default function HealthFrame({
  data,
  base,
  tab,
  notice,
  preview = false,
  children,
}: {
  data: HealthScreen;
  base: string;
  tab: HealthTab;
  notice?: string | string[];
  preview?: boolean;
  children: ReactNode;
}) {
  const { latest, check, org } = data;
  const here = `${base}/health${TAB_PLACE[tab]}`;
  const busy = org.busy;
  const crawlingNow = Boolean(busy?.startsWith("audit"));

  const meta = latest ? (
    <span>
      Last crawl {dayWords(latest.day)}, {plural(latest.pagesAudited, "page")}
      {data.nextCrawl ? ` · next crawl ${dayWords(data.nextCrawl)}` : data.audits ? "" : ` · ${planWords().your.toLowerCase()} doesn't include the weekly audit`}
    </span>
  ) : data.audits ? (
    <span>{data.site ? data.site.replace(/^https?:\/\//, "").replace(/\/$/, "") : "No website set yet"}</span>
  ) : (
    <span>{planWords().your} doesn&apos;t include the weekly audit</span>
  );

  const action =
    check && !preview ? (
      <div className={styles.checkAgain}>
        {check.can ? (
          <form action={auditNowAction}>
            <input type="hidden" name="slug" value={org.slug} />
            <input type="hidden" name="return" value={here} />
            <Submit variant="secondary" pending="Starting…">
              Check again
            </Submit>
          </form>
        ) : (
          <button type="button" className={buttonClass("secondary")} disabled aria-describedby="check-why">
            Check again
          </button>
        )}
        {!check.can && check.why && (
          <span id="check-why" className={styles.checkWhy}>
            {check.why}
          </span>
        )}
      </div>
    ) : null;

  return (
    <div className={styles.screen}>
      <PageHeader
        eyebrow="Site health"
        title={
          latest ? (
            <span className={styles.score}>
              <span>
                Readiness {latest.score}
                <span className={styles.outOf}>/100</span>
              </span>
              <span className={styles.scoreLine}>
                <Spark values={data.history.map((item) => item.score)} label={`Readiness at each audit: ${data.history.map((item) => item.score).join(", ")}`} width={96} height={28} />
              </span>
            </span>
          ) : (
            "Can AI read your site?"
          )
        }
        meta={meta}
        actions={action}
      />
      {!preview && (crawlingNow || data.crawling || check) && <Crawling slug={org.slug} busy={busy} pages={data.crawling?.pages ?? null} live={data.crawling?.live ?? false} />}
      {!preview && busy && !crawlingNow && <LiveStatus slug={org.slug} busy={busy} />}
      <Tabs
        label="Site health"
        items={(Object.keys(TAB_PLACE) as HealthTab[]).map((key) => ({
          href: `${base}/health${TAB_PLACE[key]}`,
          label: TAB_LABEL[key],
          count: key === "fixes" ? data.counts?.todo || undefined : key === "crawlers" ? data.counts?.blocked || undefined : undefined,
          current: key === tab,
        }))}
      />
      <Notice text={notice} />
      {latest || tab === "llms" ? (
        children
      ) : (
        <EmptyState title={data.audits ? "No audit yet" : `The site audit isn't ${planWords().on}`}>
          {data.audits
            ? "The audit reads your site as search engines and AI crawlers do: what they may read, every page's basics and its structured data. Then it lists what to fix, most at stake first, with the exact change for each. It runs each week; the first one appears here."
            : `The weekly audit, a fix a day and llms.txt come with the self-serve plans. Your ${instance.name} team looks after your site's health with you.`}
        </EmptyState>
      )}
    </div>
  );
}
