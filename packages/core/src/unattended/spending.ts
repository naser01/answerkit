import fs from "node:fs";
import path from "node:path";
import { FileCheckStore } from "../tracking/file-store.ts";
import { monthStart } from "../tracking/run.ts";
import { spendOf } from "../tracking/store.ts";
import { FILES } from "../workspace/files.ts";
import { parseLog } from "../workspace/formats.ts";

/* What a workspace has spent, for the caps in answerkit.yaml: checks keep
   their own records; writing, fixes and keyword data are logged. */

/** Spending recorded in the log rather than in a check: writing through the API ("write"), fixes' suggestions ("fix"), keyword data ("keywords"), the llms.txt answer test ("llms") and the brand brief ("brief"). */
export const LOGGED_SPEND = ["write", "keywords", "fix", "llms", "brief"] as const;

/** What those spent since a date, from the log: it counts against the monthly cap with the checks. */
export function loggedSpend(workspace: string, since: Date, commands: readonly string[] = LOGGED_SPEND) {
  let text = "";
  try {
    text = fs.readFileSync(path.join(workspace, FILES.log), "utf8");
  } catch {
    return 0;
  }
  return parseLog(text)
    .value.filter((entry) => commands.includes(entry.command) && Date.parse(entry.at) >= since.getTime() && typeof entry.spentUsd === "number")
    .reduce((sum, entry) => sum + (entry.spentUsd as number), 0);
}

/** What writing through the API spent since a date. */
export const writingSpend = (workspace: string, since: Date) => loggedSpend(workspace, since, ["write"]);

/** This calendar month's spending (UTC): checks, writing and keyword data, against the monthly cap. */
export async function monthSpending(workspace: string, now = new Date()) {
  const since = monthStart(now);
  const store = new FileCheckStore(workspace);
  let checks = 0;
  for (const id of await store.listChecks()) checks += spendOf(await store.light(id), since).total;
  const writing = loggedSpend(workspace, since, ["write", "fix", "llms", "brief"]);
  const keywords = loggedSpend(workspace, since, ["keywords"]);
  return { checks, writing, keywords, total: checks + writing + keywords };
}

