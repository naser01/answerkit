/* ---------------------------------------------------------------
   How big a change must be to be more than the usual variation.

   Answers to one question move together: an assistant that names you at
   nine tends to name you at noon, and often for days. A margin that takes
   every answer as independent is too narrow, the more so the more often a
   question is asked. So the margin is worked out across questions: how
   differently each one moved says how far the whole could move by chance.

   - Three questions or more: from the spread of the questions' own
     changes, with Student's t for how few they are.
   - One or two: from the spread between the quarters of each period, as
     there are too few questions to tell.
   - Either way it is never narrower than the plain margin for two samples
     that size (rateChange), which is all there is with a check or two.
   --------------------------------------------------------------- */

/** What one answer adds to a rate or an average: `x` over `w`. `block` is the quarter of its period. */
export type Unit = { q: string; block: number; x: number; w: number };

export const MIN_QUESTIONS = 3;
export const BLOCKS = 4;
/** Fewer quarters than this to go by, and their spread says nothing: the plain margin stands. */
const MIN_FREEDOM = 3;

const T95 = [0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086];
/** Student's t, two-sided, 95%. */
export const t95 = (freedom: number) => (freedom < 1 ? Infinity : freedom < T95.length ? T95[freedom] : 1.96 + 2.46 / freedom);

const sums = (units: Unit[]) => units.reduce((sum, unit) => ({ x: sum.x + unit.x, w: sum.w + unit.w }), { x: 0, w: 0 });

function grouped<K>(units: Unit[], key: (unit: Unit) => K) {
  const map = new Map<K, Unit[]>();
  for (const unit of units) map.set(key(unit), [...(map.get(key(unit)) ?? []), unit]);
  return map;
}

/** The margin (about 95%) on the change in a rate or average between two sets of answers, or null when they can't say. */
export function spreadMargin(now: Unit[], before: Unit[]): number | null {
  const sides = [now, before].map((units) => ({ units, total: sums(units), byQuestion: grouped(units, (unit) => unit.q) }));
  if (sides.some((side) => side.total.w <= 0)) return null;
  const questions = new Set([...now, ...before].filter((unit) => unit.w > 0).map((unit) => unit.q));
  if (questions.size >= MIN_QUESTIONS) {
    // What each question adds to the change, beyond what the whole did.
    const pull = (side: (typeof sides)[number], q: string) => {
      const own = sums(side.byQuestion.get(q) ?? []);
      return (own.x - (side.total.x / side.total.w) * own.w) / side.total.w;
    };
    const squares = [...questions].reduce((sum, q) => sum + (pull(sides[0], q) - pull(sides[1], q)) ** 2, 0);
    return t95(questions.size - 1) * Math.sqrt((questions.size / (questions.size - 1)) * squares);
  }
  let variance = 0;
  let freedom = 0;
  for (const side of sides) {
    for (const units of side.byQuestion.values()) {
      const own = sums(units);
      const blocks = [...grouped(units, (unit) => unit.block).values()];
      if (blocks.length < 2 || own.w <= 0) continue;
      const squares = blocks.reduce((sum, block) => {
        const part = sums(block);
        return sum + ((part.x - (own.x / own.w) * part.w) / side.total.w) ** 2;
      }, 0);
      variance += (blocks.length / (blocks.length - 1)) * squares;
      freedom += blocks.length - 1;
    }
  }
  return freedom >= MIN_FREEDOM ? t95(freedom) * Math.sqrt(variance) : null;
}

/** A change with its plain margin, widened to what the questions (or the weeks) say. `scale` puts x/w in the change's unit (100 for points). */
export function widen<T extends { change: number; margin: number; clear: boolean }>(move: T, now: Unit[], before: Unit[], scale: number): T {
  const spread = spreadMargin(now, before);
  if (spread === null || spread * scale <= move.margin) return move;
  return { ...move, margin: spread * scale, clear: move.clear && Math.abs(move.change) > spread * scale };
}
