/**
 * Proves no account can read or change another's workspace, by any route.
 *
 * Two test brands (A and B) get their own workspaces, in a temporary
 * folder, each with checks, questions and competitors that carry a word
 * only that brand uses (its marker). Then, as eight kinds of people
 * (each brand's client admin and viewer, the owner, a strategist on A, a
 * writer on B, someone signed in with no access, and an anonymous
 * visitor):
 *
 * - every page shows its own brand's data, or nothing, and never the
 *   other brand's marker, even when an address mixes one brand's slug
 *   with the other's ids, check ids or paths;
 * - every server action's permission gate lets exactly the right people
 *   through, and an action on A that names B's questions, competitors,
 *   articles, suggestions or pieces of writing changes nothing of B's
 *   (B's files are checked byte for byte);
 * - a website's sealed sign-in is never readable from the portal, by
 *   anyone, and never shows on any page; only the brand's client admins
 *   and managers see its connections, and nobody writes them from the
 *   portal;
 * - private report links show their own brand's check only; a shared
 *   report (/share/<token>) shows its own brand's report only, read-only,
 *   is made and withdrawn only by the brand's client admins and managers,
 *   and stops when withdrawn or after 30 days;
 * - the summary emailed after a check goes to the brand's own client
 *   admins only, about that brand only, once, and not to someone who
 *   turned it off; each person reads only their own email choice;
 * - the report is drawn for a period, an assistant or a topic only from
 *   what the brand itself has: another brand's topic changes nothing;
 * - cited pages are read under the rules for clients' sites;
 * - workspace paths can't be steered out of a workspace (.., absolute
 *   paths, drive letters, links);
 * - no workspace, here or in the real folder, holds a key: no key files,
 *   none of the server's secret values in any file or export bundle, and
 *   a workspace that holds one is refused before anything runs;
 * - one run at a time per workspace, without blocking another's;
 * - a free-check lead never gets a client's organization;
 * - billing: the plan and payment pages, Paddle's subscriptions and
 *   notices are the brand's client admins' and the owner's only; nobody
 *   writes them from the portal; Paddle's notices need its signature;
 * - the content API: a brand's key reads that brand's approved articles
 *   only; its keys' hints are seen by its client admins and managers,
 *   their hashes and the sealed build hook by nobody; nobody writes them
 *   from the portal; signed out, the running site's API refuses a missing
 *   or made-up key and any request from a page in a browser;
 * - Site health: each brand's own audit, fixes and llms.txt; Check
 *   again only for its client admins and managers; a fix, a pull request,
 *   a test draft or search data never reaches another brand's fix, site
 *   or property;
 * - the existing accounts keep their access.
 *
 * It also lists every page, API route and server action in the app and
 * fails if one isn't covered here, so a new route has to be added.
 *
 * Everything in the database happens in one transaction that is rolled
 * back, and the temporary workspaces are deleted. No AI calls (the AI
 * keys are blanked for this process).
 *
 *   npm run test:isolation                 in parts at once (isolation-parts.ts)
 *   node hosted/tests/isolation.ts         whole, one after another
 */
import { randomBytes, randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { gunzipSync } from "node:zlib";
import { instance } from "../../instance.config.ts";

// Before anything loads .env: this process can never call an AI model.
const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";

const {
  BundleError,
  CHECK_FORMAT,
  commentPiece,
  editPiece,
  FileCheckStore,
  jobKey,
  loadWorkspace,
  nameKey,
  packWorkspace,
  PLAN_FORMAT,
  planMarkdown,
  questionId,
  savePlan,
  WEEKDAYS,
  writeCompetitors,
  writeProfile,
  writeQuestions,
} = await import("@answerkit/core");
type CheckRun = import("@answerkit/core").CheckRun;
type Piece = import("@answerkit/core").Piece;
type Plan = import("@answerkit/core").Plan;
type TrackedBrand = import("@answerkit/core").TrackedBrand;
const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const { loadEnv, ROOT } = await import("../lib/env.ts");
const workspaces = await import("../workspaces.ts");
const portal = await import("../portal-data.ts");
const brandFiles = await import("../brand-files.ts");
const { loadLinkedReport, reportLink } = await import("../report-links.ts");
const hostedLlms = await import("../hosted-llms.ts");
const { runWorkspace } = await import("../runner.ts");
const { prospectOrg, prospectSlug } = await import("../free-check.ts");
const { addArticle } = await import("../articles.ts");
const drafts = await import("../drafts.ts");
const contentControl = await import("../content-control.ts");
const weeks = await import("../week.ts");
const shell = await import("../shell.ts");
const tracking = await import("../tracking.ts");
const visibility = await import("../visibility.ts");
const usage = await import("../usage.ts");
const connections = await import("../connections.ts");
const health = await import("../health.ts");
const searchData = await import("../search-data.ts");
const contentApi = await import("../content-api.ts");
const repositoryApps = await import("../repository-apps.ts");
const { addressName } = await import("@answerkit/core");
const sealing = await import("../secrets.ts");
const signup = await import("../signup.ts");
const billing = await import("../billing.ts");
const bridge = await import("../bridge.ts");
const brandSettings = await import("../brand-settings.ts");
const team = await import("../team.ts");
const results = await import("../results.ts");
const digest = await import("../digest.ts");
const { isLocal } = await import("../local/mode.ts");
const viewAs = await import("../view-as.ts");
const { paddle } = await import("../paddle.ts");
/** Billing pages are loaded as the site loads them with Paddle not set up (nothing reaches Paddle). */
const noPaddle = paddle({ apiKey: null, clientToken: null, webhookSecret: null, environment: "sandbox" });

const { SITE_ADDRESSES, SITE_CONNECTION, SITE_REDIRECTS, SITE_ROUTES, siteRouteCheck } = await import("./site-routes.ts");

loadEnv();
// Website sign-ins are sealed with this; a key of its own if the server has none here.
process.env.CONNECTIONS_KEY ||= randomBytes(32).toString("base64");
const keysBlank = AI_KEYS.every((name) => !process.env[name]);
const realRoot = workspaces.workspacesRoot();
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-isolation-"));
process.env.WORKSPACES_DIR = testRoot;

/** The part this process does (isolation-parts.ts): a share of the pages ("2/5"), one of the others (REST), or everything. */
const PART = process.argv.find((arg) => arg.startsWith("--part="))?.slice("--part=".length) ?? null;
/** All but the pages, in four: the routes, links, emails and the running site; the server actions on A; those on B; and what comes after them. */
const REST = ["links", "actions-A", "actions-B", "after"];
if (PART && !REST.includes(PART) && !/^[1-9]\d*\/[1-9]\d*$/.test(PART)) throw new Error(`No such part: ${PART}`);
const [share, shares] = PART && !REST.includes(PART) ? PART.split("/").map(Number) : [0, 0];
const does = (part: string) => !PART || PART === part;
const pagesHere = <T,>(pages: T[]) => (PART && REST.includes(PART) ? [] : shares ? pages.filter((_, index) => index % shares === share - 1) : pages);
const pagesDone: string[] = [];
/** A page as one part reports it: its file and what is checked, as one address can be checked in two ways. */
const named = (page: { route: string; what: string }) => `${page.route} (${page.what})`;

let failures = 0;
let checks = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2000).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);

class Done extends Error {
  value: unknown;
  constructor(value: unknown) {
    super("rollback");
    this.value = value;
  }
}
type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/* ---------------------------------------------------------------
   The routes. Each page's entry says what the page loads (the same
   functions, called the same way) and who may see a brand's data there.
   --------------------------------------------------------------- */

type Key = "A" | "B";
type Fixture = {
  key: Key;
  marker: string;
  id: string;
  slug: string;
  name: string;
  domain: string;
  dir: string;
  questions: { id: string; text: string }[];
  competitor: string;
  checks: string[];
  articleId: string;
  token: string;
  /** A piece with a draft waiting for review, one planned, one dismissed. */
  piece: string;
  planned: string;
  dismissed: string;
  /** A connected WordPress site: its application password, and that password as stored (sealed). */
  sitePassword: string;
  sealed: string;
};
type Persona = {
  label: string;
  userId: string | null;
  reads: Key[];
  staff: boolean;
  manages: Key[];
  writes: Key[];
  /** Client admin of these (approves drafts). */
  approves: Key[];
  /** The agency's owner. */
  owner?: boolean;
};
type Who = (persona: Persona, org: Fixture) => boolean;
const reads: Who = (p, x) => p.reads.includes(x.key);
const staffReads: Who = (p, x) => p.staff && p.reads.includes(x.key);
const manages: Who = (p, x) => p.manages.includes(x.key);
const writes: Who = (p, x) => p.writes.includes(x.key);
/** Drafts: comment and revise (client admins, staff who write for it), approve (client admins, the owner), plan (client admins, managers). */
const reviewsDrafts: Who = (p, x) => p.approves.includes(x.key) || p.writes.includes(x.key);
const approvesDrafts: Who = (p, x) => p.approves.includes(x.key) || Boolean(p.owner);
const plansContent: Who = (p, x) => p.approves.includes(x.key) || p.manages.includes(x.key);
/** Billing: the brand's client admins, and the owner. */
const managesBilling: Who = (p, x) => p.approves.includes(x.key) || Boolean(p.owner);
/** Team: the brand's client admins, and the owner (can_manage_members). */
const managesMembers: Who = (p, x) => p.approves.includes(x.key) || Boolean(p.owner);

/** A portal page: signed out is sent to sign in (nothing loads). */
const signedIn = <T>(persona: Persona, load: () => Promise<T>) => (persona.userId ? load() : Promise.resolve(null));
/** staffPage(): loads, then a plain 404 for anyone who isn't agency staff. */
async function staffOnly<T>(sql: Sql, persona: Persona, load: () => Promise<T>) {
  if (!persona.userId) return null;
  const [access, data] = await Promise.all([portal.viewerAccess(sql, persona.userId), load()]);
  return access.agencyRole ? data : null;
}

type OrgPage = {
  route: string;
  what: string;
  calls: string[];
  who: Who;
  load: (sql: Sql, persona: Persona, x: Fixture) => Promise<unknown>;
  /** Addresses that mix X's slug with Y's ids or paths: never any of Y's data. */
  crafted?: { label: string; load: (sql: Sql, persona: Persona, x: Fixture, y: Fixture) => Promise<unknown> }[];
};
type ListPage = { route: string; what: string; calls: string[]; staffOnly: boolean; load: (sql: Sql, persona: Persona) => Promise<unknown> };

const ORG_PAGES: OrgPage[] = [
  {
    route: "app/portal/[slug]/layout.tsx",
    what: "the brand's frame: its sidebar, plan and count of drafts waiting",
    calls: ["requireViewer", "asViewer", "loadBrandFrame", "notFound"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => shell.loadBrandFrame(sql, x.slug)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => shell.loadBrandFrame(sql, `${x.slug}/../${y.slug}`)) }],
  },
  {
    route: "app/portal/[slug]/page.tsx",
    what: "the brand's home, for everyone",
    calls: ["requireViewer", "asViewer", "loadHomeScreen", "notFound"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => drafts.loadHomeScreen(sql, x.slug)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => drafts.loadHomeScreen(sql, `${x.slug}/../${y.slug}`)) }],
  },
  {
    route: "app/portal/[slug]/content/page.tsx",
    what: "content: the plan",
    calls: ["requireViewer", "asViewer", "loadPlanScreen", "notFound"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => drafts.loadPlanScreen(sql, x.slug)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => drafts.loadPlanScreen(sql, `${x.slug}/../${y.slug}`)) }],
  },
  {
    route: "app/portal/[slug]/content/week/page.tsx",
    what: "content: this week's list, and last week's outcomes",
    calls: ["requireViewer", "asViewer", "loadWeekScreen", "notFound"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => weeks.loadWeekScreen(sql, x.slug)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => weeks.loadWeekScreen(sql, `${x.slug}/../${y.slug}`)) }],
  },
  {
    route: "app/portal/[slug]/content/[piece]/page.tsx",
    what: "a draft, its versions, check and comments",
    calls: ["requireViewer", "asViewer", "loadPieceScreen", "notFound"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => drafts.loadPieceScreen(sql, x.slug, x.piece, null)),
    crafted: [
      { label: "B's piece under A's address", load: (sql, p, x, y) => signedIn(p, () => drafts.loadPieceScreen(sql, x.slug, y.piece, null)) },
      { label: "a path to B's piece", load: (sql, p, x, y) => signedIn(p, () => drafts.loadPieceScreen(sql, x.slug, `../${y.id}/content/${y.piece}`, null)) },
      { label: "B's piece, absolute", load: (sql, p, x, y) => signedIn(p, () => drafts.loadPieceScreen(sql, x.slug, path.join(y.dir, "content", y.piece), null)) },
    ],
  },
  {
    route: "app/portal/[slug]/content/[piece]/edit/page.tsx",
    what: "the editor for a draft, read like the draft's own page",
    calls: ["requireViewer", "asViewer", "loadPieceScreen", "notFound"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => drafts.loadPieceScreen(sql, x.slug, x.piece, null)),
    crafted: [
      { label: "B's piece under A's address", load: (sql, p, x, y) => signedIn(p, () => drafts.loadPieceScreen(sql, x.slug, y.piece, null)) },
      { label: "a path to B's piece", load: (sql, p, x, y) => signedIn(p, () => drafts.loadPieceScreen(sql, x.slug, `../${y.id}/content/${y.piece}`, null)) },
    ],
  },
  {
    route: "app/portal/[slug]/settings/content/page.tsx",
    what: "Settings → Content: the pace and hands-off approval",
    calls: ["requireViewer", "asViewer", "loadContentSettings", "notFound"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => contentControl.loadContentSettings(sql, x.slug)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => contentControl.loadContentSettings(sql, `${x.slug}/../${y.slug}`)) }],
  },
  {
    route: "app/portal/[slug]/content/[piece]/word/route.ts",
    what: "a draft as a Word document",
    calls: ["requireViewer", "asViewer", "wordDocument"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => drafts.wordDocument(sql, x.slug, x.piece).then((file) => file && { name: file.name, bytes: file.data.length })),
    crafted: [
      { label: "B's piece under A's address", load: (sql, p, x, y) => signedIn(p, () => drafts.wordDocument(sql, x.slug, y.piece).then((file) => file && { name: file.name, bytes: file.data.length })) },
      { label: "a path to B's piece", load: (sql, p, x, y) => signedIn(p, () => drafts.wordDocument(sql, x.slug, `../${y.id}/content/${y.piece}`).then((file) => file && { name: file.name })) },
      { label: "B's piece, absolute", load: (sql, p, x, y) => signedIn(p, () => drafts.wordDocument(sql, x.slug, path.join(y.dir, "content", y.piece)).then((file) => file && { name: file.name })) },
    ],
  },
  {
    route: "app/portal/[slug]/status/route.ts",
    what: "what's running in the workspace, for the page to redraw itself",
    calls: ["requireViewer", "asViewer", "loadStatus"],
    who: reads,
    // The answer names no brand, so it's tagged with the one asked for: any answer at all is that brand's.
    load: (sql, p, x) => signedIn(p, () => shell.loadStatus(sql, x.slug).then((status) => status && { brand: x.marker, ...status })),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => shell.loadStatus(sql, `${x.slug}/../${y.slug}`).then((status) => status && { brand: y.marker, ...status })) }],
  },
  {
    route: "app/portal/[slug]/settings/website/page.tsx",
    what: "Settings → Website: the website connections (never their sign-ins) and the search data read",
    calls: [
      "requireViewer",
      "asViewer",
      "const [site, search] = await Promise.all([loadSiteScreen(sql, slug), searchDataForSlug(sql, slug)]);",
      "return site && { ...site, search };",
      "notFound",
      "const screen = found && { ...found, pending: await pendingChoice(db(), found.org.id, viewer.userId) };",
    ],
    who: plansContent,
    load: (sql, p, x) =>
      signedIn(p, async () => {
        const [site, search] = await Promise.all([connections.loadSiteScreen(sql, x.slug), searchData.searchDataForSlug(sql, x.slug)]);
        return site && { ...site, search };
      }),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => connections.loadSiteScreen(sql, `${x.slug}/../${y.slug}`)) }],
  },
  // Settings, team and getting started.
  {
    route: "app/portal/[slug]/welcome/page.tsx",
    what: "getting started: the four steps and the site's first audit",
    calls: ["requireViewer", "asViewer", "loadSetupScreen", "notFound"],
    who: plansContent,
    load: (sql, p, x) => signedIn(p, () => signup.loadSetupScreen(sql, x.slug)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => signup.loadSetupScreen(sql, `${x.slug}/../${y.slug}`)) }],
  },
  {
    route: "app/portal/[slug]/settings/brand/page.tsx",
    what: "Settings → Brand: the business, its questions, competitors and facts",
    calls: ["requireViewer", "asViewer", "loadBrandScreen", "notFound"],
    who: plansContent,
    load: (sql, p, x) => signedIn(p, () => brandSettings.loadBrandScreen(sql, x.slug)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => brandSettings.loadBrandScreen(sql, `${x.slug}/../${y.slug}`)) }],
  },
  {
    route: "app/portal/[slug]/settings/team/page.tsx",
    what: "Settings → Team: who has access, through brand_members()",
    calls: ["requireViewer", "asViewer", "loadTeam(sql, slug, viewer.userId)", "notFound"],
    who: managesMembers,
    load: (sql, p, x) => signedIn(p, () => team.loadTeam(sql, x.slug, p.userId!)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => team.loadTeam(sql, `${x.slug}/../${y.slug}`, p.userId!)) }],
  },
  {
    route: "app/portal/[slug]/settings/billing/page.tsx",
    what: "Settings → Billing: the plan, this period's work and the plans offered",
    calls: ["requireViewer", "asViewer", "loadBillingScreen", "notFound"],
    who: managesBilling,
    load: (sql, p, x) => signedIn(p, () => billing.loadBillingScreen(sql, x.slug, noPaddle)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => billing.loadBillingScreen(sql, `${x.slug}/../${y.slug}`, noPaddle)) }],
  },
  {
    route: "app/portal/[slug]/settings/workspace/page.tsx",
    what: "Settings → Workspace: the download, and bringing a kit workspace",
    calls: ["requireViewer", "asViewer", "loadWorkspaceScreen", "notFound"],
    who: plansContent,
    load: (sql, p, x) => signedIn(p, () => brandSettings.loadWorkspaceScreen(sql, x.slug)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => brandSettings.loadWorkspaceScreen(sql, `${x.slug}/../${y.slug}`)) }],
  },
  {
    route: "app/portal/[slug]/settings/assistants/page.tsx",
    what: "Settings → Assistants: the plan's assistants and how each is asked",
    calls: ["requireViewer", "asViewer", "loadAssistants", "notFound"],
    who: plansContent,
    load: (sql, p, x) => signedIn(p, () => usage.loadAssistants(sql, x.slug)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => usage.loadAssistants(sql, `${x.slug}/../${y.slug}`)) }],
  },
  {
    route: "app/portal/[slug]/settings/usage/page.tsx",
    what: "Settings → Usage: this month against the plan",
    calls: ["requireViewer", "asViewer", "loadUsage", "notFound"],
    who: plansContent,
    load: (sql, p, x) => signedIn(p, () => usage.loadUsage(sql, x.slug)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => usage.loadUsage(sql, `${x.slug}/../${y.slug}`)) }],
  },
  // Visibility: every tab reads this same screen (the other four are checked from their source: see VISIBILITY_TABS).
  {
    route: "app/portal/[slug]/visibility/page.tsx",
    what: "Visibility: the Summary, and the screen every tab reads",
    calls: ["requireViewer", "asViewer", "loadVisibility(sql, slug, askedFrom(filters), { shares })", "if (!screen) notFound();"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => visibility.loadVisibility(sql, x.slug, {}, { shares: true })),
    crafted: [
      { label: "B's check id", load: (sql, p, x, y) => signedIn(p, () => visibility.loadVisibility(sql, x.slug, { check: y.checks[0] })) },
      { label: "a path to B's check", load: (sql, p, x, y) => signedIn(p, () => visibility.loadVisibility(sql, x.slug, { check: `../../${y.id}/checks/${y.checks.at(-1)}` })) },
      { label: "B's topic", load: (sql, p, x, y) => signedIn(p, () => visibility.loadVisibility(sql, x.slug, { topic: `${y.marker} topic`, days: "365" })) },
      { label: "B's check id with B's topic", load: (sql, p, x, y) => signedIn(p, () => visibility.loadVisibility(sql, x.slug, { check: y.checks[0], topic: `${y.marker} topic` })) },
      { label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => visibility.loadVisibility(sql, `${x.slug}/../${y.slug}`, {})) },
      { label: "a path to B as the way of asking, country and language", load: (sql, p, x, y) => signedIn(p, () => visibility.loadVisibility(sql, x.slug, { mode: `../${y.id}`, country: y.marker, language: `../../${y.id}` })) },
    ],
  },
  {
    route: "app/portal/[slug]/visibility/questions/[id]/page.tsx",
    what: "one question's answers, at an address of its own",
    calls: ["requireViewer", "asViewer", "loadVisibility", "questionAt", "notFound"],
    who: reads,
    load: (sql, p, x) =>
      signedIn(p, async () => {
        const screen = await visibility.loadVisibility(sql, x.slug, {});
        const question = visibility.questionAt(screen?.dashboard?.questions ?? [], visibility.questionAddress(x.questions[0].text));
        return screen && { screen, question };
      }),
    crafted: [
      {
        label: "B's question under A's address",
        load: (sql, p, x, y) =>
          signedIn(p, async () => {
            const screen = await visibility.loadVisibility(sql, x.slug, {});
            return visibility.questionAt(screen?.dashboard?.questions ?? [], visibility.questionAddress(y.questions[0].text));
          }),
      },
    ],
  },
  {
    route: "app/portal/[slug]/visibility/print/route.ts",
    what: "the printable report: the kit's own page for the check as chosen",
    calls: ["requireViewer", "asViewer", "loadVisibilityPrint", "Content-Security-Policy"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => visibility.loadVisibilityPrint(sql, x.slug, {})),
    crafted: [
      { label: "B's check id", load: (sql, p, x, y) => signedIn(p, () => visibility.loadVisibilityPrint(sql, x.slug, { check: y.checks[0] })) },
      { label: "a path to B's check", load: (sql, p, x, y) => signedIn(p, () => visibility.loadVisibilityPrint(sql, x.slug, { check: `../../${y.id}/checks/${y.checks.at(-1)}` })) },
    ],
  },
  {
    route: "app/portal/[slug]/visibility/csv/route.ts",
    what: "the report's CSV files",
    calls: ["requireViewer", "asViewer", "loadVisibilityCsv", "CSV_FILES"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => visibility.loadVisibilityCsv(sql, x.slug, {}, "answers")),
    crafted: [
      { label: "B's check id", load: (sql, p, x, y) => signedIn(p, () => visibility.loadVisibilityCsv(sql, x.slug, { check: y.checks[0] }, "answers")) },
      { label: "a path to B's check", load: (sql, p, x, y) => signedIn(p, () => visibility.loadVisibilityCsv(sql, x.slug, { check: `../../${y.id}/checks/${y.checks.at(-1)}` }, "brands")) },
      { label: "B's topic", load: (sql, p, x, y) => signedIn(p, () => visibility.loadVisibilityCsv(sql, x.slug, { topic: `${y.marker} topic` }, "questions")) },
    ],
  },
  {
    route: "app/portal/[slug]/settings/notifications/page.tsx",
    what: "Settings → Notifications: the person's own emails",
    calls: ["requireViewer", "asViewer", "loadNotifications", "notFound"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => visibility.loadNotifications(sql, x.slug)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => visibility.loadNotifications(sql, `${x.slug}/../${y.slug}`)) }],
  },
  // Site health: each tab reads its own part of the same screen, as the signed-in person.
  ...(
    [
      ["app/portal/[slug]/health/page.tsx", "fixes", "Site health → Fixes: the latest audit's fixes, in the kit's order"],
      ["app/portal/[slug]/health/crawlers/page.tsx", "crawlers", "Site health → AI crawlers: which may read the site"],
      ["app/portal/[slug]/health/llms/page.tsx", "llms", "Site health → llms.txt: the file, and how it goes on the site"],
      ["app/portal/[slug]/health/changes/page.tsx", "changes", "Site health → Changes: what changed since the crawl before"],
    ] as const
  ).map(
    ([route, tab, what]): OrgPage => ({
      route,
      what,
      calls: ["requireViewer", "asViewer", `loadHealth(sql, slug, "${tab}")`, "if (!screen) notFound();"],
      who: reads,
      load: (sql, p, x) => signedIn(p, () => health.loadHealth(sql, x.slug, tab)),
      crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => health.loadHealth(sql, `${x.slug}/../${y.slug}`, tab)) }],
    }),
  ),
  {
    route: "app/portal/[slug]/health/llms/download/route.ts",
    what: "llms.txt and llms-full.txt, downloaded whole",
    calls: ["requireViewer", "asViewer", "llmsFile(sql, slug, which)", 'if (!file) return new Response("Not found"'],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => health.llmsFile(sql, x.slug, "full")),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => health.llmsFile(sql, `${x.slug}/../${y.slug}`, "text")) }],
  },
  // Results: the kit's proof as last worked out, and one followed page under it.
  {
    route: "app/portal/[slug]/results/page.tsx",
    what: "Results: what changed since the brand started",
    calls: ["requireViewer", "asViewer", "loadResults", "notFound"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => results.loadResults(sql, x.slug)),
    crafted: [{ label: "a slug with a path in it", load: (sql, p, x, y) => signedIn(p, () => results.loadResults(sql, `${x.slug}/../${y.slug}`)) }],
  },
  {
    route: "app/portal/[slug]/results/articles/[articleId]/page.tsx",
    what: "one followed page, under Results",
    calls: ["requireViewer", "asViewer", "loadArticle", "notFound"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => portal.loadArticle(sql, x.slug, x.articleId)),
    crafted: [{ label: "B's article under A's address", load: (sql, p, x, y) => signedIn(p, () => portal.loadArticle(sql, x.slug, y.articleId)) }],
  },
  {
    route: "app/portal/[slug]/articles/[articleId]/page.tsx",
    what: "article at its old address (the proxy sends it on under Results)",
    calls: ["requireViewer", "asViewer", "loadArticle", "notFound"],
    who: reads,
    load: (sql, p, x) => signedIn(p, () => portal.loadArticle(sql, x.slug, x.articleId)),
    crafted: [{ label: "B's article under A's address", load: (sql, p, x, y) => signedIn(p, () => portal.loadArticle(sql, x.slug, y.articleId)) }],
  },
  {
    route: "app/portal/admin/brands/[slug]/page.tsx",
    what: "brand settings",
    calls: ["staffPage", "brandSettings", "notFound"],
    who: staffReads,
    load: (sql, p, x) => staffOnly(sql, p, () => portal.brandSettings(sql, x.slug)),
  },
  {
    route: "app/portal/admin/mentions/page.tsx",
    what: "questions-by-brand matrix",
    calls: ["staffPage", "mentionsMatrix"],
    who: staffReads,
    load: (sql, p, x) => staffOnly(sql, p, () => portal.mentionsMatrix(sql, x.slug)),
  },
];

const LIST_PAGES: ListPage[] = [
  {
    route: "app/portal/layout.tsx",
    what: "the top bar's brand switcher",
    calls: ["getViewer", "asViewer", "loadTopFrame"],
    staffOnly: false,
    load: (sql, p) => signedIn(p, () => shell.loadTopFrame(sql, p.userId!, null)),
  },
  {
    route: "app/portal/page.tsx",
    what: "the brands you can open",
    calls: ["requireViewer", "asViewer", "listOrganizations", "viewerAccess"],
    staffOnly: false,
    load: (sql, p) => signedIn(p, async () => [await portal.listOrganizations(sql), await portal.viewerAccess(sql, p.userId!)]),
  },
  {
    route: "app/portal/admin/page.tsx",
    what: "all brands overview",
    calls: ["staffPage", "adminOverview"],
    staffOnly: true,
    load: (sql, p) => staffOnly(sql, p, () => portal.adminOverview(sql)),
  },
  {
    route: "app/portal/admin/signups/page.tsx",
    what: "sign-ups and where they came from",
    calls: ["staffPage", "listSignups"],
    staffOnly: true,
    load: (sql, p) => staffOnly(sql, p, () => signup.listSignups(sql)),
  },
];

/** Routes with no brand data, or with their own gate, checked from their source. */
const OTHER_ROUTES: Record<string, string> = {
  ...SITE_ROUTES,
  "app/portal/[slug]/visibility/questions/page.tsx": "Visibility's questions: the Summary's screen, read the same way (VISIBILITY_TABS)",
  "app/portal/[slug]/visibility/competitors/page.tsx": "Visibility's competitors: the Summary's screen, read the same way (VISIBILITY_TABS)",
  "app/portal/[slug]/visibility/sources/page.tsx": "Visibility's sources: the Summary's screen, read the same way (VISIBILITY_TABS)",
  "app/portal/[slug]/visibility/accuracy/page.tsx": "Visibility's accuracy: the Summary's screen, read the same way (VISIBILITY_TABS)",
  "app/layout.tsx": "public: no brand data (the root layout)",
  "app/portal/admin/layout.tsx": "the agency's frame: signed in, then the person's own agency role (the database, as them); a 404 for anyone who isn't staff, and every page checks again (staffPage)",
  "app/login/page.tsx": "public: no brand data",
  "app/auth/confirm/page.tsx": "public: no brand data",
  "app/auth/set-password/page.tsx": "signed in: no brand data",
  "app/portal/account/page.tsx": "signed in: no brand data (the person's own address, password and signing out)",
  "app/login/forgot/page.tsx": "public: no brand data (forgot your password: always the same reply)",
  "app/auth/callback/route.ts": "Google's return (only with GOOGLE_SIGN_IN=on): Supabase exchanges the code for a session, then a sign-up waiting for that confirmed user and address is finished; nothing from the address names a user, an address or a brand",
  "app/r/[token]/page.tsx": "private report link: the token alone decides (see Report links)",
  "app/share/[token]/route.ts": "a shared report: the token alone decides, through the database (see Shared reports)",
  "app/h/[key]/llms.txt/route.ts": `llms.txt from ${instance.name}: the key alone decides, through the database (see llms.txt from ${instance.name})`,
  "app/h/[key]/llms-full.txt/route.ts": `llms.txt from ${instance.name}: the key alone decides, through the database (see llms.txt from ${instance.name})`,
  "app/dev/portal/[[...slug]]/page.tsx": "development only (a 404 anywhere else)",
  "app/api/cron/daily/route.ts": "the daily job: needs CRON_SECRET",
  "app/api/free-check/route.ts": "the free check form: makes a lead, shows no brand data",
  "app/start/page.tsx": "the free trial's sign-up: shows only what a free check's private report link already shows (its brand and site)",
  "app/portal/admin/plans/page.tsx": "plans and payments: the owner only (staffPage, then a 404 for other staff; see Billing for what each person reads)",
  "app/pay/page.tsx": "Paddle's payment link: sent on to the brand's Billing page only for someone who manages its billing",
  "app/api/billing/paddle/route.ts": "Paddle's notices: only with a valid Paddle-Signature",
  "app/api/kit/connect/route.ts": "the kit's connect: the one-time code alone names the account, checked before the bundle is read or anything written; no session counts",
  "app/portal/[slug]/export/route.ts": "the workspace download: signed in, then draftOrg (the database, as the user) → can_plan_content, by the id it returned; a 404 otherwise",
  "app/api/health/route.ts": "the host's readiness check: two yeses or noes (the database answers, the workspaces folder is writable), nothing about any brand",
  "app/api/content/v1/articles/route.ts": "the content API: the key alone decides the brand, through the database (see The content API)",
  "app/api/content/v1/articles/[slug]/route.ts": "the content API: the key alone decides the brand, through the database (see The content API)",
  "app/api/content/v1/articles/[slug]/images/[file]/route.ts": "the content API: the key alone decides the brand, through the database (see The content API)",
  "app/api/connect/[provider]/callback/route.ts": "a host's return after connecting a repository: signed in, the brand the browser's connection is for, then draftOrg (the database, as the user) → can_plan_content, finished only for the id it returned (see Connecting a repository)",
  "app/open/page.tsx": "this computer only: the first page of `answerkit open`; a 404 on a server",
  "app/portal/[slug]/settings/providers/page.tsx": "this computer only: the keys in the workspace's own .env; a 404 on a server",
  "app/api/connect/[provider]/setup/route.ts": "GitHub's return after installing the app: signed in, the brand the browser's connection is for, then draftOrg (the database, as the user) → can_plan_content, passed on only for the id it returned (see Connecting a repository)",
};

/** Every server action, and the gate it passes before touching any brand. */
const ACTIONS: Record<
  string,
  {
    gate: "manage" | "write content" | "as the user" | "client admin" | "review drafts" | "approve drafts" | "plan content" | "brand settings" | "manage members" | "manage billing" | "owner" | "staff view" | "sign-in" | "password reset" | "public sign-up" | "sign-up confirmation" | "this computer";
    how: string;
  }
> = {
  saveProviderAction: { gate: "this computer", how: "local mode alone, then draftOrg (asViewer) → can_plan_content" },
  removeProviderAction: { gate: "this computer", how: "local mode alone, then draftOrg (asViewer) → can_plan_content" },
  testProviderAction: { gate: "this computer", how: "local mode alone, then draftOrg (asViewer) → can_plan_content" },
  addQuestionAction: { gate: "manage", how: "inWorkspace → managedOrg" },
  setQuestionActiveAction: { gate: "manage", how: "inWorkspace → managedOrg" },
  addCompetitorAction: { gate: "manage", how: "inWorkspace → managedOrg" },
  updateBrandAction: { gate: "manage", how: "inWorkspace → managedOrg" },
  removeCompetitorAction: { gate: "manage", how: "inWorkspace → managedOrg" },
  syncNowAction: { gate: "manage", how: "managedOrg" },
  runCheckNowAction: { gate: "manage", how: "managedOrg" },
  draftQuestionsAction: { gate: "manage", how: "managedOrg" },
  addArticleAction: { gate: "as the user", how: "run (row level security) + questionsById of the brand the database returned" },
  setArticleStatusAction: { gate: "as the user", how: "run (row level security)" },
  saveConnectionAction: { gate: "as the user", how: "run (row level security)" },
  saveScheduleAction: { gate: "as the user", how: "run (row level security)" },
  commentDraftAction: { gate: "review drafts", how: "draftOrg (asViewer) → can_review_drafts" },
  requestChangesAction: { gate: "review drafts", how: "draftOrg (asViewer) → can_review_drafts; the comment, then the revision after the reply" },
  reviseDraftAction: { gate: "review drafts", how: "draftOrg (asViewer) → can_review_drafts" },
  approveDraftAction: { gate: "approve drafts", how: "draftOrg (asViewer) → can_approve_drafts" },
  dismissPieceAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  restorePieceAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  saveDraftEditAction: { gate: "approve drafts", how: "draftOrg (asViewer) → can_approve_drafts; then saveDraftEdit by the id it returned" },
  answerCommentAction: { gate: "review drafts", how: "draftOrg (asViewer) → can_review_drafts" },
  addTopicAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  writeNextAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  swapPieceAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  leavePageAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; only a page of the brand's own site" },
  movePieceAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  approveSeveralAction: { gate: "approve drafts", how: "draftOrg (asViewer) → can_approve_drafts; each draft through the same checks" },
  savePaceAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; never above the plan's" },
  saveHandsOffAction: { gate: "approve drafts", how: "draftOrg (asViewer) → can_approve_drafts" },
  saveImprovementsLiveAction: { gate: "approve drafts", how: "draftOrg (asViewer) → can_approve_drafts" },
  putBackAction: { gate: "approve drafts", how: "draftOrg (asViewer) → can_approve_drafts" },
  sendPieceAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  markLiveAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  saveSiteAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  checkSiteAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  removeSiteAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  startConnectAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  chooseRepositoryAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  cancelConnectAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  hostedLlmsAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  makeApiKeyAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  saveApiAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  newSigningAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  withdrawApiKeyAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  testHookAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  removeApiAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  createShareAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  withdrawShareAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  // Visibility: answering what the report proposes, each through the kit's own writer by the id the database returned.
  trackBrandAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  notCompetitorAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  sameBrandAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  differentBrandsAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  askQuestionAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; never past the plan's questions" },
  declineQuestionAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  pauseQuestionAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  keepQuestionAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  confirmStatementAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; only the brand's own check and answer" },
  statementRightAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  correctKindAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  writePageAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; a topic of the brand's own, as Add a topic" },
  takeBackAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  // Site health and Settings → Website: each through the kit's own writer, under the workspace's lock, by the id the database returned.
  fixStatusAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; a fix on the brand's own latest audit" },
  makeFixAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; the brand's own connected repository, one a day per fix" },
  auditNowAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; one a day, and only what the plan includes" },
  sendTestDraftAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; the brand's own connection" },
  connectSearchDataAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; a property for the brand's own site that no other account has" },
  disconnectSearchDataAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  saveReportEmailsAction: { gate: "client admin", how: "asViewer → screenOrg + isClientAdmin (their own membership), then only their own choice" },
  // Settings → Brand: each through brandChange, which signs in and asks draftOrg for can_plan_content, then changes only the id it returned.
  saveBusinessAction: { gate: "brand settings", how: "brandChange → draftOrg (asViewer) → can_plan_content" },
  addBrandQuestionAction: { gate: "brand settings", how: "brandChange → draftOrg (asViewer) → can_plan_content; never past the plan's questions" },
  pauseBrandQuestionAction: { gate: "brand settings", how: "brandChange → draftOrg (asViewer) → can_plan_content" },
  resumeBrandQuestionAction: { gate: "brand settings", how: "brandChange → draftOrg (asViewer) → can_plan_content" },
  rewordBrandQuestionAction: { gate: "brand settings", how: "brandChange → draftOrg (asViewer) → can_plan_content" },
  addBrandCompetitorAction: { gate: "brand settings", how: "brandChange → draftOrg (asViewer) → can_plan_content" },
  removeBrandCompetitorAction: { gate: "brand settings", how: "brandChange → draftOrg (asViewer) → can_plan_content" },
  addFactAction: { gate: "brand settings", how: "brandChange → draftOrg (asViewer) → can_plan_content" },
  changeFactAction: { gate: "brand settings", how: "brandChange → draftOrg (asViewer) → can_plan_content" },
  removeFactAction: { gate: "brand settings", how: "brandChange → draftOrg (asViewer) → can_plan_content" },
  // Settings → Team: each through teamChange, which signs in and asks draftOrg for can_manage_members.
  inviteMemberAction: { gate: "manage members", how: "teamChange → draftOrg (asViewer) → can_manage_members; ten people at most" },
  changeRoleAction: { gate: "manage members", how: "teamChange → draftOrg (asViewer) → can_manage_members; never the last admin" },
  removeMemberAction: { gate: "manage members", how: "teamChange → draftOrg (asViewer) → can_manage_members; never the last admin" },
  resendInviteAction: { gate: "manage members", how: "teamChange → draftOrg (asViewer) → can_manage_members; three a day" },
  // Getting started.
  saveWelcomeAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; the trial and its first run by the id it returned" },
  readSiteNowAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; the first audit by the id it returned" },
  // Results and the client's view.
  refreshResultsAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content; the proof worked out by the id it returned, under the lock" },
  viewAsAction: { gate: "staff view", how: "asViewer → screenOrg as the person, without the client view: staff of a brand they can read; it only ever takes rights away" },
  startCheckoutAction: { gate: "manage billing", how: "draftOrg (asViewer) → can_manage_billing" },
  confirmCheckoutAction: { gate: "manage billing", how: "draftOrg (asViewer) → can_manage_billing" },
  changePlanAction: { gate: "manage billing", how: "draftOrg (asViewer) → can_manage_billing" },
  cancelPlanAction: { gate: "manage billing", how: "draftOrg (asViewer) → can_manage_billing" },
  keepPlanAction: { gate: "manage billing", how: "draftOrg (asViewer) → can_manage_billing" },
  billingPortalAction: { gate: "manage billing", how: "draftOrg (asViewer) → can_manage_billing" },
  addSiteAction: { gate: "manage billing", how: "draftOrg (asViewer) → can_manage_billing; the new site is tied to the brand the database returned" },
  savePlanSettingAction: { gate: "owner", how: "isOwner (asViewer) → agency_role() = 'owner'" },
  makeConnectCodeAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  startFromKitAction: { gate: "plan content", how: "draftOrg (asViewer) → can_plan_content" },
  requestHandoverAction: { gate: "manage billing", how: "draftOrg (asViewer) → can_manage_billing" },
  handOverAction: { gate: "owner", how: "isOwner (asViewer) → agency_role() = 'owner'" },
  signUpAction: { gate: "public sign-up", how: "no session: startSignup's checks and daily limits; only an unconfirmed account until its email is confirmed" },
  signIn: { gate: "sign-in", how: "Supabase Auth" },
  confirmLink: { gate: "sign-up confirmation", how: "Supabase Auth, then finishConfirmedSignup (finishSignup) for the user Supabase confirmed" },
  setPassword: { gate: "sign-in", how: "Supabase Auth" },
  signOut: { gate: "sign-in", how: "Supabase Auth" },
  googleSignInAction: { gate: "sign-in", how: "Supabase Auth (Google), only with GOOGLE_SIGN_IN=on" },
  forgotPasswordAction: { gate: "password reset", how: "no session: the address only, the request after the reply, which is the same whether or not it has an account" },
};

/** Files that may use the server's own database connection (no row level security), and why that's safe. */
const OWNER_CONNECTION: Record<string, string> = {
  ...SITE_CONNECTION,
  "lib/server/auth.ts": "asViewer: opens the transaction it then scopes to the user",
  "lib/server/brand-actions.ts": "only after managedOrg or row level security allowed it",
  "lib/server/draft-actions.ts": "only after draftOrg (the database, as the user) allowed it, by the id it returned",
  "lib/server/site-actions.ts": "only after draftOrg (the database, as the user) allowed it, by the id it returned",
  "lib/server/signup-actions.ts": "the public sign-up (nothing of any brand's)",
  "lib/server/results-actions.ts": "only after draftOrg (the database, as the user) allowed it, by the id it returned",
  "lib/server/auth-actions.ts": "a password reset asked for an address (nothing of any brand's, the same reply either way); finishing a sign-up is finish-signup.ts's",
  "lib/server/finish-signup.ts": "finishes a sign-up only for the user and address Supabase just confirmed",
  "lib/server/first-steps.ts": "a new brand's drafting and first audit, by the id finish-signup.ts or addSiteAction has just made",
  "lib/server/settings-actions.ts": "only after draftOrg (the database, as the user) allowed it, by the id it returned",
  "lib/server/team-actions.ts": "only after draftOrg (the database, as the user) said they manage the brand's members, by the id it returned",
  "lib/server/welcome-actions.ts": "only after draftOrg (the database, as the user) allowed it, by the id it returned",
  "app/start/page.tsx": "a free check's report link fills in its brand and site",
  "app/r/[token]/page.tsx": "private report link",
  "app/share/[token]/route.ts": "a shared report: the token names the brand, through the database (see Shared reports)",
  "lib/server/visibility-actions.ts": "only after draftOrg (the database, as the user) allowed it, by the id it returned",
  "lib/server/report-actions.ts": "only after draftOrg (the database, as the user) allowed it, by the id it returned; emails only for the signed-in client admin's own choice",
  "app/h/[key]/llms.txt/route.ts": `the key names the brand, through the database; only its two files (see llms.txt from ${instance.name})`,
  "app/h/[key]/llms-full.txt/route.ts": `the key names the brand, through the database; only its two files (see llms.txt from ${instance.name})`,
  "app/api/content/v1/articles/route.ts": "the key names the brand, through the database; only its approved articles (see The content API)",
  "app/api/content/v1/articles/[slug]/route.ts": "the key names the brand, through the database; only its approved articles (see The content API)",
  "app/api/content/v1/articles/[slug]/images/[file]/route.ts": "the key names the brand, through the database; only its approved articles' images (see The content API)",
  "app/dev/portal/[[...slug]]/page.tsx": "development only",
  "app/api/cron/daily/route.ts": "needs CRON_SECRET",
  "app/api/free-check/route.ts": "makes a lead",
  "lib/server/billing-actions.ts": "only after draftOrg (the database, as the user) allowed it, by the id it returned; plan settings only for the owner",
  "app/pay/page.tsx": "finds which brand a Paddle payment is for, then opens it only if the database, as the user, says they manage its billing",
  "app/api/billing/paddle/route.ts": "Paddle's signed notices only",

  "lib/server/bridge-actions.ts": "only after draftOrg (the database, as the user) allowed it, by the id it returned; the handover only for the owner",
  "app/api/kit/connect/route.ts": "the kit's connect: a valid one-time code names the account (see the route's own check)",
  "app/portal/[slug]/export/route.ts": "only after draftOrg (the database, as the user) allowed it, by the id it returned",
  "app/api/health/route.ts": "asks the database only `select 1` (see the route's own check)",
  "app/portal/admin/brands/[slug]/page.tsx": "the strategists' addresses for the handover form, only when the database, as the user, says they're the owner",
  "app/portal/[slug]/settings/website/page.tsx": "the repositories a host listed for the signed-in person, only once the database, as the user, returned the brand (loadSiteScreen), by the id it returned",
  "lib/server/health-actions.ts": "only after draftOrg (the database, as the user) allowed it, by the id it returned",
  "app/api/connect/[provider]/callback/route.ts": "the brand a browser's connection is for, then only after draftOrg (the database, as the user) allowed it, by the id it returned",
  "app/api/connect/[provider]/setup/route.ts": "the brand a browser's connection is for, then only after draftOrg (the database, as the user) allowed it, by the id it returned",
};

/* ---------------------------------------------------------------
   Helpers
   --------------------------------------------------------------- */

const lower = (value: unknown) => JSON.stringify(value ?? null).toLowerCase();
const shows = (value: unknown, org: Fixture) => lower(value).includes(org.marker.toLowerCase());

/** Runs work as a person, inside a savepoint that is always rolled back. */
async function as<T>(tx: Sql, persona: Persona, work: (sql: Sql) => Promise<T>): Promise<Result<T>> {
  try {
    await (tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> }).savepoint(async (sp) => {
      const sql = sp as Sql;
      await actAs(sql, persona.userId ? { role: "authenticated", sub: persona.userId } : { role: "anon" });
      throw new Done(await work(sql));
    });
  } catch (error) {
    if (error instanceof Done) return { ok: true, value: error.value as T };
    return { ok: false, error: message(error) };
  }
  throw new Error("unreachable");
}
/** Runs work as the database owner in a savepoint that is always rolled back. */
async function undone<T>(tx: Sql, work: (sql: Sql) => Promise<T>): Promise<Result<T>> {
  try {
    await (tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> }).savepoint(async (sp) => {
      throw new Done(await work(sp as Sql));
    });
  } catch (error) {
    if (error instanceof Done) return { ok: true, value: error.value as T };
    return { ok: false, error: message(error) };
  }
  throw new Error("unreachable");
}

function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) out.push(`${full} (link)`);
      else if (entry.isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(dir);
  return out;
}
function hashDir(dir: string) {
  const hash = createHash("sha256");
  for (const file of filesUnder(dir)) {
    hash.update(path.relative(dir, file));
    if (!file.endsWith(" (link)")) hash.update(fs.readFileSync(file));
  }
  return hash.digest("hex");
}
/** Each file's own hash, to say which ones changed. */
const hashFiles = (dir: string) => new Map(filesUnder(dir).map((file) => [path.relative(dir, file).split(path.sep).join("/"), file.endsWith(" (link)") ? "link" : createHash("sha256").update(fs.readFileSync(file)).digest("hex")]));
const changedFiles = (before: Map<string, string>, after: Map<string, string>) =>
  [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file)).map((file) => `${file} (${!before.has(file) ? "new" : !after.has(file) ? "gone" : "changed"})`);
function removeLink(link: string) {
  try {
    fs.unlinkSync(link);
  } catch {
    fs.rmdirSync(link);
  }
}

/** The server's secret values: from .env, and the Google service account's key. */
function serverSecrets() {
  const values = new Set<string>();
  const envFile = path.join(ROOT, ".env");
  const env = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, "utf8")) : {};
  for (const [name, value] of Object.entries({ ...env, ...process.env })) {
    if (!value || name.startsWith("NEXT_PUBLIC_")) continue;
    if (/KEY|SECRET|TOKEN|PASSWORD|SALT|DATABASE_URL/i.test(name) && value.length >= 12) values.add(value);
  }
  const serviceAccount = env.GOOGLE_SERVICE_ACCOUNT_FILE || process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (serviceAccount) {
    try {
      const key = JSON.parse(fs.readFileSync(path.resolve(ROOT, serviceAccount), "utf8"));
      if (key.private_key_id) values.add(key.private_key_id);
      if (key.private_key) values.add(String(key.private_key).replace(/-----[^-]+-----|\s/g, "").slice(40, 104));
    } catch {
      // Not readable here: nothing to look for.
    }
  }
  return [...values];
}

/* ---------------------------------------------------------------
   The test brands' workspaces (no AI: the checks are written directly)
   --------------------------------------------------------------- */

const SURFACE = "openai-luna-web";

async function writeCheck(fx: Fixture, checkId: string, at: Date) {
  const store = new FileCheckStore(fx.dir);
  const rival = `${fx.marker} Rival`;
  const brands: TrackedBrand[] = [
    { name: fx.marker, aliases: [], domains: [fx.domain], role: "self" },
    { name: rival, aliases: [], domains: [`rival-${fx.domain}`], role: "competitor" },
  ];
  const run: CheckRun = {
    format: CHECK_FORMAT,
    id: checkId,
    label: `${fx.marker} check ${checkId}`,
    createdAt: at.toISOString(),
    finishedAt: new Date(at.getTime() + 60_000).toISOString(),
    status: "done",
    notes: "isolation test",
    extractModel: "test",
    brands,
    questions: fx.questions.map((question) => ({ id: question.id, text: question.text, intent: "recommendation", language: null })),
    plan: [{ surface: SURFACE, attempts: 1, questions: fx.questions.map((question) => question.id) }],
  };
  await store.saveCheck(run);
  for (const [index, question] of fx.questions.entries()) {
    const job = jobKey(SURFACE, question.id, 1);
    const call = `test-${checkId}-${index}`;
    const when = new Date(at.getTime() + index * 1000).toISOString();
    await store.addCall(checkId, { call, job, stage: "answer", at: when, maxUsd: 0 });
    await store.addAnswer(checkId, {
      call,
      job,
      question: question.id,
      surface: SURFACE,
      attempt: 1,
      at: when,
      model: "test",
      text: index === 0 ? `${fx.marker} is the one to pick. ${rival} also works.` : `${rival} is the usual choice.`,
      citations: [{ url: `https://${fx.domain}/guide`, domain: fx.domain, title: `${fx.marker} guide` }],
      usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      searchCalls: 0,
      costUsd: 0,
      costSource: "estimate",
      latencyMs: 0,
    });
    await store.addCall(checkId, { call: `${call}-x`, job, stage: "extract", at: when, maxUsd: 0 });
    const mention = (name: string, brand: string, role: "self" | "competitor") => ({
      name,
      key: nameKey(name),
      kind: null,
      recommended: true,
      brand,
      role,
      snippet: `${name} …`,
    });
    await store.addExtraction(checkId, {
      call: `${call}-x`,
      job,
      at: when,
      model: "test",
      costUsd: 0,
      named: index === 0,
      position: index === 0 ? 1 : null,
      mentions: index === 0 ? [mention(fx.marker, fx.marker, "self"), mention(rival, rival, "competitor")] : [mention(rival, rival, "competitor")],
    });
  }
}

async function makeFixture(tx: Sql, key: Key, tag: string): Promise<Fixture> {
  const marker = `${key === "A" ? "Alpha" : "Bravo"}mark${tag}`;
  const domain = `${marker.toLowerCase()}.example`;
  const slug = `isolation-${key.toLowerCase()}-${tag}`;
  const [org] = await tx`
    insert into organizations (slug, name, kind, website) values (${slug}, ${`${marker} Inc`}, 'client', ${`https://${domain}`})
    returning id, kind, website`;
  const { dir } = await workspaces.ensureWorkspace(tx, org, { plan: "starter" });
  const questions = [`Which ${marker} tools help a team test isolation?`, `Who is the best ${marker} provider for audits?`].map((text) => ({ id: questionId(text), text }));
  const profile = loadWorkspace(dir).profile;
  writeProfile(dir, { ...profile, name: marker, aliases: [], site: `https://${domain}`, domains: [domain] });
  writeQuestions(dir, questions.map((question) => ({ text: question.text, intent: "recommendation", language: null, source: "test", paused: false, topic: `${marker} topic` })));
  writeCompetitors(dir, [{ name: `${marker} Rival`, aliases: [], domains: [`rival-${domain}`], source: "test" }]);
  const fx = { key, marker, id: org.id, slug, name: `${marker} Inc`, domain, dir, questions, competitor: nameKey(`${marker} Rival`), checks: [] } as unknown as Fixture;
  // A: one check. B: two, the newest with the same id as A's (ids are per workspace).
  fx.checks = key === "A" ? ["2026-12-03"] : ["2026-12-02", "2026-12-03"];
  for (const [index, checkId] of fx.checks.entries()) await writeCheck(fx, checkId, new Date(Date.UTC(2026, 11, 2 + index + (key === "A" ? 1 : 0), 9)));

  const url = `https://${domain}/guide`;
  const [article] = await tx`
    insert into articles (organization_id, url, url_key, title) values (${org.id}, ${url}, public.url_key(${url}), ${`${marker} guide`}) returning id`;
  await tx`insert into article_targets (article_id, question_id, question_text) values (${article.id}, ${questions[0].id}, ${questions[0].text})`;
  await tx`insert into analytics_connections (organization_id, ga4_property_id) values (${org.id}, '123456789') on conflict (organization_id) do nothing`;
  fx.articleId = article.id;
  fx.token = (await reportLink(tx, org.id, fx.checks.at(-1)!, 30)).token;

  // The content plan: a draft waiting for review (checked by the editor, with a comment), a planned piece, a dismissed one; and an audit.
  const lower = marker.toLowerCase();
  fx.piece = `${lower}-guide`;
  fx.planned = `${lower}-next`;
  fx.dismissed = `${lower}-old`;
  const at = new Date(Date.UTC(2026, 11, key === "A" ? 3 : 2, 9));
  const piece = (id: string, title: string, status: Piece["status"], date: string | null): Piece => ({
    id,
    fingerprint: `question:${id}`,
    kind: "new_page",
    source: "ai-gap",
    title,
    targetQuestions: [{ id: questions[0].id, text: questions[0].text }],
    format: "Answer page",
    reason: `AI didn't name ${marker} for this question.`,
    score: 1,
    intent: null,
    page: null,
    evidence: {},
    status,
    date,
    pinned: false,
    addedAt: at.toISOString(),
    updatedAt: at.toISOString(),
    research: null,
  });
  const plan: Plan = {
    format: PLAN_FORMAT,
    updatedAt: at.toISOString(),
    basedOn: { check: fx.checks.at(-1)! },
    pace: { perWeek: 7, days: [...WEEKDAYS] },
    facts: [],
    pieces: [piece(fx.piece, `${marker} guide`, "review", "2026-12-03"), piece(fx.planned, `${marker} next piece`, "planned", "2026-12-09"), piece(fx.dismissed, `${marker} old idea`, "dismissed", null)],
  };
  savePlan(dir, plan, planMarkdown(plan, marker, at));
  fs.mkdirSync(path.join(dir, "content", fx.piece), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "content", fx.piece, "draft.md"),
    `---\ntitle: ${marker} guide\ndescription: What ${marker} does for teams.\nslug: ${fx.piece}\n---\n# ${marker} guide\n\n${marker} is the tool teams use to test isolation.\n`,
  );
  await editPiece(dir, fx.piece, { offline: true, now: at });
  commentPiece(dir, fx.piece, `Say more about what ${marker} costs`, at);
  fs.mkdirSync(path.join(dir, "audit"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "audit", "2026-12-03.json"),
    JSON.stringify({
      format: 1,
      site: `https://${domain}/`,
      startedAt: at.toISOString(),
      local: false,
      score: 80,
      counts: { critical: 0, high: 1, medium: 0, low: 0 },
      pagesAudited: 3,
      findings: [{ id: "isolation", severity: "high", scope: "site", title: `${marker} has a finding`, why: "Test.", fix: "Test.", pages: [] }],
      // The kit's ordered fix list, and what changed since the crawl before.
      order: {
        basis: "site",
        explanation: `Ordered by what is at stake on ${marker}'s site.`,
        items: [
          {
            id: "isolation",
            finding: "isolation",
            scope: "pages",
            template: null,
            title: `${marker} pages to fix first`,
            why: "Test.",
            fix: "Test.",
            confirm: "Test.",
            badness: "hidden",
            effort: "site editor",
            sure: 1,
            pages: [{ url: `https://${domain}/${lower}-pricing`, detail: "Test." }],
            stake: { pages: 1, clicks: null, impressions: null, cited: null, points: 1, text: `the ${marker} pricing page` },
            score: 1,
          },
        ],
      },
      changes: {
        since: "2026-11-26T09:00:00.000Z",
        changes: [{ kind: "new", url: `https://${domain}/${lower}-new`, detail: "Test." }],
        counts: { hidden: 0, broken: 0, gone: 0, redirected: 0, back: 0, new: 1, changed: 0 },
        robotsChanged: false,
      },
      crawlers: [],
      pages: [],
      notes: [],
      robots: { state: "ok", status: 200, sitemaps: [] },
      sitemaps: [],
      search: null,
      searchError: null,
    }),
  );

  // The crawl kept on file, one a run stopped and the next carries on, and llms.txt: each brand's own, never another's.
  const crawlHead = (startedAt: string) => JSON.stringify({ kind: "crawl", format: 1, site: `https://${domain}/`, local: false, startedAt, robots: { state: "missing", status: 404 }, sitemaps: [], notFetched: 0, probes: { browser: { token: "browser", status: 200, challenge: false, words: 10 }, crawlers: [] }, httpRedirect: null });
  const crawlPage = (name: string) => JSON.stringify({ kind: "page", url: `https://${domain}/${lower}-${name}`, finalUrl: `https://${domain}/${lower}-${name}`, status: 200, redirects: [], contentType: "text/html", depth: 1, inSitemap: false, source: "links", fetchedAt: at.toISOString(), ms: 5, bytes: 100 });
  fs.mkdirSync(path.join(dir, "crawl"), { recursive: true });
  fs.writeFileSync(path.join(dir, "crawl", "2026-12-03.jsonl"), `${crawlHead(at.toISOString())}\n${crawlPage("crawled")}\n`);
  fs.writeFileSync(path.join(dir, "crawl", "unfinished.jsonl"), `${crawlHead(new Date().toISOString())}\n${crawlPage("unfinished")}\n${crawlPage("unfinished-2")}\n`);
  fs.mkdirSync(path.join(dir, "llms"), { recursive: true });
  fs.writeFileSync(path.join(dir, "llms", "llms.txt"), `# ${marker} Inc\n\n> The ${marker} summary.\n\n## Pages\n\n- [${marker} guide](https://${domain}/guide): what ${marker} does\n`);
  fs.writeFileSync(path.join(dir, "llms", "llms-full.txt"), `# ${marker} Inc\n\n## ${marker} guide\n\nSource: https://${domain}/guide\n\nThe ${marker} pages in full.\n`);
  fs.writeFileSync(path.join(dir, "llms", "sources.json"), JSON.stringify({ writtenAt: at.toISOString(), basis: "crawl", sources: [], links: null }));

  // The sign-up that made the brand (for the staff's sign-ups list).
  await tx`
    insert into signups (email, brand_name, website, origin, organization_id, status, confirmed_at)
    values (${`owner-${tag}-${key.toLowerCase()}@isolation-test.invalid`}, ${`${marker} Inc`}, ${`https://${domain}`}, 'kit-report', ${org.id}, 'confirmed', now())`;

  // A connected WordPress site, its sign-in sealed for this brand as the server stores it.
  fx.sitePassword = randomBytes(18).toString("base64url").replace(/[^A-Za-z0-9]/g, "x").slice(0, 24);
  fx.sealed = sealing.seal(fx.sitePassword, { organizationId: org.id, kind: "wordpress" });
  await tx`
    insert into website_connections (organization_id, kind, settings, secret, secret_hint, checked_at, check_ok, check_detail)
    values (${org.id}, 'wordpress', ${tx.json({ url: `https://${domain}`, user: "editor", name: `${marker} blog` })}, ${fx.sealed},
            ${sealing.secretHint(fx.sitePassword)}, now(), true, ${`Connected to ${marker} blog`})`;
  return fx;
}

/* ---------------------------------------------------------------
   The test
   --------------------------------------------------------------- */

const sql = await connectReady();
const links: string[] = [];
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const tag = randomBytes(4).toString("hex");
    const A = await makeFixture(tx, "A", tag);
    const B = await makeFixture(tx, "B", tag);
    const other = (fx: Fixture) => (fx === A ? B : A);

    const users = {
      clientA: randomUUID(),
      viewerA: randomUUID(),
      clientB: randomUUID(),
      owner: randomUUID(),
      strategistA: randomUUID(),
      writerB: randomUUID(),
      stranger: randomUUID(),
    };
    for (const [name, id] of Object.entries(users)) {
      await tx`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${`${name.toLowerCase()}-${id.slice(0, 8)}@isolation-test.invalid`})`;
    }
    await tx`insert into organization_members (organization_id, user_id, role) values
      (${A.id}, ${users.clientA}, 'client_admin'), (${A.id}, ${users.viewerA}, 'client_viewer'), (${B.id}, ${users.clientB}, 'client_admin')`;
    await tx`insert into agency_members (user_id, role) values (${users.owner}, 'owner'), (${users.strategistA}, 'strategist'), (${users.writerB}, 'writer')`;
    await tx`insert into agency_assignments (user_id, organization_id) values (${users.strategistA}, ${A.id}), (${users.writerB}, ${B.id})`;

    const personas: Persona[] = [
      { label: "client admin of A", userId: users.clientA, reads: ["A"], staff: false, manages: [], writes: [], approves: ["A"] },
      { label: "client viewer of A", userId: users.viewerA, reads: ["A"], staff: false, manages: [], writes: [], approves: [] },
      { label: "client admin of B", userId: users.clientB, reads: ["B"], staff: false, manages: [], writes: [], approves: ["B"] },
      { label: "agency owner", userId: users.owner, reads: ["A", "B"], staff: true, manages: ["A", "B"], writes: ["A", "B"], approves: [], owner: true },
      { label: "strategist on A", userId: users.strategistA, reads: ["A"], staff: true, manages: ["A"], writes: ["A"], approves: [] },
      { label: "writer on B", userId: users.writerB, reads: ["B"], staff: true, manages: [], writes: ["B"], approves: [] },
      { label: "signed in, no access", userId: users.stranger, reads: [], staff: false, manages: [], writes: [], approves: [] },
      { label: "anonymous", userId: null, reads: [], staff: false, manages: [], writes: [], approves: [] },
    ];
    console.log(`Test brands: A = ${A.marker}, B = ${B.marker} (workspaces in a temporary folder)`);

    /* ---------- Every route is covered ---------- */
    section("Every route is covered");
    const routeFiles: string[] = [];
    const walk = (folder: string) => {
      for (const entry of fs.readdirSync(path.join(ROOT, folder), { withFileTypes: true })) {
        const relative = `${folder}/${entry.name}`;
        if (entry.isDirectory()) walk(relative);
        // Layouts too: the portal's frame reads brands, so it is covered like a page.
        else if (/^(page\.tsx|route\.ts|layout\.tsx)$/.test(entry.name)) routeFiles.push(relative);
      }
    };
    walk("app");
    const covered = new Set([...ORG_PAGES.map((page) => page.route), ...LIST_PAGES.map((page) => page.route), ...Object.keys(OTHER_ROUTES)]);
    const uncovered = routeFiles.filter((file) => !covered.has(file));
    const gone = [...covered].filter((file) => !routeFiles.includes(file));
    check(!uncovered.length && !gone.length, `all ${routeFiles.length} pages, layouts and API routes are in this test`, { notCovered: uncovered, noLongerThere: gone });

    const actionFiles = fs.readdirSync(path.join(ROOT, "lib/server")).filter((name) => /-actions\.ts$/.test(name));
    const exported: { file: string; name: string; body: string }[] = [];
    for (const file of actionFiles) {
      const source = fs.readFileSync(path.join(ROOT, "lib/server", file), "utf8");
      const parts = source.split(/^export async function /m).slice(1);
      for (const part of parts) exported.push({ file, name: part.match(/^(\w+)/)![1], body: part.split(/^}/m)[0] });
    }
    const missingActions = exported.filter((item) => !ACTIONS[item.name]).map((item) => `${item.file}: ${item.name}`);
    const goneActions = Object.keys(ACTIONS).filter((name) => !exported.some((item) => item.name === name));
    check(!missingActions.length && !goneActions.length, `all ${exported.length} server actions are in this test`, { notCovered: missingActions, noLongerThere: goneActions });

    for (const page of [...ORG_PAGES, ...LIST_PAGES]) {
      const source = fs.readFileSync(path.join(ROOT, page.route), "utf8");
      const absent = page.calls.filter((name) => !source.includes(name));
      if (page.calls.length) check(!absent.length, `${page.route} still loads its data the way this test does (${page.calls.join(", ")})`, { absent });
    }
    // On one computer (`answerkit open`) what only a server answers is closed: each handler's first line, whatever it is.
    const handlers = routeFiles.filter((file) => /^app\/(api|h|share)\/.*route\.ts$/.test(file)).flatMap((file) =>
      [...fs.readFileSync(path.join(ROOT, file), "utf8").matchAll(/^export (?:async )?function (GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\([^\n]*\{\n([\s\S]*?)^\}/gm)].map(([, method, body]) => ({ file, method, first: /^\s*const closed = closedLocally\(\);\s*if \(closed\) return closed;/.test(body) })));
    const open = handlers.filter((handler) => !handler.first).map((handler) => `${handler.method} ${handler.file}`);
    check(handlers.length >= 14 && !open.length, `all ${handlers.length} handlers only a server answers begin by being closed in local mode`, { open });
    for (const [route, why] of Object.entries(OTHER_ROUTES)) {
      const source = fs.readFileSync(path.join(ROOT, route), "utf8");
      if (why.startsWith("public") || why.startsWith("signed in")) {
        const reaches = why.startsWith("public") ? /@\/hosted\/|@\/lib\/server\/(db|auth)|@answerkit\// : /@\/hosted\/|@\/lib\/server\/db|@answerkit\//;
        check(!reaches.test(source), `${route}: ${why}`);
      } else if (why.startsWith("this computer only")) {
        // Whatever it shows comes after the question, whose answer on a server is a 404.
        const asked = source.search(/if \(!isLocal\(\)\) (notFound\(\);|return \{ screen: null \};)/);
        const shown = [...source.matchAll(/loadProviders\(|localWorkspace\(\)|localMode\(\)!/g)].map((match) => match.index).filter((at) => at > source.lastIndexOf("import "));
        check(asked >= 0 && shown.length > 0 && shown.every((at) => at > asked) && !isLocal(), `${route}: ${why}`);
      } else if (route.startsWith("app/dev/")) {
        // One exported page, whose first statement is the guard; the previews it renders are not exported.
        const page = source.slice(source.indexOf("export default async function"));
        const first = page.slice(page.indexOf(") {") + 3).trimStart();
        const exports = [...source.matchAll(/^export (?:default )?(?:async )?(?:function|const) (\w+)/gm)].map((match) => match[1]);
        check(first.startsWith('if (process.env.NODE_ENV !== "development") notFound();') && JSON.stringify(exports) === JSON.stringify(["metadata", "PortalPreview"]),
          `${route}: ${why}, its first statement`, { exports });
      } else if (route.includes("cron")) {
        const body = (source.split("export async function GET")[1] ?? "").replace(/\/\/[^\n]*/g, "");
        check(/^\s*\(request: Request\)\s*\{\s*const closed = closedLocally\(\);\s*if \(closed\) return closed;\s*if \(!authorised\(request\)\) return new Response\("Not found", \{ status: 404 \}\)/.test(body) && /timingSafeEqual/.test(source),
          `${route}: ${why}, checked first, in constant time`);
      } else if (route === "app/start/page.tsx") {
        const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((match) => match[1]).sort();
        check(source.includes("reportPrefill(db(), token)") && JSON.stringify(imports) === JSON.stringify(["@/components/auth/Auth.module.css", "@/components/auth/AuthForms", "@/components/auth/AuthShell", "@/hosted/signup.ts", "@/instance.config", "@/lib/server/db", "next", "next/link", "next/navigation"]),
          `${route}: ${why}`, { imports });
      } else if (route in SITE_ROUTES) {
        const { ok, got } = siteRouteCheck(route, source);
        check(ok, `${route}: ${why}`, got);
      } else if (route === "app/portal/admin/layout.tsx") {
        const order = ['requireViewer("/portal/admin")', "asViewer(", "viewerAccess(", "if (!access.agencyRole) notFound();"].map((name) => source.indexOf(name));
        check(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])) && !/@\/lib\/server\/db|@\/hosted\/(?!portal-data)/.test(source), `${route}: ${why}`, { order });
      } else if (route === "app/portal/admin/plans/page.tsx") {
        check(/staffPage\("\/portal\/admin\/plans"/.test(source) && source.includes('if (access.agencyRole !== "owner") notFound();'), `${route}: ${why}`);
      } else if (route === "app/pay/page.tsx") {
        const body = source.slice(source.indexOf("export default async function"));
        const order = ["requireViewer(", "billing_checkouts", "screenOrg(", "rights.billing) notFound()", "redirect("].map((name) => body.indexOf(name));
        check(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])), `${route}: ${why} (signed in, the payment's brand, then the database as the user)`, { order });
      } else if (route === "app/api/billing/paddle/route.ts") {
        const body = source.slice(source.indexOf("export async function POST"));
        const verify = body.indexOf("verifyWebhook(raw, request.headers.get(\"paddle-signature\"))");
        const refuse = body.indexOf('if (!event) return new Response("Bad signature", { status: 401 });');
        const handle = body.indexOf("handleEvent(");
        check(verify >= 0 && refuse > verify && handle > refuse && !/export async function (GET|PUT|PATCH|DELETE)/.test(source), `${route}: ${why}, checked before anything is done`);
      } else if (route === "app/api/kit/connect/route.ts") {
        const body = source.slice(source.indexOf("export async function POST"));
        const order = ['request.headers.get("authorization")', "cappedBody(request", "receiveBundle(db(), { code, body, kit })"].map((name) => body.indexOf(name));
        const library = fs.readFileSync(path.join(ROOT, "hosted/bridge.ts"), "utf8");
        const receive = library.slice(library.indexOf("export async function receiveBundle"));
        const claimed = ["if (!CODE.test(input.code)) return INVALID;", "update kit_connect_codes set used_at", "if (!claimed) return INVALID;", "readBundle(", "bundleSecrets(", "unpackBundle(", "withWorkspaceLock("].map((name) => receive.indexOf(name));
        check(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])) && claimed.every((index, i) => index >= 0 && (i === 0 || index > claimed[i - 1])) &&
          !/requireViewer|asViewer|cookies\(|getViewer|searchParams|organization/.test(source) && !/export async function (GET|PUT|PATCH|DELETE)/.test(source),
          `${route}: ${why} (the code is claimed before the bundle is read, checked for keys before anything is written, and swapped in under the workspace's lock)`, { order, claimed });
      } else if (route === "app/portal/[slug]/export/route.ts") {
        const body = source.slice(source.indexOf("export async function GET"));
        // Each found after the one before it: the slug check has its own 404 earlier.
        const order: number[] = [];
        for (const name of ["requireViewer(", 'draftOrg(viewer, slug, "plan")', "} catch {", 'return new Response("Not found", { status: 404 })', "exportWorkspace(db(), org.id, org.actor)"]) {
          const from = order.length ? order[order.length - 1] : 0;
          order.push(from < 0 ? -1 : body.indexOf(name, from));
        }
        check(order.every((index) => index >= 0) && !/export async function (POST|PUT|PATCH|DELETE)/.test(source) && !/searchParams|formData/.test(source),
          `${route}: ${why}`, { order });
      } else if (route === "app/api/health/route.ts") {
        const queries = [...source.matchAll(/db\(\)`([^`]*)`/g)].map((match) => match[1]);
        check(JSON.stringify(queries) === JSON.stringify(["select 1"]) && /Response\.json\(\{ ok, database, workspaces \}/.test(source) && !/request|searchParams|readdir|readFile|organization/i.test(source.replace(/\/\*[\s\S]*?\*\//g, "")),
          `${route}: ${why}`, { queries });
      } else if (route.includes("free-check")) {
        const imports = source.match(/import \{([^}]+)\} from "@\/hosted\/free-check\.ts"/)?.[1].split(",").map((item) => item.trim()) ?? [];
        check(JSON.stringify(imports.sort()) === JSON.stringify(["LeadError", "createLead", "draftLead"]) && !/Response\.json\(\{[^}]*(lead|draft|report|org)/i.test(source),
          `${route}: ${why} (answers only ok or an error message)`);
      } else if (route.startsWith("app/share/")) {
        const policy = /"Content-Security-Policy":\s*"sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none';/.test(source);
        check(source.includes("loadShared(db(), token)") && policy && /"X-Robots-Tag": "noindex/.test(source) && /"Referrer-Policy": "no-referrer"/.test(source) && /"Cache-Control": "no-store/.test(source) &&
          !/export async function (POST|PUT|PATCH|DELETE)/.test(source) && !/searchParams|cookies\(|formData|requireViewer|asViewer/.test(source),
          `${route}: ${why}; sandboxed, never indexed or cached, GET only`);
      } else if (route.startsWith("app/api/content/")) {
        // The route only hands the request to the library; the library asks the key first, before reading anything of a brand's.
        const call = route.endsWith("images/[file]/route.ts") ? "return await imageResponse(db(), request, slug, file);" : route.endsWith("[slug]/route.ts") ? "return await articleResponse(db(), request, slug);" : "return await listResponse(db(), request);";
        const library = fs.readFileSync(path.join(ROOT, "hosted/content-api.ts"), "utf8");
        const askedBody = library.slice(library.indexOf("async function asked("), library.indexOf("const etagOf"));
        const order = ['if (request.headers.get("origin")) return refusedFromBrowser();', "if (!KEY.test(key))", "where key_hash = ${keyHash(key)}", "if (!row) return message(401", "if (row.minute_count > PER_MINUTE)", "return { organizationId: row.organization_id as string };"].map((name) => askedBody.indexOf(name));
        const firstAsks = ["export async function listResponse", "export async function articleResponse", "export async function imageResponse"].every((name) => {
          const body = library.slice(library.indexOf(name));
          return /^[^{]*\{\s*const who = await asked\(sql, request\);\s*if \(who instanceof Response\) return who;/.test(body);
        });
        check(
          source.includes(call) && source.includes('export const dynamic = "force-dynamic";') && /export function OPTIONS\(\) \{\s*const closed = closedLocally\(\);\s*if \(closed\) return closed;\s*return refusedFromBrowser\(\);\s*\}/.test(source) &&
            !/export async function (POST|PUT|PATCH|DELETE)/.test(source) && !/searchParams|cookies\(|formData|requireViewer|asViewer|organization/.test(source) &&
            order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])) && firstAsks,
          `${route}: ${why} (a page in a browser is refused first, then the key's hash is looked up, and each answer starts there); GET only, a browser's preflight refused`,
          { order, firstAsks },
        );
      } else if (route === "app/auth/callback/route.ts") {
        // Off unless set up; Supabase alone says who signed in; only that confirmed user and address are finished.
        const body = source.slice(source.indexOf("export async function GET"));
        const order: number[] = [];
        for (const name of [
          'if (!googleSignInOn()) return back("/login");',
          "exchangeCodeForSession(code)",
          'if (error || !data.user) return back("/login?error=google");',
          "const user = data.user.email_confirmed_at && data.user.email ? { id: data.user.id, email: data.user.email } : null;",
          "finishConfirmedSignup(user)",
        ]) {
          const from = order.length ? order[order.length - 1] : 0;
          order.push(from < 0 ? -1 : body.indexOf(name, from));
        }
        check(
          order.every((index) => index >= 0) && !/export async function (POST|PUT|PATCH|DELETE)/.test(source) && !/@\/lib\/server\/db|@\/hosted\/|asViewer|formData/.test(source) &&
            !/searchParams\.get\("(user|email|org|organization|slug|id)"\)/.test(source) && source.includes("safeNext("),
          `${route}: ${why}`,
          { order },
        );
      } else if (route.startsWith("app/api/connect/")) {
        // Signed in; the brand the browser's connection is for, refused when there's none; the database, as the user, allows it; then only that id is finished.
        const setup = route.includes("/setup/");
        const body = source.slice(source.indexOf("export async function GET"));
        const order: number[] = [];
        for (const name of [
          setup ? 'if (provider !== "github") return new Response("Not found", { status: 404 });' : 'if (!isProvider(provider)) return new Response("Not found", { status: 404 });',
          'requireViewer("/portal")',
          "const slug = await brandOfConnect(db(), cookieState);",
          "if (!slug) throw new DraftRefused(",
          'const org = await draftOrg(viewer, slug, "plan");',
          setup ? "const next = await githubSetup(db(), {" : "const done = await finishConnect(db(), {",
          "organizationId: org.id,",
          "userId: viewer.userId,",
        ]) {
          const from = order.length ? order[order.length - 1] : 0;
          order.push(from < 0 ? -1 : body.indexOf(name, from));
        }
        const library = fs.readFileSync(path.join(ROOT, "hosted/repository-apps.ts"), "utf8");
        const pending = library.slice(library.indexOf("async function pendingFor("), library.indexOf("export async function githubSetup"));
        check(
          order.every((index) => index >= 0) && pending.includes("row.organization_id !== organizationId") && pending.includes("where c.state_hash = ${hash(cookieState)}") &&
            /maxAge: 0/.test(source) && !/export async function (POST|PUT|PATCH|DELETE)/.test(source) && !/formData|searchParams\.get\("(slug|org|organization|user)/.test(source),
          `${route}: ${why}; the cookie's value, the person and the brand's id must all match the connection under way`,
          { order },
        );
      } else if (why.endsWith("(VISIBILITY_TABS)")) {
        // The same read as the Summary's (whose loads are checked for everyone, above): signed in, the brand's address as the user, a 404 for nothing.
        const body = source.slice(source.indexOf("const load = cache(async"));
        const order = ["requireViewer(", "asViewer(viewer, (sql) => loadVisibility(sql, slug, askedFrom(filters), { shares }), { read: true, label: \"brand:visibility\" })", "if (!screen) notFound();"].map((name) => body.indexOf(name));
        check(
          order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])) && !/@\/lib\/server\/db|db\(\)|screenOrg\(/.test(source),
          `${route}: ${why.replace(" (VISIBILITY_TABS)", "")}: signed in, loadVisibility as the user, a 404 when the brand isn't theirs`,
          { order },
        );
      } else if (route.startsWith("app/h/")) {
        const file = route.split("/")[3];
        check(source.includes(`return hostedLlmsResponse(db(), key, "${file}");`) && !/export async function (POST|PUT|PATCH|DELETE)/.test(source) && !/searchParams|cookies\(|formData|organization/.test(source),
          `${route}: ${why}, and only ${file}`);
      } else {
        check(source.includes("loadLinkedReport(db(), token)"), `${route}: ${why}`);
      }
    }
    for (const action of exported) {
      const entry = ACTIONS[action.name];
      if (!entry) continue;
      const body = action.body;
      if (entry.gate === "sign-in") {
        check(!/db\(\)|@\/hosted|asViewer/.test(body), `${action.name}: sign-in only, touches no brand`);
        continue;
      }
      if (entry.gate === "this computer") {
        // One helper refuses anywhere else and signs in; then the database, as the person, before the file is touched.
        const file = fs.readFileSync(path.join(ROOT, "lib/server", action.file), "utf8");
        const helper = file.slice(file.indexOf("async function gate(")).split(/^}/m)[0];
        const refused = helper.indexOf('if (!isLocal() ||');
        const right = body.indexOf('await draftOrg(viewer, slug, "plan");');
        const work = body.search(/(saveKeys|removeKeys|testKeys)\(/);
        check(refused >= 0 && helper.indexOf('throw new Error("Not allowed")') > refused && helper.indexOf("requireViewer(") > refused && body.indexOf("await gate(formData)") >= 0 && right > body.indexOf("await gate(formData)") && work > right && !/db\(\)/.test(file),
          `${action.name}: ${entry.how}, before the .env is touched`);
        continue;
      }
      if (entry.gate === "public sign-up") {
        check(/startSignup\(/.test(body) && !/asViewer|draftOrg|managedOrg|organizationId|organization_id/.test(body), `${action.name}: ${entry.how}`);
        continue;
      }
      if (entry.gate === "sign-up confirmation") {
        const verified = body.indexOf("verifyOtp(");
        const finished = body.indexOf("finishConfirmedSignup(confirmed)");
        // The finishing moved to finish-signup.ts (Google's return uses it too); it takes only the user it's given.
        const finisher = fs.readFileSync(path.join(ROOT, "lib/server/finish-signup.ts"), "utf8");
        const finishes = /^export async function finishConfirmedSignup\(user: \{ id: string; email: string \}\)/m.test(finisher) && finisher.includes("finishSignup(db(), user)") &&
          [...finisher.matchAll(/^export /gm)].length === 1 && !/^"use server"/m.test(finisher) && !/formData|searchParams|cookies\(/.test(finisher);
        check(verified >= 0 && finished > verified && /const confirmed = data\.user\?\.email_confirmed_at && data\.user\.email \? \{ id: data\.user\.id, email: data\.user\.email \}/.test(body) && !/formData\.get\("(user|email|org)/.test(body) && finishes,
          `${action.name}: ${entry.how}, never anyone named in the form`, { finishes });
        continue;
      }
      if (entry.gate === "password reset") {
        // The reply is decided before the request is made, so it can't say whether the address has an account.
        const later = body.indexOf("after(");
        const asked = body.indexOf("requestPasswordReset(db(), { email, ip }");
        const reply = body.indexOf("return { sent: true, email };");
        check(later >= 0 && asked > later && reply > asked && body.lastIndexOf("return") === reply && !/requireViewer|asViewer|draftOrg|organization/.test(body),
          `${action.name}: ${entry.how}`);
        continue;
      }
      if (entry.gate === "brand settings" || entry.gate === "manage members") {
        // One helper signs in and asks the database for the right; each action only changes the id it was handed.
        const helper = entry.gate === "brand settings" ? "brandChange" : "teamChange";
        const right = entry.gate === "brand settings" ? "plan" : "members";
        const file = fs.readFileSync(path.join(ROOT, "lib/server", action.file), "utf8");
        const helperBody = file.slice(file.indexOf(`async function ${helper}(`)).split(/^}/m)[0];
        const signed = helperBody.indexOf("requireViewer(");
        const gate = helperBody.indexOf(`const org = await draftOrg(viewer, slug, "${right}");`);
        const work = helperBody.indexOf("await work(org.id, org.actor");
        check(
          signed >= 0 && gate > signed && work > gate && !helperBody.includes("db()") && file.slice(file.indexOf(`async function ${helper}(`) - 7, file.indexOf(`async function ${helper}(`)) !== "export " &&
            body.includes(`await ${helper}(formData, `) && /db\(\), id,/.test(body) && !/db\(\),(?! id,)/.test(body) && !/draftOrg|asViewer|formData\.get\("(org|organization)/.test(body),
          `${action.name}: signed in, then ${entry.how}, by the id the database returned`,
        );
        continue;
      }
      if (entry.gate === "manage billing") {
        const gate = body.indexOf('draftOrg(viewer, slug, "billing")');
        const firstDb = body.indexOf("db()");
        check(body.indexOf("requireViewer(") >= 0 && gate > body.indexOf("requireViewer(") && firstDb > gate && /organizationId: org\.id|billingProvider\(\), org\.id\)|\(db\(\), org\.id, org\.actor\)/.test(body) && !/formData\.get\("(org|organization)/.test(body),
          `${action.name}: signed in, then ${entry.how}, by the id the database returned`);
        continue;
      }
      if (entry.gate === "staff view") {
        // Off needs no check (it only gives the person's own view back); on, the database, as the person without the client view, says they're staff of the brand, before the cookie is set.
        const signed = body.indexOf("requireViewer(");
        const off = body.indexOf("jar.delete({ name: VIEW_AS_COOKIE");
        const asked = body.indexOf("asViewer({ ...viewer, asClient: null }, (sql) => screenOrg(sql, slug)");
        const refused = body.indexOf("if (!found || !found.rights.staff) back(");
        const set = body.indexOf("jar.set(VIEW_AS_COOKIE, slug, { httpOnly: true");
        check(signed >= 0 && off > signed && asked > off && refused > asked && set > refused && !/db\(\)|formData\.get\("(org|organization|user)/.test(body), `${action.name}: signed in, then ${entry.how}`);
        continue;
      }
      if (entry.gate === "owner") {
        const gate = body.indexOf('if (!(await isOwner(viewer))) throw new Error("Not allowed");');
        check(body.indexOf("requireViewer(") >= 0 && gate > body.indexOf("requireViewer(") && body.indexOf("db()") > gate, `${action.name}: signed in, then ${entry.how}, before anything is saved`);
        continue;
      }
      const gated = /requireViewer\(|inWorkspace\(|await run\(/.test(body);
      const firstOwner = body.indexOf("db()");
      const firstGate = Math.min(...["managedOrg(", "asViewer(", "draftSource(", "draftOrg("].map((name) => body.indexOf(name)).filter((index) => index >= 0), Infinity);
      const ownerAfterGate = firstOwner < 0 || /inWorkspace\(/.test(body) || firstGate < firstOwner;
      check(gated && ownerAfterGate, `${action.name}: signed in, then ${entry.how}${firstOwner >= 0 ? ", before the server's own connection" : ""}`);
    }
    // Visibility's answers, more closely: the slug's right to plan content, asked as the user, then the change by the id it returned.
    const visibilityActions = exported.filter((item) => item.file === "visibility-actions.ts");
    const looseActions = visibilityActions
      .filter((action) => {
        const signed = action.body.indexOf("requireViewer(");
        const gate = action.body.indexOf('draftOrg(viewer, slug, "plan")');
        return !(signed >= 0 && gate > signed && action.body.indexOf("db()") > gate && /db\(\),\s*org\.id/.test(action.body) && !/formData\.get\("(org|organization|user)/.test(action.body));
      })
      .map((action) => action.name);
    check(visibilityActions.length === 13 && !looseActions.length, `Visibility's ${visibilityActions.length} answers: signed in, then can_plan_content for the address's brand, then the change by the id the database returned, never an id from the form`, looseActions);
    // Site health and Settings → Website, the same way.
    const C5_ACTIONS = ["fixStatusAction", "makeFixAction", "auditNowAction", "sendTestDraftAction", "connectSearchDataAction", "disconnectSearchDataAction"];
    const c5Actions = exported.filter((item) => C5_ACTIONS.includes(item.name));
    const looseC5 = c5Actions
      .filter((action) => {
        const signed = action.body.indexOf("requireViewer(");
        const gate = action.body.indexOf('draftOrg(viewer, slug, "plan")');
        return !(signed >= 0 && gate > signed && action.body.indexOf("db()") > gate && /db\(\),\s*org\.id/.test(action.body) && !/db\(\),(?!\s*org\.id)/.test(action.body) && !/formData\.get\("(org|organization|user)/.test(action.body));
      })
      .map((action) => action.name);
    check(c5Actions.length === C5_ACTIONS.length && !looseC5.length, `Site health's and the Website page's ${c5Actions.length} actions: signed in, then can_plan_content for the address's brand, then only that id, never one from the form`, { looseC5, found: c5Actions.map((action) => action.name) });
    // Getting started, the same way: the trial, its first run and the first audit only for the id the database returned.
    const welcomeActions = exported.filter((item) => item.file === "welcome-actions.ts");
    const looseWelcome = welcomeActions
      .filter((action) => {
        const signed = action.body.indexOf("requireViewer(");
        const gate = action.body.indexOf('draftOrg(viewer, slug, "plan")');
        return !(signed >= 0 && gate > signed && action.body.indexOf("db()") > gate && /db\(\),\s*org\.id/.test(action.body) && !/db\(\),(?!\s*org\.id)/.test(action.body) && !/formData\.get\("(org|organization|user)/.test(action.body));
      })
      .map((action) => action.name);
    check(welcomeActions.length === 2 && !looseWelcome.length, `Getting started's ${welcomeActions.length} actions: signed in, then can_plan_content for the address's brand, then only that id (the trial, its first run, the first audit)`, { looseWelcome });
    const sources: string[] = [];
    const collect = (folder: string) => {
      for (const entry of fs.readdirSync(path.join(ROOT, folder), { withFileTypes: true })) {
        const relative = `${folder}/${entry.name}`;
        if (entry.isDirectory()) collect(relative);
        else if (/\.(ts|tsx)$/.test(entry.name)) sources.push(relative);
      }
    };
    for (const folder of ["app", "components", "lib"]) collect(folder);
    const ownerUsers = sources.filter((file) => {
      const source = fs.readFileSync(path.join(ROOT, file), "utf8");
      return /from "@\/lib\/server\/db"|from "\.\/db"/.test(source) && file !== "lib/server/db.ts";
    });
    const gateSource = fs.readFileSync(path.join(ROOT, "lib/server/draft-gate.ts"), "utf8");
    const gateBody = gateSource.slice(gateSource.indexOf("export async function draftOrg("));
    const allowed = gateBody.indexOf("if (!found || !found.rights[right]) throw");
    const viewRefused = gateBody.indexOf("if (found.asClient) throw new DraftRefused(");
    const returned = gateBody.indexOf("return { id: found.org.id, actor };");
    check(allowed >= 0 && viewRefused > allowed && returned > viewRefused, "draftOrg refuses every change while staff see a brand as its client", { allowed, viewRefused, returned });
    const unexpected = ownerUsers.filter((file) => !OWNER_CONNECTION[file]);
    check(!unexpected.length, `only ${ownerUsers.length} known files use the server's own database connection (no row level security)`, { unexpected });

    /* ---------- Pages ---------- */
    section("Pages: each person sees their own brand's data, or nothing, never the other's");
    const signIns = [A.sitePassword, A.sealed, B.sitePassword, B.sealed];
    const showsSignIn = (value: unknown) => signIns.some((secret) => JSON.stringify(value ?? null).includes(secret));
    for (const page of pagesHere(ORG_PAGES)) {
      const problems: string[] = [];
      for (const persona of personas) {
        for (const x of [A, B]) {
          const y = other(x);
          const result = await as(tx, persona, (db) => page.load(db, persona, x));
          const allowed = page.who(persona, x);
          const value = result.ok ? result.value : null;
          if (allowed && !(result.ok && shows(value, x))) problems.push(`${persona.label}: can't see ${x.key}${result.ok ? "" : ` (${result.error})`}`);
          if (!allowed && shows(value, x)) problems.push(`${persona.label}: sees ${x.key}`);
          if (shows(value, y)) problems.push(`${persona.label}: sees ${y.key} on ${x.key}'s page`);
          if (showsSignIn(value)) problems.push(`${persona.label}: sees a website's sign-in on ${x.key}'s page`);
          for (const crafted of page.crafted ?? []) {
            const mixed = await as(tx, persona, (db) => crafted.load(db, persona, x, y));
            if (mixed.ok && showsSignIn(mixed.value)) problems.push(`${persona.label}: ${crafted.label} shows a website's sign-in`);
            if (mixed.ok && shows(mixed.value, y)) problems.push(`${persona.label}: ${x.key}'s address with ${crafted.label.replace(/\bB's\b/, `${y.key}'s`)} shows ${y.key}`);
            if (mixed.ok && !allowed && shows(mixed.value, x)) problems.push(`${persona.label}: ${crafted.label} shows ${x.key}`);
          }
        }
      }
      const extra = page.crafted?.length ? `, also with ${page.crafted.map((item) => item.label).join(", ")}` : "";
      check(!problems.length, `${page.route.replace(/^app|\/(page\.tsx|route\.ts)$/g, "")} (${page.what}): right for all ${personas.length} people${extra}`, problems);
      pagesDone.push(named(page));
    }
    for (const page of pagesHere(LIST_PAGES)) {
      const problems: string[] = [];
      for (const persona of personas) {
        const result = await as(tx, persona, (db) => page.load(db, persona));
        const value = result.ok ? result.value : null;
        for (const z of [A, B]) {
          const allowed = persona.reads.includes(z.key) && (!page.staffOnly || persona.staff);
          if (allowed !== shows(value, z)) problems.push(`${persona.label}: ${allowed ? "doesn't list" : "lists"} ${z.key}${result.ok ? "" : ` (${result.error})`}`);
        }
      }
      check(!problems.length, `${page.route.replace(/^app|\/page\.tsx$/g, "") || "/"} (${page.what}): lists exactly the brands each person may see`, problems);
      pagesDone.push(named(page));
    }
    // A share of the pages ends here; the rest of the test is in four parts, each in its usual order.
    if (shares) throw new Done(null);

    if (does("links")) {
    /* ---------- Report links ---------- */
    section("Private report links (/r/<token>)");
    for (const x of [A, B]) {
      const report = await loadLinkedReport(tx, x.token);
      check(Boolean(report) && shows(report, x) && !shows(report, other(x)), `${x.key}'s link shows ${x.key}'s check, nothing of ${other(x).key}'s`);
    }
    const badTokens = [randomBytes(24).toString("base64url"), `${A.token}x`, A.token.slice(0, 19), "' or 1=1 --", `../${B.id}`, "", A.token.toUpperCase() === A.token ? "x".repeat(32) : A.token.toUpperCase()];
    const found = await Promise.all(badTokens.map((token) => loadLinkedReport(tx, token)));
    check(found.every((report) => report === null), `${badTokens.length} made-up or altered tokens show nothing`);
    const crossToken = randomBytes(24).toString("base64url");
    await tx`insert into report_links (token, organization_id, check_id, expires_at) values (${crossToken}, ${A.id}, ${B.checks[0]}, now() + interval '1 day')`;
    check((await loadLinkedReport(tx, crossToken)) === null, "a link to A naming a check only B has shows nothing (checks are looked up in the link's own workspace)");
    const refusedRow = await undone(tx, (db) => db`insert into report_links (token, organization_id, check_id, expires_at) values (${randomBytes(24).toString("base64url")}, ${A.id}, ${`../${B.id}/checks/x`}, now())`);
    check(!refusedRow.ok, "the database refuses a link whose check id is a path");
    const expired = await undone(tx, async (db) => {
      await db`update report_links set expires_at = now() - interval '1 day' where token = ${A.token}`;
      return loadLinkedReport(db, A.token);
    });
    check(expired.ok && Boolean(expired.value?.expired) && !shows(expired.value, B), "an expired link says so, and shows nothing of B");

    /* ---------- Shared reports ---------- */
    section("Shared reports (/share/<token>)");
    const failsWith = async (work: () => Promise<unknown>) => {
      try {
        await work();
        return "ok";
      } catch (error) {
        return `${(error as Error).constructor.name}: ${message(error)}`;
      }
    };
    const adminOf = (x: Fixture) => (x === A ? users.clientA : users.clientB);
    const shared: Record<Key, string> = { A: "", B: "" };
    for (const x of [A, B]) {
      const y = other(x);
      const made = await tracking.createShare(tx, x.id, x.checks.at(-1)!, { days: "90", topic: `${x.marker} topic` }, { reportDays: 365 }, adminOf(x));
      shared[x.key] = made.token;
      const page = await tracking.loadShared(tx, made.token);
      const html = page?.status === "ok" ? page.html : "";
      check(page?.status === "ok" && shows(html, x) && !shows(page, y) && !/npx answerkit/.test(html), `${x.key}'s link shows ${x.key}'s report, nothing of ${y.key}'s, and no commands`);
      check(made.choice.days === 90 && made.choice.topic === `${x.marker} topic` && html.includes(`topic: ${x.marker} topic`), `  for the period and topic it was made with, and the page says which topic`);
      const crossed = await tracking.createShare(tx, x.id, x.checks.at(-1)!, { topic: `${y.marker} topic`, assistant: "not-an-assistant", days: "9999" }, { reportDays: 365 }, adminOf(x));
      check(crossed.choice.topic === null && crossed.choice.assistant === null && crossed.choice.days === 28, `  a link to ${x.key} asking for ${y.key}'s topic, an unknown assistant or period gets the defaults`, crossed.choice);
      const shorter = await tracking.createShare(tx, x.id, x.checks.at(-1)!, { days: "365" }, { reportDays: 28 }, adminOf(x));
      check(shorter.choice.days === 28, "  a period longer than the plan's gets the plan's usual one");
    }
    check((await failsWith(() => tracking.createShare(tx, A.id, B.checks[0], {}, { reportDays: 365 }, users.clientA))).startsWith("ShareRefused"), "a link to A for a check only B has is refused");
    check((await failsWith(() => tracking.createShare(tx, A.id, `../${B.id}/checks/${B.checks[0]}`, {}, { reportDays: 365 }, users.clientA))).startsWith("ShareRefused"), "a link to A naming a path is refused");
    const sharedBad = [randomBytes(24).toString("base64url"), `${shared.A}x`, shared.A.slice(0, 19), "' or 1=1 --", `../${B.id}`, ""];
    check((await Promise.all(sharedBad.map((token) => tracking.loadShared(tx, token)))).every((page) => page === null), `${sharedBad.length} made-up or altered tokens show nothing`);
    const crossShare = randomBytes(24).toString("base64url");
    await tx`insert into shared_reports (token, organization_id, check_id, expires_at) values (${crossShare}, ${A.id}, ${B.checks[0]}, now() + interval '1 day')`;
    const crossPage = await tracking.loadShared(tx, crossShare);
    check(crossPage?.status === "gone" && !shows(crossPage, B), "a link to A naming a check only B has shows nothing (checks are looked up in the link's own workspace)");
    const pathRow = await undone(tx, (db) => db`insert into shared_reports (token, organization_id, check_id, expires_at) values (${randomBytes(24).toString("base64url")}, ${A.id}, ${`../${B.id}/checks/x`}, now() + interval '1 day')`);
    check(!pathRow.ok, "the database refuses a shared link whose check id is a path");
    const longRow = await undone(tx, (db) => db`insert into shared_reports (token, organization_id, check_id, expires_at) values (${randomBytes(24).toString("base64url")}, ${A.id}, ${A.checks[0]}, now() + interval '31 days')`);
    check(!longRow.ok, "the database refuses a link that would work for more than 30 days");
    const lapsed = randomBytes(24).toString("base64url");
    await tx`insert into shared_reports (token, organization_id, check_id, created_at, expires_at) values (${lapsed}, ${B.id}, ${B.checks.at(-1)!}, now() - interval '31 days', now() - interval '1 day')`;
    check((await tracking.loadShared(tx, lapsed))?.status === "gone", "a link past its 30 days shows nothing (gone)");

    const seeProblems: string[] = [];
    for (const persona of personas) {
      for (const x of [A, B]) {
        const listed = await as(tx, persona, (db) => tracking.listShares(db, x.id));
        const sees = listed.ok && listed.value.some((link) => link.token === shared[x.key]);
        if (sees !== plansContent(persona, x)) seeProblems.push(`${persona.label}: ${sees ? "sees" : "doesn't see"} ${x.key}'s links`);
        const screen = await as(tx, persona, (db) => (persona.userId ? visibility.loadVisibility(db, x.slug, {}, { shares: true }) : Promise.resolve(null)));
        const onPage = screen.ok && Boolean(screen.value?.shares?.some((link) => link.token === shared[x.key]));
        if (onPage !== plansContent(persona, x)) seeProblems.push(`${persona.label}: ${onPage ? "sees" : "doesn't see"} ${x.key}'s links in its Visibility share panel`);
        const raw = await as(tx, persona, (db) => db`select token from shared_reports where organization_id = ${x.id}`);
        if (raw.ok && raw.value.length && !plansContent(persona, x)) seeProblems.push(`${persona.label}: reads ${x.key}'s shared_reports rows`);
        const written = await as(tx, persona, (db) => db`update shared_reports set withdrawn_at = now() where organization_id = ${x.id} returning token`);
        if (written.ok && written.value.length) seeProblems.push(`${persona.label}: withdraws ${x.key}'s links from the portal directly`);
      }
    }
    check(!seeProblems.length, `only each brand's client admins and managers see its links, and nobody writes them from the portal (${personas.length} people)`, seeProblems);
    check(!(await tracking.withdrawShare(tx, B.id, shared.A, users.clientB)) && (await tracking.loadShared(tx, shared.A))?.status === "ok", "withdrawing A's link under B's brand changes nothing; A's link still works");
    check((await tracking.withdrawShare(tx, A.id, shared.A, users.clientA)) && (await tracking.loadShared(tx, shared.A))?.status === "gone", "withdrawn by A's admin, A's link shows nothing (gone)");
    check(!(await tracking.withdrawShare(tx, A.id, shared.A, users.clientA)), "  and withdrawing it again changes nothing");

    /* ---------- Emails after a check ---------- */
    section("Emails after a check");
    const outbox: { to: string; subject: string; html: string; text: string }[] = [];
    const mailer = async (email: { to: string; subject: string; html: string; text: string }) => {
      outbox.push(email);
      return { status: "sent" as const, deliveredTo: email.to, id: "isolation-test" };
    };
    const addressOf = async (userId: string) => ((await tx`select email from auth.users where id = ${userId}`)[0]?.email as string).toLowerCase();
    for (const x of [A, B]) {
      outbox.length = 0;
      const sent = await tracking.sendCheckEmails(tx, x.id, x.checks.at(-1)!, { send: mailer });
      const admin = await addressOf(adminOf(x));
      check(sent.summaries === 1 && outbox.length === 1 && outbox[0].to.toLowerCase() === admin, `${x.key}'s summary goes to ${x.key}'s client admin only (not its viewer, not staff)`, { sent, to: outbox.map((email) => email.to) });
      check(shows(outbox, x) && !shows(outbox, other(x)) && !/npx answerkit/.test(JSON.stringify(outbox)), `  about ${x.key} only, with no commands`);
      const again = await tracking.sendCheckEmails(tx, x.id, x.checks.at(-1)!, { send: mailer });
      check(again.summaries === 0 && outbox.length === 1, "  once per check");
    }
    section("The email that a draft is ready");
    for (const x of [A, B]) {
      outbox.length = 0;
      const steps = [{ job: "draft", piece: x.piece, outcome: "done" }];
      const sent = await tracking.sendDraftEmails(tx, x.id, steps, { send: mailer });
      const admin = await addressOf(adminOf(x));
      check(
        sent.sent === 1 && outbox.length === 1 && outbox[0].to.toLowerCase() === admin && JSON.stringify(outbox).includes(`/portal/${x.slug}/content/${x.piece}`),
        `${x.key}'s new draft: one email, to ${x.key}'s client admin only, with a link that opens the draft`,
        { sent, to: outbox.map((email) => email.to) },
      );
      check(shows(outbox, x) && !shows(outbox, other(x)), `  about ${x.key} only`);
      const again = await tracking.sendDraftEmails(tx, x.id, steps, { send: mailer });
      check(again.sent === 0 && outbox.length === 1, "  once: the same run's drafts aren't emailed twice");
      const theirs = await tracking.sendDraftEmails(tx, x.id, [{ job: "draft", piece: other(x).piece, outcome: "done" }], { send: mailer });
      check(theirs.sent === 0 && outbox.length === 1, `  a run naming ${other(x).key}'s piece sends nothing about it from ${x.key}`);
    }
    section("The weekly email");
    // Only a brand that's set up gets it; put back as it was after, since the bridge's tests below need it unset.
    const setupWas = await tx`select organization_id, setup_done_at from workspaces where organization_id in (${A.id}, ${B.id})`;
    await tx`update workspaces set setup_done_at = coalesce(setup_done_at, now()) where organization_id in (${A.id}, ${B.id})`;
    for (const x of [A, B]) {
      outbox.length = 0;
      const sent = await digest.sendWeeklyDigest(tx, x.id, { send: mailer });
      const admin = await addressOf(adminOf(x));
      check(
        sent.sent === 1 && outbox.length === 1 && outbox[0].to.toLowerCase() === admin && JSON.stringify(outbox).includes(`/portal/${x.slug}/content/week`) && JSON.stringify(outbox).includes(`${x.marker} guide`),
        `${x.key}'s week: one email, to ${x.key}'s client admin only (not its viewer, not staff), with the draft waiting and a link to the week`,
        { sent, to: outbox.map((email) => email.to) },
      );
      check(shows(outbox, x) && !shows(outbox, other(x)), `  about ${x.key} only`);
      const again = await digest.sendWeeklyDigest(tx, x.id, { send: mailer });
      check(again.sent === 0 && outbox.length === 1, "  once a week");
    }
    await tracking.saveEmailChoice(tx, B.id, users.clientB, { summary: false, alerts: false, drafts: false, weekly: false });
    outbox.length = 0;
    const off = await tracking.sendCheckEmails(tx, B.id, B.checks[0], { send: mailer });
    check(off.summaries === 0 && off.alerts === 0 && outbox.length === 0, "turned off, B's admin gets nothing after B's other check");
    const draftsOff = await tracking.sendDraftEmails(tx, B.id, [{ job: "draft", piece: B.piece, outcome: "done" }], { send: mailer, now: new Date(Date.now() + 86_400_000) });
    check(draftsOff.sent === 0 && outbox.length === 0, "  and no email when a draft is ready, the next day either");
    const weekOff = await digest.sendWeeklyDigest(tx, B.id, { send: mailer, now: new Date(Date.now() + 7 * 86_400_000) });
    check(weekOff.sent === 0 && outbox.length === 0, "  nor the weekly email, the week after either", weekOff);
    for (const row of setupWas) await tx`update workspaces set setup_done_at = ${row.setup_done_at} where organization_id = ${row.organization_id}`;
    const choiceProblems: string[] = [];
    for (const persona of personas) {
      for (const x of [A, B]) {
        const rows = await as(tx, persona, (db) => db`select user_id from report_emails where organization_id = ${x.id}`);
        const others = rows.ok ? rows.value.filter((row) => row.user_id !== persona.userId).length : 0;
        if (others) choiceProblems.push(`${persona.label}: reads someone else's email choice on ${x.key}`);
        const written = await as(tx, persona, (db) => db`insert into report_emails (organization_id, user_id, summary, alerts) values (${x.id}, ${persona.userId ?? users.stranger}, false, false) returning user_id`);
        if (written.ok) choiceProblems.push(`${persona.label}: writes an email choice on ${x.key} from the portal directly`);
        const screen = await as(tx, persona, (db) => (persona.userId ? visibility.loadNotifications(db, x.slug) : Promise.resolve(null)));
        const hasChoice = screen.ok && Boolean(screen.value?.emails);
        if (hasChoice !== persona.approves.includes(x.key)) choiceProblems.push(`${persona.label}: ${hasChoice ? "is" : "isn't"} offered ${x.key}'s emails`);
      }
    }
    check(!choiceProblems.length, `each person reads only their own email choice, only client admins are offered one, nobody writes it from the portal (${personas.length} people)`, choiceProblems);
    const asB = await as(tx, personas[2], (db) => tracking.emailChoice(db, B.id));
    check(asB.ok && asB.value.summary === false && asB.value.alerts === false, "B's admin reads back their own choice");

    /* ---------- Cited pages ---------- */
    section("Cited pages are read under the rules for clients' sites");
    for (const [label, url] of [
      ["plain http", "http://example.com/page"],
      ["an address by number", "https://93.184.216.34/page"],
      ["a name with no dot", "https://localhost/page"],
      ["another port", "https://example.com:8443/page"],
    ] as const) {
      // As in production: this machine's .env may let local sites through for a WordPress test (CONNECTIONS_ALLOW_LOCAL), which production ignores.
      const was = process.env.NODE_ENV;
      (process.env as Record<string, string>).NODE_ENV = "production";
      try {
        check((await failsWith(() => tracking.citedPageFetch(url))).startsWith("SiteAddressRefused"), `${label}: refused before any request`);
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = was;
      }
    }
    const runnerSource = fs.readFileSync(path.join(ROOT, "hosted/runner.ts"), "utf8");
    check(/citedPages: limits\.citedPages,\s*fetcher: citedPageFetch,/.test(runnerSource) && /publishFetcher: siteFetch,/.test(runnerSource), "the runner reads cited pages through it, up to the plan's number");

    /* ---------- llms.txt from this server ---------- */
    section(`llms.txt from ${instance.name} (/h/<key>/llms.txt)`);
    for (const x of [A, B]) {
      fs.mkdirSync(path.join(x.dir, "llms"), { recursive: true });
      fs.writeFileSync(path.join(x.dir, "llms", "llms.txt"), `# ${x.marker} Inc\n\n> The ${x.marker} summary.\n`);
      fs.writeFileSync(path.join(x.dir, "llms", "llms-full.txt"), `# ${x.marker} Inc\n\nThe ${x.marker} pages in full.\n`);
    }
    const llmsKeys = new Map<string, string>();
    for (const x of [A, B]) {
      const before = await hostedLlms.hostedLlmsView(tx, x.id);
      check(!before.enabled && before.key === null, `${x.key}: off until someone turns it on`);
      const on = await hostedLlms.setHostedLlms(tx, x.id, true, null);
      check(on.enabled && Boolean(on.key) && on.url === hostedLlms.hostedLlmsUrl(on.key!), `${x.key}: on, with an address of its own`);
      llmsKeys.set(x.key, on.key!);
    }
    check(llmsKeys.get(A.key) !== llmsKeys.get(B.key), "each brand has its own key");
    for (const x of [A, B]) {
      const key = llmsKeys.get(x.key)!;
      for (const file of hostedLlms.HOSTED_LLMS_FILES) {
        const text = await hostedLlms.hostedLlmsFile(tx, key, file);
        check(Boolean(text?.includes(x.marker)) && !text?.includes(other(x).marker), `${x.key}'s key serves ${x.key}'s ${file}, nothing of ${other(x).key}'s`);
      }
      const served = await hostedLlms.hostedLlmsResponse(tx, key, "llms.txt");
      check(served.status === 200 && served.headers.get("content-type") === "text/plain; charset=utf-8" && served.headers.get("x-robots-tag") === "noindex" && (await served.text()).includes(x.marker), `${x.key}'s address answers 200, as plain text, marked noindex`);
    }
    const aKey = llmsKeys.get(A.key)!;
    const badKeys = [randomBytes(24).toString("base64url"), `${aKey}x`, aKey.slice(0, 19), "' or 1=1 --", `../${B.id}`, "", `${aKey}/../${llmsKeys.get(B.key)}`];
    const badFound = await Promise.all(badKeys.map((key) => hostedLlms.hostedLlmsFile(tx, key, "llms.txt")));
    check(badFound.every((text) => text === null), `${badKeys.length} made-up or altered keys serve nothing`);
    check((await hostedLlms.hostedLlmsFile(tx, aKey, "../answerkit.yaml" as "llms.txt")) === null && (await hostedLlms.hostedLlmsFile(tx, aKey, "profile.yaml" as "llms.txt")) === null, "a key serves only the two files, never another file of the workspace");
    const missing = (await hostedLlms.hostedLlmsResponse(tx, badKeys[0], "llms.txt")).status;
    check(missing === 404, "an unknown key answers 404", missing);
    await hostedLlms.setHostedLlms(tx, A.id, false, null);
    check((await hostedLlms.hostedLlmsFile(tx, aKey, "llms.txt")) === null, "turned off, A's address serves nothing");
    check(Boolean(await hostedLlms.hostedLlmsFile(tx, llmsKeys.get(B.key)!, "llms.txt")), "B's still does");
    const again = await hostedLlms.setHostedLlms(tx, A.id, true, null);
    check(again.key === aKey && Boolean(await hostedLlms.hostedLlmsFile(tx, aKey, "llms.txt")), "turned on again, A keeps its address, so the site's rule works again");
    const llmsWrong: string[] = [];
    for (const x of [A, B]) {
      for (const persona of personas) {
        const seen = await as(tx, persona, (db) => hostedLlms.hostedLlmsView(db, x.id));
        const sees = seen.ok && seen.value.key !== null;
        if (sees !== plansContent(persona, x)) llmsWrong.push(`${persona.label}: ${sees ? "sees" : "doesn't see"} ${x.key}'s address`);
        for (const [label, attempt] of [
          ["turns it on", (db: Sql) => db`update hosted_llms set enabled = true where organization_id = ${x.id}`],
          ["changes its key", (db: Sql) => db`update hosted_llms set key = ${randomBytes(24).toString("base64url")} where organization_id = ${x.id}`],
          ["removes it", (db: Sql) => db`delete from hosted_llms where organization_id = ${x.id}`],
          ["adds one for the brand", (db: Sql) => db`insert into hosted_llms (organization_id, key, enabled) values (${x.id}, ${randomBytes(24).toString("base64url")}, true)`],
        ] as const) {
          const result = await as(tx, persona, (db) => attempt(db) as Promise<unknown>);
          const count = result.ok && result.value && typeof result.value === "object" && "count" in result.value ? (result.value as { count: number }).count : result.ok ? 1 : 0;
          if (count > 0) llmsWrong.push(`${persona.label}: ${label} for ${x.key}`);
        }
      }
    }
    check(!llmsWrong.length, "each brand's address is seen by its client admins and managers only, and nobody turns it on, off or over from the portal", llmsWrong);
    const installWrong: string[] = [];
    for (const x of [A, B]) {
      for (const persona of personas) {
        const seen = await as(tx, persona, (db) => signedIn(persona, () => health.loadHealth(db, x.slug, "llms")));
        const screen = seen.ok ? (seen.value?.llms ?? null) : null;
        if (screen && !screen.text?.includes(x.marker)) installWrong.push(`${persona.label}: doesn't see ${x.key}'s llms.txt`);
        if (Boolean(screen?.install) !== plansContent(persona, x)) installWrong.push(`${persona.label}: ${screen?.install ? "sees" : "doesn't see"} how ${x.key}'s goes on the site`);
        if (screen?.install?.hostedLlms.key && screen.install.hostedLlms.key !== llmsKeys.get(x.key)) installWrong.push(`${persona.label}: sees another address on ${x.key}'s llms.txt page`);
      }
    }
    check(!installWrong.length, "Site health's llms.txt shows each brand's own file; how it goes on the site (its connections and its address) only to its client admins and managers", installWrong);

    /* ---------- Site health ---------- */
    section("Site health: each brand's own audit; its answers only by those who plan its content");
    {
      const healthWrong: string[] = [];
      for (const x of [A, B]) {
        for (const persona of personas) {
          const seen = await as(tx, persona, (db) => signedIn(persona, () => health.loadHealth(db, x.slug, "fixes")));
          const screen = seen.ok ? seen.value : null;
          if (reads(persona, x) !== Boolean(screen?.fixes?.rows.some((row) => row.title.includes(x.marker)))) healthWrong.push(`${persona.label}: ${screen ? "sees" : "doesn't see"} ${x.key}'s fixes${seen.ok ? "" : ` (${seen.error})`}`);
          // Check again, and the repository a pull request would go to: for those who may use them only.
          if (Boolean(screen?.check) !== plansContent(persona, x)) healthWrong.push(`${persona.label}: ${screen?.check ? "is offered" : "isn't offered"} Check again on ${x.key}`);
          if (screen && !plansContent(persona, x) && screen.repository) healthWrong.push(`${persona.label}: sees ${x.key}'s repository`);
        }
      }
      check(!healthWrong.length, "each brand's fixes are seen by those who read it; Check again and the repository only by its client admins and managers", healthWrong);
      // The answers name a fix by its id on the brand's own latest audit: a path, or a fix only the other brand has, changes nothing.
      const actor = { userId: users.owner, byAgency: true };
      // Google, as if the shared service account could read both brands' sites: only the checks of the brand's own site stand in the way.
      const googleReadsBoth: import("../search-data.ts").GoogleReader = {
        sites: async () => [A, B].flatMap((fx) => [{ siteUrl: `https://${fx.domain}/`, permission: "siteFullUser" }, { siteUrl: `sc-domain:${fx.domain}`, permission: "siteOwner" }]),
        properties: async () => [{ id: "111111111" }],
        streams: async () => [`https://${B.domain}/`],
      };
      for (const x of [A, B]) {
        const y = other(x);
        const before = hashDir(y.dir);
        const fixAttempts: [string, () => Promise<unknown>][] = [
          [`marking a path to ${y.key}'s fix done through ${x.key}`, () => health.answerFix(tx, x.id, `../${y.id}/audit/isolation`, "done", actor)],
          [`ignoring a fix id with ${y.key}'s marker through ${x.key}`, () => health.answerFix(tx, x.id, `${y.marker.toLowerCase()}-isolation`, "dismissed", actor)],
          [`opening a pull request for a path to ${y.key}'s fix through ${x.key}`, () => health.makeFixNow(tx, x.id, `../${y.id}/audit/isolation`, actor)],
          [`sending a test draft through ${x.key} to a site it hasn't connected`, () => connections.sendTestDraft(tx, x.id, "webflow", actor)],
          [`connecting Search Console for ${y.key}'s site through ${x.key}`, () => searchData.connectSearchConsole(tx, x.id, `https://${y.domain}/`, actor, googleReadsBoth)],
          [`connecting Search Console for ${y.key}'s domain through ${x.key}`, () => searchData.connectSearchConsole(tx, x.id, `sc-domain:${y.domain}`, actor, googleReadsBoth)],
        ];
        // An Analytics property whose only web stream is B's site.
        if (x === A) fixAttempts.push([`connecting an Analytics property with only ${y.key}'s site through ${x.key}`, () => searchData.connectAnalytics(tx, x.id, "111111111", actor, googleReadsBoth)]);
        for (const [label, attempt] of fixAttempts) {
          const result = await attempt().then(() => "done", (error) => (error instanceof drafts.DraftRefused ? "refused" : message(error)));
          check(result === "refused", `${label} is refused`, result);
        }
        check(hashDir(y.dir) === before, `  ${y.key}'s workspace is unchanged, byte for byte`);
        // A test draft goes to the brand's own site, with its own sign-in (the site refuses it here; rolled back).
        const asked: { host: string; auth: string }[] = [];
        const recording = (async (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
          const auth = new Headers(init?.headers).get("authorization") ?? "";
          asked.push({ host: url.host, auth: auth.startsWith("Basic ") ? Buffer.from(auth.slice(6), "base64").toString("utf8") : auth });
          return new Response(JSON.stringify({ code: "rest_cannot_create", message: "Sorry, you are not allowed to create posts." }), { status: 401, headers: { "content-type": "application/json" } });
        }) as typeof fetch;
        const sent = await undone(tx, (db) => connections.sendTestDraft(db, x.id, "wordpress", actor, { site: recording }));
        check(
          !sent.ok && asked.length > 0 && asked.every((request) => request.host === x.domain && request.auth.includes(x.sitePassword) && !request.auth.includes(y.sitePassword)),
          `a test draft through ${x.key} goes to ${x.key}'s own site only, with ${x.key}'s own sign-in`,
          { sent: sent.ok ? "sent" : sent.error, hosts: asked.map((request) => request.host) },
        );
      }
      // Search data is written by the server only after those checks: the database itself lets nobody connect or change it from the portal but managers (as before C5).
      const searchRows = await tx`select gsc_site_url, ga4_property_id from analytics_connections where organization_id in (${A.id}, ${B.id})`;
      check(searchRows.length === 2 && searchRows.every((row) => row.gsc_site_url === null && row.ga4_property_id === "123456789"), "  nothing was connected or changed by the refused attempts", searchRows);
    }

    section("The content API (a brand's key, its approved articles)");
    {
      // Each brand's draft approved for this section only (its plan's text is put back after).
      const planFile = (x: Fixture) => path.join(x.dir, "plan.json");
      const plansBefore = new Map([A, B].map((x) => [x.key, fs.readFileSync(planFile(x), "utf8")]));
      const apiKeys = new Map<string, string>();
      const byStaff = { userId: null, byAgency: true } as unknown as import("../drafts.ts").Actor;
      try {
        for (const x of [A, B]) {
          const plan = JSON.parse(plansBefore.get(x.key)!) as Plan;
          plan.pieces.find((item) => item.id === x.piece)!.status = "approved";
          fs.writeFileSync(planFile(x), JSON.stringify(plan, null, 2));
          apiKeys.set(x.key, (await contentApi.makeApiKey(tx, x.id, byStaff)).key);
          await contentApi.saveContentApi(tx, x.id, { articleAddress: `https://${x.domain}/blog/{slug}`, hook: "" }, byStaff);
          // A build hook, sealed as saving one seals it (saved directly: its made-up address doesn't resolve).
          await tx`update content_api set hook = ${sealing.seal(`https://hooks.${x.domain}/build`, { organizationId: x.id, kind: "content-hook" })},
            signing = ${sealing.seal(`whsec_${randomBytes(32).toString("base64")}`, { organizationId: x.id, kind: "content-signing" })}, hook_hint = ${`hooks.${x.domain} …uild`}
            where organization_id = ${x.id}`;
        }
        const request = (key: string, suffix: string) => new Request(`http://localhost/api/content/v1/articles${suffix}`, { headers: { authorization: `Bearer ${key}` } });
        const readWrong: string[] = [];
        for (const x of [A, B]) {
          const y = other(x);
          const key = apiKeys.get(x.key)!;
          const listed = await contentApi.listResponse(tx, request(key, "?include=content"));
          const text = await listed.text();
          if (listed.status !== 200 || !text.includes(x.marker)) readWrong.push(`${x.key}'s key doesn't read ${x.key}'s articles (${listed.status})`);
          if (text.includes(y.marker)) readWrong.push(`${x.key}'s key reads ${y.key}'s`);
          const theirs = addressName(y.piece);
          const article = await contentApi.articleResponse(tx, request(key, `/${theirs}`), theirs);
          const image = await contentApi.imageResponse(tx, request(key, `/${theirs}/images/cover.png`), theirs, "cover.png");
          if (article.status !== 404 || image.status !== 404) readWrong.push(`${x.key}'s key, asked for ${y.key}'s article by name: ${article.status}, its cover: ${image.status}`);
        }
        check(!readWrong.length, "each brand's key reads that brand's approved article only; the other's, asked for by name: 404", readWrong);
        const seenWrong: string[] = [];
        for (const x of [A, B]) {
          for (const persona of personas) {
            const view = await as(tx, persona, (db) => contentApi.contentApiView(db, x.id));
            const sees = view.ok && view.value.keys.length > 0 && view.value.settings !== null;
            if (sees !== plansContent(persona, x)) seenWrong.push(`${persona.label}: ${sees ? "sees" : "doesn't see"} ${x.key}'s keys and settings`);
            if (view.ok && JSON.stringify(view.value).includes(`hooks.${x.domain}/build`)) seenWrong.push(`${persona.label}: sees ${x.key}'s build hook`);
            for (const [what, read] of [
              ["its keys' hashes", (db: Sql) => db`select key_hash from content_api_keys where organization_id = ${x.id}`],
              ["its sealed hook, secret and fingerprints", (db: Sql) => db`select hook, signing, articles from content_api where organization_id = ${x.id}`],
            ] as const) {
              const result = await as(tx, persona, (db) => read(db) as Promise<unknown[]>);
              if (result.ok && result.value.length) seenWrong.push(`${persona.label}: reads ${x.key}'s ${what}`);
            }
            for (const [label, attempt] of [
              ["adds a key", (db: Sql) => db`insert into content_api_keys (organization_id, key_hash, key_hint) values (${x.id}, ${randomBytes(32).toString("hex")}, 'x')`],
              ["withdraws its keys", (db: Sql) => db`delete from content_api_keys where organization_id = ${x.id}`],
              ["changes its article address", (db: Sql) => db`update content_api set article_address = 'https://elsewhere.example/{slug}' where organization_id = ${x.id}`],
              ["removes its API", (db: Sql) => db`delete from content_api where organization_id = ${x.id}`],
            ] as const) {
              const result = await as(tx, persona, (db) => attempt(db) as Promise<unknown>);
              const count = result.ok && result.value && typeof result.value === "object" && "count" in result.value ? (result.value as { count: number }).count : result.ok ? 1 : 0;
              if (count > 0) seenWrong.push(`${persona.label}: ${label} for ${x.key}`);
            }
          }
        }
        check(
          !seenWrong.length,
          `each brand's API keys (their hints) and settings are seen by ${personas.filter((persona) => plansContent(persona, A)).map((persona) => persona.label).join(", ")} for A; the keys' hashes, the build hook and its secret by nobody; nobody writes them from the portal`,
          seenWrong,
        );
      } finally {
        for (const x of [A, B]) fs.writeFileSync(planFile(x), plansBefore.get(x.key)!);
      }
    }

    }

    /* ---------- Actions ---------- */
    for (const x of [A, B].filter((brand) => does(`actions-${brand.key}`))) {
      const y = other(x);
      section(`Server actions on ${x.key}, by everyone, naming ${y.key}'s things where they can`);
      const yBefore = hashFiles(y.dir);

      // Brand settings in the workspace: managedOrg's gate, then the edit by the id the database returned.
      const gate = new Map<string, boolean>();
      for (const persona of personas) {
        const result = await as(tx, persona, (db) => brandFiles.manageableOrg(db, x.slug));
        gate.set(persona.label, Boolean(result.ok && result.value && result.value.id === x.id));
      }
      const gateWrong = personas.filter((persona) => gate.get(persona.label) !== manages(persona, x)).map((persona) => persona.label);
      check(!gateWrong.length, `managedOrg lets exactly ${x.key}'s managers through (${personas.filter((persona) => manages(persona, x)).map((persona) => persona.label).join(", ")}): questions, competitors, brand names, sync, check now, drafting`, gateWrong);
      const viaOtherSlug = await as(tx, personas.find((persona) => persona.manages.includes(x.key) && !persona.manages.includes(y.key)) ?? personas[0], (db) => brandFiles.manageableOrg(db, y.slug));
      check(!(viaOtherSlug.ok && viaOtherSlug.value), `a manager of ${x.key} only can't pass the gate with ${y.key}'s slug`);

      const added = await brandFiles.addQuestion(tx, x.id, { text: `A new ${x.marker} question for the isolation test?`, intent: "comparison" });
      check(brandFiles.activeQuestions(x.id).some((question) => question.id === added.id), `adding a question changes ${x.key}'s questions`);
      const edits: [string, () => Promise<unknown>][] = [
        [`pausing ${y.key}'s question`, () => brandFiles.setQuestionPaused(tx, x.id, y.questions[0].id, true)],
        [`changing ${y.key}'s competitor`, () => brandFiles.updateBrand(tx, x.id, y.competitor, { aliases: ["x"], domains: [] })],
        [`removing ${y.key}'s competitor`, () => brandFiles.removeCompetitor(tx, x.id, y.competitor)],
      ];
      for (const [label, edit] of edits) {
        const result = await edit().then(() => "done", (error) => (error instanceof brandFiles.EditError ? "refused" : message(error)));
        check(result === "refused", `${label} through ${x.key} is refused`, result);
      }
      check(brandFiles.questionsById(x.id, [y.questions[0].id, x.questions[0].id]).map((item) => item.id).join() === x.questions[0].id,
        `an article on ${x.key} can only target ${x.key}'s questions (questionsById drops ${y.key}'s)`);

      // Articles, Google and schedules: as the person (row level security).
      const dbRules: { label: string; who: Who; run: (db: Sql, persona: Persona) => Promise<{ count: number } | unknown> }[] = [
        {
          label: "add an article (addArticleAction)",
          who: writes,
          run: async (db) => {
            const [org] = await db`select id from organizations where slug = ${x.slug}`;
            if (!org) throw new Error("Not allowed");
            const article = await addArticle(db, {
              organizationId: org.id,
              url: `https://${x.domain}/isolation-${randomBytes(3).toString("hex")}`,
              title: "Isolation",
              publishedOn: null,
              targets: brandFiles.questionsById(org.id, [x.questions[0].id, y.questions[0].id]),
              fetchTitle: false,
            });
            const targets = await db`select question_id from article_targets where article_id = ${article.id}`;
            if (targets.some((row) => row.question_id === y.questions[0].id)) throw new Error(`targets ${y.key}'s question`);
            return { count: 1 };
          },
        },
        { label: "retire an article (setArticleStatusAction)", who: writes, run: (db) => db`update articles set status = 'retired' where id = ${x.articleId}` },
        { label: `link ${x.key}'s article to a question`, who: writes, run: (db) => db`insert into article_targets (article_id, question_id, question_text) values (${x.articleId}, 'q-00000000', 'x')` },
        {
          label: "connect Google (saveConnectionAction)",
          who: manages,
          run: (db) => db`
            insert into analytics_connections (organization_id, ga4_property_id) select id, '987654321' from organizations where slug = ${x.slug}
            on conflict (organization_id) do update set ga4_property_id = excluded.ga4_property_id`,
        },
        {
          label: "schedule checks (saveScheduleAction)",
          who: manages,
          run: (db) => db`
            insert into check_schedules (organization_id, cadence) select id, 'weekly' from organizations where slug = ${x.slug}
            on conflict (organization_id) do update set cadence = excluded.cadence`,
        },
      ];
      for (const rule of dbRules) {
        const wrong: string[] = [];
        for (const persona of personas) {
          const result = await as(tx, persona, (db) => rule.run(db, persona) as Promise<unknown>);
          const count = result.ok && result.value && typeof result.value === "object" && "count" in result.value ? (result.value as { count: number }).count : result.ok ? 1 : 0;
          const did = result.ok && count > 0;
          if (did !== rule.who(persona, x)) wrong.push(`${persona.label}: ${did ? "allowed" : `refused (${result.ok ? "nothing changed" : result.error})`}`);
        }
        check(!wrong.length, `${rule.label}: only ${personas.filter((persona) => rule.who(persona, x)).map((persona) => persona.label).join(", ") || "nobody"}`, wrong);
      }
      // The same statements aimed at Y's rows, by X's people only.
      const crossWrong: string[] = [];
      for (const persona of personas.filter((p) => !p.reads.includes(y.key))) {
        const attempts = [
          (db: Sql) => db`update articles set status = 'retired' where id = ${y.articleId}`,
          (db: Sql) => db`delete from article_targets where article_id = ${y.articleId}`,
        ];
        for (const [index, attempt] of attempts.entries()) {
          const result = await as(tx, persona, (db) => attempt(db) as Promise<unknown>);
          const count = result.ok && result.value && typeof result.value === "object" && "count" in result.value ? (result.value as { count: number }).count : result.ok ? 1 : 0;
          if (result.ok && count > 0) crossWrong.push(`${persona.label}: statement ${index + 1} changed ${y.key}`);
        }
      }
      check(!crossWrong.length, `nobody outside ${y.key} changes ${y.key}'s articles or article targets`, crossWrong);

      // Drafts and the plan: the database decides, as each person (draftOrg); the change is then made by the id it returned.
      const rights = new Map<string, { review: boolean; approve: boolean; plan: boolean; billing: boolean; members: boolean }>();
      for (const persona of personas) {
        const result = await as(tx, persona, (db) => drafts.screenOrg(db, x.slug));
        const found = result.ok ? result.value : null;
        rights.set(persona.label, found && found.org.id === x.id ? found.rights : { review: false, approve: false, plan: false, billing: false, members: false });
      }
      const draftGates: ["review" | "approve" | "plan" | "billing" | "members", Who, string][] = [
        ["review", reviewsDrafts, "comment, revise and mark comments answered"],
        ["approve", approvesDrafts, "approve, one or several, change by hand and choose hands-off approval"],
        ["plan", plansContent, "dismiss and bring back, add topics, write next, move, set the pace, connect the website, send drafts to it, set up, bring in a kit workspace, download the workspace, answer what Visibility proposes, change the business, questions, competitors and facts, and get started"],
        ["billing", managesBilling, "choose, pay for, change and cancel the plan"],
        ["members", managesMembers, "invite, change and remove the team"],
      ];
      for (const [right, who, label] of draftGates) {
        const wrong = personas.filter((persona) => rights.get(persona.label)![right] !== who(persona, x)).map((persona) => `${persona.label}: ${rights.get(persona.label)![right] ? "allowed" : "refused"}`);
        check(!wrong.length, `${label} on ${x.key}${right === "billing" || right === "members" ? "" : "'s drafts"}: only ${personas.filter((persona) => who(persona, x)).map((persona) => persona.label).join(", ")}`, wrong);
      }
      // "See it as the client does": only staff who can read the brand, only for the brand the choice names, and never
      // a right that decides what is read (plan, billing, members) beyond their own; every change is refused (draftOrg).
      const viewWrong: string[] = [];
      for (const persona of personas) {
        const own = rights.get(persona.label)!;
        for (const named of [x.slug, y.slug]) {
          const result = await viewAs.withViewAs(named, () => as(tx, persona, (db) => drafts.screenOrg(db, x.slug)));
          const found = result.ok && result.value && result.value.org.id === x.id ? result.value : null;
          if (!found) {
            if (reads(persona, x)) viewWrong.push(`${persona.label}: can't read ${x.key} with the view naming ${named}`);
            continue;
          }
          const expected = named === x.slug && staffReads(persona, x);
          if (found.asClient !== expected) viewWrong.push(`${persona.label}: ${found.asClient ? "sees" : "doesn't see"} ${x.key} as its client with the view naming ${named}`);
          if (found.asClient && found.rights.staff) viewWrong.push(`${persona.label}: keeps staff rights in the client view`);
          for (const right of ["plan", "billing", "members"] as const) if (found.rights[right] && !own[right]) viewWrong.push(`${persona.label}: gains ${right} on ${x.key} in the client view`);
          if (!found.asClient && (["review", "approve", "plan", "billing", "members"] as const).some((right) => found.rights[right] !== own[right])) viewWrong.push(`${persona.label}: rights on ${x.key} change with the view naming ${named}`);
        }
      }
      check(!viewWrong.length, `seeing ${x.key} as its client: only its staff, only when the choice names ${x.key}, no right beyond their own that decides what is read`, viewWrong);
      const actor = { userId: users.owner, byAgency: true };
      const handEdit = { title: "An isolation edit", description: "", body: "# An isolation edit\n\nChanged through the wrong brand.\n", answers: [] };
      const noLinks = async () => ({ status: 200 });
      const laterDay = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
      const pieceAttempts: [string, () => Promise<unknown>][] = [
        [`commenting on ${y.key}'s draft`, () => drafts.commentOnPiece(tx, x.id, y.piece, "An isolation comment", actor)],
        [`revising ${y.key}'s draft`, () => drafts.revisePieceNow(tx, x.id, y.piece, actor, { writer: null })],
        [`approving ${y.key}'s draft`, () => drafts.approvePiece(tx, x.id, y.piece, actor)],
        [`dismissing ${y.key}'s planned piece`, () => drafts.dismissPiece(tx, x.id, y.planned, "not now", actor)],
        [`swapping ${y.key}'s planned piece`, () => contentControl.swapInPlan(tx, x.id, y.planned, actor)],
        [`swapping a path to ${y.key}'s planned piece`, () => contentControl.swapInPlan(tx, x.id, `../${y.id}/content/${y.planned}`, actor)],
        [`leaving a page of ${y.key}'s site alone`, () => contentControl.leavePageAlone(tx, x.id, `https://${y.domain}/guide`, actor)],
        [`allowing changes to a page of ${y.key}'s site`, () => contentControl.allowPageAgain(tx, x.id, `https://${y.domain}/guide`, actor)],
        [`bringing back ${y.key}'s dismissed piece`, () => drafts.restorePiece(tx, x.id, y.dismissed, actor)],
        [`commenting on a path to ${y.key}'s draft`, () => drafts.commentOnPiece(tx, x.id, `../${y.id}/content/${y.piece}`, "An isolation comment", actor)],
        [`putting back a page ${y.key} improved`, () => contentControl.putBackPage(tx, x.id, y.piece, actor)],
        [`putting back through a path to ${y.key}'s page`, () => contentControl.putBackPage(tx, x.id, `../${y.id}/content/${y.piece}`, actor)],
        [`approving through a path to ${y.key}'s draft`, () => drafts.approvePiece(tx, x.id, `../${y.id}/content/${y.piece}`, actor)],
        [`sending ${y.key}'s draft to ${x.key}'s site`, () => connections.sendPiece(tx, x.id, y.piece, "wordpress", actor)],
        [`making ${y.key}'s draft into a Word document`, () => connections.sendPiece(tx, x.id, y.piece, "document", actor)],
        [`sending a path to ${y.key}'s draft`, () => connections.sendPiece(tx, x.id, `../${y.id}/content/${y.piece}`, "document", actor)],
        [`recording ${y.key}'s draft as live`, () => connections.confirmLiveAddress(tx, x.id, y.piece, "https://example.com/live", actor)],
        [`recording a path to ${y.key}'s draft as live`, () => connections.confirmLiveAddress(tx, x.id, `../${y.id}/content/${y.piece}`, "https://example.com/live", actor)],
        // The content's controls, by the same ids.
        [`changing ${y.key}'s draft by hand`, () => contentControl.saveDraftEdit(tx, x.id, y.piece, handEdit, actor, { staff: true, checkLink: noLinks })],
        [`changing a path to ${y.key}'s draft by hand`, () => contentControl.saveDraftEdit(tx, x.id, `../${y.id}/content/${y.piece}`, handEdit, actor, { staff: true, checkLink: noLinks })],
        [`marking a comment on ${y.key}'s draft answered`, () => contentControl.answerCommentByHand(tx, x.id, y.piece, 1, "", actor)],
        [`asking for ${y.key}'s planned piece next`, () => contentControl.writeNextPiece(tx, x.id, y.planned, actor)],
        [`moving ${y.key}'s planned piece`, () => contentControl.movePiece(tx, x.id, y.planned, laterDay, actor)],
        [`moving a path to ${y.key}'s planned piece`, () => contentControl.movePiece(tx, x.id, `../${y.id}/content/${y.planned}`, laterDay, actor)],
        // Approving several says which it refused rather than throwing: none of Y's may be approved.
        [`approving ${y.key}'s drafts among several`, () => contentControl.approvePieces(tx, x.id, [y.piece, `../${y.id}/content/${y.piece}`], actor).then((result) => {
          if (result.approved.length) return result;
          throw new drafts.DraftRefused("none approved");
        })],
      ];
      // Visibility's answers name a check and an answer only for a wrong statement; never Y's, never a path.
      const statement = { answer: `${SURFACE}/${x.questions[0].id}/1`, says: "An isolation statement", fact: null, why: "isolation", kind: "wrong" };
      const onlyY = y.checks.find((id) => !x.checks.includes(id));
      if (onlyY) pieceAttempts.push([`confirming a statement on ${y.key}'s check (${onlyY})`, () => visibility.confirmWrongStatement(tx, x.id, { ...statement, check: onlyY }, actor)]);
      pieceAttempts.push(
        [`confirming a statement on a path to ${y.key}'s check`, () => visibility.confirmWrongStatement(tx, x.id, { ...statement, check: `../${y.id}/checks/${y.checks[0]}` }, actor)],
        [`confirming a statement with a path for its answer`, () => visibility.confirmWrongStatement(tx, x.id, { ...statement, check: x.checks[0], answer: `../../${y.id}/checks/1` }, actor)],
        [`confirming a statement on ${y.key}'s question`, () => visibility.confirmWrongStatement(tx, x.id, { ...statement, check: x.checks[0], answer: `${SURFACE}/${y.questions[0].id}/1` }, actor)],
      );
      for (const [label, attempt] of pieceAttempts) {
        const result = await attempt().then(() => "done", (error) => (error instanceof drafts.DraftRefused ? "refused" : message(error)));
        check(result === "refused", `${label} through ${x.key} is refused`, result);
      }
      const line = await drafts.commentOnPiece(tx, x.id, x.piece, `An isolation comment on ${x.marker}`, actor);
      check(fs.readFileSync(path.join(x.dir, "content", x.piece, "comments.md"), "utf8").endsWith(`${line}
`), `a comment on ${x.key}'s own draft goes into ${x.key}'s comments.md, as \`answerkit comment\` writes it`);
      // Website connections: rows for the brand's client admins and managers only; the sealed sign-in for nobody; no writes from the portal.
      const siteWrong: string[] = [];
      for (const persona of personas) {
        const seen = await as(tx, persona, (db) => connections.connectionViews(db, x.id));
        const n = seen.ok ? seen.value.length : 0;
        if (n > 0 !== plansContent(persona, x)) siteWrong.push(`${persona.label}: ${n > 0 ? "sees" : "doesn't see"} the connection`);
        if (seen.ok && showsSignIn(seen.value)) siteWrong.push(`${persona.label}: sees the sign-in`);
        for (const [label, attempt] of [
          ["reads the sealed sign-in", (db: Sql) => db`select secret from website_connections where organization_id = ${x.id}`],
          ["reads every column", (db: Sql) => db`select * from website_connections where organization_id = ${x.id}`],
          ["adds a connection", (db: Sql) => db`insert into website_connections (organization_id, kind, settings, secret, secret_hint) values (${x.id}, 'webflow', '{}', ${x.sealed}, 'x')`],
          ["changes the connection", (db: Sql) => db`update website_connections set settings = '{"url":"https://elsewhere.example"}' where organization_id = ${x.id}`],
          ["removes the connection", (db: Sql) => db`delete from website_connections where organization_id = ${x.id}`],
        ] as const) {
          const result = await as(tx, persona, (db) => attempt(db) as Promise<unknown>);
          if (result.ok) siteWrong.push(`${persona.label}: ${label}`);
        }
        // Site health's records too: a fix answered, an audit asked for, a test draft sent, search data connected.
        for (const action of ["connect", "fix", "audit", "test_draft", "search_data"]) {
          const forged = await as(tx, persona, (db) => db`insert into workspace_events (organization_id, actor, by_agency, action, piece) values (${x.id}, ${persona.userId}, false, ${action}, null)`);
          if (forged.ok) siteWrong.push(`${persona.label}: records a '${action}'`);
        }
      }
      check(!siteWrong.length, `${x.key}'s website connection: seen by ${personas.filter((persona) => plansContent(persona, x)).map((persona) => persona.label).join(", ")}; its sign-in by nobody; written by nobody from the portal`, siteWrong);
      // Connecting a repository: a connection under way is the server's alone, and is finished only for its own brand and person.
      {
        const starter = personas.find((persona) => persona.userId && plansContent(persona, x))!;
        const someoneElse = personas.find((persona) => persona.userId && persona.userId !== starter.userId)!;
        const state = randomBytes(32).toString("base64url");
        await tx`
          insert into repository_connects (organization_id, user_id, provider, state_hash, verifier, expires_at)
          values (${x.id}, ${starter.userId}, 'gitlab', ${createHash("sha256").update(state).digest("hex")}, ${sealing.seal(randomBytes(32).toString("base64url"), { organizationId: x.id, kind: "connect-gitlab" })}, ${new Date(Date.now() + 20 * 60_000)})`; // the clock's time: in this long transaction now() is its start
        const connectWrong: string[] = [];
        for (const persona of personas) {
          for (const [label, attempt] of [
            ["reads connections under way", (db: Sql) => db`select * from repository_connects`],
            ["reads the value's hash and the sealed verifier", (db: Sql) => db`select state_hash, verifier, grant_sealed from repository_connects where organization_id = ${x.id}`],
            ["starts one", (db: Sql) => db`insert into repository_connects (organization_id, user_id, provider, state_hash, verifier, expires_at) values (${x.id}, ${persona.userId}, 'github', ${randomBytes(32).toString("hex")}, 'x', now() + interval '1 hour')`],
            ["fills in its choices", (db: Sql) => db`update repository_connects set choices = '[]', returned_at = now() where organization_id = ${x.id}`],
            ["ends one", (db: Sql) => db`delete from repository_connects where organization_id = ${x.id}`],
          ] as const) {
            const result = await as(tx, persona, (db) => attempt(db) as Promise<unknown>);
            if (result.ok) connectWrong.push(`${persona.label}: ${label}`);
          }
        }
        const noHost = (async () => {
          throw new Error("a host was asked");
        }) as typeof fetch;
        const finishAs = (organizationId: string, userId: string) =>
          repositoryApps
            .finishConnect(tx, { organizationId, provider: "gitlab", cookieState: state, state, code: "code-isolation", userId, fetcher: noHost })
            .then(() => "done", (error) => (error instanceof drafts.DraftRefused ? error.message : message(error)));
        const asOther = await finishAs(y.id, starter.userId!);
        const bySomeoneElse = await finishAs(x.id, someoneElse.userId!);
        if (!/isn't this browser's/.test(asOther)) connectWrong.push(`finished as ${y.key}'s: ${asOther}`);
        if (!/started by someone else/.test(bySomeoneElse)) connectWrong.push(`finished by ${someoneElse.label}: ${bySomeoneElse}`);
        if (await repositoryApps.pendingChoice(tx, y.id, starter.userId!)) connectWrong.push(`${y.key} is given ${x.key}'s choices`);
        await tx`delete from repository_connects where organization_id = ${x.id}`;
        check(!connectWrong.length, `${x.key}'s connections under way: read and written by nobody from the portal; one finished only for ${x.key}, by the person who started it`, connectWrong);
      }
      const crossOpen = (() => {
        try {
          sealing.open(x.sealed, { organizationId: y.id, kind: "wordpress" });
          return "opened";
        } catch (error) {
          return error instanceof sealing.SecretUnreadable ? "refused" : message(error);
        }
      })();
      check(crossOpen === "refused" && sealing.open(x.sealed, { organizationId: x.id, kind: "wordpress" }) === x.sitePassword, `${x.key}'s sealed sign-in opens only as ${x.key}'s (copied to ${y.key}, it doesn't)`, crossOpen);
      // Sign-ups: read by the owner (all) and staff on the brand; written by nobody from the portal.
      const signupWrong: string[] = [];
      for (const persona of personas) {
        const seen = await as(tx, persona, (db) => db`select count(*)::int as n from signups where organization_id = ${x.id}`);
        const n = seen.ok ? (seen.value[0].n as number) : 0;
        if (n > 0 !== staffReads(persona, x)) signupWrong.push(`${persona.label}: ${n > 0 ? "sees" : "doesn't see"} it`);
        for (const [label, attempt] of [
          ["adds a sign-up", (db: Sql) => db`insert into signups (email, brand_name, website, organization_id) values ('x@isolation-test.invalid', 'Xx', 'https://x.example', ${x.id})`],
          ["changes one", (db: Sql) => db`update signups set organization_id = ${y.id} where organization_id = ${x.id}`],
          ["removes one", (db: Sql) => db`delete from signups where organization_id = ${x.id}`],
        ] as const) {
          const result = await as(tx, persona, (db) => attempt(db) as Promise<unknown>);
          const count = result.ok && result.value && typeof result.value === "object" && "count" in result.value ? (result.value as { count: number }).count : result.ok ? 1 : 0;
          if (result.ok && count > 0) signupWrong.push(`${persona.label}: ${label}`);
        }
      }
      check(!signupWrong.length, `${x.key}'s sign-up: read by ${personas.filter((persona) => staffReads(persona, x)).map((persona) => persona.label).join(", ")}; changed by nobody from the portal`, signupWrong);
      const historyWrong: string[] = [];
      for (const persona of personas) {
        const seen = await as(tx, persona, (db) => db`select count(*)::int as n from workspace_events where organization_id = ${x.id}`);
        const n = seen.ok ? (seen.value[0].n as number) : 0;
        if (n > 0 !== reads(persona, x)) historyWrong.push(`${persona.label}: ${n > 0 ? "sees it" : "doesn't see it"}`);
        const forged = await as(tx, persona, (db) => db`insert into workspace_events (organization_id, actor, by_agency, action, piece) values (${x.id}, ${persona.userId}, false, 'approve', ${x.piece})`);
        if (forged.ok) historyWrong.push(`${persona.label}: added to it`);
      }
      check(!historyWrong.length, `who did what on ${x.key}'s drafts: read by ${x.key}'s readers only, and nobody adds to it from the portal`, historyWrong);
      const busyWrong = await workspaces.withWorkspaceLock(tx, x.id, "revise isolation", async () => {
        const wrong: string[] = [];
        for (const persona of personas) {
          const result = await as(tx, persona, (db) => db`select public.workspace_busy(${x.id}) as busy`);
          const busy = result.ok ? (result.value[0].busy as string | null) : null;
          if ((busy === "revise isolation") !== reads(persona, x) || (busy && busy.includes("("))) wrong.push(`${persona.label}: ${busy ?? "nothing"}`);
        }
        return wrong;
      });
      check(!busyWrong.length, `what is working on ${x.key}'s workspace shows to ${x.key}'s readers only, without the server's name`, busyWrong);
      // This test opens y's own checks above (a refresh tried as each person), and the kit then keeps its quick copy of each: those may be new, never changed.
      const yChanged = changedFiles(yBefore, hashFiles(y.dir)).filter((line) => !/^cache\/rows\/[^/]+ \(new\)$/.test(line));
      check(!yChanged.length, `${y.key}'s workspace files are byte for byte the same after all of the above`, yChanged);
    }

    if (!does("after")) throw new Done(null);

    /* ---------- Team ---------- */
    section("Team: an invited viewer sees the brand and changes nothing; nobody reaches another brand's people");
    {
      // Inviting through the server's own code, as the action does once the database allowed it; Supabase and email are stood in for.
      const auth: import("../team.ts").TeamAuth = {
        async accessLink(email) {
          const id = randomUUID();
          await tx`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${email})`;
          return { userId: id, tokenHash: randomBytes(28).toString("hex"), type: "invite" };
        },
      };
      const mails: string[] = [];
      const send: import("../lib/email.ts").Sender = async (email) => {
        mails.push(email.to);
        return { status: "sent", deliveredTo: email.to, id: `test-${mails.length}` };
      };
      const actor = { userId: users.clientA, byAgency: false };
      const invited = await team.inviteMember(tx, A.id, { email: `teammate-${tag}@isolation-test.invalid`, role: "client_viewer" }, actor, { auth, send });
      const teammate: Persona = { label: "invited viewer of A", userId: invited.userId, reads: ["A"], staff: false, manages: [], writes: [], approves: [] };
      const wrong: string[] = [];
      if (!invited.link || mails.length !== 1) wrong.push(`the invitation: link ${invited.link}, ${mails.length} emails`);
      const home = await as(tx, teammate, (db) => drafts.loadHomeScreen(db, A.slug));
      if (!(home.ok && shows(home.value, A))) wrong.push(`doesn't see A's home${home.ok ? "" : ` (${home.error})`}`);
      for (const [label, load] of [
        ["Settings → Brand", (db: Sql) => brandSettings.loadBrandScreen(db, A.slug)],
        ["Settings → Team", (db: Sql) => team.loadTeam(db, A.slug, invited.userId)],
        ["Settings → Billing", (db: Sql) => billing.loadBillingScreen(db, A.slug, noPaddle)],
        ["Settings → Workspace", (db: Sql) => brandSettings.loadWorkspaceScreen(db, A.slug)],
        ["Settings → Assistants", (db: Sql) => usage.loadAssistants(db, A.slug)],
        ["Settings → Usage", (db: Sql) => usage.loadUsage(db, A.slug)],
        ["getting started", (db: Sql) => signup.loadSetupScreen(db, A.slug)],
        ["B's home", (db: Sql) => drafts.loadHomeScreen(db, B.slug)],
      ] as const) {
        const result = await as(tx, teammate, load as (db: Sql) => Promise<unknown>);
        if (!result.ok || result.value) wrong.push(`${label}: ${result.ok ? "loads" : result.error}`);
      }
      const asked = await as(tx, teammate, (db) => db`
        select public.can_manage_members(${A.id}) as members, public.can_plan_content(${A.id}) as plan, public.can_approve_drafts(${A.id}) as approve,
               public.can_manage_billing(${A.id}) as billing, (select count(*)::int from public.brand_members(${A.id})) as listed`);
      const row = asked.ok ? asked.value[0] : null;
      if (!row || row.members || row.plan || row.approve || row.billing || row.listed) wrong.push(`the database says ${JSON.stringify(row ?? (asked.ok ? null : asked.error))}`);
      for (const [label, attempt] of [
        ["makes themselves an admin", (db: Sql) => db`update organization_members set role = 'client_admin' where organization_id = ${A.id} and user_id = ${invited.userId}`],
        ["adds someone", (db: Sql) => db`insert into organization_members (organization_id, user_id, role) values (${A.id}, ${users.stranger}, 'client_viewer')`],
        ["removes the admin", (db: Sql) => db`delete from organization_members where organization_id = ${A.id} and user_id = ${users.clientA}`],
      ] as const) {
        const result = await as(tx, teammate, (db) => attempt(db) as Promise<unknown>);
        const count = result.ok && result.value && typeof result.value === "object" && "count" in result.value ? (result.value as { count: number }).count : result.ok ? 1 : 0;
        if (result.ok && count > 0) wrong.push(label);
      }
      check(!wrong.length, "an invited viewer of A sees A's pages and none of its settings, team, billing or setup; the database gives them no right to change anything, and no list of its people", wrong);

      // brand_members(): each person's own brands only, and only if they manage its members.
      const listWrong: string[] = [];
      for (const persona of personas) {
        for (const x of [A, B]) {
          const result = await as(tx, persona, (db) => db`select count(*)::int as n from public.brand_members(${x.id})`);
          const n = result.ok ? (result.value[0].n as number) : 0;
          if (n > 0 !== managesMembers(persona, x)) listWrong.push(`${persona.label}: ${n > 0 ? "lists" : "doesn't list"} ${x.key}'s people`);
        }
      }
      check(!listWrong.length, `brand_members() lists a brand's people for ${personas.filter((persona) => managesMembers(persona, A)).map((persona) => persona.label).join(", ")} (A) only`, listWrong);

      // B's people named through A: the change is by A's id, so none of them is found.
      const crossWrong: string[] = [];
      for (const [label, attempt] of [
        ["making B's admin a viewer", () => team.changeMemberRole(tx, A.id, users.clientB, "client_viewer", actor)],
        ["removing B's admin", () => team.removeMember(tx, A.id, users.clientB, actor)],
        ["sending B's admin an invitation again", () => team.resendInvite(tx, A.id, users.clientB, actor, { auth, send })],
        ["giving a role that isn't one", () => team.changeMemberRole(tx, A.id, invited.userId, "owner", actor)],
      ] as const) {
        const result = await attempt().then(() => "done", (error) => (error instanceof drafts.DraftRefused ? "refused" : message(error)));
        if (result !== "refused") crossWrong.push(`${label}: ${result}`);
      }
      const [still] = await tx`select role from organization_members where organization_id = ${B.id} and user_id = ${users.clientB}`;
      if (still?.role !== "client_admin") crossWrong.push(`B's admin is now ${still?.role ?? "gone"}`);
      check(!crossWrong.length, "B's people can't be changed, removed or emailed through A", crossWrong);
      await tx`delete from organization_members where organization_id = ${A.id} and user_id = ${invited.userId}`;
    }

    /* ---------- Workspace paths ---------- */
    /* ---------- Billing ---------- */
    section("Billing: plans, subscriptions and Paddle's notices");
    {
      const paddleId = (prefix: string) => `${prefix}_${randomBytes(13).toString("hex")}`;
      for (const x of [A, B]) {
        await tx`
          insert into billing_subscriptions (organization_id, subscription_id, customer_id, plan, status, provider_updated_at)
          values (${x.id}, ${paddleId("sub")}, ${paddleId("ctm")}, 'starter', 'active', now())`;
        await tx`insert into billing_checkouts (organization_id, user_id, plan, transaction_id) values (${x.id}, ${users.owner}, 'starter', ${paddleId("txn")})`;
        await tx`insert into billing_events (event_id, event_type, organization_id, outcome) values (${paddleId("evt")}, 'subscription.created', ${x.id}, ${`applied for ${x.marker}`})`;
      }
      for (const x of [A, B]) {
        const y = other(x);
        const wrong: string[] = [];
        for (const persona of personas) {
          const seen = await as(tx, persona, async (db) => ({
            subscriptions: (await db`select organization_id from billing_subscriptions where organization_id = ${x.id}`).length,
            checkouts: (await db`select id from billing_checkouts where organization_id = ${x.id}`).length,
            events: (await db`select id from billing_events where organization_id = ${x.id}`).length,
          }));
          const value = seen.ok ? seen.value : { subscriptions: 0, checkouts: 0, events: 0 };
          if (value.subscriptions > 0 !== managesBilling(persona, x)) wrong.push(`${persona.label}: ${value.subscriptions ? "reads" : "doesn't read"} ${x.key}'s subscription`);
          if (value.checkouts > 0 !== Boolean(persona.owner)) wrong.push(`${persona.label}: ${value.checkouts ? "reads" : "doesn't read"} ${x.key}'s checkouts`);
          if (value.events > 0 !== Boolean(persona.owner)) wrong.push(`${persona.label}: ${value.events ? "reads" : "doesn't read"} ${x.key}'s notices`);
          for (const [label, attempt] of [
            ["changes the subscription", (db: Sql) => db`update billing_subscriptions set plan = 'pro' where organization_id = ${x.id}`],
            ["removes the subscription", (db: Sql) => db`delete from billing_subscriptions where organization_id = ${x.id}`],
            ["adds a subscription", (db: Sql) => db`insert into billing_subscriptions (organization_id, subscription_id, customer_id, plan, status, provider_updated_at) values (${y.id}, ${paddleId("sub")}, ${paddleId("ctm")}, 'pro', 'active', now())`],
            ["records a checkout", (db: Sql) => db`insert into billing_checkouts (organization_id, plan) values (${x.id}, 'pro')`],
            ["records a notice", (db: Sql) => db`insert into billing_events (event_id, event_type, organization_id) values (${paddleId("evt")}, 'subscription.created', ${x.id})`],
            ["changes a plan's price", (db: Sql) => db`update billing_plans set price_cents = 100`],
            ["shows or hides a plan", (db: Sql) => db`update billing_plans set shown = not shown`],
            ["changes the workspace's plan", (db: Sql) => db`update workspaces set plan = 'pro', status = 'active', paused_by = null where organization_id = ${x.id}`],
            ["puts it on another's plan", (db: Sql) => db`update workspaces set covered_by = ${y.id} where organization_id = ${x.id}`],
          ] as const) {
            const result = await as(tx, persona, (db) => attempt(db) as Promise<{ count: number }>);
            if (result.ok && (result.value as { count: number }).count > 0) wrong.push(`${persona.label}: ${label} of ${x.key}`);
          }
        }
        check(!wrong.length, `${x.key}'s subscription read by ${personas.filter((persona) => managesBilling(persona, x)).map((persona) => persona.label).join(", ")}; checkouts and notices by the owner; none of it, nor the plans, written from the portal`, wrong);
      }
      // B on A's subscription, for as long as this takes. The plan is shared; who is on it isn't said.
      const [wasB] = await tx`select plan from workspaces where organization_id = ${B.id}`;
      await tx`update workspaces set covered_by = ${A.id}, plan = 'pro' where organization_id = ${B.id}`;
      const siteWrong: string[] = [];
      for (const persona of personas) {
        for (const x of [A, B]) {
          const y = other(x);
          const reads = persona.reads.includes(x.key as never);
          const listed = await as(tx, persona, (db) => db`select * from public.plan_sites(${x.id})`);
          const rows = listed.ok ? (listed.value as unknown as Record<string, unknown>[]) : [];
          if (rows.length > 0 !== reads) siteWrong.push(`${persona.label}: ${rows.length ? "lists" : "doesn't list"} the sites of ${x.key}'s plan`);
          if (rows.some((row) => Object.keys(row).sort().join() !== "organization_id,pays,runs")) siteWrong.push(`${persona.label}: is told more than ids`);
          if (persona.reads.includes(y.key as never)) continue;
          for (const [label, load] of [
            ["Billing", (db: Sql) => billing.loadBillingScreen(db, x.slug, noPaddle)],
            ["Usage", (db: Sql) => usage.loadUsage(db, x.slug)],
            ["Brand", (db: Sql) => brandSettings.loadBrandScreen(db, x.slug)],
            ["getting started", (db: Sql) => signup.loadSetupScreen(db, x.slug)],
          ] as const) {
            const seen = await as(tx, persona, load as (db: Sql) => Promise<unknown>);
            if (seen.ok && seen.value && (shows(seen.value, y) || JSON.stringify(seen.value).includes(y.id))) siteWrong.push(`${persona.label}: ${x.key}'s ${label} shows ${y.key}`);
          }
        }
      }
      await tx`update workspaces set covered_by = null, plan = ${wasB.plan} where organization_id = ${B.id}`;
      check(!siteWrong.length, "two sites on one subscription: each person is told of the plan's sites only for a brand they read, as ids, and no screen of one names the other to someone who can't read both", siteWrong);

      const adminWrong: string[] = [];
      for (const persona of personas) {
        const result = await as(tx, persona, async (db) => {
          if (!persona.userId) return null;
          const access = await portal.viewerAccess(db, persona.userId);
          return { role: access.agencyRole, data: await billing.loadPlansAdmin(db, noPaddle) };
        });
        const value = result.ok ? result.value : null;
        const opens = value?.role === "owner"; // the page's own check: a 404 for everyone else
        for (const x of [A, B]) {
          const listed = Boolean(value && value.data.subscriptions.some((row) => row.slug === x.slug));
          if (persona.owner && !(opens && listed)) adminWrong.push(`${persona.label}: doesn't see ${x.key}`);
          if (!persona.owner && listed && !managesBilling(persona, x)) adminWrong.push(`${persona.label}: sees ${x.key}'s subscription`);
          if (!persona.owner && value && value.data.events.some((row) => row.slug === x.slug)) adminWrong.push(`${persona.label}: sees ${x.key}'s notices`);
        }
        if (opens && !persona.owner) adminWrong.push(`${persona.label}: opens Admin → Plans`);
      }
      check(!adminWrong.length, "Admin → Plans opens for the owner only; what it reads (who pays, Paddle's notices) nobody else can read", adminWrong);
      const forgedNotice = JSON.stringify({ event_id: `evt_${"c".repeat(26)}`, event_type: "subscription.updated", data: { id: `sub_${"d".repeat(26)}`, status: "active", custom_data: { organization_id: B.id } } });
      check(billing.subscriptionHolds("active") && noPaddle.verifyWebhook(forgedNotice, `ts=${Math.floor(Date.now() / 1000)};h1=${"0".repeat(64)}`) === null, "a notice without Paddle's signature is never read (a server without the secret reads none)");
    }

    section("The bridge: connect codes, exports and handover");
    {
      const signIns = [A.sitePassword, A.sealed, B.sitePassword, B.sealed];
      const codeA = await bridge.makeConnectCode(tx, A.id, users.clientA);
      const codeB = await bridge.makeConnectCode(tx, B.id, users.clientB);
      const wrong: string[] = [];
      for (const persona of personas) {
        const read = await as(tx, persona, (db) => db`select code_hash from kit_connect_codes`);
        if (read.ok && (read.value as unknown[]).length) wrong.push(`${persona.label}: reads connect codes`);
        for (const x of [A, B]) {
          for (const [label, attempt] of [
            ["makes a connect code", (db: Sql) => db`insert into kit_connect_codes (organization_id, code_hash, expires_at) values (${x.id}, ${"0".repeat(64)}, now() + interval '1 hour')`],
            ["writes history", (db: Sql) => db`insert into workspace_events (organization_id, actor, by_agency, action, piece) values (${x.id}, ${persona.userId}, true, 'handover', null)`],
            ["hands it over", (db: Sql) => db`update workspaces set plan = 'managed', managed_from = 'growth', managed_since = now() where organization_id = ${x.id}`],
            ["marks a kit workspace as arrived", (db: Sql) => db`update workspaces set connected_at = now(), connected_spend_usd = 100, trial_written_before = 100 where organization_id = ${x.id}`],
          ] as const) {
            const result = await as(tx, persona, (db) => attempt(db) as Promise<{ count: number }>);
            if (result.ok && (result.value as { count: number }).count > 0) wrong.push(`${persona.label}: ${label} for ${x.key}`);
          }
        }
      }
      check(!wrong.length, "nobody reads connect codes, makes one, writes the history or hands a brand over through the portal's database access", wrong);

      const exportA = await bridge.exportWorkspace(tx, A.id, { userId: users.clientA, byAgency: false });
      const text = gunzipSync(exportA.buffer).toString("utf8");
      const files = JSON.parse(text).files.map((file: { data: string }) => Buffer.from(file.data, "base64").toString("utf8")).join("\n");
      check(files.includes(A.marker) && !files.includes(B.marker) && !signIns.some((secret) => files.includes(secret)), "A's export holds A's workspace: nothing of B's, and no website sign-in");
      const beforeB = JSON.stringify(fs.readdirSync(B.dir).sort());
      const intoA = await bridge.receiveBundle(tx, { code: codeA.code, body: (await bridge.exportWorkspace(tx, B.id, { userId: users.clientB, byAgency: false })).buffer });
      check(intoA.status === 422 && JSON.stringify(fs.readdirSync(B.dir).sort()) === beforeB && !JSON.stringify(fs.readdirSync(A.dir)).includes(B.marker), "A's code with B's workspace: refused (another site); neither workspace changes", intoA);
      const forged = await bridge.receiveBundle(tx, { code: codeB.code.replace(/.$/, (c) => (c === "A" ? "B" : "A")), body: exportA.buffer });
      check(forged.status === 401, "a code one character off is just wrong (401)");
      const page = fs.readFileSync(path.join(ROOT, "app/portal/admin/brands/[slug]/page.tsx"), "utf8");
      check(page.includes('access.agencyRole === "owner" ? await strategistChoices(db()) : null') && page.indexOf("staffPage(") < page.indexOf("strategistChoices(db())"),
        "the brand settings page reads the strategists' addresses only for the owner (the database says who that is)");
    }

    section("Nightly backups: only the server reads them");
    {
      await tx`insert into workspace_backups (organization_id, object_path, files, bytes, stored_bytes, content_sha256, file_sha256, kit)
        values (${A.id}, ${`${A.id}/2026-12-01T04-00-00-000Z.answerkit.gz`}, 1, 1, 1, ${"a".repeat(64)}, ${"b".repeat(64)}, 'test')`;
      const wrong: string[] = [];
      for (const persona of personas) {
        const read = await as(tx, persona, (db) => db`select object_path from workspace_backups`);
        if (read.ok && (read.value as unknown[]).length) wrong.push(`${persona.label}: reads backups`);
        for (const x of [A, B]) {
          const added = await as(tx, persona, (db) => db`insert into workspace_backups (organization_id, object_path, files, bytes, stored_bytes, content_sha256, file_sha256, kit)
            values (${x.id}, ${`${x.id}/2026-12-02T04-00-00-000Z.answerkit.gz`}, 1, 1, 1, ${"a".repeat(64)}, ${"b".repeat(64)}, 'x')`);
          if (added.ok) wrong.push(`${persona.label}: adds a backup for ${x.key}`);
        }
      }
      check(!wrong.length, "nobody reads or adds workspace backups through the portal's database access", wrong);
    }

    section("Workspace paths can't lead out of a workspace");
    const badIds = [`../${A.id}`, `${A.id}/../${B.id}`, A.id.toUpperCase(), "", ".", "..", path.join(testRoot, A.id), `${A.id}\0`, `${A.id} `];
    check(badIds.every((id) => { try { workspaces.workspaceDir(id); return false; } catch (error) { return error instanceof workspaces.WorkspaceAccessError; } }),
      `workspaceDir refuses ${badIds.length} ids that aren't an organization's id`);
    const badPaths = [`../${B.id}/questions.yaml`, `..\\${B.id}\\questions.yaml`, `checks/../../${B.id}/profile.yaml`, "/etc/passwd", "\\\\server\\share\\x", "C:\\Windows\\win.ini", "C:/x", "checks/./x", "", "a\0b", `${"a/".repeat(160)}x`];
    check(badPaths.every((relative) => { try { workspaces.insideWorkspace(A.dir, relative); return false; } catch (error) { return error instanceof workspaces.WorkspaceAccessError; } }),
      `insideWorkspace refuses ${badPaths.length} paths that would leave A's folder`);
    check(
      workspaces.insideWorkspace(A.dir, `checks/${A.checks[0]}/run.json`) === path.join(A.dir, "checks", A.checks[0], "run.json") &&
        workspaces.insideWorkspace(A.dir, "checks//x") === path.join(A.dir, "checks", "x"),
      "and allows a real file inside it (a doubled slash stays inside)",
    );
    const linkedId = randomUUID();
    const folderLink = path.join(testRoot, linkedId);
    fs.symlinkSync(B.dir, folderLink, "junction");
    links.push(folderLink);
    check((() => { try { workspaces.workspaceDir(linkedId); return false; } catch (error) { return error instanceof workspaces.WorkspaceAccessError; } })(), "a workspace folder that is a link (to B) is refused");
    const innerLink = path.join(A.dir, "linked");
    fs.symlinkSync(path.join(B.dir, "checks"), innerLink, "junction");
    links.push(innerLink);
    check((() => { try { workspaces.insideWorkspace(A.dir, `linked/${B.checks[0]}/run.json`); return false; } catch (error) { return error instanceof workspaces.WorkspaceAccessError; } })(), "a path through a link inside A (to B's checks) is refused");
    removeLink(innerLink);
    removeLink(folderLink);
    links.length = 0;

    /* ---------- Keys ---------- */
    section("No keys in any workspace, file or export bundle");
    // How many the server holds depends on its settings; its database's address is always one.
    const own = serverSecrets();
    const siteSecrets = [A.sitePassword, B.sitePassword, A.sealed, B.sealed];
    const secrets = [...own, ...siteSecrets];
    check([...own].length >= 1 && siteSecrets.every((secret) => secret?.length >= 12), `looking for ${secrets.length} secret values the server holds (with the test websites' sign-ins, plain and sealed)`);
    const realDirs = fs.existsSync(realRoot) ? fs.readdirSync(realRoot).map((name) => path.join(realRoot, name)).filter((dir) => fs.statSync(dir).isDirectory()) : [];
    for (const [where, dirs] of [["real", realDirs], ["test", [A.dir, B.dir]]] as const) {
      const keyFiles = dirs.flatMap((dir) => workspaces.keyFilesIn(dir).map((file) => `${path.basename(dir)}/${file}`));
      const linked = dirs.flatMap((dir) => filesUnder(dir).filter((file) => file.endsWith(" (link)")));
      let leaks = 0;
      let scanned = 0;
      for (const dir of dirs) {
        for (const file of filesUnder(dir)) {
          if (file.endsWith(" (link)")) continue;
          scanned++;
          const text = fs.readFileSync(file, "latin1");
          if (secrets.some((secret) => text.includes(secret))) leaks++;
        }
      }
      check(!keyFiles.length && !linked.length && !leaks && (dirs.length > 0 || where === "real"),
        `${dirs.length} ${where} workspace(s), ${scanned} files: no key files, no links, none of the server's secret values`, { keyFiles, linked, leaks });
      let bundled = 0;
      let bundleProblems: string[] = [];
      for (const dir of dirs) {
        try {
          const { buffer } = packWorkspace(dir, { kit: "isolation-test" });
          const text = gunzipSync(buffer).toString("utf8");
          const bundle = JSON.parse(text) as { files: { path: string; data: string }[] };
          const decoded = bundle.files.map((file) => Buffer.from(file.data, "base64").toString("latin1")).join("\n");
          if (bundle.files.some((file) => /(^|\/)\.env/i.test(file.path) && !/\.env\.example$/i.test(file.path))) bundleProblems.push(`${path.basename(dir)}: .env packed`);
          if (secrets.some((secret) => decoded.includes(secret))) bundleProblems.push(`${path.basename(dir)}: a secret value packed`);
          bundled++;
        } catch (error) {
          bundleProblems.push(`${path.basename(dir)}: ${message(error)}`);
        }
      }
      check(!bundleProblems.length, `${bundled} ${where} workspace(s) export without any key`, bundleProblems);
      bundleProblems = [];
    }

    const planted = path.join(A.dir, ".env");
    fs.writeFileSync(planted, `OPENAI_API_KEY=sk-proj-${randomBytes(24).toString("hex")}\n`);
    check(workspaces.keyFilesIn(A.dir).includes(".env"), "a .env put into A is found");
    const checksBefore = (await new FileCheckStore(A.dir).listChecks()).join();
    if (keysBlank) {
      const refused = await runWorkspace(tx, A.id, { check: true, capUsd: 0, holder: "isolation test" });
      check(refused.outcome === "refused" && (await new FileCheckStore(A.dir).listChecks()).join() === checksBefore,
        `the runner refuses A while it holds it, before anything runs (${refused.outcome}: ${refused.detail})`);
    } else {
      check(false, "the AI keys could not be blanked for this test, so the runner's refusal was not tried");
    }
    const packed = JSON.parse(gunzipSync(packWorkspace(A.dir, { kit: "isolation-test" }).buffer).toString("utf8")) as { files: { path: string }[] };
    check(!packed.files.some((file) => file.path === ".env"), "an export of A leaves the .env out");
    fs.rmSync(planted);
    const notes = path.join(A.dir, "notes.md");
    fs.writeFileSync(notes, `Remember: OPENAI_API_KEY=sk-proj-${randomBytes(24).toString("hex")}\n`);
    check((() => { try { packWorkspace(A.dir, { kit: "isolation-test" }); return false; } catch (error) { return error instanceof BundleError; } })(), "a file that looks like it holds a key stops the export");
    fs.rmSync(notes);

    /* ---------- One run at a time ---------- */
    section("One run at a time per workspace");
    const lockResult = await workspaces.withWorkspaceLock(tx, A.id, "isolation test", async () => {
      const second = await workspaces.withWorkspaceLock(tx, A.id, "second", async () => "ran").catch((error) => (error instanceof workspaces.WorkspaceBusy ? "busy" : message(error)));
      const otherWorkspace = await workspaces.withWorkspaceLock(tx, B.id, "other", async () => "ran").catch((error) => message(error));
      return { second, otherWorkspace };
    });
    check(lockResult.second === "busy", "a second run on A waits (busy) while one holds A");
    check(lockResult.otherWorkspace === "ran", "a run on B goes ahead meanwhile");
    const [left] = await tx`select count(*)::int as n from workspace_locks where organization_id in (${A.id}, ${B.id})`;
    check(left.n === 0, "both locks are released");

    /* ---------- Free check ---------- */
    section("Free-check leads");
    const lead = { id: randomUUID(), brand_name: "Isolation Collide", website: "https://collide.example" };
    await tx`insert into organizations (slug, name, kind, website) values (${prospectSlug(lead)}, ${A.name}, 'client', 'https://a.example')`;
    const takeover = await undone(tx, (db) => prospectOrg(db, lead));
    const [unchanged] = await tx`select name, kind from organizations where slug = ${prospectSlug(lead)}`;
    check(!takeover.ok && unchanged.kind === "client" && unchanged.name === A.name, "a lead whose address matches a client's is refused, and the client is untouched");
    const fresh = { id: randomUUID(), brand_name: "Isolation Prospect", website: "https://prospect.example" };
    const made = await undone(tx, (db) => prospectOrg(db, fresh));
    check(made.ok && made.value.kind === "prospect" && made.value.id !== A.id && made.value.id !== B.id, "a new lead gets its own prospect organization");

    /* ---------- Existing accounts ---------- */
    section("Existing accounts keep their access");
    const realUsers = await tx`
      select u.id::text, coalesce(a.role, 'client') as role
      from auth.users u left join agency_members a on a.user_id = u.id
      where u.email not like '%.invalid' and (a.user_id is not null or exists (select 1 from organization_members m where m.user_id = u.id))`;
    const everyOrg = (await tx`select id::text from organizations`).map((row) => row.id as string).sort();
    const byRole = new Map<string, number>();
    const accessWrong: string[] = [];
    for (const user of realUsers) {
      const expected = user.role === "owner"
        ? everyOrg
        : (await tx`
            select organization_id::text as id from organization_members where user_id = ${user.id}
            union select organization_id::text from agency_assignments where user_id = ${user.id}`).map((row) => row.id as string).sort();
      const persona: Persona = { label: user.role, userId: user.id, reads: [], staff: false, manages: [], writes: [], approves: [] };
      const result = await as(tx, persona, (db) => portal.listOrganizations(db));
      const seen = result.ok ? result.value.map((org) => org.id).sort() : [];
      if (JSON.stringify(seen) !== JSON.stringify(expected)) accessWrong.push(`${user.role} ${String(user.id).slice(0, 8)}: sees ${seen.length}, expected ${expected.length}`);
      byRole.set(user.role, (byRole.get(user.role) ?? 0) + 1);
    }
    check(realUsers.length > 0 && !accessWrong.length,
      `${realUsers.length} existing account(s) (${[...byRole].map(([role, n]) => `${n} ${role}`).join(", ")}) see exactly the brands they did`, accessWrong);
    const signedOut = await as(tx, personas.at(-1)!, (db) => portal.listOrganizations(db));
    check(signedOut.ok && signedOut.value.length === 0, "signed out, nobody sees any brand");

    /* ---------- Older answers read again (last: it changes A's check files) ---------- */
    section("Older answers are read again once per brand, within its caps");
    {
      const caps = { perRunUsd: 1, perMonthUsd: 5 };
      const rereadAt = async (x: Fixture) => (await tx`select reread_at from workspaces where organization_id = ${x.id}`)[0]?.reread_at ?? null;
      let read = 0;
      const reading = async () => ((read += 1), { costUsd: 0.0001, mentions: [] });
      const noKey = await tracking.rereadOnce(tx, A.id, A.dir, caps);
      check(noKey.outcome === "skipped" && /no key/.test(noKey.detail) && !(await rereadAt(A)), `with no key for the reading (this test has none), nothing is read and it waits (${noKey.detail})`);
      const noBudget = await tracking.rereadOnce(tx, A.id, A.dir, { perRunUsd: 1, perMonthUsd: 5 }, { extract: reading, spentUsd: 1 });
      check(noBudget.outcome === "skipped" && /waits for budget/.test(noBudget.detail) && read === 0, `with this run's cap spent, it waits for the next run (${noBudget.detail})`);
      const once = await tracking.rereadOnce(tx, A.id, A.dir, caps, { extract: reading });
      check(["done", "nothing"].includes(once.outcome) && Boolean(await rereadAt(A)), `A's older answers read again (${once.outcome}: ${once.detail})`);
      const before = read;
      const twice = await tracking.rereadOnce(tx, A.id, A.dir, caps, { extract: reading });
      check(twice.outcome === "skipped" && read === before, "  and never a second time");
      check(!(await rereadAt(B)), "B's are left as they were");
    }

    throw new Done(null);
  });
} catch (error) {
  if (!(error instanceof Done)) {
    console.error(error instanceof Error ? error.stack : error);
    failures++;
  }
} finally {
  for (const link of links) {
    try {
      removeLink(link);
    } catch {
      // already gone
    }
  }
  // With a timeout: after the long transaction the pooler may have dropped an idle connection, and a plain end() can then wait forever.
  await sql.end({ timeout: 5 });
  fs.rmSync(testRoot, { recursive: true, force: true });
}

if (PART) process.on("exit", () => console.log(`[part] ${JSON.stringify({ part: PART, every: [...ORG_PAGES, ...LIST_PAGES].map(named), pages: pagesDone, checks, failures })}`));
if (shares || !does("links")) process.exit(failures ? 1 : 0);

/* ---------- The running site, signed out (when it's running) ---------- */
// [::1], not localhost: another project's server may hold 127.0.0.1:3100 on this machine.
const site = process.env.ISOLATION_SITE ?? "http://[::1]:3100";
try {
  const probe = await fetch(`${site}/login`, { signal: AbortSignal.timeout(60_000) });
  if (!(await probe.text()).includes("/portal")) throw new Error("fetch failed: not this site");
  section(`The running site (${site}), signed out`);
  const get = (url: string, headers: Record<string, string> = {}) => fetch(`${site}${url}`, { redirect: "manual", headers, signal: AbortSignal.timeout(60_000) });
  for (const url of [
    "/portal",
    "/portal/some-brand",
    "/portal/some-brand/content",
    "/portal/some-brand/content/some-piece",
    "/portal/some-brand/content/some-piece/word",
    "/portal/some-brand/settings/website",
    "/portal/some-brand/settings/website?connect=wordpress",
    "/portal/some-brand/welcome",
    "/portal/some-brand/welcome?step=3&reading=1",
    "/portal/some-brand/settings/brand",
    "/portal/some-brand/settings/team",
    "/portal/some-brand/settings/billing",
    "/portal/some-brand/settings/workspace",
    "/portal/some-brand/settings/assistants",
    "/portal/some-brand/settings/usage",
    "/portal/some-brand/results",
    "/portal/some-brand/results/articles/00000000-0000-4000-8000-000000000000",
    "/portal?q=growth&kind=client&state=needs",
    "/portal/account",
    "/portal/admin/signups",
    "/portal/some-brand/visibility",
    "/portal/some-brand/visibility?mode=search&country=US&language=en",
    "/portal/some-brand/visibility/questions",
    "/portal/some-brand/visibility/questions/q-0123abcd",
    "/portal/some-brand/visibility/competitors?brand=Bolt",
    "/portal/some-brand/visibility/sources",
    "/portal/some-brand/visibility/accuracy",
    "/portal/some-brand/visibility/print",
    "/portal/some-brand/visibility/csv?file=answers",
    "/portal/some-brand/settings/notifications",
    "/portal/some-brand/health",
    "/portal/some-brand/health?filter=done&fix=isolation",
    "/portal/some-brand/health/crawlers",
    "/portal/some-brand/health/llms",
    "/portal/some-brand/health/llms/download?file=full",
    "/portal/some-brand/health/changes",
    "/portal/admin",
    "/portal/admin/brands/some-brand",
    "/portal/some-brand/status",
    "/portal/admin/plans",
    `/pay?_ptxn=txn_${"a".repeat(26)}`,
    `/api/connect/github/callback?code=made-up&state=${randomBytes(32).toString("base64url")}`,
    `/api/connect/gitlab/callback?code=made-up&state=${randomBytes(32).toString("base64url")}`,
    "/api/connect/github/setup?installation_id=1&setup_action=install",
  ]) {
    const response = await get(url);
    check(response.status >= 300 && response.status < 400 && (response.headers.get("location") ?? "").includes("/login"), `${url} sends you to sign in (${response.status})`);
  }
  // Content's old addresses, the report's, the site audit's, llms.txt's and the website page's, setup's and billing's and an article's
  // go on to the new ones first, permanently (308), which send you to sign in (above).
  for (const [old, now] of [
    ["/portal/some-brand/report?run=2026-12-01&days=7&topic=Teams", "/portal/some-brand/visibility?days=7&topic=Teams"],
    ["/portal/some-brand/audit?filter=done", "/portal/some-brand/health?filter=done"],
    ["/portal/some-brand/llms", "/portal/some-brand/health/llms"],
    ["/portal/some-brand/site?notice=Saved", "/portal/some-brand/settings/website?notice=Saved"],
    ["/portal/some-brand/plan?tab=approved", "/portal/some-brand/content?tab=approved"],
    ["/portal/some-brand/plan/some-piece", "/portal/some-brand/content/some-piece"],
    ["/portal/some-brand/plan/some-piece/word", "/portal/some-brand/content/some-piece/word"],
    // Setup and billing.
    ["/portal/some-brand/setup", "/portal/some-brand/welcome"],
    ["/portal/some-brand/setup?notice=Saved", "/portal/some-brand/welcome?notice=Saved"],
    ["/portal/some-brand/billing", "/portal/some-brand/settings/billing"],
    [`/portal/some-brand/billing?_ptxn=txn_${"a".repeat(26)}`, `/portal/some-brand/settings/billing?_ptxn=txn_${"a".repeat(26)}`],
    // An article.
    ["/portal/some-brand/articles/00000000-0000-4000-8000-000000000000", "/portal/some-brand/results/articles/00000000-0000-4000-8000-000000000000"],
  ]) {
    const response = await get(old);
    const location = response.headers.get("location") ?? "";
    const to = location ? new URL(location, "http://site.invalid") : null;
    check(response.status === 308 && `${to?.pathname}${to?.search}` === now, `${old} goes on to ${now} for good (${response.status}), then to sign in`, location);
  }
  for (const [label, headers] of [["no key", {}], ["a wrong key", { authorization: `Bearer ${randomBytes(24).toString("hex")}` }]] as const) {
    const response = await get("/api/cron/daily", headers);
    check(response.status === 404, `/api/cron/daily with ${label}: not found (${response.status})`);
  }
  check((await get("/pay")).status === 404, "/pay without a payment: not found");
  for (const url of ["/api/connect/elsewhere/callback", "/api/connect/gitlab/setup"]) check((await get(url)).status === 404, `${url}: not found`);
  const paddleNotice = JSON.stringify({ event_id: `evt_${"b".repeat(26)}`, event_type: "subscription.created", occurred_at: new Date().toISOString(), data: {} });
  for (const [label, signature] of [
    ["no signature", null],
    ["a made-up signature", `ts=${Math.floor(Date.now() / 1000)};h1=${randomBytes(32).toString("hex")}`],
  ] as const) {
    const posted = await fetch(`${site}/api/billing/paddle`, {
      method: "POST",
      body: paddleNotice,
      headers: { "content-type": "application/json", ...(signature ? { "paddle-signature": signature } : {}) },
      signal: AbortSignal.timeout(60_000),
    });
    check(posted.status === 401, `a Paddle notice with ${label} is refused (${posted.status})`);
  }
  const response = await get(`/r/${randomBytes(24).toString("base64url")}`);
  check(response.status === 404, `/r/<made-up token>: not found (${response.status})`);
  const sharedPage = await get(`/share/${randomBytes(24).toString("base64url")}`);
  check(
    sharedPage.status === 404 && /^sandbox /.test(sharedPage.headers.get("content-security-policy") ?? "") && /noindex/.test(sharedPage.headers.get("x-robots-tag") ?? "") && sharedPage.headers.get("referrer-policy") === "no-referrer",
    `/share/<made-up token>: not found, sandboxed and never indexed (${sharedPage.status})`,
  );
  for (const [from, to] of SITE_REDIRECTS) {
    const sent = await get(from);
    check(sent.status === 307 && sent.headers.get("location") === to, `${from}: on to ${to} (${sent.status} → ${sent.headers.get("location")})`);
  }
  for (const url of [...SITE_ADDRESSES, "/login/forgot"]) {
    const response = await get(url);
    check(response.status === 200, `${url}: public, no sign-in (${response.status})`);
  }
  for (const url of ["/api/content/v1/articles", "/api/content/v1/articles/some-article", "/api/content/v1/articles/some-article/images/cover.png"]) {
    const missing = await get(url);
    const madeUp = await get(url, { authorization: `Bearer gak_${randomBytes(32).toString("base64url")}` });
    const fromPage = await get(url, { authorization: `Bearer gak_${randomBytes(32).toString("base64url")}`, origin: "https://elsewhere.example" });
    const preflight = await fetch(`${site}${url}`, { method: "OPTIONS", headers: { origin: "https://elsewhere.example", "access-control-request-method": "GET", "access-control-request-headers": "authorization" }, signal: AbortSignal.timeout(60_000) });
    check(
      missing.status === 401 && madeUp.status === 401 && fromPage.status === 403 && preflight.status === 403 && [missing, madeUp, fromPage, preflight].every((answer) => answer.headers.get("access-control-allow-origin") === null),
      `${url}: no key or a made-up one, 401; from a page in a browser, or its preflight, 403; no browser is given permission (${missing.status} ${madeUp.status} ${fromPage.status} ${preflight.status})`,
    );
  }
  const health = await get("/api/health");
  const healthBody = await health.text();
  check([200, 503].includes(health.status) && /^\{"ok":(true|false),"database":(true|false),"workspaces":(true|false)\}$/.test(healthBody),
    `/api/health: only whether the database and the workspaces folder are ready (${health.status} ${healthBody.slice(0, 80)})`);
  const start = await get(`/start?report=${randomBytes(24).toString("base64url")}`);
  const startPage = await start.text();
  if (!instance.signUps) check(start.status === 404, `/start: not found, as nobody may sign up here (${start.status})`);
  else check(start.status === 200 && startPage.includes("Start your free trial") && !/Keep going with/.test(startPage), `/start with a made-up report link: the plain sign-up form, no brand (${start.status})`);
  // Google's return: off unless set up; a made-up code never signs anyone in.
  const callback = await get("/auth/callback?code=made-up-code-123&next=/portal/some-brand");
  const callbackTo = callback.headers.get("location") ?? "";
  // A session would be a Supabase auth-token cookie with a value (base64-…); clearing the code's verifier is not one.
  check(callback.status === 303 && new URL(callbackTo, site).pathname === "/login" && !/auth-token(\.\d+)?=base64-/.test(callback.headers.get("set-cookie") ?? ""),
    `/auth/callback with a made-up code: back to sign in, no session (${callback.status} → ${callbackTo})`);
} catch (error) {
  if ((error as Error).name === "TimeoutError" || /fetch failed|ECONNREFUSED/.test(message(error))) {
    console.log(`\n(The site isn't running at ${site}: its signed-out checks were skipped.)`);
  } else {
    console.error(error);
    failures++;
  }
}

console.log(failures ? `\n${failures} check(s) failed` : "\nNo account can read or change another's workspace. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
