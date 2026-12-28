import type { AnswerRow, Dashboard } from "./dashboard.ts";
import { measureRows } from "./measures.ts";

/* ---------------------------------------------------------------
   The report's numbers as spreadsheets: answers, brands, questions,
   sources and searches, one CSV each. A cell that a spreadsheet would
   read as a formula (=, +, -, @, a tab or a return first) is written
   with a ' in front, so an answer's text can't run as one.
   --------------------------------------------------------------- */

type Value = string | number | boolean | null | undefined;

export function csvCell(value: Value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "yes" : "no";
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A CSV file: a byte-order mark (so spreadsheets read it as UTF-8), then CRLF lines. */
export function toCsv(head: string[], rows: Value[][]) {
  return `﻿${[head, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

const percent = (n: number, of: number) => (of ? Math.round((n / of) * 1000) / 10 : null);
const join = (items: string[]) => items.join("; ");

/** Every measure of the report as one CSV: the ways of asking, the figures, the brands' other measures, AI Overviews and how complete the answers are. */
export function measuresCsv(d: Dashboard) {
  return toCsv(
    ["group", "measure", "asked_through", "value", "count", "out_of", "before", "change", "change_unit", "margin", "change_clear", "rests_on"],
    measureRows(d).map((row) => [row.group, row.name, row.mode, row.value, row.n, row.of, row.before, row.change, row.unit, row.margin, row.clear, row.detail]),
  );
}

/** The five CSV files, by name. */
export function dashboardCsv(d: Dashboard, answers: AnswerRow[]): Record<"answers" | "brands" | "questions" | "sources" | "searches", string> {
  return {
    answers: toCsv(
      ["check", "day", "question", "intent", "branded", "assistant", "surface", "model", "attempt", "names_you", "your_place", "brands_named", "recommended", "pages_cited", "searches", "text", "topic", "tags", "your_tone", "question_id", "language", "country", "country_taken", "asked_through"],
      answers.map((row) => [row.check, row.day, row.question, row.intent, row.branded, row.assistant, row.surface, row.model, row.attempt, row.named, row.position, join(row.brands), join(row.recommended), join(row.cited), join(row.searches), row.text, row.topic, join(row.tags), row.tone, row.questionId, row.language, row.country, row.marketUse, row.mode]),
    ),
    brands: toCsv(
      ["brand", "you", "visibility_pct", "named_in", "answers", "change_points", "change_clear", "share_of_voice_pct", "position", "ranked_in", "first_place_pct", "first_in", "recommended_pct", "recommended_in", "site_cited_pct", "site_cited_in", "sentiment", "favourable_in", "judged_in"],
      d.brands.map((brand) => [
        brand.name,
        brand.you,
        percent(brand.visibility.n, brand.visibility.of),
        brand.visibility.n,
        brand.visibility.of,
        brand.moved ? Math.round(brand.moved.change * 10) / 10 : null,
        brand.moved ? brand.moved.clear : null,
        Math.round(brand.share * 1000) / 10,
        brand.position === null ? null : Math.round(brand.position * 100) / 100,
        brand.ranked,
        percent(brand.first.n, brand.first.of),
        brand.first.n,
        percent(brand.recommended.n, brand.recommended.of),
        brand.recommended.n,
        percent(brand.cited.n, brand.cited.of),
        brand.cited.n,
        brand.sentiment?.score ?? null,
        brand.sentiment?.favourable ?? null,
        brand.sentiment?.judged ?? null,
      ]),
    ),
    questions: toCsv(
      ["question", "intent", "branded", "named_in", "answers", "visibility_pct", "before_named_in", "before_answers", ...d.grid.assistants.flatMap((name) => [`${name} named_in`, `${name} answers`]), "named_most", "plan_piece", "piece_status", "topic", "tags", "question_id", "language", "country", "asked_differently_since"],
      d.questions.map((question) => [
        question.text,
        question.intent,
        question.branded,
        question.you.n,
        question.you.of,
        percent(question.you.n, question.you.of),
        question.before?.n ?? null,
        question.before?.of ?? null,
        ...question.byAssistant.flatMap((cell) => [cell.of ? cell.n : null, cell.of || null]),
        join(question.top.map((item) => `${item.name} (${item.n})`)),
        question.piece?.id ?? null,
        question.piece?.status ?? null,
        question.topic,
        join(question.tags),
        question.question,
        question.language,
        question.country,
        question.earlier,
      ]),
    ),
    sources: toCsv(
      ["kind", "address", "title", "yours", "answers", "they_name_you", "questions", "assistants", "those_answers_recommend", "site_kind", "page_kind", "page_names", "gap_score", "the_move"],
      [
        ...d.sources.sites.map((site) => ["site", site.domain, null, site.own, site.answers, site.named, site.questions, join(site.assistants), join(site.recommends.map((item) => `${item.name} (${item.n})`)), site.kind, null, null, null, null] as Value[]),
        ...d.sources.pages.map((page) => {
          const gap = d.sources.gaps.find((item) => item.url === page.url);
          return ["page", page.url, page.title, page.own, page.answers, page.named, page.questions, null, null, page.site ?? gap?.site ?? null, page.kind, page.names ? join(page.names) : null, gap?.score ?? null, gap?.move ?? null] as Value[];
        }),
        // Gaps beyond the pages cited most.
        ...d.sources.gaps.filter((gap) => !d.sources.pages.some((page) => page.url === gap.url)).map((gap) => ["page", gap.url, gap.title, false, gap.answers, null, gap.questions, null, null, gap.site, gap.kind, join(gap.names), gap.score, gap.move] as Value[]),
      ],
    ),
    searches: toCsv(
      ["search", "times", "from_questions", "for_your_site", "detail"],
      d.searches.rows.map((row) => [row.query, row.times, join(row.questions), row.state, row.detail]),
    ),
  };
}
