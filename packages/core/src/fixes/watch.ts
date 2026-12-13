import fs from "node:fs";
import path from "node:path";
import { AUDIT_DIR } from "../audit/audit.ts";
import { matchKey } from "../audit/order.ts";
import type { SearchAudit } from "../audit/search.ts";
import { loadFixes } from "./fixes.ts";

/**
 * The watch on fixes marked done: the search data for the pages a fix
 * touched, in the 28 days before it was made and the 28 days after it
 * landed, from the audits on file (each keeps its own 28 days of Search
 * Console numbers). What moved is reported, never what the fix caused:
 * search traffic also moves with the season, Google's updates and
 * everything else on the site.
 */

export const WATCH_DAYS = 28;
/** An audit's 28 days end three days before it runs, so the 28 days after a fix are on file 30 days after it. */
const READY_AFTER = 30;

export type FixWindow = { start: string; end: string; clicks: number; impressions: number };
export type FixWatch = {
  id: string;
  title: string;
  /** What is counted: the fix's page, its template's pages, or the whole site. */
  scope: "page" | "template" | "site";
  where: string;
  doneAt: string;
  before: FixWindow | null;
  after: FixWindow | null;
  state: "watching" | "done" | "no search data";
  /** The first day an audit has the 28 days after the fix. */
  readyOn: string;
  change: { clicks: number; impressions: number; clear: boolean } | null;
};

const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The audits on file that hold search data, oldest first. */
function searchAudits(workspace: string) {
  const dir = path.join(workspace, AUDIT_DIR);
  const names = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort();
  return names.flatMap((name) => {
    try {
      const search = (JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as { search?: SearchAudit | null }).search;
      return search?.pages?.length ? [{ day: name.slice(0, 10), search }] : [];
    } catch {
      return [];
    }
  });
}

/** A change counts as clear when it's bigger than chance would make it for those counts (about two standard deviations), and at least 5. */
export const clearChange = (before: number, after: number) => Math.abs(after - before) >= 5 && Math.abs(after - before) > 2 * Math.sqrt(before + after);

export function fixWatches(workspace: string): FixWatch[] {
  const audits = searchAudits(workspace);
  const out: FixWatch[] = [];
  for (const record of loadFixes(workspace).fixes) {
    if (record.status !== "done" || !record.doneAt) continue;
    const template = record.id.match(/:template:(\/[^*]*)\*$/)?.[1] ?? null;
    const scope: FixWatch["scope"] = record.url ? "page" : template ? "template" : "site";
    const counted = (url: string) => {
      if (scope === "site") return true;
      if (scope === "page") return matchKey(url) === matchKey(record.url!);
      try {
        return new URL(url).pathname.startsWith(template!);
      } catch {
        return false;
      }
    };
    const window = (search: SearchAudit): FixWindow => {
      const pages = search.pages.filter((page) => counted(page.url));
      return { start: search.current.start, end: search.current.end, clicks: pages.reduce((sum, page) => sum + page.clicks, 0), impressions: pages.reduce((sum, page) => sum + page.impressions, 0) };
    };
    // Before: the numbers the audit had when the fix was chosen (they end before it was sent). After: the first 28 days wholly after it landed.
    const changed = record.sentAt ?? record.foundAt ?? record.doneAt;
    const beforeAudit = audits.filter((audit) => audit.day <= changed).at(-1) ?? null;
    const afterAudit = audits.find((audit) => audit.search.current.start >= record.doneAt!) ?? null;
    const before = beforeAudit ? window(beforeAudit.search) : null;
    const after = afterAudit ? window(afterAudit.search) : null;
    out.push({
      id: record.id,
      title: record.title,
      scope,
      where: record.url ?? (template ? `${template}*` : "the whole site"),
      doneAt: record.doneAt,
      before,
      after,
      state: !before ? "no search data" : after ? "done" : "watching",
      readyOn: addDays(record.doneAt, READY_AFTER),
      change: before && after ? { clicks: after.clicks - before.clicks, impressions: after.impressions - before.impressions, clear: clearChange(before.clicks, after.clicks) } : null,
    });
  }
  return out;
}

const number = (value: number) => value.toLocaleString("en-US");
const percent = (before: number, after: number) => (before ? ` (${after >= before ? "+" : "−"}${Math.round((Math.abs(after - before) / before) * 100)}%)` : "");

/** One line for a watched fix, in words, with its numbers. */
export function watchLine(watch: FixWatch) {
  const head = `${watch.title.replace(/\.$/, "")} (${watch.where}), done by ${watch.doneAt}`;
  if (watch.state === "no search data") return `${head}: no search data from before it was made, so nothing to compare.`;
  if (watch.state === "watching" || !watch.after || !watch.before) return `${head}: watching; the 28 days after it are in the search data from ${watch.readyOn} (an audit on or after that day reads them).`;
  const { before, after } = watch;
  const verdict = watch.change!.clear ? (after.clicks > before.clicks ? "more visits, beyond chance" : "fewer visits, beyond chance") : "no clear change in visits";
  return `${head}: visits from Google ${number(before.clicks)} → ${number(after.clicks)}${percent(before.clicks, after.clicks)}, shown ${number(before.impressions)} → ${number(after.impressions)} times${percent(before.impressions, after.impressions)} (${before.start} to ${before.end}, then ${after.start} to ${after.end}): ${verdict}.`;
}
