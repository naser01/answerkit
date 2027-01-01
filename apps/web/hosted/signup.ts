import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import {
  confirmLine,
  domainOf,
  FILES,
  latestAudit,
  loadBriefRecord,
  loadPlan,
  loadWorkspace,
  nameKey,
  noteGuesses,
  normaliseWebsite,
  parseFacts,
  writeCompetitors,
  writeProfile,
  writeQuestions,
  type Question,
  BRAND_FACTS_NEEDED,
  sourcedFacts,
} from "@answerkit/core";
import { siteLink, type Sender, sendLogged } from "./lib/email.ts";
import { withRetry, type Sql } from "./lib/db.ts";
import { loadEnv } from "./lib/env.ts";
import { allowanceFor, allowanceOf } from "./allowance.ts";
import { aliasesFor, DRAFT_MODEL, draftFromWebsite, type Draft } from "./drafting.ts";
import { DraftRefused, onWorkspace, record, screenOrg, type Actor, type DraftRights, type ScreenOrg } from "./drafts.ts";
import { slugify } from "./free-check.ts";
import { workspaceCounts, type WorkspaceCounts } from "./bridge.ts";
import { TRIAL, trialState, writtenPieces, type TrialState } from "./plans.ts";
import type { FirstAuditState } from "./progress.ts";
import { ensureWorkspace, hasWorkspace, insideWorkspace, workspaceDir } from "./workspaces.ts";
import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   Sign-up without an invite, the short setup, and the free trial.

   1. The form (/start) names an email, a password, the brand and its
      site, and where the person came from (?from=, ?report=). The server
      makes the account through Supabase's admin API (its public sign-up
      stays off, so these checks and limits can't be skipped) and emails
      the confirmation link itself. Someone who already has an account
      gets a note with a sign-in link instead; the page says the same
      either way, so it never tells who has an account.
   2. Confirming the address (the link's one-time token, checked by
      Supabase) makes the brand, its workspace on the trial plan and the
      person's client-admin membership, and records the origin. A free
      check's workspace is taken over only when the confirmed address is
      the one the check was asked for with; otherwise it is a new brand.
      A site that already has a client account isn't given a second one.
   3. Setup: the profile, questions and competitors (drafted from the
      site, or the free check's), a few answers only the owner can give
      (into facts.md), and the website connection. Nothing runs before
      setup is done.
   4. The trial: the first run starts at once (audit, a check, the plan
      and the first article); then one article a day, three in all, within
      TRIAL.days.
   --------------------------------------------------------------- */

export const SIGNUP_LIMITS = { perIpPerDay: 3, perEmailPerDay: 3 };
const MIN_PASSWORD = 10;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;
const ORIGIN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
/** Paths under /portal that a brand's slug must not take. */
const RESERVED = new Set(["admin", "new", "start", "settings", "account", "api"]);

/** A message safe to show the person filling in the form. */
export class SignupError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** The account side, so tests can stand in for Supabase. */
export type AuthAdmin = {
  /** Makes the account, unconfirmed, with this password, and returns its confirmation token; "exists" if the address has an account. */
  signup(email: string, password: string): Promise<{ userId: string; tokenHash: string } | "exists">;
  /** A one-time token to choose a new password (for someone who already has an account). */
  recovery(email: string): Promise<string | null>;
};

/** Supabase's admin API, with the service role key from this server's environment. */
export function supabaseAuthAdmin(): AuthAdmin {
  loadEnv();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Sign-up needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the server's environment.");
  const admin = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }).auth.admin;
  return {
    async signup(email, password) {
      const { data, error } = await admin().generateLink({ type: "signup", email, password });
      if (error) {
        if (error.code === "email_exists" || error.code === "user_already_exists" || /already (been )?registered/i.test(error.message)) return "exists";
        if (error.code === "weak_password") throw new SignupError("That password is too easy to guess. Try a longer one.");
        throw new Error(`Supabase couldn't make the account: ${error.message}`);
      }
      if (!data?.user || !data.properties?.hashed_token) throw new Error("Supabase returned no confirmation token.");
      return { userId: data.user.id, tokenHash: data.properties.hashed_token };
    },
    async recovery(email) {
      const { data, error } = await admin().generateLink({ type: "recovery", email });
      return error ? null : (data?.properties?.hashed_token ?? null);
    },
  };
}

function hashIp(ip: string) {
  loadEnv();
  return createHash("sha256").update(`${process.env.LEAD_HASH_SALT ?? ""}:signup:${ip}`).digest("base64url");
}

const confirmUrl = (tokenHash: string, type: "signup" | "recovery") => siteLink(`/auth/confirm?token_hash=${encodeURIComponent(tokenHash)}&type=${type}`);

/** What a free check's report link tells the form: its brand and site (the link is the proof, as for the report itself). */
export async function reportPrefill(sql: Sql, token: string) {
  if (!TOKEN.test(token)) return null;
  const [row] = await withRetry(() => sql`
    select l.id as lead_id, l.brand_name, l.website
    from report_links r
    join organizations o on o.id = r.organization_id and o.kind = 'prospect'
    join leads l on l.organization_id = o.id
    where r.token = ${token} and r.expires_at > now()
    order by l.created_at desc limit 1`);
  return row ? { leadId: row.lead_id as string, brand: row.brand_name as string, website: row.website as string } : null;
}

export type SignupInput = { email: string; password: string; brand: string; website: string; origin?: string; report?: string; ip?: string };

/**
 * Starts a sign-up: checks the form, makes the account and emails the
 * confirmation link (or, for an address that has an account, a sign-in
 * note). Throws SignupError with a message for the form.
 */
export async function startSignup(sql: Sql, input: SignupInput, deps: { auth: AuthAdmin; send?: Sender }) {
  const email = input.email.trim().toLowerCase();
  const brand = input.brand.replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  if (!EMAIL.test(email) || email.length > 254) throw new SignupError("Enter a valid work email.");
  if (input.password.length < MIN_PASSWORD) throw new SignupError(`Use a password of at least ${MIN_PASSWORD} characters.`);
  if (input.password.length > 72) throw new SignupError("Use a password of at most 72 characters.");
  if (brand.length < 2 || brand.length > 80) throw new SignupError("Enter your brand's name.");
  let website: string;
  try {
    website = normaliseWebsite(input.website).origin;
  } catch {
    throw new SignupError("Enter your website, for example acme.com.");
  }
  if (!/^https?:\/\/[^/]+\.[a-z]{2,}$/i.test(website) || website.length > 200) throw new SignupError("Enter your website, for example acme.com.");
  const origin = input.origin && ORIGIN.test(input.origin) ? input.origin : null;
  const lead = input.report ? await reportPrefill(sql, input.report) : null;

  const ipHash = input.ip ? hashIp(input.ip) : null;
  const [counts] = await withRetry(() => sql`
    select count(*) filter (where ip_hash = ${ipHash})::int as by_ip,
           count(*) filter (where lower(email) = ${email})::int as by_email
    from signups where created_at > now() - interval '1 day'`);
  if ((ipHash && counts.by_ip >= SIGNUP_LIMITS.perIpPerDay) || counts.by_email >= SIGNUP_LIMITS.perEmailPerDay) {
    throw new SignupError("You've started a few sign-ups today. Check your email for the link, or try again tomorrow.", 429);
  }

  const made = await deps.auth.signup(email, input.password);
  const row = { email, brand, website, origin: origin ?? (lead ? "free-check" : null), leadId: lead?.leadId ?? null, ipHash };
  if (made === "exists") {
    await withRetry(() => sql`
      insert into signups (email, brand_name, website, origin, lead_id, status, ip_hash, detail)
      values (${row.email}, ${row.brand}, ${row.website}, ${row.origin}, ${row.leadId}, 'exists', ${row.ipHash}, 'the address already has an account')`);
    const reset = await deps.auth.recovery(email);
    await sendLogged(
      sql,
      {
        kind: "signup_exists",
        dedupeKey: `signup_exists:${email}:${new Date().toISOString().slice(0, 10)}`,
        email: {
          to: email,
          subject: `You already have an account on ${instance.name}`,
          heading: "You already have an account",
          paragraphs: [
            `Someone (probably you) just started a sign-up with this address, which already has an account on ${instance.name}. Nothing new was made.`,
            reset ? "Sign in as usual, or use the button to choose a new password." : `Sign in as usual at ${siteLink("/login")}.`,
          ],
          button: reset ? { label: "Choose a new password", url: confirmUrl(reset, "recovery") } : { label: "Sign in", url: siteLink("/login") },
          footer: "If this wasn't you, you can ignore this email: your account hasn't changed.",
        },
      },
      deps.send,
    );
    return;
  }
  await withRetry(() => sql`
    insert into signups (user_id, email, brand_name, website, origin, lead_id, status, ip_hash)
    values (${made.userId}, ${row.email}, ${row.brand}, ${row.website}, ${row.origin}, ${row.leadId}, 'pending', ${row.ipHash})`);
  await sendLogged(
    sql,
    {
      kind: "signup",
      dedupeKey: `signup:${made.userId}:${made.tokenHash.slice(-16)}`,
      email: {
        to: email,
        subject: `Confirm your email to start ${brand}'s free trial`,
        heading: "Confirm your email",
        paragraphs: [
          `Thanks for starting a trial of ${instance.name} for ${brand}. Confirm your email and we'll set up your workspace: a short setup, then a site audit, a check of what AI says about you, and your first three articles as drafts.`,
        ],
        button: { label: "Confirm and continue", url: confirmUrl(made.tokenHash, "signup") },
        footer: "The link works once and expires in an hour. If you didn't sign up, ignore this email and nothing happens.",
      },
    },
    deps.send,
  );
}

/* ---------- A forgotten password ---------- */

export const RESET_LIMITS = { perEmailPerDay: 3, perIpPerDay: 10 };

export type ResetOutcome = "sent" | "no account" | "limited" | "invalid";

/**
 * "Forgot your password?" on the sign-in page: the request is counted
 * and, within the limits (three a day an address, ten a visitor), an
 * address with an account is sent a link to choose a new password, made
 * as the invite command makes one. The page answers the same whatever
 * this returns, and calls it after its reply, so neither the words nor
 * the time taken say whether an address has an account.
 */
export async function requestPasswordReset(sql: Sql, input: { email: string; ip?: string }, deps: { auth: AuthAdmin; send?: Sender }): Promise<ResetOutcome> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) return "invalid";
  const ipHash = input.ip ? hashIp(input.ip) : null;
  const [counts] = await withRetry(() => sql`
    select count(*) filter (where lower(email) = ${email})::int as by_email,
           count(*) filter (where ip_hash = ${ipHash})::int as by_ip
    from password_resets where created_at > now() - interval '1 day'`);
  const [request] = await withRetry(() => sql`insert into password_resets (email, ip_hash) values (${email}, ${ipHash}) returning id`);
  if (counts.by_email >= RESET_LIMITS.perEmailPerDay || (ipHash && counts.by_ip >= RESET_LIMITS.perIpPerDay)) return "limited";
  const [user] = await withRetry(() => sql`select id from auth.users where lower(email) = ${email}`);
  if (!user) return "no account";
  const token = await deps.auth.recovery(email);
  if (!token) return "no account";
  await sendLogged(
    sql,
    {
      kind: "password_reset",
      dedupeKey: `password_reset:${email}:${request.id}`,
      email: {
        to: email,
        subject: `Choose a new password for ${instance.name}`,
        heading: "Choose a new password",
        paragraphs: [`Someone (probably you) asked to reset the password for this address on ${instance.name}. Use the button to choose a new one.`],
        button: { label: "Choose a new password", url: confirmUrl(token, "recovery") },
        footer: "The link works once and expires in an hour. If you didn't ask, ignore this email: your password hasn't changed.",
      },
    },
    deps.send,
  );
  return "sent";
}

/* ---------- Once the address is confirmed ---------- */

async function inTransaction<T>(sql: Sql, work: (tx: Sql) => Promise<T>): Promise<T> {
  const handle = sql as unknown as { begin?: (fn: (tx: unknown) => Promise<T>) => Promise<T>; savepoint: (fn: (tx: unknown) => Promise<T>) => Promise<T> };
  return typeof handle.begin === "function" ? handle.begin((tx) => work(tx as Sql)) : handle.savepoint((tx) => work(tx as Sql));
}

export async function freeSlug(sql: Sql, name: string) {
  const base = slugify(name) || "brand";
  for (let attempt = 0; attempt < 8; attempt++) {
    const slug = attempt === 0 && !RESERVED.has(base) ? base : `${base.slice(0, 54)}-${randomBytes(2).toString("hex")}`;
    const [taken] = await sql`select 1 from organizations where slug = ${slug}`;
    if (!taken) return slug;
  }
  throw new Error("Couldn't find a free address for the brand.");
}

export type Finished = { slug: string; organizationId: string; tookOver: boolean } | { refused: string };

/**
 * Finishes the person's latest sign-up once Supabase has confirmed their
 * address: their brand, its trial workspace and their client-admin
 * membership. `user` must come from Supabase's own answer to the
 * confirmation (never from the form). Running it again changes nothing.
 */
export async function finishSignup(sql: Sql, user: { id: string; email: string }): Promise<Finished | null> {
  const email = user.email.trim().toLowerCase();
  const [signup] = await withRetry(() => sql`
    select s.*, o.slug as org_slug from signups s left join organizations o on o.id = s.organization_id
    where s.user_id = ${user.id} order by s.created_at desc limit 1`);
  if (!signup) return null;
  if (signup.status === "confirmed" && signup.org_slug) return { slug: signup.org_slug, organizationId: signup.organization_id, tookOver: false };
  if (signup.status === "refused") return { refused: String(signup.detail ?? "This sign-up can't go ahead.") };
  if (String(signup.email).toLowerCase() !== email) return { refused: "This link was for another address." };

  const result = await withRetry(() =>
    inTransaction(sql, async (tx) => {
      const [again] = await tx`select status, organization_id from signups where id = ${signup.id} for update`;
      if (again.status === "confirmed" && again.organization_id) {
        const [org] = await tx`select slug from organizations where id = ${again.organization_id}`;
        return { slug: org.slug as string, organizationId: again.organization_id as string, tookOver: false };
      }
      const domain = domainOf(signup.website);
      // The free check's workspace, if this is the address it was asked for with.
      let prospect: { id: string } | null = null;
      if (signup.lead_id) {
        const [lead] = await tx`
          select l.email, o.id from leads l join organizations o on o.id = l.organization_id and o.kind = 'prospect'
          where l.id = ${signup.lead_id}`;
        if (lead && String(lead.email).toLowerCase() === email) prospect = { id: lead.id };
      }
      const clients = await tx`select id, website from organizations where kind in ('client', 'agency') and website is not null`;
      if (clients.some((org) => { try { return domainOf(org.website) === domain; } catch { return false; } })) {
        const detail = `This website already has an account on ${instance.name}. Ask its admin to invite you, or write to us.`;
        await tx`update signups set status = 'refused', detail = ${detail}, confirmed_at = now() where id = ${signup.id}`;
        return { refused: detail };
      }
      const slug = await freeSlug(tx, signup.brand_name);
      let org: { id: string; kind: string; website: string };
      if (prospect) {
        [org] = (await tx`
          update organizations set kind = 'client', slug = ${slug}, name = ${signup.brand_name}, origin = coalesce(origin, ${signup.origin})
          where id = ${prospect.id} and kind = 'prospect' returning id, kind, website`) as unknown as { id: string; kind: string; website: string }[];
        await tx`update workspaces set plan = 'trial', updated_at = now() where organization_id = ${org.id}`;
      } else {
        [org] = (await tx`
          insert into organizations (slug, name, kind, website, origin) values (${slug}, ${signup.brand_name}, 'client', ${signup.website}, ${signup.origin})
          returning id, kind, website`) as unknown as { id: string; kind: string; website: string }[];
      }
      await ensureWorkspace(tx, org, { plan: "trial" });
      await tx`
        insert into organization_members (organization_id, user_id, role) values (${org.id}, ${user.id}, 'client_admin')
        on conflict (organization_id, user_id) do nothing`;
      await tx`update signups set status = 'confirmed', confirmed_at = now(), organization_id = ${org.id} where id = ${signup.id}`;
      return { slug, organizationId: org.id, tookOver: Boolean(prospect) };
    }),
  );
  return result;
}

/**
 * Drafts the brand's profile, questions and competitors from its site
 * (or from its free check's draft, at no cost), for setup to confirm.
 * Leaves a workspace that already has questions alone.
 */
export async function draftForSignup(sql: Sql, organizationId: string, options: { model?: string; draft?: Draft } = {}) {
  const [org] = await withRetry(() => sql`
    select o.name, o.website, (select l.draft from leads l where l.organization_id = o.id order by l.created_at desc limit 1) as lead_draft
    from organizations o where o.id = ${organizationId}`);
  if (!org) throw new Error(`No organization ${organizationId}`);
  if (loadWorkspace(workspaceDir(organizationId)).questions.length) return { drafted: false, reason: "it already has questions" };
  const draft: Draft = options.draft ?? (org.lead_draft as Draft | null) ?? (await draftFromWebsite({ brand: org.name, website: org.website, model: options.model ?? DRAFT_MODEL }));
  // A site added to a plan takes at most what the plan's others leave.
  const { questionsHere } = await allowanceOf(sql, organizationId);
  await onWorkspace(sql, organizationId, "setup draft", (dir) => {
    const workspace = loadWorkspace(dir);
    if (workspace.questions.length) return;
    // From one page, with no sentence to show for it: guesses, which a reading of the whole site may replace.
    noteGuesses(dir, [
      ...(workspace.profile.summary ? [] : [{ part: "summary" as const, value: draft.category }]),
      ...(workspace.profile.audience ? [] : [{ part: "audience" as const, value: draft.audience }]),
      ...(workspace.profile.markets.length || !draft.market ? [] : [{ part: "markets" as const, value: draft.market }]),
    ]);
    const domain = domainOf(org.website);
    writeProfile(dir, {
      ...workspace.profile,
      name: org.name,
      aliases: workspace.profile.aliases.length ? workspace.profile.aliases : [...new Set([...aliasesFor(draft, org.name), domain.split(".")[0]])].filter((alias) => nameKey(alias) !== nameKey(org.name)),
      site: workspace.profile.site || org.website,
      domains: [...new Set([...workspace.profile.domains, domain])],
      summary: workspace.profile.summary || draft.category,
      audience: workspace.profile.audience || draft.audience,
      markets: workspace.profile.markets.length || !draft.market ? workspace.profile.markets : [draft.market],
    });
    writeQuestions(
      dir,
      draft.questions.slice(0, Math.min(TRIAL.questions, questionsHere)).map((question) => ({ text: question.text, intent: question.intent as never, language: null, source: "drafted from the website", paused: false })),
    );
    if (!workspace.competitors.length) {
      writeCompetitors(
        dir,
        draft.competitors
          .filter((name) => nameKey(name) !== nameKey(org.name))
          .slice(0, 6)
          .map((name) => ({ name, aliases: aliasesFor(draft, name), domains: [], source: "drafted from the website" })),
      );
    }
  });
  return { drafted: true, costUsd: draft.costUsd };
}

/* ---------- Setup ---------- */

/** Owner answers in facts.md carry this source, so setup can replace its own lines. */
const OWNER_SOURCE = "the owner, at setup";
const FACT_SECTIONS = { sell: "What we sell", prices: "Prices", why: "From the owner", never: "Never claim" } as const;

export type SetupAnswers = { sell: string; prices: string; why: string; never: string[] };

/** facts.md with the owner's setup answers in their sections (setup's earlier answers replaced; everything else kept). */
export function factsWithAnswers(text: string, answers: SetupAnswers) {
  const clean = (value: string) => value.replace(/[\r\n]+/g, " ").replace(/\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim().slice(0, 400);
  const items: Record<keyof SetupAnswers, string[]> = {
    sell: answers.sell.trim() ? [`${clean(answers.sell)} [source: ${OWNER_SOURCE}]`] : [],
    prices: answers.prices.trim() ? [`${clean(answers.prices)} [source: ${OWNER_SOURCE}]`] : [],
    why: answers.why.trim() ? [`${clean(answers.why)} [source: ${OWNER_SOURCE}]`] : [],
    never: answers.never.map(clean).filter(Boolean).slice(0, 10),
  };
  let lines = text.split(/\r?\n/);
  // Setup's earlier lines go: the marked facts, and every item under Never claim (only setup writes there in a hosted workspace).
  let section = "";
  lines = lines.filter((line) => {
    const heading = line.match(/^#{2,6}\s+(.*?)\s*#*\s*$/);
    if (heading) section = heading[1];
    const item = /^\s*[-*+]\s+/.test(line);
    if (item && line.includes(`[source: ${OWNER_SOURCE}]`)) return false;
    if (item && section === FACT_SECTIONS.never && !/^\s*[-*+]\s+example:/i.test(line)) return false;
    return true;
  });
  for (const [key, title] of Object.entries(FACT_SECTIONS) as [keyof SetupAnswers, string][]) {
    if (!items[key].length) continue;
    let at = lines.findIndex((line) => new RegExp(`^##\\s+${title}\\s*$`, "i").test(line));
    if (at < 0) {
      lines.push("", `## ${title}`);
      at = lines.length - 1;
    }
    // At the end of the section: after its explanation and any facts already there.
    let end = lines.findIndex((line, index) => index > at && /^#{1,6}\s/.test(line));
    if (end < 0) end = lines.length;
    let insert = end;
    while (insert > at + 1 && lines[insert - 1].trim() === "") insert--;
    const block = items[key].map((item) => `- ${item}`);
    if (!/^\s*[-*+]\s/.test(lines[insert - 1])) block.unshift("");
    if (insert < lines.length && lines[insert].trim() !== "") block.push("");
    lines.splice(insert, 0, ...block);
  }
  const result = `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
  if (parseFacts(result).issues.some((issue) => issue.level === "problem")) throw new DraftRefused("Those answers couldn't be saved as facts.");
  return result;
}

/** The owner's current setup answers, read back from facts.md. */
function answersIn(text: string): SetupAnswers {
  const facts = parseFacts(text).value;
  const owned = (title: string) => facts.filter((fact) => fact.section === title && fact.source === OWNER_SOURCE).map((fact) => fact.text).join(" ");
  return {
    sell: owned(FACT_SECTIONS.sell),
    prices: owned(FACT_SECTIONS.prices),
    why: owned(FACT_SECTIONS.why),
    never: facts.filter((fact) => fact.status === "never-claim").map((fact) => fact.text),
  };
}

export type SetupScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  profile: { name: string; site: string; summary: string; audience: string };
  questions: string[];
  competitors: string[];
  answers: SetupAnswers;
  connected: string[];
  setupDone: boolean;
  trial: TrialState | null;
  /** The first run has started, but nothing is in the workspace yet. */
  firstRun: boolean;
  /** How many questions each check asks (the first ones). */
  maxQuestions: number;
  /** The workspace came from the kit (`answerkit connect`): when, and what it holds. */
  fromKit: (WorkspaceCounts & { at: Date }) | null;
  /** A kit workspace can still be brought in (a self-serve account before its first run). */
  canConnect: boolean;
  /** The site's first audit, run while the welcome steps are filled in. */
  firstAudit: FirstAuditState | null;
  /** Facts about the business with a source, and how many the trial needs before it starts. */
  facts: { sourced: number; needed: number };
  /** The workspace's latest audit (the first audit's, or one brought from the kit). */
  audit: { score: number; pages: number } | null;
};

/** The setup screen, for the brand's client admins and managers (null for anyone else). Asked as the viewer. */
export async function loadSetupScreen(sql: Sql, slug: string, now = new Date()): Promise<SetupScreen | null> {
  // First flight: the brand, its workspace row and its connections, found by its address (row level security applies to
  // each; nothing is used unless the brand row says this person plans its content). Second: the plan's limits.
  const [found, [row], connected] = await Promise.all([
    screenOrg(sql, slug),
    sql`select w.setup_done_at, w.trial_started_at, w.trial_written_before, w.connected_at
        from workspaces w join organizations o on o.id = w.organization_id where o.slug = ${slug}`,
    sql`select c.kind from website_connections c join organizations o on o.id = c.organization_id where o.slug = ${slug} order by c.kind`,
  ]);
  if (!found || !found.rights.plan || !hasWorkspace(found.org.id)) return null;
  const workspace = loadWorkspace(found.dir);
  const factsFile = insideWorkspace(found.dir, FILES.facts);
  const facts = fs.existsSync(factsFile) ? fs.readFileSync(factsFile, "utf8") : "";
  const startedAt = row?.trial_started_at ? new Date(row.trial_started_at) : null;
  const audit = latestAudit(found.dir);
  return {
    org: found.org,
    rights: found.rights,
    profile: { name: workspace.profile.name || found.org.name, site: workspace.profile.site || found.org.website || "", summary: workspace.profile.summary, audience: workspace.profile.audience },
    questions: workspace.questions.filter((question) => !question.paused).map((question) => question.text),
    competitors: workspace.competitors.map((competitor) => competitor.name),
    answers: answersIn(facts),
    connected: connected.map((item) => item.kind as string),
    setupDone: Boolean(row?.setup_done_at),
    trial: found.org.plan === "trial" ? trialState(found.dir, startedAt, now, row?.trial_written_before ?? 0) : null,
    firstRun: Boolean(row?.setup_done_at) && !audit && !(loadPlan(found.dir)?.pieces.length),
    maxQuestions: found.org.plan ? (await allowanceFor(sql, found.org.id, found.org.plan, now, startedAt)).questionsHere : TRIAL.questions,
    fromKit: row?.connected_at ? { at: new Date(row.connected_at), ...(await workspaceCounts(found.dir)) } : null,
    canConnect: found.org.selfServe && found.org.kind === "client" && !row?.setup_done_at,
    firstAudit: found.firstAudit,
    facts: { sourced: sourcedFacts(workspace.facts), needed: BRAND_FACTS_NEEDED },
    audit: audit ? { score: audit.result.score, pages: audit.result.pagesAudited } : null,
  };
}

export type SetupInput = { summary: string; audience: string; questions: string[]; competitors: string[]; answers: SetupAnswers };

/** Non-empty lines, each once (as first written, whatever the case of a repeat), at most `max`. */
function lineList(items: string[], max: number, length: number) {
  const kept = new Map<string, string>();
  for (const item of items.map((line) => line.replace(/\s+/g, " ").trim().slice(0, length)).filter(Boolean)) {
    if (!kept.has(item.toLowerCase())) kept.set(item.toLowerCase(), item);
  }
  return [...kept.values()].slice(0, max);
}

/** Questions setup keeps (each check asks the first ones its plan allows). */
export const SETUP_MAX_QUESTIONS = 200;

type Workspace = ReturnType<typeof loadWorkspace>;

function checkedQuestions(items: string[]) {
  const questions = lineList(items, SETUP_MAX_QUESTIONS, 200);
  if (questions.length < 3) throw new DraftRefused("Add at least 3 questions your buyers ask.");
  if (questions.some((question) => question.length < 10)) throw new DraftRefused("Write each question in full, the way a buyer would ask it.");
  return questions;
}

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 300);

/**
 * The workspace, named after its brand if it isn't yet: drafting names it,
 * but when drafting couldn't run (the site didn't answer) setup would
 * otherwise leave a brand that checks can't look for, and a competitor
 * list that could hold the brand itself.
 */
function namedWorkspace(dir: string, brand: string | null): Workspace {
  const workspace = loadWorkspace(dir);
  if (workspace.profile.name.trim() || !brand?.trim()) return workspace;
  writeProfile(dir, { ...workspace.profile, name: brand.trim() });
  return loadWorkspace(dir);
}

async function brandName(sql: Sql, organizationId: string) {
  const [org] = await withRetry(() => sql`select name from organizations where id = ${organizationId}`);
  return (org?.name as string | undefined) ?? null;
}

function writeBusiness(dir: string, workspace: Workspace, summary: string, audience: string) {
  writeProfile(dir, { ...workspace.profile, summary: oneLine(summary), audience: oneLine(audience) });
  // Saved as drafted is a yes: a reading of the site still under way leaves it alone.
  if (loadBriefRecord(dir)) for (const [part, text] of [["summary", oneLine(summary)], ["audience", oneLine(audience)]] as const) if (text) confirmLine(dir, part, text);
}

/** The questions, each kept with its intent when its wording is unchanged; paused ones, which setup doesn't show, kept as they are. */
function writeQuestionList(dir: string, workspace: Workspace, questions: string[]) {
  const byText = new Map(workspace.questions.map((question) => [question.text.toLowerCase(), question]));
  const typed = new Set(questions.map((text) => text.toLowerCase()));
  writeQuestions(dir, [
    ...questions.map((text): Question => {
      const known = byText.get(text.toLowerCase());
      return known ? { ...known, paused: false } : { text, intent: null, language: null, source: "setup", paused: false };
    }),
    ...workspace.questions.filter((question) => question.paused && !typed.has(question.text.toLowerCase())),
  ]);
}

/** The competitors, each kept with its aliases and sites when its name is unchanged. */
function writeCompetitorList(dir: string, workspace: Workspace, names: string[]) {
  const competitors = lineList(names, 10, 80);
  const byKey = new Map(workspace.competitors.map((competitor) => [nameKey(competitor.name), competitor]));
  writeCompetitors(dir, competitors.filter((name) => nameKey(name) !== nameKey(workspace.profile.name)).map((name) => byKey.get(nameKey(name)) ?? { name, aliases: [], domains: [], source: "setup" }));
}

function readFactsFile(dir: string) {
  const factsFile = insideWorkspace(dir, FILES.facts);
  return fs.existsSync(factsFile) ? fs.readFileSync(factsFile, "utf8") : "# Facts\n";
}

/** The owner's answers in facts.md; `change` gives the ones being answered, the rest stay as they are. */
function writeAnswers(dir: string, change: Partial<SetupAnswers>) {
  const factsFile = insideWorkspace(dir, FILES.facts);
  const facts = readFactsFile(dir);
  const next = factsWithAnswers(facts, { ...answersIn(facts), ...change });
  const temporary = path.join(dir, `.facts-${randomBytes(4).toString("hex")}.tmp`);
  fs.writeFileSync(temporary, next);
  fs.renameSync(temporary, factsFile);
}

/**
 * Saves setup with the kit's own writers, holding the workspace's lock:
 * the profile's summary and audience, the questions, the competitors and
 * the owner's answers in facts.md.
 */
export async function saveSetup(sql: Sql, organizationId: string, input: SetupInput) {
  const questions = checkedQuestions(input.questions);
  const brand = await brandName(sql, organizationId);
  await onWorkspace(sql, organizationId, "setup", (dir) => {
    const workspace = namedWorkspace(dir, brand);
    writeBusiness(dir, workspace, input.summary, input.audience);
    writeQuestionList(dir, workspace, questions);
    writeCompetitorList(dir, workspace, input.competitors);
    writeAnswers(dir, input.answers);
  });
}

/* ---------- Welcome: getting started in four steps ---------- */

export const WELCOME_STEPS = ["Your business", "Questions", "Competitors", "What only you know"] as const;
export type WelcomeStep = 1 | 2 | 3 | 4;

export type WelcomeInput =
  | { step: 1; summary: string; audience: string }
  | { step: 2; questions: string[] }
  | { step: 3; competitors: string[] }
  | { step: 4; prices: string; why: string; never: string[] };

/**
 * Saves one welcome step with the kit's own writers, holding the
 * workspace's lock (each step saves when it's left, so nothing is lost):
 * 1, what the brand sells (the profile's line, and the owner's own fact)
 * and who buys it; 2, the questions; 3, the competitors; 4, prices, why
 * customers choose it and what never to claim. Records who saved which.
 */
export async function saveWelcomeStep(sql: Sql, organizationId: string, input: WelcomeInput, actor: Actor) {
  if (input.step === 1 && !oneLine(input.summary)) throw new DraftRefused("Say what you sell, in a line.");
  const questions = input.step === 2 ? checkedQuestions(input.questions) : [];
  if (input.step === 2) {
    // A site that shares a plan can take only what the others leave; alone, the first ones are asked, as ever.
    const allowance = await allowanceOf(sql, organizationId);
    if (allowance.sites.length > 1 && questions.length > allowance.questionsHere) {
      throw new DraftRefused(`Your plan's other sites leave ${allowance.questionsHere} of its ${allowance.limits.questions} questions for this one. Keep the ones that matter most, or pause some on another site first.`);
    }
  }
  const brand = await brandName(sql, organizationId);
  await onWorkspace(sql, organizationId, "setup", (dir) => {
    const workspace = namedWorkspace(dir, brand);
    if (input.step === 1) {
      writeBusiness(dir, workspace, input.summary, input.audience);
      writeAnswers(dir, { sell: input.summary });
    } else if (input.step === 2) {
      writeQuestionList(dir, workspace, questions);
    } else if (input.step === 3) {
      writeCompetitorList(dir, workspace, input.competitors);
    } else {
      writeAnswers(dir, { prices: input.prices, why: input.why, never: input.never });
    }
  });
  await record(sql, organizationId, actor, "welcome", null, { step: input.step });
}

/**
 * Finishes setup and starts the trial (the caller then starts the first
 * run). Returns false if it had started already. Articles the workspace
 * already has (one from the kit) don't count towards the trial's three.
 */
export async function startTrial(sql: Sql, organizationId: string) {
  const dir = workspaceDir(organizationId);
  const workspace = loadWorkspace(dir);
  if (workspace.questions.filter((question) => !question.paused).length < 3) throw new DraftRefused("Save at least 3 questions first.");
  // Articles that compare the brand with others must present it from its facts (the kit's editor refuses them
  // otherwise), so a trial starts only once the owner has said what they sell, their prices and why customers choose them.
  if (!workspace.profile.summary.trim()) throw new DraftRefused("Say what you sell, in a line, first. Your answers are saved.");
  const sourced = sourcedFacts(workspace.facts);
  if (sourced < BRAND_FACTS_NEEDED) {
    throw new DraftRefused(
      `Answer what you sell, your prices and why customers choose you first: articles that compare you with others need at least ${BRAND_FACTS_NEEDED} facts about your business, and we have ${sourced}. Your answers are saved.`,
    );
  }
  const before = writtenPieces(dir);
  const [row] = await withRetry(() => sql`
    update workspaces set setup_done_at = coalesce(setup_done_at, now()),
      trial_started_at = case when plan = 'trial' then coalesce(trial_started_at, now()) else trial_started_at end,
      trial_written_before = case when plan = 'trial' and trial_started_at is null then ${before} else trial_written_before end,
      updated_at = now()
    where organization_id = ${organizationId} and setup_done_at is null
    returning organization_id`);
  return Boolean(row);
}

/* ---------- For staff ---------- */

export type SignupRow = {
  id: string;
  createdAt: Date;
  email: string;
  brand: string;
  website: string;
  origin: string | null;
  status: string;
  detail: string | null;
  org: { slug: string; name: string } | null;
  fromFreeCheck: boolean;
};

/** Sign-ups, newest first, as the staff member may see them (the owner: all; others: their brands'). */
export async function listSignups(sql: Sql, limit = 200): Promise<SignupRow[]> {
  const rows = await sql`
    select s.id, s.created_at, s.email, s.brand_name, s.website, s.origin, s.status, s.detail, s.lead_id, o.slug, o.name
    from signups s left join organizations o on o.id = s.organization_id
    order by s.created_at desc limit ${limit}`;
  return rows.map((row) => ({
    id: row.id,
    createdAt: new Date(row.created_at),
    email: row.email,
    brand: row.brand_name,
    website: row.website,
    origin: row.origin,
    status: row.status,
    detail: row.detail,
    org: row.slug ? { slug: row.slug, name: row.name } : null,
    fromFreeCheck: Boolean(row.lead_id),
  }));
}
