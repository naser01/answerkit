/**
 * Proves the portal's access rules against the real database. Everything
 * happens inside one transaction that is always rolled back, so the test
 * users and memberships it creates are never kept.
 *
 *   npm run test:access
 *
 * Checks, table by table, that:
 * - a client sees exactly its own organization's rows and nothing else
 * - two clients never see each other's data
 * - an agency member sees every organization and the free-check leads
 * - a signed-in user with no membership, and an anonymous visitor, see nothing
 * - the portal roles cannot insert, change or delete anything
 * - members read their brand's workspace row (plan and
 *   summary) and article targets; nobody but the server reads workspace
 *   locks or private report links; nobody changes a plan, a lock or a link
 */
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { actAs, type PortalClaims } from "../lib/access.ts";
import { connectReady, type Sql } from "../lib/db.ts";

type Tx = postgres.TransactionSql;

/**
 * How to list a table's rows, and how to find the organization each row
 * belongs to. Server-only tables: no portal user sees any row.
 */
const TABLES: { name: string; visible: string; truth: string; serverOnly?: boolean }[] = [
  { name: "organizations", visible: "select id::text from organizations", truth: "select id::text, id as org from organizations" },
  {
    name: "analytics_connections",
    visible: "select organization_id::text as id from analytics_connections",
    truth: "select organization_id::text as id, organization_id as org from analytics_connections",
  },
  { name: "articles", visible: "select id::text from articles", truth: "select id::text, organization_id as org from articles" },
  {
    name: "article_daily",
    visible: "select article_id::text || ':' || day::text as id from article_daily",
    truth: `select d.article_id::text || ':' || d.day::text as id, a.organization_id as org
            from article_daily d join articles a on a.id = d.article_id`,
  },
  // Sales-only: no organization, so only personas with seesLeads may see rows.
  { name: "leads", visible: "select id::text from leads", truth: "select id::text, null::uuid as org from leads" },
  // Hosted workspaces.
  {
    name: "workspaces",
    visible: "select organization_id::text as id from workspaces",
    truth: "select organization_id::text as id, organization_id as org from workspaces",
  },
  {
    name: "article_targets",
    visible: "select article_id::text || ':' || question_id as id from article_targets",
    truth: `select t.article_id::text || ':' || t.question_id as id, a.organization_id as org
            from article_targets t join articles a on a.id = t.article_id`,
  },
  {
    name: "workspace_locks",
    visible: "select organization_id::text as id from workspace_locks",
    truth: "select organization_id::text as id, organization_id as org from workspace_locks",
    serverOnly: true,
  },
  {
    name: "report_links",
    visible: "select token as id from report_links",
    truth: "select token as id, organization_id as org from report_links",
    serverOnly: true,
  },
];

type Persona = {
  label: string;
  role: "authenticated" | "anon";
  userId: string | null;
  /** The organizations whose rows it should see. */
  orgs: string[];
  /** Agency staff also see work clients haven't been sent yet. */
  staff: boolean;
  /** Free-check leads: owners and strategists only. */
  seesLeads: boolean;
};

class Done extends Error {
  value: unknown;
  constructor(value: unknown) {
    super("rollback");
    this.value = value;
  }
}

/**
 * Runs work as a portal user inside a savepoint that is always rolled back.
 * Uses actAs, the same function the portal uses for every page.
 */
async function asPersona<T>(tx: Tx, persona: Persona, work: (sp: Tx) => Promise<T>): Promise<T> {
  const claims: PortalClaims =
    persona.role === "authenticated" && persona.userId
      ? { role: "authenticated", sub: persona.userId }
      : { role: "anon" };
  try {
    await tx.savepoint(async (sp) => {
      await actAs(sp as unknown as Sql, claims);
      const [{ current_user: role }] = await sp`select current_user`;
      if (role !== persona.role) throw new Error(`Expected to act as ${persona.role}, but queries ran as ${role}`);
      throw new Done(await work(sp as unknown as Tx));
    });
  } catch (error) {
    if (error instanceof Done) return error.value as T;
    throw error;
  }
  throw new Error("unreachable");
}

/** Tries a statement that must not succeed; true if it was refused or changed nothing. */
async function refused(sp: Tx, statement: string) {
  try {
    let count = 0;
    await sp.savepoint(async (inner) => {
      const result = await inner.unsafe(statement);
      count = result.count;
      throw new Done(null);
    });
    return count === 0;
  } catch (error) {
    if (error instanceof Done) return true;
    return (error as { code?: string }).code === "42501" || /row-level security|permission denied|not allowed/i.test((error as Error).message);
  }
}

const sql = await connectReady();
let failures = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
};

try {
  await sql.begin(async (tx) => {
    // Two brands of its own, beside whatever is there.
    const tag = randomUUID().slice(0, 8);
    const orgs = await tx`
      insert into organizations (slug, name, kind, website) values
        (${`access-a-${tag}`}, 'Access test A', 'client', ${`https://access-a-${tag}.example`}),
        (${`access-b-${tag}`}, 'Access test B', 'client', ${`https://access-b-${tag}.example`})
      returning id::text, name`;
    const [orgA, orgB] = orgs;

    const users = {
      clientA: randomUUID(),
      clientB: randomUUID(),
      owner: randomUUID(),
      strategistA: randomUUID(),
      writerB: randomUUID(),
      stranger: randomUUID(),
    };
    for (const [name, id] of Object.entries(users)) {
      await tx`
        insert into auth.users (id, aud, role, email)
        values (${id}, 'authenticated', 'authenticated', ${`${name.toLowerCase()}-${id.slice(0, 8)}@access-test.invalid`})`;
    }
    await tx`
      insert into organization_members (organization_id, user_id, role)
      values (${orgA.id}, ${users.clientA}, 'client_admin'), (${orgB.id}, ${users.clientB}, 'client_viewer')`;
    await tx`insert into agency_members (user_id, role) values
      (${users.owner}, 'owner'), (${users.strategistA}, 'strategist'), (${users.writerB}, 'writer')`;
    await tx`insert into agency_assignments (user_id, organization_id) values
      (${users.strategistA}, ${orgA.id}), (${users.writerB}, ${orgB.id})`;

    // An article with traffic and a Google connection for each brand.
    for (const [index, org] of [orgA, orgB].entries()) {
      const url = `https://access-test-${index}.example/article`;
      const [article] = await tx`
        insert into articles (organization_id, url, url_key, title)
        values (${org.id}, ${url}, public.url_key(${url}), 'Access test article') returning id`;
      await tx`insert into article_daily (article_id, day, views) values (${article.id}, current_date, 5)`;
      await tx`
        insert into analytics_connections (organization_id, ga4_property_id) values (${org.id}, '123456789')
        on conflict (organization_id) do nothing`;
      // A workspace row, an article target, a report link and a held lock.
      await tx`insert into workspaces (organization_id) values (${org.id}) on conflict (organization_id) do nothing`;
      await tx`insert into article_targets (article_id, question_id, question_text) values (${article.id}, ${`q-0000000${index}`}, 'Access test question?')`;
      await tx`
        insert into report_links (token, organization_id, check_id, expires_at)
        values (${`access-test-${index}-${randomUUID().replace(/-/g, "")}`}, ${org.id}, ${`access-test-${index}`}, now() + interval '1 day')`;
      await tx`
        insert into workspace_locks (organization_id, token, holder, locked_until) values (${org.id}, ${randomUUID()}, 'access test', now() + interval '1 minute')
        on conflict (organization_id) do nothing`;
    }

    // What exists, seen as the database owner (row level security does not apply).
    const truth = new Map<string, { id: string; org: string | null; client_visible?: boolean }[]>();
    for (const table of TABLES) truth.set(table.name, [...(await tx.unsafe(table.truth))] as never);
    const everyOrg = (await tx`select id::text from organizations`).map((row) => row.id as string);

    const personas: Persona[] = [
      { label: `client admin of ${orgA.name}`, role: "authenticated", userId: users.clientA, orgs: [orgA.id], staff: false, seesLeads: false },
      { label: `client viewer of ${orgB.name}`, role: "authenticated", userId: users.clientB, orgs: [orgB.id], staff: false, seesLeads: false },
      { label: "agency owner", role: "authenticated", userId: users.owner, orgs: everyOrg, staff: true, seesLeads: true },
      { label: `strategist assigned to ${orgA.name}`, role: "authenticated", userId: users.strategistA, orgs: [orgA.id], staff: true, seesLeads: true },
      { label: `writer assigned to ${orgB.name}`, role: "authenticated", userId: users.writerB, orgs: [orgB.id], staff: true, seesLeads: false },
      { label: "signed in, no membership", role: "authenticated", userId: users.stranger, orgs: [], staff: false, seesLeads: false },
      { label: "anonymous visitor", role: "anon", userId: null, orgs: [], staff: false, seesLeads: false },
    ];

    console.log(`Organizations under test: A = ${orgA.name}, B = ${orgB.name}\n`);

    for (const persona of personas) {
      console.log(persona.label);
      await asPersona(tx, persona, async (sp) => {
        for (const table of TABLES) {
          const rows = truth.get(table.name)!;
          const expected = new Set(
            rows
              .filter((row) =>
                table.serverOnly
                  ? false
                  : row.org === null
                    ? persona.seesLeads
                    : persona.orgs.includes(row.org) && (persona.staff || row.client_visible !== false),
              )
              .map((row) => row.id),
          );
          const visible = new Set(([...(await sp.unsafe(table.visible))] as unknown as { id: string }[]).map((row) => row.id));
          const extra = [...visible].filter((id) => !expected.has(id));
          const missing = [...expected].filter((id) => !visible.has(id));
          check(
            extra.length === 0 && missing.length === 0,
            `${table.name}: sees ${visible.size} of ${rows.length}` +
              (extra.length ? `, ${extra.length} it must not see` : "") +
              (missing.length ? `, ${missing.length} of its own missing` : ""),
          );
        }

        const memberships = await sp`select organization_id::text, user_id::text from organization_members`;
        const allowed = memberships.every(
          (row) => row.user_id === persona.userId || (persona.staff && persona.orgs.includes(row.organization_id)),
        );
        check(allowed, `organization_members: sees ${memberships.length} row(s)${allowed ? "" : ", including ones it must not"}`);

        const agencyRows = await sp`select user_id::text from agency_members`;
        const agencyOk = persona.staff ? agencyRows.length >= 1 : agencyRows.length === 0;
        check(agencyOk, `agency_members: sees ${agencyRows.length} row(s)`);

        const assignments = await sp`select user_id::text from agency_assignments`;
        const assignmentsOk =
          persona.userId === users.owner
            ? assignments.length >= 2
            : assignments.every((row) => row.user_id === persona.userId) &&
              (persona.staff ? assignments.length >= 1 : assignments.length === 0);
        check(assignmentsOk, `agency_assignments: sees ${assignments.length} row(s)`);

        const target = persona.orgs[0] ?? orgA.id;
        const writes = [
          `update organizations set name = name || ' (changed)' where id = '${target}'`,
          `insert into organization_members (organization_id, user_id) values ('${orgB.id}', '${persona.userId ?? users.stranger}')`,
          `insert into agency_members (user_id, role) values ('${persona.userId ?? users.stranger}', 'owner')`,
          `insert into agency_assignments (user_id, organization_id) values ('${users.writerB}', '${orgA.id}')`,
          // Plans, locks and report links are the server's alone.
          `update workspaces set plan = 'pro', status = 'paused' where organization_id = '${target}'`,
          `update workspaces set summary = '{}'::jsonb where organization_id = '${target}'`,
          `delete from workspaces where organization_id = '${target}'`,
          `insert into workspace_locks (organization_id, token, holder, locked_until) values ('${orgB.id}', gen_random_uuid(), 'x', now() + interval '1 hour')`,
          `delete from workspace_locks where organization_id = '${target}'`,
          `update workspace_locks set locked_until = now() + interval '1 day' where organization_id = '${target}'`,
          `insert into report_links (token, organization_id, check_id, expires_at) values ('access-test-forged-${persona.label.length}xxxxxxxx', '${target}', 'x', now() + interval '1 year')`,
          `update report_links set expires_at = now() + interval '10 years' where organization_id = '${target}'`,
          `delete from report_links where organization_id = '${target}'`,
        ];
        // Article targets: only staff who write for the brand may link them.
        for (const org of [orgA, orgB].filter((org) => !(persona.staff && persona.orgs.includes(org.id)))) {
          writes.push(
            `insert into article_targets (article_id, question_id, question_text) select id, 'q-ffffffff', 'Forged?' from articles where organization_id = '${org.id}'`,
            `delete from article_targets where article_id in (select id from articles where organization_id = '${org.id}')`,
          );
        }
        for (const statement of writes) {
          check(await refused(sp, statement), `refused: ${statement.split(" where ")[0].split(" values ")[0]}`);
        }
      });
      console.log("");
    }

    throw new Done(null);
  });
} catch (error) {
  if (!(error instanceof Done)) {
    console.error(error instanceof Error ? error.message : error);
    failures++;
  }
} finally {
  await sql.end();
}

console.log(failures ? `${failures} check(s) failed` : "All access checks passed. Nothing was kept (the transaction was rolled back).");
process.exitCode = failures ? 1 : 0;
