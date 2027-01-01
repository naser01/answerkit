import fs from "node:fs";
import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { BRAND, DEFAULT_AUDIT_PAGES, DEFAULT_PAGES, MAX_AUDIT_PAGES, PIECE_STATUSES, initWorkspace, InitError, loadWorkspace, offerLine, offerText, REUSE_DAYS, runDoctor, WORKSPACE_DIR, type DoctorReport, type Status } from "@answerkit/core";
import { brief } from "./brief.ts";
import { CliError, evidence, exportCommand, learn, voice } from "./commands.ts";
import { answers, check, report, type CheckOptions, type ReportCommandOptions } from "./tracking.ts";
import { competitors, gaps, kind, reparseCommand, statements, type CompetitorsOptions, type GapsOptions, type ReparseOptions, type StatementsOptions } from "./sources.ts";
import { questions, type QuestionsOptions } from "./questions.ts";
import { facts, type FactsOptions } from "./facts.ts";
import { audit } from "./audit.ts";
import { plan, research, type PlanOptions } from "./planning.ts";
import { comment, diff, draft, edit, refresh, revise, type EditOptions } from "./writing.ts";
import { publish, published, rechecks, type PublishCliOptions } from "./publishing.ts";
import { run, schedule, status, type ScheduleOptions } from "./unattended.ts";
import { crawlers, fixes, images, keywords, proof, topics } from "./addons.ts";
import { llms, llmsAnswerTest } from "./llms.ts";
import { connect, pack, unpack } from "./hosted.ts";
import { mcp } from "./mcp.ts";
import { FIRST_PORT, open, type OpenOptions } from "./open.ts";
import { kit } from "./kit.ts";
import { colourSupport, makeStyle } from "./terminal.ts";

const VERSION = (JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

const PIECE_STATUSES_TEXT = PIECE_STATUSES.join(", ");

const HELP = `${BRAND.credit} ${VERSION}: GEO and SEO for your coding agent.

Usage: npx answerkit <command> [options]

Commands:
  init [folder]   Create a workspace (default folder: ./${WORKSPACE_DIR}).
                  Adds missing files to an existing one; never overwrites.
      --site <url>    Your website, filled into profile.yaml
  kit             Copy the kit (kit.md and its skills, this version) into
                  the workspace's kit/ folder for your coding agent to read.
      --claude        Also put the skills in .claude/skills/ for Claude Code
  doctor          Check the setup and say what to fix.
      --offline       Don't check keys online
      --json          Print the result as JSON
  learn           Read your website's key pages into sources/site/.
      --site <url>    The site to read (default: site in profile.yaml)
      --pages <n>     How many pages, 1 to 40 (default: ${DEFAULT_PAGES})
      --json          Print the list of pages as JSON
  brief           Who the business is, as the workspace has it: what you
                  sell, who buys, why they choose you, prices, proof and
                  tone, each line with the page it came from. A guess is
                  marked as one.
      --read          Read your site's key pages for it (free) and quote the
                      one call that writes the brief from them. Read again,
                      it only proposes what the site says now and didn't
      --yes           With --read: go ahead at the quoted cost
      --confirm <n>   Line n is right
      --take <n>      Use change n from your site
      --drop <n>      Keep the line as it is, and don't propose that again
      --json          Print it as JSON
  voice <page...> Measure how three to five of your pages are written.
                  Each page is a web address or a file.
      --lang <code>   The pages' language (default: as the pages declare)
      --json          Print the measurements as JSON
  facts           The fact base (facts.md), numbered, with each fact's
                  source. Pages and drafts state only these.
      --add <text>    Add a fact; with --section and where it came from
      --section <name>  With --add: What we sell, Prices, Proof, From the
                      owner, Never claim, or another section of facts.md
      --change <n>    Correct fact n: --text, where it came from, or both
      --text <text>   With --change: the fact's new words
      --source <where>  Where it came from: a page's address, or who said
                      it and when (not needed under Never claim)
      --unknown       Instead of --source: not known yet
      --to-confirm    Instead of --source: still to confirm
      --remove <n>    Take fact n out
      --json          Print the facts as JSON
  evidence <file|url|->
                  Keep call notes, a sales email or a thread as evidence.
                  Use - to read pasted text from standard input.
      --label <text>  What it is, such as "Call with a buyer"
  export          Write the fact base as Markdown and JSON to exports/.
  audit           Crawl the site and check what search engines and AI
                  crawlers can read: robots.txt, sitemaps, crawler access,
                  pages, structured data. Writes a fix list to audit/ and
                  keeps the crawl in crawl/: the next audit fetches only
                  what changed and says what did. Free.
      --site <url>    The site (default: site in profile.yaml); a local
                      address such as http://localhost:3000 works too
      --pages <n>     How many pages, 1 to ${MAX_AUDIT_PAGES} (default: audit: pages:
                      in answerkit.yaml, or ${DEFAULT_AUDIT_PAGES})
      --json          Print the full result as JSON
  plan [piece]    Make or refresh the content plan from the latest check,
                  Search Console and changed facts: a ranked queue with
                  evidence, and a calendar. Writes plan.json and plan.md.
      --status <s>    With a piece: set its status (${PIECE_STATUSES_TEXT})
      --date <day>    With a piece: fix its date (YYYY-MM-DD), or none
      --next          With a piece: write it on the next writing day
      --add <topic>   Add a topic of your own; it's written first and kept
                      when the plan is refreshed
      --pace <n>      Articles a week, 0 to 21 (sets content: per_week:)
      --days <list>   Writing days, such as monday,thursday (content: days:)
      --improvements <n>
                      Live pages to improve a week, 0 to 21, beside the
                      articles (content: improvements_per_week:). The daily
                      run writes them: a new title and description, a
                      summary, or the page rewritten
      --put-back      With an improvement that's live: put the page back as
                      it was; then send it as you sent the improvement
      --week          Print this week: its new pages and improvements with why,
                      and what became of last week's. Changes nothing
      --skip <why>    With a piece: take it off and remember why ("not our
                      customer", "we don't offer this", "already covered",
                      "not now", or your own words). Its topic isn't
                      proposed again in other words; "not now" holds eight
                      weeks
      --swap          With a piece of this week: the next in line takes its
                      place
      --leave <page>  Never propose a change to this page of your site
      --allow <page>  Take that back
      --json          Print the plan as JSON
  research [piece...]
                  Gather research packs into content/<piece>/research.md.
      --next <n>      The next n scheduled pieces without one (default: 1)
      --all           Every open piece
  draft <piece>   Start content/<piece>/draft.md for a planned piece, with
                  its header filled in from the plan.
  edit <piece>    Run the automatic editor: every claim traced to the
                  fact base, the format's parts, opening, links, overlap,
                  structured data, clichés, length, voice. Keeps the
                  version and writes scorecard.json. Exit code 1 until it passes.
      --by-hand       The draft was changed by a person: keep the version as
                      theirs, then wait for review if it passes
      --from <file>   With --by-hand: take the whole draft from this file
      --answers <n,n> With --by-hand: the comments the change answers
      --offline       Don't check links online
      --json          Print the scorecard as JSON
  diff <piece>    Show what changed between versions of a piece.
      --from <n>      The earlier version (default: the one before --to)
      --to <n>        The later version (default: the latest)
  comment <piece> <text>
                  Add an owner's comment for the next revision.
      --done <n>      Tick comment n as answered instead (the text, if any,
                      says how)
  revise <piece>  Revise a draft through the API to answer the owner's open
                  comments (and what the editor still finds), within the
                  caps; ticks each comment with what changed. Uses
                  schedule: writer_model.
  refresh <piece> Change an existing page yourself: with --file, start
                  from its source; without, write the patch and check it
                  applies. (The daily run writes improvements on its own:
                  plan --improvements.)
      --file <path>   The page's source file in the site's repository
  publish <piece> Send an approved piece to the site as a draft, and
                  schedule its re-checks at 2, 4 and 8 weeks. Refuses until
                  it's approved, passes the editor, has nothing [to confirm]
                  or open, uses the business's own facts, and fits the
                  weekly limit. An improvement is sent as a change that
                  waits (the page stays live as it is): a pull request, a
                  WordPress autosave, a staged Webflow item, or a document
                  with steps when the site can't hold one.
      --to <target>   repo, wordpress, webflow or document
      --push          repo: push the branch and open a draft pull request
      --date <day>    When it's planned to go live (default: its plan date)
      --repo <folder> --content-dir <path> --base <branch>
                      repo: instead of answerkit.yaml's publish.repo
      --url <site>    wordpress: instead of publish.wordpress.url
      --collection <id>  webflow: instead of publish.webflow.collection_id
  published [piece]
                  Find which pieces sent as drafts are live: asks WordPress
                  or Webflow, or GitHub, GitLab or Bitbucket whether the pull
                  request was merged, then opens the page and checks it
                  shows the article. Each
                  one found is recorded as live. Free; the daily run does it.
      --url <address> Record a piece as live at this address yourself
      --date <day>    With --url: the day it went live (default: today)
  rechecks        Show each published piece's re-checks: before and after.
  check           Ask your buyer questions on each assistant and store the
                  answers, the brands they name and the pages they cite.
                  Without --yes it only shows what that would cost.
      --yes           Start (or finish) the check, within the caps in answerkit.yaml
      --new           Start a new check even if the last one is under ${REUSE_DAYS} days old
      --questions <n> Only the first n questions
      --answers <n>   Answers per question per assistant (default: answerkit.yaml)
      --assistants <keys>  Comma-separated assistant keys (default: answerkit.yaml)
      --concurrency <n>    Questions asked at once, 1 to 8 (default: 4)
      --live          Ask the apps' assistants and Google at once, for two to
                      three times the price. Without it their questions are
                      posted to DataForSEO's queue, usually answered within
                      a quarter of an hour; Ctrl-C while waiting leaves the
                      answers to be collected by the next check or run
      --json          Print the quote (or the result) as JSON
  report [check]  Write the report for a check (default: the latest) to
                  reports/ as Markdown and HTML. The HTML is a dashboard of
                  the days up to the check, every check in them pooled.
      --period <days> The days it covers, such as 7, 28 or 90 (default: 28)
      --assistant <key>  Only one assistant
      --intent <intent>  Only questions with this intent
      --topic <topic>    Only questions with this topic (questions.yaml)
      --tag <tag>        Only questions with this tag
      --country <code>   Only questions asked from this country, such as DE
      --language <code>  Only questions in this language, such as de
      --mode <mode>      Count another way of asking: app, search (the API
                         with web search) or memory. Default: the app's when
                         it was asked, else search; they're never added up
      --summary       Also write a one-page summary, for email
      --csv           Also write the measures, answers, brands, questions,
                      sources and searches as CSV
      --json          Print the report data as JSON
  gaps [check]    Read the pages the answers cite most (free; at most 50 new
                  ones a check, kept a month) and show where competitors are
                  named and you aren't, with the move for each.
      --pages <n>     At most n new pages, 0 to 50 (default: 50)
      --json          Print what was read and the gaps as JSON
  kind <address> [kind]
                  Say what kind a site or page is, or correct it (kept in
                  tracking.yaml). Sites: yours, competitor, reviews, forums,
                  news, reference, social, edu, company, other. Pages: home,
                  product, pricing, comparison, best-of, alternatives,
                  review, discussion, how-to, article, documentation.
      --clear         Take a correction back: the kit's own reading again
  competitors     Brands the answers recommend that you don't track, and
                  spellings that look like a tracked brand's.
      --add <name>    Add one to competitors.yaml
      --alias <spelling>  Add a proposed spelling to its brand's aliases
      --reject <name> Not a competitor ("A = B": not one brand); remembered
      --undo <name>   Take a --reject back ("A = B" for spellings)
      --json          Print the proposals as JSON
  statements [check]
                  Wrong statements proposed by rules: prices, numbers and
                  product names said about you that facts.md doesn't have,
                  or has differently. Nothing is wrong until confirmed.
      --add <n>       Confirm proposal n into the check's statements.yaml
      --reject <n>    Not wrong; remembered in tracking.yaml
      --undo <text>   Take a --reject back, given as the statement was said
      --json          Print the proposals as JSON
  questions       Questions worth adding (from the assistants' searches,
                  Search Console, your competitors and topics or intents
                  with too few questions) and worth pausing (eight weeks
                  that never name you, or always do), each with what it
                  rests on. Nothing changes without one of:
      --add <n>       Add proposal n to questions.yaml
      --text <text>   With --add: the question as worded (needed for a gap)
      --intent <i>    With --add: its intent (default: as proposed)
      --topic <t>     With --add: its topic (default: as proposed)
      --country <code>  With --add: asked from this country (two letters)
      --language <code>  With --add: the language it's worded in
      --reword <question>  Word a question differently, given by its words
                      or its id; the new words in --text. It keeps its
                      history, with the change marked
      --reject <n>    Not wanted; remembered in tracking.yaml
      --pause <n>     Pause question n of those proposed for pausing
      --keep <n>      Keep it asked; remembered in tracking.yaml
      --undo <text>   Take a --reject or --keep back, by the question's words
      --json          Print the proposals as JSON
  reparse [check...]
                  Read stored answers again with this kit's reading (tone,
                  the points made about each brand, and names checked
                  against common words and other companies): the reading
                  only, nothing asked again. Without --yes it only shows
                  what that would cost.
      --all           Every answer, not only those read by an older kit
      --yes           Spend, within the caps in answerkit.yaml
      --json          Print the quote (or the result) as JSON
  answers [check] Print a check's answers, for reading or review.
      --named         Only answers that name you
      --question <n>  Only question n (as numbered in questions.yaml)
      --assistant <key>  Only one assistant
      --json          Print them as JSON
  run             Do what's due today, for a scheduler to start once a day:
                  finish a cut-off check; on tracking days the weekly
                  check; on writing days plan, research, write due pieces
                  (through the API when no agent is present), revise from
                  comments, and send approved pieces as drafts. Within the
                  caps; every run logged in log.jsonl, with the alerts a
                  finished check raised (alerts: false turns them off).
      --json          Print what it did as JSON
  schedule        Show the daily run's schedule (answerkit.yaml), what
                  tracking costs a month at its pace and daily, and where
                  it's installed.
      --track <days>    Change the tracking days: daily, or days such as
                        monday,thursday; quotes the month first and changes
                        answerkit.yaml only with --yes
      --times <times>   Check at these times on each tracking day, such as
                        07:00,19:00: each is a check of its own, done once.
                        Quotes the month first, like --track; none goes back
                        to one check a day
      --install local   Add it to this computer's scheduler
      --install github  Write a GitHub Actions workflow in the site's repository
      --time <HH:MM>    When it starts (default 07:00 local; 06:00 UTC on GitHub)
      --yes             Do it; without --yes it only shows what it would do
      --remove          Take it off this computer's scheduler
  status          The last run and its alerts, what's waiting for you, and
                  this month's spending against the cap.
      --json          Print it as JSON
  keywords [term...]
                  Monthly Google searches, cost per click and difficulty for
                  search terms, from DataForSEO (your own account). Without
                  --yes it only quotes; without terms it shows what's stored.
      --serp          Also today's top ten results for each term
      --yes           Fetch it, within the caps in answerkit.yaml
      --json          Print it as JSON
  crawlers <log...>
                  Which search and AI crawlers fetched which pages, from your
                  server or CDN access logs (plain or .gz), each request
                  checked against the addresses the crawler's owner
                  publishes. Visitors are left out, except in its count of
                  who fetched llms.txt, llms-full.txt and the Markdown
                  copies. Writes crawlers/<date>.md.
      --offline       Don't fetch the published address lists
      --json          Print the report as JSON
  open            Open this workspace in your browser: visibility, content,
                  site health and results on screens you can work in, and
                  your providers' keys under Settings. It runs on this
                  computer and only this computer can reach it. The screens
                  are fetched the first time (about 15 MB); no other command
                  needs them. Ctrl-C stops it.
      --demo          The kit's example workspace instead, read-only, no keys
      --port <n>      The port to use (default: a free one from ${FIRST_PORT})
      --no-browser    Print the address instead of opening a browser
  connect         Move this workspace into a Growth Avenue hosted account:
                  everything but keys (never .env, key files or the cache).
                  Without --yes it only shows what would be sent.
      --code <code>   The connect code from your hosted account
      --with-sources  Also send sources/ (site copies and your evidence)
      --yes           Send it
  pack [file]     The workspace as one file, keys left out (and Word
                  documents, made again whenever wanted). Nothing leaves
                  this computer. --with-sources to include sources/.
  unpack <file> [folder]
                  A workspace back from a bundle, such as an export from a
                  hosted account. Every name and checksum is checked.
      --overwrite     Replace files that differ (default: refuse)
  images <piece>  Draw a piece's cover (in the site's colours, with its
                  title) and a chart for each table of numbers, with alt
                  text, into content/<piece>/images/. Free. They go with
                  the draft when it's published (PNG copies, made then).
  fixes           The fix-a-day queue from the latest audit, most urgent
                  first; a later audit marks fixes done.
      --next          Make today's fix: plain steps with the exact change, or
                      a draft pull request when the site's repository is set
                      up (titles, descriptions, structured data, redirects,
                      robots.txt, sitemap.xml)
      --make <id>     Make this fix now, as --next makes the next one
      --push          With --next or --make: push its branch and open the
                      pull request
      --done <id>     Mark one done by hand (the next audit confirms it, or
                      opens it again); --dismiss <id> to drop it; --open <id>
                      to bring one back. An id's first letters will do when
                      only one fix starts with them
      --json          Print the queue as JSON
  llms            The site's llms.txt, written from what the kit knows: the
                  profile, facts.md (what AI got wrong first) and every page
                  of the latest crawl, by what it's for, most visited first.
                  Checks the format, that every link answers and that every
                  number traces to its page or facts.md. Writes llms/. Free.
                  The daily run rebuilds it after each crawl and once a
                  published piece is live.
      --send          Send it to the site's repository (publish: repo:): a
                      draft pull request the kit keeps current, or a
                      commit with send: auto under llms: in answerkit.yaml;
                      on a Next.js or Astro site with Markdown posts, routes
                      that make it from the posts at every build (then only
                      answerkit/llms.json); not if the site makes its own.
                      On WordPress (publish: wordpress:), the kit's part to
                      the Answerkit llms.txt plugin, which makes the files
                      from the site's live content
      --push          With --send: push and open the pull request
      --offline       Don't check the links (nothing is sent)
      --answer-test   Put the buyer questions to a model given only the
                      llms.txt and score its answers; without --yes it
                      only quotes (a few cents)
      --model <m>     With --answer-test: the model (default gpt-5.6-luna)
      --yes           With --answer-test: run it, within the caps
      --json          Print it as JSON
  topics          Topics that keep the content plan supplied: Google's
                  suggestions for your seed terms, searches Search Console
                  shows you for, and the competitors AI recommends (all
                  free), picked by your writing model (pennies; rules
                  without a key). None repeat a piece already planned or a
                  page you have. A DataForSEO login, if you have one, adds
                  search volumes. Without --yes it shows what's stored and
                  quotes.
      --seeds <terms> Comma-separated seed terms (default: kept from before,
                      or proposed from your profile and facts)
      --count <n>     How many new topics (default: two weeks at your pace)
      --yes           Do it, within the caps in answerkit.yaml
      --json          Print it as JSON
  proof           What changed since the baseline: the first check against
                  the latest, each published page's re-checks, the audit
                  then and now, what it cost, and what didn't work. Writes
                  proof/<date>.md, the raw material for a case study.
      --json          Print it as JSON
  mcp             The assistant connector: serve this workspace to Claude or
                  another assistant over the Model Context Protocol (stdio).
  help            Show this help.

Options:
  --dir <folder>  The workspace to use (default: found from here)
  -v, --version   Print the version.

Keys go in the workspace's .env file. Type them in yourself; never paste
them into a chat.`;

const style = makeStyle(colourSupport(process.stdout, process.env));
const LABELS: Record<Status, string> = {
  ok: "ok      ",
  todo: "to do   ",
  optional: style.dim("optional"),
  warn: style.bold("warning "),
  problem: style.bold("problem "),
};

class UsageError extends Error {}

function parse(args: string[], options: NonNullable<ParseArgsConfig["options"]>) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

function printDoctor(report: DoctorReport) {
  console.log(`${style.bold(BRAND.credit)} · doctor ${VERSION}`);
  console.log(style.dim(`Node.js ${report.node} · ${report.platform}${report.online ? "" : " · offline"}`));
  console.log("");
  for (const finding of report.findings) {
    const title = finding.status === "optional" ? style.dim(finding.title) : finding.title;
    console.log(`  ${LABELS[finding.status]}  ${title}`);
    for (const detail of finding.details ?? []) console.log(`              - ${detail}`);
    if (finding.fix) console.log(`              Fix: ${finding.fix}`);
  }
  const { ok, todo, optional, warn, problem } = report.counts;
  const parts = [`${ok} ok`, `${todo} to do`, `${warn} ${warn === 1 ? "warning" : "warnings"}`, `${problem} ${problem === 1 ? "problem" : "problems"}`];
  if (optional) parts.splice(2, 0, `${optional} optional`);
  console.log("");
  console.log(parts.join(" · "));
  if (!report.ok) console.log(style.bold("Fix the problems above, then run `npx answerkit doctor` again."));
  else if (todo) console.log(`${style.highlight("Nothing is broken.")} The "to do" items are what's left to set up.`);
  else console.log(style.highlight("All set."));
}

async function doctor(args: string[]) {
  const { values, positionals } = parse(args, {
    dir: { type: "string" },
    offline: { type: "boolean" },
    json: { type: "boolean" },
  });
  if (positionals.length) throw new UsageError(`doctor takes no folder argument; use --dir ${positionals[0]}`);
  const report = await runDoctor({ dir: values.dir as string | undefined, online: !values.offline });
  if (values.json) console.log(JSON.stringify({ version: VERSION, ...report }, null, 2));
  else {
    printDoctor(report);
    // One line, only when the assistant keys are what's missing.
    const keysMissing = report.findings.some((finding) => (finding.id === "assistants" || finding.id.startsWith("key:")) && finding.status === "todo");
    const offer = keysMissing && report.workspace ? offerLine("doctor-keys", loadWorkspace(report.workspace).settings) : null;
    if (offer) console.log(style.dim(offerText(offer)));
  }
  return report.ok ? 0 : 1;
}

function init(args: string[]) {
  const { values, positionals } = parse(args, { site: { type: "string" } });
  if (positionals.length > 1) throw new UsageError("init takes one folder at most.");
  const folder = positionals[0] ?? WORKSPACE_DIR;
  const result = initWorkspace(folder, { site: values.site as string | undefined });
  const shown = path.relative(process.cwd(), result.dir) || ".";
  const envPath = path.join(shown, ".env");

  if (!result.kept.length) console.log(style.highlight(`Created a workspace in ${shown}`));
  else if (result.created.length) console.log(`Added missing files to the workspace in ${shown}`);
  else console.log(`The workspace in ${shown} already has every file; nothing changed.`);
  if (result.created.length) console.log(`  created: ${result.created.join(", ")}`);
  if (result.kept.length) console.log(`  kept as they were: ${result.kept.join(", ")}`);
  console.log("");
  console.log("Next:");
  console.log(`  1. Copy ${path.join(shown, ".env.example")} to ${envPath} and type your API keys into it.`);
  console.log("     Do this yourself: never paste keys into a chat with your agent.");
  console.log(`  2. Fill in profile.yaml, questions.yaml and competitors.yaml in ${shown}.`);
  console.log(`  3. Check everything: npx answerkit doctor${positionals[0] ? ` --dir ${positionals[0]}` : ""}`);
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case undefined:
      case "help":
      case "-h":
      case "--help":
        console.log(HELP);
        return 0;
      case "-v":
      case "--version":
      case "version":
        console.log(VERSION);
        return 0;
      case "init":
        return init(rest);
      case "doctor":
        return await doctor(rest);
      case "learn": {
        const { values, positionals } = parse(rest, {
          dir: { type: "string" },
          site: { type: "string" },
          pages: { type: "string" },
          json: { type: "boolean" },
        });
        if (positionals.length) throw new UsageError(`learn takes no other arguments; use --site ${positionals[0]}`);
        return await learn(values as { dir?: string; site?: string; pages?: string; json?: boolean }, style);
      }
      case "brief": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, read: { type: "boolean" }, yes: { type: "boolean" }, confirm: { type: "string" }, take: { type: "string" }, drop: { type: "string" }, json: { type: "boolean" } });
        if (positionals.length) throw new UsageError("brief takes no other arguments.");
        return await brief(values as Parameters<typeof brief>[0], style);
      }
      case "voice": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, lang: { type: "string" }, json: { type: "boolean" } });
        return await voice(positionals, values as { dir?: string; lang?: string; json?: boolean }, style);
      }
      case "facts": {
        const { values, positionals } = parse(rest, {
          dir: { type: "string" },
          add: { type: "string" },
          section: { type: "string" },
          change: { type: "string" },
          text: { type: "string" },
          source: { type: "string" },
          unknown: { type: "boolean" },
          "to-confirm": { type: "boolean" },
          remove: { type: "string" },
          json: { type: "boolean" },
        });
        if (positionals.length) throw new UsageError('facts takes no arguments: put a fact in quotes, as --add "Prices start at $49 a month."');
        return await facts(values as FactsOptions, style);
      }
      case "evidence": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, label: { type: "string" } });
        if (positionals.length > 1) throw new UsageError("evidence takes one file, address or - at a time.");
        return await evidence(positionals[0], values as { dir?: string; label?: string }, style);
      }
      case "export": {
        const { values, positionals } = parse(rest, { dir: { type: "string" } });
        if (positionals.length) throw new UsageError("export takes no arguments.");
        return exportCommand(values as { dir?: string }, style);
      }
      case "audit": {
        const { values, positionals } = parse(rest, {
          dir: { type: "string" },
          site: { type: "string" },
          pages: { type: "string" },
          json: { type: "boolean" },
        });
        if (positionals.length) throw new UsageError(`audit takes no other arguments; use --site ${positionals[0]}`);
        return await audit(values as { dir?: string; site?: string; pages?: string; json?: boolean }, style);
      }
      case "plan": {
        const { values, positionals } = parse(rest, {
          dir: { type: "string" },
          status: { type: "string" },
          date: { type: "string" },
          json: { type: "boolean" },
          next: { type: "boolean" },
          add: { type: "string" },
          pace: { type: "string" },
          days: { type: "string" },
          improvements: { type: "string" },
          "put-back": { type: "boolean" },
          week: { type: "boolean" },
          skip: { type: "string" },
          swap: { type: "boolean" },
          leave: { type: "string" },
          allow: { type: "string" },
        });
        if (positionals.length > 1) throw new UsageError(values.skip !== undefined ? 'Put the reason in quotes: plan <piece> --skip "not our customer"' : values.add !== undefined ? 'Put the topic in quotes: plan --add "how to price a used bike"' : "plan takes one piece at a time.");
        return await plan(positionals[0], values as PlanOptions, style);
      }
      case "research": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, next: { type: "string" }, all: { type: "boolean" } });
        return await research(positionals, values as { dir?: string; next?: string; all?: boolean }, style);
      }
      case "draft": {
        const { values, positionals } = parse(rest, { dir: { type: "string" } });
        if (positionals.length > 1) throw new UsageError("draft takes one piece.");
        return draft(positionals[0], values as { dir?: string }, style);
      }
      case "edit": {
        const { values, positionals } = parse(rest, {
          dir: { type: "string" },
          offline: { type: "boolean" },
          json: { type: "boolean" },
          "by-hand": { type: "boolean" },
          from: { type: "string" },
          answers: { type: "string" },
        });
        if (positionals.length > 1) throw new UsageError("edit takes one piece.");
        const { "by-hand": byHand, ...others } = values as EditOptions & { "by-hand"?: boolean };
        return await edit(positionals[0], { ...others, byHand }, style);
      }
      case "diff": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, from: { type: "string" }, to: { type: "string" } });
        if (positionals.length > 1) throw new UsageError("diff takes one piece.");
        return diff(positionals[0], values as { dir?: string; from?: string; to?: string });
      }
      case "comment": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, done: { type: "string" } });
        return comment(positionals[0], positionals.slice(1), values as { dir?: string; done?: string }, style);
      }
      case "revise": {
        const { values, positionals } = parse(rest, { dir: { type: "string" } });
        if (positionals.length > 1) throw new UsageError("revise takes one piece.");
        return await revise(positionals[0], values as { dir?: string }, style);
      }
      case "refresh": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, file: { type: "string" } });
        if (positionals.length > 1) throw new UsageError("refresh takes one piece.");
        return refresh(positionals[0], values as { dir?: string; file?: string }, style);
      }
      case "publish": {
        const { values, positionals } = parse(rest, {
          dir: { type: "string" },
          to: { type: "string" },
          push: { type: "boolean" },
          date: { type: "string" },
          repo: { type: "string" },
          "content-dir": { type: "string" },
          base: { type: "string" },
          url: { type: "string" },
          collection: { type: "string" },
        });
        if (positionals.length > 1) throw new UsageError("publish takes one piece.");
        return await publish(positionals[0], values as PublishCliOptions, style);
      }
      case "published": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, url: { type: "string" }, date: { type: "string" } });
        if (positionals.length > 1) throw new UsageError("published takes one piece.");
        return await published(positionals[0], values as { dir?: string; url?: string; date?: string }, style);
      }
      case "rechecks": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, json: { type: "boolean" } });
        if (positionals.length) throw new UsageError("rechecks takes no arguments.");
        return await rechecks(values as { dir?: string; json?: boolean }, style);
      }
      case "check": {
        const { values, positionals } = parse(rest, {
          dir: { type: "string" },
          yes: { type: "boolean" },
          new: { type: "boolean" },
          questions: { type: "string" },
          answers: { type: "string" },
          assistants: { type: "string" },
          concurrency: { type: "string" },
          live: { type: "boolean" },
          json: { type: "boolean" },
        });
        if (positionals.length) throw new UsageError("check takes no other arguments.");
        return await check(values as CheckOptions, style);
      }
      case "report": {
        const { values, positionals } = parse(rest, {
          dir: { type: "string" },
          period: { type: "string" },
          assistant: { type: "string" },
          intent: { type: "string" },
          topic: { type: "string" },
          tag: { type: "string" },
          country: { type: "string" },
          language: { type: "string" },
          mode: { type: "string" },
          summary: { type: "boolean" },
          csv: { type: "boolean" },
          json: { type: "boolean" },
        });
        if (positionals.length > 1) throw new UsageError("report takes one check at most.");
        return await report(positionals[0], values as ReportCommandOptions, style);
      }
      case "gaps": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, pages: { type: "string" }, json: { type: "boolean" } });
        if (positionals.length > 1) throw new UsageError("gaps takes one check at most.");
        return await gaps(positionals[0], values as GapsOptions, style);
      }
      case "kind": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, clear: { type: "boolean" } });
        if (positionals.length > 2) throw new UsageError("kind takes an address and a kind.");
        return await kind(positionals[0], positionals[1], values as { dir?: string; clear?: boolean });
      }
      case "competitors": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, add: { type: "string" }, alias: { type: "string" }, reject: { type: "string" }, undo: { type: "string" }, json: { type: "boolean" } });
        if (positionals.length) throw new UsageError("competitors takes no arguments; use --add, --alias, --reject or --undo.");
        return await competitors(values as CompetitorsOptions, style);
      }
      case "statements": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, add: { type: "string" }, reject: { type: "string" }, undo: { type: "string" }, json: { type: "boolean" } });
        if (positionals.length > 1) throw new UsageError("statements takes one check at most.");
        return await statements(positionals[0], values as StatementsOptions, style);
      }
      case "questions": {
        const { values, positionals } = parse(rest, {
          dir: { type: "string" },
          add: { type: "string" },
          text: { type: "string" },
          intent: { type: "string" },
          topic: { type: "string" },
          country: { type: "string" },
          language: { type: "string" },
          reword: { type: "string" },
          reject: { type: "string" },
          pause: { type: "string" },
          keep: { type: "string" },
          undo: { type: "string" },
          json: { type: "boolean" },
        });
        if (positionals.length) throw new UsageError("questions takes no arguments; use --add, --reject, --pause or --keep with a number, or --reword or --undo with a question's words.");
        return await questions(values as QuestionsOptions, style);
      }
      case "reparse": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, all: { type: "boolean" }, yes: { type: "boolean" }, json: { type: "boolean" } });
        return await reparseCommand(positionals, values as ReparseOptions, style);
      }
      case "answers": {
        const { values, positionals } = parse(rest, {
          dir: { type: "string" },
          named: { type: "boolean" },
          question: { type: "string" },
          assistant: { type: "string" },
          json: { type: "boolean" },
        });
        if (positionals.length > 1) throw new UsageError("answers takes one check at most.");
        return await answers(positionals[0], values as { dir?: string; named?: boolean; question?: string; assistant?: string; json?: boolean });
      }
      case "run": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, json: { type: "boolean" } });
        if (positionals.length) throw new UsageError("run takes no arguments.");
        return await run(values as { dir?: string; json?: boolean }, style);
      }
      case "schedule": {
        const { values, positionals } = parse(rest, {
          dir: { type: "string" },
          install: { type: "string" },
          remove: { type: "boolean" },
          time: { type: "string" },
          track: { type: "string" },
          times: { type: "string" },
          yes: { type: "boolean" },
          json: { type: "boolean" },
        });
        if (positionals.length) throw new UsageError("schedule takes no other arguments.");
        return await schedule(values as ScheduleOptions, VERSION, style);
      }
      case "status": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, json: { type: "boolean" } });
        if (positionals.length) throw new UsageError("status takes no arguments.");
        return await status(values as { dir?: string; json?: boolean }, style);
      }
      case "keywords": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, serp: { type: "boolean" }, yes: { type: "boolean" }, json: { type: "boolean" } });
        return await keywords(positionals, values as { dir?: string; serp?: boolean; yes?: boolean; json?: boolean }, style);
      }
      case "crawlers": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, offline: { type: "boolean" }, json: { type: "boolean" } });
        return await crawlers(positionals, values as { dir?: string; offline?: boolean; json?: boolean }, style);
      }
      case "open": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, demo: { type: "boolean" }, port: { type: "string" }, "no-browser": { type: "boolean" } });
        if (positionals.length) throw new UsageError(`open takes no folder argument; use --dir ${positionals[0]}`);
        const { "no-browser": noBrowser, ...others } = values as OpenOptions & { "no-browser"?: boolean };
        return await open({ ...others, noBrowser }, VERSION, style);
      }
      case "pack": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, "with-sources": { type: "boolean" } });
        if (positionals.length > 1) throw new UsageError("pack takes one file name at most.");
        return pack(positionals[0], { dir: values.dir as string | undefined, withSources: Boolean(values["with-sources"]) }, VERSION, style);
      }
      case "unpack": {
        const { values, positionals } = parse(rest, { overwrite: { type: "boolean" } });
        if (positionals.length > 2) throw new UsageError("unpack takes a bundle and a folder.");
        return unpack(positionals[0], positionals[1], values as { overwrite?: boolean }, style);
      }
      case "connect": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, code: { type: "string" }, "with-sources": { type: "boolean" }, yes: { type: "boolean" } });
        if (positionals.length) throw new UsageError("connect takes no other arguments; give the code with --code <code>.");
        return await connect({ dir: values.dir as string | undefined, code: values.code as string | undefined, withSources: Boolean(values["with-sources"]), yes: Boolean(values.yes) }, VERSION, style);
      }
      case "images": {
        const { values, positionals } = parse(rest, { dir: { type: "string" } });
        if (positionals.length > 1) throw new UsageError("images takes one piece.");
        return await images(positionals[0], values as { dir?: string }, style);
      }
      case "fixes": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, next: { type: "boolean" }, make: { type: "string" }, push: { type: "boolean" }, done: { type: "string" }, dismiss: { type: "string" }, open: { type: "string" }, json: { type: "boolean" } });
        if (positionals.length) throw new UsageError("fixes takes no other arguments.");
        if ([values.next, values.make, values.done, values.dismiss, values.open].filter((value) => value !== undefined && value !== false).length > 1) throw new UsageError("fixes takes one of --next, --make, --done, --dismiss or --open at a time.");
        return await fixes(values as { dir?: string; next?: boolean; make?: string; push?: boolean; done?: string; dismiss?: string; open?: string; json?: boolean }, style);
      }
      case "llms": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, offline: { type: "boolean" }, send: { type: "boolean" }, push: { type: "boolean" }, "answer-test": { type: "boolean" }, model: { type: "string" }, yes: { type: "boolean" }, json: { type: "boolean" } });
        if (positionals.length) throw new UsageError("llms takes no arguments.");
        if (values.push && !values.send) throw new UsageError("--push goes with --send.");
        if (values["answer-test"]) {
          if (values.send || values.offline) throw new UsageError("--answer-test tests the llms.txt already written: run it on its own.");
          return await llmsAnswerTest(values as { dir?: string; yes?: boolean; model?: string; json?: boolean }, style);
        }
        if (values.yes || values.model) throw new UsageError("--yes and --model go with --answer-test.");
        return await llms(values as { dir?: string; offline?: boolean; send?: boolean; push?: boolean; json?: boolean }, style);
      }
      case "topics": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, seeds: { type: "string" }, count: { type: "string" }, yes: { type: "boolean" }, json: { type: "boolean" } });
        if (positionals.length) throw new UsageError('topics takes no other arguments; give seed terms with --seeds "term, term".');
        return await topics(values as { dir?: string; seeds?: string; count?: string; yes?: boolean; json?: boolean }, style);
      }
      case "proof": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, json: { type: "boolean" } });
        if (positionals.length) throw new UsageError("proof takes no arguments.");
        return await proof(values as { dir?: string; json?: boolean }, style);
      }
      case "mcp": {
        const { values, positionals } = parse(rest, { dir: { type: "string" } });
        if (positionals.length) throw new UsageError("mcp takes no arguments.");
        return await mcp(values as { dir?: string }, VERSION);
      }
      case "kit": {
        const { values, positionals } = parse(rest, { dir: { type: "string" }, claude: { type: "boolean" } });
        if (positionals.length) throw new UsageError("kit takes no arguments.");
        return kit(values as { dir?: string; claude?: boolean }, style);
      }
      default:
        throw new UsageError(`Unknown command "${command}".`);
    }
  } catch (error) {
    if (error instanceof UsageError || error instanceof InitError) {
      console.error(error.message);
      if (error instanceof UsageError) console.error("Run `npx answerkit help` for the commands.");
      return 2;
    }
    if (error instanceof CliError) {
      console.error(error.message);
      return error.code;
    }
    throw error;
  }
}
