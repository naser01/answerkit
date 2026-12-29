import Link from "next/link";
import type { ReactNode } from "react";
import Notice from "@/components/portal/ui/Notice";
import Menu from "@/components/portal/ui/Menu";
import Submit from "@/components/portal/ui/Submit";
import { Banner, EmptyState, menuItemClass, PageHeader, Tabs } from "@/components/portal/ui/parts";
import type { VisibilityScreen } from "@/hosted/visibility.ts";
import { createShareAction, withdrawShareAction } from "@/lib/server/report-actions";
import { filterParams, filtersOf, visibilityHref, type Place } from "./address";
import FilterBar from "./FilterBar";
import { dayWords, MODE_TABS, modeWords, periodWords, SidePanel } from "./parts";
import styles from "./visibility.module.css";

/* ---------------------------------------------------------------
   What every Visibility screen shares: the header with
   its menu (share, the CSV files, the printable report, how it's
   measured), the five tabs, and the filters, sticky, in the address.
   --------------------------------------------------------------- */

export type VisibilityTab = "summary" | "questions" | "competitors" | "sources" | "accuracy";

const TAB_PLACE: Record<VisibilityTab, Place> = { summary: "", questions: "/questions", competitors: "/competitors", sources: "/sources", accuracy: "/accuracy" };
const TAB_LABEL: Record<VisibilityTab, string> = { summary: "Summary", questions: "Questions", competitors: "Competitors", sources: "Sources", accuracy: "Accuracy" };
const timeFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

const IGNORED_WORDS: Record<VisibilityScreen["ignored"][number], string> = {
  check: "That check isn't one of this brand's, so the latest is shown.",
  days: "That period isn't on this plan, so the usual one is shown.",
  assistant: "That assistant wasn't asked in this check, so every assistant is shown.",
  topic: "There's no such topic in your questions, so every topic is shown.",
  mode: "Nothing was asked that way in this period, so the usual way of asking is shown.",
  country: "No question was asked from that country in this period, so every country is shown.",
  language: "No question was asked in that language in this period, so every language is shown.",
};

/** The checks as the filter names them: their day, with the time when two share one. */
function checkLabels(checks: VisibilityScreen["checks"]) {
  const days = checks.map((check) => dayWords(check.at));
  return checks.slice(0, 52).map((check, index) => ({
    id: check.id,
    label: days.indexOf(days[index]) !== days.lastIndexOf(days[index]) ? `${days[index]}, ${timeFormat.format(new Date(check.at))} UTC` : days[index],
  }));
}

export default function VisibilityFrame({
  data,
  base,
  tab,
  place,
  keep = {},
  panel,
  notice,
  preview = false,
  children,
}: {
  data: VisibilityScreen;
  base: string;
  tab: VisibilityTab;
  /** The address of this screen inside Visibility (a question's own, say). */
  place?: Place;
  /** Parts of the address besides the filters to keep when they change (a sort, a search). */
  keep?: Record<string, string>;
  panel: "share" | "method" | null;
  notice?: string | string[];
  preview?: boolean;
  children: ReactNode;
}) {
  const filters = filtersOf(data);
  const d = data.dashboard;
  const here = visibilityHref(base, place ?? TAB_PLACE[tab], filters, keep);
  const close = here;
  const withPanel = (name: string) => visibilityHref(base, place ?? TAB_PLACE[tab], filters, { ...keep, panel: name });
  const query = filterParams(filters).toString();
  const can = data.rights.plan && !preview;
  const counts: Partial<Record<VisibilityTab, number>> = d && data.rights.plan
    ? {
        questions: d.suggest.add.length + d.suggest.pause.length || undefined,
        competitors: d.untracked.length + d.aliases.length || undefined,
        accuracy: d.proposed?.length || undefined,
      }
    : {};
  const menu = data.menu;
  // An assistant, topic, country or language chosen can leave only one way of asking, so the switch then always names the one meant.
  const narrowed = Boolean(filters.topic || filters.country || filters.language);
  const groups = menu ? menu.modes.map((mode) => ({ label: MODE_TABS[mode], items: menu.assistants.filter((item) => item.mode === mode) })).filter((group) => group.items.length) : [];
  const chosen = [
    data.choice?.mode ? modeWords(data.choice.mode) : null,
    data.choice?.country ? `asked from ${menu?.countries.find((item) => item.key === data.choice?.country)?.name ?? data.choice.country}` : null,
    data.choice?.language ? `in ${menu?.languages.find((item) => item.key === data.choice?.language)?.name ?? data.choice.language}` : null,
  ].filter(Boolean);
  const end = d ? `${d.period.days} days to ${dayWords(d.period.end)}` : null;

  return (
    <div className={styles.screen}>
      <PageHeader
        eyebrow="Visibility"
        title={`What AI says about ${data.org.name}`}
        meta={
          d ? (
            <span>
              {end} · {d.totals.answers.toLocaleString("en")} answers from {d.totals.assistants.length} {d.totals.assistants.length === 1 ? "assistant" : "assistants"}
            </span>
          ) : null
        }
        actions={
          d ? (
            <Menu label="Share, download and print">
              {data.rights.plan && data.org.plan !== "local" && (
                <Link href={withPanel("share")} className={menuItemClass} scroll={false}>
                  Share a link…
                </Link>
              )}
              <span className={styles.menuLabel}>Download CSV</span>
              {(["answers", "brands", "questions", "sources", "searches"] as const).map((file) => (
                <a key={file} href={`${base}/visibility/csv?file=${file}${query ? `&${query}` : ""}`} className={menuItemClass} download>
                  {file[0].toUpperCase() + file.slice(1)}
                </a>
              ))}
              <span className={styles.menuLabel}>More</span>
              <a href={`${base}/visibility/print${query ? `?${query}` : ""}`} className={menuItemClass} target="_blank" rel="noopener">
                Printable report
              </a>
              <Link href={withPanel("method")} className={menuItemClass} scroll={false}>
                How this is measured
              </Link>
            </Menu>
          ) : null
        }
      />
      <Tabs
        label="Visibility"
        items={(Object.keys(TAB_PLACE) as VisibilityTab[]).map((key) => ({
          href: visibilityHref(base, TAB_PLACE[key], filters),
          label: TAB_LABEL[key],
          count: counts[key],
          current: key === tab,
        }))}
      />
      {menu && data.choice && (
        <div className={styles.filterRow}>
          {menu.modes.length > 1 && d && (
            <nav className={styles.modes} aria-label="Way of asking">
              {menu.modes.map((mode, index) => (
                <Link
                  key={mode}
                  href={visibilityHref(base, place ?? TAB_PLACE[tab], { ...filters, assistant: null, mode: index || narrowed ? mode : null }, keep)}
                  aria-current={d.mode === mode ? "true" : undefined}
                  scroll={false}
                >
                  {MODE_TABS[mode]}
                </Link>
              ))}
            </nav>
          )}
          <FilterBar
            key={Object.values(filters).join("|")}
            action={`${base}/visibility${place ?? TAB_PLACE[tab]}`}
            keep={filters.mode ? { ...keep, mode: filters.mode } : keep}
            checks={checkLabels(data.checks)}
            check={data.selected}
            latest={data.latest}
            periods={menu.periods.map((days) => ({ days, label: periodWords(days) }))}
            days={data.choice.days}
            defaultDays={menu.days}
            assistants={groups.length > 1 ? groups : [{ label: "", items: menu.assistants }]}
            assistant={data.choice.assistant}
            topics={menu.topics}
            topic={data.choice.topic}
            countries={menu.countries}
            country={data.choice.country}
            languages={menu.languages}
            language={data.choice.language}
          />
        </div>
      )}
      {data.ignored.map((part) => (
        <Banner key={part} tone="amber">
          {IGNORED_WORDS[part]}
        </Banner>
      ))}
      <Notice text={notice} />
      {d ? (
        children
      ) : (
        <EmptyState title={data.checks.length ? "This check has no counted answers yet" : "No check yet"}>
          {data.checks.length
            ? "Its figures appear here when it's done: who the assistants name, where you stand against your competitors, and what to do next."
            : "The first check asks AI assistants your buyers' questions and counts who they name. Its figures, the questions, your competitors and the pages the answers rely on appear here."}
        </EmptyState>
      )}
      {panel === "share" && data.rights.plan && data.org.plan !== "local" && d && (
        <SidePanel title="Share this report" eyebrow="Visibility" close={close}>
          <p className={styles.panelText}>
            A read-only link to the report as chosen here ({data.choice ? periodWords(data.choice.days).toLowerCase() : ""}
            {data.choice?.assistant ? `, ${menu?.assistants.find((item) => item.key === data.choice?.assistant)?.name ?? data.choice.assistant}` : ""}
            {data.choice?.topic ? `, topic: ${data.choice.topic}` : ""}
            {chosen.length ? `, ${chosen.join(", ")}` : ""}), for someone without a sign-in. It works for 30 days, or until you withdraw it, and shows nothing else of your workspace.
          </p>
          {can && (
            <form action={createShareAction}>
              <ShareFields data={data} />
              <Submit pending="Making the link…">Make a link</Submit>
            </form>
          )}
          {(data.shares ?? []).filter((share) => share.live).length > 0 && (
            <ul className={styles.shareList}>
              {(data.shares ?? [])
                .filter((share) => share.live)
                .map((share) => (
                  <li key={share.token}>
                    <span className={styles.muted}>
                      Check of {dayWords(share.checkId.slice(0, 10))} · {periodWords(share.choice.days).toLowerCase()}
                      {share.choice.topic ? ` · ${share.choice.topic}` : ""}
                      {share.choice.mode ? ` · ${MODE_TABS[share.choice.mode]}` : ""}
                      {[share.choice.country, share.choice.language].filter(Boolean).map((part) => ` · ${part}`)} · until {dayWords(share.expiresAt)}
                    </span>
                    <input className={styles.shareUrl} readOnly value={share.url} aria-label="The link" />
                    {can && (
                      <form action={withdrawShareAction}>
                        <ShareFields data={data} />
                        <input type="hidden" name="token" value={share.token} />
                        <Submit variant="quiet" size="sm" pending="Withdrawing…">
                          Withdraw
                        </Submit>
                      </form>
                    )}
                  </li>
                ))}
            </ul>
          )}
          {(data.shares ?? []).some((share) => !share.live) && (
            <p className={styles.note}>
              Ended:{" "}
              {(data.shares ?? [])
                .filter((share) => !share.live)
                .map((share) => `check of ${dayWords(share.checkId.slice(0, 10))} (${share.withdrawnAt ? `withdrawn ${dayWords(share.withdrawnAt)}` : `ran out ${dayWords(share.expiresAt)}`})`)
                .join("; ")}
              .
            </p>
          )}
        </SidePanel>
      )}
      {panel === "method" && d && (
        <SidePanel title="How this is measured" eyebrow="Visibility" close={close}>
          <dl className={styles.method}>
            {d.method.measures.map((measure) => (
              <div key={measure.name}>
                <dt>{measure.name}</dt>
                <dd>{measure.text}</dd>
              </div>
            ))}
          </dl>
          <ul className={styles.methodNotes}>
            {d.method.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </SidePanel>
      )}
    </div>
  );
}

/** The report as drawn: what a share link is made for, and where the action goes back to. */
function ShareFields({ data }: { data: VisibilityScreen }) {
  return (
    <>
      <input type="hidden" name="slug" value={data.org.slug} />
      {data.selected && <input type="hidden" name="check" value={data.selected} />}
      {Object.entries(data.choice ?? {}).map(([name, value]) => (value === null ? null : <input key={name} type="hidden" name={name} value={String(value)} />))}
    </>
  );
}
