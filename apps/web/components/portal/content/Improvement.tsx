import DraftMarkdown from "@/components/portal/DraftMarkdown";
import { Card, Note } from "@/components/portal/ui/parts";
import type { PieceScreen } from "@/hosted/drafts.ts";
import { plural } from "./shared";
import styles from "./content.module.css";

/* ---------------------------------------------------------------
   An improvement of a page the site has: the page as it is beside the
   page as it would be, what changed and why, and what was found wrong
   with it before anything was written. On a narrow screen the new page
   comes first and the old one after it.
   --------------------------------------------------------------- */

type Improvement = NonNullable<PieceScreen["improvement"]>;
type Page = { title: string; description: string; body: string; words: number };

/** A text's blocks: what blank lines separate, with a fenced code block kept whole. */
function blocksOf(body: string) {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  const end = () => {
    if (current.length) blocks.push(current.join("\n"));
    current = [];
  };
  for (const line of body.replace(/\r\n/g, "\n").split("\n")) {
    const mark = line.match(/^\s*(```|~~~)/)?.[1];
    if (mark) fence = fence === null ? mark : fence === mark ? null : fence;
    if (!line.trim() && fence === null) end();
    else current.push(line);
  }
  end();
  return blocks;
}
/** A block without what makes no difference to a reader: spacing, capitals, and the site's own name in front of its own links. */
const same = (text: string, site = "") => (site ? text.replaceAll(`](${site}/`, "](/") : text).replace(/\s+/g, " ").trim().toLowerCase();
const siteOf = (page: string) => (URL.canParse(page) ? new URL(page).origin : "");

function Side({ label, page, other, tone, site }: { label: string; page: Page; other: Page; tone: "old" | "new"; site: string }) {
  const theirs = new Set(blocksOf(other.body).map((block) => same(block, site)));
  const mark = tone === "new" ? styles.blockNew : styles.blockGone;
  const word = tone === "new" ? "New: " : "Removed or changed: ";
  return (
    <section className={`${styles.side} ${tone === "old" ? styles.sideOld : ""}`} aria-label={label}>
      <header className={styles.sideHead}>
        <span className={styles.label}>{label}</span>
        <span className={styles.muted}>{plural(page.words, "word")}</span>
      </header>
      <dl className={styles.search}>
        <dt>Title in search</dt>
        <dd className={same(page.title) === same(other.title) ? undefined : mark}>{page.title || "None"}</dd>
        <dt>Description</dt>
        <dd className={same(page.description) === same(other.description) ? undefined : mark}>{page.description || "None"}</dd>
      </dl>
      {blocksOf(page.body).map((block, index) => {
        const changed = !theirs.has(same(block, site));
        return (
          <div key={index} className={`${styles.block} ${changed ? mark : ""}`}>
            {changed && <span className="sr-only">{word}</span>}
            <DraftMarkdown source={block} />
          </div>
        );
      })}
    </section>
  );
}

export function WhatChanged({ improvement }: { improvement: Improvement }) {
  if (!improvement.changes.length && !improvement.why) return null;
  return (
    <Card title="What changed and why">
      {improvement.changes.length > 0 && (
        <ul className={styles.changeList}>
          {improvement.changes.map((change, index) => (
            <li key={index}>{change}</li>
          ))}
        </ul>
      )}
      {improvement.why && <Note>{improvement.why}</Note>}
    </Card>
  );
}

/** The old page beside the new one, with what's only in one of them marked. */
export function Compare({ data, improvement }: { data: PieceScreen; improvement: Improvement }) {
  const { draft } = data;
  const { before, kind } = improvement;
  const site = siteOf(improvement.page);
  if (!draft) return null;
  if (!before) return <Note>The page as it was isn&apos;t kept with this change.</Note>;
  return (
    <>
      <p className={styles.compareNote}>
        {kind === "title" ? "Only the title and description change. The page's text stays as it is." : kind === "summary" ? "A summary goes at the top. The rest of the page stays as it is." : "Marked green: what's new. Marked red: what it replaces."}
      </p>
      <div className={styles.compare}>
        <Side label={kind === "back" ? "The page with the change" : "The page as it was"} page={before} other={draft} tone="old" site={site} />
        <Side label={kind === "back" ? "The page put back" : "The improved page"} page={draft} other={before} tone="new" site={site} />
      </div>
    </>
  );
}

const PARTS = [
  ["missing", "The pages AI cites have, and it lacked"],
  ["outdated", "Out of date against your facts"],
  ["lacks", "What this kind of page needs, and it lacked"],
] as const;

/** What was found wrong with the page before the change was written. */
export function DiagnosisCard({ improvement }: { improvement: Improvement }) {
  const { diagnosis } = improvement;
  if (!diagnosis) return null;
  const parts = PARTS.filter(([key]) => diagnosis[key].length > 0);
  return (
    <Card title="What was wrong with the page">
      {parts.length || !diagnosis.summary ? (
        <div className={styles.diagnosis}>
          {parts.map(([key, label]) => (
            <div key={key}>
              <span className={styles.label}>{label}</span>
              <ul className={styles.blocks}>
                {diagnosis[key].map((item, index) => (
                  <li key={index}>{item.charAt(0).toUpperCase() + item.slice(1)}</li>
                ))}
              </ul>
            </div>
          ))}
          {!diagnosis.summary && <p className={styles.reason}>It didn&apos;t open with the answer.</p>}
        </div>
      ) : (
        <p className={styles.reason}>Nothing was missing from its text.</p>
      )}
    </Card>
  );
}
