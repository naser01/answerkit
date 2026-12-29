import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import {
  BundleError,
  bundleSecrets,
  CORE_VERSION,
  domainOf,
  FileCheckStore,
  FILES,
  isWorkspace,
  loadPlan,
  loadWorkspace,
  monthSpending,
  packWorkspace,
  readBundle,
  unpackBundle,
  writeProfile,
} from "@answerkit/core";
import { siteLink, sendLogged, type Sender } from "./lib/email.ts";
import { staffRecipients } from "./lib/notifications.ts";
import { withRetry, type Sql } from "./lib/db.ts";
import { cancelPlan, subscriptionHolds, type BillingProvider } from "./billing.ts";
import { DraftRefused, record, type Actor } from "./drafts.ts";
import { paidPlanLimits, TRIAL_LIMITS, type PaidPlan } from "./plans.ts";
import { keyFilesIn, withWorkspaceLock, workspaceDir, workspacesRoot } from "./workspaces.ts";
import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   The bridge: the kit and the hosted plans are one product.

   - In: `answerkit connect --code <code>` sends the kit's workspace,
     whole (history, questions, facts, plan, drafts; never keys), to the
     account the code belongs to. Codes are made on the account's Setup
     page by its client admins and managers, shown once, kept only as a
     hash, and work once, within an hour, before the account's first run.
     The bundle is checked before anything is written (size, every path
     and checksum, nothing that looks like a key, the same website), then
     unpacked beside the workspace and swapped in under its lock. The
     account's starting workspace is moved aside, never deleted.
   - Out: an export is the same bundle format the kit makes, so
     `npx answerkit unpack` recreates the workspace on a laptop.
   - Up: the owner hands a hosted brand over to Managed. A strategist is
     assigned and the plan becomes managed; the workspace's files don't
     change, writing carries on as on the plan it came from, and checks
     follow a schedule staff can change. A Paddle plan ends at the close
     of the period paid for. Clients can ask for it from Billing.
   --------------------------------------------------------------- */

const CODE = /^gak_[A-Za-z0-9_-]{32}$/;
export const CONNECT = {
  /** How long a code works. */
  ttlMs: 60 * 60_000,
  /** Codes one brand may make in a day. */
  perDay: 10,
  /** The bundle as sent (gzipped), and unpacked. */
  maxBodyBytes: 25 * 1024 * 1024,
  maxUnpackedBytes: 100 * 1024 * 1024,
};
const SELF_SERVE = ["trial", "starter", "growth", "pro"];
const WRITTEN = new Set(["writing", "review", "approved", "published"]);

const hashCode = (code: string) => createHash("sha256").update(code).digest("hex");

async function inTransaction<T>(sql: Sql, work: (tx: Sql) => Promise<T>): Promise<T> {
  const handle = sql as unknown as { begin?: (fn: (tx: unknown) => Promise<T>) => Promise<T>; savepoint: (fn: (tx: unknown) => Promise<T>) => Promise<T> };
  return typeof handle.begin === "function" ? handle.begin((tx) => work(tx as Sql)) : handle.savepoint((tx) => work(tx as Sql));
}

/** What a workspace holds, in numbers, for the Setup page and the history. */
export async function workspaceCounts(dir: string) {
  const workspace = loadWorkspace(dir);
  const pieces = loadPlan(dir)?.pieces ?? [];
  return {
    questions: workspace.questions.filter((question) => !question.paused).length,
    competitors: workspace.competitors.length,
    checks: (await new FileCheckStore(dir).listChecks()).length,
    pieces: pieces.length,
    written: pieces.filter((piece) => WRITTEN.has(piece.status)).length,
  };
}
export type WorkspaceCounts = Awaited<ReturnType<typeof workspaceCounts>>;

/* ---------- Connect codes ---------- */

/** Why this brand can't take a kit workspace now, or null. `row` is its workspaces row. */
function connectRefusal(row: { plan: string; setup_done_at: Date | null; kind?: string } | undefined) {
  if (!row || (row.kind && row.kind !== "client")) return "This account can't take a workspace.";
  if (!SELF_SERVE.includes(row.plan)) return `A managed brand's workspace is set up by ${instance.name}. Ask your strategist to bring it in.`;
  if (row.setup_done_at) return "This account has started its runs, so a workspace can't be brought in now. Ask us if you need to.";
  return null;
}

/**
 * A new connect code for the brand, shown once. Older unused codes stop
 * working. The caller has checked, as the user, that they may plan the
 * brand's content.
 */
export async function makeConnectCode(sql: Sql, organizationId: string, userId: string, now = new Date()) {
  const [row] = await withRetry(() => sql`
    select o.kind, w.plan, w.setup_done_at from organizations o join workspaces w on w.organization_id = o.id where o.id = ${organizationId}`);
  const refused = connectRefusal(row as never);
  if (refused) throw new DraftRefused(refused);
  const [made] = await withRetry(() => sql`
    select count(*)::int as count from kit_connect_codes where organization_id = ${organizationId} and created_at > ${now}::timestamptz - interval '1 day'`);
  if (made.count >= CONNECT.perDay) throw new DraftRefused("That's a lot of connect codes for one day. Use the latest one, or try again tomorrow.");
  const code = `gak_${randomBytes(24).toString("base64url")}`;
  const expiresAt = new Date(now.getTime() + CONNECT.ttlMs);
  await withRetry(() =>
    inTransaction(sql, async (tx) => {
      await tx`update kit_connect_codes set expires_at = least(expires_at, ${now}) where organization_id = ${organizationId} and used_at is null and expires_at > ${now}`;
      await tx`insert into kit_connect_codes (organization_id, code_hash, created_by, created_at, expires_at) values (${organizationId}, ${hashCode(code)}, ${userId}, ${now}, ${expiresAt})`;
    }),
  );
  return { code, expiresAt, command: `npx answerkit connect --code ${code} --yes` };
}

/* ---------- Receiving a workspace ---------- */

export type ConnectAnswer = { status: number; body: { account?: string; message: string } };

const answer = (status: number, message: string, account?: string): ConnectAnswer => ({ status, body: account ? { account, message } : { message } });
const INVALID = answer(401, "That connect code isn't valid any more. Make a new one on your account's Setup page.");

/** The bundle unpacked into memory, refusing one over the limit before it fills the memory. */
function unpackedSize(body: Buffer) {
  try {
    return gunzipSync(body, { maxOutputLength: CONNECT.maxUnpackedBytes }).length;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" || error instanceof RangeError) return Infinity;
    return -1;
  }
}

/** A folder beside the workspaces, on the same disk, so a finished one can be moved into place in one step. */
function sideFolder(kind: ".incoming" | ".replaced", name: string, root = workspacesRoot()) {
  const folder = path.join(root, kind);
  fs.mkdirSync(folder, { recursive: true });
  return path.join(folder, name);
}

/**
 * Takes in a bundle sent by `answerkit connect`. `code` is the bearer
 * code as sent; nothing else from the request is trusted. Answers what
 * the kit shows the person: 401 for a code that isn't valid (or was
 * used, or expired), 413 for a bundle too big, 409 for an account that
 * has started its runs, 422 for a bundle we won't take. A refused bundle
 * leaves the code usable, so the person can fix it and send it again.
 */
export async function receiveBundle(sql: Sql, input: { code: string; body: Buffer; kit?: string | null; now?: Date }): Promise<ConnectAnswer> {
  const now = input.now ?? new Date();
  if (!CODE.test(input.code)) return INVALID;
  const hash = hashCode(input.code);
  // Claimed first, so two sends with one code can't both get in; given back if the bundle is refused.
  const [claimed] = await withRetry(() => sql`
    update kit_connect_codes set used_at = ${now}
    where code_hash = ${hash} and used_at is null and expires_at > ${now}
    returning id, organization_id, created_by`);
  if (!claimed) return INVALID;
  const release = async (result: ConnectAnswer) => {
    await withRetry(() => sql`update kit_connect_codes set used_at = null, outcome = ${sql.json({ refused: result.status, message: result.body.message, at: now.toISOString() } as never)} where id = ${claimed.id}`);
    return result;
  };

  const organizationId = claimed.organization_id as string;
  const [org] = await withRetry(() => sql`
    select o.id, o.slug, o.name, o.kind, o.website, w.plan, w.setup_done_at
    from organizations o join workspaces w on w.organization_id = o.id where o.id = ${organizationId}`);
  const refused = connectRefusal(org as never);
  if (refused) return release(answer(409, refused));

  if (input.body.length > CONNECT.maxBodyBytes) return release(answer(413, `The workspace is over ${CONNECT.maxBodyBytes / 1024 / 1024} MB as sent.`));
  const size = unpackedSize(input.body);
  if (size === Infinity) return release(answer(413, `The workspace is over ${CONNECT.maxUnpackedBytes / 1024 / 1024} MB unpacked.`));
  if (size < 0) return release(answer(422, "That isn't an Answerkit bundle (it doesn't unpack)."));

  let incoming: string | null = null;
  try {
    const bundle = readBundle(input.body);
    // A key someone left in a file never lands on our disk.
    const secrets = bundleSecrets(bundle);
    if (secrets.length) return release(answer(422, `These files look like they hold a key, so nothing was taken: ${secrets.slice(0, 5).join(", ")}. Keys belong in .env only (which is never sent); take them out and send it again.`));

    incoming = sideFolder(".incoming", randomUUID());
    unpackBundle(input.body, incoming);
    const keyFiles = keyFilesIn(incoming);
    if (keyFiles.length) return release(answer(422, `These files look like key files, so nothing was taken: ${keyFiles.slice(0, 5).join(", ")}.`));
    if (!isWorkspace(incoming)) return release(answer(422, `There's no ${FILES.settings} in it, so it isn't a workspace. Run connect from your workspace's folder.`));

    // The same website: a code for one brand never takes another brand's workspace.
    const profile = loadWorkspace(incoming).profile;
    if (profile.site && org.website && domainOf(profile.site) !== domainOf(org.website)) {
      return release(answer(422, `This workspace is for ${domainOf(profile.site)}, but the account is for ${domainOf(org.website)}. Use the account for that site.`));
    }
    if (!profile.site && org.website) writeProfile(incoming, { ...profile, site: org.website, domains: [...new Set([...profile.domains, domainOf(org.website)])] });

    // What the kit spent this month with the person's own keys: the plan's monthly cap isn't charged for it.
    const spent = (await monthSpending(incoming, now)).total;
    const counts = await workspaceCounts(incoming);

    const swapped = await withWorkspaceLock(sql, organizationId, "kit connect", async () => {
      const [again] = await sql`select plan, setup_done_at from workspaces where organization_id = ${organizationId}`;
      const late = connectRefusal(again as never);
      if (late) return late;
      const dir = workspaceDir(organizationId);
      // The account's starting workspace is kept aside, not deleted; if anything after fails, it goes back.
      const aside = fs.existsSync(dir) ? sideFolder(".replaced", `${organizationId}-${now.toISOString().replace(/[:.]/g, "-")}`) : null;
      if (aside) fs.renameSync(dir, aside);
      try {
        fs.renameSync(incoming!, dir);
        incoming = null;
        await withRetry(() => sql`
          update workspaces set connected_at = ${now}, connected_spend_usd = ${Math.round(spent * 10_000) / 10_000}, updated_at = now()
          where organization_id = ${organizationId}`);
      } catch (error) {
        if (!incoming && fs.existsSync(dir)) {
          incoming = sideFolder(".incoming", randomUUID());
          fs.renameSync(dir, incoming);
        }
        if (aside) fs.renameSync(aside, dir);
        throw error;
      }
      return null;
    }, { waitMs: 30_000 });
    if (swapped) return release(answer(409, swapped));

    // It's in. Recording who brought it and what came can't undo that.
    const detail = { files: bundle.files.length, kit: input.kit ?? bundle.kit ?? null, spentThisMonthUsd: Math.round(spent * 100) / 100, ...counts };
    try {
      const [creator] = claimed.created_by ? await withRetry(() => sql`select exists (select 1 from agency_members where user_id = ${claimed.created_by}) as staff`) : [];
      await withRetry(() => sql`update kit_connect_codes set outcome = ${sql.json({ taken: true, ...detail } as never)} where id = ${claimed.id}`);
      await record(sql, organizationId, { userId: claimed.created_by, byAgency: Boolean(creator?.staff) }, "kit_connect", null, detail);
    } catch (error) {
      console.error(`kit connect for ${organizationId}: taken, but not recorded:`, error);
    }
    const account = siteLink(`/portal/${org.slug}/welcome`);
    return answer(
      200,
      `${org.name}'s workspace is in ${instance.name}: ${counts.checks} check(s), ${counts.questions} question(s), ${counts.pieces} piece(s) in the plan. Open your account to start the trial.`,
      account,
    );
  } catch (error) {
    if (error instanceof BundleError) return release(answer(422, error.message));
    console.error(`kit connect for ${organizationId}:`, error);
    return release(answer(500, "Something went wrong on our side. Nothing changed; try again in a few minutes."));
  } finally {
    if (incoming) fs.rmSync(incoming, { recursive: true, force: true });
  }
}

/** Reads a request's body, refusing one longer than `max` bytes (by its header, or as it arrives). */
export async function cappedBody(request: Request, max: number): Promise<Buffer | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/* ---------- Export ---------- */

export const EXPORTS_PER_HOUR = 10;

/**
 * The brand's whole workspace as an Answerkit bundle (sources included;
 * never keys), for `npx answerkit unpack`. Packed holding the workspace's
 * lock, so it's never taken halfway through a run.
 */
export async function exportWorkspace(sql: Sql, organizationId: string, actor: Actor, now = new Date()) {
  const [org] = await withRetry(() => sql`select slug from organizations where id = ${organizationId}`);
  if (!org || !isWorkspace(workspaceDir(organizationId))) throw new DraftRefused("This brand has no workspace yet.");
  const [recent] = await withRetry(() => sql`
    select count(*)::int as count from workspace_events where organization_id = ${organizationId} and action = 'export' and created_at > ${now}::timestamptz - interval '1 hour'`);
  if (recent.count >= EXPORTS_PER_HOUR) throw new DraftRefused("That's a lot of downloads in an hour. Try again later.");
  const packed = await withWorkspaceLock(sql, organizationId, "export", async () => {
    const dir = workspaceDir(organizationId);
    const keys = keyFilesIn(dir);
    if (keys.length) throw new DraftRefused("This workspace can't be downloaded right now. Please contact us.");
    try {
      return packWorkspace(dir, { kit: CORE_VERSION ?? "unknown", withSources: true, now });
    } catch (error) {
      if (error instanceof BundleError) throw new DraftRefused("This workspace can't be downloaded right now. Please contact us.");
      throw error;
    }
  }, { waitMs: 20_000 });
  await record(sql, organizationId, actor, "export", null, { files: packed.files.length, bytes: packed.bytes });
  return { buffer: packed.buffer, files: packed.files.length, bytes: packed.bytes, filename: `${org.slug}-answerkit-${now.toISOString().slice(0, 10)}.answerkit.gz` };
}

/**
 * Staff: an export put back into a brand's workspace (say, to restore
 * one, or to bring in a kit workspace by hand). Refuses a workspace that
 * has history unless `replace`; the one it replaces is moved aside.
 */
export async function restoreWorkspace(sql: Sql, organizationId: string, buffer: Buffer, options: { replace?: boolean; now?: Date } = {}) {
  const now = options.now ?? new Date();
  const bundle = readBundle(buffer);
  const secrets = bundleSecrets(bundle);
  if (secrets.length) throw new BundleError(`These files look like they hold a key: ${secrets.join(", ")}.`);
  const incoming = sideFolder(".incoming", randomUUID());
  try {
    const { written } = unpackBundle(buffer, incoming);
    if (keyFilesIn(incoming).length || !isWorkspace(incoming)) throw new BundleError("That bundle isn't a workspace we can use.");
    await withWorkspaceLock(sql, organizationId, "restore", async () => {
      const dir = workspaceDir(organizationId);
      if (isWorkspace(dir) && (await new FileCheckStore(dir).listChecks()).length && !options.replace) {
        throw new BundleError("The brand's workspace has checks already. Add --replace to put this one in its place (the current one is kept aside).");
      }
      const aside = fs.existsSync(dir) ? sideFolder(".replaced", `${organizationId}-${now.toISOString().replace(/[:.]/g, "-")}`) : null;
      if (aside) fs.renameSync(dir, aside);
      try {
        fs.renameSync(incoming, dir);
      } catch (error) {
        if (aside) fs.renameSync(aside, dir);
        throw error;
      }
    }, { waitMs: 30_000 });
    return { files: written.length };
  } finally {
    fs.rmSync(incoming, { recursive: true, force: true });
  }
}

/* ---------- Up to Managed ---------- */

export type HandoverInput = { organizationId: string; strategistId: string; from: PaidPlan | null; by: string; now?: Date };

/**
 * The owner hands a hosted brand over to Managed: assigns the strategist,
 * moves the plan to managed (writing, fixes and the audit carry on as on
 * `from`; null: checks only), sets the checks' schedule from that plan,
 * and ends a Paddle plan at the close of the period paid for. Touches no
 * file in the workspace.
 */
export async function handOver(sql: Sql, provider: BillingProvider, input: HandoverInput) {
  const now = input.now ?? new Date();
  const [org] = await withRetry(() => sql`
    select o.id, o.name, o.kind, w.plan, w.setup_done_at, w.covered_by, s.subscription_id, s.status as subscription_status, s.cancel_at,
      (select count(*)::int from workspaces c where c.covered_by = o.id and c.plan <> 'managed') as covers
    from organizations o join workspaces w on w.organization_id = o.id left join billing_subscriptions s on s.organization_id = o.id
    where o.id = ${input.organizationId}`);
  if (!org || org.kind !== "client") throw new DraftRefused("Only a client brand can be handed over.");
  if (org.plan === "managed") throw new DraftRefused("This brand is managed already.");
  if (!SELF_SERVE.includes(org.plan)) throw new DraftRefused("This brand isn't on a hosted plan.");
  // Its other sites live on its subscription, which ends here: they are handed over first, or stop.
  if (org.covers) throw new DraftRefused(`Its plan covers ${org.covers} other ${org.covers === 1 ? "site" : "sites"}. Hand ${org.covers === 1 ? "that one" : "those"} over first.`);
  const [strategist] = await withRetry(() => sql`select role from agency_members where user_id = ${input.strategistId}`);
  if (strategist?.role !== "strategist") throw new DraftRefused("Pick one of the agency's strategists.");

  // Paddle first: if it can't be told, nothing changes here (a brand must never be billed twice).
  let endsAt: Date | null = null;
  if (org.subscription_id && subscriptionHolds(org.subscription_status)) {
    if (!org.cancel_at) {
      if (!provider.configured) throw new DraftRefused("The brand pays through Paddle, which isn't set up here. End its plan at Paddle first.");
      endsAt = (await cancelPlan(sql, provider, { organizationId: org.id, userId: input.by })).endsAt ?? null;
    } else endsAt = new Date(org.cancel_at);
  }

  const limits = input.from ? await paidPlanLimits(sql, input.from) : org.plan === "trial" ? TRIAL_LIMITS : await paidPlanLimits(sql, org.plan as PaidPlan);
  // Staff schedules are weekly or monthly: a plan checked daily is handed over weekly (staff can change it).
  const cadence = limits.checks === "off" ? "monthly" : limits.checks === "daily" ? "weekly" : limits.checks;
  const latest = await latestCheckAt(workspaceDir(org.id));
  const next = latest ? new Date(latest.getTime() + (cadence === "weekly" ? 7 : 28) * 86_400_000) : now;
  await withRetry(() =>
    inTransaction(sql, async (tx) => {
      await tx`insert into agency_assignments (user_id, organization_id) values (${input.strategistId}, ${org.id}) on conflict do nothing`;
      await tx`
        update workspaces set plan = 'managed', covered_by = null, managed_from = ${input.from}, managed_since = ${now}, status = 'active', paused_by = null,
          setup_done_at = coalesce(setup_done_at, ${now}), updated_at = now()
        where organization_id = ${org.id}`;
      await tx`
        insert into check_schedules (organization_id, cadence, surfaces, samples, monthly_budget_usd, next_run_at)
        values (${org.id}, ${cadence}, ${limits.assistants}::text[], ${limits.answersPerQuestion}, ${limits.caps.perMonthUsd}, ${next < now ? now : next})
        on conflict (organization_id) do update set cadence = excluded.cadence, surfaces = excluded.surfaces, samples = excluded.samples,
          monthly_budget_usd = excluded.monthly_budget_usd, next_run_at = excluded.next_run_at`;
    }),
  );
  await record(sql, org.id, { userId: input.by, byAgency: true }, "handover", null, {
    from: org.plan,
    writesAs: input.from,
    strategist: input.strategistId,
    checks: cadence,
    budgetUsd: limits.caps.perMonthUsd,
    paddleEndsAt: endsAt ? endsAt.toISOString() : null,
  });
  return { endsAt, cadence, budgetUsd: limits.caps.perMonthUsd };
}

async function latestCheckAt(dir: string) {
  if (!isWorkspace(dir)) return null;
  const store = new FileCheckStore(dir);
  const ids = await store.listChecks();
  const check = ids.length ? await store.loadCheck(ids.at(-1)!) : null;
  return check ? new Date(check.createdAt) : null;
}

/**
 * A client asks for their brand to be managed: noted on the brand, in its
 * history, and emailed to the owner and the brand's staff. Once a day at most.
 */
export async function requestHandover(sql: Sql, organizationId: string, actor: Actor, options: { now?: Date; send?: Sender } = {}) {
  const now = options.now ?? new Date();
  const [org] = await withRetry(() => sql`
    select o.name, o.slug, w.plan, w.handover_requested_at from organizations o join workspaces w on w.organization_id = o.id where o.id = ${organizationId}`);
  if (!org || !SELF_SERVE.includes(org.plan)) throw new DraftRefused("This brand is managed already.");
  if (org.handover_requested_at && now.getTime() - new Date(org.handover_requested_at).getTime() < 86_400_000) return { already: true };
  await withRetry(() => sql`update workspaces set handover_requested_at = ${now} where organization_id = ${organizationId}`);
  await record(sql, organizationId, actor, "handover_request", null, {});
  const [who] = await withRetry(() => sql`select email from auth.users where id = ${actor.userId}`);
  for (const to of await staffRecipients(sql, organizationId)) {
    await sendLogged(
      sql,
      {
        kind: "handover_request",
        dedupeKey: `handover_request:${organizationId}:${now.toISOString().slice(0, 10)}:${to.toLowerCase()}`,
        organizationId,
        email: {
          to,
          subject: `${org.name} would like ${instance.name} to manage it`,
          heading: "A client asked for Managed",
          paragraphs: [
            `${who?.email ?? "A client admin"} asked for ${org.name} (now on ${org.plan === "trial" ? "the free trial" : `the ${org.plan} plan`}) to be managed by ${instance.name}.`,
            "Talk to them first. When it's agreed, hand it over from the brand's settings: its workspace stays as it is.",
          ],
          button: { label: "Open the brand", url: siteLink(`/portal/admin/brands/${org.slug}#handover`) },
          footer: `You're receiving this because you work on ${org.name} at ${instance.name}.`,
        },
      },
      options.send,
    );
  }
  return { already: false };
}


/** The agency's strategists, for the owner's handover form (read with the server's connection: only call it for the owner). */
export async function strategistChoices(sql: Sql) {
  const rows = await withRetry(() => sql`
    select a.user_id, u.email from agency_members a join auth.users u on u.id = a.user_id
    where a.role = 'strategist' order by u.email`);
  return rows.map((row) => ({ id: row.user_id as string, email: (row.email as string | null) ?? "(no address)" }));
}
