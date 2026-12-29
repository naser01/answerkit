import { allPublished, listVersions, loadFixes, loadPlan } from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { sendLogged, siteLink, type Sender } from "./lib/email.ts";
import { noLinks } from "./drafts.ts";
import type { WorkspaceSummary } from "./reports.ts";
import { recipients } from "./tracking.ts";
import { hasWorkspace, workspaceDir } from "./workspaces.ts";
import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   Your week: on Mondays, after the daily run, one email
   to each of the brand's client admins who takes it (Settings →
   Notifications; on unless turned off): what was written, approved and
   went live in the seven days before, the lead figure and its change,
   the fixes made on the site, and what's waiting for them. Once a week
   (sendLogged, by the week's Monday), client brands only, and nothing
   at all in a week with nothing done and nothing waiting.
   --------------------------------------------------------------- */

const DAY = 86_400_000;
const WRITTEN = new Set(["writing", "review", "approved", "published"]);

type Named = { id: string; title: string };

export type Week = {
  since: Date;
  until: Date;
  written: Named[];
  approved: Named[];
  live: (Named & { url: string })[];
  fixes: string[];
  waiting: Named[];
  lead: { value: string; days: number; end: string; moved: { change: number; margin: number; clear: boolean } | null } | null;
};

export type WeeklyDigest = { sent: number; week: string; skipped: string | null };

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** The Monday (UTC) of the week a moment falls in: the digest's key, so one goes out a week whatever day it's sent. */
export function weekKey(now: Date) {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return isoDay(day);
}

/** The seven days to `until` in the workspace, read through the kit's own readers. */
export function weekIn(dir: string, until: Date, approvedIds: string[], summary: WorkspaceSummary | null): Week {
  for (const file of ["plan.json", "content", "fixes"]) noLinks(dir, file);
  const since = new Date(until.getTime() - 7 * DAY);
  const pieces = loadPlan(dir)?.pieces ?? [];
  const title = (id: string) => pieces.find((piece) => piece.id === id)?.title ?? id;
  const within = (at: string | undefined) => Boolean(at) && Date.parse(at!) >= since.getTime() && Date.parse(at!) < until.getTime();
  const sinceDay = isoDay(since);
  const untilDay = isoDay(until);
  const period = summary?.period ?? null;
  return {
    since,
    until,
    // First written in the week (a revision of an older piece isn't new writing).
    written: pieces.filter((piece) => WRITTEN.has(piece.status) && within(listVersions(dir, piece.id)[0]?.at)).map((piece) => ({ id: piece.id, title: piece.title })),
    approved: [...new Set(approvedIds)].map((id) => ({ id, title: title(id) })),
    live: allPublished(dir)
      .filter((record) => record.live && record.live.date >= sinceDay && record.live.date < untilDay)
      .map((record) => ({ id: record.piece, title: title(record.piece), url: record.live!.url })),
    fixes: loadFixes(dir).fixes.filter((fix) => fix.status === "done" && fix.doneAt && fix.doneAt >= sinceDay && fix.doneAt < untilDay).map((fix) => fix.title.replace(/\.$/, "")),
    waiting: pieces.filter((piece) => piece.status === "review").map((piece) => ({ id: piece.id, title: piece.title })),
    lead: period ? { value: period.value, days: period.days, end: period.end, moved: period.moved } : null,
  };
}

const quoted = (items: Named[], max = 3) => {
  const named = items.slice(0, max).map((item) => `“${item.title}”`);
  const more = items.length - named.length;
  return `${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
};
const longDay = (day: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

/** The week in plain sentences, for the email; null when there's nothing to say. */
export function weekParagraphs(week: Week) {
  const done = week.written.length + week.approved.length + week.live.length + week.fixes.length;
  if (!done && !week.waiting.length) return null;
  const lines: string[] = [];
  if (week.lead) {
    const moved = week.lead.moved;
    const change = !moved
      ? ""
      : moved.clear
        ? `, ${moved.change > 0 ? "up" : "down"} ${Math.abs(Math.round(moved.change))} points on the period before`
        : `, within the usual variation of the period before (${moved.change >= 0 ? "+" : "−"}${Math.abs(Math.round(moved.change))} points)`;
    lines.push(`AI assistants named you in ${week.lead.value} of their answers over the ${week.lead.days} days to ${longDay(week.lead.end)}${change}.`);
  }
  if (week.written.length) lines.push(`Written: ${quoted(week.written)}.`);
  if (week.approved.length) lines.push(`Approved: ${quoted(week.approved)}.`);
  if (week.live.length) lines.push(`Live on your site: ${quoted(week.live)}.`);
  if (week.fixes.length) lines.push(`Fixed on your site: ${week.fixes.slice(0, 3).join("; ")}${week.fixes.length > 3 ? ` and ${week.fixes.length - 3} more` : ""}.`);
  if (!done) lines.push("Nothing new was written, approved or fixed this week.");
  lines.push(
    week.waiting.length
      ? `Waiting for you: ${week.waiting.length === 1 ? `${quoted(week.waiting)} to review` : `${week.waiting.length} drafts to review`}. Nothing goes to your site until you approve it.`
      : "Nothing is waiting for you.",
  );
  return lines;
}

/**
 * The week's digest to each of the brand's client admins who takes it.
 * The daily job calls it on Mondays; sendLogged keeps it to one a week
 * a person, whichever day it runs.
 */
export async function sendWeeklyDigest(sql: Sql, organizationId: string, options: { now?: Date; send?: Sender } = {}): Promise<WeeklyDigest> {
  const now = options.now ?? new Date();
  const week = weekKey(now);
  const [org] = await withRetry(() => sql`
    select o.name, o.slug, o.kind, w.summary, w.setup_done_at
    from organizations o join workspaces w on w.organization_id = o.id
    where o.id = ${organizationId}`);
  if (!org || org.kind !== "client") return { sent: 0, week, skipped: "not a client's brand" };
  if (!org.setup_done_at) return { sent: 0, week, skipped: "setup isn't finished" };
  if (!hasWorkspace(organizationId)) return { sent: 0, week, skipped: "no workspace" };
  const people = (await recipients(sql, organizationId)).filter((person) => person.weekly);
  if (!people.length) return { sent: 0, week, skipped: "no client admin takes it" };
  const since = new Date(now.getTime() - 7 * DAY);
  const approved = await withRetry(() => sql`
    select distinct piece from workspace_events
    where organization_id = ${organizationId} and action = 'approve' and piece is not null and created_at >= ${since} and created_at < ${now}`);
  const content = weekIn(workspaceDir(organizationId), now, approved.map((row) => row.piece as string), (org.summary as WorkspaceSummary | null) ?? null);
  const paragraphs = weekParagraphs(content);
  if (!paragraphs) return { sent: 0, week, skipped: "nothing done and nothing waiting" };
  const one = content.waiting.length === 1;
  const button = content.waiting.length
    ? { label: one ? "Read the draft" : "Review your drafts", url: siteLink(one ? `/portal/${org.slug}/content/${content.waiting[0].id}` : `/portal/${org.slug}/content?tab=review`) }
    : { label: "See your results", url: siteLink(`/portal/${org.slug}/results`) };
  let sent = 0;
  for (const person of people) {
    const result = await sendLogged(
      sql,
      {
        kind: "weekly_digest",
        dedupeKey: `weekly_digest:${organizationId}:${week}:${person.email.toLowerCase()}`.slice(0, 480),
        organizationId,
        email: {
          to: person.email,
          subject: `${org.name}: your week to ${longDay(isoDay(now))}`,
          heading: `Your week at ${org.name}`,
          paragraphs,
          button,
          footer: `You get this as an admin of ${org.name} on ${instance.name}. Choose your emails in Settings → Notifications: ${siteLink(`/portal/${org.slug}/settings/notifications`)}`,
        },
      },
      options.send,
    );
    if (result.status === "sent") sent++;
  }
  return { sent, week, skipped: null };
}
