/**
 * Hosted workspaces: the kit, run by the server for each account.
 *
 *   npm run workspaces -- status [--org acme]
 *   npm run workspaces -- due                        the daily run: every active workspace (the daily job calls this)
 *   npm run workspaces -- run --org acme [--check] [--cap 0.50]
 *                                                    one run now (also when paused: only the daily job skips
 *                                                    paused workspaces); --check starts a check today whatever
 *                                                    the cadence; --cap lowers this run's spending cap
 *   npm run workspaces -- audit --org acme           the site audit now (free: it reads the site), and its fixes
 *   npm run workspaces -- schedule --org acme --cadence weekly [--budget 5] [--samples 2] [--surfaces a,b]
 *                                                    managed brands' checks (off | weekly | monthly)
 *   npm run workspaces -- questions --org acme       draft first questions from the brand's website (~$0.001)
 *   npm run workspaces -- create --name "Acme" --website https://acme.example --plan starter [--slug acme] [--brand "Acme"]
 *                                                    a new account and its workspace; --brand is the name answers
 *                                                    use for it, when that isn't the account's name
 *   npm run workspaces -- plan --org acme --plan growth
 *                                                    (a brand paying through Paddle gets its plan from Paddle:
 *                                                    change it there, or in the portal's Billing page)
 *   npm run workspaces -- pause --org acme           the daily job skips it (its files and history stay)
 *   npm run workspaces -- resume --org acme [--force]
 *                                                    --force resumes one billing paused (an ended or unpaid plan)
 *   npm run workspaces -- export --org acme [--to file]
 *                                                    the workspace as an Answerkit bundle (as the portal's download;
 *                                                    never keys); `npx answerkit unpack <file>` recreates it
 *   npm run workspaces -- restore --org acme --from file [--replace]
 *                                                    an export (or a kit's `answerkit pack`) put back as the brand's
 *                                                    workspace; --replace over one with checks (the current one is
 *                                                    moved aside, never deleted)
 *   npm run workspaces -- restore --org acme --backup latest|<id> [--replace]
 *                                                    the same, from one of its nightly backups
 *   npm run workspaces -- backups --org acme         its nightly backups (the daily job takes them)
 *   npm run workspaces -- backup [--org acme]        a backup now (unchanged workspaces aren't stored again)
 *   npm run workspaces -- summaries [--org acme]     the numbers lists show, saved again from each workspace
 *                                                    (after a new kit changes the report's figures; no AI)
 *   npm run workspaces -- refresh [--org acme]       a changed kit applied: drafts waiting for review checked
 *                                                    again by its editor (one that fails goes back to being written),
 *                                                    the plan refreshed and the summary saved (no AI, no network)
 *
 * Workspaces are folders under WORKSPACES_DIR (default .workspaces/ here),
 * one per organization, named by its id.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadWorkspace, runAudit, saveAudit, SURFACES, syncFixes } from "@answerkit/core";
import { connectReady, withRetry, type Sql } from "../lib/db.ts";
import { addDraftedQuestions, brandProfile } from "../brand-files.ts";
import { DRAFT_MODEL, draftFromWebsite } from "../drafting.ts";
import { slugify } from "../free-check.ts";
import { subscriptionHolds } from "../billing.ts";
import { estimateCheck, PICKABLE_ASSISTANTS } from "../plans.ts";
import { runDue, runWorkspace } from "../runner.ts";
import { saveSummary } from "../reports.ts";
import { exportWorkspace, restoreWorkspace } from "../bridge.ts";
import { refreshWorkspace } from "../drafts.ts";
import { backupWorkspaces, fetchBackup, listBackups, supabaseBackupStore } from "../backups.ts";
import { ensureWorkspace, hasWorkspace, keyFilesIn, withWorkspaceLock, workspaceDir, workspacesRoot, type PlanKey } from "../workspaces.ts";

const { positionals, values: args } = parseArgs({
  allowPositionals: true,
  options: {
    org: { type: "string" },
    check: { type: "boolean", default: false },
    cap: { type: "string" },
    cadence: { type: "string" },
    budget: { type: "string" },
    samples: { type: "string" },
    surfaces: { type: "string" },
    name: { type: "string" },
    website: { type: "string" },
    plan: { type: "string" },
    slug: { type: "string" },
    brand: { type: "string" },
    force: { type: "boolean", default: false },
    to: { type: "string" },
    from: { type: "string" },
    replace: { type: "boolean", default: false },
    backup: { type: "string" },
  },
});
const [command = "status"] = positionals;

function backupStore() {
  const store = supabaseBackupStore();
  if (!store) throw new Error("Backups need NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  return store;
}
const PLANS: PlanKey[] = ["starter", "growth", "pro", "managed", "free_check", "trial"];

async function orgBySlug(sql: Sql, slug: string | undefined) {
  if (!slug) throw new Error("Add --org <slug>.");
  const [org] = await withRetry(() => sql`select id, name, slug, kind, website from organizations where slug = ${slug}`);
  if (!org) throw new Error(`No brand with slug "${slug}".`);
  return org;
}

const sql = await connectReady();
try {
  switch (command) {
    case "status": {
      const rows = await withRetry(() => sql`
        select o.id, o.name, o.slug, w.plan, w.status, w.summary, w.last_run_at, s.cadence, s.next_run_at
        from organizations o left join workspaces w on w.organization_id = o.id
        left join check_schedules s on s.organization_id = o.id
        ${args.org ? sql`where o.slug = ${args.org}` : sql``}
        order by o.name`);
      console.log(`Workspaces in ${workspacesRoot()}\n`);
      for (const row of rows) {
        if (!row.plan) {
          console.log(`${row.name} (${row.slug}): no workspace yet`);
          continue;
        }
        const summary = row.summary ?? {};
        const latest = summary.period
          ? `latest check ${summary.period.check}: named in ${summary.period.named} of ${summary.period.answers} over ${summary.period.days} days`
          : summary.latest
            ? `latest check ${summary.latest.id} (no report figures saved yet: run summaries)`
            : "no checks yet";
        console.log(
          `${row.name} (${row.slug}): ${row.plan}${row.status === "paused" ? ", paused" : ""}` +
            (row.plan === "managed" ? `, checks ${row.cadence ?? "off"}${row.next_run_at ? ` (next ${new Date(row.next_run_at).toISOString().slice(0, 10)})` : ""}` : "") +
            `; ${summary.checks ?? 0} check(s), ${latest}; $${(summary.monthSpendUsd ?? 0).toFixed(4)} this month` +
            (row.last_run_at ? `; last run ${new Date(row.last_run_at).toISOString().slice(0, 16).replace("T", " ")}` : ""),
        );
      }
      break;
    }

    case "summaries": {
      const rows = await withRetry(() => sql`
        select o.id, o.name, o.slug from organizations o join workspaces w on w.organization_id = o.id
        ${args.org ? sql`where o.slug = ${args.org}` : sql``}
        order by o.name`);
      for (const row of rows) {
        if (!hasWorkspace(row.id)) continue;
        const summary = await saveSummary(sql, row.id, workspaceDir(row.id));
        console.log(`${row.name}: ${summary.period ? `named in ${summary.period.named} of ${summary.period.answers} answers over ${summary.period.days} days to ${summary.period.end}` : "no counted answers yet"}`);
      }
      break;
    }

    case "refresh": {
      const rows = await withRetry(() => sql`
        select o.id, o.name, o.slug from organizations o join workspaces w on w.organization_id = o.id
        ${args.org ? sql`where o.slug = ${args.org}` : sql``}
        order by o.name`);
      for (const row of rows) {
        if (!hasWorkspace(row.id)) continue;
        try {
          const done = await refreshWorkspace(sql, row.id);
          const back = done.rechecked.filter((item) => !item.passes);
          console.log(`${row.name}: ${done.rechecked.length} waiting draft(s) checked again${back.length ? `, ${back.length} back to being written (${back.map((item) => `${item.piece}: ${item.failed.join(", ")}`).join("; ")})` : ""}; plan of ${done.pieces} pieces refreshed`);
        } catch (error) {
          console.log(`${row.name}: not refreshed (${error instanceof Error ? error.message : String(error)})`);
        }
      }
      break;
    }

    case "due": {
      const results = await runDue(sql, { log: (line) => console.log(line) });
      const ran = results.filter((item) => item.outcome === "ran");
      console.log(`Done: ${ran.length} ran, ${results.length - ran.length} skipped or busy.`);
      if (results.some((item) => item.outcome === "failed" || item.outcome === "refused")) process.exitCode = 1;
      break;
    }

    case "run": {
      const org = await orgBySlug(sql, args.org);
      const cap = args.cap ? Number(args.cap) : undefined;
      if (cap !== undefined && !(cap >= 0)) throw new Error("--cap is an amount in dollars, like 0.50.");
      const result = await runWorkspace(sql, org.id, { check: args.check, capUsd: cap, log: (line) => console.log(line), holder: "command", includePaused: true });
      console.log(`${org.name}: ${result.outcome}, ${result.detail}`);
      if (result.outcome === "failed" || result.outcome === "refused") process.exitCode = 1;
      break;
    }

    case "audit": {
      const org = await orgBySlug(sql, args.org);
      const { dir } = await ensureWorkspace(sql, org);
      const site = loadWorkspace(dir).profile.site || org.website;
      if (!site) throw new Error(`${org.name} has no website on record.`);
      const result = await withWorkspaceLock(sql, org.id, "audit", async () => {
        const keys = keyFilesIn(dir);
        if (keys.length) throw new Error(`The workspace holds files that look like keys (${keys.join(", ")}); not audited.`);
        const now = new Date();
        // As a scheduled run's audit day does it.
        const audit = await runAudit(site, { now });
        saveAudit(dir, audit, now);
        return { audit, fixes: syncFixes(dir, now) };
      });
      await saveSummary(sql, org.id, dir);
      console.log(
        `${org.name}: readiness ${result.audit.score}/100 from ${result.audit.pagesAudited} page(s); ${result.audit.findings.length} finding(s); ` +
          `${result.fixes.added} new fix(es), ${result.fixes.done} now done.`,
      );
      break;
    }

    case "schedule": {
      const org = await orgBySlug(sql, args.org);
      const [current] = await withRetry(() => sql`
        select cadence, surfaces, samples, monthly_budget_usd::float as budget from check_schedules where organization_id = ${org.id}`);
      const cadence = args.cadence ?? current?.cadence ?? "off";
      if (!["off", "weekly", "monthly"].includes(cadence)) throw new Error("--cadence is off, weekly or monthly.");
      const surfaces = args.surfaces ? args.surfaces.split(",").map((key) => key.trim()) : (current?.surfaces ?? ["openai-luna-web"]);
      for (const key of surfaces) {
        if (!PICKABLE_ASSISTANTS.some((surface) => surface.key === key)) throw new Error(`Unknown assistant ${key}. Options: ${PICKABLE_ASSISTANTS.map((surface) => surface.key).join(", ")}`);
      }
      const samples = args.samples ? Number(args.samples) : (current?.samples ?? 2);
      const budget = args.budget ? Number(args.budget) : (current?.budget ?? 5);
      await withRetry(() => sql`
        insert into check_schedules (organization_id, cadence, surfaces, samples, monthly_budget_usd, next_run_at)
        values (${org.id}, ${cadence}, ${surfaces}::text[], ${samples}, ${budget}, ${cadence === "off" ? null : new Date()})
        on conflict (organization_id) do update set
          cadence = excluded.cadence, surfaces = excluded.surfaces, samples = excluded.samples,
          monthly_budget_usd = excluded.monthly_budget_usd,
          next_run_at = case when excluded.cadence = 'off' then null
                             when check_schedules.cadence = 'off' then now()
                             else coalesce(check_schedules.next_run_at, now()) end`);
      const active = hasWorkspace(org.id) ? loadWorkspace(workspaceDir(org.id)).questions.filter((question) => !question.paused).length : 0;
      console.log(
        `${org.name}: ${cadence}, ${samples} sample(s) on ${surfaces.map((key: string) => SURFACES[key]?.assistant ?? key).join(", ")}, at most $${budget.toFixed(2)} a month.` +
          (cadence === "off" ? "" : ` Each check costs at most about $${estimateCheck(surfaces, active, samples).toFixed(2)}; the next daily run starts the first.`),
      );
      break;
    }

    case "questions": {
      const org = await orgBySlug(sql, args.org);
      if (!org.website) throw new Error(`${org.name} has no website on record.`);
      const draft = await draftFromWebsite({ brand: org.name, website: org.website, model: DRAFT_MODEL });
      const added = await addDraftedQuestions(sql, org.id, draft.questions.slice(0, 10), draft.competitors.slice(0, 6), draft.aliases);
      console.log(`${org.name} (${draft.category}): ${added.questions} questions, ${added.competitors} competitors added, $${draft.costUsd.toFixed(4)}.`);
      break;
    }

    case "create": {
      const plan = (args.plan ?? "starter") as PlanKey;
      if (!PLANS.includes(plan)) throw new Error(`--plan is one of ${PLANS.join(", ")}.`);
      if (!args.name || !args.website) throw new Error('Add --name "Acme" and --website https://acme.example.');
      const slug = args.slug ?? slugify(args.name);
      const [org] = await withRetry(() => sql`
        insert into organizations (slug, name, kind, website) values (${slug}, ${args.name!}, 'client', ${args.website!})
        returning id, kind, website`);
      const { dir } = await ensureWorkspace(sql, org, { plan });
      // The brand's own entry (profile.yaml), so its first check knows whose mentions to count.
      await brandProfile(sql, org.id, { name: args.brand ?? args.name, website: args.website });
      console.log(`Created ${args.name} (${slug}) on ${plan}: ${dir}`);
      break;
    }

    case "plan": {
      const org = await orgBySlug(sql, args.org);
      const plan = args.plan as PlanKey;
      if (!PLANS.includes(plan)) throw new Error(`--plan is one of ${PLANS.join(", ")}.`);
      await ensureWorkspace(sql, org);
      await withRetry(() => sql`update workspaces set plan = ${plan}, updated_at = now() where organization_id = ${org.id}`);
      console.log(`${org.name} is now on ${plan}.`);
      const [subscription] = await withRetry(() => sql`select plan, status from billing_subscriptions where organization_id = ${org.id}`);
      if (subscription && subscriptionHolds(subscription.status)) {
        console.log(`Note: it pays for ${subscription.plan} through Paddle (${subscription.status}); Paddle's next notice sets the plan back to that.`);
      }
      break;
    }

    case "pause":
    case "resume": {
      const org = await orgBySlug(sql, args.org);
      await ensureWorkspace(sql, org);
      if (command === "pause") {
        // A pause by staff: paying again never lifts it (only resume does).
        await withRetry(() => sql`update workspaces set status = 'paused', paused_by = 'staff', updated_at = now() where organization_id = ${org.id}`);
        console.log(`${org.name}: paused; the daily job skips it.`);
        break;
      }
      const [row] = await withRetry(() => sql`
        select w.paused_by, s.status as subscription from workspaces w left join billing_subscriptions s on s.organization_id = w.organization_id
        where w.organization_id = ${org.id}`);
      if (row?.paused_by === "billing" && row.subscription !== "active" && row.subscription !== "trialing" && !args.force) {
        throw new Error(`${org.name} was paused by billing: its plan ${row.subscription === "canceled" ? "has ended" : `is ${row.subscription ?? "gone"}`}. Add --force to run it anyway, at our cost.`);
      }
      await withRetry(() => sql`update workspaces set status = 'active', paused_by = null, updated_at = now() where organization_id = ${org.id}`);
      console.log(`${org.name}: active; the daily job runs it again.`);
      break;
    }

    case "export": {
      const org = await orgBySlug(sql, args.org);
      const exported = await exportWorkspace(sql, org.id, { userId: null as never, byAgency: true });
      const target = path.resolve(args.to ?? exported.filename);
      fs.writeFileSync(target, exported.buffer);
      console.log(`${org.name}: ${exported.files} files (${(exported.bytes / 1024).toFixed(0)} KB) in ${target}. Unpack it with: npx answerkit unpack ${path.basename(target)} <folder>`);
      break;
    }

    case "restore": {
      const org = await orgBySlug(sql, args.org);
      if (!args.from === !args.backup) throw new Error("Add --from <bundle file>, or --backup latest (or a backup's id from `backups`).");
      const bundle = args.backup ? (await fetchBackup(sql, backupStore(), org.id, args.backup)).buffer : fs.readFileSync(path.resolve(args.from!));
      await ensureWorkspace(sql, org);
      const restored = await restoreWorkspace(sql, org.id, bundle, { replace: args.replace });
      await saveSummary(sql, org.id, workspaceDir(org.id));
      console.log(`${org.name}: ${restored.files} files restored into its workspace${args.replace ? " (the one it replaced is in .replaced/)" : ""}.`);
      break;
    }

    case "backups": {
      const org = await orgBySlug(sql, args.org);
      const rows = await listBackups(sql, org.id);
      if (!rows.length) console.log(`${org.name}: no backups yet.`);
      for (const row of rows) {
        const checked = new Date(row.checked_at).getTime() !== new Date(row.taken_at).getTime() ? `, unchanged as of ${new Date(row.checked_at).toISOString().slice(0, 16)}Z` : "";
        console.log(`${row.id}  ${new Date(row.taken_at).toISOString().slice(0, 16)}Z  ${row.files} files, ${Math.round(Number(row.stored_bytes) / 1024)} KB (kit ${row.kit})${checked}`);
      }
      break;
    }

    case "backup": {
      const only = args.org ? [(await orgBySlug(sql, args.org)).id] : undefined;
      const store = backupStore();
      const results = await backupWorkspaces(sql, store, { only, force: true, log: (line) => console.log(line) });
      console.log(`${results.filter((r) => r.outcome === "saved").length} saved, ${results.filter((r) => r.outcome === "unchanged").length} unchanged, ${results.filter((r) => r.outcome === "skipped").length} skipped (in ${store.name}).`);
      break;
    }

    default:
      console.error("Usage: npm run workspaces -- <status|summaries|refresh|due|run|audit|schedule|questions|create|plan|pause|resume|export|restore|backups|backup> …");
      process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
