import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MentionsView, Overview } from "@/components/admin/AdminViews";
import BrandSettingsView from "@/components/admin/BrandSettings";
import ArticleView from "@/components/portal/results/ArticleView";
import ResultsView from "@/components/portal/results/ResultsView";
import { loadResults } from "@/hosted/results.ts";
import BrandList, { type BrandQuery } from "@/components/portal/brands/BrandList";
import { PageHeader } from "@/components/portal/ui/parts";
import WelcomeView from "@/components/portal/settings/WelcomeView";
import BrandView from "@/components/portal/settings/BrandView";
import TeamView from "@/components/portal/settings/TeamView";
import WorkspaceView from "@/components/portal/settings/WorkspaceView";
import AssistantsView from "@/components/portal/settings/AssistantsView";
import UsageView from "@/components/portal/settings/UsageView";
import { loadAssistants, loadUsage } from "@/hosted/usage.ts";
import BillingSettingsView from "@/components/portal/settings/BillingSettingsView";
import { loadBrandScreen, loadWorkspaceScreen } from "@/hosted/brand-settings.ts";
import { loadTeam } from "@/hosted/team.ts";
import ChangesView from "@/components/portal/health/ChangesView";
import CrawlersView from "@/components/portal/health/CrawlersView";
import FixesView from "@/components/portal/health/FixesView";
import HealthFrame from "@/components/portal/health/HealthFrame";
import LlmsView from "@/components/portal/health/LlmsView";
import WebsiteView, { panelOf } from "@/components/portal/website/WebsiteView";
import { FIX_FILTERS, loadHealth, type FixFilter, type HealthTab } from "@/hosted/health.ts";
import { searchDataView } from "@/hosted/search-data.ts";
import ContentView, { defaultTab, type ContentTab } from "@/components/portal/content/ContentView";
import WeekView from "@/components/portal/content/WeekView";
import DraftView from "@/components/portal/content/DraftView";
import EditView from "@/components/portal/content/EditView";
import ContentSettingsView from "@/components/portal/content/ContentSettingsView";
import { loadContentSettings } from "@/hosted/content-control.ts";
import HomeView from "@/components/portal/content/HomeView";
import SignupsView from "@/components/admin/SignupsView";
import PlansView from "@/components/admin/PlansView";
import { loadBillingScreen, loadPlansAdmin, type BillingScreen } from "@/hosted/billing.ts";
import { billingProvider } from "@/lib/server/billing";
import { listSignups, loadSetupScreen } from "@/hosted/signup.ts";
import { siteScreenParts } from "@/hosted/connections.ts";
import type { PendingChoice } from "@/hosted/repository-apps.ts";
import { loadWeekScreen } from "@/hosted/week.ts";
import { loadHomeScreen, loadPieceScreen, loadPlanScreen, screenOrg } from "@/hosted/drafts.ts";
import PreviewFrame from "@/components/portal/shell/PreviewFrame";
import { actAs } from "@/hosted/lib/access.ts";
import { withRetry } from "@/hosted/lib/db.ts";
import type { Sql } from "@/hosted/lib/db.ts";
import { adminOverview, brandSettings, mentionsMatrix } from "@/hosted/portal-data.ts";
import { loadServiceAccount } from "@answerkit/core";
import { listOrganizations, loadArticle } from "@/hosted/portal-data.ts";
import { askedFrom, filtersAsked, loadNotifications, loadVisibility } from "@/hosted/visibility.ts";
import VisibilityFrame, { type VisibilityTab } from "@/components/portal/visibility/VisibilityFrame";
import SummaryView from "@/components/portal/visibility/SummaryView";
import QuestionsView, { questionFilters, questionKeep } from "@/components/portal/visibility/QuestionsView";
import CompetitorsView, { BRAND_SORTS, type BrandSort } from "@/components/portal/visibility/CompetitorsView";
import SourcesView from "@/components/portal/visibility/SourcesView";
import AccuracyView from "@/components/portal/visibility/AccuracyView";
import NotificationsView from "@/components/portal/settings/NotificationsView";
import { db } from "@/lib/server/db";

/* Development only: the portal as the agency sees it, without signing
   in, for checking layouts. Returns 404 in any production build.

   /dev/portal                          brand list (?q=, ?kind=, ?state=), as staff see it
   /dev/portal/<slug>                   the brand's home
   /dev/portal/<slug>/content[/<piece>] content (?tab=, or ?view=calendar&month=2027-01), one draft (?tab=changes|research, ?v=)
   /dev/portal/<slug>/content/week      the week's list and last week's outcomes (its forms need a signed-in user)
   /dev/portal/<slug>/content/<piece>/edit  the editor, as the agency's owner (saving needs a signed-in user)
   /dev/portal/<slug>/settings/content  the pace and hands-off approval, as the agency's owner (likewise)
   /dev/portal/<slug>/visibility[/questions[/<id>]|/competitors|/sources|/accuracy]
                                        Visibility, as the agency's owner (its forms need a signed-in user)
   /dev/portal/<slug>/settings/notifications  the emails' choices, likewise
   /dev/portal/<slug>/health[/crawlers|/llms|/changes]
                                        Site health (?filter=, ?fix=), as the agency's owner (its forms need a signed-in user)
   /dev/portal/<slug>/settings/website  the website connections (never their sign-ins) and search data; ?connect= opens a
                                        guided panel, ?apps=all shows the repository buttons, ?choose=github the step after
   /dev/portal/<slug>/welcome           getting started, the four steps (?step=1..4), as the agency's owner
   /dev/portal/<slug>/settings/brand    the business, questions, competitors and facts, likewise
   /dev/portal/<slug>/settings/team     who has access, likewise
   /dev/portal/<slug>/settings/workspace  the download and the connect code, likewise
   /dev/portal/<slug>/settings/assistants, /usage  the plan's assistants, and this month against the plan, likewise
   /dev/portal/<slug>/settings/billing  the plan, this period and the plans; ?paddle=demo shows the plans as if Paddle
                                        were set up, ?sub=active|ending|past_due|canceled a subscription, ?sites=demo Pro's sites
   /dev/portal/admin/signups            sign-ups and where they came from
   /dev/portal/admin/plans              plans and payments (the owner's)
   /dev/portal/<slug>/results           Results, as the agency's owner (Update needs a signed-in user)
   /dev/portal/<slug>/results/articles/<id>  one article */

export const metadata: Metadata = { title: "Portal preview", robots: { index: false, follow: false } };

export default async function PortalPreview({ params, searchParams }: PageProps<"/dev/portal/[[...slug]]">) {
  if (process.env.NODE_ENV !== "development") notFound();
  const [{ slug: parts = [] }, query] = await Promise.all([params, searchParams]);
  if (parts[0] === "admin") return <AdminPreview parts={parts.slice(1)} query={query} />;
  const [slug, section, articleId] = parts;
  if (slug && section === "content" && articleId && parts[3] === "edit" && parts.length === 4) return <OwnerPreview slug={slug} screen="edit" piece={articleId} />;
  if (slug && section === "settings" && articleId === "content" && parts.length === 3) return <OwnerPreview slug={slug} screen="settings" />;
  if (slug && section === "settings" && (articleId === "notifications" || articleId === "brand" || articleId === "team" || articleId === "workspace" || articleId === "assistants" || articleId === "usage") && parts.length === 3) {
    return <OwnerPreview slug={slug} screen={articleId} />;
  }
  if (slug && section === "settings" && articleId === "billing" && parts.length === 3) return <WorkspacePreview slug={slug} section="billing" query={query} />;
  if (slug && section === "visibility" && parts.length <= 4) return <VisibilityPreview slug={slug} parts={parts.slice(2)} query={query} />;
  if (slug && section === "health" && parts.length <= 3) return <HealthPreview slug={slug} tab={parts[2] ?? ""} query={query} />;
  if (slug && section === "settings" && articleId === "website" && parts.length === 3) return <WorkspacePreview slug={slug} section="website" query={query} />;
  if (slug && section === "results" && parts.length === 2) return <ResultsPreview slug={slug} />;
  if (slug && ["home", "plan", "content", "welcome", "setup", "billing"].includes(section) && parts.length <= (section === "plan" || section === "content" ? 3 : 2)) {
    return <WorkspacePreview slug={slug} section={section} piece={articleId} query={query} />;
  }
  const article = section === "results" && articleId === "articles" && parts.length === 4 ? parts[3] : null;
  if (section && !article) notFound();
  return <BrandPreview slug={slug} articleId={article} query={query} />;
}

/* The brand list, a brand's home and one article. */
async function BrandPreview({ slug, articleId, query }: { slug?: string; articleId: string | null; query: Query }) {
  const { orgs, home, article } = await withRetry(() =>
    db().begin(async (tx) => {
      const sql = tx as unknown as Sql;
      const [orgs, home, article] = await Promise.all([
        listOrganizations(sql),
        // A brand's address shows its home, as in the portal.
        slug && !articleId ? loadHomeScreen(sql, slug) : null,
        slug && articleId ? loadArticle(sql, slug, articleId) : null,
      ]);
      return { orgs, home, article };
    }),
  );
  if (slug && !home && !article) notFound();
  const one = (value: Query[string]) => (typeof value === "string" ? value : "");
  const wanted: BrandQuery = { q: one(query.q), kind: one(query.kind), state: one(query.state) };

  return (
    <PreviewFrame orgs={orgs} brand={home ? home.org : article ? article.org : null}>
      {home ? (
        <HomeView data={home} basePath={`/dev/portal/${slug}`} live={false} />
      ) : article ? (
        <ArticleView detail={article} base={`/dev/portal/${slug}`} />
      ) : (
        <BrandList orgs={orgs} staff query={wanted} base="/dev/portal" />
      )}
    </PreviewFrame>
  );
}

/* ---------- Agency screens in the preview (read-only: actions need a signed-in user) ---------- */

type Query = Record<string, string | string[] | undefined>;

async function ownerRead<T>(work: (sql: Sql) => Promise<T>) {
  return withRetry(() => db().begin((tx) => work(tx as unknown as Sql)) as Promise<T>);
}

async function AdminPreview({ parts, query }: { parts: string[]; query: Query }) {
  const base = "/dev/portal/admin";
  const [page, id] = parts;
  const brand = typeof query.brand === "string" ? query.brand : null;

  const { orgs, body } = await ownerRead(async (sql) => {
    const orgs = await listOrganizations(sql);
    if (!page) return { orgs, body: <Overview rows={await adminOverview(sql)} base={base} portalBase="/dev/portal" /> };
    if (page === "brands" && id) {
      const settings = await brandSettings(sql, id);
      return {
        orgs,
        body: settings ? (
          <>
            <PageHeader back={{ href: base, label: "Brands" }} eyebrow="Agency · brand settings · preview" title={settings.org.name} />
            <BrandSettingsView settings={settings} robotEmail={loadServiceAccount()?.client_email ?? null} portalBase="/dev/portal" adminBase={base} preview />
          </>
        ) : null,
      };
    }
    if (page === "mentions") {
      const slug = brand ?? orgs[0]?.slug ?? null;
      const matrix = slug ? await mentionsMatrix(sql, slug) : null;
      return { orgs, body: <MentionsView matrix={matrix} brands={orgs.map((org) => ({ slug: org.slug, name: org.name }))} brand={slug} base={base} /> };
    }
    if (page === "signups") return { orgs, body: <SignupsView rows={await listSignups(sql)} portalBase="/dev/portal" /> };
    if (page === "plans") return { orgs, body: <PlansView data={await loadPlansAdmin(sql, billingProvider())} preview /> };
    return { orgs, body: null };
  });
  if (!body) notFound();

  const current = !page ? "overview" : page === "mentions" ? "mentions" : page === "signups" ? "signups" : "plans";
  return (
    <PreviewFrame orgs={orgs} admin>
      {page !== "brands" && (
        <PageHeader eyebrow="Agency · preview" title={current === "overview" ? "Brands side by side" : current === "mentions" ? "Question mentions" : current === "signups" ? "Sign-ups" : "Plans"} />
      )}
      {body}
    </PreviewFrame>
  );
}

/* The editor and Settings → Content, read as the agency's owner (rolled back after) so their forms show; saving still needs a signed-in user. */
async function OwnerPreview({ slug, screen, piece }: { slug: string; screen: "edit" | "settings" | "notifications" | "brand" | "team" | "workspace" | "assistants" | "usage"; piece?: string }) {
  const base = `/dev/portal/${slug}`;
  const { orgs, org, body } = await ownerRead(async (sql) => {
    const orgs = await listOrganizations(sql);
    const [owner] = await sql`select user_id from agency_members where role = 'owner' limit 1`;
    if (!owner) return { orgs, org: null, body: null };
    await actAs(sql, { role: "authenticated", sub: owner.user_id });
    if (screen === "edit" && piece) {
      const data = await loadPieceScreen(sql, slug, piece, null);
      return { orgs, org: data?.org ?? null, body: data ? <EditView data={data} basePath={base} /> : null };
    }
    if (screen === "brand") {
      const data = await loadBrandScreen(sql, slug);
      return { orgs, org: data?.org ?? null, body: data ? <BrandView data={data} /> : null };
    }
    if (screen === "team") {
      const data = await loadTeam(sql, slug, owner.user_id);
      return { orgs, org: data?.org ?? null, body: data ? <TeamView data={data} /> : null };
    }
    if (screen === "workspace") {
      const data = await loadWorkspaceScreen(sql, slug);
      return { orgs, org: data?.org ?? null, body: data ? <WorkspaceView data={data} /> : null };
    }
    if (screen === "assistants") {
      const data = await loadAssistants(sql, slug);
      return { orgs, org: data?.org ?? null, body: data ? <AssistantsView data={data} base={base} /> : null };
    }
    if (screen === "usage") {
      const data = await loadUsage(sql, slug);
      return { orgs, org: data?.org ?? null, body: data ? <UsageView data={data} base={base} /> : null };
    }
    if (screen === "notifications") {
      const data = await loadNotifications(sql, slug);
      // The owner isn't one of the brand's client admins: the choices are shown at their defaults, read-only.
      return { orgs, org: data?.org ?? null, body: data ? <NotificationsView data={{ ...data, emails: data.emails ?? { summary: true, alerts: true, drafts: true, weekly: true } }} preview /> : null };
    }
    const data = await loadContentSettings(sql, slug);
    return { orgs, org: data?.org ?? null, body: data ? <ContentSettingsView data={data} basePath={base} /> : null };
  });
  if (!body) notFound();
  return (
    <PreviewFrame orgs={orgs} brand={org ?? { slug, name: slug }}>
      {body}
    </PreviewFrame>
  );
}

/* ---------- Results in the preview, as the agency's owner (read-only) ---------- */

async function ResultsPreview({ slug }: { slug: string }) {
  const { orgs, data } = await ownerRead(async (sql) => {
    const orgs = await listOrganizations(sql);
    const [owner] = await sql`select user_id from agency_members where role = 'owner' limit 1`;
    if (!owner) return { orgs, data: null };
    await actAs(sql, { role: "authenticated", sub: owner.user_id });
    return { orgs, data: await loadResults(sql, slug) };
  });
  if (!data) notFound();
  return (
    <PreviewFrame orgs={orgs} brand={data.org}>
      <ResultsView data={data} base={`/dev/portal/${slug}`} preview />
    </PreviewFrame>
  );
}

/* ---------- Visibility in the preview, as the agency's owner (read-only) ---------- */

const VISIBILITY_TABS: Record<string, VisibilityTab> = { "": "summary", questions: "questions", competitors: "competitors", sources: "sources", accuracy: "accuracy" };

async function VisibilityPreview({ slug, parts, query }: { slug: string; parts: string[]; query: Query }) {
  const base = `/dev/portal/${slug}`;
  const tab = VISIBILITY_TABS[parts[0] ?? ""];
  const id = tab === "questions" && parts[1] && /^q-[0-9a-f]{8}$/.test(parts[1]) ? parts[1] : null;
  if (!tab || (parts.length > 1 && !id)) notFound();
  const one = (value: Query[string]) => (typeof value === "string" ? value : null);
  const panel = query.panel === "share" || query.panel === "method" ? query.panel : null;
  const { orgs, data } = await ownerRead(async (sql) => {
    const orgs = await listOrganizations(sql);
    const [owner] = await sql`select user_id from agency_members where role = 'owner' limit 1`;
    if (!owner) return { orgs, data: null };
    await actAs(sql, { role: "authenticated", sub: owner.user_id });
    const data = await loadVisibility(sql, slug, askedFrom(filtersAsked(query)), { shares: panel === "share" });
    return { orgs, data };
  });
  if (!data) notFound();
  const filters = questionFilters(query);
  const sortAsked = one(query.sort);
  const sort: BrandSort = sortAsked && (BRAND_SORTS as readonly string[]).includes(sortAsked) ? (sortAsked as BrandSort) : "visibility";
  const body =
    tab === "summary" ? <SummaryView data={data} base={base} />
    : tab === "questions" ? <QuestionsView data={data} base={base} filters={filters} open={id} preview />
    : tab === "competitors" ? <CompetitorsView data={data} base={base} sort={sort} brand={one(query.brand)} preview />
    : tab === "sources" ? <SourcesView data={data} base={base} preview />
    : <AccuracyView data={data} base={base} preview />;
  const keep = tab === "questions" ? questionKeep(filters) : tab === "competitors" && sort !== "visibility" ? { sort } : {};
  return (
    <PreviewFrame orgs={orgs} brand={data.org}>
      <VisibilityFrame data={data} base={base} tab={tab} place={id ? `/questions/${id}` : undefined} keep={keep} panel={panel} preview>
        {body}
      </VisibilityFrame>
    </PreviewFrame>
  );
}

/* ---------- Site health in the preview, as the agency's owner (read-only) ---------- */

const HEALTH_TABS: Record<string, HealthTab> = { "": "fixes", crawlers: "crawlers", llms: "llms", changes: "changes" };

async function HealthPreview({ slug, tab: asked, query }: { slug: string; tab: string; query: Query }) {
  const base = `/dev/portal/${slug}`;
  const tab = HEALTH_TABS[asked];
  if (!tab) notFound();
  const { orgs, data } = await ownerRead(async (sql) => {
    const orgs = await listOrganizations(sql);
    const [owner] = await sql`select user_id from agency_members where role = 'owner' limit 1`;
    if (!owner) return { orgs, data: null };
    await actAs(sql, { role: "authenticated", sub: owner.user_id });
    return { orgs, data: await loadHealth(sql, slug, tab) };
  });
  if (!data) notFound();
  const filter: FixFilter = typeof query.filter === "string" && (FIX_FILTERS as readonly string[]).includes(query.filter) ? (query.filter as FixFilter) : "todo";
  const body =
    tab === "fixes" ? <FixesView data={data} base={base} filter={filter} open={typeof query.fix === "string" ? query.fix : null} preview />
    : tab === "crawlers" ? <CrawlersView data={data} />
    : tab === "llms" ? <LlmsView data={data} base={base} preview />
    : <ChangesView data={data} />;
  return (
    <PreviewFrame orgs={orgs} brand={data.org}>
      <HealthFrame data={data} base={base} tab={tab} preview>
        {body}
      </HealthFrame>
    </PreviewFrame>
  );
}

/* ---------- The workspace screens in the preview (read-only) ---------- */

async function WorkspacePreview({ slug, section, piece, query }: { slug: string; section: string; piece?: string; query: Query }) {
  const base = `/dev/portal/${slug}`;
  const version = typeof query.v === "string" && /^\d{1,4}$/.test(query.v) ? Number(query.v) : null;
  const { orgs, body, org } = await ownerRead(async (sql) => {
    const orgs = await listOrganizations(sql);
    if (section === "home") {
      const data = await loadHomeScreen(sql, slug);
      return { orgs, org: data?.org ?? null, body: data ? <HomeView data={data} basePath={base} live={false} /> : null };
    }
    if (section === "content" && piece === "week") {
      const data = await loadWeekScreen(sql, slug);
      return { orgs, org: data?.org ?? null, body: data ? <WeekView data={data} basePath={base} preview /> : null };
    }
    if ((section === "plan" || section === "content") && piece) {
      const data = await loadPieceScreen(sql, slug, piece, version);
      const tab = query.tab === "article" || query.tab === "changes" || query.tab === "research" ? query.tab : undefined;
      return { orgs, org: data?.org ?? null, body: data ? <DraftView data={data} basePath={base} tab={tab} preview /> : null };
    }
    if (section === "plan" || section === "content") {
      const data = await loadPlanScreen(sql, slug);
      const asked = typeof query.tab === "string" && ["review", "progress", "scheduled", "approved", "published", "dismissed"].includes(query.tab) ? (query.tab as ContentTab) : null;
      const mode = { view: query.view === "calendar" ? ("calendar" as const) : ("list" as const), month: typeof query.month === "string" && /^\d{4}-\d{2}$/.test(query.month) ? query.month : null };
      return { orgs, org: data?.org ?? null, body: data ? <ContentView data={data} basePath={base} tab={asked ?? defaultTab(data)} mode={mode} preview /> : null };
    }
    if (section === "website") {
      // loadSiteScreen asks can_plan_content as the signed-in user; the preview has none, so it reads the same rows directly.
      const found = await screenOrg(sql, slug);
      const parts = found && (await siteScreenParts(sql, found.org.id));
      // ?apps=all shows the three repository buttons as if this server had the apps; ?choose=github (or gitlab, bitbucket) the step after a host's screen, with made-up repositories.
      const choose = query.choose === "github" || query.choose === "gitlab" || query.choose === "bitbucket" ? query.choose : null;
      const pending: PendingChoice | null = choose && {
        provider: choose,
        account: "acme",
        expiresAt: new Date("2100-01-01T00:00:00Z"),
        choices: [
          { id: "501", name: choose === "gitlab" ? "acme/web/site" : "acme/site", branch: "main", installation: choose === "github" ? 111 : undefined, private: true },
          { id: "502", name: "acme/docs", branch: "main", installation: choose === "github" ? 111 : undefined, private: false },
        ],
      };
      const data = found && parts && {
        org: found.org,
        rights: found.rights,
        ...parts,
        search: await searchDataView(sql, found.org.id),
        ...(query.apps === "all" || choose ? { apps: { github: true, gitlab: true, bitbucket: true } } : {}),
        ...(pending ? { pending } : {}),
      };
      return { orgs, org: data?.org ?? null, body: data ? <WebsiteView data={data} base={base} panel={panelOf(query.connect)} /> : null };
    }
    if (section === "welcome" || section === "setup") {
      // loadSetupScreen asks can_plan_content as the signed-in user; the preview asks as the agency's owner (rolled back after).
      const [owner] = await sql`select user_id from agency_members where role = 'owner' limit 1`;
      if (!owner) return { orgs, org: null, body: null };
      await actAs(sql, { role: "authenticated", sub: owner.user_id });
      const data = await loadSetupScreen(sql, slug);
      const step = query.step === "2" || query.step === "3" || query.step === "4" ? (Number(query.step) as 2 | 3 | 4) : 1;
      // Shown as before setup is done, whatever the brand's state: the preview is for the layout.
      return { orgs, org: data?.org ?? null, body: data ? <WelcomeView data={{ ...data, setupDone: false, fromKit: query.kit === "1" ? data.fromKit : null }} step={step} preview /> : null };
    }
    if (section === "billing") {
      // loadBillingScreen asks can_manage_billing as the signed-in user; the preview asks as the agency's owner (rolled back after).
      const [owner] = await sql`select user_id from agency_members where role = 'owner' limit 1`;
      if (!owner) return { orgs, org: null, body: null };
      await actAs(sql, { role: "authenticated", sub: owner.user_id });
      const loaded = await loadBillingScreen(sql, slug, billingProvider());
      if (!loaded) return { orgs, org: null, body: null };
      let data: BillingScreen = loaded;
      if (query.paddle === "demo") {
        data = { ...data, cantBuy: data.plan === "managed" ? data.cantBuy : null, checkout: { script: "", environment: "sandbox", token: "preview" }, plans: data.plans.map((plan) => ({ ...plan, buyable: true })) };
      }
      const sub = typeof query.sub === "string" ? query.sub : null;
      if (sub && ["active", "ending", "past_due", "canceled"].includes(sub)) {
        const month = new Date("2027-01-05T12:00:00Z"); // a fixed date: the preview shows layouts
        data = {
          ...data,
          trial: null,
          paused: sub === "past_due" || sub === "canceled",
          pausedBy: sub === "past_due" || sub === "canceled" ? "billing" : null,
          subscription: { plan: "growth", status: sub === "ending" ? "active" : (sub as "active" | "past_due" | "canceled"), periodEnd: month, cancelAt: sub === "ending" ? month : null },
        };
      }
      if (query.sites === "demo") data = { ...data, trial: null, sites: { covers: 3, used: 2, open: [{ slug, name: "Second site (preview)" }] } };
      return { orgs, org: data.org, body: <BillingSettingsView data={data} slug={slug} preview /> };
    }
    return { orgs, org: null, body: null };
  });
  if (!body) notFound();
  return (
    <PreviewFrame orgs={orgs} brand={org ?? { slug, name: slug }}>
      {body}
    </PreviewFrame>
  );
}
