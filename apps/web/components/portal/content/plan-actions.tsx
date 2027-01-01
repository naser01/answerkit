import { SKIP_REASONS } from "@answerkit/core";
import Menu from "@/components/portal/ui/Menu";
import { menuItemClass } from "@/components/portal/ui/parts";
import { dismissPieceAction, leavePageAction, movePieceAction, writeNextAction } from "@/lib/server/draft-actions";
import styles from "./control.module.css";

/* ---------------------------------------------------------------
   The plan's own controls, shared by the Content list,
   its calendar and a piece's page: write this next, move to a day (or
   give the day back to the plan), and skip, with why. Plain forms: they work
   without JavaScript, inside a Menu.
   --------------------------------------------------------------- */

/** Where a form sends the person back to: the piece's page, or Content as it was (its tab, or the calendar's month). */
export type Back = { from: "piece" } | { from: "plan"; tab?: string; view?: "calendar" | "week"; month?: string };

function Fields({ slug, piece, back }: { slug: string; piece: string; back: Back }) {
  return (
    <>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="piece" value={piece} />
      <input type="hidden" name="from" value={back.from} />
      {back.from === "plan" && back.tab && <input type="hidden" name="tab" value={back.tab} />}
      {back.from === "plan" && back.view && <input type="hidden" name="view" value={back.view} />}
      {back.from === "plan" && back.month && <input type="hidden" name="month" value={back.month} />}
    </>
  );
}

const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

/** Move to…: a day from tomorrow; and, for a piece already fixed to a day, the day given back to the plan. */
export function MoveForm({ slug, piece, pinned, from, back }: { slug: string; piece: string; pinned: boolean; from?: "piece"; back?: Back }) {
  const where: Back = back ?? (from === "piece" ? { from: "piece" } : { from: "plan" });
  return (
    <>
      <form action={movePieceAction} className={styles.moveForm}>
        <Fields slug={slug} piece={piece} back={where} />
        <label>
          Move to
          <input type="date" name="date" required min={tomorrow()} aria-label="The day to write it" />
        </label>
        <button type="submit" className={menuItemClass}>
          Move it there
        </button>
      </form>
      {pinned && (
        <form action={movePieceAction}>
          <Fields slug={slug} piece={piece} back={where} />
          <input type="hidden" name="date" value="none" />
          <button type="submit" className={menuItemClass}>
            Let the plan choose its day
          </button>
        </form>
      )}
    </>
  );
}

const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** Skipping takes a reason: one press for a usual one, or the person's own words (a form of their own, so Enter sends those). */
export function SkipReasons({ slug, piece, back }: { slug: string; piece: string; back: Back }) {
  return (
    <>
      <form action={dismissPieceAction}>
        <Fields slug={slug} piece={piece} back={back} />
        {SKIP_REASONS.map((reason) => (
          <button key={reason} type="submit" name="why" value={reason} className={menuItemClass}>
            {sentence(reason)}
            {reason === "not now" && <span className={styles.menuHint}>for 8 weeks</span>}
          </button>
        ))}
      </form>
      <form action={dismissPieceAction}>
        <div className={styles.skipWords}>
          <Fields slug={slug} piece={piece} back={back} />
          <input type="text" name="words" required maxLength={200} placeholder="Another reason" aria-label="Another reason" />
          <button type="submit" className={menuItemClass}>
            Skip
          </button>
        </div>
      </form>
    </>
  );
}

/** Skip inside a longer menu: it opens the reasons in place. */
export function SkipInMenu({ slug, piece, back }: { slug: string; piece: string; back: Back }) {
  return (
    <details className={styles.skipMore}>
      <summary className={menuItemClass}>Skip it…</summary>
      <SkipReasons slug={slug} piece={piece} back={back} />
    </details>
  );
}

/** A page of the site the plan never changes, or (`allow`) may again. */
export function LeavePage({ slug, page, back, allow = false, className = menuItemClass }: { slug: string; page: string; back: "results" | "week"; allow?: boolean; className?: string }) {
  return (
    <form action={leavePageAction}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="page" value={page} />
      <input type="hidden" name="from" value={back === "results" ? "results" : "plan"} />
      <input type="hidden" name="view" value="week" />
      {allow && <input type="hidden" name="allow" value="1" />}
      <button type="submit" className={className}>
        {allow ? "Allow changes again" : "Leave this page alone"}
      </button>
    </form>
  );
}

/** A scheduled piece's menu: write this next (a new page, while work isn't paused), move to…, skip. */
export function ScheduledMenu({ slug, piece, pinned, back, next }: { slug: string; piece: string; pinned: boolean; back: Back; next: boolean }) {
  return (
    <Menu label="Plan this piece">
      {next && (
        <form action={writeNextAction}>
          <Fields slug={slug} piece={piece} back={back} />
          <button type="submit" className={menuItemClass}>
            Write this next
          </button>
        </form>
      )}
      <MoveForm slug={slug} piece={piece} pinned={pinned} back={back} />
      <SkipInMenu slug={slug} piece={piece} back={back} />
    </Menu>
  );
}
