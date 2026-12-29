/**
 * Visibility, natively: the portal's screens say what the
 * kit's own report says, and change a workspace exactly as the kit's own
 * commands do.
 *
 * 1. The Summary against the kit's report. A temporary Starter account's
 *    workspace holds the kit's four-check fixture (the one its dashboard
 *    test uses: three brands, two assistants, three questions, one with
 *    `&` and `<` in it). For several choices of check, period, assistant
 *    and topic, what the Summary shows (summaryOf) must equal the kit's
 *    own report for the same choice (`loadView`, as `answerkit report`
 *    draws it), and every word of each figure must stand in the kit's own
 *    page for it. Then the same on a copy of a real workspace
 *    (the one here with the most checks), or of the kit's example.
 *    And on a workspace asked in the apps, through the API
 *    and from memory, from two countries in two languages, with Google
 *    showing an AI Overview for some searches only, answers that failed
 *    and a name nobody could tell: six choices of period, assistant, way
 *    of asking and country, every new figure word for word. Then
 *    Settings → Assistants and Usage, against the kit's own counts; what
 *    the month cost goes to staff and to nobody else.
 * 2. The printable copy, the five CSV files and the question addresses.
 * 3. Each answer to what the report proposes, through the portal and
 *    through the kit's own functions on a twin: track a brand, not a
 *    competitor, same brand, different brands, add a question, not a
 *    question, pause, keep asking, a wrong statement confirmed, a right
 *    one, a kind corrected, and taking an answer back. After each, every
 *    file of the two workspaces must be byte for byte the same; what the
 *    kit refuses is refused and changes nothing; the database records who
 *    did each; the next view draws afresh.
 * 4. Who may: a viewer reads but may not answer; another brand's
 *    account sees nothing (the actions themselves: test:isolation).
 * 5. A share link made before the portal's own screens (a row as the old report page wrote
 *    it) still opens, and one made from the share panel too.
 *
 * Everything in the database is rolled back; the workspaces are deleted.
 *
 *   npm run test:visibility
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";
const { workspacesRoot } = await import("../workspaces.ts");
const { copyExample } = await import("./example.ts");
// The real workspaces (one is copied for part 1), before this run's own folder takes their place.
const REAL_ROOT = workspacesRoot();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-visibility-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);

const kit = await import("@answerkit/core");
type CheckRun = import("@answerkit/core").CheckRun;
type AnswerRecord = import("@answerkit/core").AnswerRecord;
type ExtractionRecord = import("@answerkit/core").ExtractionRecord;
type MentionRecord = import("@answerkit/core").MentionRecord;
type TrackedBrand = import("@answerkit/core").TrackedBrand;
type Dashboard = import("@answerkit/core").Dashboard;
const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const visibility = await import("../visibility.ts");
type VisibilityAsked = import("../visibility.ts").VisibilityAsked;
const drafts = await import("../drafts.ts");
const tracking = await import("../tracking.ts");
const plans = await import("../plans.ts");
const usage = await import("../usage.ts");
const billing = await import("../billing.ts");

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2400).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
class Done extends Error {}
const json = (value: unknown) => JSON.stringify(value);
const esc = kit.chartEscape;

/* ---------- The kit's four-check fixture (packages/core/test/tracking-dashboard.test.ts) ---------- */

const S1 = "openai-luna-web"; // ChatGPT
const S2 = "or-perplexity-sonar"; // Perplexity
const BRANDS: TrackedBrand[] = [
  { name: "Acme", aliases: [], domains: ["acme.example"], role: "self" },
  { name: "Bolt", aliases: [], domains: ["bolt.example"], role: "competitor" },
  { name: "Crate", aliases: [], domains: [], role: "competitor" },
];
const Q = {
  q1: { id: "q-1", text: "Which tool should I use?", intent: "recommendation", language: "en" },
  q2: { id: "q-2", text: "Is Acme any good?", intent: "evaluation", language: "en" },
  q3: { id: "q-3", text: "Best tool for teams & <crews>?", intent: "recommendation", language: "en" },
};
const TOPIC = { q1: "Choosing", q2: "Reputation", q3: "Teams" } as const;
// Asked by no check yet: with them questions.yaml holds one question fewer than the plan asks a check.
const LATER_TEXTS = [
  "Which tool is easiest to set up?",
  "What does a team plan cost?",
  "Is there a free tool for small teams?",
  "Which tool works offline?",
  "Which tool has the best support?",
  "What do teams switch to from Bolt?",
];
let LATER = LATER_TEXTS;

type Spec = {
  q: keyof typeof Q;
  s: string;
  attempt?: number;
  named: boolean;
  mentions: [string, boolean, MentionRecord["kind"]?][];
  text?: string;
  cites?: string[];
  searches?: { queries: string[]; sources: string[] }[];
};

function makeCheck(id: string, createdAt: string, specs: Spec[]) {
  const questions = Object.values(Q);
  // What the check asked (the fixture's own plan is empty; the portal offers the assistants a check asked).
  const plan: CheckRun["plan"] = [];
  for (const spec of specs) {
    let item = plan.find((entry) => entry.surface === spec.s);
    if (!item) plan.push((item = { surface: spec.s, attempts: 1, questions: [] }));
    item.attempts = Math.max(item.attempts, spec.attempt ?? 1);
    if (!item.questions.includes(Q[spec.q].id)) item.questions.push(Q[spec.q].id);
  }
  const run: CheckRun = { format: kit.CHECK_FORMAT, id, label: id, createdAt, finishedAt: createdAt, status: "done", notes: null, extractModel: "gpt-5.6-luna", brands: BRANDS, questions, plan };
  const answers: AnswerRecord[] = [];
  const extractions: ExtractionRecord[] = [];
  specs.forEach((spec, index) => {
    const question = Q[spec.q];
    const job = `${spec.s}/${question.id}/${spec.attempt ?? 1}`;
    answers.push({
      call: `a-${id}-${index}`,
      job,
      question: question.id,
      surface: spec.s,
      attempt: spec.attempt ?? 1,
      at: createdAt,
      model: spec.s === S1 ? "gpt-5.6-luna" : "perplexity/sonar",
      text: spec.text ?? `${spec.mentions.map(([name]) => name).join(", ")}.`,
      citations: (spec.cites ?? []).map((url) => ({ url, domain: new URL(url).hostname, title: null })),
      usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      searchCalls: 0,
      costUsd: 0.01,
      costSource: "estimate",
      latencyMs: 1,
      ...(spec.searches ? { raw: { provider: "openai", searches: spec.searches } } : {}),
    });
    const mentions: MentionRecord[] = spec.mentions.map(([name, recommended, kind]) => {
      const brand = BRANDS.find((item) => kit.nameKey(item.name) === kit.nameKey(name));
      return { name, key: kit.nameKey(name), kind: kind ?? "software", recommended, brand: brand?.name ?? null, role: brand?.role ?? null, snippet: "" };
    });
    extractions.push({ call: `x-${id}-${index}`, job, at: createdAt, model: "gpt-5.6-luna", costUsd: 0.001, named: spec.named, position: null, mentions });
  });
  return { run, answers, extractions };
}

// With the report for 1 December and 28 days, the period is c2 and c3; the period before, c1. c0 is only on the trend line.
const CHECKS = [
  makeCheck("2026-09-01", "2026-09-01T09:00:00.000Z", [{ q: "q1", s: S1, named: false, mentions: [["Bolt", true]] }]),
  makeCheck("2026-10-27", "2026-10-27T09:00:00.000Z", [
    { q: "q1", s: S1, attempt: 1, named: true, mentions: [["Bolt", true], ["Acme", true]] },
    { q: "q1", s: S1, attempt: 2, named: false, mentions: [["Bolt", true]] },
    { q: "q2", s: S1, named: true, mentions: [["Acme", true]] },
  ]),
  makeCheck("2026-11-10", "2026-11-10T09:00:00.000Z", [
    { q: "q1", s: S1, named: true, mentions: [["Acme", true], ["Bolt", true]], searches: [{ queries: ["Best tool"], sources: [] }] },
    { q: "q1", s: S2, named: false, mentions: [["Crate", true], ["Dyno", true]], cites: ["https://review.example/r"] },
    { q: "q3", s: S1, named: true, mentions: [["Bolt", true], ["Crate", false], ["Acme", true]], cites: ["https://acme.example/page"] },
    { q: "q2", s: S1, named: true, mentions: [["Acme", true]] },
  ]),
  makeCheck("2026-12-01", "2026-12-01T09:00:00.000Z", [
    {
      q: "q1",
      s: S1,
      attempt: 1,
      named: true,
      mentions: [["Acme", true]],
      text: 'Acme first. <script>alert(1)</script> <img src=x onerror=alert(2)> [see this](javascript:alert(3)) **Bold** =HYPERLINK("http://x.example")',
      cites: ["https://acme.example/a"],
      searches: [{ queries: ["best tool", "acme reviews"], sources: ["https://acme.example/a", "https://bolt.example/y"] }],
    },
    { q: "q1", s: S1, attempt: 2, named: false, mentions: [["Bolt", true]], text: "Bolt, or Crate." },
    { q: "q1", s: S2, named: true, mentions: [], text: "Acme is fine." },
    { q: "q3", s: S2, named: false, mentions: [["Bolt", true], ["Dyno", true]], cites: ["https://bolt.example/x"] },
    { q: "q2", s: S1, named: true, mentions: [["Acme", true]] },
  ]),
];
const NOW = new Date("2026-12-01T10:00:00.000Z");
const LATEST = "2026-12-01";

async function prepare(dir: string) {
  kit.initWorkspace(dir, { site: "https://acme.example" });
  const profile = kit.loadWorkspace(dir).profile;
  kit.writeProfile(dir, { ...profile, name: "Acme", aliases: [], site: "https://acme.example", domains: ["acme.example"] });
  kit.writeQuestions(dir, [
    ...(Object.keys(Q) as (keyof typeof Q)[]).map((key) => ({ text: Q[key].text, intent: Q[key].intent === "recommendation" ? ("recommendation" as const) : null, language: null, source: "test", paused: false, topic: TOPIC[key] })),
    ...LATER.map((text) => ({ text, intent: null, language: null, source: "test", paused: false, topic: null })),
  ]);
  kit.writeCompetitors(dir, [
    { name: "Bolt", aliases: [], domains: ["bolt.example"], source: "test" },
    { name: "Crate", aliases: [], domains: [], source: "test" },
  ]);
  const store = new kit.FileCheckStore(dir);
  for (const item of CHECKS) {
    await store.saveCheck(item.run);
    for (const answer of item.answers) await store.addAnswer(item.run.id, answer);
    for (const extraction of item.extractions) await store.addExtraction(item.run.id, extraction);
  }
}

/* ---------- A workspace asked in every way, from two countries ---------- */

const APP = "chatgpt-app";
const OVERVIEW = "google-ai-overview";
const MEMORY = "openai-luna-memory";
const US: import("@answerkit/core").Market = { country: "US", region: null, city: null, language: "en" };
const FR: import("@answerkit/core").Market = { country: "FR", region: null, city: null, language: "fr" };
const W = {
  us: { id: "q-us", text: "Which tool should I use?", intent: "recommendation", language: "en", market: US },
  fr: { id: "q-fr", text: "Quel outil choisir ?", intent: "recommendation", language: "fr", market: FR },
};

/** Two checks: the period before (1 November) and the period (20 November and 1 December). Every answer costs a cent, and its reading a tenth. */
async function prepareWays(dir: string) {
  kit.initWorkspace(dir, { site: "https://acme.example" });
  const profile = kit.loadWorkspace(dir).profile;
  kit.writeProfile(dir, { ...profile, name: "Acme", aliases: [], site: "https://acme.example", domains: ["acme.example"] });
  kit.writeQuestions(dir, Object.values(W).map((question) => ({ text: question.text, intent: "recommendation" as const, language: question.language, source: "test", paused: false, topic: "Choosing" })));
  kit.writeCompetitors(dir, [{ name: "Bolt", aliases: [], domains: ["bolt.example"], source: "test" }]);
  const store = new kit.FileCheckStore(dir);
  const brands = BRANDS.filter((item) => item.name !== "Crate");
  type Row = [surface: string, question: keyof typeof W, attempt: number, names: string[] | "none" | "failed" | "unsure"];
  const make = async (id: string, at: string, rows: Row[]) => {
    const plan: CheckRun["plan"] = [];
    for (const [surface, question, attempt] of rows) {
      let item = plan.find((entry) => entry.surface === surface);
      if (!item) plan.push((item = { surface, attempts: 1, questions: [] }));
      item.attempts = Math.max(item.attempts, attempt);
      if (!item.questions.includes(W[question].id)) item.questions.push(W[question].id);
    }
    await store.saveCheck({ format: kit.CHECK_FORMAT, id, label: id, createdAt: at, finishedAt: at, status: "done", notes: null, extractModel: "gpt-5.6-luna", brands, questions: Object.values(W), plan });
    for (const [index, [surface, question, attempt, names]] of rows.entries()) {
      const job = `${surface}/${W[question].id}/${attempt}`;
      const call = `a-${id}-${index}`;
      if (names === "failed") {
        await store.addFailure(id, { call, job, at, stage: "answer", error: "The provider answered 500", final: true });
        continue;
      }
      const listed = Array.isArray(names) ? names : [];
      const market = surface === MEMORY ? {} : { market: W[question].market };
      await store.addAnswer(id, {
        call, job, question: W[question].id, surface, attempt, at, model: surface, text: names === "none" ? kit.NO_AI_OVERVIEW : names === "unsure" ? "An acme of its kind, some say." : `${listed.join(", ")}.`,
        citations: listed.includes("Acme") ? [{ url: "https://acme.example/a", domain: "acme.example", title: null }] : [],
        usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 }, searchCalls: 0, costUsd: 0.01, costSource: "provider", latencyMs: 1, ...market, marketUse: surface === MEMORY ? "none" : "taken",
      });
      await store.addExtraction(id, {
        call: `x-${id}-${index}`, job, at, model: "gpt-5.6-luna", costUsd: 0.001, named: listed.includes("Acme"), position: null, reading: 3,
        mentions: listed.map((name) => ({ name, key: kit.nameKey(name), kind: "software", recommended: true, brand: name, role: name === "Acme" ? "self" : "competitor", snippet: "", tone: name === "Acme" ? "favourable" : "neutral", points: [] })),
        found: names === "unsure" ? [{ brand: "Acme", how: "unsure" }] : listed.map((name) => ({ brand: name, how: "listed" })),
      } as ExtractionRecord);
    }
  };
  const both = ["Acme", "Bolt"];
  await make("2026-10-30", "2026-10-30T09:00:00.000Z", [
    [APP, "us", 1, ["Bolt"]], [APP, "fr", 1, ["Bolt"]], [S1, "us", 1, ["Bolt"]], [S1, "fr", 1, ["Acme"]], [OVERVIEW, "us", 1, "none"], [MEMORY, "us", 1, ["Bolt"]],
  ]);
  await make("2026-11-20", "2026-11-20T09:00:00.000Z", [
    [APP, "us", 1, both], [APP, "fr", 1, ["Bolt"]], [S1, "us", 1, both], [S1, "fr", 1, ["Bolt", "Acme"]], [OVERVIEW, "us", 1, ["Acme"]], [OVERVIEW, "fr", 1, "none"], [MEMORY, "us", 1, ["Bolt"]], [MEMORY, "fr", 1, ["Acme"]],
  ]);
  await make(LATEST, "2026-12-01T09:00:00.000Z", [
    [APP, "us", 1, ["Acme"]], [APP, "us", 2, "unsure"], [APP, "fr", 1, both], [APP, "fr", 2, "failed"], [S1, "us", 1, ["Bolt"]], [S1, "fr", 1, both], [OVERVIEW, "us", 1, ["Bolt"]], [OVERVIEW, "fr", 1, both], [MEMORY, "us", 1, ["Bolt"]], [MEMORY, "fr", 1, ["Bolt"]],
  ]);
  // The month's work: what counts, and beside each what doesn't.
  const before = "2026-11-10T09:00:00.000Z";
  const piece = (id: string, kind: string, status: string, updatedAt: string) => ({
    id, fingerprint: id, kind, source: "ai-gap", title: id, targetQuestions: [], format: "guide", reason: "", score: 1, intent: null, page: kind === "refresh" ? "https://acme.example/a" : null,
    evidence: {}, status, date: null, pinned: false, addedAt: before, updatedAt, research: null,
  });
  const NOW_TEXT = "2026-12-01T08:00:00.000Z";
  const written = [["new", "new_page", "review", NOW_TEXT], ["older", "new_page", "published", before], ["refreshed", "refresh", "approved", NOW_TEXT], ["refresh-waiting", "refresh", "review", NOW_TEXT], ["refresh-older", "refresh", "published", before]] as const;
  fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify({ format: 1, updatedAt: NOW_TEXT, basedOn: { check: null }, pace: { perWeek: 2, days: [] }, facts: [], pieces: written.map(([id, kind, status, at]) => piece(id, kind, status, at)) }));
  for (const [id, , , at] of written) kit.saveVersion(dir, id, `# ${id}\n\nWords.\n`, { words: 2, passes: true }, new Date(at));
  fs.mkdirSync(path.join(dir, "fixes"), { recursive: true });
  const fix = (id: string, status: string, doneAt?: string) => ({ id, title: id, status, foundAt: before, ...(doneAt ? { doneAt } : {}) });
  fs.writeFileSync(path.join(dir, "fixes", "fixes.json"), JSON.stringify({ format: 1, audit: null, fixes: [fix("made", "done", NOW_TEXT), fix("made-before", "done", before), fix("open", "open")] }));
}

/* ---------- Comparing ---------- */

/** A workspace's files, without its cache/ folder (the kit's scratch and the portal's kept reports). */
function files(dir: string) {
  const out = new Map<string, Buffer>();
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      const relative = path.relative(dir, full).replace(/\\/g, "/");
      if (relative === "cache" || relative.startsWith("cache/")) continue;
      if (entry.isDirectory()) walk(full);
      else out.set(relative, fs.readFileSync(full));
    }
  };
  walk(dir);
  return out;
}
function differences(a: string, b: string) {
  const left = files(a);
  const right = files(b);
  const out: string[] = [];
  for (const [name, bytes] of left) if (!right.has(name)) out.push(`only through the portal: ${name}`);
  else if (!bytes.equals(right.get(name)!)) out.push(`differs: ${name}`);
  for (const name of right.keys()) if (!left.has(name)) out.push(`only through the kit: ${name}`);
  return out;
}
const copyWorkspace = (from: string, to: string) =>
  fs.cpSync(from, to, {
    recursive: true,
    filter: (source) => {
      const relative = path.relative(from, source).replace(/\\/g, "/");
      return relative !== "cache" && !relative.startsWith("cache/");
    },
  });

/** The kit's own report for a check as chosen, on a workspace's files: what `answerkit report` draws. */
type KitChoice = { days: number; assistant: string | null; topic: string | null; mode?: import("@answerkit/core").Mode | null; country?: string | null; language?: string | null };
async function kitReport(dir: string, checkId: string, choice: KitChoice, now: Date) {
  const view = await kit.loadView(new kit.FileCheckStore(dir), checkId, now, { ...choice, commands: false });
  return view ? { dashboard: view.dashboard, answers: view.report.totals.answers, html: kit.dashboardHtml(view.dashboard, null) } : null;
}

/** The words of the Summary that aren't in the kit's own page for the same report (none, when they agree). */
function missingWords(summary: ReturnType<typeof visibility.summaryOf>, d: Dashboard, html: string) {
  const missing: string[] = [];
  const has = (text: string, what: string) => {
    if (!html.includes(text)) missing.push(`${what}: ${text}`);
  };
  if (d.headline.replace(/<[^>]+>/g, "") !== esc(summary.headline)) missing.push(`headline: ${summary.headline}`);
  has(`<p class="headline">${d.headline}</p>`, "headline");
  for (const tile of summary.tiles) {
    has(`<div class="fig-label">${esc(tile.label)}</div>`, "label");
    has(esc(tile.value), `${tile.label} value`);
    has(`<div class="fig-detail">${esc(tile.detail)}</div>`, `${tile.label} detail`);
    if (tile.change) has(`<b>${tile.change.arrow ? `${tile.change.arrow} ` : ""}${esc(tile.change.text)}</b> <span>${esc(`${tile.from}${tile.change.note}`)}</span>`, `${tile.label} change`);
  }
  // The kit's page draws them as rows of its "More measures".
  const rounded = (change: { text: string } | null) => change && change.text.replace(/^[+−]/, "");
  for (const tile of summary.more) {
    has(`<b>${esc(tile.label)}</b><div class="muted" style="font-size:12.5px">${esc(tile.definition)}</div></td><td><b>${esc(tile.value)}</b></td><td>${esc(tile.detail)}</td>`, tile.label);
    const row = kit.measureRows(d).find((item) => item.name === tile.label);
    if (tile.change && (!row || row.clear !== (tile.change.tone !== "flat") || rounded(tile.change) !== rounded(visibility.moveWords({ change: row.change!, margin: row.margin ?? Infinity, clear: Boolean(row.clear), unit: row.unit! })))) missing.push(`${tile.label} change: ${tile.change.text}`);
  }
  for (const line of summary.ways) has(`<td>${esc(line.mode)}</td><td>${esc(line.name.replace(/^Visibility, /, ""))}</td><td><b>${esc(line.value)}</b></td><td>${esc(line.detail)}</td><td>${esc(line.before ?? "–")}</td>`, "way of asking");
  for (const line of [...summary.countries, ...summary.languages]) has(`<td><b>${esc(line.name)}</b></td><td><b>${esc(line.value)}</b></td><td>${esc(line.detail)}</td><td>${esc(line.before ?? "–")}</td>`, "country or language");
  for (const line of summary.overviews?.rows ?? []) has(`<td>${esc(line.name)}</td><td><b>${esc(line.value)}</b></td><td>${esc(line.detail)}</td>`, "AI Overviews");
  for (const row of summary.health.rows) has(`<td>${esc(row.assistant)}</td><td><b>${row.expected ? `${Math.round((row.collected / row.expected) * 100)}%` : "–"}</b></td><td>${esc(`${row.collected} of ${row.expected} answers; ${row.failed} failed, ${row.waiting} waiting; newest ${row.newest ?? "none"}`)}</td>`, "collected");
  if (summary.possible) has(esc(summary.possible), "possible mentions");
  for (const item of summary.todo) {
    has(`<h3>${esc(item.title)}</h3>`, "to do");
    has(esc(item.evidence), "to do's evidence");
  }
  for (const alert of summary.alerts) has(esc(alert.title), "alert");
  for (const item of summary.moved) has(`${esc(item.text)}</a><span class="fig-move ${item.change.tone}"><b>${item.change.arrow} ${esc(item.change.text)}</b>`, "moved");
  return missing;
}

/* ---------- The test ---------- */

const sql = await connectReady();
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const savepoint = tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> };
    /** Runs as a signed-in person, then undoes whatever that did in the database. */
    async function as<T>(userId: string, work: (db: Sql) => Promise<T>): Promise<T> {
      let out: T | undefined;
      await savepoint
        .savepoint(async (sp) => {
          const db = sp as Sql;
          await actAs(db, { role: "authenticated", sub: userId });
          out = await work(db);
          throw new Done();
        })
        .catch((error) => {
          if (!(error instanceof Done)) throw error;
        });
      return out as T;
    }
    const tag = randomBytes(4).toString("hex");
    const person = async (organizationId: string, role: "client_admin" | "client_viewer") => {
      const id = randomUUID();
      await tx`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${`${role}-${tag}-${id.slice(0, 4)}@visibility-test.invalid`})`;
      await tx`insert into organization_members (organization_id, user_id, role) values (${organizationId}, ${id}, ${role})`;
      return id;
    };
    const brand = async (slug: string, name: string, plan: string) => {
      const [org] = await tx`insert into organizations (slug, name, kind, website) values (${slug}, ${name}, 'client', 'https://acme.example') returning id`;
      await tx`insert into workspaces (organization_id, plan) values (${org.id}, ${plan})`;
      return org.id as string;
    };

    const slug = `visibility-test-${tag}`;
    const orgId = await brand(slug, "Acme (visibility test)", "starter");
    const limits = await plans.limitsFor(tx, orgId, "starter", NOW);
    if (limits.questions < 8) throw new Error(`The test needs a plan asking at least 8 questions a check; Starter asks ${limits.questions}.`);
    LATER = Array.from({ length: limits.questions - 1 - Object.keys(Q).length }, (_, index) => LATER_TEXTS[index] ?? `Which tool suits a team of ${index + 2}?`);
    const admin = await person(orgId, "client_admin");
    const viewer = await person(orgId, "client_viewer");
    const actor = { userId: admin, byAgency: false };
    const dir = path.join(workspacesRoot(), orgId);
    await prepare(dir);
    // The kit reads this copy: what `answerkit report` would draw from the same files.
    const own = path.join(temp, "own");
    copyWorkspace(dir, own);
    console.log(`A Starter account (${slug}) whose workspace holds the kit's four checks.`);

    /* ---------- 1. The Summary against the kit's report ---------- */

    section("The Summary, against the kit's own report (the four-check fixture)");
    const periods = tracking.periodsFor(limits.reportDays);
    const CHOICES: { label: string; asked: VisibilityAsked; check: string; choice: KitChoice }[] = [
      { label: "the latest check, 28 days", asked: {}, check: LATEST, choice: { days: 28, assistant: null, topic: null } },
      { label: "7 days", asked: { days: "7" }, check: LATEST, choice: { days: 7, assistant: null, topic: null } },
      { label: `${periods.at(-1)} days`, asked: { days: String(periods.at(-1)) }, check: LATEST, choice: { days: periods.at(-1)!, assistant: null, topic: null } },
      { label: "Perplexity only", asked: { assistant: S2 }, check: LATEST, choice: { days: 28, assistant: S2, topic: null } },
      { label: "ChatGPT, topic Teams", asked: { assistant: S1, topic: "teams" }, check: LATEST, choice: { days: 28, assistant: S1, topic: "Teams" } },
      { label: "an older check (10 November)", asked: { check: "2026-11-10" }, check: "2026-11-10", choice: { days: 28, assistant: null, topic: null } },
    ];
    for (const item of CHOICES) {
      const screen = await as(admin, (db) => visibility.loadVisibility(db, slug, item.asked, { now: NOW }));
      const report = await kitReport(own, item.check, item.choice, NOW);
      if (!screen?.dashboard || !report) {
        check(false, `${item.label}: a report on both sides`, { portal: Boolean(screen?.dashboard), kit: Boolean(report) });
        continue;
      }
      check(screen.selected === item.check && json(screen.choice) === json({ ...tracking.usualChoice(28), ...item.choice }) && !screen.ignored.length, `${item.label}: the check and choice asked for`, { selected: screen.selected, choice: screen.choice, ignored: screen.ignored });
      const portal = visibility.summaryOf(screen.dashboard);
      const theirs = visibility.summaryOf(report.dashboard);
      check(json(portal) === json(theirs), `${item.label}: the Summary is the kit's report, figure for figure`, { portal, kit: theirs });
      check(json(screen.dashboard) === json(report.dashboard), `${item.label}: and so is every tab's data (the whole report)`);
      const missing = missingWords(portal, report.dashboard, report.html);
      check(!missing.length && portal.tiles.length > 0, `${item.label}: each of the ${portal.tiles.length} figures, the headline and what to do stand in the kit's own page as the Summary words them`, missing);
    }
    const first = await as(admin, (db) => visibility.loadVisibility(db, slug, {}, { now: NOW }));
    const visible = first?.dashboard ? visibility.summaryOf(first.dashboard) : null;
    check(Boolean(visible?.tiles.some((tile) => tile.change)), "with a period before, the figures say how they moved", visible?.tiles.map((tile) => ({ label: tile.label, change: tile.change })));
    check((first?.dashboard?.series.days.length ?? 0) >= 2, "with checks before, the brands' lines have history", first?.dashboard?.series.days);

    const odd = await as(admin, (db) => visibility.loadVisibility(db, slug, { check: "no-such-check", days: "13", assistant: "nobody", topic: "nothing" }, { now: NOW }));
    check(
      odd?.selected === LATEST && odd.choice?.days === 28 && !odd.choice.assistant && !odd.choice.topic && json(odd.ignored) === json(["check", "days", "assistant", "topic"]),
      "an address asking for what the brand doesn't have opens the usual report and says what was left out",
      odd && { selected: odd.selected, choice: odd.choice, ignored: odd.ignored },
    );
    const traversal = await as(admin, (db) => visibility.loadVisibility(db, slug, { check: "../../etc" }, { now: NOW }));
    check(traversal?.selected === LATEST && traversal.ignored.includes("check"), "a check id that isn't one is never looked for on disk");

    section("The Summary, against the kit's own report (a copy of a real workspace, or of the kit's example)");
    const real = fs.existsSync(REAL_ROOT)
      ? fs
          .readdirSync(REAL_ROOT, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(REAL_ROOT, entry.name, "checks")))
          .map((entry) => {
            const checks = path.join(REAL_ROOT, entry.name, "checks");
            const answered = fs.readdirSync(checks).filter((id) => fs.existsSync(path.join(checks, id, "answers.jsonl")) && fs.statSync(path.join(checks, id, "answers.jsonl")).size > 0);
            return { name: entry.name, answered: answered.length };
          })
          .filter((entry) => entry.answered > 0)
          .sort((a, b) => b.answered - a.answered)[0]
      : undefined;
    {
      const realSlug = `visibility-real-${tag}`;
      const realId = await brand(realSlug, "A real brand (visibility test)", "growth");
      const realAdmin = await person(realId, "client_admin");
      const realDir = path.join(workspacesRoot(), realId);
      if (real) copyWorkspace(path.join(REAL_ROOT, real.name), realDir);
      else copyExample(realDir);
      const realOwn = path.join(temp, "real-own");
      copyWorkspace(realDir, realOwn);
      const now = new Date();
      const base = await as(realAdmin, (db) => visibility.loadVisibility(db, realSlug, {}, { now }));
      const menu = base?.menu;
      const asks: VisibilityAsked[] = [{}, ...(menu?.periods ?? []).map((days) => ({ days: String(days) })), ...(menu?.modes.length === 1 ? [] : (menu?.modes ?? [])).map((mode) => ({ mode })), ...(menu?.assistants ?? []).slice(0, 3).map((item) => ({ assistant: item.key })), ...(menu?.topics ?? []).slice(0, 2).map((topic) => ({ topic }))];
      console.log(`  ${real ? `A copy of a real workspace: ${real.answered} checks with answers` : "A copy of the kit's example"}, ${asks.length} choices.`);
      for (const asked of asks) {
        const label = json(asked);
        const screen = await as(realAdmin, (db) => visibility.loadVisibility(db, realSlug, asked, { now }));
        if (!screen?.selected || !screen.choice) {
          check(false, `${label}: a check to show`, screen && { selected: screen.selected });
          continue;
        }
        const report = await kitReport(realOwn, screen.selected, screen.choice, now);
        const portal = screen.dashboard ? visibility.summaryOf(screen.dashboard) : null;
        const theirs = report && report.answers ? visibility.summaryOf(report.dashboard) : null;
        check(json(portal) === json(theirs), `${label}: the Summary is the kit's report, figure for figure`, { portal, kit: theirs });
        if (portal && report) {
          const missing = missingWords(portal, report.dashboard, report.html);
          check(!missing.length, `${label}: its words stand in the kit's own page`, missing);
        }
      }
    }

    /* ---------- 1b. Every way of asking, two countries, AI Overviews ---------- */

    section("Asked in the apps, through the API and from memory, from two countries");
    const waysSlug = `visibility-ways-${tag}`;
    const waysId = await brand(waysSlug, "Acme (ways of asking)", "growth");
    const waysAdmin = await person(waysId, "client_admin");
    const waysViewer = await person(waysId, "client_viewer");
    const waysDir = path.join(workspacesRoot(), waysId);
    await prepareWays(waysDir);
    const waysOwn = path.join(temp, "ways-own");
    copyWorkspace(waysDir, waysOwn);
    const SIX: { label: string; asked: VisibilityAsked; choice: KitChoice; mode: string }[] = [
      { label: "the usual report", asked: {}, choice: { days: 28, assistant: null, topic: null }, mode: "app" },
      { label: "7 days, through the API", asked: { days: "7", mode: "search" }, choice: { days: 7, assistant: null, topic: null, mode: "search" }, mode: "search" },
      { label: "90 days, from memory", asked: { days: "90", mode: "memory" }, choice: { days: 90, assistant: null, topic: null, mode: "memory" }, mode: "memory" },
      { label: "in the apps, from France", asked: { mode: "app", country: "fr" }, choice: { days: 28, assistant: null, topic: null, mode: "app", country: "FR" }, mode: "app" },
      { label: "Google's AI Overviews, from the United States", asked: { assistant: OVERVIEW, country: "US" }, choice: { days: 28, assistant: OVERVIEW, topic: null, country: "US" }, mode: "app" },
      { label: "through the API, in French, 90 days", asked: { mode: "search", language: "fr", days: "90" }, choice: { days: 90, assistant: null, topic: null, mode: "search", language: "fr" }, mode: "search" },
    ];
    for (const item of SIX) {
      const screen = await as(waysAdmin, (db) => visibility.loadVisibility(db, waysSlug, item.asked, { now: NOW }));
      const report = await kitReport(waysOwn, LATEST, item.choice, NOW);
      if (!screen?.dashboard || !report) {
        check(false, `${item.label}: a report on both sides`, { portal: Boolean(screen?.dashboard), kit: Boolean(report) });
        continue;
      }
      check(json(screen.choice) === json({ ...tracking.usualChoice(28), ...item.choice }) && !screen.ignored.length && screen.dashboard.mode === item.mode, `${item.label}: the choice asked for`, { choice: screen.choice, ignored: screen.ignored, mode: screen.dashboard.mode });
      const portal = visibility.summaryOf(screen.dashboard);
      check(json(portal) === json(visibility.summaryOf(report.dashboard)) && json(screen.dashboard) === json(report.dashboard), `${item.label}: every figure and every tab's data are the kit's`);
      const missing = missingWords(portal, report.dashboard, report.html);
      check(!missing.length && portal.more.length === 4 && portal.health.rows.length > 0, `${item.label}: its ${portal.more.length} other figures, ${portal.ways.length} ways of asking, ${portal.countries.length} countries, ${portal.overviews?.rows.length ?? 0} AI Overview rates and what was collected stand in the kit's own page`, missing);
    }
    const waysFirst = await as(waysAdmin, (db) => visibility.loadVisibility(db, waysSlug, {}, { now: NOW }));
    const seen = waysFirst?.dashboard ? visibility.summaryOf(waysFirst.dashboard) : null;
    check(json(waysFirst?.menu?.modes) === json(["app", "search", "memory"]) && json(waysFirst?.menu?.countries.map((item) => item.key).sort()) === json(["FR", "US"]) && json(waysFirst?.menu?.languages.map((item) => item.key).sort()) === json(["en", "fr"]), "the filters offer the three ways of asking, both countries and both languages", waysFirst?.menu);
    // Counted by hand from the fixture: 4 searches in the period, an overview shown for 3, naming Acme in 2.
    check(json(seen?.overviews?.rows.map((row) => row.value)) === json(["75%", "67%", "50%"]), "Google's AI Overviews: shown for 3 of 4 searches, naming you in 2 of those 3, and in 2 of all 4", seen?.overviews?.rows);
    check(json(seen?.health.rows.map((row) => [row.key, row.expected, row.collected, row.failed, row.waiting])) === json([[MEMORY, 4, 4, 0, 0], [APP, 6, 5, 1, 0], [OVERVIEW, 4, 4, 0, 0], [S1, 4, 4, 0, 0]].sort((a, b) => kit.inReportOrder(a[0] as string, b[0] as string))), "answers collected: one of the app's six failed, and is said so", seen?.health.rows);
    check(Boolean(seen?.possible?.startsWith("Possible mentions not counted: 1 of you")), "a name nobody could tell is said, and not counted", seen?.possible);
    const lost = await as(waysAdmin, (db) => visibility.loadVisibility(db, waysSlug, { mode: "telepathy", country: "ZZ", language: "xx" }, { now: NOW }));
    check(json(lost?.choice) === json(tracking.usualChoice(28)) && json(lost?.ignored) === json(["mode", "country", "language"]), "a way of asking, country or language nobody asked in opens the usual report, and is said", { choice: lost?.choice, ignored: lost?.ignored });
    const beside = await as(waysAdmin, (db) => visibility.loadVisibility(db, waysSlug, { assistant: S1, mode: "app" }, { now: NOW }));
    check(beside?.dashboard?.mode === "search" && beside.choice?.mode === null && !beside.ignored.length, "an assistant chosen decides the way of asking");
    const FRANCE = { days: 28, assistant: null, topic: null, mode: "app", country: "FR" } as const;
    const franceRows = await kit.loadAnswerRows(new kit.FileCheckStore(waysOwn), LATEST, FRANCE);
    const france = (await kitReport(waysOwn, LATEST, FRANCE, NOW))!;
    const franceCsv = await as(waysAdmin, (db) => visibility.loadVisibilityCsv(db, waysSlug, { mode: "app", country: "FR" }, "answers", NOW));
    check(franceCsv?.csv === kit.dashboardCsv(france.dashboard, franceRows).answers && (await as(waysAdmin, (db) => visibility.loadVisibilityPrint(db, waysSlug, { mode: "app", country: "FR" }, NOW)))?.html === france.html, "the CSV files and the printable copy follow the way of asking and the country");
    const growth = await plans.limitsFor(tx, waysId, "growth", NOW);
    const franceLink = await tracking.createShare(tx, waysId, LATEST, { days: "28", mode: "app", country: "FR" }, growth, waysAdmin, NOW);
    const franceOpened = await tracking.loadShared(tx, franceLink.token, NOW);
    check(franceOpened?.status === "ok" && franceOpened.html === france.html, "and so does a shared link");
    const query = visibility.filtersAsked({ mode: "app", country: "FR", panel: "share", sort: ["a", "b"], topic: "" });
    check(query === "mode=app&country=FR" && json(visibility.askedFrom(query)) === json({ check: null, days: null, assistant: null, topic: null, mode: "app", country: "FR", language: null }), "an address's filters are read by name, and nothing else in it", query);

    section("Settings → Assistants and Usage");
    const assistants = await as(waysAdmin, (db) => usage.loadAssistants(db, waysSlug, NOW));
    check(json(assistants?.assistants.map((item) => item.key).sort()) === json([...growth.assistants].sort()) && Boolean(assistants?.assistants.every((item) => item.mode === kit.modeOf(item.key) && item.modeLabel === kit.MODE_LABELS[item.mode])), "Assistants: the plan's, each with how it's asked", assistants?.assistants);
    const asked = assistants?.assistants.find((item) => item.key === OVERVIEW);
    check(asked?.health?.collected === 4 && asked.health.newest === LATEST && assistants!.assistants.filter((item) => !item.health).length === growth.assistants.length - 2, "with its answers collected, from the kit's own rows; those not asked yet say so", asked);
    const store = new kit.FileCheckStore(waysOwn);
    let monthAnswers = 0;
    for (const id of await store.listChecks()) monthAnswers += kit.answersSince(await store.records(id), kit.monthStart(NOW));
    const month = await kit.monthSpending(waysOwn, NOW);
    const [ownerRow] = await tx`select user_id from agency_members where role = 'owner' limit 1`;
    const mine = await as(waysAdmin, (db) => usage.loadUsage(db, waysSlug, NOW));
    const staff = await as(ownerRow.user_id as string, (db) => usage.loadUsage(db, waysSlug, NOW));
    const daily = growth.questions * growth.assistants.length * growth.answersPerQuestion;
    check(monthAnswers > 0 && mine?.answers.used === monthAnswers && mine.answers.of === growth.answersPerMonth, `Usage: ${monthAnswers} answers this month, as the kit counts them, of the plan's ${growth.answersPerMonth}`, mine?.answers);
    check(mine?.articles.used === 1 && mine.articles.of === growth.articlesPerMonth, "articles: the new page written this month; not the refresh, nor one written before", mine?.articles);
    check(mine?.improvements.used === 2 && mine.improvements.refreshes === 1 && mine.improvements.fixes === 1 && mine.improvements.of === growth.improvementsPerMonth, "improvements: a refresh approved and a fix made this month; not a refresh waiting, nor an older or open fix", mine?.improvements);
    check(billing.usageOf(waysDir, kit.monthStart(NOW), growth, null).articles === mine?.articles.used, "Billing counts articles the same way");
    check(Boolean(staff?.cost && Math.abs(staff.cost.total - month.total) < 1e-9 && month.total > 0 && staff.cost.capUsd === growth.caps.perMonthUsd), "what it cost, for staff: the kit's own month, against the cap", { staff: staff?.cost, kit: month });
    check(mine?.cost === null && !/usd|spent/i.test(json({ ...mine, org: null })), "a client's page is sent no cost at all", mine);
    check((await as(waysViewer, (db) => usage.loadUsage(db, waysSlug, NOW))) === null && (await as(waysViewer, (db) => usage.loadAssistants(db, waysSlug, NOW))) === null && (await as(admin, (db) => usage.loadUsage(db, waysSlug, NOW))) === null, "a viewer, or another brand's admin, gets neither page");
    const keptUse = await as(waysAdmin, (db) => usage.loadUsage(db, waysSlug, NOW));
    check(json(keptUse) === json(mine), "read again, from what was kept, it's the same");
    kit.appendLog(waysDir, { command: "write", at: NOW.toISOString(), spentUsd: 0.5 } as Parameters<typeof kit.appendLog>[1]);
    const more = await as(ownerRow.user_id as string, (db) => usage.loadUsage(db, waysSlug, NOW));
    check(Math.abs((more?.cost?.total ?? 0) - month.total - 0.5) < 1e-9, "and a new line in the run log is counted at once", more?.cost);
    const TRIAL_MONTH = plans.monthAllowance(plans.TRIAL_LIMITS, NOW);
    check(TRIAL_MONTH.answers === plans.TRIAL.questions * plans.TRIAL_LIMITS.assistants.length && growth.answersPerMonth === daily * 31 && plans.monthAllowance({ ...growth, answersPerMonth: null, checks: "weekly" }, new Date("2027-02-10T00:00:00Z")).answers === daily * 4 && plans.monthAllowance({ ...growth, answersPerMonth: null }, NOW).answers === daily * 31, "a trial can ask its ten questions once; Growth's answers cover a daily check in the longest month; without a figure of its own, a plan allows what its checks can ask");

    /* ---------- 2. The printable copy, the CSV files, the question addresses ---------- */

    section("The printable copy, the CSV files and the question addresses");
    const ownLatest = (await kitReport(own, LATEST, { days: 28, assistant: null, topic: null }, NOW))!;
    const printed = await as(admin, (db) => visibility.loadVisibilityPrint(db, slug, {}, NOW));
    check(printed?.html === ownLatest.html, "the printable copy is the kit's own report page");
    const rows = await kit.loadAnswerRows(new kit.FileCheckStore(own), LATEST, { days: 28, assistant: null, topic: null });
    const csvs = kit.dashboardCsv(ownLatest.dashboard, rows);
    for (const file of visibility.CSV_FILES) {
      const csv = await as(admin, (db) => visibility.loadVisibilityCsv(db, slug, {}, file, NOW));
      check(Boolean(csv?.csv) && csv?.csv === csvs[file] && csv.filename === `${slug}-${file}-${LATEST}.csv`, `${file}.csv is the kit's own (\`answerkit export\`)`, { filename: csv?.filename });
    }
    const perplexity = await as(admin, (db) => visibility.loadVisibilityCsv(db, slug, { assistant: S2 }, "answers", NOW));
    const perplexityRows = await kit.loadAnswerRows(new kit.FileCheckStore(own), LATEST, { days: 28, assistant: S2, topic: null });
    const perplexityReport = (await kitReport(own, LATEST, { days: 28, assistant: S2, topic: null }, NOW))!;
    check(perplexity?.csv === kit.dashboardCsv(perplexityReport.dashboard, perplexityRows).answers, "the answers file follows the choice (Perplexity only)");
    const addresses = (first?.dashboard?.questions ?? []).map((question) => visibility.questionAddress(question.text));
    check(
      addresses.length === 3 && addresses.every((id) => /^q-[0-9a-f]{8}$/.test(id)) && new Set(addresses).size === addresses.length,
      "each question has an address of its own, the kit's id for its text, that can be sent to a colleague",
      addresses,
    );
    check(addresses[0] === kit.questionId(first!.dashboard!.questions[0].text) && visibility.questionAddress(`  ${first!.dashboard!.questions[0].text.toUpperCase()} `) === addresses[0], "the same in every check, whatever the spacing or case");

    /* ---------- 3. Each answer, through the portal and through the kit ---------- */

    section("Each answer, through the portal and through the kit");
    const twin = path.join(temp, "twin");
    copyWorkspace(dir, twin);
    const same = (line: string) => {
      const found = differences(dir, twin);
      check(!found.length, line, found);
    };
    const refused = (work: () => Promise<unknown>) => work().then(() => "done", (error) => (error instanceof drafts.DraftRefused ? "refused" : String(error)));
    let minute = 0;
    const at = () => new Date(NOW.getTime() + ++minute * 60_000);
    same("they start the same");

    const tracked = await visibility.trackCompetitor(tx, orgId, "  Dyno ", ["Dyno App", "dyno"], actor, at());
    const kitTracked = kit.addCompetitor(twin, "  Dyno ", { aliases: ["Dyno App", "dyno"] });
    check(json(tracked) === json(kitTracked), "Track: the brand and its spellings, as `answerkit competitors --add` takes them", { tracked, kitTracked });
    same("Track: the same competitors.yaml");
    check((await refused(() => visibility.trackCompetitor(tx, orgId, "DYNO", [], actor, at()))) === "refused", "tracking it twice is refused, as the kit says");
    check((await refused(() => visibility.trackCompetitor(tx, orgId, "Acme", [], actor, at()))) === "refused", "tracking your own brand is refused");
    check((await refused(() => visibility.trackCompetitor(tx, orgId, "x", [], actor, at()))) === "refused", "a brand with no name is refused");
    same("and none of those changed anything");

    check((await visibility.notCompetitor(tx, orgId, "Listly", actor, at())) === kit.rejectCompetitor(twin, "Listly"), "Not a competitor: as `answerkit competitors --reject`");
    same("the same tracking.yaml");
    check(!(await visibility.notCompetitor(tx, orgId, "listly", actor, at())) && !kit.rejectCompetitor(twin, "listly"), "said twice, it's said once");

    const spelling = await visibility.sameBrand(tx, orgId, "Bolt", "Bolt Ledger", actor, at());
    check(spelling.added && json(spelling) === json(kit.addAlias(twin, "Bolt", "Bolt Ledger")), "Same brand: a competitor's spelling, as `answerkit competitors --alias`", spelling);
    const ownSpelling = await visibility.sameBrand(tx, orgId, "Acme", "Acme Tools", actor, at());
    check(ownSpelling.added && ownSpelling.self && json(ownSpelling) === json(kit.addAlias(twin, "Acme", "Acme Tools")), "Same brand: your own spelling, into profile.yaml", ownSpelling);
    same("the same competitors.yaml and profile.yaml");
    const known = await visibility.sameBrand(tx, orgId, "Bolt", "Bolt HQ", actor, at());
    check(!known.added && json(known) === json(kit.addAlias(twin, "Bolt", "Bolt HQ")), "a spelling the kit already reads as the brand (“Bolt HQ”) changes nothing", known);
    check((await refused(() => visibility.sameBrand(tx, orgId, "Nobody", "Nobody Inc", actor, at()))) === "refused", "a spelling for a brand that isn't tracked is refused, as the kit says");

    check((await visibility.differentBrands(tx, orgId, "Crate", "Crate & Barrel", actor, at())) === kit.rejectAlias(twin, "Crate", "Crate & Barrel"), "Different brands: as `answerkit competitors --reject \"A = B\"`");
    same("the same tracking.yaml");
    check((await refused(() => visibility.differentBrands(tx, orgId, "Crate=1", "Crate", actor, at()))) === "refused", "a name holding “=” is refused (it would read as two)");
    same("and changed nothing");

    const ADDED = { text: "Which tool should a team of five pick?", intent: "recommendation", topic: "Teams", from: "gap" as const };
    check(json(await visibility.addTrackedQuestion(tx, orgId, ADDED, actor, at())) === json(kit.addQuestion(twin, ADDED)), "Add: the question, its intent and topic, as `answerkit questions --add` writes them");
    same("the same questions.yaml");
    check((await refused(() => visibility.addTrackedQuestion(tx, orgId, { text: ADDED.text.toUpperCase() }, actor, at()))) === "refused", "the same question twice is refused");
    check((await refused(() => visibility.addTrackedQuestion(tx, orgId, { text: "Which is the cheapest tool?", intent: "gossip" }, actor, at()))) === "refused", "an intent the kit doesn't know is refused");
    check((await refused(() => visibility.addTrackedQuestion(tx, orgId, { text: "Tool?" }, actor, at()))) === "refused", "a question too short to be one is refused");
    const full = await refused(() => visibility.addTrackedQuestion(tx, orgId, { text: "Which is the cheapest tool?" }, actor, at()));
    check(full === "refused", `with the plan's ${limits.questions} questions all asked, one more is refused (pause one first)`, full);
    same("and none of those changed anything");

    check((await visibility.pauseTrackedQuestion(tx, orgId, LATER[3], actor, at())) === kit.pauseQuestion(twin, LATER[3]), "Pause: as `answerkit questions --pause`");
    same("the same questions.yaml");
    check(!(await visibility.pauseTrackedQuestion(tx, orgId, LATER[3], actor, at())), "pausing it twice changes nothing");
    check(json(await visibility.addTrackedQuestion(tx, orgId, { text: "Which is the cheapest tool?" }, actor, at())) === json(kit.addQuestion(twin, { text: "Which is the cheapest tool?" })), "with one paused, there's room for another");
    same("the same questions.yaml");
    check((await refused(() => visibility.pauseTrackedQuestion(tx, orgId, "A question nobody asked?", actor, at()))) === "refused", "pausing a question that isn't there is refused, as the kit says");

    check((await visibility.notAQuestion(tx, orgId, "intent: comparison", actor, at())) === kit.rejectQuestion(twin, "intent: comparison"), "No (to a proposed question): as `answerkit questions --reject`");
    check((await visibility.keepQuestion(tx, orgId, Q.q2.text, actor, at())) === kit.keepAsking(twin, Q.q2.text), "Keep: as `answerkit questions --keep`");
    same("the same tracking.yaml");

    const WRONG = { check: LATEST, answer: `${S1}/q-1/1`, says: "Acme first.", fact: "Acme is one of several tools.", why: "Contradicts facts.md", kind: "wrong" as const };
    check((await visibility.confirmWrongStatement(tx, orgId, WRONG, actor, at())) === (await kit.confirmStatement(twin, WRONG)), "Confirm it's wrong: into the check's statements.yaml, as `answerkit statements --add`");
    same("the same statements.yaml");
    check(!(await visibility.confirmWrongStatement(tx, orgId, WRONG, actor, at())), "confirming it twice changes nothing");
    check((await refused(() => visibility.confirmWrongStatement(tx, orgId, { ...WRONG, answer: `${S1}/q-9/1` }, actor, at()))) === "refused", "a statement from an answer the check doesn't have is refused, as the kit says");
    check((await refused(() => visibility.confirmWrongStatement(tx, orgId, { ...WRONG, check: "../other" }, actor, at()))) === "refused", "a check that isn't one is refused before anything is read");
    check((await refused(() => visibility.confirmWrongStatement(tx, orgId, { ...WRONG, kind: "outdated" }, actor, at()))) === "refused", "a kind no rule proposes is refused");
    same("and none of those changed anything");
    check((await visibility.statementIsRight(tx, orgId, "Bolt costs $59 a month.", actor, at())) === kit.rejectStatement(twin, "Bolt costs $59 a month."), "It's right: as `answerkit statements --reject`");
    same("the same tracking.yaml");

    check(json(await visibility.correctKind(tx, orgId, "review.example", "reviews", actor, at())) === json(kit.setKind(twin, "review.example", "reviews")), "Correct a site's kind: as `answerkit kind review.example reviews`");
    check(json(await visibility.correctKind(tx, orgId, "https://bolt.example/x", "pricing", actor, at())) === json(kit.setKind(twin, "https://bolt.example/x", "pricing")), "and a page's");
    same("the same tracking.yaml");
    check((await refused(() => visibility.correctKind(tx, orgId, "review.example", "blog", actor, at()))) === "refused", "a kind the kit doesn't have is refused, as the kit says");
    check((await refused(() => visibility.correctKind(tx, orgId, "not an address at all", "reviews", actor, at()))) === "refused", "an address that isn't one is refused");
    same("and changed nothing");

    const TAKE: [import("../visibility.ts").AnswerList, string][] = [
      ["not_competitors", "Listly"],
      ["not_aliases", "Crate = Crate & Barrel"],
      ["not_wrong", "Bolt costs $59 a month."],
      ["not_questions", "intent: comparison"],
      ["keep_asking", Q.q2.text],
      ["kinds", "review.example"],
    ];
    for (const [list, item] of TAKE) {
      const portal = await visibility.takeBackAnswer(tx, orgId, list, item, actor, at());
      const theirs = list === "kinds" ? kit.clearKind(twin, item) : kit.takeBack(twin, list, item);
      check(portal && portal === theirs, `Take back (${list}): as the kit's --undo (or kind --clear) takes it back`);
      same("the same tracking.yaml");
    }
    check(!(await visibility.takeBackAnswer(tx, orgId, "not_competitors", "Listly", actor, at())), "taking back what isn't there changes nothing");
    check((await refused(() => visibility.takeBackAnswer(tx, orgId, "competitors" as never, "Bolt", actor, at()))) === "refused", "a list that isn't one is refused");
    same("and in the end the two workspaces are still the same");

    section("Who did what, and what the screens show after");
    const events = await tx`select action, actor, by_agency, piece, detail from workspace_events where organization_id = ${orgId} order by id`;
    const done = events.map((row) => `${row.action}:${row.detail.decision ?? (row.detail.kind === null ? "undo" : "set")}`);
    const EXPECTED = [
      "track:track", "track:not", "track:alias", "track:alias", "track:not_alias",
      "question:add", "question:pause", "question:add", "question:not", "question:keep",
      "statement:confirm", "statement:right",
      "kind:set", "kind:set",
      "track:undo", "track:undo", "statement:undo", "question:undo", "question:undo", "kind:undo",
    ];
    check(json(done) === json(EXPECTED), `each of the ${EXPECTED.length} changes is recorded once (nothing for what was refused or changed nothing)`, done);
    check(events.every((row) => row.actor === admin && row.by_agency === false && row.piece === null), "each by the client admin who made it");
    check(events[0].detail.brand === "Dyno" && json(events[0].detail.aliases) === json(["Dyno App"]) && events[12].detail.address === "review.example" && events[12].detail.part === "sites", "with what each was about", events.slice(0, 1).concat(events.slice(12, 13)).map((row) => row.detail));

    const after = await as(admin, (db) => visibility.loadVisibility(db, slug, {}, { now: NOW }));
    const twinReport = (await kitReport(twin, LATEST, { days: 28, assistant: null, topic: null }, NOW))!;
    check(Boolean(after?.dashboard?.brands.some((row) => row.name === "Dyno")), "the next view draws afresh: Dyno is among the tracked brands", after?.dashboard?.brands.map((row) => row.name));
    check(json(after?.dashboard) === json(twinReport.dashboard), "and the report is the kit's for the changed files");
    check(
      Boolean(after && after.decisions.corrections.pages && Object.values(after.decisions.corrections.pages).includes("pricing") && !after.decisions.notCompetitors.length && after.questions.active === limits.questions),
      "the answers kept show (a page's kind corrected; Listly taken back) and the question count is full again",
      after && { decisions: after.decisions, questions: after.questions },
    );
    const home = await as(admin, (db) => drafts.loadHomeScreen(db, slug));
    // All twenty fell in this one transaction, at one moment: which eight the feed shows is the database's choice.
    const WORDS = /^You (started tracking Dyno|set Listly aside: not a competitor|said “(Bolt Ledger|Acme Tools)” is (Bolt|Acme)|said “Crate & Barrel” isn't Crate|added a question: “.+”|paused “Which tool works offline\?”|turned down a proposed question|kept asking “Is Acme any good\?”|confirmed a wrong statement|marked a proposed statement right|corrected the kind of (review\.example|https:\/\/bolt\.example\/x)|took back an answer about .+|took back the kind given to review\.example)$/;
    check(
      home?.feed.length === 8 && home.feed.every((item) => WORDS.test(item.text) && item.to === "report"),
      "Home's feed says what was done, by \"you\", each leading to Visibility",
      home?.feed,
    );

    /* ---------- 4. Who may ---------- */

    section("Who may answer");
    const asAdmin = await as(admin, (db) => visibility.loadVisibility(db, slug, {}, { now: NOW, shares: true }));
    const asViewer = await as(viewer, (db) => visibility.loadVisibility(db, slug, {}, { now: NOW, shares: true }));
    check(Boolean(asAdmin?.rights.plan && asAdmin.shares), "a client admin may answer and share");
    check(Boolean(asViewer?.dashboard && !asViewer.rights.plan && asViewer.shares === null), "a viewer sees the same report, but may not answer (the actions ask can_plan_content) nor see the links");
    const outsider = await brand(`visibility-other-${tag}`, "Another brand (visibility test)", "starter");
    const stranger = await person(outsider, "client_admin");
    check((await as(stranger, (db) => visibility.loadVisibility(db, slug, {}, { now: NOW }))) === null, "another brand's admin gets nothing, not even that the brand exists");
    check((await as(stranger, (db) => visibility.loadNotifications(db, slug))) === null, "nor its notifications");
    const notices = await as(viewer, (db) => visibility.loadNotifications(db, slug));
    const adminNotices = await as(admin, (db) => visibility.loadNotifications(db, slug));
    check(notices?.emails === null && json(adminNotices?.emails) === json({ summary: true, alerts: true, drafts: true, weekly: true }), "Notifications: a client admin chooses their emails (the weekly one too); a viewer gets none to choose");

    /* ---------- 5. Shared links ---------- */

    section("Shared links");
    // A row as the old report page wrote it: the same table, the same view.
    const oldToken = randomBytes(24).toString("base64url");
    await tx`
      insert into shared_reports (token, organization_id, check_id, view, created_by, created_at, expires_at)
      values (${oldToken}, ${orgId}, ${LATEST}, ${tx.json({ days: 28, assistant: null, topic: null } as never)}, ${admin}, ${new Date(NOW.getTime() - 86_400_000)}, ${new Date(NOW.getTime() + 29 * 86_400_000)})`;
    const opened = await tracking.loadShared(tx, oldToken, NOW);
    check(opened?.status === "ok" && opened.html === twinReport.html, "an older link still opens, on the kit's own report");
    const made = await tracking.createShare(tx, orgId, LATEST, { days: "7", assistant: S1 }, limits, admin, NOW);
    const madeOpened = await tracking.loadShared(tx, made.token, NOW);
    const sevenDays = (await kitReport(twin, LATEST, { days: 7, assistant: S1, topic: null }, NOW))!;
    check(made.choice.days === 7 && made.choice.assistant === S1 && madeOpened?.status === "ok" && madeOpened.html === sevenDays.html, "one made from the share panel opens on the choice it was made for");
    const listed = await as(admin, (db) => visibility.loadVisibility(db, slug, {}, { now: NOW, shares: true }));
    check(listed?.shares?.length === 2 && listed.shares.every((share) => share.live && share.url.endsWith(`/share/${share.token}`)), "the share panel lists both, live", listed?.shares?.map((share) => ({ live: share.live, url: share.url })));
    await tracking.withdrawShare(tx, orgId, oldToken, admin, NOW);
    check((await tracking.loadShared(tx, oldToken, NOW))?.status === "gone", "withdrawn, the old link is gone");

    throw new Done();
  });
} catch (error) {
  if (!(error instanceof Done)) {
    console.error(error instanceof Error ? error.stack : error);
    failures++;
  }
} finally {
  await sql.end();
  fs.rmSync(temp, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nVisibility says what the kit's report says, and changes a workspace exactly as the kit's commands do. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
