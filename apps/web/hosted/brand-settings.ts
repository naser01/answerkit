import fs from "node:fs";
import {
  addFact,
  BRAND_FACTS_NEEDED,
  changeFact,
  FACT_SECTIONS,
  FactError,
  FILES,
  loadWorkspace,
  parseFacts,
  questionIdOf,
  removeFact,
  sourcedFacts,
  writeProfile,
  WriteError,
  type Fact,
} from "@answerkit/core";
import type { Sql } from "./lib/db.ts";
import { allowanceFor } from "./allowance.ts";
import { DraftRefused, noLinks, onWorkspace, record, screenOrg, type Actor, type DraftRights, type ScreenOrg } from "./drafts.ts";
import { clearReports } from "./report-cache.ts";
import { questionAddressIn, questionResults, resultKey } from "./visibility.ts";
import { hasWorkspace, insideWorkspace } from "./workspaces.ts";

/* ---------------------------------------------------------------
   Settings → Brand: what the customer told us, changeable
   for good. What they sell and who buys it; the questions, each with its
   last result (add, pause, resume, reword); the competitors, with their
   other spellings and sites (add, remove); and what articles may say,
   the facts in their sections, each with where it came from (add,
   correct, remove).

   Every change is made with the kit's own writers, holding the
   workspace's lock, by the id the database returned after asking, as
   the signed-in person, for can_plan_content; and recorded with who
   made it. The questions and competitors use Visibility's functions
   (hosted/visibility.ts), so the workspace ends up the same from either
   screen. Facts a person adds here are sourced to them unless they say
   where the fact came from.
   --------------------------------------------------------------- */

export type BrandQuestion = {
  text: string;
  /** The kit's id for it: what a form names it by. */
  id: string;
  /** Its address on Visibility. */
  address: string;
  /** Asked from another country, or in another language, than the brand's own; null when not. */
  country: string | null;
  language: string | null;
  intent: string | null;
  topic: string | null;
  paused: boolean;
  /** The latest check's result for it: named in n of `of` answers. */
  result: { n: number; of: number } | null;
};

export type BrandFact = Fact & { key: string };

export type BrandScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  business: { name: string; site: string; summary: string; audience: string };
  questions: BrandQuestion[];
  /** How many questions the plan asks (null without one), how many its sites ask now, and how many this one may. */
  questionLimit: number | null;
  asked: number;
  questionsHere: number | null;
  sites: number;
  /** Countries and languages the plan covers, the usual one included. */
  places: number;
  competitorLimit: number | null;
  competitors: { name: string; aliases: string[]; domains: string[]; source: string | null }[];
  /** facts.md's sections, the template's first, each with its facts in the file's order. */
  facts: { name: string; facts: BrandFact[] }[];
  /** Sourced facts about the business, and how many a comparing article needs. */
  sourced: number;
  needed: number;
  setupDone: boolean;
};

/** A fact's key in a form: its line and its words, so it's changed only while it's still there (the kit checks both). */
export const factKey = (fact: Pick<Fact, "line" | "text">) => `${fact.line}:${fact.text}`;

export function readFactKey(value: string): { line: number; text: string } | null {
  const match = value.match(/^(\d{1,5}):([\s\S]{1,500})$/);
  return match ? { line: Number(match[1]), text: match[2] } : null;
}

/** The Brand screen, for those who plan the brand's content (null for anyone else). Asked as the viewer: two flights. */
export async function loadBrandScreen(sql: Sql, slug: string, now = new Date()): Promise<BrandScreen | null> {
  const found = await screenOrg(sql, slug);
  if (!found || !found.rights.plan || !hasWorkspace(found.org.id)) return null;
  const { org, rights, dir } = found;
  for (const file of [FILES.profile, FILES.questions, FILES.competitors, FILES.facts, "checks"]) noLinks(dir, file);
  const allowance = org.plan ? await allowanceFor(sql, org.id, org.plan, now) : null;
  const limits = allowance?.limits ?? null;
  const workspace = loadWorkspace(dir);
  const results = await questionResults(dir, limits?.reportDays ?? 28, now).catch(() => new Map<string, { n: number; of: number }>());
  const factsFile = insideWorkspace(dir, FILES.facts);
  const text = fs.existsSync(factsFile) ? fs.readFileSync(factsFile, "utf8") : "";
  const facts = parseFacts(text).value;
  const names = [...FACT_SECTIONS, ...new Set(facts.map((fact) => fact.section).filter((name) => !FACT_SECTIONS.some((known) => known.toLowerCase() === name.toLowerCase())))];
  return {
    org,
    rights,
    business: { name: workspace.profile.name || org.name, site: workspace.profile.site || org.website || "", summary: workspace.profile.summary, audience: workspace.profile.audience },
    questions: workspace.questions.map((question) => {
      // Its id as the checks have it: the same words asked in two countries are two questions.
      const id = questionIdOf(question);
      return { text: question.text, id, address: questionAddressIn({ text: question.text, question: id }, workspace.questions), country: question.market?.country ?? null, language: question.language ?? null, intent: question.intent, topic: question.topic ?? null, paused: question.paused, result: results.get(resultKey(id, question.text)) ?? null };
    }),
    questionLimit: finite(limits?.questions),
    asked: allowance?.used.questions ?? workspace.questions.filter((question) => !question.paused).length,
    questionsHere: finite(allowance?.questionsHere),
    sites: allowance?.sites.length ?? 1,
    places: limits?.places ?? 1,
    competitorLimit: limits?.competitors ?? null,
    competitors: workspace.competitors.map((competitor) => ({ name: competitor.name, aliases: competitor.aliases, domains: competitor.domains, source: competitor.source })),
    facts: names.map((name) => ({ name: name || "Other facts", facts: facts.filter((fact) => fact.section.toLowerCase() === name.toLowerCase()).map((fact) => ({ ...fact, key: factKey(fact) })) })),
    sourced: sourcedFacts(workspace.facts),
    needed: BRAND_FACTS_NEEDED,
    setupDone: found.setupDone,
  };
}

/** A plan's number; null where there is no most (local mode). */
const finite = (value: number | null | undefined) => (value !== null && value !== undefined && Number.isFinite(value) ? value : null);

const clean = (value: string, max: number) => value.replace(/\s+/g, " ").trim().slice(0, max);
const longDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** The kit's refusals, said to the person as they are. */
function refused(error: unknown) {
  if (error instanceof FactError || error instanceof WriteError) return new DraftRefused(error.message);
  return error;
}

async function changing<T>(sql: Sql, organizationId: string, holder: string, files: string[], work: (dir: string) => T) {
  return onWorkspace(sql, organizationId, holder, (dir) => {
    for (const file of files) noLinks(dir, file);
    try {
      return work(dir);
    } catch (error) {
      throw refused(error);
    } finally {
      // The report reads the brand files (its statements check the facts): the kept copies are made again.
      clearReports(dir);
    }
  });
}

/** What the brand sells and who buys it, in profile.yaml. */
export async function saveBusiness(sql: Sql, organizationId: string, input: { summary: string; audience: string }, actor: Actor) {
  const summary = clean(input.summary, 300);
  const audience = clean(input.audience, 300);
  if (summary.length < 3) throw new DraftRefused("Say what you sell, in a line.");
  const changed = await changing(sql, organizationId, "business", [FILES.profile], (dir) => {
    const profile = loadWorkspace(dir).profile;
    const fields = [...(profile.summary !== summary ? ["summary"] : []), ...(profile.audience !== audience ? ["audience"] : [])];
    if (fields.length) writeProfile(dir, { ...profile, summary, audience });
    return fields;
  });
  if (changed.length) await record(sql, organizationId, actor, "business", null, { changed });
  return changed.length > 0;
}

/** Where a fact the person gives came from: what they say, or them, today. */
function sourceOf(source: string, now: Date) {
  const given = clean(source, 200);
  return given || `the owner, ${longDay.format(now)}`;
}

/** A fact added to its section of facts.md, with its source. */
export async function addBrandFact(sql: Sql, organizationId: string, input: { section: string; text: string; source: string }, actor: Actor, now = new Date()) {
  const section = clean(input.section, 80);
  if (!section) throw new DraftRefused("Choose the section it goes in.");
  const fact = await changing(sql, organizationId, "fact", [FILES.facts], (dir) => addFact(dir, section, { text: input.text, source: sourceOf(input.source, now) }, now));
  await record(sql, organizationId, actor, "fact", null, { decision: "add", section: fact.section });
  return fact;
}

/** A fact corrected: its words, and where it came from when that's given. */
export async function changeBrandFact(sql: Sql, organizationId: string, key: string, input: { text: string; source: string }, actor: Actor, now = new Date()) {
  const at = readFactKey(key);
  if (!at) throw new DraftRefused("That fact isn't there any more. Reload the page.");
  const source = clean(input.source, 200);
  const result = await changing(sql, organizationId, "fact", [FILES.facts], (dir) => {
    const current = parseFacts(fs.readFileSync(insideWorkspace(dir, FILES.facts), "utf8")).value.find((fact) => fact.line === at.line);
    // A fact without a source is given one: the person correcting it, today.
    const where = source ? { source } : current && current.status === "unsourced" ? { source: sourceOf("", now) } : {};
    return changeFact(dir, at, { text: input.text, ...where }, now);
  });
  if (result.changed) await record(sql, organizationId, actor, "fact", null, { decision: "change", section: result.fact.section });
  return result;
}

/** A fact taken out of facts.md. */
export async function removeBrandFact(sql: Sql, organizationId: string, key: string, actor: Actor, now = new Date()) {
  const at = readFactKey(key);
  if (!at) throw new DraftRefused("That fact isn't there any more. Reload the page.");
  const fact = await changing(sql, organizationId, "fact", [FILES.facts], (dir) => removeFact(dir, at, now));
  await record(sql, organizationId, actor, "fact", null, { decision: "remove", section: fact.section });
  return fact;
}

/* ---------- Settings → Workspace ---------- */

export type WorkspaceScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  /** A kit workspace can still be brought in: a self-serve account before its first run. */
  canConnect: boolean;
  /** The trial or first run has started. */
  setupDone: boolean;
  /** Where it is, in local mode; null on a server. */
  folder: string | null;
};

/** Settings → Workspace, for those who plan the brand's content (null for anyone else). Asked as the viewer: one flight. */
export async function loadWorkspaceScreen(sql: Sql, slug: string): Promise<WorkspaceScreen | null> {
  const found = await screenOrg(sql, slug);
  if (!found || !found.rights.plan || !hasWorkspace(found.org.id)) return null;
  return {
    org: found.org,
    rights: found.rights,
    canConnect: found.org.selfServe && found.org.kind === "client" && !found.setupDone,
    folder: found.org.plan === "local" ? found.dir : null,
    setupDone: found.setupDone,
  };
}
