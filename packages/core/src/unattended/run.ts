import fs from "node:fs";
import path from "node:path";
import { loadEnv, useEnvFile } from "../env.ts";
import { makePlan, planMarkdown } from "../planning/make.ts";
import { dayShare, loadPlan, rank, savePlan, schedule, WEEKDAYS, type Piece } from "../planning/plan.ts";
import { buildResearch, sitePages } from "../planning/research.ts";
import { allPublished, loadPublish, publishPiece, PublishBlocked, recheckStatus, type PublishOptions, type Target } from "../publishing/publish.ts";
import type { Fetcher } from "../site.ts";
import { getSurface, runnableSurfaces } from "../surfaces.ts";
import { CheckBusy, spendOf, type CheckRecords, type CheckRun } from "../tracking/store.ts";
import { FileCheckStore } from "../tracking/file-store.ts";
import { extractRoute } from "../tracking/mentions.ts";
import { buildReport } from "../tracking/report.ts";
import { reportHtml, reportMarkdown } from "../tracking/render.ts";
import { ageInDays, allowance, askedQuestions, checksToCollect, createRun, jobStates, leastUsd, localDay, mergeRun, monthStart, newCheckId, planFromWorkspace, processCheck, settledJob, type Asker, type Extractor } from "../tracking/run.ts";
import { readCheckPages } from "../tracking/cited-pages.ts";
import { loadView } from "../tracking/view.ts";
import type { Alert } from "../tracking/dashboard.ts";
import { trackingGap, trackingWindow } from "../tracking/pace.ts";
import { fetchExtras } from "../addons/extras.ts";
import { appendLog, FILES } from "../workspace/files.ts";
import { parseLog } from "../workspace/formats.ts";
import { loadWorkspace, type Workspace } from "../workspace/load.ts";
import { apiAnalyst, apiBriefer, apiWriter, draftWithApi, pageSuggester, seedProposer, topicPicker, writingWorstCase, type Analyst, type Writer } from "../writing/api-writer.ts";
import { BRAND_FACTS_NEEDED, sourcedFacts } from "../writing/editor.ts";
import { formatId, loadFormats } from "../writing/formats.ts";
import { loadTopics, type TopicPicker } from "../planning/topics.ts";
import { findTopics, topicsQuote } from "../planning/find-topics.ts";
import { auditSite, saveAudit } from "../audit/audit.ts";
import { factPrices } from "../audit/checks.ts";
import { clearUnfinishedCrawl, latestCrawl, saveCrawl, saveUnfinishedCrawl, unfinishedCrawl } from "../audit/store.ts";
import { aiCitations, importanceFrom } from "../audit/order.ts";
import type { CrawlClock } from "../audit/crawl.ts";
import type { AuditFetcher } from "../audit/http.ts";
import type { SearchAuditPost } from "../audit/search.ts";
import { loadServiceAccount } from "../google/auth.ts";
import { latestAudit } from "../audit/audit.ts";
import { siteRepository } from "../llms/build.ts";
import { llmsDue, refreshLlms } from "../llms/send.ts";
import { makeFix, syncFixes, type Suggest } from "../fixes/fixes.ts";
import { fetchPage } from "../safe-fetch.ts";
import { findLive } from "../publishing/live.ts";
import { repoTokens } from "../publishing/repo.ts";
import { offerLine } from "../hosted/offers.ts";
import { detectColors, makeImages } from "../images/images.ts";
import { DRAFT_FILE, pieceDir } from "../writing/pieces.ts";
import { fillResearch, holdImprovement, improvable, improvementInfo, smallWorstCase, writeImprovement } from "../writing/improve.ts";
import { logWriting, openComments, polishDraft, setPieceStatus, writingMaterial } from "../writing/revise.ts";
import type { LinkStatus } from "../writing/editor.ts";
import { loggedSpend } from "./spending.ts";
import { BriefError, loadBriefRecord } from "../brief/record.ts";
import { briefWorstCase, readBrief, type Briefer } from "../brief/read.ts";

const DAY_MS = 86_400_000;

/* ---------------------------------------------------------------
   Running unattended. `answerkit run` is meant to be started once a
   day by a scheduler; it does whatever is due and nothing twice:

     every day      collect the answers an earlier check left in a
                    provider's queue, and finish a check that was cut off
     tracking days  the weekly AI visibility check (default Monday), or
                    one at each of the day's `times`
     now and then   read the site again for the brand brief (brief:
                    every_days) and propose what changed
     writing days   refresh the plan, gather research, write the pieces
                    due (through the API when no agent is present),
                    improve the live pages due, at their own pace,
                    revise drafts from the owner's comments, and send
                    approved pieces to their targets as drafts
                    (default Monday and Thursday)

   The one step left to the owner is approving drafts. Everything it
   spends counts against the caps in answerkit.yaml, and every run is
   logged with what it did and what it spent.
   --------------------------------------------------------------- */

export type RunStep = {
  job: "check" | "plan" | "topics" | "research" | "draft" | "improve" | "revise" | "publish" | "live" | "fix" | "audit" | "llms" | "brief";
  piece?: string;
  outcome: "done" | "skipped" | "stopped" | "failed";
  detail: string;
  spentUsd: number;
  /** The check a "check" step worked on. */
  check?: string;
  /** A check that finished: what its report raised (new since the previous check). */
  alerts?: Alert[];
};
export type RunReport = { day: string; weekday: string; steps: RunStep[]; spentUsd: number; waiting: string[]; alerts: Alert[] };

export type RunOptions = {
  now?: Date;
  /** For tests: how to ask assistants, find brands, write, fetch pages and check links. */
  ask?: Asker;
  extract?: Extractor;
  writer?: Writer | null;
  /** What reads before the writing (the diagnosis of a page, a research pack's outline); null does without. By default a small model, when the writer is the default one too. */
  analyst?: Analyst | null;
  fetcher?: Fetcher;
  publishFetcher?: typeof fetch;
  /** For tests: topic finding's requests (Google's suggestions, DataForSEO), the seed proposal and the model's pick. */
  keywordFetcher?: typeof fetch;
  /** For tests: the audit's requests, pages read for a fix, and the fix's title suggestions. */
  auditFetch?: AuditFetcher;
  /** For tests: the audit's Search Console requests (a stand-in for Google, which also counts as a service account). */
  searchPost?: SearchAuditPost;
  /** For tests: the audit crawl's clock, which its time limit counts on. */
  crawlClock?: CrawlClock;
  pageFetcher?: Fetcher;
  suggest?: Suggest | null;
  /** What writes the brand brief when the site is read again; null does without. By default the writing model. */
  briefer?: Briefer | null;
  proposeSeeds?: ((input: string, instructions: string) => Promise<{ seeds: string[]; costUsd: number }>) | null;
  pickTopics?: TopicPicker | null;
  checkLink?: (url: string) => Promise<LinkStatus>;
  log?: (line: string) => void;
  /**
   * The .env file to read keys from: the workspace's own by default. null
   * reads none, so keys come only from the environment (as when a service
   * runs the kit for others and gives each run its keys itself).
   */
  envFile?: string | null;
  /** Ask at most this many buyer questions (the first ones not paused) in a check. */
  questions?: number;
  /**
   * How long a check waits for the answers it posted to a provider's queue
   * (default 45 minutes, and never past `deadline`), and how often it looks.
   * With 0 it posts and goes on: the next run collects them. `false` asks
   * every assistant at once, for about three times the price.
   */
  queue?: { waitMs?: number; pollMs?: number } | false;
  /** Read at most this many new cited pages after a check (default 50; 0 reads none). */
  citedPages?: number;
  /**
   * Where approved pieces go and with which sign-ins, given by whoever runs
   * the kit (a service publishing for many sites), instead of answerkit.yaml's
   * publish settings and the environment's keys.
   */
  publish?: Pick<PublishOptions, "repo" | "wordpressUrl" | "webflowCollection" | "webflowSite" | "webflowImageField" | "credentials">;
  /**
   * Where the site shows the articles its own code reads (a content API's,
   * say): https://example.com/blog/{slug}. Approved pieces sent nowhere
   * are looked for there and recorded as live once there (findLive).
   */
  articleAddress?: string;
  /**
   * When this run makes the workspace's first plan (on a writing day), write
   * its best piece today instead of from the next writing day, so a new
   * workspace has a draft after its first run. Later plans keep their days.
   */
  firstPieceToday?: boolean;
  /**
   * The most new pieces this run may write, for a service whose plans
   * count articles by the month: 0 writes none and looks for no topics.
   * Revisions, fixes and sending what's approved go on as usual.
   */
  newPieces?: number;
  /** The most live pages this run may improve, and how many of those may be rewritten whole (the rest: a title and description, or a summary). */
  improvements?: number;
  rewrites?: number;
  /**
   * For a service running the kit for other people's sites: the audit and
   * llms.txt reach a site only on the public internet, on its usual port
   * (an address on this computer or a private network is refused, at every
   * redirect), and never through a browser, whose own requests can't be
   * checked.
   */
  publicOnly?: boolean;
  /**
   * For a service with a time budget per run: when this run must end. The
   * audit's crawl stops in time and is kept unfinished, and the next run
   * (whatever its day) carries on from it; the audit is made once the crawl
   * is whole. With too little time left, the audit and llms.txt wait for
   * the next run.
   */
  deadline?: Date;
  /**
   * Only these parts of the day's run (a service's "check again" runs the
   * audit alone, with the llms.txt it makes due). The day's schedule still
   * decides whether each is due. Left out, every part.
   */
  only?: RunPart[];
  /** Audit now, whatever the day and however often today: a person asked for it. */
  auditNow?: boolean;
  /**
   * Told what the run is doing as it goes: each part as it starts (with
   * its piece, for the writing), a check's answers as they come in (done
   * of total) and the audit's pages as they're read.
   */
  onProgress?: (progress: RunProgress) => void;
  /** Told how many pages the audit's crawl has read so far, after each one. */
  onAuditPage?: (pages: number) => void;
};

/** What a run is doing now, for `onProgress`: its job, the piece it's on, and how far it has got where that's counted. */
export type RunProgress = { job: RunStep["job"]; piece?: string; done?: number; total?: number };

/** The parts of a run, as its log names them: a check, the site read again for the brief, the writing (planning, drafts, revisions, sending), pages found live, the audit, a fix and llms.txt. */
export type RunPart = "track" | "brief" | "write" | "live" | "audit" | "fix" | "llms";

/** With a deadline, the crawl stops this long before it: time for the rest of the audit and the run. */
const AUDIT_MARGIN_MS = 45_000;
/** A crawl that would have less time than this isn't started. */
const MIN_CRAWL_MS = 30_000;
/** Nor is llms.txt rebuilt with less than this left. */
const MIN_LLMS_MS = 20_000;
/** Looking for live pages gets at most this long, and isn't started with less than MIN_LIVE_MS beyond what the audit needs. */
const LIVE_MS = 90_000;
const MIN_LIVE_MS = 15_000;
const msLeft = (deadline: Date | undefined) => (deadline ? deadline.getTime() - Date.now() : Infinity);
/** A Google service account to read Search Console with (GOOGLE_SERVICE_ACCOUNT_FILE or _JSON). */
function googleReady() {
  try {
    return Boolean(loadServiceAccount());
  } catch {
    return false;
  }
}

export { LOGGED_SPEND, loggedSpend, monthSpending, writingSpend } from "./spending.ts";

/** A queue promises its answers within this. */
const QUEUE_WAIT_MS = 45 * 60_000;

/** Jobs a run already did today, so a second run the same day does nothing twice. */
function doneToday(workspace: string, day: string) {
  let text = "";
  try {
    text = fs.readFileSync(path.join(workspace, FILES.log), "utf8");
  } catch {
    return new Set<string>();
  }
  return new Set(
    parseLog(text)
      .value.filter((entry) => entry.command === "run" && entry.day === day && Array.isArray(entry.jobs))
      .flatMap((entry) => entry.jobs as string[]),
  );
}

async function allRecords(store: FileCheckStore) {
  const out: CheckRecords[] = [];
  for (const id of await store.listChecks()) out.push(await store.light(id));
  return out;
}

/**
 * Before today's check: answers earlier checks left in a provider's queue
 * are collected, each check its own step. Says whether the latest check,
 * cut off this week, is to be gone on with whole (`resume`): on a tracking
 * day that's instead of a new one, unless all it waits for is the queue's
 * answers, or a check of its own was due since it started (`slot`: today,
 * when tracking daily, or the time of day). Then what was asked is read
 * and the rest is left, so every slot has the answers of its own day.
 */
async function finishEarlier(workspace: string, loaded: Workspace, options: RunOptions, now: Date, trackDay: boolean, slot: Date | null): Promise<{ steps: RunStep[]; resume: boolean }> {
  const store = new FileCheckStore(workspace);
  const id = (await store.listChecks()).at(-1);
  const latest = id ? await store.loadCheck(id) : null;
  const cutOff = latest && latest.status !== "done" && ageInDays(latest, now) < 7 ? { run: latest, states: jobStates(latest, await store.records(latest.id)) } : null;
  const onlyWaiting = cutOff?.states.some((job) => job.state === "posted") && cutOff.states.every((job) => settledJob(job) || job.state === "posted");
  const resume = Boolean(cutOff && (!trackDay || (!onlyWaiting && !(slot && Date.parse(cutOff.run.createdAt) < slot.getTime()))));
  const earlier = (await checksToCollect(store)).map(({ run }) => run);
  if (cutOff && !resume && !earlier.some((run) => run.id === cutOff.run.id) && cutOff.states.some((job) => job.state === "parse")) earlier.push(cutOff.run);
  const steps: RunStep[] = [];
  for (const run of earlier) if (!resume || run.id !== cutOff!.run.id) steps.push(await carryOut(workspace, loaded, store, run, options, now, true));
  return { steps, resume };
}

/**
 * The weekly check: a new one on tracking days, or the one cut off this
 * week finished (`resume`). `windowStart`: with times of day, when this
 * one's began; a check done since then is this one.
 */
async function runCheck(workspace: string, loaded: Workspace, startNew: boolean, options: RunOptions, now: Date, resume: boolean, forRecheck = false, windowStart: Date | null = null): Promise<RunStep | null> {
  const store = new FileCheckStore(workspace);
  const ids = await store.listChecks();
  const latest = ids.length ? await store.loadCheck(ids.at(-1)!) : null;
  const recent = latest && ageInDays(latest, now) < 7;
  if (!startNew && !resume) return null;
  // A tracking day starts a new check unless one finished in the last few days (say, run by hand on Friday),
  // fewer when the tracking days are closer than that (daily: only a check already today).
  // (A re-check that's due goes ahead anyway: the earlier check came before its date.)
  const enough = windowStart ? Boolean(latest && Date.parse(latest.createdAt) >= windowStart.getTime()) : Boolean(recent && ageInDays(latest!, now) < Math.min(4, trackingGap(loaded.settings.schedule.track)));
  if (startNew && !forRecheck && enough && latest!.status === "done") return { job: "check", outcome: "skipped", detail: `a check finished ${latest!.id} is recent enough`, spentUsd: 0 };
  if (!loaded.profile.name || !askedQuestions(loaded).length || !loaded.settings.assistants.length) {
    return { job: "check", outcome: "skipped", detail: "the brand files aren't ready (a name, questions not paused and assistants are needed)", spentUsd: 0 };
  }

  const planned = planFromWorkspace(loaded, { questions: options.questions });
  const run = resume ? mergeRun(latest!, planned, await store.records(latest!.id)) : createRun({ id: newCheckId(ids, now), ...planned, now });
  return carryOut(workspace, loaded, store, run, options, now);
}

/** Works on one check within the caps, then writes its report. `settle`: only finish what was already asked (processCheck). */
async function carryOut(workspace: string, loaded: Workspace, store: FileCheckStore, run: CheckRun, options: RunOptions, now: Date, settle = false): Promise<RunStep> {
  const records = await store.records(run.id);
  const inPlan = [...new Set(run.plan.map((item) => item.surface))];
  const { surfaces } = options.ask ? { surfaces: inPlan.map((key) => getSurface(key)) } : await runnableSurfaces(inPlan);
  if (!options.extract && !extractRoute(run.extractModel)) return { job: "check", outcome: "skipped", detail: "no OpenAI or OpenRouter key in .env", spentUsd: 0 };
  if (!surfaces.length) return { job: "check", outcome: "skipped", detail: "no assistant can be asked (keys or credit)", spentUsd: 0 };
  const budget = allowance({ caps: loaded.settings.caps, check: records, all: await allRecords(store), now, otherMonthUsd: loggedSpend(workspace, monthStart(now)) });
  const states = jobStates(run, records);
  const open = states.filter((job) => !settledJob(job));
  const waiting = open.filter((job) => job.state === "posted");
  if (open.length && !waiting.length && budget.answers && budget.answers.left < 1 && open.every((job) => job.state === "todo")) return { job: "check", outcome: "stopped", detail: `this month's ceiling on answers is reached (${budget.answers.used} of ${budget.answers.cap})`, spentUsd: 0 };
  // Answers waiting in a queue are paid for: they're collected and stored whatever is left, and read when there's room.
  if (open.length && !waiting.length && budget.usd < leastUsd(open, run.extractModel, { queued: !options.ask && options.queue !== false })) return { job: "check", outcome: "stopped", detail: `the ${budget.limit === "check" ? "per-check" : "monthly"} cap is reached`, spentUsd: 0 };

  await store.saveCheck(run);
  let release: () => Promise<void>;
  try {
    release = await store.lock(run.id);
  } catch (error) {
    if (error instanceof CheckBusy) return { job: "check", outcome: "skipped", detail: error.message, spentUsd: 0 };
    throw error;
  }
  let result;
  try {
    result = await processCheck(store, run.id, {
      budgetUsd: budget.usd,
      only: surfaces.map((surface) => surface.key),
      ask: options.ask,
      extract: options.extract,
      ...(budget.answers ? { answersLeft: budget.answers.left } : {}),
      ...(settle
        ? { settle }
        : options.queue === false
          ? {}
          : { queue: { ...options.queue, waitMs: Math.max(0, Math.min(options.queue?.waitMs ?? QUEUE_WAIT_MS, msLeft(options.deadline) - AUDIT_MARGIN_MS)) } }),
      log: options.log,
      now: () => options.now ?? new Date(),
      onProgress: (done, total) => options.onProgress?.({ job: "check", done, total }),
    });
  } finally {
    await release();
  }
  // Search and visit numbers from the add-ons that are set up, then the report, with published pieces' before and after.
  const extras = result.status === "done" ? await fetchExtras(store, run.id, loaded.settings, { now }) : [];
  for (const line of extras) options.log?.(line);
  // The pages the answers cite most, read for who they name (free; at most 50, kept a month). A test that fakes
  // the assistants and gives no fetcher reads none.
  const fetcher = options.fetcher ?? (options.ask ? null : fetchPage);
  if (result.status === "done" && fetcher) {
    const read = await readCheckPages(workspace, { records: await store.records(run.id), ownDomains: loaded.profile.domains }, { fetcher, limit: options.citedPages, log: options.log }).catch(() => null);
    if (read) options.log?.(`Cited pages: ${read.read} read, ${read.refused} refused, ${read.failed} failed, ${read.kept} kept from earlier.`);
  }
  // Re-checks first, so the report's "what was done" sees their results.
  const published = await recheckStatus(workspace, now);
  const view = await loadView(store, run.id, now);
  // Alerts once the check is whole, so a check finished over two runs raises them once.
  const alerts = result.status === "done" ? (view?.dashboard.alerts ?? []) : [];
  if (view?.report.totals.answers) {
    const full = { ...view, ...(published.length ? { published } : {}), offer: offerLine("report", loaded.settings) };
    const dir = path.join(workspace, "reports");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${run.id}.md`), reportMarkdown(full));
    fs.writeFileSync(path.join(dir, `${run.id}.html`), reportHtml(full));
  }
  return {
    job: "check",
    outcome: result.status === "done" ? "done" : result.status === "failed" ? "failed" : "stopped",
    detail: `check ${run.id}: ${result.asked} ${settle ? "collected" : "asked"}, ${result.remaining} left${result.reason ? `; ${result.reason}` : ""}`,
    spentUsd: result.spentUsd,
    check: run.id,
    ...(alerts.length ? { alerts } : {}),
  };
}

/** Plan, research, write what's due, revise from comments, send what's approved. */
async function runWriting(workspace: string, loaded: Workspace, options: RunOptions, now: Date): Promise<RunStep[]> {
  const steps: RunStep[] = [];
  const brand = loaded.profile.name || "your business";
  const today = localDay(now);

  // Pieces due to be written: dated today or earlier and not drafted yet, at most a day's share of
  // the weekly pace. They're claimed ("writing") before the plan is refreshed, because a refresh
  // moves pieces that aren't being written to the days ahead, and they'd never come due.
  const draftOf = (id: string) => path.join(pieceDir(workspace, id), DRAFT_FILE);
  // A page that compares or recommends must present the business from its facts (the editor's "brand" check):
  // with too few sourced facts it would fail, so it waits, and the day's other pieces are written instead.
  const { formats } = loadFormats(workspace);
  const factsShort = loaded.profile.name && sourcedFacts(loaded.facts) < BRAND_FACTS_NEEDED;
  const waitsForFacts = (piece: Piece) => Boolean(factsShort && formats.get(formatId(piece.format) ?? "")?.compares);
  const isDue = (piece: Piece) =>
    piece.kind === "new_page" &&
    (piece.status === "planned" || piece.status === "researched" || piece.status === "writing") &&
    Boolean(piece.date) &&
    piece.date! <= today &&
    !fs.existsSync(draftOf(piece.id)) &&
    !waitsForFacts(piece);
  const waiting = (loadPlan(workspace)?.pieces ?? []).filter((piece) => piece.kind === "new_page" && (piece.status === "planned" || piece.status === "researched" || piece.status === "writing") && Boolean(piece.date) && piece.date! <= today && !fs.existsSync(draftOf(piece.id)) && waitsForFacts(piece));
  const perDay = Math.min(options.newPieces ?? Infinity, Math.max(1, Math.ceil(loaded.settings.content.perWeek / Math.max(1, loaded.settings.content.days.length))));
  // Live pages due to be improved, at a pace of their own. Noted before the refresh, which dates them ahead again.
  const improving = loaded.settings.content.improvementsPerWeek ?? 0;
  const toImprove = (piece: Piece) => piece.kind === "refresh" && (piece.status === "planned" || piece.status === "researched" || piece.status === "writing");
  const improveIds = improving > 0 ? rank((loadPlan(workspace)?.pieces ?? []).filter((piece) => toImprove(piece) && Boolean(piece.date) && piece.date! <= today)).sort((a, b) => Number(b.pinned) - Number(a.pinned)).map((piece) => piece.id) : [];
  const hadPlan = loadPlan(workspace) !== null;
  // The oldest date first; on one day, a piece the owner pinned there (`plan <piece> --next`) before the rest.
  const dueIds = rank((loadPlan(workspace)?.pieces ?? []).filter(isDue))
    .sort((a, b) => a.date!.localeCompare(b.date!) || Number(b.pinned) - Number(a.pinned))
    .slice(0, perDay)
    .map((piece) => piece.id);
  for (const id of dueIds) setPieceStatus(workspace, id, "writing", now, brand);

  options.onProgress?.({ job: "plan" });
  const made = await makePlan(workspace, { now });
  steps.push({ job: "plan", outcome: "done", detail: `${made.plan.pieces.length} pieces; ${made.added.length} new, ${made.withdrawn.length} withdrawn`, spentUsd: 0 });
  if (waiting.length) {
    const sourced = sourcedFacts(loaded.facts);
    steps.push({
      job: "draft",
      piece: waiting[0].id,
      outcome: "skipped",
      detail: `${waiting.length === 1 ? "a page that compares waits" : `${waiting.length} pages that compare wait`} for facts: the fact base has ${sourced} sourced fact${sourced === 1 ? "" : "s"} about ${loaded.profile.name}, and a comparison needs ${BRAND_FACTS_NEEDED} (what it sells, its prices, why customers choose it)`,
      spentUsd: 0,
    });
  }

  const model = loaded.settings.schedule.writerModel;
  // writer_model: none leaves the writing to the agent; the run still plans, researches and sends what's approved.
  const writer = options.writer === undefined ? (model === "none" ? null : apiWriter(model)) : options.writer;
  const store = new FileCheckStore(workspace);
  // Writing shares the caps with the checks: this run may spend up to the per-run cap, within what's left of the month.
  const since = monthStart(now);
  let checksThisMonth = 0;
  for (const records of await allRecords(store)) checksThisMonth += spendOf(records, since).total;
  const loggedBefore = loggedSpend(workspace, since);
  const cap = () => {
    const thisRun = loggedSpend(workspace, since) - loggedBefore;
    return Math.max(0, Math.min(loaded.settings.caps.perRunUsd - thisRun, loaded.settings.caps.perMonthUsd - checksThisMonth - loggedSpend(workspace, since)));
  };
  const worst = writer ? writingWorstCase(model) : 0;
  const analyst = !writer ? null : options.analyst !== undefined ? options.analyst : options.writer === undefined ? apiAnalyst() : null;

  // Topics that don't run out: with fewer than two weeks of new pages left, a round of topic finding adds more.
  // Google's suggestions and Search Console are free; the writing model picks (rules do without a key);
  // a DataForSEO login, if there is one, adds search volumes. Needs buyer questions or seed terms to start from.
  const left = made.plan.pieces.filter((piece) => piece.kind === "new_page" && (piece.status === "planned" || piece.status === "researched")).length;
  const needed = loaded.settings.content.perWeek * 2 - left;
  const login = process.env.DATAFORSEO_LOGIN;
  const password = process.env.DATAFORSEO_PASSWORD;
  const startable = loaded.questions.length > 0 || loadTopics(workspace).seeds.length > 0;
  if (needed > 0 && options.newPieces !== 0 && loaded.settings.keywords.research && startable) {
    const propose = options.proposeSeeds === undefined ? (model === "none" ? null : seedProposer(model)) : options.proposeSeeds;
    const pick = options.pickTopics === undefined ? (model === "none" ? null : topicPicker(model)) : options.pickTopics;
    const dataforseo = login && password ? { login, password } : null;
    if (topicsQuote(needed, { model: propose || pick ? model : null, dataforseo: Boolean(dataforseo) }) > cap()) {
      steps.push({ job: "topics", outcome: "stopped", detail: "finding topics could go over the spending cap", spentUsd: 0 });
    } else {
      try {
        const found = await findTopics(workspace, {
          wanted: needed,
          propose,
          pick,
          dataforseo,
          fetcher: options.keywordFetcher,
          // A test's saved answers need no pause between requests.
          suggestDelayMs: options.keywordFetcher ? 0 : undefined,
          now,
        });
        const replanned = await makePlan(workspace, { now });
        const notes = [
          found.suggestionsBlocked ? "Google's suggestions didn't answer, so the round went without some of them" : "",
          found.dataforseoProblem ? `DataForSEO: ${found.dataforseoProblem}` : "",
        ].filter(Boolean);
        steps.push({
          job: "topics",
          outcome: "done",
          detail: `${found.added.length} new topic(s), picked by ${found.pickedBy === "model" ? "the writing model" : "simple rules"} from ${found.found.candidates} candidates; ${replanned.added.length} added to the plan${notes.length ? `. ${notes.join(". ")}` : ""}`,
          spentUsd: found.spentUsd,
        });
      } catch (error) {
        steps.push({ job: "topics", outcome: "failed", detail: (error as Error).message, spentUsd: 0 });
      }
    }
  }
  // A first plan starts today when asked: its best pieces (a day's share) are claimed for today, and the rest keep the next days.
  if (options.firstPieceToday && !hadPlan && !dueIds.length) {
    const first = loadPlan(workspace)!;
    const claimed = new Set(rank(first.pieces.filter((piece) => piece.kind === "new_page" && piece.status === "planned")).slice(0, perDay).map((piece) => piece.id));
    if (claimed.size) {
      const stamp = now.toISOString();
      const pieces = schedule(first.pieces.map((piece) => (claimed.has(piece.id) ? { ...piece, status: "writing" as const, date: today, updatedAt: stamp } : piece)), first.pace, now);
      const updated = { ...first, updatedAt: stamp, pieces };
      savePlan(workspace, updated, planMarkdown(updated, brand, now));
      dueIds.push(...claimed);
    }
  }
  const pages = sitePages(workspace);
  const materialFor = writingMaterial(workspace, loaded);
  const polish = (piece: Piece, comments: string[]) => polishDraft({ workspace, writer, worst, cap, material: materialFor, now, checkLink: options.checkLink }, piece, comments);

  const plan = loadPlan(workspace)!;
  const due = dueIds.map((id) => plan.pieces.find((piece) => piece.id === id)).filter((piece): piece is Piece => piece?.status === "writing" && !fs.existsSync(draftOf(piece.id)));
  const report = plan.basedOn.check ? await (async () => {
    const run = await store.loadCheck(plan.basedOn.check!).catch(() => null);
    return run ? buildReport(run, await store.light(run.id)) : null;
  })() : null;

  for (const piece of due) {
    const research = path.join(pieceDir(workspace, piece.id), "research.md");
    if (!fs.existsSync(research)) {
      options.onProgress?.({ job: "research", piece: piece.id });
      const researched = await buildResearch({ workspace, piece, brand: { name: loaded.profile.name, aliases: loaded.profile.aliases }, report, facts: loaded.facts, pages, fetcher: options.fetcher, now });
      steps.push({ job: "research", piece: piece.id, outcome: "done", detail: `${researched.cited} cited page(s) read`, spentUsd: 0 });
    }
    if (!writer) {
      steps.push({ job: "draft", piece: piece.id, outcome: "skipped", detail: model === "none" ? "writer_model is none: it waits for the agent" : "no agent and no OpenAI or OpenRouter key to write with: it waits for the agent", spentUsd: 0 });
      continue;
    }
    if (worst > cap()) {
      steps.push({ job: "draft", piece: piece.id, outcome: "stopped", detail: "writing it could go over the spending cap", spentUsd: 0 });
      break;
    }
    const current = loadPlan(workspace)!.pieces.find((item) => item.id === piece.id)!;
    // The pack's outline, and what each cited page covers and misses: an agent's job, done here when there's none.
    if (analyst && worst + smallWorstCase(model) <= cap()) {
      try {
        const material = materialFor(current);
        const readUsd = await fillResearch(workspace, analyst, current, material.facts, material.format, now);
        if (readUsd) steps.push({ job: "research", piece: piece.id, outcome: "done", detail: "the outline and what each cited page covers and misses are written", spentUsd: readUsd });
      } catch (error) {
        steps.push({ job: "research", piece: piece.id, outcome: "failed", detail: `the pack's outline wasn't written (${(error as Error).message}): the draft goes on without it`, spentUsd: 0 });
      }
    }
    options.onProgress?.({ job: "draft", piece: piece.id });
    let written;
    try {
      written = await draftWithApi(writer, materialFor(current));
    } catch (error) {
      steps.push({ job: "draft", piece: piece.id, outcome: "failed", detail: (error as Error).message, spentUsd: 0 });
      continue;
    }
    logWriting(workspace, piece.id, written.model, written.costUsd, "draft", now);
    const file = draftOf(piece.id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, written.draft, { flag: "wx" });
    const { edited, spent } = await polish(current, []);
    const passes = edited.scorecard.passes;
    // Its cover and charts, drawn in the site's colours (free).
    const pictures = loaded.settings.images;
    if (pictures.covers !== "none" || pictures.charts) {
      try {
        const colors = pictures.colors.length ? pictures.colors : loaded.profile.site ? await detectColors(workspace, loaded.profile.site, options.fetcher ?? fetchPage) : [];
        makeImages(workspace, piece.id, { brand, colors, covers: pictures.covers === "svg", charts: pictures.charts });
      } catch {}
    }
    setPieceStatus(workspace, piece.id, passes ? "review" : "writing", now, brand);
    steps.push({
      job: "draft",
      piece: piece.id,
      outcome: passes ? "done" : "stopped",
      detail: passes ? `v${edited.version.n} passes the editor; waiting for the owner` : `v${edited.version.n} doesn't pass the editor yet (${edited.scorecard.counts.fail} failed): it waits for the agent`,
      spentUsd: written.costUsd + spent,
    });
  }

  // Live pages due to be improved. One that can't be today (its text isn't in its HTML, say) gives its place to the next by rank.
  let improvements = improveIds.length ? Math.min(options.improvements ?? Infinity, dayShare(improving, loaded.settings.content.days)) : 0;
  let rewritesLeft = options.rewrites ?? Infinity;
  if (improvements > 0 && !writer) {
    steps.push({ job: "improve", piece: improveIds[0], outcome: "skipped", detail: model === "none" ? "writer_model is none: it waits for the agent" : "no agent and no OpenAI or OpenRouter key to write with: it waits for the agent", spentUsd: 0 });
  } else if (improvements > 0) {
    const open = loadPlan(workspace)!.pieces.filter(toImprove);
    const queue = [...improveIds, ...rank(open).map((piece) => piece.id).filter((id) => !improveIds.includes(id))];
    let tries = improvements * 4;
    for (const id of queue) {
      if (improvements <= 0 || tries <= 0) break;
      const current = loadPlan(workspace)!;
      const piece = current.pieces.find((item) => item.id === id);
      if (!piece || !toImprove(piece) || !improvable(workspace, piece, current, now)) continue;
      tries--;
      options.onProgress?.({ job: "improve", piece: id });
      const before = piece.status === "writing" ? "researched" : piece.status;
      setPieceStatus(workspace, id, "writing", now, brand);
      let made;
      try {
        made = await writeImprovement({ workspace, loaded, writer: writer!, analyst, model, rewritesLeft, report, pages, material: materialFor, worst, cap, fetcher: options.pageFetcher ?? options.fetcher, checkLink: options.checkLink, now }, { ...piece, status: "writing" });
      } catch (error) {
        setPieceStatus(workspace, id, before, now, brand);
        steps.push({ job: "improve", piece: id, outcome: "failed", detail: (error as Error).message, spentUsd: 0 });
        continue;
      }
      if (made.outcome !== "written") {
        setPieceStatus(workspace, id, before, now, brand);
        steps.push({ job: "improve", piece: id, outcome: made.outcome === "waits" ? "skipped" : "stopped", detail: made.detail, spentUsd: made.spentUsd });
        if (made.outcome === "stopped") break;
        holdImprovement(workspace, id, made.detail, now);
        continue;
      }
      improvements--;
      if (made.kind === "rewrite") rewritesLeft--;
      // A page the kit made has its cover and charts drawn again from the new text; any other keeps its own pictures.
      const pictures = loaded.settings.images;
      if (improvementInfo(workspace, id)?.from === "piece" && (pictures.covers !== "none" || pictures.charts)) {
        try {
          const colors = pictures.colors.length ? pictures.colors : loaded.profile.site ? await detectColors(workspace, loaded.profile.site, options.fetcher ?? fetchPage) : [];
          makeImages(workspace, id, { brand, colors, covers: pictures.covers === "svg", charts: pictures.charts });
        } catch {}
      }
      setPieceStatus(workspace, id, made.passes ? "review" : "writing", now, brand);
      steps.push({ job: "improve", piece: id, outcome: made.passes ? "done" : "stopped", detail: made.detail, spentUsd: made.spentUsd });
    }
  }

  // Drafts with the owner's open comments: revised to answer them.
  for (const piece of loadPlan(workspace)!.pieces.filter((item) => (item.status === "review" || item.status === "writing") && fs.existsSync(path.join(pieceDir(workspace, item.id), DRAFT_FILE)))) {
    const comments = openComments(workspace, piece.id);
    if (!comments.length || !writer) continue;
    options.onProgress?.({ job: "revise", piece: piece.id });
    if (worst > cap()) {
      steps.push({ job: "revise", piece: piece.id, outcome: "stopped", detail: "revising it could go over the spending cap", spentUsd: 0 });
      break;
    }
    const { edited, spent } = await polish(piece, comments);
    setPieceStatus(workspace, piece.id, edited.scorecard.passes ? "review" : "writing", now, brand);
    steps.push({ job: "revise", piece: piece.id, outcome: edited.scorecard.passes ? "done" : "stopped", detail: `v${edited.version.n} answers ${comments.length} comment(s)${edited.scorecard.passes ? "" : ", but doesn't pass the editor yet"}`, spentUsd: spent });
  }

  // Approved pieces: to each target in the schedule, as drafts.
  for (const piece of loadPlan(workspace)!.pieces.filter((item) => item.status === "approved")) {
    const sent = loadPublish(workspace, piece.id)?.targets ?? {};
    for (const target of loaded.settings.schedule.publish as Target[]) {
      if (sent[target]) continue;
      options.onProgress?.({ job: "publish", piece: piece.id });
      try {
        const { result } = await publishPiece(workspace, piece.id, target, { ...options.publish, push: true, fetcher: options.publishFetcher, now });
        const change = result.way === "document" ? `${target === "document" ? "a document" : `${target} can't hold this change, so it's a document`} with the steps: ${String(result.file)}` : result.way === "live" ? `live on ${target}` : `waiting on ${target}; the page stays as it is until it's applied there`;
        steps.push({ job: "publish", piece: piece.id, outcome: "done", detail: result.way ? change : `sent to ${target} as a draft`, spentUsd: 0 });
      } catch (error) {
        const detail = error instanceof PublishBlocked ? error.reasons.join("; ") : (error as Error).message;
        steps.push({ job: "publish", piece: piece.id, outcome: error instanceof PublishBlocked ? "skipped" : "failed", detail: `${target}: ${detail}`, spentUsd: 0 });
      }
    }
  }
  return steps;
}

/** What waits for the owner: drafts to approve or comment on, and anything stuck. */
export function waitingForOwner(workspace: string): string[] {
  const plan = loadPlan(workspace);
  if (!plan) return [];
  return plan.pieces
    .filter((piece) => piece.status === "review")
    .map((piece) => `approve or comment on ${piece.id} (content/${piece.id}/draft.md): npx answerkit plan ${piece.id} --status approved, or npx answerkit comment ${piece.id} "..."`);
}

export async function runScheduled(workspace: string, options: RunOptions = {}): Promise<RunReport> {
  const now = options.now ?? new Date();
  useEnvFile(options.envFile === undefined ? path.join(workspace, FILES.env) : options.envFile);
  loadEnv();
  const loaded = loadWorkspace(workspace);
  const schedule = loaded.settings.schedule;
  const weekday = WEEKDAYS[now.getDay()];
  const day = localDay(now);
  const done = doneToday(workspace, day);
  const steps: RunStep[] = [];
  const jobs: string[] = [];

  // A job that fails isn't marked done, so a second run the same day tries it again.
  const failed = (job: RunStep["job"], error: unknown): RunStep => ({ job, outcome: "failed", detail: error instanceof Error ? error.message : String(error), spentUsd: 0 });
  // With `rechecks` in `track`, a check also runs on days a published piece's re-check is due.
  const wants = (part: RunPart) => !options.only || options.only.includes(part);
  if (wants("track")) {
    // With times of day, each is a check of its own, done once; before the first, none is due.
    const window = schedule.times ? trackingWindow(schedule.times, now) : null;
    const trackJob = window ? `track@${window.time}` : "track";
    const trackOpen = !done.has(trackJob) && (window !== null || !schedule.times);
    // A check whose answers are still to come may be the one a re-check waits for: it's collected before another starts.
    const recheckDue = schedule.track.includes("rechecks") && trackOpen && !(await checksToCollect(new FileCheckStore(workspace))).length && (await recheckStatus(workspace, now)).some((item) => item.state === "due");
    const trackDay = (schedule.track.includes(weekday) || recheckDue) && trackOpen;
    try {
      // Yesterday's answers first. On a day with no new check, this week's is gone on with whole.
      const slot = window?.start ?? (trackingGap(schedule.track) === 1 ? new Date(now.getFullYear(), now.getMonth(), now.getDate()) : null);
      const earlier = await finishEarlier(workspace, loaded, options, now, trackDay, slot);
      steps.push(...earlier.steps);
      const check = await runCheck(workspace, loaded, trackDay, options, now, earlier.resume, recheckDue && !schedule.track.includes(weekday), window?.start ?? null);
      if (check) steps.push(check);
      if (trackDay && check?.outcome !== "failed") jobs.push(trackJob);
    } catch (error) {
      steps.push(failed("check", error));
    }
  }

  // The site read again for the brand brief, once it has been read a first time: what changed is proposed, nothing is replaced.
  const everyDays = loaded.settings.briefEveryDays ?? 0;
  const lastRead = everyDays > 0 ? loadBriefRecord(workspace)?.readAt : undefined;
  const briefer = options.briefer === undefined ? (schedule.writerModel === "none" || options.writer !== undefined ? null : apiBriefer(schedule.writerModel)) : options.briefer;
  if (wants("brief") && briefer && lastRead && !done.has("brief") && now.getTime() - Date.parse(lastRead) >= everyDays * DAY_MS) {
    options.onProgress?.({ job: "brief" });
    try {
      let checks = 0;
      for (const records of await allRecords(new FileCheckStore(workspace))) checks += spendOf(records, monthStart(now)).total;
      const left = Math.min(loaded.settings.caps.perRunUsd, loaded.settings.caps.perMonthUsd - checks - loggedSpend(workspace, monthStart(now)));
      const reading = await readBrief(workspace, { briefer, fetcher: options.pageFetcher ?? options.fetcher, now, mayCost: () => briefWorstCase(schedule.writerModel) <= left });
      const { length } = reading.proposals;
      steps.push({ job: "brief", outcome: "done", detail: `${reading.pages.length} pages of your site read again; ${length ? `${length} change${length === 1 ? "" : "s"} to look at (npx answerkit brief)` : "nothing new for the brief"}`, spentUsd: reading.spentUsd });
      jobs.push("brief");
    } catch (error) {
      steps.push(error instanceof BriefError ? { job: "brief", outcome: "skipped", detail: error.message, spentUsd: 0 } : failed("brief", error));
    }
  }

  if (wants("write") && schedule.write.includes(weekday) && !done.has("write")) {
    try {
      const written = await runWriting(workspace, loadWorkspace(workspace), options, now);
      steps.push(...written);
      if (!written.some((step) => step.outcome === "failed")) jobs.push("write");
    } catch (error) {
      steps.push(failed("draft", error));
    }
  }

  // Pages found live (free), every day: a piece sent as a draft is recorded published once its page shows it, as `answerkit published` records it.
  // With too little time left it waits for the next run, without a word (nothing is lost by a day).
  if (wants("live") && msLeft(options.deadline) - AUDIT_MARGIN_MS - MIN_CRAWL_MS >= MIN_LIVE_MS) {
    options.onProgress?.({ job: "live" });
    try {
      const until = new Date(Math.min(Date.now() + LIVE_MS, options.deadline ? options.deadline.getTime() - AUDIT_MARGIN_MS - MIN_CRAWL_MS : Infinity));
      const found = await findLive(workspace, { credentials: options.publish?.credentials, fetcher: options.pageFetcher ?? options.fetcher ?? fetchPage, apiFetcher: options.publishFetcher, now, until, articleAddress: options.articleAddress });
      for (const item of found) {
        if (item.outcome === "live" || item.outcome === "unreadable") steps.push({ job: "live", piece: item.piece, outcome: "done", detail: item.outcome === "live" ? `live at ${item.url}` : `live at ${item.url}, but ${item.note}`, spentUsd: 0 });
        else if (item.changed && item.outcome !== "waiting") steps.push({ job: "live", piece: item.piece, outcome: "skipped", detail: item.note, spentUsd: 0 });
      }
    } catch (error) {
      steps.push(failed("live", error));
    }
  }

  // Re-audits (free): the fixes that have landed are marked done. A crawl a run stopped at its deadline is carried on, whatever the day.
  const unfinished = unfinishedCrawl(workspace, now);
  if (wants("audit") && (options.auditNow || ((schedule.audit.includes(weekday) || unfinished) && !done.has("audit")))) {
    try {
      const site = loaded.profile.site;
      const crawlMs = msLeft(options.deadline) - AUDIT_MARGIN_MS;
      if (!site) steps.push({ job: "audit", outcome: "skipped", detail: "no site in profile.yaml", spentUsd: 0 });
      else if (crawlMs < MIN_CRAWL_MS) steps.push({ job: "audit", outcome: "skipped", detail: "no time left in this run; the next run audits", spentUsd: 0 });
      else {
        options.onProgress?.({ job: "audit", done: 0 });
        const cited = await aiCitations(workspace, site).catch(() => null);
        const importance = importanceFrom(latestAudit(workspace)?.result.search);
        // Search Console, as `answerkit audit` reads it: the property answerkit.yaml names, when there is a service account to read it with.
        const searchConsole = loaded.settings.searchConsole && (options.searchPost || googleReady()) ? loaded.settings.searchConsole : null;
        const { result, crawl } = await auditSite(site, { fetch: options.auditFetch, maxPages: loaded.settings.audit?.pages, publicOnly: options.publicOnly, carryOn: unfinished, ...(Number.isFinite(crawlMs) ? { timeLimitMs: crawlMs } : {}), clock: options.crawlClock, now, previous: latestCrawl(workspace)?.crawl ?? null, cited, importance, factPrices: factPrices(loaded.facts), searchConsole, searchPost: options.searchPost, cruxKey: process.env.CRUX_API_KEY || null, published: allPublished(workspace).flatMap((record) => (record.live?.url ? [record.live.url] : [])), useBrowser: !options.auditFetch && !options.publicOnly, declaredDoors: loaded.profile.forAgents, repo: siteRepository(workspace, loaded.settings), onPage: (pages) => {
          options.onAuditPage?.(pages);
          options.onProgress?.({ job: "audit", done: pages });
        } });
        if (options.deadline && crawl.requests?.stopped === "time") {
          saveUnfinishedCrawl(workspace, crawl);
          steps.push({ job: "audit", outcome: "stopped", detail: `the crawl reached this run's time limit after ${crawl.pages.length} page(s); the next run carries on`, spentUsd: 0 });
        } else {
          saveCrawl(workspace, crawl, now);
          saveAudit(workspace, result, now);
          clearUnfinishedCrawl(workspace);
          const synced = syncFixes(workspace, now);
          const carried = crawl.requests?.carried ? `; ${crawl.requests.carried} page(s) carried on from an earlier run` : "";
          const search = loaded.settings.searchConsole && !searchConsole ? "; Search Console left out: no Google service account" : result.searchError ? "; Search Console left out (see the audit's notes)" : "";
          steps.push({ job: "audit", outcome: "done", detail: `readiness ${result.score}/100; ${synced.done} fix(es) now done, ${synced.added} new${carried}${search}`, spentUsd: 0 });
          jobs.push("audit");
        }
      }
    } catch (error) {
      steps.push(failed("audit", error));
    }
  }

  // A fix a day (on the `fix` days): the next item from the audit, as plain steps or a draft pull request.
  if (wants("fix") && schedule.fix.includes(weekday) && !done.has("fix")) {
    options.onProgress?.({ job: "fix" });
    try {
      if (!latestAudit(workspace)) steps.push({ job: "fix", outcome: "skipped", detail: "no audit yet: run npx answerkit audit (or add audit days to the schedule)", spentUsd: 0 });
      else {
        const model = loaded.settings.schedule.writerModel;
        const made = await makeFix(workspace, {
          now,
          fetcher: options.pageFetcher ?? fetchPage,
          suggest: options.suggest === undefined ? (model === "none" ? null : pageSuggester(model)) : options.suggest,
          push: schedule.publish.includes("repo"),
          // Given sign-ins are the only ones used (a service running many sites), as when publishing.
          ...(options.publish?.credentials ? { token: repoTokens(options.publish.credentials) } : {}),
          repoFetcher: options.publishFetcher,
        });
        if (!made) steps.push({ job: "fix", outcome: "skipped", detail: "nothing left to fix from the latest audit", spentUsd: 0 });
        else steps.push({ job: "fix", outcome: "done", detail: `${made.record.title}${made.record.url ? ` (${made.record.url})` : ""}: ${made.record.delivery?.kind === "pull request" ? `draft pull request ${made.record.delivery.pullRequest ?? ""}`.trim() : made.record.delivery?.file}`, spentUsd: made.costUsd });
        jobs.push("fix");
      }
    } catch (error) {
      steps.push(failed("fix", error));
    }
  }

  // llms.txt, kept current (free): rebuilt after a crawl or once a published piece is live, and sent to the site's repository.
  const due = wants("llms") && loaded.profile.site ? llmsDue(workspace) : null;
  if (due && msLeft(options.deadline) < MIN_LLMS_MS) steps.push({ job: "llms", outcome: "skipped", detail: `${due}: no time left in this run; the next run writes it`, spentUsd: 0 });
  else if (due) {
    options.onProgress?.({ job: "llms" });
    try {
      // Given sign-ins are the only ones used (a service running many sites), as when publishing.
      const given = options.publish?.credentials;
      // A pull request is how `send: ask` asks; WordPress has none, so the run sends the plugin the kit's part only with `send: auto`.
      const toWordPress = !loaded.settings.publish.repo && Boolean(loaded.settings.publish.wordpress);
      const waits = toWordPress && loaded.settings.llms?.send !== "auto";
      const refreshed = await refreshLlms(workspace, {
        fetch: options.auditFetch,
        now,
        send: Boolean(loaded.settings.publish.repo) || (toWordPress && !waits),
        push: schedule.publish.includes("repo"),
        repoFetcher: options.publishFetcher,
        wordpressFetcher: options.publishFetcher,
        publicOnly: options.publicOnly,
        ...(given ? { token: repoTokens(given), wordpress: given.wordpress ?? null } : {}),
      });
      const links = refreshed.build.sections.reduce((sum, section) => sum + section.links.length, 0);
      const what = refreshed.changes.first ? "written" : refreshed.changes.added.length || refreshed.changes.removed.length ? `${refreshed.changes.added.length} added, ${refreshed.changes.removed.length} removed` : "no link changed";
      const sent = refreshed.sent
        ? refreshed.sent.mode === "base"
          ? `; committed to ${refreshed.sent.base}`
          : refreshed.sent.mode === "branch"
            ? `; ${refreshed.sent.pullRequest ? `pull request ${refreshed.sent.pullRequest.url}` : `branch ${refreshed.sent.branch}${refreshed.sent.pushed ? "" : " (not pushed)"}`}`
            : `; ${refreshed.sent.note ?? "the repository already has it"}`
        : refreshed.wordpress?.outcome === "sent" || refreshed.wordpress?.outcome === "unchanged"
          ? `; ${refreshed.wordpress.outcome === "sent" ? "sent to" : "already on"} the site's WordPress plugin`
          : refreshed.held
          ? `; not sent: ${refreshed.held}`
          : waits && refreshed.changed && loaded.settings.llms?.send !== "off"
            ? "; the WordPress plugin gets the kit's part from npx answerkit llms --send (send: auto sends it in the run)"
            : "";
      steps.push({ job: "llms", outcome: "done", detail: `${due}: ${links} link(s), ${what}${sent}`, spentUsd: 0 });
      jobs.push("llms");
    } catch (error) {
      steps.push(failed("llms", error));
    }
  }

  const spentUsd = steps.reduce((sum, step) => sum + step.spentUsd, 0);
  const waiting = waitingForOwner(workspace);
  const alerts = steps.flatMap((step) => step.alerts ?? []);
  appendLog(
    workspace,
    {
      command: "run",
      day,
      weekday,
      jobs,
      steps: steps.map(({ job, piece, outcome, detail }) => ({ job, ...(piece ? { piece } : {}), outcome, detail })),
      spentUsd: Number(spentUsd.toFixed(6)),
      waiting: waiting.length,
      ...(alerts.length ? { alerts: alerts.map((alert) => ({ kind: alert.kind, title: alert.title, detail: alert.detail, ...(alert.causes.length ? { causes: alert.causes } : {}) })) } : {}),
    },
    now,
  );
  return { day, weekday, steps, spentUsd, waiting, alerts };
}
