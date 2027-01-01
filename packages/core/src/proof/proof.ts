import fs from "node:fs";
import path from "node:path";
import { AUDIT_DIR } from "../audit/audit.ts";
import { fixWatches, watchLine, type FixWatch } from "../fixes/watch.ts";
import { loadPlan } from "../planning/plan.ts";
import { pageHistories, storedSearch, type PageHistory } from "../planning/results.ts";
import { loadTracking } from "../tracking/decisions.ts";
import { allPublished, recheckStatus, resultOf } from "../publishing/publish.ts";
import { FileCheckStore } from "../tracking/file-store.ts";
import type { Mode } from "../surfaces.ts";
import { buildReport, compareChecks, questionsChange, rateChange, reportMode, type CheckToCompare, type Report } from "../tracking/report.ts";
import { spendOf, stillWaiting } from "../tracking/store.ts";
import { loadStatements } from "../tracking/statements.ts";
import { FILES } from "../workspace/files.ts";
import { parseLog } from "../workspace/formats.ts";
import { loadWorkspace } from "../workspace/load.ts";

/**
 * `answerkit proof`: what changed since the baseline, in real numbers, and
 * what didn't work. The raw material for a case study: the first counted
 * check against the latest, each published page's questions before and at
 * its re-checks, the audit then and now, what it all cost, and every
 * honest negative (no movement, changes within the usual variation, pieces
 * that never went out, wrong statements still repeated). Each fix marked
 * done is followed in the search data: its pages' visits in the 28 days
 * before and after.
 */

type Rate = { named: number; answers: number };
const rate = (named: number, answers: number): Rate => ({ named, answers });
const share = (value: Rate) => (value.answers ? Math.round((value.named / value.answers) * 100) : 0);

export type ProofQuestion = { question: string; before: Rate | null; after: Rate; change: number | null; clear: boolean };
export type ProofPiece = {
  piece: string;
  title: string;
  live: { url: string; date: string } | null;
  rechecks: { weeks: number; due: string; state: string; check: string | null; results: { question: string; before: Rate | null; after: Rate | null }[] }[];
  verdict: "moved up" | "moved down" | "no clear change" | "waiting for re-checks" | "improved since" | "not live yet";
};
export type ProofAudit = { date: string; score: number; urgent: number };

export type Proof = {
  brand: string;
  createdAt: string;
  checks: { id: string; date: string; answers: number; named: number }[];
  baseline: { id: string; date: string; overall: Rate } | null;
  latest: { id: string; date: string; overall: Rate } | null;
  overall: { change: number; margin: number; clear: boolean } | null;
  assistants: { assistant: string; before: Rate | null; after: Rate; change: number | null; clear: boolean }[];
  questions: ProofQuestion[];
  rivals: { name: string; before: number | null; after: number }[];
  published: ProofPiece[];
  /** Each page's history: every change with its figures, where it stands and what's next (planning/results.ts). Missing from proofs saved before there was one. */
  pages?: PageHistory[];
  audit: { first: ProofAudit; latest: ProofAudit; fixed: string[]; stillOpen: string[]; added: string[] } | null;
  /** Fixes marked done, and what moved in the search data for their pages. */
  fixes: FixWatch[];
  pieces: Record<string, number>;
  spentUsd: { checks: number; writing: number; keywords: number; total: number };
  didntWork: string[];
};

function auditFiles(workspace: string) {
  const dir = path.join(workspace, AUDIT_DIR);
  return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort();
}

type AuditJson = { score?: number; counts?: Record<string, number>; findings?: { id: string; title: string; severity: string }[] };
const readAudit = (workspace: string, name: string): AuditJson => {
  try {
    return JSON.parse(fs.readFileSync(path.join(workspace, AUDIT_DIR, name), "utf8")) as AuditJson;
  } catch {
    return {};
  }
};
const urgent = (audit: AuditJson) => (audit.counts?.critical ?? 0) + (audit.counts?.high ?? 0);

export async function buildProof(workspace: string, now = new Date()): Promise<Proof> {
  const loaded = loadWorkspace(workspace);
  const store = new FileCheckStore(workspace);
  const reports: ({ report: Report; date: string } & CheckToCompare)[] = [];
  let checksSpend = 0;
  // Every check counts the baseline's way of asking, so an assistant added later isn't read as a change.
  let mode: Mode | undefined;
  for (const id of await store.listChecks()) {
    const run = await store.loadCheck(id);
    if (!run) continue;
    const records = await store.light(id);
    checksSpend += spendOf(records).total;
    if (stillWaiting(run, records)) continue;
    const report = buildReport(run, records, { mode });
    if (report.totals.answers) mode ??= reportMode(report);
    if (report.totals.answers) reports.push({ report, date: run.createdAt.slice(0, 10), run, records });
  }
  const first = reports[0] ?? null;
  const last = reports.length > 1 ? reports.at(-1)! : null;
  const comparison = first && last ? compareChecks(last, first, { mode }) : null;
  const didntWork: string[] = [];

  // Spending from the start, by kind.
  let logText = "";
  try {
    logText = fs.readFileSync(path.join(workspace, FILES.log), "utf8");
  } catch {}
  const entries = parseLog(logText).value;
  const logged = (command: string) => entries.filter((entry) => entry.command === command && typeof entry.spentUsd === "number").reduce((sum, entry) => sum + (entry.spentUsd as number), 0);
  const spentUsd = { checks: checksSpend, writing: logged("write"), keywords: logged("keywords"), total: 0 };
  spentUsd.total = spentUsd.checks + spentUsd.writing + spentUsd.keywords;

  const questions: ProofQuestion[] = comparison
    ? comparison.questions.map((question) => {
        const moved = question.before ? rateChange(question.now, question.before) : null;
        return { question: question.text, before: question.before, after: question.now, change: moved ? moved.change : null, clear: moved?.clear ?? false };
      })
    : [];
  if (comparison && !comparison.overall.clear) {
    didntWork.push(`No clear change overall since the baseline: named in ${share(comparison.overall.before)}% then and ${share(comparison.overall.now)}% now, within the usual variation (±${comparison.overall.margin.toFixed(0)} points) for ${comparison.overall.before.answers} and ${comparison.overall.now.answers} answers.`);
  }
  if (comparison && comparison.overall.clear && comparison.overall.change < 0) {
    didntWork.push(`Named less often than at the baseline: ${share(comparison.overall.before)}% then, ${share(comparison.overall.now)}% now.`);
  }
  for (const question of questions.filter((item) => item.clear && (item.change ?? 0) < 0)) {
    didntWork.push(`"${question.question}": named in ${question.before!.named} of ${question.before!.answers} answers at the baseline, ${question.after.named} of ${question.after.answers} now.`);
  }
  if (comparison?.changed) didntWork.push(`${comparison.changed.length} question${comparison.changed.length === 1 ? " was" : "s were"} reworded or moved to another country since the baseline, so ${comparison.changed.length === 1 ? "it isn't" : "they aren't"} compared: ${comparison.changed.map((question) => `"${question.text}"`).join(", ")}.`);
  if (last && !comparison) didntWork.push("Every question was reworded or moved to another country since the baseline: nothing to compare.");
  if (!last) didntWork.push(first ? "Only one check so far: nothing to compare with the baseline yet." : "No check yet, so no baseline.");

  // Published pieces and their re-checks.
  const status = await recheckStatus(workspace, now);
  const plan = loadPlan(workspace);
  const published: ProofPiece[] = allPublished(workspace).map((record) => {
    const rechecks = status
      .filter((item) => item.piece === record.piece)
      .map((item) => ({
        weeks: item.weeks,
        due: item.due,
        state: item.state,
        check: item.check,
        results: item.before.map((before) => {
          const after = resultOf(item.after, before);
          return { question: before.question, before: before.total && !item.changed.includes(before.question) ? rate(before.named ?? 0, before.total) : null, after: after ? rate(after.named, after.total) : null };
        }),
      }));
    const lastDone = rechecks.filter((item) => item.state === "done").at(-1);
    let verdict: ProofPiece["verdict"] = record.live ? "waiting for re-checks" : "not live yet";
    if (record.live && lastDone) {
      const before = lastDone.results.reduce((sum, item) => ({ named: sum.named + (item.before?.named ?? 0), answers: sum.answers + (item.before?.answers ?? 0) }), rate(0, 0));
      const after = lastDone.results.reduce((sum, item) => ({ named: sum.named + (item.after?.named ?? 0), answers: sum.answers + (item.after?.answers ?? 0) }), rate(0, 0));
      const moved = before.answers && after.answers ? questionsChange(lastDone.results.map((item) => ({ id: item.question, now: item.after, before: item.before }))) : null;
      verdict = !moved || !moved.clear ? "no clear change" : moved.change > 0 ? "moved up" : "moved down";
    }
    // Changed again before its first re-check: that piece's re-checks say how the page does.
    if (record.live && !lastDone && record.supersededBy) verdict = "improved since";
    const title = plan?.pieces.find((item) => item.id === record.piece)?.title ?? record.piece;
    if (!record.live) didntWork.push(`"${title}" was sent out as a draft (${Object.keys(record.targets).join(", ")}) but isn't recorded as live.`);
    const reworded = status.find((item) => item.piece === record.piece && item.weeks === lastDone?.weeks)?.changed.length && !lastDone!.results.some((item) => item.after);
    if (reworded) didntWork.push(`"${title}": its questions were reworded or moved to another country since it went live, so its ${lastDone!.weeks}-week re-check has nothing to compare.`);
    else if (verdict === "no clear change") didntWork.push(`"${title}": no clear change in its questions at the ${lastDone!.weeks}-week re-check.`);
    if (verdict === "moved down") didntWork.push(`"${title}": its questions were named less often at the ${lastDone!.weeks}-week re-check.`);
    for (const overdue of rechecks.filter((item) => item.state === "due")) didntWork.push(`"${title}": the ${overdue.weeks}-week re-check (due ${overdue.due}) hasn't run.`);
    return { piece: record.piece, title, live: record.live ? { url: record.live.url, date: record.live.date } : null, rechecks, verdict };
  });

  // Every page's history, and the ones we stopped changing.
  const pages = plan ? pageHistories(workspace, plan.pieces, { now, search: await storedSearch(workspace), leaveAlone: loadTracking(workspace).value.leaveAlone }) : [];
  for (const page of pages.filter((item) => item.state === "stopped")) didntWork.push(`"${page.title}": ${page.next[0].toLowerCase()}${page.next.slice(1)}`);

  // Pieces by status; drafts that stalled.
  const pieces: Record<string, number> = {};
  for (const piece of plan?.pieces ?? []) pieces[piece.status] = (pieces[piece.status] ?? 0) + 1;
  const stalled = (plan?.pieces ?? []).filter((piece) => (piece.status === "review" || piece.status === "writing") && piece.updatedAt && now.getTime() - Date.parse(piece.updatedAt) > 14 * 86_400_000);
  if (stalled.length) didntWork.push(`${stalled.length} draft${stalled.length === 1 ? " has" : "s have"} waited over two weeks for approval or writing: ${stalled.map((piece) => piece.id).join(", ")}.`);
  if (!published.length) didntWork.push("Nothing published yet.");

  // Wrong statements still repeated in the latest check.
  if (last) {
    const statements = await loadStatements(store, last.report.check.id);
    const wrong = statements?.value ?? [];
    if (wrong.length) didntWork.push(`${wrong.length} wrong statement${wrong.length === 1 ? "" : "s"} about the business still in the latest answers (${[...new Set(wrong.map((item) => item.kind))].join(", ")}).`);
  }

  // The audit then and now.
  const files = auditFiles(workspace);
  let audit: Proof["audit"] = null;
  if (files.length) {
    const a = readAudit(workspace, files[0]);
    const b = readAudit(workspace, files.at(-1)!);
    const ids = (item: AuditJson) => new Map((item.findings ?? []).map((finding) => [finding.id, finding.title]));
    const before = ids(a);
    const after = ids(b);
    audit = {
      first: { date: files[0].slice(0, 10), score: a.score ?? 0, urgent: urgent(a) },
      latest: { date: files.at(-1)!.slice(0, 10), score: b.score ?? 0, urgent: urgent(b) },
      fixed: [...before].filter(([id]) => !after.has(id)).map(([, title]) => title),
      stillOpen: files.length > 1 ? [...before].filter(([id]) => after.has(id)).map(([, title]) => title) : [],
      added: files.length > 1 ? [...after].filter(([id]) => !before.has(id)).map(([, title]) => title) : [],
    };
    if (files.length > 1 && audit.stillOpen.length) didntWork.push(`${audit.stillOpen.length} audit finding${audit.stillOpen.length === 1 ? " is" : "s are"} still open since ${audit.first.date}.`);
  }

  // Fixes marked done: what moved in the search data for their pages.
  const fixes = fixWatches(workspace);
  for (const watch of fixes.filter((item) => item.change?.clear && item.change.clicks < 0)) {
    didntWork.push(`After "${watch.title.replace(/\.$/, "")}" was fixed (${watch.where}), its visits from Google fell from ${watch.before!.clicks} to ${watch.after!.clicks} in the 28 days after; the fix may not be the cause.`);
  }

  const overallOf = (entry: { report: Report; date: string } | null) => (entry ? { id: entry.report.check.id, date: entry.date, overall: rate(entry.report.totals.named, entry.report.totals.answers) } : null);
  return {
    brand: loaded.profile.name || "the business",
    createdAt: now.toISOString(),
    checks: reports.map(({ report, date }) => ({ id: report.check.id, date, answers: report.totals.answers, named: report.totals.named })),
    // With questions reworded since, both sides are the rest of them.
    baseline: comparison?.changed ? { ...overallOf(first)!, overall: comparison.overall.before } : overallOf(first),
    latest: comparison?.changed ? { ...overallOf(last)!, overall: comparison.overall.now } : overallOf(last),
    overall: comparison ? { change: comparison.overall.change, margin: comparison.overall.margin, clear: comparison.overall.clear } : null,
    assistants: comparison
      ? comparison.assistants.map((item) => ({ assistant: item.assistant, before: item.before, after: item.now, change: item.change ?? null, clear: item.clear ?? false }))
      : [],
    questions,
    rivals: comparison ? comparison.leaderboard.filter((entry) => !entry.isSelf).slice(0, 5).map((entry) => ({ name: entry.name, before: entry.before, after: entry.now })) : [],
    published,
    pages,
    audit,
    fixes,
    pieces,
    spentUsd,
    didntWork,
  };
}

const pct = (value: Rate | null) => (value ? `${value.named} of ${value.answers} (${share(value)}%)` : "–");
const signed = (value: number | null) => (value === null ? "–" : `${value > 0 ? "+" : value < 0 ? "−" : "±"}${Math.abs(value).toFixed(0)} pts`);

export function proofMarkdown(proof: Proof) {
  const out = [`# Proof: ${proof.brand}`, "", `What changed since the baseline, written ${proof.createdAt.slice(0, 10)} from the workspace's own records. Rates are answers that named ${proof.brand}, with their sample sizes; a change counts as clear only when it's bigger than the usual variation for those samples.`, ""];

  out.push("## The baseline and now", "");
  if (!proof.baseline) out.push("No counted check yet.");
  else if (proof.latest && !proof.overall) out.push(`Baseline: check ${proof.baseline.id} (${proof.baseline.date}), named in ${pct(proof.baseline.overall)} answers. Every question has been reworded or moved to another country since, so the latest check has nothing to compare with it.`);
  else if (!proof.latest || !proof.overall) out.push(`Baseline: check ${proof.baseline.id} (${proof.baseline.date}), named in ${pct(proof.baseline.overall)} answers. No later check yet.`);
  else {
    out.push(
      `Named in ${pct(proof.baseline.overall)} answers at the baseline (check ${proof.baseline.id}, ${proof.baseline.date}) and ${pct(proof.latest.overall)} in the latest (check ${proof.latest.id}, ${proof.latest.date}): ${signed(proof.overall.change)}, ${proof.overall.clear ? "a clear change" : `within the usual variation (±${proof.overall.margin.toFixed(0)} pts)`}.`,
      "",
      "| Assistant | Baseline | Latest | Change |",
      "|---|---|---|---|",
      ...proof.assistants.map((item) => `| ${item.assistant} | ${pct(item.before)} | ${pct(item.after)} | ${signed(item.change)}${item.change !== null && !item.clear ? " (not clear)" : ""} |`),
      "",
      "| Question | Baseline | Latest | Change |",
      "|---|---|---|---|",
      ...proof.questions.map((item) => `| ${item.question.replace(/\|/g, "\\|")} | ${pct(item.before)} | ${pct(item.after)} | ${signed(item.change)}${item.change !== null && !item.clear ? " (not clear)" : ""} |`),
    );
    if (proof.rivals.length) out.push("", `Recommended instead, baseline → latest: ${proof.rivals.map((rival) => `${rival.name} ${rival.before ?? 0} → ${rival.after}`).join("; ")}.`);
  }
  out.push("", `${proof.checks.length} check${proof.checks.length === 1 ? "" : "s"} so far: ${proof.checks.map((check) => `${check.date} ${check.named}/${check.answers}`).join(", ") || "none"}.`);

  out.push("", "## Published work", "");
  if (!proof.published.length) out.push("Nothing published yet.");
  for (const piece of proof.published) {
    out.push(`### ${piece.title}`, "", `${piece.live ? `Live at ${piece.live.url} since ${piece.live.date}.` : "Not recorded as live."} Verdict: **${piece.verdict}**.`, "");
    if (piece.rechecks.length) {
      out.push("| Re-check | Question | Before | After |", "|---|---|---|---|");
      for (const recheck of piece.rechecks) {
        for (const result of recheck.results) out.push(`| ${recheck.weeks} weeks (${recheck.due}, ${recheck.state}) | ${result.question.replace(/\|/g, "\\|")} | ${pct(result.before)} | ${result.after ? pct(result.after) : "–"} |`);
      }
      out.push("");
    }
  }

  out.push("## The site", "");
  if (!proof.audit) out.push("No audit yet.");
  else {
    out.push(`Readiness ${proof.audit.first.score}/100 on ${proof.audit.first.date}${proof.audit.latest.date !== proof.audit.first.date ? `, ${proof.audit.latest.score}/100 on ${proof.audit.latest.date}` : ""}; critical or high findings: ${proof.audit.first.urgent}${proof.audit.latest.date !== proof.audit.first.date ? ` then, ${proof.audit.latest.urgent} now` : ""}.`);
    if (proof.audit.latest.date !== proof.audit.first.date) {
      out.push("", `Fixed: ${proof.audit.fixed.join("; ") || "nothing yet"}.`, `Still open: ${proof.audit.stillOpen.join("; ") || "nothing"}.`);
      if (proof.audit.added.length) out.push(`New since: ${proof.audit.added.join("; ")}.`);
    }
  }

  out.push("", "## Fixes and what moved", "");
  const fixes = proof.fixes ?? [];
  if (!fixes.length) out.push("No fix marked done yet.");
  else {
    out.push(...fixes.map((watch) => `- ${watchLine(watch)}`));
    out.push("", "_Visits move with the season, Google's updates and everything else on the site: this is what moved after each fix, not what the fix caused._");
  }

  const statuses = Object.entries(proof.pieces).map(([status, count]) => `${count} ${status}`).join(", ");
  out.push("", "## Work and cost", "", `Content plan: ${statuses || "no plan yet"}.`, `Spent: $${proof.spentUsd.total.toFixed(2)} in all ($${proof.spentUsd.checks.toFixed(2)} on checks, $${proof.spentUsd.writing.toFixed(2)} on writing, $${proof.spentUsd.keywords.toFixed(2)} on keyword data).`);

  out.push("", "## What didn't work", "");
  out.push(...(proof.didntWork.length ? proof.didntWork.map((line) => `- ${line}`) : ["- Nothing recorded as not working. Check that enough time has passed: re-checks run at 2, 4 and 8 weeks."]));
  out.push("", "_AI answers vary from one ask to the next and differ from the consumer apps; small samples move by chance. Treat changes marked \"not clear\" as no change._");
  return `${out.join("\n")}\n`;
}

export const PROOF_DIR = "proof";

export function saveProof(workspace: string, proof: Proof) {
  const dir = path.join(workspace, PROOF_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, proof.createdAt.slice(0, 10));
  fs.writeFileSync(`${base}.json`, `${JSON.stringify(proof, null, 2)}\n`);
  fs.writeFileSync(`${base}.md`, proofMarkdown(proof));
  return { json: `${base}.json`, markdown: `${base}.md` };
}

/**
 * The newest proof saved in the workspace (`proof/<date>.json`), as
 * `saveProof` wrote it, or null when there's none that reads. Nothing is
 * worked out again: for a screen that shows the latest without writing
 * the re-checks' results itself.
 */
export function latestProof(workspace: string): Proof | null {
  let names: string[];
  try {
    names = fs.readdirSync(path.join(workspace, PROOF_DIR)).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name));
  } catch {
    return null;
  }
  for (const name of names.sort().reverse()) {
    try {
      const proof = JSON.parse(fs.readFileSync(path.join(workspace, PROOF_DIR, name), "utf8")) as Proof;
      if (proof && typeof proof.createdAt === "string" && Array.isArray(proof.checks) && Array.isArray(proof.didntWork)) return proof;
    } catch {}
  }
  return null;
}
