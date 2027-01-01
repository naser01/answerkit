import Link from "next/link";
import Notice from "@/components/portal/ui/Notice";
import { Banner, ButtonLink, Card, EmptyState, PageHeader, Pill, Tabs } from "@/components/portal/ui/parts";
import Submit from "@/components/portal/ui/Submit";
import LiveStatus from "@/components/portal/ui/LiveStatus";
import type { PlanItem, PlanScreen } from "@/hosted/drafts.ts";
import { addTopicAction, approveSeveralAction, restorePieceAction } from "@/lib/server/draft-actions";
import ContentCalendar from "./ContentCalendar";
import { ScheduledMenu } from "./plan-actions";
import { KIND_WORDS, StatusPill, dueWords, onDate, paceWords, plural, shortReason } from "./shared";
import styles from "./content.module.css";
import control from "./control.module.css";

/* ---------------------------------------------------------------
   Content: what is being written, in tabs that are
   addresses (?tab=review, scheduled …), or as a month's calendar
   (?view=calendar&month=2027-01). Each row says why the piece is in the
   plan, when it's due, and what can be done with it: review it, approve
   several at once, write one next, move it to a day, skip it. A topic of
   the client's own goes in from the Scheduled tab.
   --------------------------------------------------------------- */

export type ContentTab = "review" | "progress" | "scheduled" | "approved" | "published" | "dismissed";
export type ContentMode = { view: "list" | "calendar"; month: string | null };

const TABS: { id: ContentTab; label: string; statuses: PlanItem["status"][]; empty: string }[] = [
  { id: "review", label: "To review", statuses: ["review"], empty: "No draft is waiting for you. A new one arrives as a draft for you to read; you get an email when it does." },
  { id: "progress", label: "In progress", statuses: ["writing"], empty: "Nothing is being written right now." },
  { id: "scheduled", label: "Scheduled", statuses: ["planned", "researched"], empty: "Nothing is scheduled. The plan is made from your checks: the questions AI doesn't name you for yet. Add a topic of your own above." },
  { id: "approved", label: "Approved", statuses: ["approved"], empty: "Nothing approved yet. Approved drafts go to your site as drafts, and improvements as changes waiting on the page; nothing goes live without you." },
  { id: "published", label: "Published", statuses: ["published"], empty: "Nothing published yet. Once a page is live, its questions are asked again at two, four and eight weeks." },
  { id: "dismissed", label: "Dismissed", statuses: ["dismissed"], empty: "Nothing dismissed." },
];

/** The tab a page opens on when the address doesn't say: drafts to review first, then what's scheduled. */
export function defaultTab(data: PlanScreen): ContentTab {
  if (data.items.some((item) => item.status === "review")) return "review";
  if (data.items.some((item) => item.status === "planned" || item.status === "researched")) return "scheduled";
  if (data.items.some((item) => item.status === "writing")) return "progress";
  return "scheduled";
}

function Hidden({ slug, piece, tab }: { slug: string; piece: string; tab: string }) {
  return (
    <>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="piece" value={piece} />
      <input type="hidden" name="from" value="plan" />
      <input type="hidden" name="tab" value={tab} />
    </>
  );
}

/** "What should we write about?": a topic of the client's own, written first and kept across plan refreshes. */
function TopicForm({ slug }: { slug: string }) {
  return (
    <Card title="What should we write about?">
      <form action={addTopicAction} className={control.topic}>
        <input type="hidden" name="slug" value={slug} />
        <label className="sr-only" htmlFor="topic">
          A topic of your own
        </label>
        <input id="topic" name="topic" required minLength={3} maxLength={200} className={styles.input} placeholder="For example: how to choose a bookkeeper for an online shop" />
        <Submit pending="Adding…">Add to the plan</Submit>
      </form>
      <p className={control.fieldNote} style={{ marginTop: "0.5rem" }}>
        Your idea goes first, on the next writing day with room, and stays in the plan until you skip it.
      </p>
    </Card>
  );
}

export default function ContentView({
  data,
  basePath,
  tab,
  mode = { view: "list", month: null },
  notice,
  preview = false,
}: {
  data: PlanScreen;
  basePath: string;
  tab: ContentTab;
  mode?: ContentMode;
  notice?: string | string[];
  preview?: boolean;
}) {
  const { org, rights, items } = data;
  const canPlan = rights.plan && !preview;
  const canAddTopic = canPlan && org.writes;
  const sorted = (list: PlanItem[]) => [...list].sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || a.title.localeCompare(b.title));
  const tabs = TABS.map((item) => ({ ...item, count: items.filter((piece) => item.statuses.includes(piece.status)).length }));
  const current = tabs.find((item) => item.id === tab) ?? tabs[0];
  const list = sorted(items.filter((piece) => current.statuses.includes(piece.status)));
  const meta = [paceWords(data.pace, org.writes), data.basedOn ? `from the check of ${onDate(data.basedOn)}` : null, data.updatedAt ? `updated ${onDate(data.updatedAt)}` : null].filter(Boolean).join(" · ");
  const calendar = mode.view === "calendar";
  const ready = current.id === "review" && rights.approve && !preview ? list.filter((item) => item.ready) : [];

  return (
    <>
      <PageHeader
        title="Content"
        meta={meta}
        actions={
          <nav className={control.viewSwitch} aria-label="Show as">
            <Link href={`${basePath}/content${calendar ? "" : `?tab=${current.id}`}`} aria-current={calendar ? undefined : "page"} scroll={false}>
              List
            </Link>
            <Link href={`${basePath}/content?view=calendar${mode.month ? `&month=${mode.month}` : ""}`} aria-current={calendar ? "page" : undefined} scroll={false}>
              Calendar
            </Link>
          </nav>
        }
      />
      <Notice text={notice} />
      {org.paused && <Banner>Work is paused: nothing new is written, and the dates below wait until it resumes.</Banner>}
      {org.busy && !preview && (
        <Banner tone="blue">
          {org.busy.startsWith("revise") ? "A draft is being revised now." : "Today's run is working now. This page updates when it's done."}
          <LiveStatus slug={org.slug} busy={org.busy} />
        </Banner>
      )}
      {data.needsFacts && rights.plan && (
        <Banner tone="amber" action={<ButtonLink href={`${basePath}/settings/brand#facts`} size="sm" variant="secondary">Add facts</ButtonLink>}>
          Pages that compare {org.name} with others wait for facts about it: what you sell, your prices and why customers choose you.
        </Banner>
      )}
      {org.writes && org.preferences.perWeek === 0 && (
        <Banner action={rights.plan && org.plan !== "local" ? <ButtonLink href={`${basePath}/settings/content`} size="sm" variant="secondary">Change the pace</ButtonLink> : undefined}>
          No new articles are written for now (Settings, Content). Drafts already written stay yours to review.
        </Banner>
      )}

      {calendar ? (
        <>
          {canAddTopic && <TopicForm slug={org.slug} />}
          <ContentCalendar data={data} basePath={basePath} month={mode.month} preview={preview} />
        </>
      ) : (
        <>
          <Tabs label="Content" items={tabs.map((item) => ({ href: `${basePath}/content?tab=${item.id}`, label: item.label, count: item.count, current: item.id === current.id }))} />
          {current.id === "scheduled" && canAddTopic && <TopicForm slug={org.slug} />}

          {list.length ? (
            <Card>
              {ready.length > 1 && (
                <form id="approve-several" action={approveSeveralAction} className={control.selectBar}>
                  <input type="hidden" name="slug" value={org.slug} />
                  <span>Tick the drafts you&apos;ve read, then approve them together. Each still passes the same checks.</span>
                  <Submit size="sm" pending="Approving…">
                    Approve selected
                  </Submit>
                </form>
              )}
              <ul className={styles.rows}>
                {list.map((item) => {
                  const due = dueWords(item, org.paused);
                  const scheduled = item.status === "planned" || item.status === "researched";
                  return (
                    <li key={item.id} className={styles.row}>
                      {ready.length > 1 && (
                        <span className={control.select}>
                          {item.ready ? (
                            <input type="checkbox" name="pieces" value={item.id} form="approve-several" aria-label={`Approve ${item.title}`} />
                          ) : (
                            <input type="checkbox" disabled aria-label={`${item.title} can't be approved yet`} title="Open it to see what's in the way" />
                          )}
                        </span>
                      )}
                      <div className={styles.rowMain}>
                        <Link href={`${basePath}/content/${item.id}`} className={styles.rowTitle}>
                          {item.title}
                        </Link>
                        <span className={styles.rowMeta}>
                          {item.own && <Pill tone="lime">Your idea</Pill>}
                          {due && <span>{due}</span>}
                          {scheduled && item.pinned && <span>fixed day</span>}
                          <span>{KIND_WORDS[item.kind]}</span>
                          <span>{item.format}</span>
                          {item.openComments > 0 && <span>{plural(item.openComments, "open comment")}</span>}
                        </span>
                        <span className={styles.rowReason}>{shortReason(item.reason)}</span>
                      </div>
                      <div className={styles.rowEnd}>
                        {item.status !== "review" && <StatusPill status={item.status} />}
                        {item.status === "review" && <ButtonLink href={`${basePath}/content/${item.id}`} size="sm">Review</ButtonLink>}
                        {canPlan && scheduled && (
                          <ScheduledMenu slug={org.slug} piece={item.id} pinned={item.pinned} next={(item.kind === "new_page" || (item.kind === "refresh" && (data.pace?.improvementsPerWeek ?? 0) > 0)) && !org.paused && org.writes} back={{ from: "plan", tab: current.id }} />
                        )}
                        {canPlan && item.status === "dismissed" && (
                          <form action={restorePieceAction}>
                            <Hidden slug={org.slug} piece={item.id} tab="dismissed" />
                            <Submit variant="secondary" size="sm" pending="Bringing back…">
                              Bring back
                            </Submit>
                          </form>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          ) : (
            <EmptyState title={`Nothing ${current.label.toLowerCase() === "to review" ? "to review" : `in ${current.label}`}`}>{current.empty}</EmptyState>
          )}
        </>
      )}
    </>
  );
}
