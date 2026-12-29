import { googleGet, GoogleNotConfigured, loadServiceAccount, SCOPES } from "@answerkit/core";
import { withRetry, type Sql } from "./lib/db.ts";
import { DraftRefused, record, type Actor } from "./drafts.ts";
import { listProperties } from "./google/analytics.ts";
import { listSites } from "./google/search-console.ts";

/* ---------------------------------------------------------------
   Search data: the brand's client admins connect Google
   Search Console and Analytics themselves (Settings → Website), which
   only staff could do before.

   this server reads every client's properties with one service
   account, so what it can read is never listed to a client: they add
   the service account to their own property, type which one it is (or
   leave it blank and the brand's own domain is tried), and the server
   checks it before keeping it:

     - Google says the service account can read it;
     - it's the brand's own site: a Search Console property for the
       website's domain, an Analytics property with a web stream there;
     - no other account has it, and no other account has this website
       (then staff connect it: they can tell whose it is).

   The database's rules for the signed-in role stay managers-only: the
   server writes it, after asking the database, as the person, for
   can_plan_content (lib/server/site-actions.ts).
   --------------------------------------------------------------- */

export type SearchDataView = {
  searchConsole: string | null;
  analytics: string | null;
  lastSync: Record<string, { status: string; at: string; error?: string; rows?: number }>;
  /** The address to add as a user or viewer, or null when this server has no Google service account. */
  account: string | null;
};

/** What the server asks Google; tests give their own. */
export type GoogleReader = {
  sites(): Promise<{ siteUrl: string; permission: string }[]>;
  properties(): Promise<{ id: string }[]>;
  /** The web streams' addresses of an Analytics property. */
  streams(propertyId: string): Promise<string[]>;
};

export const google: GoogleReader = {
  sites: listSites,
  properties: listProperties,
  async streams(propertyId) {
    const page = await googleGet<{ dataStreams?: { type?: string; webStreamData?: { defaultUri?: string } }[] }>(
      `https://analyticsadmin.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}/dataStreams?pageSize=50`,
      [SCOPES.analytics],
    );
    return (page.dataStreams ?? []).flatMap((stream) => (stream.webStreamData?.defaultUri ? [stream.webStreamData.defaultUri] : []));
  },
};

/** The service account's address (to add to a property), or null when none is set up. */
export function serviceAccountEmail() {
  try {
    return loadServiceAccount()?.client_email ?? null;
  } catch {
    return null;
  }
}

const viewOf = (row: Record<string, unknown> | undefined): SearchDataView => ({
  searchConsole: (row?.gsc_site_url as string | null | undefined) ?? null,
  analytics: (row?.ga4_property_id as string | null | undefined) ?? null,
  lastSync: (row?.last_sync ?? {}) as SearchDataView["lastSync"],
  account: serviceAccountEmail(),
});

export async function searchDataView(sql: Sql, organizationId: string): Promise<SearchDataView> {
  const [row] = await withRetry(() => sql`select ga4_property_id, gsc_site_url, last_sync from analytics_connections where organization_id = ${organizationId}`);
  return viewOf(row);
}

/**
 * The same, by the brand's address, so a page can ask it alongside its
 * other reads in one round trip. Asked as the signed-in person (row level
 * security decides); the page shows it only once the database has said
 * they plan the brand's content.
 */
export async function searchDataForSlug(sql: Sql, slug: string): Promise<SearchDataView> {
  const [row] = await withRetry(() => sql`
    select c.ga4_property_id, c.gsc_site_url, c.last_sync
    from analytics_connections c join organizations o on o.id = c.organization_id
    where o.slug = ${slug}`);
  return viewOf(row);
}

/* ---------- Telling the brand's site from someone else's ---------- */

/** A host without www., lower case. */
const bare = (host: string) => host.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");

function hostOf(address: string | null | undefined) {
  if (!address) return null;
  try {
    return bare(new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`).hostname);
  } catch {
    return null;
  }
}

/** The same site: the same host (www. aside), or one inside the other (shop.acme.com and acme.com). */
function sameSite(a: string, b: string) {
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/** The host a Search Console property is for: sc-domain:acme.com or https://www.acme.com/. */
function propertyHost(siteUrl: string) {
  return siteUrl.startsWith("sc-domain:") ? bare(siteUrl.slice("sc-domain:".length)) : hostOf(siteUrl);
}

/**
 * The Search Console properties a typed value could be, in the order to
 * try them: as typed when it's a whole property; for a domain, the
 * domain property, then the address with and without www.
 */
export function searchConsoleCandidates(typed: string, website: string | null) {
  const value = typed.trim();
  if (/^sc-domain:/i.test(value)) return [`sc-domain:${bare(value.slice(10))}`];
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return [`${url.protocol}//${url.host.toLowerCase()}${url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`}`];
    } catch {
      return [];
    }
  }
  const host = hostOf(value || website);
  if (!host) return [];
  return [`sc-domain:${host}`, `https://www.${host}/`, `https://${host}/`, `http://www.${host}/`, `http://${host}/`];
}

/** An Analytics property id from what was typed: 412345678, or properties/412345678. */
export function analyticsId(typed: string) {
  const match = typed.trim().match(/^(?:properties\/)?(\d{4,20})$/);
  return match ? match[1] : null;
}

/* ---------- Connecting ---------- */

async function brandSite(sql: Sql, organizationId: string) {
  const [org] = await withRetry(() => sql`select website from organizations where id = ${organizationId}`);
  const host = hostOf(org?.website);
  if (!host) throw new DraftRefused("Add your website's address first (Settings → Brand): search data is read for that site.");
  // Another account with this website: staff connect it, as they can tell whose the property is.
  const others = await withRetry(() => sql`select website from organizations where id <> ${organizationId} and website is not null`);
  if (others.some((other) => hostOf(other.website) === host)) {
    throw new DraftRefused("Another account here has this website too, so we connect its search data for you: reply to any of our emails and we'll do it.");
  }
  return { host, website: org.website as string };
}

function googleTrouble(error: unknown): never {
  if (error instanceof GoogleNotConfigured) throw new DraftRefused("Search data can't be connected from here yet. Reply to any of our emails and we'll connect it for you.");
  throw new DraftRefused(`Google didn't answer (${error instanceof Error ? error.message.slice(0, 200) : String(error)}). Try again in a minute.`);
}

/**
 * Connect Search Console: the first of the typed property's forms (or the
 * website's, left blank) that the service account can read, for this site
 * and no other account's.
 */
export async function connectSearchConsole(sql: Sql, organizationId: string, typed: string, actor: Actor, reader: GoogleReader = google) {
  const site = await brandSite(sql, organizationId);
  const candidates = searchConsoleCandidates(typed, site.website);
  if (!candidates.length) throw new DraftRefused('That isn\'t a Search Console property. It looks like "acme.com", "sc-domain:acme.com" or "https://www.acme.com/".');
  const foreign = candidates.find((candidate) => {
    const host = propertyHost(candidate);
    return !host || !sameSite(host, site.host);
  });
  if (foreign) throw new DraftRefused(`That property isn't for your website (${site.host}). Search data is read for your own site only.`);
  let sites: { siteUrl: string; permission: string }[];
  try {
    sites = await reader.sites();
  } catch (error) {
    googleTrouble(error);
  }
  const readable = new Map(sites.filter((item) => item.permission && item.permission !== "siteUnverifiedUser").map((item) => [item.siteUrl.toLowerCase(), item.siteUrl]));
  const found = candidates.map((candidate) => readable.get(candidate.toLowerCase())).find(Boolean);
  if (!found) {
    const account = serviceAccountEmail();
    throw new DraftRefused(
      `We can't read ${typed.trim() ? candidates[0] : `a Search Console property for ${site.host}`} yet. In Search Console, open Settings → Users and permissions → Add user, add ${account ?? "our service account"} with Restricted permission, then check again.`,
    );
  }
  const [taken] = await withRetry(() => sql`select 1 from analytics_connections where gsc_site_url = ${found} and organization_id <> ${organizationId} limit 1`);
  if (taken) throw new DraftRefused("That property is connected to another account here. Reply to any of our emails if it's yours.");
  await withRetry(() => sql`
    insert into analytics_connections (organization_id, gsc_site_url) values (${organizationId}, ${found})
    on conflict (organization_id) do update set gsc_site_url = excluded.gsc_site_url`);
  await record(sql, organizationId, actor, "search_data", null, { source: "search console", property: found });
  return { property: found };
}

/** Connect Analytics: a property the service account can read, with a web stream on this site, and no other account's. */
export async function connectAnalytics(sql: Sql, organizationId: string, typed: string, actor: Actor, reader: GoogleReader = google) {
  const site = await brandSite(sql, organizationId);
  const id = analyticsId(typed);
  if (!id) throw new DraftRefused("The Analytics property ID is a number, like 412345678 (Admin → Property details).");
  let streams: string[];
  try {
    const properties = await reader.properties();
    if (!properties.some((property) => property.id === id)) {
      const account = serviceAccountEmail();
      throw new DraftRefused(`We can't read property ${id} yet. In Analytics, open Admin → Property access management → Add users, add ${account ?? "our service account"} as a Viewer, then check again.`);
    }
    streams = await reader.streams(id);
  } catch (error) {
    if (error instanceof DraftRefused) throw error;
    googleTrouble(error);
  }
  if (!streams.some((address) => {
    const host = hostOf(address);
    return host !== null && sameSite(host, site.host);
  })) {
    throw new DraftRefused(`Property ${id} has no web stream for your website (${site.host}). Search data is read for your own site only.`);
  }
  const [taken] = await withRetry(() => sql`select 1 from analytics_connections where ga4_property_id = ${id} and organization_id <> ${organizationId} limit 1`);
  if (taken) throw new DraftRefused("That property is connected to another account here. Reply to any of our emails if it's yours.");
  await withRetry(() => sql`
    insert into analytics_connections (organization_id, ga4_property_id) values (${organizationId}, ${id})
    on conflict (organization_id) do update set ga4_property_id = excluded.ga4_property_id`);
  await record(sql, organizationId, actor, "search_data", null, { source: "analytics", property: id });
  return { property: id };
}

/** Stop reading one of them. What was read stays. */
export async function disconnectSearchData(sql: Sql, organizationId: string, source: "searchConsole" | "analytics", actor: Actor) {
  const rows =
    source === "searchConsole"
      ? await withRetry(() => sql`update analytics_connections set gsc_site_url = null where organization_id = ${organizationId} and gsc_site_url is not null returning 1`)
      : await withRetry(() => sql`update analytics_connections set ga4_property_id = null where organization_id = ${organizationId} and ga4_property_id is not null returning 1`);
  if (!rows.length) return false;
  await record(sql, organizationId, actor, "search_data", null, { source: source === "searchConsole" ? "search console" : "analytics", property: null });
  return true;
}
