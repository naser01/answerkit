import { PICKABLE_ASSISTANTS, type Limits } from "@/hosted/plans.ts";
import { sellsPlans } from "@/hosted/selling.ts";

/* What a plan gives, in plain words, and its price. Shared by the pricing
   page, the portal's Billing page and Admin → Plans, so all three say the
   same thing. The lines come from the plan's limits, so they always match
   what the server allows. */

const ASSISTANT_NAME = Object.fromEntries(PICKABLE_ASSISTANTS.map((surface) => [surface.key, surface.assistant]));

/** "A", "A and B", "A, B and C". */
function list(items: string[]) {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** New articles: a month's number, or the weekly pace when there's none. */
const articles = (limits: Limits) => (limits.articlesPerMonth === null ? `${limits.perWeek} new articles a week` : `Up to ${limits.articlesPerMonth} new articles a month`);

/** What a plan gives, in plain lines. */
export function limitLines(limits: Limits) {
  // The assistants by the names buyers know (ChatGPT, Perplexity ...), each once.
  const assistants = [...new Set(limits.assistants.map((key) => ASSISTANT_NAME[key] ?? key))];
  return [
    limits.checks === "off" ? null : `${limits.questions} buyer questions asked ${limits.checks} on ${list(assistants)}`,
    limits.perWeek > 0 ? `${articles(limits)}, sent to your site as drafts` : "No new articles",
    limits.fixes ? (limits.improvementsPerMonth === null ? "A page improvement every day" : `Up to ${limits.improvementsPerMonth} page improvements a month`) : null,
    limits.audit ? `A weekly audit of up to ${limits.crawlPages.toLocaleString("en-US")} pages` : null,
    limits.sites > 1 ? `Up to ${limits.sites} sites, sharing ${sellsPlans() ? "the plan" : "these limits"}` : null,
    limits.places > 1 ? `Questions asked in up to ${limits.places} countries and languages` : "Questions asked in one country and language",
    limits.competitors === null ? null : `${limits.competitors} competitors tracked${limits.sites > 1 ? " on each site" : ""}`,
    `Reports over up to ${limits.reportDays === 365 ? "a year" : `${limits.reportDays} days`}`,
  ].filter((line): line is string => Boolean(line));
}

/** A price: "$39", or "$39.50" when it has cents. */
export const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
