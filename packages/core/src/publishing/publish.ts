import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "../env.ts";
import { planMarkdown } from "../planning/make.ts";
import { matchKey } from "../audit/order.ts";
import { loadPlan, savePlan, weekOf, type Piece, type Plan } from "../planning/plan.ts";
import { keywords } from "../planning/research.ts";
import { FileCheckStore } from "../tracking/file-store.ts";
import { stillWaiting } from "../tracking/store.ts";
import { textNames } from "../tracking/mentions.ts";
import type { Mode } from "../surfaces.ts";
import { buildReport, reportMode, seriesOf } from "../tracking/report.ts";
import { localDay } from "../tracking/run.ts";
import type { Fact } from "../workspace/formats.ts";
import { loadWorkspace, type Workspace } from "../workspace/load.ts";
import { questionKey } from "../workspace/question-id.ts";
import { parseDraft, sentences, type DraftMeta } from "../writing/draft.ts";
import { editPiece } from "../writing/edit.ts";
import { improvementInfo } from "../writing/improve.ts";
import { DRAFT_FILE, pieceDir, readComments } from "../writing/pieces.ts";
import { publishToWebflow, publishToWordPress, webflowFigure, wordPressFigure, type CmsImage, type PlacedImage, type SentImage } from "./cms.ts";
import { draftDocx } from "./docx.ts";
import { markdownToHtml } from "./markdown.ts";
import { sendImprovement } from "./improve.ts";
import { publishToRepo, repoTokens } from "./repo.ts";
import { canonicalFor, staticPage, staticPagePath } from "./static.ts";
import { figureHtml, outgoingImages, type OutgoingImage } from "../images/images.ts";

/* ---------------------------------------------------------------
   Publishing: an approved piece goes to the site as a draft (a pull
   request, a WordPress or Webflow draft, or a Word document); nothing
   is made live from here. Then the page is registered against its
   target questions and re-checked at two, four and eight weeks.

   Its cover and charts go with it, as PNG copies made now and never
   kept in the workspace (images/png.ts): uploaded to WordPress or
   Webflow, committed with a Markdown post, inside the Word document;
   a static page keeps its SVGs and takes the cover's PNG as its share
   picture. answerkit.yaml's `images` decides, as it is when sending.

     content/<piece>/publish.json   where it went (and the images that
                                    reached the site), when it goes live,
                                    its re-checks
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

export type Recheck = { weeks: number; due: string; check: string | null; results: { question: string; questionId?: string; named: number; total: number }[] | null; /** Baseline questions that check asked in other words, or from another country: not compared. */ changed?: string[] };

export type PublishRecord = {
  piece: string;
  /** When the page is planned to go live (or went live): re-checks count from it. */
  publishDate: string;
  targets: Partial<Record<Target, { at: string } & Record<string, unknown>>>;
  /** The target questions as the last check before publishing saw them. */
  baseline: { question: string; questionId: string | null; named: number | null; total: number | null; check: string | null; /** Its wording and place (kept since questions can be reworded). */ series?: string }[];
  rechecks: Recheck[];
  live: { url: string; date: string; indexnow: string | null } | null;
  /** What the last look for its page found, when that wasn't simply live (publishing/live.ts). */
  liveCheck?: LiveCheck;
  /** The improvement that changed this page before its re-checks were done: the ones left are counted on that piece. */
  supersededBy?: string;
};

/** Why a sent piece isn't recorded live yet, or why its page needs work: kept until that changes. */
export type LiveCheck = { at: string; outcome: "unreadable" | "not-found" | "waiting" | "unknown"; url: string | null; note: string };

const recordFile =(workspace: string, id: string) => path.join(pieceDir(workspace, id), "publish.json");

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

/** Keeps (or, with null, clears) what the last look for a piece's page found. */
export function saveLiveCheck(workspace: string, id: string, check: Omit<LiveCheck, "at"> | null, now = new Date()) {
  const record = loadPublish(workspace, id);
  if (!record) return null;
  if (check) record.liveCheck = { at: now.toISOString(), ...check };
  else delete record.liveCheck;
  saveRecord(workspace, record);
  return record;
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
  const improves = improvementInfo(workspace, piece.id);
  // The version before, put back by the owner: it was live, so it isn't judged again.
  if (improves?.kind === "back") return reasons;
  // The editor's verdict on the draft as it is now, not as it was.
  const edited = await editPiece(workspace, piece.id, { offline: true, now });
  const card = edited.scorecard;
  if (!card.passes) reasons.push(`the draft doesn't pass the editor (${card.counts.fail} check${card.counts.fail === 1 ? "" : "s"} failed): npx answerkit edit ${piece.id}`);
  if (card.toConfirm) reasons.push(`${card.toConfirm} sentence${card.toConfirm === 1 ? " is" : "s are"} still marked [to confirm]`);
  if (card.humanReview) reasons.push("it's a translation no one has reviewed yet (add reviewed_by to its header once someone has)");
  const open = readComments(workspace, piece.id).filter((comment) => comment.open).length;
  if (open) reasons.push(`${open} comment${open === 1 ? " is" : "s are"} still open in comments.md`);
  // What's left is about new pages: an improvement changes one that's there, at a pace of its own.
  if (improves) return reasons;
  const loaded = loadWorkspace(workspace);
  if (!firstHandFacts(fs.readFileSync(draft, "utf8"), loaded.facts, loaded.profile).length) {
    reasons.push("it uses none of the business's own facts from facts.md, so it says nothing a reader couldn't find elsewhere");
  }
  // The weekly limit: pieces first sent out this week, this one aside.
  const week = weekOf(localDay(now));
  const thisWeek = allPublished(workspace).filter((record) => {
    if (record.piece === piece.id || improvementInfo(workspace, record.piece)) return false;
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
    const records = await store.light(id);
    if (stillWaiting(run, records)) continue;
    const report = buildReport(run, records);
    if (!report.totals.answers) continue;
    return piece.targetQuestions.map((question) => {
      const found = report.questions.find((item) => question.id && item.id === question.id) ?? report.questions.find((item) => item.text === question.text);
      return { question: found?.text ?? question.text, questionId: question.id, named: found?.named ?? null, total: found?.total ?? null, check: found ? id : null, ...(found ? { series: seriesOf(report, found) } : {}) };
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
  /** For a repository on GitLab (its merge requests) or Bitbucket Cloud. */
  gitlab?: { token: string } | null;
  bitbucket?: { token: string } | null;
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
  /** The Webflow site the collection is on, for its images (found from the token when left out). */
  webflowSite?: string;
  /** The Webflow image field that takes the cover (found when left out). */
  webflowImageField?: string;
  credentials?: PublishCredentials;
  /** An approved improvement goes live in WordPress or Webflow at once (default: content: improvements_live in answerkit.yaml). */
  improvementsLive?: boolean;
  fetcher?: typeof fetch;
  /** For addresses an API hands back to upload to (Webflow's, on Amazon S3), used exactly as given. Default: `fetcher`. */
  uploadFetcher?: typeof fetch;
  now?: Date;
};

/** The PNG copies that can go to a CMS or a repository, named for the site (bookkeeping-cost-cover.png). */
const withPng = (images: OutgoingImage[]) => images.filter((image): image is OutgoingImage & { png: NonNullable<OutgoingImage["png"]> } => image.png !== null);
const forCms = (images: OutgoingImage[], slugName: string): CmsImage[] =>
  withPng(images).map((image) => ({ file: image.file, kind: image.kind, alt: image.alt, width: image.png.width, height: image.png.height, ...(image.table !== undefined ? { table: image.table } : {}), source: image.source, png: image.png.png, md5: image.png.md5, fileName: `${slugName}-${image.pngName}` }));
const sentBefore = (value: unknown) => (Array.isArray(value) ? (value as SentImage[]) : []);
/** The page's HTML with each chart, once on the site, after the table it draws. */
const placing = (body: string, figure: (image: PlacedImage) => string) => (placed: PlacedImage[]) =>
  markdownToHtml(body, {
    dropTitle: true,
    afterTable: (index) => {
      const chart = placed.find((image) => image.kind === "chart" && image.table === index);
      return chart ? figure(chart) : null;
    },
  }).html;

/** A static page's Markdown copy: the draft's text, under its heading. */
export function markdownCopy(heading: string, body: string) {
  const text = body.replace(/^\s+/, "");
  return `${/^#\s/.test(text) ? text.trimEnd() : `# ${heading}\n\n${text.trimEnd()}`}\n`;
}

/** A static page and what goes beside it: its Markdown copy, its pictures (the cover under the heading, each chart after its table) and the cover's PNG as its share picture. */
export function staticFiles(input: { draft: { meta: DraftMeta; body: string }; images: OutgoingImage[]; loaded: Workspace; folder: string; slug: string; title: string }) {
  const { draft, images, loaded, slug, title } = input;
  const at = staticPagePath(input.folder, slug);
  const beside = (name: string) => `${path.posix.dirname(at)}/${name}`;
  const canonical = canonicalFor(loaded.profile.site, slug);
  const cover = images.find((image) => image.kind === "cover");
  const share = cover?.png && canonical.startsWith("http") ? { url: `${canonical}cover.png`, alt: cover.alt, width: cover.png.width, height: cover.png.height } : null;
  const { html } = markdownToHtml(draft.body, {
    dropTitle: true,
    afterTable: (index) => {
      const chart = images.find((image) => image.kind === "chart" && image.table === index);
      return chart ? figureHtml(chart, chart.file, { lazy: true }) : null;
    },
  });
  const page = {
    path: at,
    text: staticPage({
      title: String(draft.meta.title ?? title),
      heading: title,
      description: String(draft.meta.description ?? ""),
      language: String(draft.meta.language ?? loaded.profile.languages[0] ?? "en"),
      canonical,
      schema: typeof draft.meta.schema === "string" ? draft.meta.schema : null,
      html: cover ? `${figureHtml(cover, cover.file)}\n${html}` : html,
      home: loaded.profile.site || "/",
      brand: loaded.profile.name,
      image: share,
      markdown: "index.md",
    }),
  };
  const extra: { path: string; text: string | Buffer }[] = [
    { path: beside("index.md"), text: markdownCopy(title, draft.body) },
    ...images.map((image) => ({ path: beside(image.file), text: image.svg })),
    ...(share && cover?.png ? [{ path: beside("cover.png"), text: cover.png.png }] : []),
  ];
  return { page, extra, images: images.map((image) => beside(image.file)), shareImage: share?.url ?? null, noShareImage: Boolean(cover?.png && !share) };
}

/** Sends an approved piece to one target as a draft, records it, and schedules its re-checks. */
export async function publishPiece(workspace: string, id: string, target: Target, options: PublishOptions = {}) {
  const now = options.now ?? new Date();
  const plan = loadPlan(workspace);
  const piece = plan?.pieces.find((item) => item.id === id);
  if (!plan || !piece) throw new PublishError(`There's no piece called ${id} in the plan.`);
  // A post that's live isn't sent to its CMS again: the update would turn it back into a draft there.
  const sent = loadPublish(workspace, id);
  if (sent?.live && (target === "wordpress" || target === "webflow") && sent.targets[target]) {
    throw new PublishError(
      `${id} is live at ${sent.live.url}: sending it to ${target === "wordpress" ? "WordPress" : "Webflow"} again would turn the post back into a draft. Change it there, or start a change from the live page: npx answerkit refresh ${id}`,
    );
  }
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
  const slugName = (slug.split("/").filter(Boolean).pop() || id).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "page";
  const improves = improvementInfo(workspace, id);
  const asHtml = target === "repo" && (options.repo?.format ?? settings.repo?.format) === "html";
  // A static page keeps its SVGs and needs only the cover's PNG (its share picture); every other target, a PNG of each.
  const outgoing = await outgoingImages(workspace, id, loaded.settings.images, { png: asHtml ? "cover" : true });

  let result: Record<string, unknown>;
  // A change to a page that's live: the page stays as it is until the owner applies it (publishing/improve.ts).
  if (improves) result = await sendImprovement({ workspace, piece, info: improves, target, loaded, draft, images: improves.from === "piece" ? outgoing.images : [], cmsImages: improves.from === "piece" ? forCms(outgoing.images, slugName) : [], options, now });
  else switch (target) {
    case "document": {
      const file = path.join(pieceDir(workspace, id), `${slug.split("/").filter(Boolean).pop() || id}.docx`);
      const pictures = withPng(outgoing.images).map((image) => ({ kind: image.kind, alt: image.alt, png: image.png.png, width: image.png.width, height: image.png.height, ...(image.table !== undefined ? { table: image.table } : {}) }));
      fs.writeFileSync(file, draftDocx({ ...draft.meta, title: draft.meta.title ?? title }, draft.body, { piece: id, now, images: pictures }));
      result = { file: path.relative(workspace, file).split(path.sep).join("/"), ...(outgoing.images.length ? { images: withPng(outgoing.images).map((image) => image.file) } : {}) };
      break;
    }
    case "repo": {
      const repoPath = options.repo?.path ?? (settings.repo ? path.resolve(workspace, settings.repo.path) : null);
      if (!repoPath) throw new PublishError("Say where the site's repository is: publish.repo.path in answerkit.yaml, or --repo <folder>.");
      // A site without a Markdown blog (a single-page app, say) gets a static page that needs no JavaScript to read:
      // its SVGs beside it (the cover under the heading, each chart after its table) and the cover's PNG as its share picture.
      const made = asHtml ? staticFiles({ draft, images: outgoing.images, loaded, folder: options.repo?.contentDir ?? settings.repo?.contentDir ?? "public", slug, title }) : null;
      if (made?.noShareImage) outgoing.notes.push("the page has no share picture: profile.yaml has no site address to give it a full address");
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
        token: repoTokens(given),
        fetcher: options.fetcher,
        // Sent before to this branch: reuse it (to push it, or open its pull request).
        reuse: existing?.targets.repo?.branch === `answerkit/${id}`.slice(0, 80),
        file: made?.page,
        // Beside the page: its Markdown copy (the draft, which passed the editor), then its images.
        extra: made?.extra,
        images: asHtml ? undefined : withPng(outgoing.images).map((image) => ({ file: image.file, kind: image.kind, alt: image.alt, ...(image.table !== undefined ? { table: image.table } : {}), png: image.png.png, pngName: image.pngName })),
      });
      result = {
        branch: repo.branch,
        base: repo.base,
        file: repo.file,
        commit: repo.commit,
        pushed: repo.pushed,
        pullRequest: repo.pullRequest,
        compareUrl: repo.compareUrl,
        note: repo.note,
        ...(asHtml && outgoing.images.length ? { images: made!.images, shareImage: made!.shareImage } : {}),
        ...(repo.images ? { images: repo.images.map((image) => image.path), imageNote: repo.imageNote } : {}),
      };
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
      const images = forCms(outgoing.images, slugName);
      const wordpress = await publishToWordPress({
        siteUrl,
        user,
        password,
        page: { title, description, slug, html: images.length ? placing(draft.body, wordPressFigure) : html },
        existingId: typeof previous === "number" ? previous : null,
        images,
        previous: sentBefore(existing?.targets.wordpress?.images),
        fetcher: options.fetcher,
      });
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
      const before = existing?.targets.webflow;
      const images = forCms(outgoing.images, slugName);
      const webflow = await publishToWebflow({
        token,
        collectionId: options.webflowCollection ?? settings.webflow?.collectionId ?? (typeof before?.collectionId === "string" ? before.collectionId : null),
        siteId: options.webflowSite ?? settings.webflow?.siteId ?? (typeof before?.siteId === "string" ? before.siteId : null),
        imageField: options.webflowImageField ?? settings.webflow?.imageField ?? null,
        page: { title, description, slug, html: images.length ? placing(draft.body, webflowFigure) : html },
        existingItemId: typeof previous === "string" ? previous : null,
        images,
        previous: sentBefore(before?.images),
        fetcher: options.fetcher,
        uploadFetcher: options.uploadFetcher,
      });
      result = { ...webflow };
      break;
    }
  }

  // What kept an image from going (a script the font lacks, a missing file, a permission), first among the target's own notes.
  if (outgoing.notes.length) result.imageNotes = [...outgoing.notes, ...((result.imageNotes as string[] | undefined) ?? [])];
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
  // The page changed: what's left of the re-checks of the version before would measure this one, so they're counted here.
  if (piece.kind === "refresh") {
    for (const earlier of allPublished(workspace)) {
      if (earlier.piece === id || !earlier.live || earlier.supersededBy || matchKey(earlier.live.url) !== matchKey(url)) continue;
      saveRecord(workspace, { ...earlier, rechecks: earlier.rechecks.filter((recheck) => recheck.check), supersededBy: id });
    }
  }
  const updated: Plan = { ...plan, updatedAt: now.toISOString(), pieces: plan.pieces.map((item) => (item.id === id ? { ...item, status: "published" as const, updatedAt: now.toISOString() } : item)) };
  savePlan(workspace, updated, planMarkdown(updated, loaded.profile.name || "your business", now));
  return record;
}

/* ---------- Re-checks ---------- */

/** A baseline question's result at a re-check. */
export const resultOf = (after: Recheck["results"] | undefined, before: { question: string; questionId?: string | null }) =>
  after?.find((result) => (result.questionId && before.questionId ? result.questionId === before.questionId : result.question === before.question));

export type RecheckStatus = { piece: string; weeks: number; due: string; state: "done" | "due" | "upcoming"; before: PublishRecord["baseline"]; after: Recheck["results"]; check: string | null; /** Questions in the baseline asked differently since: in neither number. */ changed: string[] };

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
    // Counted as the baseline was: an assistant asked another way since isn't a change.
    const from = runs.find(({ run }) => run.id === record.baseline.find((item) => item.check)?.check)?.run;
    const mode: Mode | undefined = from && record.rechecks.some((recheck) => !recheck.check) ? reportMode(buildReport(from, await store.light(from.id))) : undefined;
    for (const recheck of record.rechecks) {
      if (!recheck.check) {
        for (const { run, day } of runs) {
          if (day < recheck.due) continue;
          const records = await store.light(run.id);
          // The first check that asked them; its answers may still be on their way.
          if (stillWaiting(run, records)) break;
          const report = buildReport(run, records, { mode });
          const results: NonNullable<Recheck["results"]> = [];
          const reworded: string[] = [];
          // The same words asked from two countries: told apart by their ids.
          const twice = (text: string) => record.baseline.filter((item) => item.question === text).length > 1;
          for (const item of record.baseline) {
            const question = report.questions.find((one) => item.questionId && one.id === item.questionId) ?? report.questions.find((one) => one.text === item.question);
            if (!question) continue;
            // The same words from the same place, or it isn't a before and after.
            const same = item.series ? seriesOf(report, question) === item.series : questionKey(question.text) === questionKey(item.question);
            if (same) results.push({ question: question.text, ...(twice(item.question) ? { questionId: question.id } : {}), named: question.named, total: question.total });
            else reworded.push(item.question);
          }
          // Every question reworded: this check answers the re-check, with nothing to compare.
          if (results.length || reworded.length) {
            recheck.check = run.id;
            recheck.results = results;
            if (reworded.length) recheck.changed = reworded;
            changed = true;
            break;
          }
        }
      }
      out.push({ piece: record.piece, weeks: recheck.weeks, due: recheck.due, state: recheck.check ? "done" : recheck.due <= today ? "due" : "upcoming", before: record.baseline, after: recheck.results, check: recheck.check, changed: recheck.changed ?? [] });
    }
    if (changed) saveRecord(workspace, record);
  }
  return out.sort((a, b) => a.due.localeCompare(b.due));
}
