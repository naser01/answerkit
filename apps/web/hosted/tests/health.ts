/**
 * Site health and the website connection: the portal's
 * screens say what the kit says, and change a workspace exactly as the
 * kit's own commands do.
 *
 * A temporary Starter account whose site is a made-up one, read through
 * the kit's own test fetcher (nothing reaches the internet):
 *
 * 1. Check again: the audit alone, through the kit's run, as the daily
 *    run would; then refused a second time the same day, while anything
 *    holds the workspace, on a plan without the audit, and without a
 *    website. While it runs, the lock says how many pages it has read,
 *    and /status passes that on.
 * 2. The fix list is the kit's: its order, its ids, its counts; the
 *    crawlers, blocked first with the robots.txt line; llms.txt as the
 *    kit left it, and its download.
 * 3. Mark done, Ignore, Bring back, through the portal and through the
 *    kit's own functions on a twin: every file of the two workspaces
 *    byte for byte the same; the database records who did each.
 * 4. A newer audit confirms a fix marked done, or opens it again.
 * 5. Open a pull request: on a local repository standing in for GitHub,
 *    for a fix the kit can make; once a day; refused for one it can't,
 *    and without a repository.
 * 6. Search data: connected by a client admin, checked with Google (a
 *    stand-in) and against the brand's own site; another account's
 *    property, or a site another account has, refused; the database's
 *    rules still keep the signed-in role out.
 * 7. Who may: a viewer reads and can't ask for Check again; another
 *    brand's account sees nothing (the actions themselves:
 *    test:isolation).
 *
 * Everything in the database is rolled back; the workspaces are deleted.
 *
 *   npm run test:health
 */
import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// No paid or outside call: the AI keys, the speed check's key and Google's service account are blanked.
for (const name of ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD", "CRUX_API_KEY", "PAGESPEED_API_KEY", "GOOGLE_SERVICE_ACCOUNT_FILE", "GOOGLE_SERVICE_ACCOUNT_JSON"]) {
  process.env[name] = "";
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-health-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
// Website sign-ins are sealed with a key of this run's own.
process.env.CONNECTIONS_KEY = randomBytes(32).toString("base64");
delete process.env.CONNECTIONS_KEY_PREVIOUS;
fs.mkdirSync(process.env.WORKSPACES_DIR);

const kit = await import("@answerkit/core");
type AuditFetcher = import("@answerkit/core").AuditFetcher;
type HttpResult = import("@answerkit/core").HttpResult;
const { actAs } = await import("../lib/access.ts");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const { workspacesRoot, withWorkspaceLock } = await import("../workspaces.ts");
const health = await import("../health.ts");
const searchData = await import("../search-data.ts");
const connections = await import("../connections.ts");
const drafts = await import("../drafts.ts");
const shell = await import("../shell.ts");

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2400).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
class Done extends Error {}
const outcome = async (work: () => Promise<unknown>) => {
  try {
    await work();
    return "allowed";
  } catch (error) {
    return `refused: ${error instanceof Error ? error.message : String(error)}`;
  }
};

/* ---------- The site, as the kit's own test reads one ---------- */

const S = "https://health.test";
const words = (count: number, seed: string) => Array.from({ length: count }, (_, index) => `${seed}${index % 7 === 0 ? "." : ""}`).join(" ");
const PRICING_TEXT = "Plans start at $49 a month for online shops of every size, with VAT records kept for you.";
const page = (title: string, options: { h1?: boolean; description?: boolean; links?: string[]; lead?: string } = {}) =>
  `<!doctype html><html lang="en"><head><title>${title}</title>${options.description === false ? "" : `<meta name="description" content="What ${title} offers to shops.">`}</head><body><nav>${(options.links ?? ["/"]).map((href) => `<a href="${href}">link</a>`).join(" ")}</nav><main>${options.h1 === false ? "" : `<h1>${title}</h1>`}${options.lead ? `<p>${options.lead}</p>` : ""}<p>${words(300, title.replace(/\W/g, "").toLowerCase())}</p></main></body></html>`;

function site(options: { servicesHeading?: boolean } = {}): Record<string, { type: string; body: string }> {
  const all = ["/", "/services", "/blog/pricing"];
  const html = (body: string) => ({ type: "text/html; charset=utf-8", body });
  return {
    // GPTBot is shut out: the crawlers tab shows it first, with the line.
    [`${S}/robots.txt`]: { type: "text/plain", body: `User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\nSitemap: ${S}/sitemap.xml\n` },
    [`${S}/sitemap.xml`]: { type: "application/xml", body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${all.map((p) => `<url><loc>${S}${p}</loc></url>`).join("")}</urlset>` },
    [`${S}/`]: html(page("Health test home", { links: ["/services", "/blog/pricing"] })),
    [`${S}/services`]: html(page("Services", { h1: Boolean(options.servicesHeading) })),
    [`${S}/blog/pricing`]: html(page("Pricing", { description: false, lead: PRICING_TEXT })),
  };
}

function fetcher(routes: ReturnType<typeof site>): AuditFetcher {
  return async (url: string): Promise<HttpResult> => {
    const route = routes[url];
    if (!route) return { url, finalUrl: url, status: 404, headers: { "content-type": "text/html" }, body: "<title>Not found</title>", redirects: [] };
    return { url, finalUrl: url, status: 200, headers: { "content-type": route.type }, body: route.body, redirects: [] };
  };
}
/** A page as a fix reads it (the kit's Fetcher). */
const pageFetch = (routes: ReturnType<typeof site>) => async (url: string) => ({ url, html: routes[url]?.body ?? "" });

const at = (date: string, hour = 10) => new Date(`${date}T${String(hour).padStart(2, "0")}:00:00Z`);
const D1 = "2026-12-01";
const D8 = "2026-12-08";
const D15 = "2026-12-15";

/* ---------- Comparing two workspaces ---------- */

function files(dir: string) {
  const out = new Map<string, Buffer>();
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      const relative = path.relative(dir, full).replace(/\\/g, "/");
      if (relative === "cache" || relative.startsWith("cache/")) continue;
      if (entry.isDirectory()) walk(full);
      else out.set(relative, fs.readFileSync(full));
    }
  };
  walk(dir);
  return out;
}
function differences(a: string, b: string) {
  const left = files(a);
  const right = files(b);
  const out: string[] = [];
  for (const [name, bytes] of left) if (!right.has(name)) out.push(`only through the portal: ${name}`);
  else if (!bytes.equals(right.get(name)!)) out.push(`differs: ${name}`);
  for (const name of right.keys()) if (!left.has(name)) out.push(`only through the kit: ${name}`);
  return out;
}
const copyWorkspace = (from: string, to: string) => {
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true, filter: (source) => !path.relative(from, source).replace(/\\/g, "/").startsWith("cache") });
};

/* ---------- A repository standing in for the site's on GitHub ---------- */

const git = (cwd: string, ...gitArgs: string[]) => spawnSync("git", ["-C", cwd, ...gitArgs], { encoding: "utf8", windowsHide: true });

function siteRepository() {
  const bare = path.join(temp, "site.git");
  const work = path.join(temp, "site-work");
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  spawnSync("git", ["init", "-q", "-b", "main", work]);
  for (const [key, value] of [["user.email", "owner@health.test"], ["user.name", "Owner"], ["core.autocrlf", "false"]]) git(work, "config", key, value);
  fs.mkdirSync(path.join(work, "src/content/blog"), { recursive: true });
  fs.writeFileSync(path.join(work, "src/content/blog/pricing.md"), `---\ntitle: "Pricing"\npubDate: 2026-01-01\n---\n\n${PRICING_TEXT}\n`);
  fs.writeFileSync(path.join(work, "README.md"), "# Site\n");
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "Site");
  git(work, "remote", "add", "origin", bare);
  git(work, "push", "-q", "origin", "main");
  return bare;
}

const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function githubApi(token: string, repository: string) {
  const calls: { url: string; method: string; authorization: string; body: unknown }[] = [];
  const fetcher = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const authorization = String(new Headers(init.headers).get("authorization") ?? "");
    calls.push({ url, method: init.method ?? "GET", authorization, body: init.body ? JSON.parse(String(init.body)) : null });
    if (authorization !== `Bearer ${token}`) return respond(401, { message: "Bad credentials" });
    if (url === `https://api.github.com/repos/${repository}`) return respond(200, { full_name: repository, default_branch: "main", private: true, permissions: { push: true } });
    if (url === `https://api.github.com/repos/${repository}/pulls` && init.method === "POST") return respond(201, { html_url: `https://github.com/${repository}/pull/7` });
    return respond(404, { message: "Not Found" });
  }) as typeof fetch;
  return { calls, fetcher };
}

/* ---------- Google, as a stand-in ---------- */

const google = (overrides: Partial<import("../search-data.ts").GoogleReader> = {}): import("../search-data.ts").GoogleReader => ({
  async sites() {
    return [
      { siteUrl: "sc-domain:health.test", permission: "siteRestrictedUser" },
      { siteUrl: "https://other.test/", permission: "siteOwner" },
      { siteUrl: "sc-domain:unverified.test", permission: "siteUnverifiedUser" },
    ];
  },
  async properties() {
    return [{ id: "412345678" }, { id: "499999999" }];
  },
  async streams(id) {
    return id === "412345678" ? ["https://www.health.test"] : ["https://other.test"];
  },
  ...overrides,
});

/* ---------- The test ---------- */

const sql = await connectReady();
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const savepoint = tx as unknown as { savepoint: (fn: (sp: unknown) => Promise<unknown>) => Promise<unknown> };
    /** Runs as a signed-in person, then undoes whatever that did in the database. */
    async function as<T>(userId: string, work: (db: Sql) => Promise<T>): Promise<T> {
      let out: T | undefined;
      await savepoint
        .savepoint(async (sp) => {
          const db = sp as Sql;
          await actAs(db, { role: "authenticated", sub: userId });
          out = await work(db);
          throw new Done();
        })
        .catch((error) => {
          if (!(error instanceof Done)) throw error;
        });
      return out as T;
    }
    const tag = randomBytes(4).toString("hex");
    const person = async (organizationId: string, role: "client_admin" | "client_viewer") => {
      const id = randomUUID();
      await tx`insert into auth.users (id, aud, role, email) values (${id}, 'authenticated', 'authenticated', ${`${role}-${tag}-${id.slice(0, 4)}@health-test.invalid`})`;
      await tx`insert into organization_members (organization_id, user_id, role) values (${organizationId}, ${id}, ${role})`;
      return id;
    };
    const brand = async (slug: string, name: string, website: string, plan = "starter") => {
      const [org] = await tx`insert into organizations (slug, name, kind, website) values (${slug}, ${name}, 'client', ${website}) returning id`;
      await tx`insert into workspaces (organization_id, plan) values (${org.id}, ${plan})`;
      return org.id as string;
    };

    const slug = `health-test-${tag}`;
    const orgId = await brand(slug, "Health (site health test)", S);
    const otherSlug = `health-other-${tag}`;
    const otherId = await brand(otherSlug, "Other (site health test)", "https://other.test");
    const admin = await person(orgId, "client_admin");
    const viewer = await person(orgId, "client_viewer");
    const stranger = await person(otherId, "client_admin");
    const actor = { userId: admin, byAgency: false };
    const dir = path.join(workspacesRoot(), orgId);
    kit.initWorkspace(dir, { site: S });
    kit.writeProfile(dir, { ...kit.loadWorkspace(dir).profile, name: "Health", site: S, domains: ["health.test"] });
    console.log(`A Starter account (${slug}) whose site is ${S}, read through a stand-in.`);
    const events = async (action: string) => tx`select actor, by_agency, detail from workspace_events where organization_id = ${orgId} and action = ${action} order by created_at, id`;
    const screen = (userId: string, tab: import("../health.ts").HealthTab, now?: Date) => as(userId, (db) => health.loadHealth(db, slug, tab, now));

    /* ---------- 1 ---------- */
    section("1. Check again: the audit alone, through the kit's run, once a day");
    const before = await screen(admin, "fixes");
    check(before !== null && before.latest === null && before.check?.can === true, "before any audit: no score, and Check again can be asked for", before?.check);
    check((await screen(viewer, "fixes"))?.check === null, "a viewer sees no Check again");
    check((await screen(stranger, "fixes")) === null, "another brand's account sees nothing");

    const first = await health.auditNow(tx, orgId, actor, { now: at(D1), auditFetch: fetcher(site()), publicOnly: false });
    const audit1 = kit.latestAudit(dir);
    check(first.outcome === "done" && audit1?.name === `${D1}.json`, `it ran: ${first.detail}`, first);
    check(first.score === audit1?.result.score && first.pages === audit1?.result.pagesAudited, `readiness ${first.score}/100, ${first.pages} pages, as the kit saved it`);
    check(kit.llmsStatus(dir).writtenAt !== null, "llms.txt was written from the new crawl (the part a crawl makes due)");
    check(!fs.existsSync(path.join(dir, "plan.json")) && !kit.loadFixes(dir).fixes.some((item) => item.status === "sent"), "nothing else of the day's run: no plan written, no fix made");
    const [lockAfter] = await tx`select count(*)::int as n from workspace_locks where organization_id = ${orgId}`;
    check(lockAfter.n === 0, "the workspace is let go");
    const auditEvents = await events("audit");
    check(auditEvents.length === 1 && auditEvents[0].actor === admin && auditEvents[0].detail.outcome === "done", "recorded: who asked, and that it was done", auditEvents);

    check((await health.auditRefusal(tx, orgId, at(D1, 15))) === "Your site was checked today already. You can check again tomorrow.", "a second the same day is refused");
    check((await health.auditNow(tx, orgId, actor, { now: at(D1, 15), auditFetch: fetcher(site()), publicOnly: false })).outcome === "refused", "and doesn't run");
    const afterOne = await screen(admin, "fixes", at(D1, 15));
    check(afterOne?.check?.can === false && /tomorrow/.test(afterOne.check.why ?? ""), "the screen says why it can't be asked for again today", afterOne?.check);

    await tx`insert into workspace_locks (organization_id, token, holder, locked_until) values (${orgId}, ${randomUUID()}, 'scheduled run (test:1)', now() + interval '5 minutes')`;
    check((await health.auditRefusal(tx, orgId, at("2026-12-02")))?.includes("busy with a run") === true, "refused while a run holds the workspace");
    await tx`update workspace_locks set holder = 'audit: 12 pages (test:1)' where organization_id = ${orgId}`;
    check((await health.auditRefusal(tx, orgId, at("2026-12-02"))) === "Your site is being read now.", "and while another Check again reads the site");
    await tx`delete from workspace_locks where organization_id = ${orgId}`;
    await tx`update workspaces set plan = 'free_check' where organization_id = ${orgId}`;
    check((await health.auditRefusal(tx, orgId, at("2026-12-02"))) === "Your plan doesn't include the site audit.", "refused on a plan without the audit");
    await tx`update workspaces set plan = 'starter' where organization_id = ${orgId}`;
    await tx`update organizations set website = null where id = ${orgId}`;
    check((await health.auditRefusal(tx, orgId, at("2026-12-02")))?.startsWith("Add your website") === true, "refused without a website");
    await tx`update organizations set website = ${S} where id = ${orgId}`;

    // The page count while it reads: the lock's name, as /status passes it on.
    let said: string | null = null;
    await withWorkspaceLock(tx, orgId, "audit", async (say) => {
      say("34 pages");
      say("35 pages"); // straight after: within two seconds, so not written
      await new Promise((resolve) => setTimeout(resolve, 300));
      said = (await as(admin, (db) => shell.loadStatus(db, slug)))?.busy ?? null;
    });
    check(said === "audit: 34 pages", "while it reads, /status says how many pages so far (a count written at most every two seconds)", said);

    /* ---------- 2 ---------- */
    section("2. What the screens show is the kit's");
    const result1 = audit1!.result;
    const fixes1 = await screen(admin, "fixes");
    const order = result1.order?.items ?? [];
    console.log(`        the kit's list: ${order.map((item) => `${item.finding} (${item.scope}, ${item.effort})`).join("; ")}`);
    check(order.length > 0 && json(fixes1?.fixes?.rows.map((row) => row.id)) === json(order.map((item) => item.id)), "the fix list is the kit's, in its order", { screen: fixes1?.fixes?.rows.map((row) => row.id), kit: order.map((item) => item.id) });
    check(fixes1?.latest?.score === result1.score && fixes1?.latest?.pagesAudited === result1.pagesAudited, "the score and pages are the audit's");
    check(json(fixes1?.history) === json(kit.auditHistory(dir).map((item) => ({ day: item.day, score: item.score }))), "the line over past audits is the kit's auditHistory");
    const open1 = kit.loadFixes(dir).fixes.filter((item) => item.status === "open").length;
    check((fixes1?.fixes?.counts.todo ?? -1) > 0 && fixes1?.counts?.todo === fixes1?.fixes?.counts.todo, `${fixes1?.fixes?.counts.todo} to do (${open1} open records in fixes.json), the tab's count the same`);
    check(fixes1?.nextCrawl === "2026-12-08" || (fixes1?.nextCrawl ?? "") >= kit.localDay(new Date()), `next crawl ${fixes1?.nextCrawl}: a week after the last, or today when that's past`);
    const crawlers = await screen(admin, "crawlers");
    const gpt = crawlers?.crawlers?.find((crawler) => crawler.owner === "OpenAI" && crawler.kind === "training");
    check(crawlers?.crawlers?.[0]?.robots === "blocked" && gpt?.robots === "blocked" && Boolean(gpt?.rule), `GPTBot (${gpt?.name}) is blocked and shown first, with its line: ${gpt?.rule}`, crawlers?.crawlers?.slice(0, 3));
    check(crawlers?.counts?.blocked === (result1.crawlers ?? []).filter((crawler) => crawler.robots === "blocked").length, "the tab counts the blocked ones");
    const llms = await screen(admin, "llms");
    const llmsText = fs.readFileSync(path.join(dir, kit.LLMS_DIR, kit.LLMS_FILES.text), "utf8");
    check(llms?.llms?.text === llmsText && llms.llms.status.due === null, "llms.txt is the file as written, and current");
    check(llms?.llms?.status.onSite === null, "through a stand-in the audit doesn't look for it on the site (a real site's does): the card says the next audit looks", llms?.llms?.status.onSite);
    check(llms?.llms?.install !== null && (await screen(viewer, "llms"))?.llms?.install === null, "how it reaches the site is for those who plan the content");
    check((await as(admin, (db) => health.llmsFile(db, slug, "text")))?.text === llmsText, "its download is the whole file");
    check((await as(stranger, (db) => health.llmsFile(db, slug, "text"))) === null, "and nothing for another brand's account");
    check((await screen(admin, "changes"))?.changes === null, "nothing to compare after the first audit");

    /* ---------- 3 ---------- */
    section("3. Mark done, Ignore, Bring back: as the kit's own functions do, on a twin");
    const twin = path.join(temp, "twin");
    copyWorkspace(dir, twin);
    const heading = order.find((item) => item.finding === "h1-missing");
    const described = order.find((item) => item.finding === "description-missing");
    if (!heading || !described) throw new Error(`The stand-in site should give a missing heading and a missing description; the kit's list has ${order.map((item) => item.finding).join(", ")}.`);
    const both = (decision: "done" | "dismissed" | "open", item: typeof heading, now: Date) => {
      if (kit.loadFixes(twin).audit !== kit.latestAudit(twin)?.name) kit.syncFixes(twin, now);
      for (const id of drafts.fixIds(item)) {
        const record = kit.loadFixes(twin).fixes.find((entry) => entry.id === id);
        if (record && (decision === "open" ? record.status === "done" || record.status === "dismissed" : record.status !== decision)) kit.setFixStatus(twin, id, decision, now);
      }
    };
    const marked = await health.answerFix(tx, orgId, heading.id, "done", actor, at("2026-12-02"));
    both("done", heading, at("2026-12-02"));
    check(marked.title === heading.title, `marked done: ${marked.title}`);
    check(differences(dir, twin).length === 0, "the workspace is byte for byte the kit's", differences(dir, twin));
    const afterDone = await screen(admin, "fixes");
    check(afterDone?.fixes?.rows.find((row) => row.id === heading.id)?.filter === "done", "the row moves to Done");
    check((await outcome(() => health.answerFix(tx, orgId, heading.id, "done", actor, at("2026-12-02")))) === "refused: It's marked done already.", "marking it done again is refused");
    await health.answerFix(tx, orgId, described.id, "dismissed", actor, at("2026-12-02", 11));
    both("dismissed", described, at("2026-12-02", 11));
    check(differences(dir, twin).length === 0 && (await screen(admin, "fixes"))?.fixes?.rows.find((row) => row.id === described.id)?.filter === "ignored", "Ignore: the kit's dismissed, under Ignored", differences(dir, twin));
    await health.answerFix(tx, orgId, described.id, "open", actor, at("2026-12-02", 12));
    both("open", described, at("2026-12-02", 12));
    check(differences(dir, twin).length === 0 && (await screen(admin, "fixes"))?.fixes?.rows.find((row) => row.id === described.id)?.filter === "todo", "Bring back: open again, under To do", differences(dir, twin));
    check((await outcome(() => health.answerFix(tx, orgId, "no-such-fix:/nowhere", "done", actor))).startsWith("refused: That fix isn't on the list"), "a fix that isn't on the list is refused");
    const fixEvents = await events("fix");
    check(
      json(fixEvents.map((row) => [row.actor === admin, row.by_agency, row.detail.decision, row.detail.item])) ===
        json([
          [true, false, "done", heading.id],
          [true, false, "dismissed", described.id],
          [true, false, "open", described.id],
        ]),
      "each recorded: who, and what",
      fixEvents,
    );

    /* ---------- 4 ---------- */
    section("4. A newer audit confirms a fix marked done, or opens it again");
    await health.answerFix(tx, orgId, described.id, "done", actor, at("2026-12-03"));
    // The heading is fixed on the site; the description isn't.
    const second = await health.auditNow(tx, orgId, actor, { now: at(D8), auditFetch: fetcher(site({ servicesHeading: true })), publicOnly: false });
    check(second.outcome === "done", `the audit of ${D8} ran: ${second.detail}`);
    const records = kit.loadFixes(dir).fixes;
    const headingRecord = records.find((item) => item.id === drafts.fixIds(heading)[0]);
    const describedRecord = records.find((item) => item.id === drafts.fixIds(described)[0]);
    check(headingRecord?.status === "done" && headingRecord.confirmedAt === D8 && headingRecord.doneAt === "2026-12-02", "the heading, fixed: done, confirmed by the newer audit", headingRecord);
    check(describedRecord?.status === "open" && describedRecord.reopenedAt === D8 && !describedRecord.doneAt, "the description, still missing: open again, saying when", describedRecord);
    const fixes2 = await screen(admin, "fixes");
    check(fixes2?.fixes?.rows.find((row) => row.id === described.id)?.records[0]?.reopenedAt === D8, "the screen has when it was found again");
    check(json(fixes2?.history.map((item) => item.day)) === json([D1, D8]), "the line has both audits");
    const changes = await screen(admin, "changes");
    check(changes?.changes !== null && changes?.changes?.since !== undefined, `What changed: since ${changes?.changes?.since}`);

    /* ---------- 5 ---------- */
    section("5. Open a pull request, on a repository standing in for GitHub");
    check((await outcome(() => health.makeFixNow(tx, orgId, described.id, actor, { now: at(D8, 12), suggest: null, pageFetch: pageFetch(site()) }))).includes("Connect your site's repository first"), "without a repository connected, it says to connect one");
    const token = `github_pat_${randomBytes(30).toString("hex")}`;
    const github = githubApi(token, "acme/site");
    const bare = siteRepository();
    await connections.saveConnection(tx, orgId, { kind: "github", repository: "acme/site", token }, actor, { api: github.fetcher });
    const withRepo = await screen(admin, "fixes");
    const describedRow = withRepo?.fixes?.rows.find((row) => row.id === described.id);
    // A fix still on the list that the kit can't make in a repository (it says what to change instead).
    const stepsOnly = (kit.latestAudit(dir)?.result.order?.items ?? []).find((item) => !kit.REPOSITORY_FIXES.has(item.finding) && item.effort !== "rewrite");
    const stepsRow = withRepo?.fixes?.rows.find((row) => row.id === stepsOnly?.id);
    check(withRepo?.repository?.kind === "github" && withRepo.repository.request === "pull request", "the screen knows the repository");
    check(describedRow?.pullRequest === true, "Open a pull request is offered for a fix the kit can make there (a missing description)");
    check(Boolean(stepsRow) && stepsRow?.pullRequest === false, `and not for one it can't (${stepsOnly?.finding})`);
    check((await screen(viewer, "fixes"))?.repository === null, "a viewer isn't told about the repository");
    const made = await health.makeFixNow(tx, orgId, described.id, actor, { now: at(D8, 13), suggest: null, pageFetch: pageFetch(site()), api: github.fetcher, gitRemote: bare });
    check(made.pullRequest === "https://github.com/acme/site/pull/7" && made.delivery === "pull request", `opened: ${made.pullRequest}`, made);
    const branch = git(bare, "branch", "--list", "answerkit/fix-description-missing*").stdout.trim().replace(/^\*?\s*/, "");
    const changed = branch ? git(bare, "show", `${branch}:src/content/blog/pricing.md`).stdout : "";
    check(/^description: "Plans start at \$49 a month/m.test(changed), `the branch ${branch} gives the page its description`, changed);
    const pull = github.calls.find((call) => call.url.endsWith("/pulls") && call.method === "POST");
    check(pull?.authorization === `Bearer ${token}`, "the pull request is asked for with the connection's own token");
    check(kit.loadFixes(dir).fixes.find((item) => item.id === drafts.fixIds(described)[0])?.delivery?.pullRequest === made.pullRequest, "fixes.json records it, as the command does");
    check((await outcome(() => health.makeFixNow(tx, orgId, described.id, actor, { now: at(D8, 14), suggest: null, pageFetch: pageFetch(site()), api: github.fetcher, gitRemote: bare }))).includes("made today already"), "asking again the same day is refused");
    check((await outcome(() => health.makeFixNow(tx, orgId, stepsOnly!.id, actor, { now: at(D8, 14), suggest: null, api: github.fetcher, gitRemote: bare }))).includes("isn't a change we can make"), "one the kit can't make there is refused");
    check((await outcome(() => health.makeFixNow(tx, orgId, heading.id, actor, { now: at(D8, 14), suggest: null, api: github.fetcher, gitRemote: bare }))).includes("isn't on the list"), "one the newer audit confirmed isn't on the list any more");
    const madeEvent = (await events("fix")).at(-1);
    check(madeEvent?.detail.decision === "made" && madeEvent.detail.pullRequest === made.pullRequest && madeEvent.actor === admin, "recorded: who opened it, and where", madeEvent);
    const sent = await screen(admin, "fixes");
    check(sent?.fixes?.rows.find((row) => row.id === described.id)?.filter === "sent" && sent.fixes?.rows.find((row) => row.id === described.id)?.opened === made.pullRequest, "the row is under Sent, with its pull request");

    /* ---------- 6 ---------- */
    section("6. Search data: connected by a client admin, checked first");
    const connected = await searchData.connectSearchConsole(tx, orgId, "", actor, google());
    check(connected.property === "sc-domain:health.test", "left blank, the brand's own domain property is found and kept", connected);
    check((await outcome(() => searchData.connectSearchConsole(tx, orgId, "https://other.test/", actor, google()))).includes("isn't for your website"), "another site's property is refused, though Google would show it");
    check((await outcome(() => searchData.connectSearchConsole(tx, orgId, "https://www.health.test/", actor, google()))).includes("Add user, add our service account"), "one the service account can't read says how to add it");
    check((await outcome(() => searchData.connectAnalytics(tx, orgId, "499999999", actor, google()))).includes("no web stream for your website"), "an Analytics property for another site is refused");
    check((await outcome(() => searchData.connectAnalytics(tx, orgId, "455555555", actor, google()))).includes("We can't read property 455555555"), "one it can't read says how to add it");
    check((await outcome(() => searchData.connectAnalytics(tx, orgId, "12", actor, google()))).includes("is a number"), "something that isn't a property ID is refused before Google is asked");
    const analytics = await searchData.connectAnalytics(tx, orgId, "properties/412345678", actor, google());
    check(analytics.property === "412345678", "the brand's own Analytics property is kept");
    const [kept] = await tx`select gsc_site_url, ga4_property_id from analytics_connections where organization_id = ${orgId}`;
    check(kept?.gsc_site_url === "sc-domain:health.test" && kept.ga4_property_id === "412345678", "both are in the brand's connection, for the next run to read");
    // The next audit reads them: its settings name both, and it reads Search Console for that property (Google stood in for: the pricing page had 340 clicks).
    const asked: string[] = [];
    const searchPost = async (url: string, body: unknown) => {
      asked.push(decodeURIComponent(url));
      if (url.includes("urlInspection")) return { inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed" } } };
      if ((body as { dimensions?: string[] }).dimensions?.join(",") === "page") return { rows: [{ keys: [`${S}/blog/pricing`], clicks: 340, impressions: 9000, position: 4 }] };
      return { rows: [] };
    };
    const next = await health.auditNow(tx, orgId, actor, { now: at(D15), auditFetch: fetcher(site({ servicesHeading: true })), searchPost, publicOnly: false });
    const settings = fs.readFileSync(path.join(dir, "answerkit.yaml"), "utf8");
    const nextAudit = kit.latestAudit(dir)?.result;
    check(
      next.outcome === "done" && settings.includes('search_console: "sc-domain:health.test"') && settings.includes('analytics: "412345678"') && asked.some((url) => url.includes("sites/sc-domain:health.test/")) &&
        nextAudit?.search?.pages.find((item) => item.url === `${S}/blog/pricing`)?.clicks === 340,
      "the next audit's settings name both, and it reads Search Console for that property",
      { next, searchError: nextAudit?.searchError, asked: asked.slice(0, 3) },
    );
    const withClicks = await screen(admin, "fixes");
    const pricingRow = withClicks?.fixes?.rows.find((row) => row.pages.some((item) => item.url === `${S}/blog/pricing`));
    check(/visited 340 times/.test(pricingRow?.stake ?? ""), `its figures appear: the pricing page's fix says what's at stake ("${pricingRow?.stake}")`, pricingRow);
    await tx`insert into analytics_connections (organization_id, gsc_site_url) values (${otherId}, 'https://other.test/')`;
    await tx`update organizations set website = ${S} where id = ${otherId}`;
    check((await outcome(() => searchData.connectSearchConsole(tx, orgId, "", actor, google()))).includes("Another account here has this website"), "a website another account also has is left to staff");
    await tx`update organizations set website = 'https://other.test' where id = ${otherId}`;
    await tx`update analytics_connections set gsc_site_url = 'sc-domain:health.test' where organization_id = ${otherId}`;
    check((await outcome(() => searchData.connectSearchConsole(tx, orgId, "sc-domain:health.test", actor, google()))).includes("connected to another account"), "a property another account has is refused");
    await tx`delete from analytics_connections where organization_id = ${otherId}`;
    check(
      (await outcome(() => searchData.connectSearchConsole(tx, orgId, "", actor, google({ sites: async () => { throw new kit.GoogleNotConfigured(); } })))).includes("can't be connected from here yet"),
      "without a service account on this server, it says so",
    );
    const insert = await outcome(() => as(admin, (db) => db`insert into analytics_connections (organization_id, gsc_site_url) values (${otherId}, 'sc-domain:health.test')`));
    const update = await as(admin, (db) => db`update analytics_connections set gsc_site_url = 'https://other.test/' where organization_id = ${orgId} returning 1`);
    check(insert.startsWith("refused") && update.length === 0, "signed in, a client admin still can't write the connection directly (the server checks it first)", { insert, update: update.length });
    check(await searchData.disconnectSearchData(tx, orgId, "analytics", actor), "Analytics disconnected");
    const searchEvents = await events("search_data");
    check(
      json(searchEvents.map((row) => [row.detail.source, row.detail.property])) === json([["search console", "sc-domain:health.test"], ["analytics", "412345678"], ["analytics", null]]),
      "each recorded",
      searchEvents,
    );
    const view = await as(admin, (db) => searchData.searchDataView(db, orgId));
    check(view.searchConsole === "sc-domain:health.test" && view.analytics === null && view.account === null, "Settings → Website reads it as the client admin (no service account here)");
    throw new Done(); // everything in the database is rolled back
  });
} catch (error) {
  if (!(error instanceof Done)) {
    failures++;
    console.error(error);
  }
} finally {
  await sql.end();
  fs.rmSync(temp, { recursive: true, force: true });
}

function json(value: unknown) {
  return JSON.stringify(value);
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
