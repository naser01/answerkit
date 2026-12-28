import fs from "node:fs";
import { parseDocument } from "yaml";
import type { Issue } from "../workspace/formats.ts";
import { CHECK_FILES, type FileCheckStore } from "./file-store.ts";
import { surfaceOf } from "../surfaces.ts";
import type { CheckRecords } from "./store.ts";

/**
 * Wrong statements: what an assistant said about you that your fact base
 * contradicts. Telling right from wrong is judgement, so the agent writes
 * these (following the answerkit-tracking skill) into the check's
 * statements.yaml; the command checks the file and puts it in the report.
 *
 *   statements:
 *     - answer: openai-luna-web/q-1a2b3c4d/1
 *       says: "Acme only works with retailers."
 *       fact: "We work with retailers and wholesalers."
 *       kind: wrong            # wrong, outdated or unsupported
 */
export const STATEMENT_KINDS = ["wrong", "outdated", "unsupported"] as const;
export type StatementKind = (typeof STATEMENT_KINDS)[number];

export type Statement = {
  answer: string;
  assistant: string;
  question: string;
  says: string;
  fact: string;
  kind: StatementKind;
};

export const STATEMENTS_TEMPLATE = `# Wrong statements about you in this check's answers: what an assistant
# said that your fact base (facts.md) contradicts. Your agent writes these
# after reading the answers that name you; the report shows them.
#
#   - answer: <the answer's id, as \`npx answerkit answers --named\` shows it>
#     says: <the assistant's words, quoted>
#     fact: <the line in facts.md it contradicts>
#     kind: wrong        # wrong, outdated or unsupported
statements: []
`;

export function parseStatements(text: string, records: CheckRecords, questionText: (id: string) => string): { value: Statement[]; issues: Issue[] } {
  const issues: Issue[] = [];
  const doc = parseDocument(text, { uniqueKeys: true });
  if (doc.errors.length) {
    return { value: [], issues: [{ level: "problem", message: `isn't valid YAML: ${doc.errors[0].message.split("\n")[0]}` }] };
  }
  const data = doc.toJS() as { statements?: unknown } | null;
  if (data === null || data === undefined) return { value: [], issues };
  if (typeof data !== "object" || Array.isArray(data)) {
    return { value: [], issues: [{ level: "problem", message: "should hold a `statements:` list." }] };
  }
  const items = data.statements ?? [];
  if (!Array.isArray(items)) return { value: [], issues: [{ level: "problem", message: "`statements` should be a list." }] };

  const answers = new Map(records.answers.map((answer) => [answer.job, answer]));
  const statements: Statement[] = [];
  items.forEach((item, index) => {
    const where = `statement ${index + 1}: `;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      issues.push({ level: "problem", message: `${where}should have \`answer\`, \`says\` and \`fact\`.` });
      return;
    }
    const entry = item as Record<string, unknown>;
    const text = (key: string) => (typeof entry[key] === "string" ? (entry[key] as string).trim() : "");
    const answerId = text("answer");
    const answer = answers.get(answerId);
    const kind = (text("kind") || "wrong").toLowerCase();
    if (!answer) {
      issues.push({
        level: "problem",
        message: `${where}there's no answer "${answerId}" in this check.`,
        fix: "Use an answer id as `npx answerkit answers` shows it, such as openai-luna-web/q-1a2b3c4d/1.",
      });
      return;
    }
    if (!text("says") || !text("fact")) {
      issues.push({ level: "problem", message: `${where}needs both \`says\` (the assistant's words) and \`fact\` (what facts.md says).` });
      return;
    }
    if (!(STATEMENT_KINDS as readonly string[]).includes(kind)) {
      issues.push({ level: "problem", message: `${where}kind "${kind}" isn't one of ${STATEMENT_KINDS.join(", ")}.` });
      return;
    }
    if (!answer.text.toLowerCase().includes(text("says").toLowerCase().replace(/^["“]|["”]$/g, "").slice(0, 40))) {
      issues.push({ level: "warn", message: `${where}\`says\` doesn't appear word for word in the answer; quote the assistant exactly.` });
    }
    statements.push({
      answer: answerId,
      assistant: surfaceOf(answer.surface)?.assistant ?? answer.surface,
      question: questionText(answer.question),
      says: text("says"),
      fact: text("fact"),
      kind: kind as StatementKind,
    });
  });
  return { value: statements, issues };
}

/** The check's wrong statements, or null when the agent hasn't reviewed it yet. */
export async function loadStatements(store: FileCheckStore, id: string) {
  const file = store.file(id, CHECK_FILES.statements);
  if (!fs.existsSync(file)) return null;
  const run = await store.loadCheck(id);
  const records = await store.records(id);
  const questions = new Map((run?.questions ?? []).map((question) => [question.id, question.text]));
  return parseStatements(fs.readFileSync(file, "utf8"), records, (questionId) => questions.get(questionId) ?? questionId);
}
