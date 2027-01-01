import Link from "next/link";
import Notice from "@/components/portal/ui/Notice";
import type { ReactNode } from "react";
import { Banner, ButtonLink, Card, EmptyState, Note, PageHeader } from "@/components/portal/ui/parts";
import LiveStatus from "@/components/portal/ui/LiveStatus";
import FirstRun from "./FirstRun";
import type { HomeScreen, PlanItem } from "@/hosted/drafts.ts";
import { KIND_WORDS, StatusPill, day, dueWords, planName, plural, relativeDay, when } from "./shared";
import styles from "./content.module.css";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   A brand's home: what needs you, what was done, and
   whether it's working, in ten seconds. The same screen for clients,
   managed clients and staff. Drawn from the summary every run and
   action saves, with no report drawn.
   --------------------------------------------------------------- */

const percent = (rate: number) => `${Math.round(rate * 100)}%`;

function Sparkline({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const width = 120;
  const height = 40;
  const x = (index: number) => (index / (points.length - 1)) * width;
  const y = (rate: number) => height - 3 - rate * (height - 6);
  const path = points.map((rate, index) => `${index ? "L" : "M"}${x(index).toFixed(1)},${y(rate).toFixed(1)}`).join(" ");
  const last = points.at(-1)!;
  return (
    <svg className={styles.spark} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`From ${percent(points[0])} to ${percent(last)} over ${points.length} checks`}>
      <path d={path} fill="none" stroke="var(--color-obsidian)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(points.length - 1)} cy={y(last)} r="3.5" fill="var(--color-signal)" stroke="var(--color-obsidian)" strokeWidth="1.2" />
    </svg>
  );
}

function Todo({ icon, lime = false, title, meta, action }: { icon: string; lime?: boolean; title: ReactNode; meta?: ReactNode; action: ReactNode }) {
  return (
    <li className={styles.row}>
      <span className={`${styles.todoIcon} ${lime ? styles.todoLime : ""}`} aria-hidden="true">
        {icon}
      </span>
      <div className={styles.rowMain}>
        <span className={styles.rowTitle}>{title}</span>
        {meta && <span className={styles.rowMeta}>{meta}</span>}
      </div>
      <div className={styles.rowEnd}>{action}</div>
    </li>
  );
}

function StateLine({ data }: { data: HomeScreen }) {
  const parts: ReactNode[] = [];
  if (data.org.website) {
    parts.push(
      <a key="site" href={data.org.website} target="_blank" rel="noreferrer noopener">
        {data.org.website.replace(/^https?:\/\//, "").replace(/\/$/, "")}
      </a>,
    );
  }
  parts.push(<span key="run">{data.lastRunAt ? `Last run ${when(data.lastRunAt)}` : data.org.plan === "local" ? (data.period ? `Last check ${day(data.period.end)}` : "No check yet") : "No run yet"}</span>);
  if (data.trial?.setupDone && !data.trial.state.over) {
    const { written, articles, endsAt } = data.trial.state;
    parts.push(<span key="trial">Free trial: {written} of {articles} articles written{endsAt ? `, until ${day(endsAt.toISOString())}` : ""}</span>);
  }
  if (data.nextArticle && !data.org.paused && data.org.writes) parts.push(<span key="next">Next article {day(data.nextArticle)}</span>);
  return <>{parts}</>;
}

function TheBanner({ data, base, live }: { data: HomeScreen; base: string; live: boolean }) {
  const { org, trial, rights } = data;
  if (org.paused && org.pausedBy === "billing") {
    return (
      <Banner tone="red" action={rights.billing ? <ButtonLink href={`${base}/settings/billing`} size="sm">Billing</ButtonLink> : undefined}>
        Work is paused: the plan ended or a payment didn&apos;t go through. Everything made so far is kept.
      </Banner>
    );
  }
  if (trial && !trial.setupDone) {
    return (
      <Banner tone="blue" action={rights.plan ? <ButtonLink href={`${base}/welcome`} size="sm">Finish setup</ButtonLink> : undefined}>
        Your free trial starts when setup is done: then we audit your site, check what AI says about you and write your first article.
      </Banner>
    );
  }
  if (trial?.state.over) {
    return (
      <Banner tone="amber" action={rights.billing ? <ButtonLink href={`${base}/settings/billing`} size="sm">Choose a plan</ButtonLink> : undefined}>
        Your free trial is over: {trial.state.why}. Everything it made stays here.
      </Banner>
    );
  }
  if (org.paused) return <Banner>Paused by {instance.name}: nothing new is written or checked until it&apos;s resumed.</Banner>;
  // The first run has its own card, with each part as it goes.
  if (org.busy && !data.firstRun) {
    return (
      <Banner tone="blue">
        {org.busy.startsWith("revise") ? "A draft is being revised now." : "Today's run is working on your site now. This page updates when it's done."}
        {live && <LiveStatus slug={org.slug} busy={org.busy} />}
      </Banner>
    );
  }
  return null;
}

function NeedsYou({ data, base }: { data: HomeScreen; base: string }) {
  const { rights, org } = data;
  const items: ReactNode[] = [];
  for (const piece of data.waiting) {
    items.push(
      <Todo
        key={piece.id}
        icon="✎"
        lime
        title={piece.title}
        meta={
          <>
            <span>{piece.format}</span>
            <span>passed the editor</span>
            {piece.openComments > 0 && <span>{plural(piece.openComments, "open comment")}</span>}
          </>
        }
        action={<ButtonLink href={`${base}/content/${piece.id}`} size="sm">Review</ButtonLink>}
      />,
    );
  }
  if (data.needsFacts && rights.plan) {
    items.push(
      <Todo
        key="facts"
        icon="!"
        title={org.plan === "local" ? `Add facts about ${org.name}, for the pages that compare you` : `Tell us about ${org.name}, so we can write the pages that compare you`}
        meta="What you sell, your prices, why customers choose you: a comparison needs at least three facts to present you."
        action={<ButtonLink href={`${base}/settings/brand#facts`} size="sm" variant="secondary">Add facts</ButtonLink>}
      />,
    );
  }
  if (data.fix) {
    items.push(
      <Todo
        key="fix"
        icon="⚙"
        title={`A fix for your site: ${data.fix.title}`}
        meta={data.fix.url ? data.fix.url.replace(/^https?:\/\/(www\.)?/, "") : "Site-wide"}
        action={<ButtonLink href={`${base}/health`} size="sm" variant="secondary">See the fix</ButtonLink>}
      />,
    );
  }
  if (!data.connected && org.writes) {
    items.push(
      <Todo
        key="site"
        icon="↗"
        title="Connect your website"
        meta="Approved drafts then go straight to it, as drafts. Until then each one downloads as a Word document."
        action={<ButtonLink href={`${base}/settings/website`} size="sm" variant="secondary">Connect</ButtonLink>}
      />,
    );
  }
  return (
    <Card title={items.length ? `Needs you (${items.length})` : "Needs you"} tone={data.waiting.length ? "lime" : undefined} action={<Link href={`${base}/content/week`}>This week →</Link>}>
      {items.length ? (
        <ul className={styles.rows}>{items}</ul>
      ) : (
        <EmptyState title="Nothing needs you right now">
          {org.writes && !org.paused && data.nextArticle ? `The next draft ${org.plan === "local" ? `is planned for ${day(data.nextArticle)}` : `arrives ${day(data.nextArticle)}. You'll get an email when it's ready`}.` : "It shows here when something does."}
        </EmptyState>
      )}
    </Card>
  );
}

function Feed({ data, base }: { data: HomeScreen; base: string }) {
  const target = (item: HomeScreen["feed"][number]) =>
    item.piece ? `${base}/content/${item.piece}` : item.to === "report" ? `${base}/visibility` : item.to === "audit" ? `${base}/health` : item.to === "site" ? `${base}/settings/website` : null;
  return (
    <Card title={data.org.plan === "local" ? "What was done" : "What we did"}>
      {data.feed.length ? (
        <ol className={styles.feed}>
          {data.feed.map((item, index) => {
            const href = target(item);
            return (
              <li key={index} className={styles.feedItem}>
                <span className={styles.feedDay}>{relativeDay(item.at)}</span>
                <span>{href ? <Link href={href}>{item.text}</Link> : item.text}</span>
              </li>
            );
          })}
        </ol>
      ) : (
        <Note>Nothing in the last week yet. Each run&apos;s work, and each draft you approve, shows here.</Note>
      )}
    </Card>
  );
}

function ComingUp({ data, base }: { data: HomeScreen; base: string }) {
  return (
    <Card title="Coming up" action={<Link href={`${base}/content`}>All content →</Link>}>
      {data.next.length ? (
        <ul className={styles.rows}>
          {data.next.map((piece: PlanItem) => (
            <li key={piece.id} className={styles.row}>
              <div className={styles.rowMain}>
                <Link href={`${base}/content/${piece.id}`} className={styles.rowTitle}>
                  {piece.title}
                </Link>
                <span className={styles.rowMeta}>
                  <span>{dueWords(piece, data.org.paused)}</span>
                  <span>{KIND_WORDS[piece.kind]}</span>
                  <span>{piece.format}</span>
                </span>
              </div>
              <div className={styles.rowEnd}>
                <StatusPill status={piece.status} />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Note>{data.period ? "No new article is planned. The plan fills from the questions AI doesn't name you for." : "The plan fills from your first check: the questions AI doesn't name you for yet."}</Note>
      )}
      <Note>
        Written so far: {data.published} published, {data.approved} approved{data.writing.length ? `, ${data.writing.length} being written` : ""}.
      </Note>
    </Card>
  );
}

function Visibility({ data, base }: { data: HomeScreen; base: string }) {
  const { period } = data;
  const moved = period?.moved;
  const points = Math.round(moved?.change ?? 0);
  return (
    <Card title="Named by AI" action={<Link href={`${base}/visibility`}>Visibility →</Link>}>
      {period ? (
        <>
          <div className={styles.figure}>
            <div>
              <div className={styles.value}>{period.value}</div>
              <p className={styles.change}>
                {period.named} of {period.answers} answers, {period.days} days to {day(period.end)}
              </p>
            </div>
            <Sparkline points={data.trend.map((point) => point.rate)} />
          </div>
          {moved && (
            <p className={styles.change}>
              {points === 0 ? (
                `Same as the ${period.days} days before.`
              ) : (
                <>
                  <span className={moved.clear ? (points > 0 ? styles.up : styles.down) : undefined}>
                    {points > 0 ? "+" : "−"}
                    {Math.abs(points)} points
                  </span>{" "}
                  on the {period.days} days before{moved.clear ? "." : ", within the usual variation."}
                </>
              )}
            </p>
          )}
          {data.rivals.length > 0 && (
            <div className={styles.rivals}>
              <span className={styles.label}>Named most instead</span>
              {data.rivals.map((rival) => (
                <span key={rival.name} className={styles.rival}>
                  {rival.name} <b>{percent(rival.rate)}</b>
                </span>
              ))}
            </div>
          )}
        </>
      ) : (
        <Note>After the first check: how often AI assistants name you when buyers ask, and who they name instead.</Note>
      )}
    </Card>
  );
}

function SiteHealth({ data, base }: { data: HomeScreen; base: string }) {
  return (
    <Card title="Site health" action={<Link href={`${base}/health`}>Details →</Link>}>
      {data.audit ? (
        <>
          <div className={styles.value}>
            {data.audit.score}
            <span>/100</span>
          </div>
          <p className={styles.change}>
            {data.audit.open ? `${plural(data.audit.open, "fix", "fixes")} to make` : "Nothing to fix"} · audited {day(data.audit.day)}
          </p>
        </>
      ) : (
        <Note>After the first audit: whether search engines and AI crawlers can read your site, and what to fix first.</Note>
      )}
    </Card>
  );
}

function GettingStarted({ data, base }: { data: HomeScreen; base: string }) {
  if (!data.org.writes || !data.rights.plan) return null;
  const items = [
    ...(data.trial ? [{ done: data.trial.setupDone, text: "Finish setup", href: `${base}/welcome` }] : []),
    { done: data.connected, text: "Connect your website", href: `${base}/settings/website` },
    { done: data.approved + data.published > 0, text: "Approve your first draft", href: `${base}/content` },
    ...(data.rights.members ? [{ done: data.members > 1, text: "Invite a teammate", href: `${base}/settings/team` }] : []),
    ...(data.trial && data.rights.billing ? [{ done: false, text: "Choose a plan", href: `${base}/settings/billing` }] : []),
  ];
  if (items.every((item) => item.done)) return null;
  return (
    <Card title="Getting started">
      <ul className={styles.checklist}>
        {items.map((item) => (
          <li key={item.text} className={styles.checkItem}>
            <span className={`${styles.checkBox} ${item.done ? styles.checkDone : ""}`} aria-hidden="true">
              {item.done ? "✓" : ""}
            </span>
            {item.done ? <span className={styles.checkDoneText}>{item.text}</span> : <Link href={item.href}>{item.text}</Link>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default function HomeView({ data, basePath, notice, live = true }: { data: HomeScreen; basePath: string; notice?: string | string[]; live?: boolean }) {
  const base = basePath;
  const portal = base.replace(/\/[^/]+$/, "");
  return (
    <>
      <PageHeader eyebrow={planName(data.org.plan)} title={data.org.name} meta={<StateLine data={data} />} />
      <Notice text={notice} />
      <TheBanner data={data} base={base} live={live} />
      <div className={styles.columns}>
        <div className={styles.stack}>
          {data.firstRun && (
            <Card title="Your first run" tone="lime">
              {live ? (
                <FirstRun slug={data.org.slug} busy={data.org.busy} audit={data.firstRun.audit} audited={data.firstRun.audited} questions={data.firstRun.questions} assistant={data.firstRun.assistant} />
              ) : (
                <Note>Reading your site, asking {data.firstRun.assistant} your {data.firstRun.questions} questions, planning, and writing your first article.</Note>
              )}
              <Note>A few minutes in all. You can leave this page: we email you when your first draft is ready.</Note>
            </Card>
          )}
          <NeedsYou data={data} base={base} />
          <Feed data={data} base={base} />
          {data.org.writes && <ComingUp data={data} base={base} />}
        </div>
        <div className={styles.stack}>
          <GettingStarted data={data} base={base} />
          <Visibility data={data} base={base} />
          <SiteHealth data={data} base={base} />
          {data.articles.length > 0 && (
            <Card title="Articles we track">
              <ul className={styles.rows}>
                {data.articles.map((article) => (
                  <li key={article.id} className={styles.row}>
                    <div className={styles.rowMain}>
                      <Link href={`${base}/results/articles/${article.id}`} className={styles.rowTitle}>
                        {article.title}
                      </Link>
                      <span className={styles.rowMeta}>{article.url.replace(/^https?:\/\/(www\.)?/, "")}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {data.staff && (
            <Card title="Staff">
              <p className={styles.change}>
                ${data.staff.monthSpendUsd.toFixed(2)} spent this month
              </p>
              <div className={styles.links}>
                <Link href={`${portal}/admin/brands/${data.org.slug}`}>Brand settings</Link>
                <Link href={`${base}/visibility`}>Visibility</Link>
              </div>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
