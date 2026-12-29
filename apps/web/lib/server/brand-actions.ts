"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { fetchPage, readablePage } from "@answerkit/core";
import { addArticle, syncOrganization } from "@/hosted/articles.ts";
import {
  addCompetitor,
  addDraftedQuestions,
  addQuestion,
  EditError,
  manageableOrg,
  questionsById,
  removeCompetitor,
  setQuestionPaused,
  updateBrand,
} from "@/hosted/brand-files.ts";
import { DRAFT_MODEL, draftFromWebsite } from "@/hosted/drafting.ts";
import { PICKABLE_ASSISTANTS } from "@/hosted/plans.ts";
import { runWorkspace } from "@/hosted/runner.ts";
import { WorkspaceBusy } from "@/hosted/workspaces.ts";
import { asViewer, requireViewer, type Viewer } from "./auth";
import { db } from "./db";

/* ---------------------------------------------------------------
   Brand settings from the admin portal.

   Questions, competitors and the brand's own names live in the brand's
   workspace (questions.yaml, competitors.yaml, profile.yaml). For those,
   the database first decides, as the signed-in staff member, whether
   they may manage the brand (the same rule its policies used); the
   server then makes the change in the workspace, holding its lock.
   Articles, the Google connection and the check schedule stay in the
   database and are still changed as the staff member.
   --------------------------------------------------------------- */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUESTION_ID = /^q-[0-9a-f]{8}$/;
/** "self", or a competitor's name key (letters, digits and spaces). */
const BRAND_ID = /^(self|[a-z0-9][a-z0-9 ]{0,119})$/;
const SLUG = /^[a-z0-9-]{1,80}$/;

function back(slug: string, section: string, notice: string): never {
  redirect(`/portal/admin/brands/${slug}?notice=${encodeURIComponent(notice)}#${section}`);
}

function friendly(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: string }).code;
  if (error instanceof EditError && message !== "Not allowed") return message;
  if (error instanceof WorkspaceBusy) return "A check is running for this brand. Try again in a minute.";
  if (/address can't change/i.test(message)) return "An article's address can't change. Retire it and add the new address.";
  if (code === "23505") return "That's already there.";
  if (code === "23514" || /check constraint/i.test(message)) return "That value isn't in the right format.";
  if (/not allowed|row-level security|permission denied/i.test(message)) return "You don't have permission to change that.";
  return "Something went wrong. Try again in a minute.";
}

const field = (formData: FormData, name: string, max = 300) => String(formData.get(name) ?? "").trim().slice(0, max);
const slugFrom = (formData: FormData) => {
  const slug = field(formData, "slug", 80);
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  return slug;
};
const idFrom = (formData: FormData, pattern = UUID, name = "id") => {
  const id = field(formData, name, 130);
  if (!pattern.test(id)) throw new Error("Not allowed");
  return id;
};

/** "https://www.Acme.com/x, acme.io" → ["acme.com", "acme.io"] */
function domainList(value: string) {
  return [
    ...new Set(
      value
        .split(/[,\s]+/)
        .map((item) => item.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0])
        .filter((item) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(item)),
    ),
  ].slice(0, 10);
}
const aliasList = (value: string) => [...new Set(value.split(",").map((item) => item.trim()).filter(Boolean))].slice(0, 10);

/** The brand, if the signed-in user may manage it (checked by the database, as them). */
async function managedOrg(viewer: Viewer, slug: string) {
  const org = await asViewer(viewer, (sql) => manageableOrg(sql, slug));
  if (!org) throw new Error("Not allowed");
  return org;
}

/** A change to the brand's workspace files, by a manager of the brand. */
async function inWorkspace(slug: string, section: string, done: string, work: (organizationId: string) => Promise<unknown>) {
  const viewer = await requireViewer(`/portal/admin/brands/${slug}`);
  let notice = done;
  try {
    const org = await managedOrg(viewer, slug);
    await work(org.id);
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, section, notice);
}

/** A change in the database, made as the signed-in user (row level security decides). */
async function run(slug: string, section: string, done: string, work: (sql: Parameters<Parameters<typeof asViewer>[1]>[0]) => Promise<unknown>) {
  const viewer = await requireViewer(`/portal/admin/brands/${slug}`);
  let notice = done;
  try {
    await asViewer(viewer, async (sql) => {
      const result = await work(sql);
      if (result && typeof result === "object" && "count" in result && result.count === 0) throw new Error("Not allowed");
    });
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, section, notice);
}

/* ---------- Questions ---------- */

export async function addQuestionAction(formData: FormData) {
  const slug = slugFrom(formData);
  const text = field(formData, "text").replace(/\s+/g, " ");
  const intent = field(formData, "intent");
  if (text.length < 10) back(slug, "questions", "Write the question as a buyer would ask it (at least 10 characters).");
  await inWorkspace(slug, "questions", "Question added. It's asked from the next check.", (organizationId) =>
    addQuestion(db(), organizationId, { text, intent }));
}

export async function setQuestionActiveAction(formData: FormData) {
  const slug = slugFrom(formData);
  const id = idFrom(formData, QUESTION_ID);
  const active = field(formData, "active") === "true";
  await inWorkspace(slug, "questions", active ? "Question resumed." : "Question paused. Its past answers stay in the reports.", (organizationId) =>
    setQuestionPaused(db(), organizationId, id, !active));
}

/* ---------- Competitors and the brand ---------- */

export async function addCompetitorAction(formData: FormData) {
  const slug = slugFrom(formData);
  const name = field(formData, "name", 120);
  if (name.length < 2) back(slug, "competitors", "Enter the competitor's name.");
  await inWorkspace(slug, "competitors", `Tracking ${name}. Their mentions are matched from the next check.`, (organizationId) =>
    addCompetitor(db(), organizationId, { name, aliases: aliasList(field(formData, "aliases")), domains: domainList(field(formData, "domains")) }));
}

export async function updateBrandAction(formData: FormData) {
  const slug = slugFrom(formData);
  const id = idFrom(formData, BRAND_ID);
  await inWorkspace(slug, "competitors", "Saved.", (organizationId) =>
    updateBrand(db(), organizationId, id, { aliases: aliasList(field(formData, "aliases")), domains: domainList(field(formData, "domains")) }));
}

export async function removeCompetitorAction(formData: FormData) {
  const slug = slugFrom(formData);
  const id = idFrom(formData, BRAND_ID);
  if (id === "self") back(slug, "competitors", "You don't have permission to change that.");
  await inWorkspace(slug, "competitors", "No longer tracked. Past answers still show their name.", (organizationId) =>
    removeCompetitor(db(), organizationId, id));
}

/* ---------- Articles ---------- */

export async function addArticleAction(formData: FormData) {
  const slug = slugFrom(formData);
  const url = field(formData, "url", 2000);
  const published = field(formData, "published", 10);
  const questionIds = formData.getAll("question").map(String).filter((value) => QUESTION_ID.test(value));
  let title = field(formData, "title");
  if (!/^https?:\/\/\S+\.\S+/.test(url)) back(slug, "articles", "Enter the article's full address, starting with https://.");
  if (published && !/^\d{4}-\d{2}-\d{2}$/.test(published)) back(slug, "articles", "Use a date like 2026-11-30.");
  if (!title) {
    // Read the title before opening a transaction (the page may be slow).
    try {
      title = readablePage((await fetchPage(url)).html).title;
    } catch {
      title = "";
    }
  }
  await run(slug, "articles", "Article added. Its numbers appear after the next sync.", async (sql) => {
    const [org] = await sql`select id from organizations where slug = ${slug}`;
    if (!org) throw new Error("Not allowed");
    // The questions' wording comes from the brand's own workspace, by the id the database returned.
    return addArticle(sql, { organizationId: org.id, url, title, publishedOn: published || null, targets: questionsById(org.id, questionIds), fetchTitle: false });
  });
}

export async function setArticleStatusAction(formData: FormData) {
  const slug = slugFrom(formData);
  const id = idFrom(formData);
  const status = field(formData, "status") === "retired" ? "retired" : "published";
  await run(slug, "articles", status === "retired" ? "Article retired. Its history is kept." : "Article tracked again.", (sql) =>
    sql`update articles set status = ${status} where id = ${id}`);
}

/* ---------- Google ---------- */

export async function saveConnectionAction(formData: FormData) {
  const slug = slugFrom(formData);
  const ga4 = field(formData, "ga4", 20) || null;
  const gsc = field(formData, "gsc", 300) || null;
  if (ga4 && !/^\d{4,20}$/.test(ga4)) back(slug, "google", "The Analytics property ID is a number, like 412345678.");
  if (gsc && !/^(sc-domain:[a-z0-9.-]+|https?:\/\/\S+\/)$/.test(gsc)) {
    back(slug, "google", 'The Search Console property looks like "sc-domain:acme.com" or "https://www.acme.com/" (with the slash).');
  }
  await run(slug, "google", "Saved. Use Sync now to pull the numbers.", (sql) => sql`
    insert into analytics_connections (organization_id, ga4_property_id, gsc_site_url)
    select id, ${ga4}, ${gsc} from organizations where slug = ${slug}
    on conflict (organization_id) do update set ga4_property_id = excluded.ga4_property_id, gsc_site_url = excluded.gsc_site_url`);
}

/**
 * Pulls the last 30 days now. Permission is checked as the staff member;
 * the sync itself then runs as the server, like the daily job.
 */
export async function syncNowAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/admin/brands/${slug}`);
  let notice: string;
  try {
    const org = await managedOrg(viewer, slug);
    const result = await syncOrganization(db(), org.id, { days: 30 });
    const describe = (name: string, source: { status: string; rows?: number; error?: string }) =>
      source.status === "ok" ? `${name}: updated (${source.rows ?? 0} rows)` : source.status === "error" ? `${name}: failed (${source.error})` : `${name}: not connected`;
    notice = `${describe("Analytics", result.ga4)}. ${describe("Search Console", result.gsc)}.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, "google", notice);
}

/* ---------- AI checks ---------- */

const CADENCES = ["off", "weekly", "monthly"];

export async function saveScheduleAction(formData: FormData) {
  const slug = slugFrom(formData);
  const cadence = CADENCES.includes(field(formData, "cadence")) ? field(formData, "cadence") : "off";
  const surfaces = formData
    .getAll("surface")
    .map(String)
    .filter((key) => PICKABLE_ASSISTANTS.some((surface) => surface.key === key))
    .slice(0, 8);
  const samples = Math.min(5, Math.max(1, Number(field(formData, "samples")) || 2));
  const budget = Math.min(500, Math.max(0, Number(field(formData, "budget")) || 0));
  if (!surfaces.length) back(slug, "checks", "Pick at least one assistant.");
  await run(
    slug,
    "checks",
    cadence === "off" ? "Saved. Scheduled checks are off." : `Saved. The next daily run (07:00) starts the first ${cadence} check.`,
    (sql) => sql`
      insert into check_schedules (organization_id, cadence, surfaces, samples, monthly_budget_usd, next_run_at)
      select id, ${cadence}, ${surfaces}::text[], ${samples}, ${budget}, ${cadence === "off" ? null : new Date()}
      from organizations where slug = ${slug}
      on conflict (organization_id) do update set
        cadence = excluded.cadence, surfaces = excluded.surfaces, samples = excluded.samples,
        monthly_budget_usd = excluded.monthly_budget_usd,
        next_run_at = case when excluded.cadence = 'off' then null
                           when check_schedules.cadence = 'off' then now()
                           else coalesce(check_schedules.next_run_at, now()) end`,
  );
}

/**
 * Checks permission as the staff member, then runs a check in the
 * brand's workspace as the server, after the page has answered: the
 * kit's run, with the brand's assistants, samples and monthly cap.
 */
export async function runCheckNowAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/admin/brands/${slug}`);
  let notice: string;
  try {
    const org = await managedOrg(viewer, slug);
    const [busy] = await db()`select holder from workspace_locks where organization_id = ${org.id} and locked_until > now()`;
    if (busy) {
      notice = "A check for this brand is already running.";
    } else {
      after(async () => {
        const result = await runWorkspace(db(), org.id, { check: true, holder: "check now" });
        if (result.outcome !== "ran") console.error(`check for ${org.name}: ${result.outcome}, ${result.detail}`);
      });
      notice = "Check started. It takes a few minutes; reload this page to follow it.";
    }
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, "checks", notice);
}

export async function draftQuestionsAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/admin/brands/${slug}`);
  let notice: string;
  try {
    const org = await managedOrg(viewer, slug);
    if (!org.website) throw new Error("No website");
    const draft = await draftFromWebsite({ brand: org.name, website: org.website, model: DRAFT_MODEL });
    const result = await addDraftedQuestions(db(), org.id, draft.questions.slice(0, 10), draft.competitors.slice(0, 6), draft.aliases);
    notice = `Drafted ${result.questions} questions and ${result.competitors} competitors from the website. Review them below before the first check.`;
  } catch (error) {
    notice = error instanceof Error && error.message === "No website" ? "Add the brand's website first." : friendly(error);
  }
  back(slug, "questions", notice);
}
