import { placeName } from "../locations.ts";
import { resultOf } from "../publishing/publish.ts";
import { BRAND } from "../brand.ts";
import { NO_AI_OVERVIEW } from "../providers/dataforseo.ts";
import { MODE_WORDS, modeOf, surfaceOf } from "../surfaces.ts";
import { longDay, type Dashboard, type Tally } from "./dashboard.ts";
import { PAGE_KIND_LABELS, SITE_KIND_LABELS } from "./kinds.ts";
import { SEARCH_STATE_LABELS } from "./search-states.ts";
import { dashboardHtml, summaryHtml, TODO_GROUPS } from "./dashboard-html.ts";
import { measureRows, type MeasureRow } from "./measures.ts";
import { reportMode, type Rate } from "./report.ts";
import type { SearchRow } from "./search-console.ts";
import type { ReportView } from "./view.ts";

/**
 * The weekly report, as Markdown (for the repository and the agent) and as
 * one self-contained HTML page (for people), in the Growth Avenue look.
 * The Markdown keeps the check's own numbers first, then the period's; the
 * HTML is the period's dashboard. Both say how many answers each number
 * rests on, and that answers vary.
 */

const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "–");
const rateText = (rate: Rate) => `${rate.named} of ${rate.answers} (${percent(rate.named, rate.answers)})`;
const usd = (value: number) => `$${value.toFixed(value < 1 ? 4 : 2)}`;
const day = (iso: string) => iso.slice(0, 10);
const signed = (value: number, digits = 0) => `${value > 0 ? "+" : value < 0 ? "−" : "±"}${Math.abs(value).toFixed(digits)}`;
const position = (value: number | null) => (value === null || value === 0 ? "–" : value.toFixed(1));
const list = (items: string[]) => new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(items);

function changeText(change: number, margin: number, clear: boolean) {
  return `${signed(change)} points, ${clear ? "more than the usual variation" : `within the usual variation (±${Math.round(margin)})`}`;
}

/** The facts the report states, as plain sentences shared by both formats. */
function headline(view: ReportView) {
  const { report, comparison } = view;
  const assistants = list([...new Set(report.assistants.filter((item) => modeOf(item.key) === reportMode(report)).map((item) => item.assistant))]);
  const lines: string[] = [];
  lines.push(
    `${report.brand.name} was named in ${rateText({ named: report.totals.named, answers: report.totals.answers })} answers from ${assistants || "no assistant"} to ${report.totals.questions} buyer question${report.totals.questions === 1 ? "" : "s"}.`,
  );
  if (comparison) {
    lines.push(
      `Last check (${day(comparison.previous.createdAt)}): ${rateText(comparison.overall.before)}. Change: ${changeText(comparison.overall.change, comparison.overall.margin, comparison.overall.clear)}.` +
        (comparison.changed ? ` Compared on ${rateText(comparison.overall.now)}: ${comparison.changed.length} question${comparison.changed.length === 1 ? "" : "s"} asked in other words, or from another country, than before ${comparison.changed.length === 1 ? "is" : "are"} left out of both.` : ""),
    );
  }
  const own = report.assistants.reduce((sum, item) => sum + item.ownSiteCited, 0);
  lines.push(own ? `Your site was cited in ${own} answer${own === 1 ? "" : "s"}.` : "No answer cited your site.");
  const rivals = report.leaderboard.filter((entry) => !entry.isSelf).slice(0, 3);
  if (rivals.length) lines.push(`Recommended most instead: ${list(rivals.map((entry) => `${entry.name} (${entry.answers})`))}.`);
  return lines;
}

function caveats(view: ReportView) {
  const labelsOf = (app: boolean) => view.report.assistants.filter((item) => (modeOf(item.key) === "app") === app).map((item) => surfaceOf(item.key)?.label ?? item.key);
  const labels = labelsOf(false);
  const seen = labelsOf(true);
  const lines = [
    ...(labels.length || !seen.length ? [`Answers come from the assistants' APIs (${labels.join("; ") || "none"}). What a person sees in each app can differ.`] : []),
    ...(seen.length ? [`Read from the product people use, through a data provider: ${seen.join("; ")}.`] : []),
    ...(view.report.mode ? [`This check asked in more than one way. The counts are of one, ${MODE_WORDS[view.report.mode]}, and never add two up; By assistant lists every assistant.`] : []),
    "Answers vary from one ask to the next. A change smaller than the margin shown is within the usual variation between two samples this size.",
    "A brand counts as recommended when the answer presents it as a provider or product the reader could choose; brands are found by a model and checked against your brand list.",
  ];
  // Google shows an AI Overview only for some searches; the rest count as not named.
  const overviews = view.report.questions.flatMap((question) => question.answers.filter((answer) => answer.surfaceKey === "google-ai-overview"));
  if (overviews.length) {
    const shown = overviews.filter((answer) => answer.text !== NO_AI_OVERVIEW).length;
    lines.push(`Google showed an AI Overview for ${shown} of ${overviews.length} searches; where it showed none, Google AI Overviews counts as not naming anyone.`);
  }
  return lines;
}

/* ---------------------------------------------------------------
   Markdown
   --------------------------------------------------------------- */

/** Words from answers and web pages, as text: no markup, links or emphasis of their own. */
const words = (text: string) => text.replace(/\s+/g, " ").trim().replace(/[\\`*_[\]<>]/g, (c) => (c === "<" ? "&lt;" : c === ">" ? "&gt;" : `\\${c}`));

const cell = (value: string | number) => String(value).replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
function table(head: string[], rows: (string | number)[][]) {
  return [`| ${head.map(cell).join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`)].join("\n");
}

function searchRows(rows: SearchRow[], before: SearchRow[] | undefined) {
  return rows.slice(0, 10).map((row) => {
    const then = before?.find((item) => item.key === row.key);
    return [row.key, row.clicks, row.impressions, percent(row.ctr, 1), row.position.toFixed(1), then ? signed(row.clicks - then.clicks) : "new"];
  });
}

/* ---------- Optional add-ons: AI visits (Google Analytics) and Bing ---------- */

const sources = (counts: Record<string, number>) =>
  Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => `${name} ${count}`)
    .join(", ");

function analyticsSummary(view: NonNullable<ReportView["analytics"]>) {
  const { now, before } = view;
  return (
    `${now.range.start} to ${now.range.end} (property ${now.property}): ${now.totals.aiSessions} of ${now.totals.sessions} visits came from AI assistants` +
    (now.totals.aiSessions ? ` (${sources(now.totals.aiSources)})` : "") +
    `; ${now.totals.views} page views in all.` +
    (before ? ` The 28 days to ${before.range.end}: ${before.totals.aiSessions} AI visits (${signed(now.totals.aiSessions - before.totals.aiSessions)}).` : "") +
    " Assistants that hide where a visit came from show up as direct, so AI visits are undercounted."
  );
}

function analyticsRows(view: NonNullable<ReportView["analytics"]>) {
  return view.now.pages
    .filter((page) => page.aiSessions || page.views)
    .slice(0, 10)
    .map((page) => {
      const then = view.before?.pages.find((item) => item.path === page.path);
      return [page.path, page.views, page.sessions, page.aiSessions, sources(page.aiSources) || "–", then ? signed(page.aiSessions - then.aiSessions) : view.before ? "new" : "–"];
    });
}

function bingSummary(view: NonNullable<ReportView["bing"]>) {
  const { now, before } = view;
  return (
    `${now.range.start} to ${now.range.end} (${now.site}): ${now.totals.clicks} clicks, ${now.totals.impressions} impressions.` +
    (before ? ` The 28 days to ${before.range.end}: ${before.totals.clicks} clicks (${signed(now.totals.clicks - before.totals.clicks)}), ${before.totals.impressions} impressions (${signed(now.totals.impressions - before.totals.impressions)}).` : "")
  );
}

function bingRows(rows: { key: string; clicks: number; impressions: number; position: number }[], before: { key: string; clicks: number }[] | undefined) {
  return rows.slice(0, 10).map((row) => {
    const then = before?.find((item) => item.key === row.key);
    return [row.key, row.clicks, row.impressions, row.position.toFixed(1), then ? signed(row.clicks - then.clicks) : before ? "new" : "–"];
  });
}

const ANALYTICS_HEAD = ["Page", "Views", "Visits started", "From AI", "Assistants", "AI vs last"];
const BING_HEAD = (first: string) => [first, "Clicks", "Impressions", "Position", "Clicks vs last"];

/* ---------- The period: every check in the last 28 days (or --period), pooled ---------- */

const tallyText = (tally: Tally) => `${tally.n} of ${tally.of} (${percent(tally.n, tally.of)})`;
const over = (d: Dashboard) => `the ${d.period.days} days to ${longDay(d.period.end)}`;

function periodFigures(d: Dashboard) {
  const out = [
    `## The last ${d.period.days} days`,
    "",
    `${d.period.checks.length} check${d.period.checks.length === 1 ? "" : "s"} in ${over(d)}, pooled: ${d.totals.answers} answers from ${list(d.totals.assistants) || "no assistant"} to ${d.totals.questions} question${d.totals.questions === 1 ? "" : "s"}` +
      (d.totals.branded.questions && !d.totals.branded.counted ? `, not counting the ${d.totals.branded.questions} that name you (named in ${d.totals.branded.named} of their ${d.totals.branded.answers} answers).` : ".") +
      (d.period.like && d.period.before
        ? ` Before: the ${d.period.days} days to ${longDay(d.period.before.end)}, on the ${d.period.like.pairs} question and assistant pairs asked in both.`
        : ` No check in the ${d.period.days} days before, so no change yet.`),
    "",
  ];
  out.push(
    table(
      ["Measure", "Now", "Before", "Change"],
      d.figures.map((figure) => [
        figure.label,
        figure.tally && figure.tally.of ? `${figure.value} (${figure.tally.n} of ${figure.tally.of})` : figure.value,
        figure.before === null ? "–" : `${figure.before}${figure.nowLike ? ` (now ${figure.nowLike} on the same)` : ""}`,
        figure.moved ? `${signed(figure.moved.change, figure.moved.unit === "places" ? 1 : 0)} ${figure.moved.unit}, ${figure.moved.clear ? "more than the usual variation" : "within the usual variation"}` : "–",
      ]),
    ),
  );
  return out;
}

/** The measures beside the headline's: ways of asking, other figures, AI Overviews, how complete the answers are. */
function periodMeasures(d: Dashboard) {
  const rows = measureRows(d);
  const change = (row: MeasureRow) => (row.change === null ? "–" : `${signed(row.change, row.unit === "places" ? 1 : 0)} ${row.unit}, ${row.clear ? "more than" : "within"} the usual variation`);
  const more = new Set(d.moreFigures.map((figure) => figure.label));
  const line = (row: MeasureRow) => [row.name, row.value, row.detail, row.before ?? "–", change(row)];
  const out = [
    "## More measures",
    "",
    table(["Measure", "Now", "It rests on", "Before", "Change"], [...(d.modes.length > 1 ? rows.filter((row) => row.group === "ways").map((row) => line({ ...row, name: `${row.mode}: ${row.name}` })) : []), ...rows.filter((row) => row.group === "figures" && more.has(row.name)).map(line), ...rows.filter((row) => row.group === "overviews").map(line)]),
    "",
    table(["Brand's measure", "Now", "It rests on"], rows.filter((row) => row.group === "brands").map((row) => [row.name, row.value, row.detail])),
  ];
  for (const [group, title] of [["countries", "By country"], ["languages", "By language"]] as const) {
    const own = rows.filter((row) => row.group === group);
    if (own.length) out.push("", `### ${title}`, "", table([group === "countries" ? "Asked from" : "Language", "Names you", "It rests on", "Before", "Change"], own.map(line)));
  }
  if (d.health.length) out.push("", "### Answers collected", "", table(["Assistant", "Collected", "It rests on"], rows.filter((row) => row.group === "health").map((row) => [row.name.replace(/: collected$/, ""), row.value, row.detail])));
  const wanted = ["Position among tracked brands", "Sentiment", "Sentiment score", "Equal-weight visibility", "Consistency", "Google's AI Overviews", "Collected"];
  out.push("", ...d.method.measures.filter((measure) => wanted.includes(measure.name)).map((measure) => `- **${measure.name}:** ${measure.text}`), ...d.method.notes.filter((note) => /^(Answers to one question move together|The figures count one way of asking)/.test(note)).map((note) => `- ${note}`));
  return out;
}

function periodTodo(d: Dashboard) {
  if (!d.todo.length) return [];
  return [
    "## What to do next",
    "",
    ...d.todo.map((item, index) => `${index + 1}. **${words(item.title)}** (${TODO_GROUPS[item.group].toLowerCase()}). ${words(item.evidence)} ${item.how}${item.command ? ` \`${item.command}\`` : ""}`),
  ];
}

function periodBrands(d: Dashboard) {
  const sentiment = d.brands.some((brand) => brand.sentiment);
  const you = d.said.find((item) => item.you);
  return [
    `## The brands, over ${over(d)}`,
    "",
    table(
      ["Brand", "Visibility", "Change", "Share of voice", "Position", "First place", "Recommended", "Site cited", ...(sentiment ? ["Sentiment"] : [])],
      d.brands.map((brand) => [
        brand.you ? `**${brand.name}** (you)` : brand.name,
        tallyText(brand.visibility),
        brand.moved ? `${signed(brand.moved.change)} points${brand.moved.clear ? "" : " (within the usual variation)"}` : "–",
        percent(brand.share, 1),
        position(brand.position),
        tallyText(brand.first),
        tallyText(brand.recommended),
        tallyText(brand.cited),
        ...(sentiment ? [brand.sentiment ? `${brand.sentiment.score} (${brand.sentiment.favourable} of ${brand.sentiment.judged})` : "–"] : []),
      ]),
    ),
    ...(d.untracked.length
      ? ["", `Recommended often, not in competitors.yaml: ${list(d.untracked.slice(0, 6).map((item) => `${words(item.name)} (${item.recommended})`))}. To track one, add its lines to competitors.yaml (\`npx answerkit competitors --add "Name"\`); to stop it being proposed, \`npx answerkit competitors --reject "Name"\`.`]
      : []),
    ...(d.aliases.length ? ["", `Spellings that look like a tracked brand: ${list(d.aliases.map((item) => `“${words(item.alias)}” for ${item.brand} (${item.answers})`))}.`] : []),
    ...(you?.points.length
      ? [
          "",
          `### What the answers say about you${you.judged ? ` (favourable in ${you.favourable} of ${you.judged} that judge you)` : ""}`,
          "",
          ...you.points.slice(0, 6).map((point) => `- **${words(point.point)}** (${point.theme}, ${point.tone}, ${point.n} ${point.n === 1 ? "answer" : "answers"})${point.quotes[0] ? `: “${words(point.quotes[0].quote)}” (${point.quotes[0].assistant})` : ""}`),
        ]
      : []),
    ...(d.reading.toned < d.reading.answers && d.reading.toned ? ["", `${d.reading.toned} of the ${d.reading.answers} answers in the period were read for tone and points; \`npx answerkit reparse\` reads the rest.`] : []),
  ];
}

/** What's new since the previous check, first. */
function periodAlerts(d: Dashboard) {
  if (!d.alerts.length) return [];
  return [
    "## New since the last check",
    "",
    ...d.alerts.map((alert) => `- **${words(alert.title)}** ${words(alert.detail)}${alert.causes.length ? ` Changed at the same time: ${words(alert.causes.join("; "))}.` : ""}`),
  ];
}

/** Each question that moved past its margin, with what changed in its answers. */
function periodMoved(d: Dashboard) {
  if (!d.period.like) return [];
  if (!d.moved.length) return ["### Questions that moved", "", "No question moved by more than the usual variation."];
  const pages = (items: { url: string; answers: number }[]) => items.map((page) => `${words(page.url)} (${page.answers})`).join(", ");
  return [
    "### Questions that moved",
    "",
    ...d.moved.flatMap((item) => {
      const evidence = [
        ...(item.newlyCited.length ? [`newly cited: ${pages(item.newlyCited)}`] : []),
        ...(item.noLongerCited.length ? [`no longer cited: ${pages(item.noLongerCited)}`] : []),
        ...(item.newlyRecommended.length ? [`newly recommended: ${words(item.newlyRecommended.join(", "))}`] : []),
        ...(item.noLongerRecommended.length ? [`no longer recommended: ${words(item.noLongerRecommended.join(", "))}`] : []),
        ...item.live.map((page) => `your page went live: ${words(page.title)} (${longDay(page.day)})`),
        ...item.models.map((change) => `the model behind ${change.assistant} changed: ${change.before.join(", ")} → ${change.now.join(", ")}`),
      ];
      return [
        `- **${words(item.text)}${item.place ? ` (${item.place})` : ""}**: ${item.before.n} of ${item.before.of} before, ${item.now.n} of ${item.now.of} now (${signed(item.change)} points, more than the usual variation).`,
        ...(evidence.length ? evidence.map((line) => `  - ${line}`) : ["  - The cause isn't visible in the answers."]),
      ];
    }),
  ];
}

/** Questions worth adding and worth pausing: proposals only. */
function periodSuggest(d: Dashboard) {
  const { add, pause } = d.suggest;
  const out: string[] = [];
  if (add.length) {
    out.push(
      "### Questions worth adding",
      "",
      "Proposals only: none is asked until you or your agent add it (`npx answerkit questions --add n`; `--reject n` and it isn't proposed again). Impressions are Google's, where a Search Console search matches.",
      "",
      ...add.map((item, index) => `${index + 1}. ${item.text ? `**${words(item.text)}**` : `*To word${item.topic ? `, on “${words(item.topic)}”` : ""}*`}${item.intent ? ` (${item.intent})` : ""}. ${words(item.evidence)}${item.impressions !== null ? ` Google impressions: ${item.impressions.toLocaleString("en")}.` : ""}`),
    );
  }
  if (pause.length) {
    const command = (n: number) => "`npx answerkit questions --pause " + n + "`";
    out.push(
      ...(out.length ? [""] : []),
      "### Worth pausing",
      "",
      ...pause.map((item, index) => `${index + 1}. **${words(item.text)}** ${words(item.evidence)}${item.perCheckUsd > 0 ? ` Pausing it saves about $${item.perCheckUsd.toFixed(2)} a check.` : ""} ${command(index + 1)}`),
    );
  }
  return out;
}

function periodGrid(d: Dashboard) {
  if (!d.grid.rows.length) return [];
  const cell = (item: { n: number; of: number }) => (item.of ? `${item.n} of ${item.of}` : "–");
  return [
    `## Questions against assistants, over ${over(d)}`,
    "",
    table(
      ["Question", ...d.grid.assistants, d.modes.length > 1 ? `All of ${MODE_WORDS[d.mode]}` : "All"],
      [
        ...d.grid.rows.map((row) => [`${row.topic ? `[${row.topic}] ` : ""}${row.text}${row.note ? ` (${row.note})` : ""}${row.branded ? " (branded)" : ""}`, ...row.cells.map(cell), cell(row.all)]),
        [d.totals.branded.questions && !d.totals.branded.counted ? "**All, without branded**" : "**All questions**", ...d.grid.totals.map(cell), cell(d.grid.all)],
      ],
    ),
  ];
}

/** Each question reworded or moved, with what it was and when it changed. */
function periodHistory(questions: Dashboard["questions"]) {
  return [
    "## Questions asked differently since",
    "",
    "Each keeps its history. Its rate starts again with the new words (or country): the two are never compared.",
    "",
    table(
      ["Question", "Asked", "Checks", "Named", ""],
      questions.flatMap(({ history }) =>
        [...history!.wordings].reverse().map((item, index) => {
          const change = history!.changes.at(-1 - index);
          return [`${words(item.text)}${item.place ? ` (${item.place})` : ""}`, `${item.first} to ${item.last}`, item.checks, `${item.you.n} of ${item.you.of}`, index === 0 ? `since ${change?.day ?? item.first}` : "earlier"];
        }),
      ),
    ),
  ];
}

function periodSources(d: Dashboard) {
  const out: string[] = [];
  if (d.sources.pages.length) {
    const named = d.sources.pages.some((page) => page.names);
    out.push(
      `## Pages AI relies on, over ${over(d)}`,
      "",
      ...(d.sources.kinds ? [`Whose pages are cited: ${d.sources.kinds.slice(0, 6).map((kind) => `${SITE_KIND_LABELS[kind.kind].toLowerCase()} ${Math.round(kind.share * 100)}%`).join(", ")}.`, ""] : []),
      table(
        ["Page", "Kind", "Answers citing it", "Of those, naming you", ...(named ? ["It names"] : [])],
        d.sources.pages.slice(0, 15).map((page) => [page.own ? `**${page.url}** (yours)` : page.url, page.kind ? PAGE_KIND_LABELS[page.kind] : "–", page.answers, page.named, ...(named ? [page.status === "refused" ? "wouldn't be read" : page.names ? page.names.join(", ") || "no tracked brand" : "–"] : [])]),
      ),
    );
  }
  out.push(...(out.length ? [""] : []), "## Where competitors are named and you aren't", "");
  if (!d.sources.read) out.push("The pages cited haven't been read yet: `npx answerkit gaps` reads the 50 cited most, free.");
  else if (!d.sources.gaps.length) out.push("No page read names a competitor without naming you.");
  else
    out.push(
      "By gap score: the competitors named in the answers citing the page that don't name you, added up (as Peec counts it).",
      "",
      table(["Page", "Kind", "Answers", "It names", "Gap score", "The move"], d.sources.gaps.slice(0, 15).map((gap) => [gap.url, PAGE_KIND_LABELS[gap.kind], gap.answers, `${gap.names.join(", ")} (not you)`, gap.score, gap.move])),
    );
  if (d.searches.rows.length) {
    out.push(
      ...(out.length ? [""] : []),
      "## The searches behind the answers",
      "",
      `${d.searches.total} searches in ${d.searches.answersWith} answers, from ${list(d.searches.answersFrom)}. Other assistants don't say what they searched.`,
      "",
      table(["Search", "Times", "From the questions", "For your site"], d.searches.rows.slice(0, 20).map((row) => [words(row.query), row.times, words(row.questions.join("; ")), row.state ? `${SEARCH_STATE_LABELS[row.state]}${row.detail ? `: ${row.detail}` : ""}` : "–"])),
    );
  }
  if (d.proposed?.length) {
    out.push(
      "",
      "## Wrong statements proposed, to check",
      "",
      "Prices, numbers and product names said about you that facts.md doesn't have, or has differently. Nothing is wrong until it's confirmed: `npx answerkit statements`.",
      "",
      table(["Assistant", "It said", "Why", "Probably from"], d.proposed.slice(0, 12).map((item) => [item.assistant, `“${words(item.says)}”`, item.why, item.source ?? "–"])),
    );
  }
  return out;
}

export function reportMarkdown(view: ReportView): string {
  const { report, comparison } = view;
  const out: string[] = [];
  out.push(`# AI visibility: ${report.brand.name}`);
  out.push("");
  out.push(`Check ${report.check.id}, started ${day(report.check.createdAt)}. ${report.totals.answers} answers counted; each question asked up to ${report.totals.samples} time${report.totals.samples === 1 ? "" : "s"} per assistant.`);
  if (report.check.status !== "done") {
    out.push("");
    out.push(`> This check isn't finished (${report.check.status}). The numbers cover the answers stored so far. Run \`npx answerkit check --yes\` to finish it.`);
  }
  const period = view.dashboard?.totals.all ? view.dashboard : null;
  if (period?.alerts.length) out.push("", ...periodAlerts(period));
  out.push("");
  out.push("## Summary");
  out.push("");
  for (const line of headline(view)) out.push(`- ${line}`);
  if (period) out.push("", ...periodFigures(period), "", ...periodMeasures(period));
  if (period?.period.like) out.push("", ...periodMoved(period));
  if (period?.todo.length) out.push("", ...periodTodo(period));

  out.push("");
  out.push("## By assistant");
  out.push("");
  out.push(
    table(
      ["Assistant", "Answers", "Named", "Share", "Average position", "Your site cited", ...(comparison ? ["Last check"] : [])],
      report.assistants.map((item) => {
        const before = comparison?.assistants.find((entry) => entry.key === item.key)?.before;
        return [
          item.assistant,
          item.answers,
          item.named,
          percent(item.named, item.answers),
          position(item.avgPosition),
          item.ownSiteCited,
          ...(comparison ? [before ? rateText(before) : "not asked"] : []),
        ];
      }),
    ),
  );

  out.push("");
  out.push("## By question");
  out.push("");
  out.push(
    table(
      ["Question", "Named", ...(comparison ? ["Last check"] : [])],
      report.questions.map((question) => {
        const before = comparison?.questions.find((entry) => entry.id === question.id)?.before;
        return [`${question.text}${question.market ? ` (${placeName(question.market)})` : ""}`, `${question.named} of ${question.total}`, ...(comparison ? [before ? `${before.named} of ${before.answers}` : comparison.changed?.some((item) => item.id === question.id) ? "asked differently" : "new"] : [])];
      }),
    ),
  );
  if (period?.grid.rows.length) out.push("", ...periodGrid(period));
  const reworded = period?.questions.filter((question) => question.history) ?? [];
  if (reworded.length) out.push("", ...periodHistory(reworded));
  if (period && (period.suggest.add.length || period.suggest.pause.length)) out.push("", ...periodSuggest(period));

  out.push("");
  out.push("## Who AI recommends");
  out.push("");
  if (report.leaderboard.length) {
    out.push(
      table(
        ["#", "Brand", "Answers", "Share", "Average rank", ...(comparison ? ["Last check"] : [])],
        report.leaderboard.slice(0, 15).map((entry, index) => {
          const before = comparison?.leaderboard.find((item) => item.name.toLowerCase() === entry.name.toLowerCase());
          return [
            index + 1,
            entry.isSelf ? `**${entry.name}** (you)` : entry.name,
            entry.answers,
            percent(entry.share, 1),
            position(entry.avgPosition),
            ...(comparison ? [before?.before === null || before?.before === undefined ? "new" : before.before] : []),
          ];
        }),
      ),
    );
    const dropped = comparison?.leaderboard.filter((item) => item.now === 0 && item.before) ?? [];
    if (dropped.length) out.push("", `No longer recommended: ${list(dropped.map((item) => `${item.name} (${item.before} before)`))}.`);
  } else {
    out.push("No brand was recommended in the counted answers.");
  }
  if (period?.brands.length) out.push("", ...periodBrands(period));

  out.push("");
  out.push("## Sites AI relies on");
  out.push("");
  if (report.sites.length) {
    out.push(table(["Site", "Answers citing it"], report.sites.slice(0, 15).map((site) => [site.isOwn ? `**${site.domain}** (yours)` : site.domain, site.answers])));
    if (comparison?.sites.added.length) out.push("", `New in the top 15: ${comparison.sites.added.join(", ")}.`);
    if (comparison?.sites.dropped.length) out.push("", `Gone from the top 15: ${comparison.sites.dropped.join(", ")}.`);
  } else {
    out.push("No answer cited a page.");
  }
  const sourced = period ? periodSources(period) : [];
  if (sourced.length) out.push("", ...sourced);

  out.push("");
  out.push("## Wrong statements");
  out.push("");
  if (view.statements === null) {
    out.push("Not reviewed yet. Ask your agent to check the answers that name you against facts.md (the answerkit-tracking skill).");
  } else if (!view.statements.length) {
    out.push("Reviewed: no answer said anything about you that the fact base contradicts.");
  } else {
    for (const statement of view.statements) {
      out.push(`- **${statement.assistant}** (${statement.kind}), asked "${words(statement.question)}": "${words(statement.says)}" Fact base: ${statement.fact} (answer ${statement.answer})`);
    }
  }

  if (view.search) {
    const { now, before } = view.search;
    out.push("");
    out.push("## Google Search");
    out.push("");
    out.push(
      `${now.range.start} to ${now.range.end} (${now.property}): ${now.totals.clicks} clicks, ${now.totals.impressions} impressions, ${percent(now.totals.ctr, 1)} click rate, average position ${now.totals.position.toFixed(1)}.` +
        (before ? ` The 28 days to ${before.range.end}: ${before.totals.clicks} clicks (${signed(now.totals.clicks - before.totals.clicks)}), ${before.totals.impressions} impressions (${signed(now.totals.impressions - before.totals.impressions)}).` : ""),
    );
    if (now.pages.length) {
      out.push("", "Top pages:", "", table(["Page", "Clicks", "Impressions", "Click rate", "Position", "Clicks vs last"], searchRows(now.pages, before?.pages)));
    }
    if (now.queries.length) {
      out.push("", "Top searches:", "", table(["Search", "Clicks", "Impressions", "Click rate", "Position", "Clicks vs last"], searchRows(now.queries, before?.queries)));
    }
  }

  if (view.analytics) {
    out.push("", "## AI visits (Google Analytics)", "", analyticsSummary(view.analytics));
    const rows = analyticsRows(view.analytics);
    if (rows.length) out.push("", table(ANALYTICS_HEAD, rows));
  }

  if (view.bing) {
    const { now, before } = view.bing;
    out.push("", "## Bing", "", bingSummary(view.bing));
    if (now.pages.length) out.push("", "Top pages:", "", table(BING_HEAD("Page"), bingRows(now.pages, before?.pages)));
    if (now.queries.length) out.push("", "Top searches:", "", table(BING_HEAD("Search"), bingRows(now.queries, before?.queries)));
  }

  if (view.published?.length) {
    out.push("");
    out.push("## Published pages");
    out.push("");
    out.push(
      table(
        ["Page", "Question", "Before", "Re-check", "After"],
        view.published.flatMap((item) =>
          item.before.map((before) => {
            const after = resultOf(item.after, before);
            return [
              item.piece,
              before.question,
              before.total ? `${before.named} of ${before.total}` : "not asked",
              `${item.weeks} weeks (${item.due})`,
              after ? `${after.named} of ${after.total}` : item.changed?.includes(before.question) ? "asked differently since" : item.state === "due" ? "due" : "upcoming",
            ];
          }),
        ),
      ),
    );
  }

  if (view.trend.length > 1) {
    out.push("");
    out.push("## Trend");
    out.push("");
    out.push(table(["Check", "Answers", "Named", "Share"], view.trend.map((point) => [point.label, point.answers, point.named, percent(point.named, point.answers)])));
  }

  out.push("");
  out.push("## Cost");
  out.push("");
  out.push(
    `${usd(view.spend.total)} for this check: ${usd(view.spend.answers)} for answers, ${usd(view.spend.extraction)} for finding brands` +
      (view.spend.unrecorded ? `, and up to ${usd(view.spend.unrecorded)} for calls cut off before their cost was recorded.` : "."),
  );

  out.push("");
  out.push("## About these numbers");
  out.push("");
  for (const line of caveats(view)) out.push(`- ${line}`);
  if (view.damaged) out.push(`- ${view.damaged} stored line(s) couldn't be read (a write cut off by a crash) and are left out.`);
  out.push("");
  out.push(`${BRAND.credit} · generated ${view.generatedAt.slice(0, 16).replace("T", " ")} UTC`);
  if (view.offer) out.push("", `${view.offer.text}: ${view.offer.link} · or have us do it: ${view.offer.talk}`);
  out.push("");
  return out.join("\n");
}


/* ---------------------------------------------------------------
   HTML: the dashboard, one file, nothing fetched, readable with
   scripts off; and the one-page summary for email and hosted.
   --------------------------------------------------------------- */

export function reportHtml(view: ReportView): string {
  return dashboardHtml(view.dashboard, view.offer);
}

export function reportSummaryHtml(view: ReportView): string {
  return summaryHtml(view.dashboard, view.offer);
}
