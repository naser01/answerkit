import { sellsPlans } from "@/hosted/selling.ts";
import type { PlanItem } from "@/hosted/drafts.ts";
import { Pill, type Tone } from "@/components/portal/ui/parts";
import { instance } from "@/instance.config";

/* What the Home, Content and draft screens share: how
   dates, statuses and kinds of pieces are said. */

const dayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const timeFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

/** A day (YYYY-MM-DD) as "Thu 24 Dec". */
export const day = (value: string) => dayFormat.format(new Date(`${value.slice(0, 10)}T12:00:00Z`));
/** A day as "24 Dec 2026". */
export const onDate = (value: string) => dateFormat.format(new Date(`${value.slice(0, 10)}T12:00:00Z`));
/** A sentence of the kit's with its days (2026-12-24) as people write them. */
export const readable = (text: string) => text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (value) => (Number.isNaN(Date.parse(value)) ? value : onDate(value)));
/** A moment as "23 Dec, 14:05 UTC". */
export const when = (value: Date | string) => `${timeFormat.format(new Date(value))} UTC`;
/** A week as "4 to 10 January", or "28 December to 3 January". */
export function weekWords(from: string, to: string) {
  const part = (value: string, month: boolean) => new Intl.DateTimeFormat("en-GB", { day: "numeric", ...(month ? { month: "long" as const } : {}), timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`));
  return `${part(from, from.slice(0, 7) !== to.slice(0, 7))} to ${part(to, true)}`;
}
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
export const today = () => new Date().toISOString().slice(0, 10);

/** "Today", "Yesterday", or the day. */
export function relativeDay(value: string) {
  const at = value.slice(0, 10);
  const now = today();
  if (at === now) return "Today";
  if (at === new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)) return "Yesterday";
  return day(at);
}

const STATUS: Record<PlanItem["status"], { label: string; tone: Tone }> = {
  planned: { label: "Scheduled", tone: "neutral" },
  researched: { label: "Scheduled", tone: "neutral" },
  writing: { label: "Being written", tone: "blue" },
  review: { label: "Waiting for you", tone: "lime" },
  approved: { label: "Approved", tone: "green" },
  published: { label: "Published", tone: "dark" },
  dismissed: { label: "Skipped", tone: "neutral" },
};

export function StatusPill({ status }: { status: PlanItem["status"] }) {
  const { label, tone } = STATUS[status] ?? { label: status, tone: "neutral" as Tone };
  return <Pill tone={tone}>{label}</Pill>;
}

export const KIND_WORDS: Record<PlanItem["kind"], string> = {
  new_page: "New page",
  refresh: "Changes a page you have",
  placement: "A placement to pursue",
};

/** When a piece is due, as the list shows it: its day, "Due" when past, or "Paused". */
export function dueWords(item: Pick<PlanItem, "date" | "status">, paused: boolean) {
  if (item.status !== "planned" && item.status !== "researched") return item.date ? day(item.date) : null;
  if (paused) return "Paused";
  if (!item.date) return "Not dated yet";
  return item.date < today() ? "Due" : day(item.date);
}

const PLAN_NAMES: Record<string, string> = { starter: "Starter plan", growth: "Growth plan", pro: "Pro plan", managed: `Managed by ${instance.name}`, free_check: "Free check", trial: "Free trial", local: "On this computer" };
export const planName = (plan: string | null) => {
  const name = PLAN_NAMES[plan ?? ""];
  // Which set of limits a brand has is for the people who run the server, where no plan is sold.
  return name && (sellsPlans() || !name.endsWith(" plan")) ? name : "Your workspace";
};

const WEEKDAY_NAMES: Record<string, string> = { monday: "Mondays", tuesday: "Tuesdays", wednesday: "Wednesdays", thursday: "Thursdays", friday: "Fridays", saturday: "Saturdays", sunday: "Sundays" };
const WEEK = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/** Writing days in words: "Tuesdays and Fridays"; every day, none. */
export function daysWords(days: string[]) {
  const ordered = WEEK.filter((day) => days.includes(day));
  if (ordered.length === 7) return "every day";
  const names = ordered.map((day) => WEEKDAY_NAMES[day]);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "no day");
}

/**
 * The pace of writing, in words: "One article a day", "3 articles a week,
 * on Tuesdays and Fridays". `writes`: the writing model works for the
 * brand (otherwise its this server team writes).
 */
export function paceWords(pace: { perWeek: number; days: string[]; improvementsPerWeek?: number } | null, writes = true) {
  if (!writes) return `Written by your ${instance.name} team`;
  if (!pace) return "";
  const improved = pace.improvementsPerWeek ? `, and ${plural(pace.improvementsPerWeek, "page")} improved${pace.perWeek > 0 ? "" : " a week"}` : "";
  if (pace.perWeek <= 0) return `No new articles for now${improved}`;
  if (pace.days.length === 7 && pace.perWeek === 7) return `One article a day${improved && `${improved} a week`}`;
  return `${plural(pace.perWeek, "article")}${improved} a week${pace.days.length && pace.days.length < 7 ? `, on ${daysWords(pace.days)}` : ""}`;
}

/** A reason, in a sentence or two at most. */
export function shortReason(reason: string, max = 170) {
  const text = reason.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20))}…`;
}
