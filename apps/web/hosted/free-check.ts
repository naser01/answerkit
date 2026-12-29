import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  domainOf,
  FILES,
  FileCheckStore,
  loadWorkspace,
  nameKey,
  normaliseWebsite,
  runnableSurfaces,
  runScheduled,
  WEEKDAYS,
  writeCompetitors,
  writeProfile,
  writeQuestions,
} from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { loadEnv } from "./lib/env.ts";
import { aliasesFor, DRAFT_MODEL, draftFromWebsite, type Draft } from "./drafting.ts";
import { FREE_CHECK, hostedSettingsYaml } from "./plans.ts";
import { latestLink, reportLink } from "./report-links.ts";
import { saveSummary } from "./reports.ts";
import { ensureWorkspace, keyFilesIn, withWorkspaceLock } from "./workspaces.ts";

/* ---------------------------------------------------------------
   Free checks: the lifecycle of a request from the website form,
   now run by the kit in the prospect's own workspace.

   new → drafted (questions drafted from their site, for review)
       → checking → ready (report link works) → sent (you emailed it)
   --------------------------------------------------------------- */

export const LEAD_LIMITS = { perIpPerDay: 5, perEmailPerDay: 3 };
/** How long a free check's private link works. */
export const FREE_REPORT_DAYS = 60;

export type LeadInput = { brand: string; website: string; email: string; source?: string; ip?: string };

export class LeadError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;

function hashIp(ip: string) {
  loadEnv();
  const salt = process.env.LEAD_HASH_SALT ?? "";
  return createHash("sha256").update(`${salt}:${ip}`).digest("base64url");
}

/** Validates and stores a website submission. Throws LeadError with a message safe to show. */
export async function createLead(sql: Sql, input: LeadInput) {
  const brand = input.brand.replace(/[\u0000-\u001f]/g, "").trim();
  const email = input.email.trim().toLowerCase();
  if (brand.length < 2 || brand.length > 80) throw new LeadError("Enter your brand name.");
  if (!EMAIL.test(email) || email.length > 254) throw new LeadError("Enter a valid work email.");
  let website: string;
  try {
    website = normaliseWebsite(input.website).origin;
  } catch {
    throw new LeadError("Enter your website, for example acme.com.");
  }

  const ipHash = input.ip ? hashIp(input.ip) : null;
  const [counts] = await withRetry(
    () => sql`
      select
        count(*) filter (where ip_hash = ${ipHash})::int as by_ip,
        count(*) filter (where lower(email) = ${email})::int as by_email
      from leads where created_at > now() - interval '1 day'`,
  );
  if ((ipHash && counts.by_ip >= LEAD_LIMITS.perIpPerDay) || counts.by_email >= LEAD_LIMITS.perEmailPerDay) {
    throw new LeadError("We already have your request. We'll be in touch soon.", 429);
  }

  const [lead] = await withRetry(
    () => sql`
      insert into leads (brand_name, website, email, ip_hash, source)
      values (${brand}, ${website}, ${email}, ${ipHash}, ${input.source?.slice(0, 120) ?? null})
      returning id`,
  );
  return { id: lead.id as string };
}

/** Reads the prospect's website and drafts the questions to check. */
export async function draftLead(sql: Sql, leadId: string, model = DRAFT_MODEL) {
  const [lead] = await withRetry(() => sql`select id, brand_name, website from leads where id = ${leadId}`);
  if (!lead) throw new Error(`No lead ${leadId}`);
  try {
    const draft = await draftFromWebsite({ brand: lead.brand_name, website: lead.website, model });
    await withRetry(
      () => sql`
        update leads set draft = ${sql.json(draft as never)}, draft_error = null, updated_at = now(),
          status = case when status = 'new' then 'drafted' else status end
        where id = ${leadId}`,
    );
    return draft;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await withRetry(() => sql`update leads set draft_error = ${message.slice(0, 500)}, updated_at = now() where id = ${leadId}`);
    throw error;
  }
}

export function slugify(text: string) {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/**
 * Runs the free check for a drafted lead in its own workspace (plan
 * free_check: one check, never scheduled, no writing) and returns the
 * private report link. Running it again finishes a check that was cut off;
 * it never asks anything twice.
 */
export async function runLead(
  sql: Sql,
  leadId: string,
  options: { surfaces?: string[]; samples?: number; budgetUsd?: number; questions?: number; log?: (line: string) => void; now?: Date } = {},
) {
  loadEnv();
  const log = options.log ?? (() => {});
  const [lead] = await withRetry(() => sql`select * from leads where id = ${leadId}`);
  if (!lead) throw new Error(`No lead ${leadId}`);
  const draft = lead.draft as Draft | null;
  if (!draft?.questions?.length) throw new Error("This lead has no drafted questions yet. Run the draft step first.");

  const { surfaces, skipped } = await runnableSurfaces(options.surfaces ?? FREE_CHECK.assistants);
  for (const item of skipped) log(`skipping ${item.key}: ${item.reason}`);
  if (!surfaces.length) throw new Error("No assistants can run: check your API keys and OpenRouter credit.");

  const org = await prospectOrg(sql, lead as { id: string; brand_name: string; website: string });
  const { dir } = await ensureWorkspace(sql, org, { plan: "free_check" });
  await withRetry(() => sql`update leads set organization_id = ${org.id}, status = 'checking', updated_at = now() where id = ${leadId}`);

  const limits = {
    ...FREE_CHECK,
    assistants: surfaces.map((surface) => surface.key),
    answersPerQuestion: options.samples ?? FREE_CHECK.answersPerQuestion,
    questions: Math.min(options.questions ?? FREE_CHECK.questions, FREE_CHECK.questions),
    caps: {
      perRunUsd: Math.min(options.budgetUsd ?? FREE_CHECK.caps.perRunUsd, FREE_CHECK.caps.perRunUsd),
      perMonthUsd: Math.min(options.budgetUsd ?? FREE_CHECK.caps.perMonthUsd, FREE_CHECK.caps.perMonthUsd),
    },
  };
  const now = options.now ?? new Date();

  const result = await withWorkspaceLock(sql, org.id, "free check", async () => {
    if (keyFilesIn(dir).length) throw new Error("This workspace holds files that look like keys; it is not run.");
    const workspace = loadWorkspace(dir);
    const domain = domainOf(lead.website);
    writeProfile(dir, {
      ...workspace.profile,
      name: workspace.profile.name || lead.brand_name,
      // The ways answers write the brand ("Fathom" for "Fathom Analytics"), so they count on its line.
      aliases: workspace.profile.aliases.length ? workspace.profile.aliases : [...new Set([...aliasesFor(draft, lead.brand_name), domain.split(".")[0]])],
      site: workspace.profile.site || lead.website,
      domains: [...new Set([...workspace.profile.domains, domain])],
    });
    if (!workspace.questions.length) {
      writeQuestions(
        dir,
        draft.questions.slice(0, limits.questions).map((question) => ({ text: question.text, intent: question.intent as never, language: null, source: "drafted from the website", paused: false })),
      );
    }
    if (!workspace.competitors.length) {
      const self = nameKey(lead.brand_name);
      writeCompetitors(
        dir,
        draft.competitors
          .filter((name) => nameKey(name) !== self)
          .slice(0, 6)
          .map((name) => ({ name, aliases: aliasesFor(draft, name), domains: [], source: "drafted from the website" })),
      );
    }
    // A new check unless one was cut off (then the run finishes it).
    const store = new FileCheckStore(dir);
    const ids = await store.listChecks();
    const latest = ids.length ? await store.loadCheck(ids.at(-1)!) : null;
    const startNew = !latest;
    fs.writeFileSync(path.join(dir, FILES.settings), hostedSettingsYaml(limits, { trackToday: startNew ? WEEKDAYS[now.getDay()] : null }));
    const report = await runScheduled(dir, { now, envFile: null, questions: limits.questions, log });
    const checkId = (await store.listChecks()).at(-1) ?? null;
    const run = checkId ? await store.loadCheck(checkId) : null;
    return { report, checkId, status: run?.status ?? "failed" };
  }, { waitMs: 5_000 });

  const step = result.report.steps.find((item) => item.job === "check");
  log(`check: ${step ? `${step.outcome}, ${step.detail}` : "nothing to do"}`);
  if (!result.checkId) throw new Error(`The check didn't start: ${step?.detail ?? "no check"}`);
  const link = await reportLink(sql, org.id, result.checkId, FREE_REPORT_DAYS);
  if (result.status === "done") {
    await withRetry(() => sql`update leads set status = case when status = 'checking' then 'ready' else status end, updated_at = now() where id = ${leadId}`);
  }
  await saveSummary(sql, org.id, dir);
  return { status: result.status, checkId: result.checkId, spentUsd: result.report.spentUsd, reportUrl: link.url, organizationId: org.id as string };
}

/** The prospect organization's address for a lead: its brand and the lead's id. */
export function prospectSlug(lead: { id: string; brand_name: string }) {
  return `prospect-${slugify(lead.brand_name)}-${String(lead.id).slice(0, 8)}`;
}

/**
 * The lead's own prospect organization, made on first use. Never a
 * client's (or our own), whatever the slug: a lead only ever gets a
 * prospect's workspace.
 */
export async function prospectOrg(sql: Sql, lead: { id: string; brand_name: string; website: string }) {
  const [org] = await withRetry(() => sql`
    insert into organizations (slug, name, kind, website)
    values (${prospectSlug(lead)}, ${lead.brand_name}, 'prospect', ${lead.website})
    on conflict (slug) do update set name = excluded.name, website = coalesce(organizations.website, excluded.website)
      where organizations.kind = 'prospect'
    returning id, kind, website`);
  if (!org || org.kind !== "prospect") throw new Error("This lead's address is taken by another organization; it was not run.");
  return org;
}

/** The lead's report link, if its check has run. */
export async function leadLink(sql: Sql, lead: { organization_id?: string | null }) {
  if (!lead.organization_id) return null;
  return latestLink(sql, lead.organization_id);
}
