import { loadTopics } from "./topics.ts";
import { BRAND } from "../brand.ts";
import { FileCheckStore } from "../tracking/file-store.ts";
import { stillWaiting } from "../tracking/store.ts";
import { buildReport, countedRows, type Report } from "../tracking/report.ts";
import type { Settings } from "../workspace/formats.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { latestAudit } from "../audit/audit.ts";
import { loadView } from "../tracking/view.ts";
import { auditRefreshes, changedFacts, gapsFromReport, placementsFromGaps, searchesForPlan, searchOpportunities, withPlacements } from "./gaps.ts";
import { loadPlan, rank, refreshPlan, savePlan, schedule, WEEKDAYS, type Pace, type Piece, type Plan, type PieceStatus } from "./plan.ts";
import { sitePages, type OwnPage } from "./research.ts";
import { livePieces } from "../writing/pieces.ts";
import { searchPeriods } from "./gaps.ts";
import { answersLine, CHANGE_WORDS, readResults, storedSearch } from "./results.ts";
import { loadTracking } from "../tracking/decisions.ts";

/**
 * `answerkit plan`: the content plan from everything the workspace knows:
 * the latest check's gaps (questions where AI doesn't name you, sites it
 * relies on, and the cited pages, as read, that name competitors and not
 * you), the searches assistants ran where you have nothing, Google
 * searches just off the first page and slipping pages (when checks carry
 * Search Console data), and facts that changed while your pages still
 * state the old ones.
 */

/** The latest check with counted answers, and the Search Console data on file: the latest, and the 28 days before it and before those. */
export async function latestEvidence(workspace: string) {
  const store = new FileCheckStore(workspace);
  const ids = await store.listChecks();
  let report: Report | null = null;
  for (const id of [...ids].reverse()) {
    const run = await store.loadCheck(id);
    if (!run) continue;
    const records = await store.light(id);
    if (!countedRows(run, records).length || stillWaiting(run, records)) continue;
    report = buildReport(run, records);
    break;
  }
  const search = await storedSearch(workspace);
  const searchNow = search[0] ?? null;
  const [searchBefore, searchEarlier] = searchPeriods(searchNow, search.slice(1));
  return { report, search, searchNow, searchBefore, searchEarlier };
}

/** The pace in answerkit.yaml, as the plan keeps it. */
export function paceOf(settings: Settings): Pace {
  const { perWeek, days, improvementsPerWeek } = settings.content;
  return { perWeek, days, ...(improvementsPerWeek === undefined ? {} : { improvementsPerWeek }) };
}

/** Learned pages that still state a changed fact. */
export function pagesStating(markers: string[], pages: OwnPage[]) {
  const out: { url: string; marker: string }[] = [];
  for (const page of pages) {
    const text = `${page.title}\n${page.headings.join("\n")}\n${page.text}`.toLowerCase();
    const marker = markers.find((item) => text.includes(item));
    if (marker) out.push({ url: page.url, marker });
  }
  return out;
}

export async function makePlan(workspace: string, options: { now?: Date } = {}) {
  const loaded = loadWorkspace(workspace);
  const previous = loadPlan(workspace);
  const { report, search, searchNow, searchBefore, searchEarlier } = await latestEvidence(workspace);
  const current = loaded.facts.filter((fact) => fact.status !== "never-claim").map((fact) => ({ section: fact.section, text: fact.text }));
  const pages = sitePages(workspace);
  const facts = previous ? changedFacts(previous.facts, current).map((change) => ({ change, pages: pagesStating(change.markers, pages) })).filter((item) => item.pages.length) : [];
  // What reading the whole answer found, over the report's period: pages to get named on, and searches with nothing of yours.
  let tracked: Awaited<ReturnType<typeof loadView>> = null;
  if (report) {
    try {
      tracked = await loadView(new FileCheckStore(workspace), report.check.id, options.now ?? new Date());
    } catch {
      tracked = null;
    }
  }
  const runAt = report ? new Date(report.check.finishedAt ?? report.check.createdAt).toISOString() : "";
  const placements = report && tracked ? placementsFromGaps(tracked.dashboard.sources.gaps, { runId: report.check.id, runAt, brand: report.brand.name }) : [];
  const brandWords = [loaded.profile.name, ...loaded.profile.aliases, ...loaded.profile.domains.map((domain) => domain.split(".")[0])].filter(Boolean);

  // The owner's answers hold whatever the pace; the results propose and hold once pages are improved at a pace of their own.
  const pace = paceOf(loaded.settings);
  const { leaveAlone, notTopics } = loadTracking(workspace).value;
  const results = pace.improvementsPerWeek === undefined ? undefined : await readResults(workspace, previous?.pieces ?? [], { report, search, leaveAlone, now: options.now ?? new Date() });

  const result = refreshPlan(
    previous,
    {
      gaps: report ? withPlacements(gapsFromReport(report), placements) : [],
      search: searchOpportunities(searchNow, searchBefore, searchEarlier),
      facts,
      topics: loadTopics(workspace).topics,
      audit: auditRefreshes(latestAudit(workspace)?.result ?? null),
      searches: tracked ? searchesForPlan(tracked.dashboard.searches.rows, brandWords) : [],
      names: [loaded.profile.name, ...loaded.profile.aliases, ...loaded.competitors.flatMap((competitor) => [competitor.name, ...competitor.aliases])],
      live: livePieces(workspace),
      ...(results ? { results: { ...results, brand: loaded.profile.name || "your business", audience: loaded.profile.audience } } : {}),
      leaveAlone,
      notTopics,
      covered: [...loaded.questions.map((question) => question.text), ...pages.map((page) => page.title).filter(Boolean)],
    },
    { pace, check: report?.check.id ?? previous?.basedOn.check ?? null, facts: current, now: options.now },
  );
  savePlan(workspace, result.plan, planMarkdown(result.plan, loaded.profile.name || "your business", options.now));
  return { ...result, report };
}

/** Changes one piece: its status, or its date (pinning it), then re-dates the rest. */
export function updatePiece(workspace: string, id: string, change: { status?: PieceStatus; date?: string | null }, now = new Date()) {
  const plan = loadPlan(workspace);
  if (!plan) return null;
  const piece = plan.pieces.find((item) => item.id === id);
  if (!piece) return { plan, piece: null };
  const next: Piece = {
    ...piece,
    ...(change.status ? { status: change.status } : {}),
    ...(change.date !== undefined ? { date: change.date, pinned: change.date !== null } : {}),
    updatedAt: now.toISOString(),
  };
  // Brought back, it isn't skipped any more.
  if (change.status && change.status !== "dismissed") delete next.skipped;
  const updated: Plan = { ...plan, updatedAt: now.toISOString(), pieces: schedule(plan.pieces.map((item) => (item.id === id ? next : item)), plan.pace, now) };
  const loaded = loadWorkspace(workspace);
  savePlan(workspace, updated, planMarkdown(updated, loaded.profile.name || "your business", now));
  return { plan: updated, piece: updated.pieces.find((item) => item.id === id)! };
}

/* ---------- plan.md ---------- */

const KIND = { new_page: "New page", refresh: "Change a page", placement: "Placement" } as const;
const cell = (value: string | number) => String(value).replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
const dayName = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const list = (items: string[]) => new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(items);

export function paceText(pace: Pace) {
  const days = pace.days.filter((day) => WEEKDAYS.includes(day)).map((day) => day[0].toUpperCase() + day.slice(1));
  return `${pace.perWeek} piece${pace.perWeek === 1 ? "" : "s"} of writing a week, on ${list(days)}${pace.improvementsPerWeek === undefined ? "" : `; ${pace.improvementsPerWeek || "no"} improvement${pace.improvementsPerWeek === 1 ? "" : "s"} of pages you have a week`}; placement briefs one a week`;
}

export function planMarkdown(plan: Plan, brand: string, now = new Date()): string {
  const out: string[] = [];
  out.push(`# Content plan: ${brand}`, "");
  out.push(`Updated ${plan.updatedAt.slice(0, 10)}${plan.basedOn.check ? ` from check ${plan.basedOn.check}` : ""}. Pace: ${paceText(plan.pace)} (set in answerkit.yaml under \`content\`).`);
  out.push("");
  out.push("Each piece says what it should win, why it's here and in which format. Its research pack is in `content/<piece>/research.md` once gathered (`npx answerkit research <piece>`).");

  const dated = plan.pieces.filter((piece) => piece.date && piece.status !== "published" && piece.status !== "dismissed").sort((a, b) => a.date!.localeCompare(b.date!) || b.score - a.score);
  out.push("", "## Calendar", "");
  if (!dated.length) out.push("Nothing scheduled.");
  let week = "";
  for (const piece of dated) {
    const monday = new Date(`${piece.date}T12:00:00`);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const label = monday.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
    if (label !== week) {
      week = label;
      out.push(`### Week of ${label}`, "");
    }
    out.push(`- **${dayName(piece.date!)}** · ${KIND[piece.kind]} · ${piece.format} · \`${piece.id}\`${piece.source === "owner" ? " · added by you" : ""}${piece.pinned ? " · fixed date" : ""}${piece.status !== "planned" ? ` · ${piece.status}` : ""}`);
    out.push(`  ${piece.kind === "new_page" && piece.targetQuestions[0] ? `Answers: "${piece.targetQuestions[0].text}"` : piece.title}`);
    out.push(`  Why: ${piece.reason}`);
    out.push("");
  }

  out.push("## Queue, in rank order", "");
  const open = rank(plan.pieces.filter((piece) => piece.status !== "published" && piece.status !== "dismissed"));
  if (!open.length) out.push("Empty. Run a check (`npx answerkit check`) so there's evidence to plan from.");
  else {
    out.push("| # | Piece | Kind | Format | Score | Status | Date | Research |", "|---|---|---|---|---|---|---|---|");
    open.forEach((piece, index) =>
      out.push(`| ${index + 1} | ${cell(piece.title)} (\`${piece.id}\`) | ${KIND[piece.kind]} | ${cell(piece.format)} | ${Math.round(piece.score)} | ${piece.status} | ${piece.date ?? "not scheduled"} | ${piece.research ? "yes" : ""} |`),
    );
  }
  const closed = plan.pieces.filter((piece) => piece.status === "published" || piece.status === "dismissed");
  if (closed.length) {
    out.push("", "## Done or dismissed", "");
    for (const piece of closed) out.push(`- ${piece.status}: ${piece.title} (\`${piece.id}\`)${piece.skipped ? `: ${piece.skipped.why}` : ""}`);
  }
  if (plan.pages?.length) {
    out.push("", "## Your pages and how they did", "");
    for (const page of plan.pages) {
      out.push(`### ${page.title}`, "", `${page.url}. ${page.next}`, "");
      for (const item of [...page.changes].reverse()) out.push(`- ${item.date}: ${CHANGE_WORDS[item.kind]}${item.answers ? `, ${answersLine(item.answers)}` : ""}${item.clicks?.after ? `, ${item.clicks.before.clicks} clicks from Google in the 28 days before and ${item.clicks.after.clicks} in the first 28 after` : ""}.`);
      out.push("");
    }
  }
  out.push("", "## Changing the plan", "");
  out.push("- `npx answerkit plan <piece> --status dismissed` takes a piece off the plan; `--status writing` and so on record progress.");
  out.push('- `npx answerkit plan <piece> --skip "not our customer"` takes it off and remembers why: its topic doesn\'t come back in other words.');
  out.push("- `npx answerkit plan <piece> --swap` puts the next in line in its place this week; `--leave <page address>` keeps the plan off a page of yours, `--allow` lets it back.");
  out.push("- `npx answerkit plan <piece> --date 2026-12-14` fixes its date; `--date none` lets the calendar place it again; `--next` writes it on the next writing day.");
  out.push('- `npx answerkit plan --add "a topic"` adds a topic of your own: it goes first, and stays until you dismiss it.');
  out.push("- `npx answerkit plan --pace 3 --days monday,thursday` changes how many pieces a week, and on which days.");
  out.push("- `npx answerkit plan` refreshes everything from the latest evidence; your decisions are kept.");
  out.push("", `${BRAND.credit} · ${now.toISOString().slice(0, 10)}`, "");
  return out.join("\n");
}
