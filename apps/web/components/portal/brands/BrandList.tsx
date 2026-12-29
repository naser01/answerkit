import { sellsPlans } from "@/hosted/selling.ts";
import Link from "next/link";
import { buttonClass, EmptyState, PageHeader, Pill, type Tone } from "@/components/portal/ui/parts";
import type { OrgListItem } from "@/hosted/portal-data.ts";
import styles from "./brands.module.css";
import { filterBrands, filtersFor, KINDS, STATES, type BrandQuery } from "@/hosted/brand-list.ts";
import { instance } from "@/instance.config";

export type { BrandQuery } from "@/hosted/brand-list.ts";

/* ---------------------------------------------------------------
   The brand list (/portal): for staff, a table of every
   brand they can read (its kind, plan, state, the lead figure and its
   change, drafts waiting, the last run and alerts), with search and
   filters in the address (?q=, ?kind=, ?state=) so they work without
   JavaScript and can be sent on. Someone with several brands of their
   own gets the same table with what's theirs to see. On a phone each
   row becomes a card with its labels.
   --------------------------------------------------------------- */

const KIND_LABEL: Record<string, string> = { client: "Client", prospect: "Free check", agency: "Agency" };
const PLAN_LABEL: Record<string, string> = { trial: "Trial", starter: "Starter", growth: "Growth", pro: "Pro", managed: "Managed", free_check: "Free check" };

const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

function stateOf(org: OrgListItem): { tone: Tone; text: string } {
  if (org.paused) return { tone: "amber", text: "Paused" };
  if (org.plan === "trial" && !org.setupDone) return { tone: "blue", text: "Setting up" };
  if (org.plan === "trial") return { tone: "lime", text: "On a trial" };
  if (org.kind === "prospect") return { tone: "neutral", text: "Free check" };
  return { tone: "green", text: "Active" };
}

function Change({ moved }: { moved: OrgListItem["moved"] }) {
  if (!moved) return <span className={styles.muted}>–</span>;
  const points = Math.round(moved.change);
  const tone = !moved.clear ? styles.flat : points > 0 ? styles.up : styles.down;
  return (
    <span className={tone} title={moved.clear ? "More than the usual variation" : `Within the usual variation (±${Math.round(moved.margin)} points)`}>
      {points > 0 ? "▲ " : points < 0 ? "▼ " : ""}
      {Math.abs(points)} pts
    </span>
  );
}

export default function BrandList({ orgs, staff, query, base = "/portal" }: { orgs: OrgListItem[]; staff: boolean; query: BrandQuery; base?: string }) {
  const shown = filterBrands(orgs, query);
  const { kinds, states } = filtersFor(orgs, instance.signUps, query);
  const filtered = Boolean(query.q || query.kind in KINDS || query.state in STATES);
  const searchable = staff || orgs.length > 6;
  return (
    <>
      <PageHeader eyebrow={staff ? "Agency view" : "Your brands"} title="Brands" meta={filtered ? `${shown.length} of ${orgs.length}` : `${orgs.length} brand${orgs.length === 1 ? "" : "s"}`} />
      {searchable && (
        <form method="get" action={base} className={styles.filters} role="search">
          <label className={styles.search}>
            <span className={styles.label}>Search</span>
            <input type="search" name="q" defaultValue={query.q} placeholder="A brand, its address…" maxLength={80} />
          </label>
          {staff && (
            <label>
              <span className={styles.label}>Kind</span>
              <select name="kind" defaultValue={query.kind in KINDS ? query.kind : ""}>
                <option value="">Every kind</option>
                {kinds.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            <span className={styles.label}>State</span>
            <select name="state" defaultValue={query.state in STATES ? query.state : ""}>
              <option value="">Any state</option>
              {states.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <div className={styles.filterActions}>
            <button type="submit" className={buttonClass("secondary", "sm")}>
              Show
            </button>
            {filtered && (
              <Link href={base} className={buttonClass("quiet", "sm")}>
                Clear
              </Link>
            )}
          </div>
        </form>
      )}
      {shown.length ? (
        <div className={styles.wrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Brand</th>
                {staff && <th scope="col">{sellsPlans() ? "Plan" : "Limits"}</th>}
                <th scope="col">State</th>
                <th scope="col" className={styles.n}>Named in</th>
                <th scope="col" className={styles.n}>Change</th>
                <th scope="col" className={styles.n}>Drafts waiting</th>
                <th scope="col">{staff ? "Last run" : "Last check"}</th>
                <th scope="col" className={styles.n}>Alerts</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((org) => {
                const state = stateOf(org);
                const last = staff ? org.lastRunAt : org.lastCheckAt;
                return (
                  <tr key={org.id}>
                    <th scope="row" className={styles.brand}>
                      <Link href={`${base}/${org.slug}`}>{org.name}</Link>
                      <span className={styles.sub}>
                        {staff ? `${KIND_LABEL[org.kind] ?? org.kind} · ` : ""}
                        {org.website?.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") ?? org.slug}
                      </span>
                    </th>
                    {staff && <td data-label={sellsPlans() ? "Plan" : "Limits"}>{org.plan ? (PLAN_LABEL[org.plan] ?? org.plan) : "–"}</td>}
                    <td data-label="State">
                      <Pill tone={state.tone}>{state.text}</Pill>
                    </td>
                    <td data-label="Named in" className={styles.n}>
                      {org.value ?? <span className={styles.muted}>–</span>}
                      {org.days && org.value ? <span className={styles.sub}>{org.days} days</span> : null}
                    </td>
                    <td data-label="Change" className={styles.n}>
                      <Change moved={org.moved} />
                    </td>
                    <td data-label="Drafts waiting" className={styles.n}>
                      {org.waiting ? (
                        <Link href={`${base}/${org.slug}/content?tab=review`} className={styles.waiting}>
                          {org.waiting}
                        </Link>
                      ) : (
                        <span className={styles.muted}>0</span>
                      )}
                    </td>
                    <td data-label={staff ? "Last run" : "Last check"}>{last ? when.format(last) : <span className={styles.muted}>Never</span>}</td>
                    <td data-label="Alerts" className={styles.n}>
                      {org.alerts ? <Pill tone="amber">{org.alerts}</Pill> : <span className={styles.muted}>0</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState title="No brand matches" action={<Link href={base} className={buttonClass("secondary", "sm")}>Show every brand</Link>}>
          Nothing here matches {query.q ? `“${query.q}”` : "these filters"}.
        </EmptyState>
      )}
    </>
  );
}
