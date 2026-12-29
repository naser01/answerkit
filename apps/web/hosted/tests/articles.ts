/**
 * Checks article tracking without calling Google:
 * - page addresses normalise the same way in TypeScript and in the
 *   database (every citation in the kit's example, and in every workspace
 *   here, is compared, plus awkward cases), in both places TypeScript does it: the
 *   Google sync and the portal's citations from workspaces
 * - visits from AI assistants are recognised
 * - Google Analytics and Search Console responses are read correctly
 *   (sample responses in the documented shapes)
 * - the service-account sign-in assertion is signed and shaped correctly
 * - syncing the same days twice never double-counts, and an article's
 *   target questions are saved with it (in a transaction that is rolled
 *   back, so nothing is kept)
 *
 *   npm run test:articles
 */
import { createPublicKey, createVerify, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { classifySession, FileCheckStore, signJwt } from "@answerkit/core";
import { connectReady, type Sql } from "../lib/db.ts";
import { addArticle, saveAnalytics, saveSearch, windowDays } from "../articles.ts";
import { addSessions, addViews, type GaTraffic } from "../google/analytics.ts";
import { addSearchRows, pageExpression, type GscTraffic } from "../google/search-console.ts";
import { articleTarget, pathKey, urlKey } from "../google/targets.ts";
import { urlKey as portalUrlKey } from "../portal-data.ts";
import { workspacesRoot } from "../workspaces.ts";
import { EXAMPLE } from "./example.ts";

/** Every URL cited in the checks of the kit's example and of every workspace here. */
async function workspaceCitations() {
  const root = workspacesRoot();
  const urls = new Set<string>();
  const here = fs.existsSync(root) ? fs.readdirSync(root).map((name) => path.join(root, name)) : [];
  for (const dir of [EXAMPLE.dir, ...here]) {
    const store = new FileCheckStore(dir);
    for (const id of await store.listChecks().catch(() => [] as string[])) {
      for (const answer of (await store.records(id)).answers) for (const citation of answer.citations) urls.add(citation.url);
    }
  }
  return urls;
}

let failures = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
};
const same = (actual: unknown, expected: unknown) => JSON.stringify(actual) === JSON.stringify(expected);

class Rollback extends Error {}

const sql = await connectReady();
try {
  console.log("Page addresses");
  const cases: [string, string][] = [
    ["https://www.Acme.com//blog/X/?utm_source=chatgpt.com#top", "acme.com/blog/x"],
    ["http://acme.com/blog/x", "acme.com/blog/x"],
    ["https://www.siegemedia.com////////", "siegemedia.com"],
    ["https://blog.acme.com/a/b/", "blog.acme.com/a/b"],
    ["  https://acme.com/a?b=1  ", "acme.com/a"],
    ["https://acme.com", "acme.com"],
  ];
  for (const [input, expected] of cases) check(urlKey(input) === expected && portalUrlKey(input) === expected, `${input.trim()} → ${urlKey(input)}`);

  const fromWorkspaces = await workspaceCitations();
  const stored = [...fromWorkspaces];
  const inputs = [...cases.map(([input]) => input), ...stored];
  const fromDb = await sql`select u as url, public.url_key(u) as key from unnest(${inputs}::text[]) as u`;
  const mismatches = fromDb.filter((row) => row.key !== urlKey(row.url) || row.key !== portalUrlKey(row.url));
  check(
    !mismatches.length && fromWorkspaces.size > 0,
    `TypeScript (sync and portal) and the database agree on ${inputs.length} addresses (${fromWorkspaces.size} cited in workspaces)`,
  );
  for (const row of mismatches.slice(0, 5)) console.log(`        ${row.url}: db ${row.key}, sync ${urlKey(row.url)}, portal ${portalUrlKey(row.url)}`);
  check(pathKey("/Blog//X/") === "/blog/x" && pathKey("/") === "/" && pathKey("") === "/", "landing page paths normalise");

  console.log("\nAI visits");
  const sessionCases: [string, string, string | null][] = [
    ["chatgpt.com", "Referral", "ChatGPT"],
    ["www.perplexity.ai", "Referral", "Perplexity"],
    ["gemini.google.com", "AI Assistant", "Gemini"],
    ["copilot.microsoft.com", "Referral", "Copilot"],
    ["newassistant.example", "AI Assistant", "newassistant.example"],
    ["google", "Organic Search", null],
    ["(direct)", "Direct", null],
    ["notchatgpt.com", "Referral", null],
  ];
  for (const [source, channel, expected] of sessionCases) {
    check(classifySession(source, channel) === expected, `${source} / ${channel} → ${classifySession(source, channel) ?? "not AI"}`);
  }

  console.log("\nGoogle Analytics responses");
  const articles = [
    articleTarget({ id: "a1", url_key: "acme.com/blog/geo-guide" }),
    articleTarget({ id: "a2", url_key: "acme.com/pricing" }),
  ];
  const traffic: GaTraffic = new Map();
  addViews(
    traffic,
    {
      rowCount: 4,
      rows: [
        { dimensionValues: [{ value: "20261128" }, { value: "www.acme.com" }, { value: "/blog/geo-guide" }], metricValues: [{ value: "40" }] },
        { dimensionValues: [{ value: "20261128" }, { value: "acme.com" }, { value: "/blog/geo-guide/" }], metricValues: [{ value: "2" }] },
        { dimensionValues: [{ value: "20261129" }, { value: "acme.com" }, { value: "/pricing" }], metricValues: [{ value: "9" }] },
        { dimensionValues: [{ value: "20261129" }, { value: "staging.acme.com" }, { value: "/pricing" }], metricValues: [{ value: "500" }] },
      ],
    },
    articles,
  );
  addSessions(
    traffic,
    {
      rowCount: 4,
      rows: [
        { dimensionValues: [{ value: "20261128" }, { value: "/blog/geo-guide" }, { value: "chatgpt.com" }, { value: "AI Assistant" }], metricValues: [{ value: "3" }] },
        { dimensionValues: [{ value: "20261128" }, { value: "/blog/geo-guide/" }, { value: "perplexity.ai" }, { value: "Referral" }], metricValues: [{ value: "1" }] },
        { dimensionValues: [{ value: "20261128" }, { value: "/blog/geo-guide" }, { value: "google" }, { value: "Organic Search" }], metricValues: [{ value: "20" }] },
        { dimensionValues: [{ value: "20261129" }, { value: "/other" }, { value: "chatgpt.com" }, { value: "AI Assistant" }], metricValues: [{ value: "7" }] },
      ],
    },
    articles,
  );
  const guide = traffic.get("a1")?.get("2026-11-28");
  check(guide?.views === 42, `views add up across www and trailing-slash variants (${guide?.views})`);
  check(guide?.sessions === 24 && guide?.aiSessions === 4, `visits ${guide?.sessions}, of which AI ${guide?.aiSessions}`);
  check(same(guide?.aiSources, { ChatGPT: 3, Perplexity: 1 }), `AI visits by assistant ${JSON.stringify(guide?.aiSources)}`);
  check(traffic.get("a2")?.get("2026-11-29")?.views === 9, "other hosts (staging) are not counted");
  check(![...traffic.values()].some((days) => [...days.values()].some((day) => day.aiSessions === 7)), "visits to untracked pages are ignored");

  console.log("\nSearch Console responses");
  const search: GscTraffic = new Map();
  addSearchRows(
    search,
    {
      rows: [
        { keys: ["2026-11-27", "https://www.acme.com/blog/geo-guide/"], clicks: 5, impressions: 100, position: 4 },
        { keys: ["2026-11-27", "http://acme.com/blog/geo-guide"], clicks: 1, impressions: 100, position: 8 },
        { keys: ["2026-11-27", "https://acme.com/blog/other"], clicks: 50, impressions: 900, position: 2 },
      ],
    },
    articles,
  );
  const day = search.get("a1")?.get("2026-11-27");
  check(day?.clicks === 6 && day?.impressions === 200, `clicks ${day?.clicks}, impressions ${day?.impressions}`);
  check(day ? day.positionSum / day.impressions === 6 : false, "average position is weighted by impressions (6)");
  const pattern = new RegExp(pageExpression(articles).replace("(?i)", ""), "i");
  check(
    pattern.test("https://www.acme.com/blog/geo-guide/") &&
      pattern.test("http://ACME.com/pricing") &&
      !pattern.test("https://acme.com/blog/geo-guide-2") &&
      !pattern.test("https://evil.com/acme.com/pricing"),
    "the Search Console page filter matches only tracked pages",
  );

  console.log("\nGoogle sign-in assertion");
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwt = signJwt(
    {
      client_email: "reader@example.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      private_key_id: "key1",
    },
    ["https://www.googleapis.com/auth/analytics.readonly"],
    Date.UTC(2026, 10, 30, 12),
  );
  const [header, claims, signature] = jwt.split(".");
  const verified = createVerify("RSA-SHA256")
    .update(`${header}.${claims}`)
    .verify(createPublicKey(publicKey.export({ type: "spki", format: "pem" })), Buffer.from(signature, "base64url"));
  const decoded = JSON.parse(Buffer.from(claims, "base64url").toString());
  check(verified, "signature verifies with the matching public key");
  check(
    decoded.iss === "reader@example.iam.gserviceaccount.com" &&
      decoded.aud === "https://oauth2.googleapis.com/token" &&
      decoded.exp - decoded.iat === 3600 &&
      JSON.parse(Buffer.from(header, "base64url").toString()).alg === "RS256",
    "claims and header have the shape Google expects",
  );

  console.log("\nSaving (rolled back)");
  await sql.begin(async (tx) => {
    const db = tx as unknown as Sql;
    const [org] = await db`select id from organizations order by created_at limit 1`;
    const article = await addArticle(db, {
      organizationId: org.id,
      url: "https://www.example.com/test/article-tracking-check/",
      title: "Test article",
      targets: [
        { id: "q-0000abcd", text: "Which tool tracks articles?" },
        { id: "q-0000abce", text: "Who tracks AI citations?" },
      ],
      fetchTitle: false,
    });
    const targets = await db`select question_id, question_text from article_targets where article_id = ${article.id} order by question_id`;
    check(same(targets.map((row) => [row.question_id, row.question_text]), [["q-0000abcd", "Which tool tracks articles?"], ["q-0000abce", "Who tracks AI citations?"]]),
      "an article's target questions are saved with it, by the kit's id and wording");
    const target = articleTarget({ id: article.id, url_key: urlKey(article.url) });
    const window = windowDays(3);
    const ga: GaTraffic = new Map([[article.id, new Map([[window[1], { views: 10, sessions: 4, aiSessions: 2, aiSources: { ChatGPT: 2 } }]])]]);
    const gsc: GscTraffic = new Map([[article.id, new Map([[window[1], { clicks: 3, impressions: 30, positionSum: 150 }]])]]);
    await saveAnalytics(db, [target], ga, window);
    await saveSearch(db, [target], gsc, window);
    await saveAnalytics(db, [target], ga, window);
    await saveSearch(db, [target], gsc, window);
    const rows = await db`
      select day::text, views, sessions, ai_sessions, ai_sources, gsc_clicks, gsc_impressions, gsc_position::float as position
      from article_daily where article_id = ${article.id} order by day`;
    check(rows.length === 3, `one row per day for the window (${rows.length})`);
    const middle = rows.find((row) => row.day === window[1]);
    check(
      middle?.views === 10 && middle?.ai_sessions === 2 && middle?.gsc_clicks === 3 && middle?.position === 5,
      `syncing twice keeps 10 views, 2 AI visits, 3 clicks, position 5 (got ${middle?.views}, ${middle?.ai_sessions}, ${middle?.gsc_clicks}, ${middle?.position})`,
    );
    check(same(middle?.ai_sources, { ChatGPT: 2 }), "AI visits by assistant are stored");
    check(rows.filter((row) => row.day !== window[1]).every((row) => row.views === 0 && row.gsc_clicks === 0), "quiet days are stored as zero, not left blank");
    throw new Rollback();
  });
} catch (error) {
  if (!(error instanceof Rollback)) {
    console.error(error instanceof Error ? error.message : error);
    failures++;
  }
} finally {
  await sql.end();
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll article checks passed. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
