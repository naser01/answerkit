import Menu from "@/components/portal/ui/Menu";
import { menuItemClass } from "@/components/portal/ui/parts";
import { dismissPieceAction, movePieceAction, writeNextAction } from "@/lib/server/draft-actions";
import styles from "./control.module.css";

/* ---------------------------------------------------------------
   The plan's own controls, shared by the Content list,
   its calendar and a piece's page: write this next, move to a day (or
   give the day back to the plan), and skip. Plain forms: they work
   without JavaScript, inside a Menu.
   --------------------------------------------------------------- */

/** Where a form sends the person back to: the piece's page, or Content as it was (its tab, or the calendar's month). */
export type Back = { from: "piece" } | { from: "plan"; tab?: string; view?: "calendar"; month?: string };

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
      <form action={dismissPieceAction}>
        <Fields slug={slug} piece={piece} back={back} />
        <button type="submit" className={menuItemClass}>
          Skip it
        </button>
      </form>
    </Menu>
  );
}
