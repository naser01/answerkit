import Link from "next/link";
import type { ReactNode } from "react";
import Notice from "@/components/portal/ui/Notice";
import PaddleCheckout from "@/components/portal/PaddleCheckout";
import Submit from "@/components/portal/ui/Submit";
import { Banner, ButtonLink, Card, Note, PageHeader, Pill } from "@/components/portal/ui/parts";
import { limitLines, money } from "@/components/plans/plan-lines";
import type { BillingScreen, OfferedPlan } from "@/hosted/billing.ts";
import { addSiteAction, billingPortalAction, cancelPlanAction, changePlanAction, keepPlanAction } from "@/lib/server/billing-actions";
import { sellsPlans } from "@/hosted/selling.ts";
import { requestHandoverAction } from "@/lib/server/bridge-actions";
import styles from "./settings.module.css";
import { Meter } from "./UsageView";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   Settings → Billing (it was /billing): your plan (its
   name, price, "renews 14 January" and state); this period's work
   against the plan's numbers (articles written, questions asked, the
   last check, pages audited); the plans, the current one marked and
   Growth recommended, each listing only what it adds to the one
   before; and the actions there were (pay, switch, cancel, keep, the
   card and invoices at Paddle, ask this server to run it). For the
   brand's client admins and the owner.
   --------------------------------------------------------------- */

const longDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
const fullDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const PLAN_NAMES: Record<string, string> = { starter: "Starter", growth: "Growth", pro: "Pro", managed: "Managed", free_check: "Free check", trial: "Free trial" };

function Hidden({ slug }: { slug: string }) {
  return <input type="hidden" name="slug" value={slug} />;
}

function YourPlan({ data, slug, preview }: { data: BillingScreen; slug: string; preview: boolean }) {
  const sub = data.subscription;
  const held = sub && sub.status !== "canceled" ? sub : null;
  const offered = (key: string) => data.plans.find((plan) => plan.key === key);
  const name = (key: string | null) => (key ? (offered(key)?.name ?? PLAN_NAMES[key] ?? key) : "No plan");
  const current = held ? offered(held.plan) : null;
  let state: ReactNode;
  let tone: "green" | "amber" | "red" | "neutral" = "neutral";
  if (held) {
    if (held.status === "past_due") {
      state = "A payment didn't go through, so work is paused. Update your card and it carries on.";
      tone = "red";
    } else if (held.status === "paused") {
      state = "Paused at Paddle, so work is paused too.";
      tone = "amber";
    } else if (held.cancelAt) {
      state = `Ends on ${fullDate.format(held.cancelAt)}. Work carries on until then.`;
      tone = "amber";
    } else {
      state = held.periodEnd ? `Renews ${longDate.format(held.periodEnd)}` : "Active";
      tone = "green";
    }
  } else if (data.trial) {
    const trial = data.trial;
    state = !trial.setupDone
      ? "Starts when the welcome steps are done."
      : trial.state.over
        ? `Over: ${trial.state.why}. Everything it made stays here; choose a plan to carry on.`
        : `${trial.state.written} of ${trial.state.articles} articles written${trial.state.endsAt ? `, until ${longDate.format(trial.state.endsAt)}` : ""}. Choose a plan any time: the trial's work carries on into it.`;
    tone = trial.state.over ? "amber" : "neutral";
  } else if (data.coveredBy) {
    const { name: payer, slug: payerSlug } = data.coveredBy;
    state = (
      <>
        Paid for by {payer && payerSlug ? <Link href={`/portal/${payerSlug}/settings/billing`}>{payer}</Link> : "another site on the same plan"}, and shared with it.
      </>
    );
  } else if (sub?.status === "canceled") {
    state = "Ended. Work is paused; everything already made stays here. Choose a plan to start again.";
    tone = "amber";
  } else {
    state = data.plan === "managed" ? `Run by ${instance.name}, and invoiced separately.` : data.plan && data.plan !== "free_check" ? `Set up by ${instance.name}.` : "Choose a plan below.";
  }
  return (
    <Card id="plan" title="Your plan">
      <div className={styles.form}>
        <div className={styles.planLine}>
          <span className={styles.planName}>{held ? name(held.plan) : data.trial ? "Free trial" : name(sub?.plan ?? data.plan)}</span>
          {current && (
            <span className={styles.planPrice}>
              {money(current.priceCents, current.currency)}
              <span> a month</span>
            </span>
          )}
        </div>
        <p>
          <Pill tone={tone}>{held ? (held.status === "active" || held.status === "trialing" ? (held.cancelAt ? "Ending" : "Active") : held.status === "past_due" ? "Payment failed" : "Paused") : data.trial ? (data.trial.state.over ? "Over" : "Trial") : "—"}</Pill>{" "}
          <span className={styles.muted}>{state}</span>
        </p>
        {held && !preview && (
          <div className={styles.actions}>
            <form action={billingPortalAction}>
              <Hidden slug={slug} />
              <Submit variant="secondary" pending="Opening…">
                Card and invoices
              </Submit>
            </form>
            {held.cancelAt && (
              <form action={keepPlanAction}>
                <Hidden slug={slug} />
                <Submit pending="Keeping…">Keep my plan</Submit>
              </form>
            )}
          </div>
        )}
        {held && !held.cancelAt && !preview && (
          <details className={styles.more}>
            <summary>Cancel my plan</summary>
            <div className={styles.moreBody}>
              <p className={styles.fieldNote}>
                Your plan ends at the end of the month you&apos;ve paid for, and work stops then. Everything already made stays here, and every draft can still be downloaded. You can choose a plan again any time.
              </p>
              <form action={cancelPlanAction}>
                <Hidden slug={slug} />
                <Submit variant="danger" size="sm" pending="Cancelling…">
                  Cancel at the end of the month
                </Submit>
              </form>
            </div>
          </details>
        )}
      </div>
    </Card>
  );
}

function ThisPeriod({ data }: { data: BillingScreen }) {
  const usage = data.usage;
  if (!usage) return null;
  const checked = usage.lastCheck ? fullDate.format(new Date(usage.lastCheck)) : null;
  return (
    <Card id="usage" title="This period" action={<span className={styles.muted}>Since {fullDate.format(usage.since)}</span>}>
      <dl className={styles.usage}>
        <div>
          <dt>Articles written</dt>
          <dd>{usage.articles}</dd>
          {usage.articlesOf !== null && <span className={styles.fieldNote}>{usage.articlesOf ? `Your plan writes up to ${usage.articlesOf} ${data.trial ? "in the trial" : "a calendar month"}${data.coveredBy || data.sites ? ", across its sites" : ""}` : "Your plan doesn't write articles"}</span>}
        </div>
        <div>
          <dt>Questions tracked</dt>
          <dd>
            {usage.questions}
            {usage.questionLimit !== null && <span className={styles.muted}> of {usage.questionLimit}</span>}
          </dd>
          <Meter value={usage.questions} of={usage.questionLimit} />
        </div>
        <div>
          <dt>Last check</dt>
          <dd>{checked ?? "Not yet"}</dd>
        </div>
        <div>
          <dt>Pages audited</dt>
          <dd>
            {usage.pages ?? "Not yet"}
            {usage.pages !== null && usage.pageLimit !== null && <span className={styles.muted}> of up to {usage.pageLimit.toLocaleString("en")}</span>}
          </dd>
          {usage.pages !== null && <Meter value={usage.pages} of={usage.pageLimit} />}
        </div>
      </dl>
    </Card>
  );
}

/** The sites on the plan: those this person may open, and one more while the plan covers it. */
function Sites({ data, slug, preview }: { data: BillingScreen; slug: string; preview: boolean }) {
  const { sites } = data;
  if (!sites) return null;
  const room = sites.used < sites.covers;
  const selling = sellsPlans();
  return (
    <Card
      id="sites"
      title={selling ? "Sites on this plan" : "Sites sharing these limits"}
      action={
        <span className={styles.muted}>
          {sites.used} of {sites.covers}
        </span>
      }
    >
      <div className={styles.form}>
        <p className={styles.fieldNote}>
          Each site has its own reports, articles and team. Together they share {selling ? <>your plan&apos;s</> : "one set of"} questions, answers, articles and improvements. <Link href={`/portal/${slug}/settings/usage`}>See what&apos;s used →</Link>
        </p>
        <ul className={styles.list}>
          <li className={styles.item}>
            <div className={styles.itemMain}>
              <span className={styles.itemTitle}>{data.org.name}</span>
              <span className={styles.itemMeta}>{selling ? "Pays for the plan" : "The first site"}</span>
            </div>
          </li>
          {sites.open.map((site) => (
            <li key={site.slug} className={styles.item}>
              <div className={styles.itemMain}>
                <Link href={`/portal/${site.slug}`} className={styles.itemTitle}>
                  {site.name}
                </Link>
              </div>
            </li>
          ))}
        </ul>
        {!preview && room && (
          <form action={addSiteAction} className={styles.inline}>
            <Hidden slug={slug} />
            <label className={styles.field}>
              The brand&apos;s name
              <input name="name" required minLength={2} maxLength={80} className={styles.input} />
            </label>
            <label className={styles.field}>
              Its website
              <input name="website" required maxLength={200} className={styles.input} placeholder="example.com" autoCapitalize="none" />
            </label>
            <Submit pending="Adding…">Add the site</Submit>
          </form>
        )}
        {!room && <Note>{selling ? `Your plan covers ${sites.covers} sites. Write to us if you need more, or to take one off.` : `The limit is ${sites.covers} sites.`}</Note>}
      </div>
    </Card>
  );
}

/** Each plan's lines that the one before it doesn't have: what moving up adds. */
function differences(plans: OfferedPlan[]) {
  return plans.map((plan, index) => {
    const lines = limitLines(plan.limits);
    if (index === 0) return { plan, lines, after: null as string | null };
    const before = new Set(limitLines(plans[index - 1].limits));
    return { plan, lines: lines.filter((line) => !before.has(line)), after: plans[index - 1].name };
  });
}

function Plans({ data, slug, openTransaction, preview }: { data: BillingScreen; slug: string; openTransaction: string | null; preview: boolean }) {
  const sub = data.subscription;
  const held = sub && sub.status !== "canceled" ? sub : null;
  if (data.plan === "managed" || data.coveredBy) return null;
  return (
    <Card id="plans" title="Plans" action={<span className={styles.muted}>Monthly, through Paddle. Cancel any time.</span>}>
      <div className={styles.form}>
        {data.cantBuy && (
          <Note>
            {data.cantBuy}
            {data.cantBuy.startsWith("Finish setup") && (
              <>
                {" "}
                <Link href={`/portal/${slug}/welcome`}>Finish setup →</Link>
              </>
            )}
          </Note>
        )}
        {data.plans.length === 0 ? (
          <Note>No plans are offered right now. Write to us and we&apos;ll set you up.</Note>
        ) : (
          <div className={styles.plans}>
            {differences(data.plans).map(({ plan, lines, after }, index) => {
              const mine = held?.plan === plan.key;
              let action: ReactNode = null;
              if (mine) action = <span className={styles.muted}>Your plan</span>;
              else if (preview || data.cantBuy) action = null;
              else if (!plan.buyable) action = <span className={styles.muted}>Opening soon</span>;
              else if (held) {
                action =
                  held.status === "active" || held.status === "trialing" ? (
                    <form action={changePlanAction}>
                      <Hidden slug={slug} />
                      <input type="hidden" name="plan" value={plan.key} />
                      <Submit variant={plan.key === data.recommended ? "primary" : "secondary"} pending="Switching…">
                        Switch to {plan.name}
                      </Submit>
                    </form>
                  ) : null;
              } else if (data.checkout) {
                action = <PaddleCheckout slug={slug} plan={plan.key} label={`Choose ${plan.name}`} checkout={data.checkout} openTransaction={index === 0 ? openTransaction : null} />;
              }
              return (
                <section key={plan.key} className={`${styles.plan} ${mine ? styles.planCurrent : ""}`} aria-labelledby={`plan-${plan.key}`}>
                  <div className={styles.planHead}>
                    <span id={`plan-${plan.key}`}>{plan.name}</span>
                    {mine ? <Pill tone="dark">Current</Pill> : plan.key === data.recommended ? <Pill tone="lime">Recommended</Pill> : null}
                  </div>
                  <div className={styles.planPrice}>
                    {plan.regularPriceCents && <s className={styles.muted}>{money(plan.regularPriceCents, plan.currency)}</s>} {money(plan.priceCents, plan.currency)}
                    <span> a month</span>
                  </div>
                  {plan.summary && <p className={styles.fieldNote}>{plan.summary}</p>}
                  {after && <p className={styles.muted}>Everything in {after}, and:</p>}
                  <ul className={styles.planDiff}>
                    {lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  {action && <div>{action}</div>}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </Card>
  );
}

/** Up to Managed: the same workspace, with a strategist doing the work. Nothing changes until it's agreed. */
function Managed({ data, slug, preview }: { data: BillingScreen; slug: string; preview: boolean }) {
  if (!instance.managed || data.plan === "managed" || data.coveredBy) return null;
  return (
    <Card id="managed" title={`Have ${instance.name} run it`}>
      <div className={styles.form}>
        <p className={styles.fieldNote}>
          A strategist takes over this workspace as it is: your questions, history and drafts stay, and the writing carries on. We talk it through with you first, and any plan here ends at the close of the period you&apos;ve paid
          for. {instance.links.managed && <Link href={instance.links.managed}>About Managed</Link>}
        </p>
        {data.handoverRequestedAt ? (
          <p>You asked on {fullDate.format(data.handoverRequestedAt)}. We&apos;ll be in touch within a working day.</p>
        ) : (
          !preview && (
            <form action={requestHandoverAction}>
              <Hidden slug={slug} />
              <Submit variant="secondary" pending="Sending…">
                Ask {instance.name} to manage it
              </Submit>
            </form>
          )
        )}
      </div>
    </Card>
  );
}

export default function BillingSettingsView({ data, slug, notice, openTransaction = null, preview = false }: { data: BillingScreen; slug: string; notice?: string | string[]; openTransaction?: string | null; preview?: boolean }) {
  // A Paddle link (?_ptxn=) opens on the first plan card's checkout.
  if (!sellsPlans()) {
    return (
      <>
        <PageHeader eyebrow="Settings" title="Sites" meta={`The sites that share ${data.org.name}'s limits`} />
        <Notice text={notice} />
        <div className={styles.wide}>
          <Sites data={data} slug={slug} preview={preview} />
        </div>
      </>
    );
  }
  const opening = openTransaction && /^txn_[a-z0-9]{26}$/.test(openTransaction) ? openTransaction : null;
  return (
    <>
      <PageHeader eyebrow="Settings" title="Billing" meta={`${data.org.name}'s plan and payment`} />
      <Notice text={notice} />
      {data.paused && data.pausedBy === "billing" && <Banner tone="red">Work is paused because the plan ended or a payment didn&apos;t go through. Everything already made stays here.</Banner>}
      {data.paused && data.pausedBy === "staff" && <Banner>Work on this brand is paused by {instance.name} for now.</Banner>}
      {data.trial && !data.trial.setupDone && (
        <Banner tone="blue" action={<ButtonLink href={`/portal/${slug}/welcome`} size="sm">Getting started</ButtonLink>}>
          Your free trial starts when the welcome steps are done.
        </Banner>
      )}
      <div className={styles.wide}>
        <YourPlan data={data} slug={slug} preview={preview} />
        <ThisPeriod data={data} />
        <Sites data={data} slug={slug} preview={preview} />
        <Plans data={data} slug={slug} openTransaction={opening} preview={preview} />
        <Managed data={data} slug={slug} preview={preview} />
      </div>
    </>
  );
}
