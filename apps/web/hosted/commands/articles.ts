/**
 * Article tracking for client portals.
 *
 *   npm run articles -- robot                                  (the address clients add in Google)
 *   npm run articles -- connect --org acme --ga4 123456789 --gsc sc-domain:acme.com
 *   npm run articles -- questions --org acme                   (numbers for --questions)
 *   npm run articles -- add https://acme.com/blog/x --org acme [--questions 1,4] [--title "…"] [--published 2026-11-02]
 *   npm run articles -- list --org acme
 *   npm run articles -- retire https://acme.com/blog/x --org acme
 *   npm run articles -- sync [--org acme] [--days 30]         (all connected brands if --org is left out)
 *
 * --ga4 is the numeric Google Analytics 4 property ID (Admin → Property
 * details). --gsc is the Search Console property exactly as Google names
 * it: "sc-domain:acme.com" for a domain property, or
 * "https://www.acme.com/" (with the trailing slash) for a URL-prefix one.
 */
import { parseArgs } from "node:util";
import { accessToken, loadServiceAccount, SCOPES } from "@answerkit/core";
import { connectReady, type Sql } from "../lib/db.ts";
import { addArticle, syncOrganization, urlKey } from "../articles.ts";
import { activeQuestions, questionsById } from "../brand-files.ts";
import { listProperties } from "../google/analytics.ts";
import { listSites } from "../google/search-console.ts";

const { positionals, values: args } = parseArgs({
  allowPositionals: true,
  options: {
    org: { type: "string" },
    ga4: { type: "string" },
    gsc: { type: "string" },
    title: { type: "string" },
    published: { type: "string" },
    questions: { type: "string" },
    days: { type: "string", default: "30" },
  },
});
const [command, target] = positionals;

async function orgBySlug(sql: Sql, slug: string | undefined) {
  if (!slug) throw new Error("Add --org <slug>. `npm run portal:users -- list` shows every brand's slug.");
  const [org] = await sql`select id, name, slug from organizations where slug = ${slug}`;
  if (!org) throw new Error(`No brand with slug "${slug}".`);
  return org as { id: string; name: string; slug: string };
}

/** The brand's questions not paused, numbered as in questions.yaml. */
const numberedQuestions = (_sql: Sql, organizationId: string) => activeQuestions(organizationId);

const sql = await connectReady();
try {
  switch (command) {
    case "robot": {
      const account = loadServiceAccount();
      if (!account) {
        console.log("No Google service account yet. Set GOOGLE_SERVICE_ACCOUNT_FILE in .env (see the setup notes).");
        break;
      }
      console.log(`Clients add this address in Google, read-only:\n\n  ${account.client_email}\n`);
      console.log("Google Analytics: Admin → Property access management → + → Add users → role Viewer.");
      console.log("Search Console: Settings → Users and permissions → Add user → permission Restricted.\n");

      // What it can already read (this also proves the key signs in).
      await accessToken([SCOPES.analytics, SCOPES.searchConsole]);
      console.log("Signed in to Google with this key.\n");
      try {
        const sites = await listSites();
        console.log(`Search Console sites it can read (${sites.length}):`);
        for (const site of sites) console.log(`  ${site.siteUrl}  (${site.permission})  → --gsc ${site.siteUrl}`);
      } catch (error) {
        console.log(`Search Console: ${error instanceof Error ? error.message : error}`);
      }
      try {
        const properties = await listProperties();
        console.log(`\nGoogle Analytics properties it can read (${properties.length}):`);
        for (const property of properties) console.log(`  ${property.name} (${property.account})  → --ga4 ${property.id}`);
      } catch (error) {
        console.log(
          `\nGoogle Analytics properties couldn't be listed: ${error instanceof Error ? error.message : error}\n` +
            "(Listing needs the Google Analytics Admin API enabled. Syncing doesn't: you can pass --ga4 <property id> yourself.)",
        );
      }
      break;
    }

    case "connect": {
      const org = await orgBySlug(sql, args.org);
      if (!args.ga4 && !args.gsc) throw new Error("Add --ga4 <property id> and/or --gsc <site>.");
      if (args.ga4 && !/^\d{4,20}$/.test(args.ga4)) throw new Error("--ga4 is the numeric property ID, for example 412345678.");
      if (args.gsc && !/^(sc-domain:[a-z0-9.-]+|https?:\/\/\S+\/)$/.test(args.gsc)) {
        throw new Error('--gsc looks like "sc-domain:acme.com" or "https://www.acme.com/" (with the trailing slash).');
      }
      await sql`
        insert into analytics_connections (organization_id, ga4_property_id, gsc_site_url)
        values (${org.id}, ${args.ga4 ?? null}, ${args.gsc ?? null})
        on conflict (organization_id) do update set
          ga4_property_id = coalesce(excluded.ga4_property_id, analytics_connections.ga4_property_id),
          gsc_site_url = coalesce(excluded.gsc_site_url, analytics_connections.gsc_site_url),
          updated_at = now()`;
      console.log(`Connected ${org.name}. Run: npm run articles -- sync --org ${org.slug}`);
      break;
    }

    case "questions": {
      const org = await orgBySlug(sql, args.org);
      const questions = numberedQuestions(sql, org.id);
      if (!questions.length) console.log("No questions yet.");
      questions.forEach((question, index) => console.log(`${String(index + 1).padStart(2)}. ${question.text}`));
      break;
    }

    case "add": {
      if (!target) throw new Error("Usage: npm run articles -- add <url> --org <slug>");
      const org = await orgBySlug(sql, args.org);
      let questionIds: string[] = [];
      if (args.questions) {
        const questions = numberedQuestions(sql, org.id);
        questionIds = args.questions.split(",").map((part) => {
          const question = questions[Number(part.trim()) - 1];
          if (!question) throw new Error(`No question number ${part.trim()}. See: npm run articles -- questions --org ${org.slug}`);
          return question.id;
        });
      }
      if (args.published && !/^\d{4}-\d{2}-\d{2}$/.test(args.published)) throw new Error("--published is a date like 2026-11-02.");
      const article = await addArticle(sql, {
        organizationId: org.id,
        url: target,
        title: args.title,
        publishedOn: args.published,
        targets: questionsById(org.id, questionIds),
      });
      console.log(`Tracking "${article.title ?? article.url}" for ${org.name}.`);
      if (questionIds.length) console.log(`Linked to ${questionIds.length} question(s).`);
      break;
    }

    case "retire": {
      if (!target) throw new Error("Usage: npm run articles -- retire <url> --org <slug>");
      const org = await orgBySlug(sql, args.org);
      const updated = await sql`
        update articles set status = 'retired' where organization_id = ${org.id} and url_key = ${urlKey(target)}`;
      console.log(updated.count ? "No longer tracked (history kept)." : "No tracked article with that address.");
      break;
    }

    case "list": {
      const org = await orgBySlug(sql, args.org);
      const rows = await sql`
        select a.url, a.title, a.status,
               coalesce(sum(d.views), 0)::int as views, coalesce(sum(d.ai_sessions), 0)::int as ai,
               coalesce(sum(d.gsc_clicks), 0)::int as clicks, coalesce(sum(d.gsc_impressions), 0)::int as impressions,
               count(d.ga4_synced_at)::int as ga_days, count(d.gsc_synced_at)::int as gsc_days
        from articles a left join article_daily d on d.article_id = a.id and d.day > current_date - 28
        where a.organization_id = ${org.id}
        group by a.id order by a.created_at`;
      const [connection] = await sql`select ga4_property_id, gsc_site_url, last_sync from analytics_connections where organization_id = ${org.id}`;
      console.log(
        `${org.name}: Google Analytics ${connection?.ga4_property_id ?? "not connected"}, Search Console ${connection?.gsc_site_url ?? "not connected"}`,
      );
      for (const [source, info] of Object.entries((connection?.last_sync ?? {}) as Record<string, { status: string; at: string; error?: string }>)) {
        console.log(`  last ${source} sync: ${info.status} at ${info.at}${info.error ? ` (${info.error})` : ""}`);
      }
      console.log("");
      if (!rows.length) console.log("No articles yet.");
      for (const row of rows) {
        console.log(`${row.status === "retired" ? "[retired] " : ""}${row.title ?? row.url}`);
        console.log(`  ${row.url}`);
        // "not measured" (source not connected or never synced) is different from zero.
        const ga = row.ga_days ? `${row.views} views, ${row.ai} AI visits` : "views and AI visits not measured";
        const gsc = row.gsc_days ? `${row.clicks} Google clicks from ${row.impressions} impressions` : "Google clicks not measured";
        console.log(`  last 28 days: ${ga}; ${gsc}`);
      }
      break;
    }

    case "sync": {
      const orgs = args.org
        ? [await orgBySlug(sql, args.org)]
        : ((await sql`
            select o.id, o.name, o.slug from organizations o
            join analytics_connections c on c.organization_id = o.id order by o.name`) as unknown as { id: string; name: string; slug: string }[]);
      if (!orgs.length) console.log("No brand has Google connected yet. Use: npm run articles -- connect");
      let failed = false;
      for (const org of orgs) {
        console.log(`${org.name}:`);
        const result = await syncOrganization(sql, org.id, { days: Number(args.days), log: (line) => console.log(`  ${line}`) });
        if (result.ga4.status === "error" || result.gsc.status === "error") failed = true;
        if (result.ga4.status === "skipped" && result.gsc.status === "skipped") console.log("  nothing connected to sync");
      }
      if (failed) process.exitCode = 1;
      break;
    }

    default:
      console.error("Usage: npm run articles -- <robot|connect|questions|add|list|retire|sync> …");
      process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
