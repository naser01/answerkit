import Link from "next/link";
import CopyButton from "@/components/portal/ui/CopyButton";
import { Card, EmptyState, Pill, type Tone } from "@/components/portal/ui/parts";
import { AnswerForm, dayWords, plural } from "@/components/portal/visibility/parts";
import { KIND_NAMES, type FixFilter, type FixRow, type HealthScreen } from "@/hosted/health.ts";
import { fixStatusAction, makeFixAction } from "@/lib/server/health-actions";
import styles from "./health.module.css";

/* ---------------------------------------------------------------
   Site health → Fixes: today's fix with its exact
   change; then one list in the kit's order of what is at stake, with
   filters (to do, sent, done, ignored, and rewrites, which live in
   Content). A row says how bad, the title, its pages, what's at stake
   and how it gets fixed; opened (?fix=, an address of its own), why it
   matters, the exact change with Copy, the pages, how to confirm it
   worked, and what can be done with it.
   --------------------------------------------------------------- */

const FILTER_LABEL: Record<FixFilter, string> = { todo: "To do", sent: "Sent", done: "Done", ignored: "Ignored", rewrites: "Rewrites" };
const LEVEL_TONE: Record<string, Tone> = { unfindable: "red", hidden: "amber", weakened: "blue", polish: "neutral" };

const short = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "");

/** A stable, address-safe name for a row (its id has colons, slashes and stars). */
function anchorOf(id: string) {
  let hash = 5381;
  for (let index = 0; index < id.length; index++) hash = ((hash << 5) + hash + id.charCodeAt(index)) >>> 0;
  return `fix-${hash.toString(36)}`;
}

/** Where it is: the whole site, a template's pages, or a count. */
function whereWords(row: FixRow) {
  if (row.template) return `pages under ${row.template}${row.pageCount ? ` (${plural(row.pageCount, "page")})` : ""}`;
  if (!row.pageCount) return "the whole site";
  return plural(row.pageCount, "page");
}

/** How far it has got, in a few words. */
function stateWords(row: FixRow) {
  const latest = (field: "sentAt" | "doneAt" | "confirmedAt" | "reopenedAt") =>
    row.records
      .map((record) => record[field])
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) ?? null;
  const reopened = latest("reopenedAt");
  if (row.filter === "todo" && reopened) return `Still found on ${dayWords(reopened)}`;
  if (row.filter === "sent") return row.opened ? "Pull request opened" : `Steps sent ${latest("sentAt") ? dayWords(latest("sentAt")!) : ""}`.trim();
  if (row.filter === "done") {
    const confirmed = latest("confirmedAt");
    return confirmed ? `Confirmed ${dayWords(confirmed)}` : `Marked done ${latest("doneAt") ? dayWords(latest("doneAt")!) : ""}`.trim();
  }
  if (row.filter === "ignored") return "Ignored";
  if (row.filter === "rewrites") return "In Content";
  return row.checkFirst ? "Check it first" : "";
}

/** The fix as plain text, for whoever changes the site. */
function developerText(row: FixRow, site: string | null) {
  const lines = [
    `Fix: ${row.title}`,
    `Site: ${site ?? ""}`,
    `How bad: ${row.badness}`,
    `Where: ${whereWords(row)}`,
    "",
    "Why it matters:",
    row.why,
    "",
    "The change:",
    row.fix,
  ];
  if (row.pages.length) {
    lines.push("", "Pages:");
    for (const page of row.pages) lines.push(`- ${page.url}${page.detail ? ` (${page.detail})` : ""}`);
    if (row.pageCount > row.pages.length) lines.push(`- and ${row.pageCount - row.pages.length} more`);
  }
  lines.push("", "How to confirm it worked:", row.confirm);
  return lines.join("\n");
}

export default function FixesView({ data, base, filter, open, preview = false }: { data: HealthScreen; base: string; filter: FixFilter; open: string | null; preview?: boolean }) {
  const fixes = data.fixes;
  if (!fixes) return null;
  const can = data.rights.plan && !preview;
  const shown = fixes.rows.filter((row) => row.filter === filter);
  const listHref = (key: FixFilter) => `${base}/health${key === "todo" ? "" : `?filter=${key}`}`;
  const rowHref = (row: FixRow) => `${base}/health?${new URLSearchParams({ ...(filter === "todo" ? {} : { filter }), fix: row.id }).toString()}`;
  const today = fixes.today;

  return (
    <>
      {today && (
        <Card title="Today's fix" tone="lime">
          <div className={styles.todayHead}>
            <Pill tone={LEVEL_TONE[today.level] ?? "neutral"}>{today.badness}</Pill>
            <p className={styles.todayTitle}>{today.title}</p>
          </div>
          <p className={styles.small}>
            {whereWords(today)} · {today.effort}
          </p>
          {today.opened ? (
            <p className={styles.small}>
              Sent as a pull request:{" "}
              <a href={today.opened} target="_blank" rel="noreferrer noopener" className={styles.link}>
                {short(today.opened)}
              </a>
              . Merge it when it looks right; the next audit confirms it.
            </p>
          ) : today.steps ? (
            <>
              <pre id="today-steps" className={styles.steps}>
                {today.steps}
              </pre>
              <div className={styles.buttons}>
                <CopyButton target="today-steps" label="Copy the steps" />
                <Link href={rowHref(today)} className={styles.link} scroll={false}>
                  Open it in the list
                </Link>
              </div>
            </>
          ) : null}
        </Card>
      )}

      <nav className={styles.filters} aria-label="Which fixes">
        {(Object.keys(FILTER_LABEL) as FixFilter[]).map((key) => (
          <Link key={key} href={listHref(key)} aria-current={key === filter ? "page" : undefined} scroll={false}>
            {FILTER_LABEL[key]}
            <span className={styles.filterCount}>{fixes.counts[key]}</span>
          </Link>
        ))}
      </nav>

      {filter === "todo" && fixes.explanation && shown.length > 0 && <p className={styles.small}>{fixes.explanation}</p>}
      {filter === "rewrites" && shown.length > 0 && (
        <p className={styles.small}>
          These need the page&apos;s own text rewritten, so they go to{" "}
          <Link href={`${base}/content`} className={styles.link}>
            Content
          </Link>{" "}
          as refreshes, written as drafts for you to approve.
        </p>
      )}

      {shown.length ? (
        <ol className={styles.list}>
          {shown.map((row) => {
            const opened = row.id === open;
            return (
              <li key={row.id} id={anchorOf(row.id)} className={`${styles.row} ${opened ? styles.rowOpen : ""}`}>
                <Link href={opened ? listHref(filter) : rowHref(row)} className={styles.rowHead} scroll={false} aria-expanded={opened}>
                  <span>
                    <Pill tone={LEVEL_TONE[row.level] ?? "neutral"}>{row.badness}</Pill>
                  </span>
                  <span>
                    <p className={styles.rowTitle}>{row.title}</p>
                    <p className={styles.rowMeta}>
                      {whereWords(row)}
                      {row.stake ? ` · ${row.stake}` : ""} · {row.effort}
                    </p>
                  </span>
                  <span className={styles.rowState}>{stateWords(row)}</span>
                </Link>
                {opened && <RowBody row={row} data={data} base={base} here={rowHref(row)} can={can} />}
              </li>
            );
          })}
        </ol>
      ) : (
        <EmptyState title={EMPTY[filter].title}>{EMPTY[filter].body}</EmptyState>
      )}
    </>
  );
}

const EMPTY: Record<FixFilter, { title: string; body: string }> = {
  todo: { title: "Nothing to do", body: "Search engines and AI crawlers can read everything they need. The next audit checks again." },
  sent: { title: "Nothing sent", body: "A fix a day is made from the list, as steps or a pull request; those waiting to be done show here." },
  done: { title: "None done yet", body: "A fix marked done shows here, and the next audit confirms it (or puts it back on the list)." },
  ignored: { title: "Nothing ignored", body: "A fix you ignore waits here; bring it back any time." },
  rewrites: { title: "No rewrites", body: "Fixes that need a page's text rewritten go to Content as refreshes." },
};

function RowBody({ row, data, base, here, can }: { row: FixRow; data: HealthScreen; base: string; here: string; can: boolean }) {
  const slug = data.org.slug;
  const done = row.filter === "done";
  const ignored = row.filter === "ignored";
  const changeId = `change-${anchorOf(row.id)}`;
  return (
    <div className={styles.rowBody}>
      {row.checkFirst && <p className={styles.small}>The audit isn&apos;t sure about this one: worth a look first.</p>}
      <section className={styles.part}>
        <h3>Why it matters</h3>
        <p>{row.why}</p>
      </section>
      <section className={styles.part}>
        <h3>The change</h3>
        <pre id={changeId} className={styles.steps}>
          {row.steps ?? row.fix}
        </pre>
        {row.opened && (
          <p className={styles.small}>
            Sent as a pull request:{" "}
            <a href={row.opened} target="_blank" rel="noreferrer noopener" className={styles.link}>
              {short(row.opened)}
            </a>
          </p>
        )}
      </section>
      {row.pages.length > 0 && (
        <section className={styles.part}>
          <h3>{row.template ? `Pages under ${row.template}, for example` : "Pages"}</h3>
          <ul className={styles.pages}>
            {row.pages.map((page) => (
              <li key={page.url}>
                <a href={page.url} target="_blank" rel="noreferrer noopener">
                  {short(page.url)}
                </a>
                {page.detail ? <span className={styles.muted}>: {page.detail}</span> : null}
              </li>
            ))}
            {row.pageCount > row.pages.length && <li className={styles.muted}>and {row.pageCount - row.pages.length} more</li>}
          </ul>
        </section>
      )}
      <section className={styles.part}>
        <h3>How to confirm it worked</h3>
        <p>{row.confirm}</p>
      </section>
      {done && row.watch && <Watch watch={row.watch} base={base} plan={data.rights.plan} />}
      <div className={styles.buttons}>
        {can && row.pullRequest && data.repository && (
          <AnswerForm
            action={makeFixAction}
            slug={slug}
            here={here}
            fields={{ item: row.id }}
            label={`Open a ${data.repository.request}`}
            pending={`Opening it on ${KIND_NAMES[data.repository.kind]}…`}
            variant="primary"
            className={styles.inlineForm}
          />
        )}
        {can && !done && !ignored && !row.rewrite && (
          <AnswerForm action={fixStatusAction} slug={slug} here={here} fields={{ item: row.id, decision: "done" }} label="Mark done" pending="Marking…" className={styles.inlineForm} />
        )}
        {can && !ignored && !done && (
          <AnswerForm action={fixStatusAction} slug={slug} here={here} fields={{ item: row.id, decision: "ignore" }} label="Ignore" pending="Ignoring…" variant="quiet" className={styles.inlineForm} />
        )}
        {can && (ignored || done) && (
          <AnswerForm action={fixStatusAction} slug={slug} here={here} fields={{ item: row.id, decision: "open" }} label="Bring back" pending="Bringing it back…" variant="quiet" className={styles.inlineForm} />
        )}
        <CopyButton target={changeId} label="Copy the change" variant="quiet" />
        <CopyButton text={developerText(row, data.site)} label="Copy for my developer" variant="quiet" />
      </div>
    </div>
  );
}

/** A done fix's search numbers, the 28 days before and after. */
function Watch({ watch, base, plan }: { watch: NonNullable<FixRow["watch"]>; base: string; plan: boolean }) {
  if (watch.state === "no search data") {
    return (
      <p className={styles.small}>
        With Search Console connected, this shows its pages&apos; clicks for the 28 days before and after.
        {plan && (
          <>
            {" "}
            <Link href={`${base}/settings/website#search-data`} className={styles.link}>
              Connect it
            </Link>
          </>
        )}
      </p>
    );
  }
  if (watch.state === "watching" || !watch.before || !watch.after) {
    return <p className={styles.small}>Its pages&apos; clicks for the 28 days before and after show here from {dayWords(watch.readyOn)}.</p>;
  }
  return (
    <div className={styles.watch}>
      <span>
        Clicks <strong>{watch.before.clicks.toLocaleString("en")}</strong>, then <strong>{watch.after.clicks.toLocaleString("en")}</strong>
      </span>
      <span>
        Impressions <strong>{watch.before.impressions.toLocaleString("en")}</strong>, then <strong>{watch.after.impressions.toLocaleString("en")}</strong>
      </span>
      <span className={styles.muted}>28 days before it was done, and 28 after</span>
    </div>
  );
}
