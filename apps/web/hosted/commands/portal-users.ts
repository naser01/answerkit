/**
 * Gives people access to the client portal. Prints a one-time link for
 * you to send them yourself (nothing is emailed by this command).
 *
 *   npm run portal:users -- invite client@acme.com --org acme [--role client_admin] [--email]
 *   npm run portal:users -- agency you@youragency.example --role owner
 *   npm run portal:users -- link client@acme.com          (new password link)
 *   npm run portal:users -- remove client@acme.com --org acme
 *   npm run portal:users -- remove you@youragency.example --agency
 *   npm run portal:users -- assign you@youragency.example --org acme    (staff: give a strategist or writer a brand)
 *   npm run portal:users -- unassign you@youragency.example --org acme
 *   npm run portal:users -- list [--org acme]
 *
 * Client roles: client_viewer (default) reads the portal; client_admin can
 * also approve, ask for changes to, or decline drafts, and change the
 * brand's settings and team.
 * Agency roles: owner sees and manages every brand; strategist sees and
 * manages assigned brands; writer sees assigned brands and edits their
 * drafts only.
 *
 * --email sends the link by email as well (Resend; see hosted/lib/email.ts
 * for the test mode that redirects everything to your own address).
 *
 * Links work once and expire after the project's email link lifetime
 * (Supabase default: 1 hour; up to 24 hours under Authentication settings).
 */
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { connectReady, type Sql } from "../lib/db.ts";
import { loadEnv, requireEnv } from "../lib/env.ts";
import { emailInvite } from "../lib/notifications.ts";

const { positionals, values: args } = parseArgs({
  allowPositionals: true,
  options: {
    org: { type: "string" },
    role: { type: "string" },
    agency: { type: "boolean", default: false },
    email: { type: "boolean", default: false },
  },
});
const [command, rawEmail] = positionals;
const email = rawEmail?.trim().toLowerCase();

const CLIENT_ROLES = ["client_viewer", "client_admin"];
const AGENCY_ROLES = ["owner", "strategist", "writer"];

function usage(): never {
  console.error(
    "Usage: npm run portal:users -- <invite|agency|assign|unassign|link|remove|list> [email] [--org <slug>] [--role <role>] [--agency]",
  );
  process.exit(1);
}

function admin() {
  return createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  }).auth.admin;
}

function siteUrl() {
  loadEnv();
  return (process.env.SITE_URL ?? "http://localhost:3100").replace(/\/$/, "");
}

async function findUser(sql: Sql, address: string) {
  const [user] = await sql`
    select id, email, email_confirmed_at, last_sign_in_at,
           (encrypted_password is not null and encrypted_password <> '') as has_password
    from auth.users where lower(email) = ${address}`;
  return user as
    | { id: string; email: string; email_confirmed_at: Date | null; last_sign_in_at: Date | null; has_password: boolean }
    | undefined;
}

/** Creates the user if needed and returns a link that lets them set a password. */
async function accessLink(sql: Sql, address: string) {
  const existing = await findUser(sql, address);
  // Someone who has never finished setting up gets a fresh invite; anyone else a password reset.
  const type = !existing || !existing.has_password ? "invite" : "recovery";
  const { data, error } = await admin().generateLink({ type, email: address });
  if (error || !data?.properties?.hashed_token || !data.user) {
    throw new Error(`Supabase couldn't create the link: ${error?.message ?? "no token returned"}`);
  }
  const link = `${siteUrl()}/auth/confirm?token_hash=${encodeURIComponent(data.properties.hashed_token)}&type=${type}`;
  return { userId: data.user.id, link, created: !existing, type };
}

async function orgBySlug(sql: Sql, slug: string | undefined) {
  if (!slug) throw new Error("Add --org <slug>. Run `npm run portal:users -- list` to see brands.");
  const [org] = await sql`select id, name, slug from organizations where slug = ${slug}`;
  if (!org) throw new Error(`No brand with slug "${slug}".`);
  return org as { id: string; name: string; slug: string };
}

/** Prints the link, and with --email also sends it (see hosted/lib/email.ts for test mode). */
async function deliverLink(
  sql: Sql,
  result: { link: string; created: boolean; type: string },
  address: string,
  brand?: { id: string; name: string },
) {
  console.log(result.created ? `Created an account for ${address}.` : `${address} already had an account.`);
  console.log(`\nTheir link (works once, expires in about an hour by default):\n\n  ${result.link}\n`);
  console.log(
    result.type === "invite"
      ? "It opens a page where they choose a password, then lands on their dashboard."
      : "It opens a page where they set a new password, then lands on their dashboard.",
  );
  if (!args.email) {
    console.log("Send it yourself, or add --email to email it.");
    return;
  }
  const sent = await emailInvite(sql, {
    to: address,
    link: result.link,
    type: result.type === "recovery" ? "recovery" : "invite",
    brand: brand?.name ?? null,
    organizationId: brand?.id ?? null,
  });
  console.log(
    sent.status === "sent"
      ? `Emailed to ${sent.deliveredTo}${sent.deliveredTo !== address ? " (test mode: EMAIL_REDIRECT_TO)" : ""}.`
      : `Not emailed (${sent.status}): ${"error" in sent && sent.error ? sent.error : "already sent"}. Send the link yourself.`,
  );
}

const sql = await connectReady();
try {
  switch (command) {
    case "invite": {
      if (!email) usage();
      const role = args.role ?? "client_viewer";
      if (!CLIENT_ROLES.includes(role)) throw new Error(`--role must be one of ${CLIENT_ROLES.join(", ")}`);
      const org = await orgBySlug(sql, args.org);
      const existing = await findUser(sql, email);
      if (existing?.has_password) {
        // Already set up: just grant access. They sign in as usual.
        await sql`
          insert into organization_members (organization_id, user_id, role) values (${org.id}, ${existing.id}, ${role})
          on conflict (organization_id, user_id) do update set role = excluded.role`;
        console.log(`${email} can now see ${org.name} (${role}). They sign in with their existing password.`);
        break;
      }
      const result = await accessLink(sql, email);
      await sql`
        insert into organization_members (organization_id, user_id, role) values (${org.id}, ${result.userId}, ${role})
        on conflict (organization_id, user_id) do update set role = excluded.role`;
      console.log(`Gave ${email} access to ${org.name} (${role}).`);
      await deliverLink(sql, result, email, org);
      break;
    }

    case "agency": {
      if (!email) usage();
      const role = args.role ?? "strategist";
      if (!AGENCY_ROLES.includes(role)) throw new Error(`--role must be one of ${AGENCY_ROLES.join(", ")}`);
      const existing = await findUser(sql, email);
      const result = existing?.has_password ? null : await accessLink(sql, email);
      const userId = existing?.id ?? result!.userId;
      await sql`
        insert into agency_members (user_id, role) values (${userId}, ${role})
        on conflict (user_id) do update set role = excluded.role`;
      console.log(
        role === "owner"
          ? `${email} is now an agency owner and can see every brand.`
          : `${email} is now agency ${role}. Give them brands with: npm run portal:users -- assign ${email} --org <slug>`,
      );
      if (result) await deliverLink(sql, result, email);
      break;
    }

    case "link": {
      if (!email) usage();
      if (!(await findUser(sql, email))) throw new Error(`No account for ${email}. Use invite first.`);
      await deliverLink(sql, await accessLink(sql, email), email);
      break;
    }

    case "remove": {
      if (!email) usage();
      const user = await findUser(sql, email);
      if (!user) throw new Error(`No account for ${email}.`);
      if (args.agency) {
        const removed = await sql`delete from agency_members where user_id = ${user.id}`;
        console.log(removed.count ? `${email} is no longer agency staff.` : `${email} wasn't agency staff.`);
      } else {
        const org = await orgBySlug(sql, args.org);
        const removed = await sql`delete from organization_members where organization_id = ${org.id} and user_id = ${user.id}`;
        console.log(removed.count ? `${email} can no longer see ${org.name}.` : `${email} didn't have access to ${org.name}.`);
      }
      break;
    }

    case "assign":
    case "unassign": {
      if (!email) usage();
      const org = await orgBySlug(sql, args.org);
      const user = await findUser(sql, email);
      const [member] = user ? await sql`select role from agency_members where user_id = ${user.id}` : [];
      if (!user || !member) throw new Error(`${email} isn't agency staff. Add them first: npm run portal:users -- agency ${email} --role strategist`);
      if (command === "assign") {
        await sql`insert into agency_assignments (user_id, organization_id) values (${user.id}, ${org.id}) on conflict do nothing`;
        console.log(
          member.role === "owner"
            ? `${email} is an owner and already sees every brand; assignment recorded anyway.`
            : `${email} (${member.role}) now works on ${org.name}.`,
        );
      } else {
        const removed = await sql`delete from agency_assignments where user_id = ${user.id} and organization_id = ${org.id}`;
        console.log(removed.count ? `${email} no longer works on ${org.name}.` : `${email} wasn't assigned to ${org.name}.`);
      }
      break;
    }

    case "list": {
      const orgs = args.org
        ? [await orgBySlug(sql, args.org)]
        : ((await sql`select id, name, slug from organizations order by kind, name`) as unknown as { id: string; name: string; slug: string }[]);
      const staff = await sql`
        select u.email, a.role, u.last_sign_in_at,
               coalesce(array_agg(o.name order by o.name) filter (where o.id is not null), '{}') as brands
        from agency_members a join auth.users u on u.id = a.user_id
        left join agency_assignments x on x.user_id = a.user_id
        left join organizations o on o.id = x.organization_id
        group by u.email, a.role, u.last_sign_in_at order by u.email`;
      if (!args.org) {
        console.log("Agency staff:");
        if (!staff.length) console.log("  none yet");
        for (const row of staff) {
          const scope = row.role === "owner" ? "every brand" : row.brands.length ? row.brands.join(", ") : "no brands assigned yet";
          console.log(`  ${row.email}  ${row.role}  (${scope})  ${row.last_sign_in_at ? "signed in" : "not signed in yet"}`);
        }
        console.log("");
      }
      for (const org of orgs) {
        const members = await sql`
          select u.email, m.role, u.last_sign_in_at from organization_members m join auth.users u on u.id = m.user_id
          where m.organization_id = ${org.id} order by u.email`;
        console.log(`${org.name}  (--org ${org.slug})`);
        if (!members.length) console.log("  no client users");
        for (const row of members) console.log(`  ${row.email}  ${row.role}  ${row.last_sign_in_at ? "signed in" : "not signed in yet"}`);
      }
      break;
    }

    default:
      usage();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
