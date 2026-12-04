import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "../env.ts";
import { planMarkdown } from "../planning/make.ts";
import { loadPlan, savePlan, weekOf, type Piece, type Plan } from "../planning/plan.ts";
import { keywords } from "../planning/research.ts";
import { FileCheckStore } from "../tracking/file-store.ts";
import { textNames } from "../tracking/mentions.ts";
import { buildReport } from "../tracking/report.ts";
import { localDay } from "../tracking/run.ts";
import type { Fact } from "../workspace/formats.ts";
import { loadWorkspace } from "../workspace/load.ts";
import { parseDraft, sentences } from "../writing/draft.ts";
import { editPiece } from "../writing/edit.ts";
import { DRAFT_FILE, pieceDir, readComments } from "../writing/pieces.ts";
import { publishToWebflow, publishToWordPress } from "./cms.ts";
import { draftDocx } from "./docx.ts";
import { markdownToHtml } from "./markdown.ts";
import { publishToRepo } from "./repo.ts";
import { canonicalFor, staticPage, staticPagePath } from "./static.ts";
import { IMAGES_DIR, loadImages, withImages } from "../images/images.ts";

/* ---------------------------------------------------------------
   Publishing: an approved piece goes to the site as a draft (a pull
   request, a WordPress or Webflow draft, or a Word document); nothing
   is made live from here. Then the page is registered against its
   target questions and re-checked at two, four and eight weeks.

     content/<piece>/publish.json   where it went, when it goes live, its re-checks
   --------------------------------------------------------------- */

export const TARGETS = ["repo", "wordpress", "webflow", "document"] as const;
export type Target = (typeof TARGETS)[number];
export const RECHECK_WEEKS = [2, 4, 8];

export class PublishBlocked extends Error {
  readonly reasons: string[];
  constructor(reasons: string[]) {
    super(`Not ready to publish:\n${reasons.map((reason) => `- ${reason}`).join("\n")}`);
    this.reasons = reasons;
  }
}
export class PublishError extends Error {}

export type Recheck = { weeks: number; due: string; check: string | null; results: { question: string; named: number; total: number }[] | null };

export type PublishRecord = {
  piece: string;
  /** When the page is planned to go live (or went live): re-checks count from it. */
  publishDate: string;
  targets: Partial<Record<Target, { at: string } & Record<string, unknown>>>;
  /** The target questions as the last check before publishing saw them. */
  baseline: { question: string; questionId: string | null; named: number | null; total: number | null; check: string | null }[];
  rechecks: Recheck[];
  live: { url: string; date: string; indexnow: string | null } | null;
};

const recordFile = (workspace: string, id: string) => path.join(pieceDir(workspace, id), "publish.json");

export function loadPublish(workspace: string, id: string): PublishRecord | null {
  try {
    return JSON.parse(fs.readFileSync(recordFile(workspace, id), "utf8")) as PublishRecord;
  } catch {
    return null;
  }
}

function saveRecord(workspace: string, record: PublishRecord) {
  fs.mkdirSync(pieceDir(workspace, record.piece), { recursive: true });
  fs.writeFileSync(recordFile(workspace, record.piece), `${JSON.stringify(record, null, 2)}\n`);
}

export function allPublished(workspace: string): PublishRecord[] {
  const dir = path.join(workspace, "content");
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.map((name) => loadPublish(workspace, name)).filter((record): record is PublishRecord => record !== null);
}

const addDays = (day: string, days: number) => {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() + days);
  return localDay(date);
};
export const recheckDates = (publishDate: string) => RECHECK_WEEKS.map((weeks) => ({ weeks, due: addDays(publishDate, weeks * 7), check: null, results: null }));

/**
 * Sentences that use the business's own facts: a page with none has
 * nothing a reader (or an assistant) couldn't find elsewhere.
 */
export function firstHandFacts(text: string, facts: Fact[], brand: { name: string; aliases: string[] }) {
  const sourced = facts.filter((fact) => fact.status === "sourced").map((fact) => ({ fact, terms: keywords(fact.text) })).filter((item) => item.terms.length >= 2);
  const used = new Set<number>();
  for (const sentence of sentences(parseDraft(text).blocks)) {
    if (!(brand.name && textNames(sentence.text, brand)) && !/\b(we|our|us)\b/i.test(sentence.text)) continue;
    const words = keywords(sentence.text);
    for (const { fact, terms } of sourced) {
      if (terms.filter((term) => words.includes(term)).length / terms.length >= 0.5) used.add(fact.line);
    }
  }
  return [...used];
}

/** Why a piece can't go out yet, in plain words; empty when it can. */
export async function publishGates(workspace: string, piece: Piece, plan: Plan, now = new Date()) {
  const reasons: string[] = [];
  if (piece.kind === "placement") reasons.push("it's a placement brief: the owner does that outreach; nothing is published");
  if (piece.status !== "approved" && piece.status !== "published") {
    reasons.push(`the owner hasn't approved it (it's "${piece.status}"); when they do: npx answerkit plan ${piece.id} --status approved`);
  }
  const draft = path.join(pieceDir(workspace, piece.id), DRAFT_FILE);
  if (!fs.existsSync(draft)) {
    reasons.push(`there's no draft (content/${piece.id}/draft.md)`);
    return reasons;
  }
  // The editor's verdict on the draft as it is now, not as it was.
  const edited = await editPiece(workspace, piece.id, { offline: true, now });
  const card = edited.scorecard;
  if (!card.passes) reasons.push(`the draft doesn't pass the editor (${card.counts.fail} check${card.counts.fail === 1 ? "" : "s"} failed): npx answerkit edit ${piece.id}`);
  if (card.toConfirm) reasons.push(`${card.toConfirm} sentence${card.toConfirm === 1 ? " is" : "s are"} still marked [to confirm]`);
  if (card.humanReview) reasons.push("it's a translation no one has reviewed yet (add reviewed_by to its header once someone has)");
  const open = readComments(workspace, piece.id).filter((comment) => comment.open).length;
  if (open) reasons.push(`${open} comment${open === 1 ? " is" : "s are"} still open in comments.md`);
  const loaded = loadWorkspace(workspace);
  if (!firstHandFacts(fs.readFileSync(draft, "utf8"), loaded.facts, loaded.profile).length) {
    reasons.push("it uses none of the business's own facts from facts.md, so it says nothing a reader couldn't find elsewhere");
  }
  // The weekly limit: pieces first sent out this week, this one aside.
  const week = weekOf(localDay(now));
  const thisWeek = allPublished(workspace).filter((record) => {
    if (record.piece === piece.id) return false;
    const first = Object.values(record.targets).map((target) => target!.at).sort()[0];
    return first && weekOf(localDay(new Date(first))) === week;
  }).length;
  if (!loadPublish(workspace, piece.id) && thisWeek >= plan.pace.perWeek) {
    reasons.push(`${thisWeek} piece${thisWeek === 1 ? " has" : "s have"} already gone out this week, the limit in answerkit.yaml (content: per_week: ${plan.pace.perWeek})`);
  }
  return reasons;
}

/** The target questions' numbers in the latest check, as the "before". */
async function baselineFor(workspace: string, piece: Piece): Promise<PublishRecord["baseline"]> {
  const store = new FileCheckStore(workspace);
  const ids = await store.listChecks();
  for (const id of [...ids].reverse()) {
    const run = await store.loadCheck(id);
    if (!run) continue;
    const report = buildReport(run, await store.records(id));
    if (!report.totals.answers) continue;
    return piece.targetQuestions.map((question) => {
      const found = report.questions.find((item) => (question.id && item.id === question.id) || item.text === question.text);
      return { question: question.text, questionId: question.id, named: found?.named ?? null, total: found?.total ?? null, check: found ? id : null };
    });
  }
  return piece.targetQuestions.map((question) => ({ question: question.text, questionId: question.id, named: null, total: null, check: null }));
}

/**
 * The sign-ins for each target, given by whoever runs the kit. When given,
 * they are the only ones used: the environment and the workspace's .env are
 * not read for them (as when a service publishes for many sites, each with
 * its own). Left out, they come from the environment as before.
 */
export type PublishCredentials = {
  github?: { token: string } | null;
  wordpress?: { user: string; password: string } | null;
  webflow?: { token: string } | null;
};

export type PublishOptions = {
  /** The page's planned go-live date (YYYY-MM-DD); re-checks count from it. Default: the plan's date, or today. */
  date?: string;
  push?: boolean;
  repo?: { path?: string; contentDir?: string; base?: string; format?: "markdown" | "html" };
  wordpressUrl?: string;
  webflowCollection?: string;
  credentials?: PublishCredentials;
  fetcher?: typeof fetch;
  now?: Date;
};

/** Sends an approved piece to one target as a draft, records it, and schedules its re-checks. */
export async function publishPiece(workspace: string, id: string, target: Target, options: PublishOptions = {}) {
  const now = options.now ?? new Date();
  const plan = loadPlan(workspace);
  const piece = plan?.pieces.find((item) => item.id === id);
  if (!plan || !piece) throw new PublishError(`There's no piece called ${id} in the plan.`);
  const reasons = await publishGates(workspace, piece, plan, now);
  if (reasons.length) throw new PublishBlocked(reasons);

  loadEnv();
  const loaded = loadWorkspace(workspace);
  const text = fs.readFileSync(path.join(pieceDir(workspace, id), DRAFT_FILE), "utf8");
  const draft = parseDraft(text);
  const { html, heading } = markdownToHtml(draft.body, { dropTitle: true });
  const title = heading ?? String(draft.meta.title ?? piece.title);
  const description = String(draft.meta.description ?? "");
  const slug = String(draft.meta.slug || piece.id);
  const existing = loadPublish(workspace, id);
  const today = localDay(now);
  const publishDate = options.date ?? existing?.publishDate ?? (piece.date && piece.date > today ? piece.date : today);
  const settings = loaded.settings.publish;
  const given = options.credentials;

  let result: Record<string, unknown>;
  switch (target) {
    case "document": {
      const file = path.join(pieceDir(workspace, id), `${slug.split("/").filter(Boolean).pop() || id}.docx`);
      fs.writeFileSync(file, draftDocx({ ...draft.meta, title: draft.meta.title ?? title }, draft.body, { piece: id, now }));
      result = { file: path.relative(workspace, file).split(path.sep).join("/") };
      break;
    }
    case "repo": {
      const repoPath = options.repo?.path ?? (settings.repo ? path.resolve(workspace, settings.repo.path) : null);
      if (!repoPath) throw new PublishError("Say where the site's repository is: publish.repo.path in answerkit.yaml, or --repo <folder>.");
      // A site without a Markdown blog (a single-page app, say) gets a static page that needs no JavaScript to read.
      const asHtml = (options.repo?.format ?? settings.repo?.format) === "html";
      const pageImages = asHtml ? loadImages(workspace, id) : [];
      const staticPath = staticPagePath(options.repo?.contentDir ?? settings.repo?.contentDir ?? "public", slug);
      const staticFile = asHtml
        ? {
            path: staticPath,
            text: staticPage({
              title: String(draft.meta.title ?? title),
              heading: title,
              description,
              language: String(draft.meta.language ?? loaded.profile.languages[0] ?? "en"),
              canonical: canonicalFor(loaded.profile.site, slug),
              schema: typeof draft.meta.schema === "string" ? draft.meta.schema : null,
              html: withImages(html, pageImages),
              home: loaded.profile.site || "/",
              brand: loaded.profile.name,
            }),
          }
        : undefined;
      const repo = await publishToRepo({
        repoPath,
        contentDir: options.repo?.contentDir ?? settings.repo?.contentDir ?? undefined,
        base: options.repo?.base ?? settings.repo?.base ?? undefined,
        branch: `answerkit/${id}`.slice(0, 80),
        page: { title, description, slug, date: publishDate, body: draft.body, heading },
        push: Boolean(options.push),
        pullRequest: {
          title: `Draft: ${title}`,
          body: [
            `A new page drafted with Answerkit, for the owner's review. **Don't merge until it's approved for publishing.**`,
            "",
            `- Answers: ${piece.targetQuestions.map((question) => `"${question.text}"`).join("; ") || title}`,
            `- Why: ${piece.reason}`,
            `- Planned to go live: ${publishDate}`,
            draft.meta.description ? `- Meta description: ${draft.meta.description}` : "",
            asHtml ? "- A static page (no JavaScript needed to read it), with its title, description, canonical address and structured data in the head." : draft.meta.schema ? "- Structured data (JSON-LD) is in the draft's header in the Answerkit workspace; add it to the page's head." : "",
            "",
            "It passed Answerkit's automatic editor: every claim about the business traces to the fact base.",
          ]
            .filter((line) => line !== "")
            .join("\n"),
        },
        token: given ? (given.github?.token ?? undefined) : process.env.GITHUB_TOKEN,
        fetcher: options.fetcher,
        // Sent before to this branch: reuse it (to push it, or open its pull request).
        reuse: existing?.targets.repo?.branch === `answerkit/${id}`.slice(0, 80),
        file: staticFile,
        extra: pageImages.map((image) => ({ path: `${path.posix.dirname(staticPath)}/${image.file}`, text: fs.readFileSync(path.join(pieceDir(workspace, id), IMAGES_DIR, image.file), "utf8") })),
      });
      result = { branch: repo.branch, base: repo.base, file: repo.file, commit: repo.commit, pushed: repo.pushed, pullRequest: repo.pullRequest, compareUrl: repo.compareUrl, note: repo.note };
      break;
    }
    case "wordpress": {
      const siteUrl = options.wordpressUrl ?? settings.wordpress?.url;
      const user = given ? given.wordpress?.user : process.env.WORDPRESS_USER;
      const password = given ? given.wordpress?.password : process.env.WORDPRESS_APP_PASSWORD;
      if (!siteUrl) throw new PublishError("Say which WordPress site: publish.wordpress.url in answerkit.yaml, or --url.");
      if (!user || !password) {
        throw new PublishError(
          given
            ? "WordPress needs a user and an application password in this site's connection."
            : "WordPress needs WORDPRESS_USER and WORDPRESS_APP_PASSWORD in the workspace's .env (an application password from Users → Profile). Add them yourself; never paste them into a chat.",
        );
      }
      const previous = existing?.targets.wordpress?.id;
      const wordpress = await publishToWordPress({ siteUrl, user, password, page: { title, description, slug, html }, existingId: typeof previous === "number" ? previous : null, fetcher: options.fetcher });
      result = { site: siteUrl, ...wordpress };
      break;
    }
    case "webflow": {
      const token = given ? given.webflow?.token : process.env.WEBFLOW_API_TOKEN;
      if (!token) {
        throw new PublishError(
          given
            ? "Webflow needs a site API token in this site's connection."
            : "Webflow needs WEBFLOW_API_TOKEN in the workspace's .env (a site API token that can read and write the CMS). Add it yourself; never paste it into a chat.",
        );
      }
      const previous = existing?.targets.webflow?.itemId;
      const webflow = await publishToWebflow({
        token,
        collectionId: options.webflowCollection ?? settings.webflow?.collectionId ?? (typeof existing?.targets.webflow?.collectionId === "string" ? existing.targets.webflow.collectionId : null),
        page: { title, description, slug, html },
        existingItemId: typeof previous === "string" ? previous : null,
        fetcher: options.fetcher,
      });
      result = { ...webflow };
      break;
    }
  }

  const record: PublishRecord = existing ?? { piece: id, publishDate, targets: {}, baseline: await baselineFor(workspace, piece), rechecks: recheckDates(publishDate), live: null };
  record.targets[target] = { at: now.toISOString(), ...result };
  if (options.date && options.date !== record.publishDate && !record.rechecks.some((recheck) => recheck.check)) {
    record.publishDate = options.date;
    record.rechecks = recheckDates(options.date);
  }
  saveRecord(workspace, record);
  return { record, result, piece };
}

/* ---------- Going live ---------- */

/** Tells IndexNow (Bing, Yandex and others) about a new page. Google takes it from the sitemap and Search Console. */
export async function notifyIndexNow(url: string, key: string, fetcher: typeof fetch = fetch) {
  const host = new URL(url).host;
  const response = await fetcher("https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host, key, keyLocation: `https://${host}/${key}.txt`, urlList: [url] }),
  });
  return response.status === 200 || response.status === 202 ? `accepted (${response.status})` : `refused (${response.status})`;
}

/**
 * Records that a piece went live at an address: the plan marks it
 * published, its re-checks count from that day, and IndexNow is told
 * when it's turned on.
 */
export async function markPublished(workspace: string, id: string, url: string, options: { date?: string; fetcher?: typeof fetch; now?: Date } = {}) {
  const now = options.now ?? new Date();
  const plan = loadPlan(workspace);
  const piece = plan?.pieces.find((item) => item.id === id);
  if (!plan || !piece) throw new PublishError(`There's no piece called ${id} in the plan.`);
  if (!/^https?:\/\/[^\s/]+/i.test(url)) throw new PublishError(`"${url}" isn't the page's web address.`);
  const date = options.date ?? localDay(now);
  const record = loadPublish(workspace, id) ?? { piece: id, publishDate: date, targets: {}, baseline: await baselineFor(workspace, piece), rechecks: recheckDates(date), live: null };
  if (!record.rechecks.some((recheck) => recheck.check)) {
    record.publishDate = date;
    record.rechecks = recheckDates(date);
  }
  loadEnv();
  const loaded = loadWorkspace(workspace);
  let indexnow: string | null = null;
  if (loaded.settings.publish.indexnow) {
    const key = process.env.INDEXNOW_KEY;
    indexnow = key ? await notifyIndexNow(url, key, options.fetcher).catch((error) => `failed (${(error as Error).message})`) : "skipped: no INDEXNOW_KEY in .env";
  }
  record.live = { url, date, indexnow };
  saveRecord(workspace, record);
  const updated: Plan = { ...plan, updatedAt: now.toISOString(), pieces: plan.pieces.map((item) => (item.id === id ? { ...item, status: "published" as const, updatedAt: now.toISOString() } : item)) };
  savePlan(workspace, updated, planMarkdown(updated, loaded.profile.name || "your business", now));
  return record;
}

/* ---------- Re-checks ---------- */

export type RecheckStatus = { piece: string; weeks: number; due: string; state: "done" | "due" | "upcoming"; before: PublishRecord["baseline"]; after: Recheck["results"]; check: string | null };

/**
 * Where each published piece's re-checks stand: a re-check is done by the
 * first check, on or after its date, that asked the piece's questions.
 * Records the results so the report can show before and after.
 */
export async function recheckStatus(workspace: string, now = new Date()): Promise<RecheckStatus[]> {
  const store = new FileCheckStore(workspace);
  const ids = await store.listChecks();
  const runs = [];
  for (const id of ids) {
    const run = await store.loadCheck(id);
    if (run) runs.push({ run, day: localDay(new Date(run.createdAt)) });
  }
  const today = localDay(now);
  const out: RecheckStatus[] = [];
  for (const record of allPublished(workspace)) {
    let changed = false;
    for (const recheck of record.rechecks) {
      if (!recheck.check) {
        for (const { run, day } of runs) {
          if (day < recheck.due) continue;
          const report = buildReport(run, await store.records(run.id));
          const results = record.baseline
            .map((item) => report.questions.find((question) => (item.questionId && question.id === item.questionId) || question.text === item.question))
            .filter((question): question is NonNullable<typeof question> => Boolean(question))
            .map((question) => ({ question: question.text, named: question.named, total: question.total }));
          if (results.length) {
            recheck.check = run.id;
            recheck.results = results;
            changed = true;
            break;
          }
        }
      }
      out.push({ piece: record.piece, weeks: recheck.weeks, due: recheck.due, state: recheck.check ? "done" : recheck.due <= today ? "due" : "upcoming", before: record.baseline, after: recheck.results, check: recheck.check });
    }
    if (changed) saveRecord(workspace, record);
  }
  return out.sort((a, b) => a.due.localeCompare(b.due));
}
