/**
 * The brand brief, read for a brand that signs up.
 *
 * - The one-page draft at sign-up leaves guesses; the reading of the site
 *   replaces them with lines that have their page and sentence, and adds
 *   the facts. What the person saved meanwhile stays theirs.
 * - It never runs for a free check, a paused brand, twice at once, or
 *   past the plan's caps; while it reads, the pages read are told.
 * - Read again, nothing new costs nothing, and news is only proposed.
 * - The daily run's settings ask for it monthly.
 *
 * Everything in the database is rolled back; the workspaces are deleted.
 * No AI is used.
 *
 *   npm run test:brief
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const AI_KEYS = ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"];
for (const name of AI_KEYS) process.env[name] = "";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-brief-"));
process.env.WORKSPACES_DIR = path.join(temp, "workspaces");
fs.mkdirSync(process.env.WORKSPACES_DIR);

const kit = await import("@answerkit/core");
const { connectReady } = await import("../lib/db.ts");
type Sql = import("../lib/db.ts").Sql;
const brief = await import("../brief.ts");
const plans = await import("../plans.ts");
const signup = await import("../signup.ts");
const { ensureWorkspace, workspaceDir } = await import("../workspaces.ts");
type Briefer = import("@answerkit/core").Briefer;
type Draft = import("../drafting.ts").Draft;

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2000).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);
class Done extends Error {}

const TEXT = "We keep the books of online shops and send you a short report when each month closes. You can ask your bookkeeper anything by email, and get an answer the same working day. ".repeat(3);
const SITE: Record<string, string> = {
  "/": `<title>Acme Books</title><main><h1>Bookkeeping for online shops</h1><p>Acme Books keeps the books of online shops with 1 to 20 staff.</p><p>${TEXT}</p></main>`,
  "/pricing": `<title>Pricing</title><main><h1>Pricing</h1><p>Starter costs $49 a month for up to 200 orders.</p><p>${TEXT}</p></main>`,
};
const fetcherFor = (site = SITE) => async (url: string) => {
  const { pathname } = new URL(url);
  if (pathname === "/sitemap.xml") return { url, html: `<urlset>${Object.keys(site).map((item) => `<loc>https://acme.example${item}</loc>`).join("")}</urlset>` };
  if (!site[pathname]) throw new Error("The site answered 404");
  return { url, html: `<html lang="en">${site[pathname]}</html>` };
};
type Lines = Awaited<ReturnType<Briefer>>["lines"];
const SAID: Lines = [
  { part: "summary", value: "Acme Books does bookkeeping for online shops.", page: 1, quote: "Acme Books keeps the books of online shops with 1 to 20 staff." },
  { part: "audience", value: "Owners of online shops with 1 to 20 staff", page: 1, quote: "online shops with 1 to 20 staff" },
  { part: "prices", value: "Starter costs $49 a month for up to 200 orders", page: 2, quote: "Starter costs $49 a month for up to 200 orders." },
  { part: "proof", value: "Rated 4.9 by its customers", page: 1, quote: "Rated 4.9 out of 5 by our customers." },
];
const pretend = (lines: Lines = SAID, during: () => Promise<void> | void = () => {}) => {
  const calls: string[] = [];
  const briefer: Briefer = async ({ input }) => {
    calls.push(input);
    await during();
    return { lines, language: "en", terms: [], costUsd: 0.08, model: "gpt-5.6-terra" };
  };
  return { briefer, calls };
};
const DRAFT: Draft = { category: "Bookkeeping", audience: "Shops", market: "", questions: ["Who keeps books for shops?", "What does a bookkeeper cost?", "Which bookkeeper suits Shopify?"].map((text) => ({ text, intent: "recommendation" })), competitors: [], source: { url: "https://acme.example/", title: "", fetchedAt: "" }, model: "gpt-5.6-luna", costUsd: 0 };

const sql = await connectReady();
try {
  await sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    const tag = randomBytes(4).toString("hex");
    const brand = async (label: string, plan: string, kind = "client") => {
      const [org] = await tx`insert into organizations (slug, name, kind, website) values (${`brief-test-${label}-${tag}`}, 'Acme Books', ${kind}, 'https://acme.example') returning id, kind, website`;
      await ensureWorkspace(tx, org as never, { plan: plan as never });
      return { id: org.id as string, dir: workspaceDir(org.id) };
    };
    const day = (n: number) => new Date(2027, 0, n, 9);
    const line = (dir: string, part: string) => kit.briefOf(dir).lines.filter((item) => item.part === part).map((item) => `${item.from}: ${item.text}`).join(" | ");

    section("At sign-up");
    const one = await brand("one", "trial");
    await signup.draftForSignup(tx, one.id, { draft: DRAFT });
    check(line(one.dir, "summary") === "guess: Bookkeeping" && line(one.dir, "audience") === "guess: Shops", "the one-page draft's lines are guesses", line(one.dir, "summary"));
    let during: ReturnType<typeof brief.briefProgress> = null;
    let second = "";
    const model = pretend(SAID, async () => {
      during = brief.briefProgress(one.id, day(1));
      second = (await brief.readBrandBrief(tx, one.id, { briefer: pretend().briefer, fetcher: fetcherFor(), now: day(1) })).detail;
      // The person saves the first step as drafted for who buys, and in their own words for what they sell.
      await signup.saveWelcomeStep(tx, one.id, { step: 1, summary: "Books kept by people who ran shops", audience: "Shops" }, { userId: null as never, byAgency: true });
    });
    const read = await brief.readBrandBrief(tx, one.id, { briefer: model.briefer, fetcher: fetcherFor(), now: day(1) });
    check(read.outcome === "done" && read.costUsd === 0.08 && model.calls.length === 1, "the site is read in one call", read);
    check((during as ReturnType<typeof brief.briefProgress>)?.pages.length === 2 && brief.briefProgress(one.id, day(1)) === null, "the pages read are told while it reads, and not after", during);
    check(second === "the site is being read already", "a second reading doesn't start beside it", second);
    check(line(one.dir, "summary") === "you: Books kept by people who ran shops" && line(one.dir, "audience") === "you: Shops", "what was saved meanwhile stays, in other words or as drafted", kit.briefOf(one.dir).lines);
    check(line(one.dir, "prices") === "page: Starter costs $49 a month for up to 200 orders" && kit.sourcedFacts(kit.loadWorkspace(one.dir).facts) === 2, "its price is a fact, with its page", line(one.dir, "prices"));
    check(!fs.readFileSync(path.join(one.dir, "facts.md"), "utf8").includes("4.9") && line(one.dir, "proof") === "guess: Rated 4.9 by its customers", "a claim the site doesn't make is in no file", line(one.dir, "proof"));
    const two = await brand("two", "trial");
    await signup.draftForSignup(tx, two.id, { draft: DRAFT });
    await brief.readBrandBrief(tx, two.id, { briefer: pretend().briefer, fetcher: fetcherFor(), now: day(1) });
    check(line(two.dir, "summary") === "page: Acme Books does bookkeeping for online shops.", "with nothing saved, the reading replaces the draft's guess", line(two.dir, "summary"));
    const [event] = await tx`select action, detail from workspace_events where organization_id = ${two.id} order by id desc limit 1`;
    check(event.action === "business" && event.detail.brief === "read", "it's in the history", event);

    section("When it doesn't run");
    const none = async (id: string, extra: object = {}) => {
      const asked = pretend();
      const result = await brief.readBrandBrief(tx, id, { briefer: asked.briefer, fetcher: fetcherFor(), now: day(1), ...extra });
      return `${result.outcome}, ${asked.calls.length} calls, $${result.costUsd}: ${result.detail}`;
    };
    const free = await brand("free", "free_check", "prospect");
    check((await none(free.id)).startsWith("skipped, 0 calls, $0: a free check"), "never for a free check: it costs what it did", await none(free.id));
    const paused = await brand("paused", "growth");
    await tx`update workspaces set status = 'paused' where organization_id = ${paused.id}`;
    check((await none(paused.id)).startsWith("skipped, 0 calls"), "nor for a paused brand");
    const spent = await brand("spent", "trial");
    kit.appendLog(spent.dir, { command: "write", spentUsd: plans.TRIAL_LIMITS.caps.perMonthUsd - 0.05 }, day(1));
    check(/skipped, 0 calls, \$0: .*spending cap/.test(await none(spent.id)), "nor when it could go past the plan's cap", await none(spent.id));
    const gone = await none(two.id, { fetcher: async () => { throw new Error("The site answered 503"); } });
    check(/skipped, 0 calls, \$0: Couldn't read/.test(gone) && brief.briefProgress(two.id, day(1)) === null, "a site that doesn't answer costs nothing, and the next try isn't held up", gone);

    section("Read again");
    const same = pretend();
    const again = await brief.readBrandBrief(tx, two.id, { briefer: same.briefer, fetcher: fetcherFor(), now: day(31) });
    check(again.outcome === "done" && !same.calls.length && again.costUsd === 0, "nothing new on the site: free", again);
    const raised = { ...SITE, "/pricing": SITE["/pricing"].replace("$49", "$59") };
    const news = await brief.readBrandBrief(tx, two.id, { briefer: pretend([{ part: "prices", value: "Starter costs $59 a month for up to 200 orders", page: 1, quote: "Starter costs $59 a month for up to 200 orders." }]).briefer, fetcher: fetcherFor(raised), now: day(31) });
    check(news.applied?.proposals.length === 1 && news.applied.proposals[0].kind === "change" && line(two.dir, "prices").includes("$49"), "a new price is proposed, and nothing is replaced", news.applied);
    for (const [name, limits] of [["a plan", plans.PLANS.growth], ["the trial", plans.TRIAL_LIMITS]] as const) check(kit.parseSettings(plans.hostedSettingsYaml(limits, { trackToday: null })).value.briefEveryDays === 30, `${name}'s runs read the site again each month`);
    check(kit.parseSettings(plans.hostedSettingsYaml(plans.FREE_CHECK, { trackToday: null })).value.briefEveryDays === undefined, "a free check's don't");

    throw new Done();
  });
} catch (error) {
  if (!(error instanceof Done)) {
    console.error(error instanceof Error ? error.stack : error);
    failures++;
  }
} finally {
  await sql.end();
  fs.rmSync(temp, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nA new brand's brief is read from its site, and nobody's words are replaced. Nothing was kept.");
process.exitCode = failures ? 1 : 0;
