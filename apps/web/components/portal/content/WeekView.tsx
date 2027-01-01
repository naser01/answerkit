import Link from "next/link";
import LiveStatus from "@/components/portal/ui/LiveStatus";
import Menu from "@/components/portal/ui/Menu";
import Notice from "@/components/portal/ui/Notice";
import { Banner, ButtonLink, Card, EmptyState, PageHeader, Pill, type Tone } from "@/components/portal/ui/parts";
import Submit from "@/components/portal/ui/Submit";
import type { LastRow, WeekRow, WeekScreen } from "@/hosted/week.ts";
import { approveSeveralAction, swapPieceAction } from "@/lib/server/draft-actions";
import ContentSwitch from "./ContentSwitch";
import { LeavePage, SkipReasons, type Back } from "./plan-actions";
import { StatusPill, dueWords, plural, readable, weekWords } from "./shared";
import styles from "./content.module.css";
import control from "./control.module.css";

/* ---------------------------------------------------------------
   Content → This week: the week's new pages and improvements. What's
   ready is approved here, all at once or one at a time; what isn't
   written yet can be swapped for the next in line or skipped with a
   reason. Each says why it's here, its figures a click away. Below, what
   became of last week's.
   --------------------------------------------------------------- */

const BACK: Back = { from: "plan", view: "week" };

function Approve({ slug, pieces, children }: { slug: string; pieces: string[]; children: string }) {
  return (
    <form action={approveSeveralAction}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="view" value="week" />
      {pieces.map((piece) => (
        <input key={piece} type="hidden" name="pieces" value={piece} />
      ))}
      <Submit size="sm" pending="Approving…">
        {children}
      </Submit>
    </form>
  );
}

function Row({ item, data, basePath, preview }: { item: WeekRow; data: WeekScreen; basePath: string; preview: boolean }) {
  const { org, rights } = data;
  const canPlan = rights.plan && !preview;
  const scheduled = item.status === "planned" || item.status === "researched";
  const review = item.status === "review";
  return (
    <li className={styles.row}>
      <div className={styles.rowMain}>
        <Link href={`${basePath}/content/${item.id}`} className={styles.rowTitle}>
          {item.title}
        </Link>
        <span className={styles.rowMeta}>
          <span>{item.kind === "refresh" ? "Improvement" : "New page"}</span>
          {scheduled ? <span>{dueWords(item, org.paused)}</span> : !review && <StatusPill status={item.status} />}
          {item.openComments > 0 && <span>{plural(item.openComments, "open comment")}</span>}
        </span>
        <details className={styles.why}>
          <summary>{item.why || "Why it's here"}</summary>
          <p>{readable(item.reason)}</p>
          {item.evidence.length > 0 && (
            <ul>
              {item.evidence.map((line) => (
                <li key={line}>{readable(line)}</li>
              ))}
            </ul>
          )}
        </details>
        {item.blocked.length > 0 && <span className={styles.rowMeta}>Not ready to approve: {item.blocked.join("; ")}.</span>}
      </div>
      <div className={styles.rowEnd}>
        {review && rights.approve && !preview && item.ready && (
          <Approve slug={org.slug} pieces={[item.id]}>
            Approve
          </Approve>
        )}
        {review && (
          <ButtonLink href={`${basePath}/content/${item.id}`} size="sm" variant={item.ready && rights.approve && !preview ? "secondary" : "primary"}>
            {item.kind === "refresh" ? "See it" : "Read it"}
          </ButtonLink>
        )}
        {canPlan && scheduled && item.next && (
          <Menu text="Swap" label={`Swap ${item.title}`}>
            <form action={swapPieceAction}>
              <div className={control.swap}>
                <input type="hidden" name="slug" value={org.slug} />
                <input type="hidden" name="piece" value={item.id} />
                <input type="hidden" name="view" value="week" />
                <span className={control.swapLabel}>Next in line</span>
                <span>{item.next.title}</span>
                <Submit size="sm" pending="Swapping…">
                  Put it in this week instead
                </Submit>
              </div>
            </form>
          </Menu>
        )}
        {canPlan && (scheduled || review) && (
          <Menu text="Skip" label={`Skip ${item.title}`}>
            <SkipReasons slug={org.slug} piece={item.id} back={BACK} />
            {scheduled && item.kind === "refresh" && item.page && <LeavePage slug={org.slug} page={item.page} back="week" />}
          </Menu>
        )}
      </div>
    </li>
  );
}

const LAST: Record<LastRow["state"], { label: string; tone: Tone }> = {
  live: { label: "Live", tone: "green" },
  site: { label: "Waiting on your site", tone: "amber" },
  approved: { label: "Approved, not sent yet", tone: "neutral" },
  review: { label: "Waiting for you", tone: "lime" },
  unwritten: { label: "Not written yet", tone: "neutral" },
};

export default function WeekView({ data, basePath, notice, preview = false }: { data: WeekScreen; basePath: string; notice?: string | string[]; preview?: boolean }) {
  const { org, rights, items, last } = data;
  const waiting = items.filter((item) => item.status === "review");
  const rest = items.filter((item) => item.status !== "review");
  const ready = rights.approve && !preview ? waiting.filter((item) => item.ready) : [];
  return (
    <>
      <PageHeader title="This week" meta={data.from ? weekWords(data.from, data.to) : undefined} actions={<ContentSwitch basePath={basePath} current="week" />} />
      <Notice text={notice} />
      {org.paused && <Banner>Work is paused: nothing new is written until it resumes.</Banner>}
      {org.busy && !preview && (
        <Banner tone="blue">
          {org.busy.startsWith("revise") ? "A draft is being revised now." : "Today's run is working now. This page updates when it's done."}
          <LiveStatus slug={org.slug} busy={org.busy} />
        </Banner>
      )}
      <div className={styles.stack}>
        {waiting.length > 0 && (
          <Card
            title={`Waiting for you (${waiting.length})`}
            tone="lime"
            action={
              ready.length > 1 ? (
                <Approve slug={org.slug} pieces={ready.map((item) => item.id)}>
                  {`Approve all ${ready.length}`}
                </Approve>
              ) : undefined
            }
          >
            <ul className={styles.rows}>
              {waiting.map((item) => (
                <Row key={item.id} item={item} data={data} basePath={basePath} preview={preview} />
              ))}
            </ul>
          </Card>
        )}
        {rest.length > 0 && (
          <Card title={waiting.length ? "Also this week" : "On the list"}>
            <ul className={styles.rows}>
              {rest.map((item) => (
                <Row key={item.id} item={item} data={data} basePath={basePath} preview={preview} />
              ))}
            </ul>
          </Card>
        )}
        {!items.length && (
          <EmptyState title="Nothing on this week's list" action={data.planned ? <ButtonLink href={`${basePath}/content?tab=scheduled`} size="sm" variant="secondary">See what&apos;s scheduled</ButtonLink> : undefined}>
            {data.planned ? "New pages and improvements show here in the week they're due." : "The plan is made from your first check: the questions AI doesn't name you for yet."}
          </EmptyState>
        )}
        {last.items.length > 0 && (
          <Card title="Last week">
            <ul className={styles.rows}>
              {last.items.map((item) => (
                <li key={item.id} className={styles.row}>
                  <div className={styles.rowMain}>
                    <Link href={`${basePath}/content/${item.id}`} className={styles.rowTitle}>
                      {item.title}
                    </Link>
                    <span className={styles.rowMeta}>
                      <span>{item.kind === "refresh" ? "Improvement" : "New page"}</span>
                      {item.url && (
                        <a href={item.url} target="_blank" rel="noreferrer noopener" className={styles.rowUrl}>
                          {item.url.replace(/^https?:\/\/(www\.)?/, "")}
                        </a>
                      )}
                    </span>
                  </div>
                  <div className={styles.rowEnd}>
                    <Pill tone={LAST[item.state].tone}>{LAST[item.state].label}</Pill>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </>
  );
}
