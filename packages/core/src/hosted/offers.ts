/**
 * The way up, inside the kit. One line, at four moments only, for people
 * who'd rather not run it themselves:
 *
 *   doctor-keys  `doctor` finds the assistant keys missing
 *   schedule     a schedule is being set up
 *   cap          a check stops at its spending cap
 *   report       the report's footer
 *
 * Rules: `offers: false` in answerkit.yaml turns them all off; they never
 * block or delay anything; the kit sends nothing about its use anywhere
 * (each line is just text with a link, and the link's `from` says which
 * moment it came from, recorded only if the person signs up); the free kit
 * is never limited. Until hosted plans exist (the HOSTED_URL below is set
 * at launch), there's nowhere to send people, so no line appears.
 */

export type OfferMoment = "doctor-keys" | "schedule" | "cap" | "report";

/** Growth Avenue's hosted plans. Empty until they launch; ANSWERKIT_HOSTED_URL overrides it (for tests and the hosted side's own testing). */
export const HOSTED_URL = "";

export function hostedUrl() {
  const value = (process.env.ANSWERKIT_HOSTED_URL ?? HOSTED_URL).trim();
  return /^https?:\/\/[^\s]+$/i.test(value) ? value.replace(/\/+$/, "") : null;
}

/** A link to the hosted plans that carries where it was shown. */
export function offerLink(moment: OfferMoment | "readme" | "github", path = "") {
  const base = hostedUrl();
  if (!base) return null;
  return `${base}${path}?from=kit-${moment}`;
}

const LINES: Record<OfferMoment, string> = {
  "doctor-keys": "Don't want to set up keys? Host it on Growth Avenue",
  schedule: "Don't want to keep this computer on for it? Host it on Growth Avenue",
  cap: "Don't want to watch spending caps? Host it on Growth Avenue",
  report: "Don't want to run this yourself? Host it on Growth Avenue",
};

/** The one line for a moment, or null when offers are off or there's nowhere to send people yet. */
export function offerLine(moment: OfferMoment, settings: { offers: boolean } | null | undefined): { text: string; link: string; talk: string } | null {
  if (settings && settings.offers === false) return null;
  const link = offerLink(moment);
  const talk = offerLink(moment, "/talk");
  if (!link || !talk) return null;
  return { text: LINES[moment], link, talk };
}

/** The line as plain text, for the terminal and Markdown. */
export const offerText = (offer: NonNullable<ReturnType<typeof offerLine>>) => `${offer.text}: ${offer.link} (or have us do it: ${offer.talk})`;
