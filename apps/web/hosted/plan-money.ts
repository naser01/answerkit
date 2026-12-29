import type { Limits } from "./plans.ts";

/* ---------------------------------------------------------------
   What a plan costs you, for an instance that sells plans: work it out
   here and one that doesn't pay for itself can't be offered. A deployment
   replaces this file with its own; as it is, it knows of no costs.
   --------------------------------------------------------------- */

/** Why a plan can't be offered at this price, or null. Always null here: this app doesn't know your costs. */
export function cantOffer(limits: Limits, priceCents: number): string | null {
  void limits;
  void priceCents;
  return null;
}

/** A line about a plan's money under its form in Admin → Plans, or null. */
export function moneyLine(limits: Limits, priceCents: number): string | null {
  void limits;
  void priceCents;
  return null;
}
