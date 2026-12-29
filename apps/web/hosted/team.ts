import { createClient } from "@supabase/supabase-js";
import { sendLogged, siteLink, type Sender } from "./lib/email.ts";
import { withRetry, type Sql } from "./lib/db.ts";
import { loadEnv } from "./lib/env.ts";
import { DraftRefused, record, screenOrg, type Actor, type DraftRights, type ScreenOrg } from "./drafts.ts";
import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   Settings → Team: who has access to a brand, as rows;
   invite someone (an address and a role), change a role, remove
   someone, send an invitation again. For the brand's client admins and
   the agency's owner (can_manage_members, asked of the database as the
   signed-in person before the server changes anything, by the id it
   returned).

   - Ten people a brand, any mix of admins and viewers.
   - The last admin can't be removed or made a viewer: the brand's
     members are locked for the change, so two admins can't each demote
     the other at the same moment.
   - Someone new gets an invitation link (Supabase makes the account, as
     `npm run portal:users -- invite` does); someone who can already sign
     in gets a note that they have access, and signs in as usual.
   - The list is read as the signed-in person, through brand_members(),
     which gives nothing to anyone who can't manage the brand's members.
   --------------------------------------------------------------- */

export const TEAM_LIMIT = 10;
export const ROLES = ["client_admin", "client_viewer"] as const;
export type Role = (typeof ROLES)[number];
/** Invitations sent again to one person in a day, at most. */
const RESENDS_A_DAY = 3;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;

export type Member = {
  userId: string;
  email: string;
  role: Role;
  since: Date;
  /** They've signed in at least once (an invitation not yet taken up is still waiting). */
  signedIn: boolean;
  you: boolean;
};

export type TeamScreen = { org: ScreenOrg; rights: DraftRights; members: Member[]; limit: number };

/** The brand's team, for those who manage its members (null for anyone else). Asked as the viewer: one flight. */
export async function loadTeam(sql: Sql, slug: string, userId: string): Promise<TeamScreen | null> {
  const [found, rows] = await Promise.all([
    screenOrg(sql, slug),
    sql`select * from public.brand_members((select id from organizations where slug = ${slug}))`,
  ]);
  if (!found || !found.rights.members) return null;
  return {
    org: found.org,
    rights: found.rights,
    members: rows.map((row) => ({
      userId: row.user_id as string,
      email: row.email as string,
      role: row.role as Role,
      since: new Date(row.since),
      signedIn: Boolean(row.signed_in),
      you: row.user_id === userId,
    })),
    limit: TEAM_LIMIT,
  };
}

/** The account side, so tests can stand in for Supabase. */
export type TeamAuth = {
  /** A one-time link for someone to set up their access: an invitation (the account is made if it isn't there), or a password reset for an account that can't take one. */
  accessLink(email: string): Promise<{ userId: string; tokenHash: string; type: "invite" | "recovery" }>;
};

/** Supabase's admin API, with the service role key from this server's environment. */
export function supabaseTeamAuth(): TeamAuth {
  loadEnv();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Inviting needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the server's environment.");
  const admin = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }).auth.admin;
  return {
    async accessLink(email) {
      const invited = await admin().generateLink({ type: "invite", email });
      if (!invited.error && invited.data?.user && invited.data.properties?.hashed_token) {
        return { userId: invited.data.user.id, tokenHash: invited.data.properties.hashed_token, type: "invite" };
      }
      // An account that was confirmed some other way but has no password: a link to choose one.
      const reset = await admin().generateLink({ type: "recovery", email });
      if (reset.error || !reset.data?.user || !reset.data.properties?.hashed_token) throw new Error(`Supabase couldn't make the link: ${(reset.error ?? invited.error)?.message ?? "no token returned"}`);
      return { userId: reset.data.user.id, tokenHash: reset.data.properties.hashed_token, type: "recovery" };
    },
  };
}

const confirmUrl = (tokenHash: string, type: "invite" | "recovery") => siteLink(`/auth/confirm?token_hash=${encodeURIComponent(tokenHash)}&type=${type}`);

async function inTransaction<T>(sql: Sql, work: (tx: Sql) => Promise<T>): Promise<T> {
  const handle = sql as unknown as { begin?: (fn: (tx: unknown) => Promise<T>) => Promise<T>; savepoint: (fn: (tx: unknown) => Promise<T>) => Promise<T> };
  return typeof handle.begin === "function" ? handle.begin((tx) => work(tx as Sql)) : handle.savepoint((tx) => work(tx as Sql));
}

/** The person with this address, if there's an account: whether they can sign in already (a password, or they have before). */
async function findUser(sql: Sql, email: string) {
  const [user] = await withRetry(() => sql`
    select id, (coalesce(encrypted_password, '') <> '' or last_sign_in_at is not null) as can_sign_in
    from auth.users where lower(email) = ${email}`);
  return user ? { id: user.id as string, canSignIn: Boolean(user.can_sign_in) } : null;
}

async function brandOf(sql: Sql, organizationId: string) {
  const [org] = await withRetry(() => sql`select name, slug from organizations where id = ${organizationId}`);
  if (!org) throw new DraftRefused("There's no such brand.");
  return { name: org.name as string, slug: org.slug as string };
}

async function inviterOf(sql: Sql, actor: Actor) {
  if (!actor.userId) return null;
  const [row] = await withRetry(() => sql`select email from auth.users where id = ${actor.userId}`);
  return (row?.email as string | undefined) ?? null;
}

const roleWords = (role: Role) => (role === "client_admin" ? "an admin" : "a viewer");

/** The invitation, or the note that they have access: one email, logged once. */
async function sendInvite(
  sql: Sql,
  input: { to: string; organizationId: string; brand: { name: string; slug: string }; role: Role; by: string | null; link: { tokenHash: string; type: "invite" | "recovery" } | null; key: string },
  send?: Sender,
) {
  const who = input.by ? `${input.by} invited you` : "You've been invited";
  const can = input.role === "client_admin" ? "review and approve its articles, and change its settings" : "see its articles, visibility and site health";
  return sendLogged(
    sql,
    {
      kind: "invite",
      dedupeKey: input.key,
      organizationId: input.organizationId,
      email: input.link
        ? {
            to: input.to,
            subject: `You've been invited to ${input.brand.name} on ${instance.name}`,
            heading: `Join ${input.brand.name}`,
            paragraphs: [`${who} to ${input.brand.name}'s workspace on ${instance.name}, as ${roleWords(input.role)}: you'll ${can}.`, "Use the button to choose a password and open it."],
            button: { label: "Set up your access", url: confirmUrl(input.link.tokenHash, input.link.type) },
            footer: "The link works once and expires soon. If it has expired, ask whoever invited you to send it again.",
          }
        : {
            to: input.to,
            subject: `You now have access to ${input.brand.name} on ${instance.name}`,
            heading: `You can open ${input.brand.name}`,
            paragraphs: [`${who} to ${input.brand.name}'s workspace on ${instance.name}, as ${roleWords(input.role)}: you'll ${can}.`, "Sign in as usual: it's in your list of brands."],
            button: { label: "Open it", url: siteLink(`/portal/${input.brand.slug}`) },
            footer: "If you didn't expect this, you can ignore it, or ask whoever invited you to remove you.",
          },
    },
    send,
  );
}

/**
 * Invites someone to the brand: an account for a new address (unconfirmed
 * until they take up the link), and their membership with the role.
 * Refused for an address already on the team, and past ten people.
 */
export async function inviteMember(sql: Sql, organizationId: string, input: { email: string; role: string }, actor: Actor, deps: { auth: TeamAuth; send?: Sender }) {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) throw new DraftRefused("Enter the person's email address.");
  if (!(ROLES as readonly string[]).includes(input.role)) throw new DraftRefused("Choose admin or viewer.");
  const role = input.role as Role;
  const brand = await brandOf(sql, organizationId);
  const existing = await findUser(sql, email);
  if (existing) {
    const [member] = await withRetry(() => sql`select 1 from organization_members where organization_id = ${organizationId} and user_id = ${existing.id}`);
    if (member) throw new DraftRefused(`${email} is on the team already.`);
  }
  const [{ n }] = await withRetry(() => sql`select count(*)::int as n from organization_members where organization_id = ${organizationId}`);
  if (n >= TEAM_LIMIT) throw new DraftRefused(`A brand can have ${TEAM_LIMIT} people. Remove someone first.`);
  // Someone who can sign in already is only given access; anyone else gets a link to set up theirs.
  const link = existing?.canSignIn ? null : await deps.auth.accessLink(email);
  const userId = existing?.canSignIn ? existing.id : link!.userId;
  const added = await withRetry(() =>
    inTransaction(sql, async (tx) => {
      // The brand's members are locked while they're counted, so two invitations can't pass the limit together.
      await tx`select 1 from organizations where id = ${organizationId} for update`;
      const [{ count }] = await tx`select count(*)::int as count from organization_members where organization_id = ${organizationId}`;
      if (count >= TEAM_LIMIT) return "full" as const;
      const rows = await tx`
        insert into organization_members (organization_id, user_id, role) values (${organizationId}, ${userId}, ${role})
        on conflict (organization_id, user_id) do nothing returning user_id`;
      return rows.length ? ("added" as const) : ("there" as const);
    }),
  );
  if (added === "full") throw new DraftRefused(`A brand can have ${TEAM_LIMIT} people. Remove someone first.`);
  if (added === "there") throw new DraftRefused(`${email} is on the team already.`);
  const sent = await sendInvite(sql, { to: email, organizationId, brand, role, by: await inviterOf(sql, actor), link, key: `invite:${organizationId}:${userId}:${link ? link.tokenHash.slice(-16) : Date.now()}` }, deps.send);
  await record(sql, organizationId, actor, "member", null, { decision: "invite", role, member: userId, link: Boolean(link) });
  return { userId, link: Boolean(link), emailed: sent.status };
}

/** The brand's members, locked for a change; the target's row; and how many admins there are. */
async function lockedMembers(tx: Sql, organizationId: string, userId: string) {
  await tx`select 1 from organizations where id = ${organizationId} for update`;
  const rows = await tx`select user_id, role from organization_members where organization_id = ${organizationId}`;
  const target = rows.find((row) => row.user_id === userId);
  if (!target) throw new DraftRefused("That person isn't on the team any more.");
  return { target: { userId, role: target.role as Role }, admins: rows.filter((row) => row.role === "client_admin").length };
}

/** A member's role changed. The brand's only admin can't be made a viewer. False when it was that already. */
export async function changeMemberRole(sql: Sql, organizationId: string, userId: string, role: string, actor: Actor) {
  if (!(ROLES as readonly string[]).includes(role)) throw new DraftRefused("Choose admin or viewer.");
  const changed = await withRetry(() =>
    inTransaction(sql, async (tx) => {
      const { target, admins } = await lockedMembers(tx, organizationId, userId);
      if (target.role === role) return false;
      if (target.role === "client_admin" && admins <= 1) throw new DraftRefused("They're the brand's only admin. Make someone else an admin first.");
      await tx`update organization_members set role = ${role} where organization_id = ${organizationId} and user_id = ${userId}`;
      return true;
    }),
  );
  if (changed) await record(sql, organizationId, actor, "member", null, { decision: "role", role, member: userId });
  return changed;
}

/** Someone removed from the brand (their account stays; they no longer see it). The last admin can't be. */
export async function removeMember(sql: Sql, organizationId: string, userId: string, actor: Actor) {
  await withRetry(() =>
    inTransaction(sql, async (tx) => {
      const { target, admins } = await lockedMembers(tx, organizationId, userId);
      if (target.role === "client_admin" && admins <= 1) throw new DraftRefused("They're the brand's only admin, so they can't be removed. Make someone else an admin first.");
      await tx`delete from organization_members where organization_id = ${organizationId} and user_id = ${userId}`;
    }),
  );
  await record(sql, organizationId, actor, "member", null, { decision: "remove", member: userId });
  return true;
}

/** An invitation not yet taken up, sent again with a new link (three a day at most). */
export async function resendInvite(sql: Sql, organizationId: string, userId: string, actor: Actor, deps: { auth: TeamAuth; send?: Sender }) {
  const [row] = await withRetry(() => sql`
    select m.role, u.email, (coalesce(u.encrypted_password, '') <> '' or u.last_sign_in_at is not null) as can_sign_in
    from organization_members m join auth.users u on u.id = m.user_id
    where m.organization_id = ${organizationId} and m.user_id = ${userId}`);
  if (!row) throw new DraftRefused("That person isn't on the team any more.");
  if (row.can_sign_in) throw new DraftRefused(`${row.email} can sign in already: there's no invitation to send again.`);
  const email = String(row.email).toLowerCase();
  const [{ n }] = await withRetry(() => sql`
    select count(*)::int as n from email_log
    where kind = 'invite' and organization_id = ${organizationId} and lower(to_email) = ${email} and created_at > now() - interval '1 day'`);
  if (n >= RESENDS_A_DAY) throw new DraftRefused(`${email} has had ${n} invitations today. Try again tomorrow.`);
  const link = await deps.auth.accessLink(email);
  const sent = await sendInvite(sql, { to: email, organizationId, brand: await brandOf(sql, organizationId), role: row.role as Role, by: await inviterOf(sql, actor), link, key: `invite:${organizationId}:${userId}:${link.tokenHash.slice(-16)}` }, deps.send);
  await record(sql, organizationId, actor, "member", null, { decision: "resend", member: userId });
  return { emailed: sent.status };
}
