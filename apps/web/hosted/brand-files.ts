import {
  domainOf,
  INTENTS,
  isWorkspace,
  loadWorkspace,
  nameKey,
  questionId,
  questionIdOf,
  writeCompetitors,
  writeProfile,
  writeQuestions,
  type Competitor,
  type Intent,
  type Question,
} from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { aliasesFor, type Draft } from "./drafting.ts";
import { ensureWorkspace, withWorkspaceLock, workspaceDir } from "./workspaces.ts";

/* ---------------------------------------------------------------
   Changes to a brand's workspace files from the portal: its questions,
   competitors and profile. The caller checks first, as the signed-in
   user, that the database lets them manage the brand; the change is
   then made by the server, holding the workspace's lock so it never
   lands in the middle of a run.

   The rules the database used to enforce are kept: a question's
   wording never changes here (its owner rewords it in Settings, where
   the kit keeps its id and history), your brand is never removed or
   turned into a competitor.
   --------------------------------------------------------------- */

export class EditError extends Error {}

type Org = { id: string; kind: string; website: string | null };

async function edit<T>(sql: Sql, organizationId: string, work: (dir: string) => T): Promise<T> {
  const [org] = await withRetry(() => sql<Org[]>`select id, kind, website from organizations where id = ${organizationId}`);
  if (!org) throw new EditError("Not allowed");
  const { dir } = await ensureWorkspace(sql, org);
  return withWorkspaceLock(sql, org.id, "portal edit", async () => work(dir), { waitMs: 15_000 });
}

const intentOf = (value: string): Intent => ((INTENTS as readonly string[]).includes(value) ? (value as Intent) : "recommendation");

/** Adds a question, or resumes it (with the new intent) if the same wording is already there. */
export function addQuestion(sql: Sql, organizationId: string, input: { text: string; intent: string }) {
  return edit(sql, organizationId, (dir) => {
    const questions = loadWorkspace(dir).questions;
    // By its words as they are now: an earlier wording of a reworded question is a question of its own.
    const same = (question: Question) => !question.market && questionId(question.text) === questionId(input.text);
    const existing = questions.find(same);
    if (existing) {
      existing.paused = false;
      existing.intent = intentOf(input.intent);
    } else {
      questions.push({ text: input.text, intent: intentOf(input.intent), language: null, source: "portal", paused: false });
    }
    writeQuestions(dir, questions);
    // Read back: the kit gives a new question another id when its words were once another question's.
    return { id: questionIdOf(loadWorkspace(dir).questions.find(same)!), added: !existing };
  });
}

/** Pauses or resumes a question by the kit's id for it. */
export function setQuestionPaused(sql: Sql, organizationId: string, id: string, paused: boolean) {
  return edit(sql, organizationId, (dir) => {
    const questions = loadWorkspace(dir).questions;
    const question = questions.find((item) => questionIdOf(item) === id);
    if (!question) throw new EditError("Not allowed");
    question.paused = paused;
    writeQuestions(dir, questions);
  });
}

/**
 * Adds questions drafted from the website (ones already there are kept as
 * they are), the competitors not yet tracked, and the other ways the draft
 * says the brand and its competitors are written.
 */
export function addDraftedQuestions(
  sql: Sql,
  organizationId: string,
  drafted: { text: string; intent: string }[],
  competitors: string[],
  aliases: Draft["aliases"] = [],
) {
  return edit(sql, organizationId, (dir) => {
    const workspace = loadWorkspace(dir);
    // By their words now and at first: a reworded question isn't drafted back in its old words.
    const known = new Set(workspace.questions.flatMap((question) => [questionIdOf(question), questionId(question.text)]));
    const added: Question[] = [];
    for (const item of drafted) {
      if (known.has(questionId(item.text))) continue;
      known.add(questionId(item.text));
      added.push({ text: item.text, intent: intentOf(item.intent), language: null, source: "drafted from the website", paused: false });
    }
    writeQuestions(dir, [...workspace.questions, ...added]);
    const names = new Set([workspace.profile.name, ...workspace.competitors.map((item) => item.name)].filter(Boolean).map(nameKey));
    const newCompetitors: Competitor[] = [];
    for (const name of competitors) {
      if (names.has(nameKey(name))) continue;
      names.add(nameKey(name));
      newCompetitors.push({ name, aliases: aliasesFor({ aliases }, name), domains: [], source: "drafted from the website" });
    }
    writeCompetitors(dir, [...workspace.competitors, ...newCompetitors]);
    const ownAliases = workspace.profile.name ? aliasesFor({ aliases }, workspace.profile.name) : [];
    if (ownAliases.some((alias) => !workspace.profile.aliases.includes(alias))) {
      writeProfile(dir, { ...workspace.profile, aliases: [...new Set([...workspace.profile.aliases, ...ownAliases])] });
    }
    return { questions: added.length, competitors: newCompetitors.length };
  });
}

export function addCompetitor(sql: Sql, organizationId: string, input: { name: string; aliases: string[]; domains: string[] }) {
  return edit(sql, organizationId, (dir) => {
    const workspace = loadWorkspace(dir);
    const key = nameKey(input.name);
    if (key === nameKey(workspace.profile.name) || workspace.competitors.some((item) => nameKey(item.name) === key)) {
      throw new EditError("That's already there.");
    }
    writeCompetitors(dir, [...workspace.competitors, { name: input.name, aliases: input.aliases, domains: input.domains, source: "portal" }]);
  });
}

/** Changes the aliases and domains of your brand ("self") or of a competitor (by its name's key). */
export function updateBrand(sql: Sql, organizationId: string, id: string, input: { aliases: string[]; domains: string[] }) {
  return edit(sql, organizationId, (dir) => {
    const workspace = loadWorkspace(dir);
    if (id === "self") {
      if (!workspace.profile.name) throw new EditError("Not allowed");
      writeProfile(dir, { ...workspace.profile, aliases: input.aliases, domains: input.domains });
      return;
    }
    const competitor = workspace.competitors.find((item) => nameKey(item.name) === id);
    if (!competitor) throw new EditError("Not allowed");
    competitor.aliases = input.aliases;
    competitor.domains = input.domains;
    writeCompetitors(dir, workspace.competitors);
  });
}

export function removeCompetitor(sql: Sql, organizationId: string, id: string) {
  return edit(sql, organizationId, (dir) => {
    const workspace = loadWorkspace(dir);
    const kept = workspace.competitors.filter((item) => nameKey(item.name) !== id);
    if (kept.length === workspace.competitors.length) throw new EditError("Not allowed");
    writeCompetitors(dir, kept);
  });
}

/** The questions with these ids (the kit's), with their wording, for linking an article. A read: no lock needed. */
export function questionsById(organizationId: string, ids: string[]) {
  const dir = workspaceDir(organizationId);
  if (!isWorkspace(dir)) return [];
  const wanted = new Set(ids);
  return loadWorkspace(dir)
    .questions.map((question) => ({ id: questionIdOf(question), text: question.text }))
    .filter((question) => wanted.has(question.id));
}

/** The brand's own entry in a new workspace (the free check, and new managed brands). */
export function brandProfile(sql: Sql, organizationId: string, input: { name: string; website: string }) {
  return edit(sql, organizationId, (dir) => {
    const workspace = loadWorkspace(dir);
    const domain = domainOf(input.website);
    writeProfile(dir, {
      ...workspace.profile,
      name: workspace.profile.name || input.name,
      aliases: workspace.profile.aliases.length ? workspace.profile.aliases : [domain.split(".")[0]],
      site: workspace.profile.site || input.website,
      domains: [...new Set([...workspace.profile.domains, domain])],
    });
  });
}

/** The questions not paused, in questions.yaml's order, with the kit's ids. A read: no lock needed. */
export function activeQuestions(organizationId: string) {
  const dir = workspaceDir(organizationId);
  if (!isWorkspace(dir)) return [];
  return loadWorkspace(dir)
    .questions.filter((question) => !question.paused)
    .map((question) => ({ id: questionIdOf(question), text: question.text }));
}

/**
 * The brand, if the user this transaction acts as may manage it (the
 * database decides, as them, with the rule its policies use); null if
 * they may not or can't see it. Pass a transaction scoped to the user.
 */
export async function manageableOrg(viewerSql: Sql, slug: string) {
  const [org] = await viewerSql`select id, name, website, public.can_manage_org(id) as manage from organizations where slug = ${slug}`;
  return org?.manage ? { id: org.id as string, name: org.name as string, website: (org.website as string | null) ?? null } : null;
}
