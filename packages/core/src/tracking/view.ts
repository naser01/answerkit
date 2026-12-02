import fs from "node:fs";
import { CHECK_FILES, FileCheckStore } from "./file-store.ts";
import { buildReport, compareReports, trendPoint, type Comparison, type Report, type TrendPoint } from "./report.ts";
import type { SearchConsoleData } from "./search-console.ts";
import { loadStatements, type Statement } from "./statements.ts";
import { spendOf, type Spend } from "./store.ts";
import type { Issue } from "../workspace/formats.ts";

/** Everything the Markdown and HTML reports show for one check. */
export type ReportView = {
  report: Report;
  /** Against the previous check with counted answers, if there is one. */
  comparison: Comparison | null;
  trend: TrendPoint[];
  spend: Spend;
  /** Null until the agent has reviewed the answers (statements.yaml). */
  statements: Statement[] | null;
  statementIssues: Issue[];
  search: { now: SearchConsoleData; before: SearchConsoleData | null } | null;
  damaged: number;
  generatedAt: string;
  /** Published pieces and their re-checks, when there are any (attached by the caller). */
  published?: { piece: string; weeks: number; due: string; state: string; before: { question: string; named: number | null; total: number | null }[]; after: { question: string; named: number; total: number }[] | null; check: string | null }[];
};

function readSearch(store: FileCheckStore, id: string): SearchConsoleData | null {
  try {
    return JSON.parse(fs.readFileSync(store.file(id, CHECK_FILES.searchConsole), "utf8")) as SearchConsoleData;
  } catch {
    return null;
  }
}

export async function loadView(store: FileCheckStore, id: string, now = new Date()): Promise<ReportView | null> {
  const run = await store.loadCheck(id);
  if (!run) return null;
  const records = await store.records(id);
  const report = buildReport(run, records);

  const ids = await store.listChecks();
  const trend: TrendPoint[] = [];
  let previous: Report | null = null;
  let previousSearch: SearchConsoleData | null = null;
  for (const other of ids) {
    const otherRun = other === id ? run : await store.loadCheck(other);
    if (!otherRun) continue;
    const otherRecords = other === id ? records : await store.records(other);
    const point = trendPoint(otherRun, otherRecords);
    if (point) trend.push(point);
    if (other === id) break;
    if (point) previous = buildReport(otherRun, otherRecords);
    previousSearch = readSearch(store, other) ?? previousSearch;
  }

  const statements = await loadStatements(store, id);
  const search = readSearch(store, id);
  return {
    report,
    comparison: previous && report.totals.answers ? compareReports(report, previous) : null,
    trend,
    spend: spendOf(records),
    statements: statements?.value ?? null,
    statementIssues: statements?.issues ?? [],
    search: search ? { now: search, before: previousSearch } : null,
    damaged: records.damaged,
    generatedAt: now.toISOString(),
  };
}
