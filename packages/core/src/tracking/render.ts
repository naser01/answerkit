import fs from "node:fs";
import { BRAND, COLORS, tokensCss, WORDMARK } from "../brand.ts";
import { NO_AI_OVERVIEW } from "../providers/dataforseo.ts";
import { SURFACES } from "../surfaces.ts";
import type { Rate } from "./report.ts";
import type { SearchRow } from "./search-console.ts";
import type { ReportView } from "./view.ts";

/**
 * The weekly report, as Markdown (for the repository and the agent) and as
 * one self-contained HTML page (for people), in the Growth Avenue look.
 * Both say how many answers each number rests on, and that answers vary.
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
  const assistants = list([...new Set(report.assistants.map((item) => item.assistant))]);
  const lines: string[] = [];
  lines.push(
    `${report.brand.name} was named in ${rateText({ named: report.totals.named, answers: report.totals.answers })} answers from ${assistants || "no assistant"} to ${report.totals.questions} buyer question${report.totals.questions === 1 ? "" : "s"}.`,
  );
  if (comparison) {
    lines.push(
      `Last check (${day(comparison.previous.createdAt)}): ${rateText(comparison.overall.before)}. Change: ${changeText(comparison.overall.change, comparison.overall.margin, comparison.overall.clear)}.`,
    );
  }
  const own = report.assistants.reduce((sum, item) => sum + item.ownSiteCited, 0);
  lines.push(own ? `Your site was cited in ${own} answer${own === 1 ? "" : "s"}.` : "No answer cited your site.");
  const rivals = report.leaderboard.filter((entry) => !entry.isSelf).slice(0, 3);
  if (rivals.length) lines.push(`Recommended most instead: ${list(rivals.map((entry) => `${entry.name} (${entry.answers})`))}.`);
  return lines;
}

function caveats(view: ReportView) {
  const labels = view.report.assistants.map((item) => SURFACES[item.key]?.label ?? item.key);
  const lines = [
    `Answers come from the assistants' APIs (${labels.join("; ") || "none"}). What a person sees in each app can differ.`,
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
  out.push("");
  out.push("## Summary");
  out.push("");
  for (const line of headline(view)) out.push(`- ${line}`);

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
        return [question.text, `${question.named} of ${question.total}`, ...(comparison ? [before ? `${before.named} of ${before.answers}` : "new"] : [])];
      }),
    ),
  );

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

  out.push("");
  out.push("## Wrong statements");
  out.push("");
  if (view.statements === null) {
    out.push("Not reviewed yet. Ask your agent to check the answers that name you against facts.md (the answerkit-tracking skill).");
  } else if (!view.statements.length) {
    out.push("Reviewed: no answer said anything about you that the fact base contradicts.");
  } else {
    for (const statement of view.statements) {
      out.push(`- **${statement.assistant}** (${statement.kind}), asked "${statement.question}": "${statement.says}" Fact base: ${statement.fact} (answer ${statement.answer})`);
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
            const after = item.after?.find((result) => result.question === before.question);
            return [
              item.piece,
              before.question,
              before.total ? `${before.named} of ${before.total}` : "not asked",
              `${item.weeks} weeks (${item.due})`,
              after ? `${after.named} of ${after.total}` : item.state === "due" ? "due" : "upcoming",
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
   HTML: one file, no outside requests, light-first.
   --------------------------------------------------------------- */

const escape = (value: string | number) =>
  String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

function htmlTable(head: string[], rows: string[][], numeric: number[] = []) {
  const th = head.map((label, index) => `<th${numeric.includes(index) ? ' class="n"' : ""}>${escape(label)}</th>`).join("");
  const body = rows
    .map((row) => `<tr>${row.map((value, index) => `<td${numeric.includes(index) ? ' class="n"' : ""}>${value}</td>`).join("")}</tr>`)
    .join("");
  return `<div class="scroll"><table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function bar(part: number, whole: number) {
  const width = whole ? Math.round((part / whole) * 100) : 0;
  return `<span class="bar" aria-hidden="true"><span style="width:${width}%"></span></span>`;
}

function wordmark() {
  try {
    return `<img class="wordmark" alt="${escape(BRAND.maker)}" width="130" height="29" src="data:image/png;base64,${fs.readFileSync(WORDMARK.onLight).toString("base64")}">`;
  } catch {
    return `<span class="wordmark-text">${escape(BRAND.maker)}</span>`;
  }
}

const STYLE = `
*{box-sizing:border-box}
body{margin:0;background:var(--color-porcelain);color:var(--color-obsidian);font:16px/1.55 var(--font-sans);-webkit-text-size-adjust:100%}
main{max-width:960px;margin:0 auto;padding:32px 16px 64px}
header{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:32px;flex-wrap:wrap}
.wordmark{height:24px;width:auto;display:block}
.kicker{font:500 13px/1.4 var(--font-mono);color:var(--color-ink-muted);letter-spacing:.02em}
h1{font-size:clamp(28px,5vw,44px);line-height:1.1;letter-spacing:-.02em;margin:0 0 12px;font-weight:600}
h2{font-size:20px;letter-spacing:-.01em;margin:40px 0 12px;font-weight:600}
p{margin:0 0 12px}
.lede{color:var(--color-ink-soft);max-width:70ch}
.mark{background:var(--color-signal);color:var(--color-obsidian);padding:0 .2em;border-radius:2px}
.notice{background:var(--color-paper);border:1px solid var(--color-stone);border-left:4px solid var(--color-signal);padding:12px 16px;border-radius:6px;margin:16px 0}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:24px 0}
.tile{background:var(--color-paper);border:1px solid var(--color-stone);border-radius:10px;padding:16px}
.tile b{display:block;font-size:32px;line-height:1.1;letter-spacing:-.02em}
.tile span{color:var(--color-ink-muted);font-size:14px}
ul.lines{padding-left:20px;margin:0}
ul.lines li{margin:4px 0}
.scroll{overflow-x:auto;border:1px solid var(--color-stone);border-radius:10px;background:var(--color-paper)}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:left;padding:8px 12px;border-bottom:1px solid var(--color-stone);vertical-align:top}
tr:last-child td{border-bottom:0}
th{font:500 12px/1.4 var(--font-mono);color:var(--color-ink-muted);text-transform:uppercase;letter-spacing:.04em;white-space:nowrap}
.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.you{background:color-mix(in srgb,var(--color-signal) 35%,transparent)}
.bar{display:inline-block;width:64px;height:6px;border-radius:3px;background:var(--color-stone);margin-left:8px;vertical-align:middle;overflow:hidden}
.bar span{display:block;height:100%;background:var(--color-cobalt)}
.muted{color:var(--color-ink-muted)}
a{color:var(--color-cobalt)}
footer{margin-top:48px;color:var(--color-ink-muted);font-size:13px}
@media print{body{background:#fff}.scroll{overflow:visible}}
`;

export function reportHtml(view: ReportView): string {
  const { report, comparison } = view;
  const rate = percent(report.totals.named, report.totals.answers);
  const own = report.assistants.reduce((sum, item) => sum + item.ownSiteCited, 0);
  const parts: string[] = [];

  parts.push(`<header>${wordmark()}<span class="kicker">${escape(`Check ${report.check.id} · ${day(report.check.createdAt)}`)}</span></header>`);
  parts.push(`<p class="kicker">AI visibility report</p><h1>${escape(report.brand.name)}</h1>`);
  parts.push(`<p class="lede">${headline(view).map(escape).join(" ")}</p>`);
  if (report.check.status !== "done") {
    parts.push(`<p class="notice">This check isn't finished (${escape(report.check.status)}). The numbers cover the answers stored so far.</p>`);
  }
  parts.push(
    `<div class="tiles">` +
      `<div class="tile"><b><span class="mark">${escape(rate)}</span></b><span>of ${report.totals.answers} answers name you</span></div>` +
      (comparison
        ? `<div class="tile"><b>${escape(signed(comparison.overall.change))}</b><span>points since ${escape(day(comparison.previous.createdAt))}${comparison.overall.clear ? "" : " (within the usual variation)"}</span></div>`
        : "") +
      `<div class="tile"><b>${own}</b><span>answers cite your site</span></div>` +
      `<div class="tile"><b>${report.totals.questions}</b><span>buyer questions, up to ${report.totals.samples}× per assistant</span></div>` +
      `</div>`,
  );

  parts.push(`<h2>By assistant</h2>`);
  parts.push(
    htmlTable(
      ["Assistant", "Answers", "Named", "Average position", "Your site cited", ...(comparison ? ["Last check"] : [])],
      report.assistants.map((item) => {
        const before = comparison?.assistants.find((entry) => entry.key === item.key)?.before;
        return [
          `${escape(item.assistant)}<div class="muted">${escape(item.label)}</div>`,
          String(item.answers),
          `${item.named} (${percent(item.named, item.answers)})${bar(item.named, item.answers)}`,
          position(item.avgPosition),
          String(item.ownSiteCited),
          ...(comparison ? [before ? escape(rateText(before)) : "not asked"] : []),
        ];
      }),
      [1, 2, 3, 4, 5],
    ),
  );

  parts.push(`<h2>By question</h2>`);
  parts.push(
    htmlTable(
      ["Question", "Named", ...(comparison ? ["Last check"] : [])],
      report.questions.map((question) => {
        const before = comparison?.questions.find((entry) => entry.id === question.id)?.before;
        return [
          escape(question.text),
          `${question.named} of ${question.total}${bar(question.named, question.total)}`,
          ...(comparison ? [before ? `${before.named} of ${before.answers}` : "new"] : []),
        ];
      }),
      [1, 2],
    ),
  );

  parts.push(`<h2>Who AI recommends</h2>`);
  parts.push(
    report.leaderboard.length
      ? htmlTable(
          ["#", "Brand", "Answers", "Share", "Average rank", ...(comparison ? ["Last check"] : [])],
          report.leaderboard.slice(0, 15).map((entry, index) => {
            const before = comparison?.leaderboard.find((item) => item.name.toLowerCase() === entry.name.toLowerCase());
            return [
              String(index + 1),
              entry.isSelf ? `<span class="mark">${escape(entry.name)}</span> (you)` : escape(entry.name),
              String(entry.answers),
              percent(entry.share, 1),
              position(entry.avgPosition),
              ...(comparison ? [before?.before === null || before?.before === undefined ? "new" : String(before.before)] : []),
            ];
          }),
          [0, 2, 3, 4, 5],
        )
      : `<p class="muted">No brand was recommended in the counted answers.</p>`,
  );

  parts.push(`<h2>Sites AI relies on</h2>`);
  parts.push(
    report.sites.length
      ? htmlTable(
          ["Site", "Answers citing it"],
          report.sites.slice(0, 15).map((site) => [site.isOwn ? `<span class="mark">${escape(site.domain)}</span> (yours)` : escape(site.domain), String(site.answers)]),
          [1],
        ) +
          (comparison?.sites.added.length ? `<p class="muted">New in the top 15: ${escape(comparison.sites.added.join(", "))}.</p>` : "") +
          (comparison?.sites.dropped.length ? `<p class="muted">Gone from the top 15: ${escape(comparison.sites.dropped.join(", "))}.</p>` : "")
      : `<p class="muted">No answer cited a page.</p>`,
  );

  parts.push(`<h2>Wrong statements</h2>`);
  if (view.statements === null) {
    parts.push(`<p class="muted">Not reviewed yet: your agent checks the answers that name you against your fact base.</p>`);
  } else if (!view.statements.length) {
    parts.push(`<p>Reviewed: no answer said anything about you that your fact base contradicts.</p>`);
  } else {
    parts.push(
      htmlTable(
        ["Assistant", "It said", "Your fact base", "Kind"],
        view.statements.map((statement) => [
          `${escape(statement.assistant)}<div class="muted">${escape(statement.question)}</div>`,
          `“${escape(statement.says)}”`,
          escape(statement.fact),
          escape(statement.kind),
        ]),
      ),
    );
  }

  if (view.search) {
    const { now, before } = view.search;
    parts.push(`<h2>Google Search</h2>`);
    parts.push(
      `<p>${escape(`${now.range.start} to ${now.range.end}: ${now.totals.clicks} clicks, ${now.totals.impressions} impressions, ${percent(now.totals.ctr, 1)} click rate, average position ${now.totals.position.toFixed(1)}.`)}` +
        (before ? escape(` Previous 28 days: ${before.totals.clicks} clicks, ${before.totals.impressions} impressions.`) : "") +
        `</p>`,
    );
    const rows = (items: SearchRow[], previous?: SearchRow[]) =>
      searchRows(items, previous).map((row) => row.map((value) => escape(String(value))));
    if (now.pages.length) parts.push(htmlTable(["Page", "Clicks", "Impressions", "Click rate", "Position", "Clicks vs last"], rows(now.pages, before?.pages), [1, 2, 3, 4, 5]));
    if (now.queries.length) parts.push(`<p></p>` + htmlTable(["Search", "Clicks", "Impressions", "Click rate", "Position", "Clicks vs last"], rows(now.queries, before?.queries), [1, 2, 3, 4, 5]));
  }

  if (view.analytics) {
    parts.push(`<h2>AI visits (Google Analytics)</h2>`, `<p>${escape(analyticsSummary(view.analytics))}</p>`);
    const rows = analyticsRows(view.analytics).map((row) => row.map((value) => escape(String(value))));
    if (rows.length) parts.push(htmlTable(ANALYTICS_HEAD, rows, [1, 2, 3, 5]));
  }

  if (view.bing) {
    const { now, before } = view.bing;
    parts.push(`<h2>Bing</h2>`, `<p>${escape(bingSummary(view.bing))}</p>`);
    const rows = (items: typeof now.pages, previous?: typeof now.pages) => bingRows(items, previous).map((row) => row.map((value) => escape(String(value))));
    if (now.pages.length) parts.push(htmlTable(BING_HEAD("Page"), rows(now.pages, before?.pages), [1, 2, 3, 4]));
    if (now.queries.length) parts.push(`<p></p>` + htmlTable(BING_HEAD("Search"), rows(now.queries, before?.queries), [1, 2, 3, 4]));
  }

  if (view.published?.length) {
    parts.push(`<h2>Published pages</h2>`);
    parts.push(
      htmlTable(
        ["Page", "Question", "Before", "Re-check", "After"],
        view.published.flatMap((item) =>
          item.before.map((before) => {
            const after = item.after?.find((result) => result.question === before.question);
            return [
              escape(item.piece),
              escape(before.question),
              before.total ? `${before.named} of ${before.total}` : "not asked",
              escape(`${item.weeks} weeks (${item.due})`),
              after ? `${after.named} of ${after.total}` : item.state === "due" ? "due" : "upcoming",
            ];
          }),
        ),
      ),
    );
  }

  if (view.trend.length > 1) {
    parts.push(`<h2>Trend</h2>`);
    parts.push(
      htmlTable(
        ["Check", "Answers", "Named"],
        view.trend.map((point) => [escape(point.label), String(point.answers), `${point.named} (${percent(point.named, point.answers)})${bar(point.named, point.answers)}`]),
        [1, 2],
      ),
    );
  }

  parts.push(`<h2>About these numbers</h2>`);
  parts.push(`<ul class="lines">${caveats(view).map((line) => `<li>${escape(line)}</li>`).join("")}<li>${escape(`This check cost ${usd(view.spend.total)}.`)}</li></ul>`);
  parts.push(
    `<footer>${escape(BRAND.credit)} · generated ${escape(view.generatedAt.slice(0, 16).replace("T", " "))} UTC` +
      (view.offer ? `<br>${escape(view.offer.text)}: <a href="${escape(view.offer.link)}">see the plans</a> · <a href="${escape(view.offer.talk)}">or have us do it</a>` : "") +
      `</footer>`,
  );

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="${COLORS.porcelain}">
<title>${escape(`AI visibility: ${report.brand.name}, ${day(report.check.createdAt)}`)}</title>
<style>
${tokensCss()}${STYLE}</style>
</head>
<body>
<main>
${parts.join("\n")}
</main>
</body>
</html>
`;
}
