import Notice from "@/components/portal/ui/Notice";
import SubmitButton from "@/components/admin/SubmitButton";
import { limitLines } from "@/components/plans/plan-lines";
import { Banner, Card } from "@/components/portal/ui/parts";
import type { PlanSetting, PlansAdmin } from "@/hosted/billing.ts";
import { moneyLine } from "@/hosted/plan-money.ts";
import { MAX_AUDIT_PAGES, MAX_CITED_PAGES, MIN_CRAWL_PAGES, PICKABLE_ASSISTANTS, PLANS, REPORT_PERIODS } from "@/hosted/plans.ts";
import { savePlanSettingAction } from "@/lib/server/billing-actions";
import styles from "./staff.module.css";

import { sellsPlans } from "@/hosted/selling.ts";

/* ---------------------------------------------------------------
   Admin → Limits, on a server that sells no plans: each set's limits alone.
   Admin → Plans (the owner), on one that does: each plan's name, price, whether it's
   offered, its Paddle price and its limits; who pays for what; and
   Paddle's latest notices. A hidden plan disappears from every page
   that lists plans, with no code change. Limits are checked on save and
   again before every run; the kit's caps are written from them.
   --------------------------------------------------------------- */

const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const dollars = (cents: number | null) => (cents === null ? "" : (cents / 100).toFixed(2).replace(/\.00$/, ""));

function PlanForm({ plan, preview }: { plan: PlanSetting; preview: boolean }) {
  const { limits } = plan;
  const defaults = PLANS[plan.key];
  const selling = sellsPlans();
  return (
    <Card
      id={`plan-${plan.key}`}
      title={
        <>
          {plan.name} <span className={styles.muted}>({plan.key}{selling && (plan.shown ? ", shown" : ", hidden")})</span>
        </>
      }
    >
      <ul className={styles.compact}>
        {limitLines(limits).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {plan.limitsProblem && <Banner tone="amber">The saved limits can&apos;t be used ({plan.limitsProblem}); the defaults apply until they&apos;re saved again.</Banner>}
      <form action={preview ? undefined : savePlanSettingAction} className={styles.addForm}>
        <input type="hidden" name="key" value={plan.key} />
        {selling && (<>
        <label className={styles.field}>
          Name
          <input className={styles.input} name="name" defaultValue={plan.name} required minLength={2} maxLength={40} />
        </label>
        <label className={styles.field}>
          Price a month ({plan.currency})
          <input className={styles.input} name="price" defaultValue={dollars(plan.priceCents)} required inputMode="decimal" />
        </label>
        <label className={styles.field}>
          Regular price, struck through (optional)
          <input className={styles.input} name="regular_price" defaultValue={dollars(plan.regularPriceCents)} inputMode="decimal" />
        </label>
        <label className={styles.field}>
          Paddle price id
          <input className={styles.input} name="price_id" defaultValue={plan.providerPriceId ?? ""} placeholder="pri_…" pattern="pri_[a-z0-9]{26}" />
        </label>
        <label className={styles.field}>
          Order on the page
          <input className={styles.input} name="position" type="number" min={0} max={99} defaultValue={plan.position} />
        </label>
        <label className={styles.field} style={{ alignSelf: "center" }}>
          <span>
            <input type="checkbox" name="shown" defaultChecked={plan.shown} /> Offered (shown on the plans page)
          </span>
        </label>
        <label className={styles.field} style={{ gridColumn: "1 / -1" }}>
          What it gives, in a line
          <textarea className={styles.textarea} name="summary" defaultValue={plan.summary} maxLength={300} rows={2} />
        </label>
        </>)}

        <label className={styles.field}>
          Questions checked (default {defaults.questions})
          <input className={styles.input} name="questions" type="number" min={1} max={500} defaultValue={limits.questions} />
        </label>
        <label className={styles.field}>
          Checks (default {defaults.checks})
          <select className={styles.input} name="checks" defaultValue={limits.checks}>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="off">Off</option>
          </select>
        </label>
        <label className={styles.field}>
          Answers per question (default {defaults.answersPerQuestion})
          <input className={styles.input} name="answers" type="number" min={1} max={3} defaultValue={limits.answersPerQuestion} />
        </label>
        <label className={styles.field}>
          Articles a week (default {defaults.perWeek})
          <input className={styles.input} name="per_week" type="number" min={0} max={14} defaultValue={limits.perWeek} />
        </label>
        <label className={styles.field}>
          Articles a month (default {defaults.articlesPerMonth})
          <input className={styles.input} name="articles_month" type="number" min={0} max={200} defaultValue={limits.articlesPerMonth ?? ""} />
        </label>
        <label className={styles.field}>
          Page improvements a month (default {defaults.improvementsPerMonth})
          <input className={styles.input} name="improvements_month" type="number" min={0} max={200} defaultValue={limits.improvementsPerMonth ?? ""} />
        </label>
        <label className={styles.field}>
          Of them, full rewrites (default {defaults.rewritesPerMonth})
          <input className={styles.input} name="rewrites_month" type="number" min={0} max={200} defaultValue={limits.rewritesPerMonth ?? ""} />
        </label>
        <label className={styles.field}>
          Answers a month (default {defaults.answersPerMonth?.toLocaleString("en")})
          <input className={styles.input} name="answers_month" type="number" min={1} max={200000} defaultValue={limits.answersPerMonth ?? ""} />
        </label>
        <label className={styles.field}>
          Sites (default {defaults.sites})
          <input className={styles.input} name="sites" type="number" min={1} max={10} defaultValue={limits.sites} />
        </label>
        <label className={styles.field}>
          Countries and languages (default {defaults.places})
          <input className={styles.input} name="places" type="number" min={1} max={20} defaultValue={limits.places} />
        </label>
        <label className={styles.field}>
          Competitors a site (default {defaults.competitors})
          <input className={styles.input} name="competitors" type="number" min={1} max={50} defaultValue={limits.competitors ?? ""} />
        </label>
        <label className={styles.field}>
          Pages the audit reads (default {defaults.crawlPages})
          <input className={styles.input} name="crawl_pages" type="number" min={MIN_CRAWL_PAGES} max={MAX_AUDIT_PAGES} defaultValue={limits.crawlPages} />
        </label>
        <label className={styles.field}>
          Cited pages read after a check (default {defaults.citedPages})
          <input className={styles.input} name="cited_pages" type="number" min={0} max={MAX_CITED_PAGES} defaultValue={limits.citedPages} />
        </label>
        <label className={styles.field}>
          Longest report period (default {defaults.reportDays} days)
          <select className={styles.input} name="report_days" defaultValue={String(limits.reportDays)}>
            {REPORT_PERIODS.map((days) => (
              <option key={days} value={days}>
                {days} days
              </option>
            ))}
          </select>
        </label>
        <label className={styles.field} style={{ alignSelf: "center" }}>
          <span>
            <input type="checkbox" name="fixes" defaultChecked={limits.fixes} /> A fix a day (default {defaults.fixes ? "on" : "off"})
          </span>
        </label>
        <label className={styles.field}>
          AI cap per run, $ (default {defaults.caps.perRunUsd})
          <input className={styles.input} name="cap_run" inputMode="decimal" defaultValue={limits.caps.perRunUsd} required />
        </label>
        <label className={styles.field}>
          AI cap per month, $ (default {defaults.caps.perMonthUsd})
          <input className={styles.input} name="cap_month" inputMode="decimal" defaultValue={limits.caps.perMonthUsd} required />
        </label>
        <fieldset className={styles.checks}>
          <legend>Assistants checked (default {defaults.assistants.length})</legend>
          {PICKABLE_ASSISTANTS.map((surface) => (
            <label key={surface.key}>
              <input type="checkbox" name="assistants" value={surface.key} defaultChecked={limits.assistants.includes(surface.key)} /> {surface.label}
            </label>
          ))}
        </fieldset>
        {!preview && <SubmitButton pending="Saving…">Save {plan.name}</SubmitButton>}
      </form>
      <p className={styles.muted}>
        {[moneyLine(limits, plan.priceCents), ""].filter((part) => part !== null).join(" ")}
        {plan.overrides ? `Changed from the defaults: ${Object.keys(plan.overrides).join(", ")}.` : "Limits are the defaults."} Last saved {when.format(plan.updatedAt)} UTC.
      </p>
    </Card>
  );
}

export default function PlansView({ data, notice, preview = false }: { data: PlansAdmin; notice?: string | string[]; preview?: boolean }) {
  const selling = sellsPlans();
  return (
    <>
      <Notice text={notice} />
      {!selling && (
        <Card title="How limits work">
          <p className={styles.muted}>
            Each brand has one of these three sets: how much is asked and written for it, and the most a run and a month may spend with your AI providers. Change them as you like; a change applies from the brand&apos;s next run. Give a brand another set with npm run workspaces -- plan --org &lt;brand&gt; --plan growth.
          </p>
        </Card>
      )}
      {selling && <Card title="Payments">
        <p className={styles.muted}>
          {data.configured
            ? `Paddle, ${data.environment === "production" ? "live" : "sandbox (test mode)"}.`
            : "Paddle isn't set up on this server: the plans show “Payments open soon”. See docs/self-hosting.md."}{" "}
          A price change here needs a Paddle price for the same amount (npm run billing -- setup makes one for a plan without a price id).
        </p>
      </Card>}
      {data.plans.map((plan) => (
        <PlanForm key={plan.key} plan={plan} preview={preview} />
      ))}
      {selling && (<>
      <Card title="Who pays">
        {data.subscriptions.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Brand</th>
                  <th scope="col">Plan</th>
                  <th scope="col">Paddle</th>
                  <th scope="col">Renews or ends</th>
                  <th scope="col">Work</th>
                </tr>
              </thead>
              <tbody>
                {data.subscriptions.map((row) => (
                  <tr key={row.slug}>
                    <th scope="row">{row.name}</th>
                    <td>{row.plan}</td>
                    <td>{row.status}</td>
                    <td>{row.cancelAt ? `ends ${date.format(row.cancelAt)}` : row.periodEnd ? date.format(row.periodEnd) : ""}</td>
                    <td>{row.workspace ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={styles.muted}>No one pays through Paddle yet.</p>
        )}
      </Card>
      <Card title="Latest from Paddle">
        {data.events.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">When (UTC)</th>
                  <th scope="col">Notice</th>
                  <th scope="col">Brand</th>
                  <th scope="col">What was done</th>
                </tr>
              </thead>
              <tbody>
                {data.events.map((row, index) => (
                  <tr key={index}>
                    <td>{when.format(row.at)}</td>
                    <td>{row.type}</td>
                    <td>{row.slug ?? ""}</td>
                    <td>{row.outcome}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={styles.muted}>Nothing yet.</p>
        )}
        <p className={styles.muted}>Refunds: npm run billing -- refund --org &lt;slug&gt; --reason &quot;…&quot; refunds the latest payment in full and ends the plan now.</p>
      </Card>
      </>)}
    </>
  );
}
