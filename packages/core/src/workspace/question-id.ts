import { createHash } from "node:crypto";
import type { Market } from "../providers/types.ts";

/* ---------------------------------------------------------------
   Which question a question is. Its id comes from its first wording (and
   the country it's asked from, when it has its own), so rewording it
   keeps the id and with it the history. Answers are only ever compared
   within one series: the same words, asked from the same place.
   --------------------------------------------------------------- */

/** A question's words with case and spacing aside. */
export const questionKey = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

/** A place as one key: country, region and city. Empty when none is set. */
export const placeKey = (market: Pick<Market, "country" | "region" | "city"> | null | undefined) =>
  market ? [market.country, market.region, market.city].map((part) => questionKey(part ?? "")).join("/").replace(/\/+$/, "") : "";

/** A stable id for a wording: the same text (and own country) gets the same id in every check. */
export function questionId(text: string, market?: Market | null) {
  const place = placeKey(market);
  return `q-${createHash("sha256").update(questionKey(text) + (place ? `\n${place}` : "")).digest("hex").slice(0, 8)}`;
}

export type Identified = { text: string; id?: string; was?: string[]; market?: Market | null };

/** A question's id: the one it was given when reworded, else its first wording's. */
export const questionIdOf = (question: Identified) => question.id ?? questionId(question.was?.[0] ?? question.text, question.market);

/** The series an answer belongs to: these words, asked from this place (the question's own, else the check's). */
export function seriesKey(question: Pick<Identified, "text" | "market">, checkMarket?: Market | null) {
  const place = placeKey(question.market ?? checkMarket);
  return questionKey(question.text) + (place ? ` @${place}` : "");
}
