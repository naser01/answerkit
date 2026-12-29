<picture>
  <source media="(prefers-color-scheme: dark)" srcset="packages/core/assets/wordmark-light.png">
  <img src="packages/core/assets/wordmark-dark.png" alt="Growth Avenue" width="240">
</picture>

# Answerkit

**Answerkit by Growth Avenue** is an open-source GEO and SEO platform. It
measures how visible your business is in AI answers and on Google, acts on
it (fixes what blocks you, writes the pages most worth publishing), and
tracks what each action did.

Use it whichever way suits you, on the same files:

- **With your coding agent** (Claude Code, Codex, Cursor, Gemini): the
  `answerkit` command does the exact work (files, API calls, counting,
  checks), and the kit's skills tell the agent how to do the rest.
- **In your browser, on your computer:** `npx answerkit open`.
- **On a server of your own,** for a team or your clients:
  [how to run one](docs/self-hosting.md).

You bring your own API keys, and nothing is published without your OK.

![Visibility: how often AI assistants name a brand, its share of voice, its position and who is named instead](docs/images/visibility.webp)

| | |
|---|---|
| ![Competitors: every tracked brand side by side](docs/images/competitors.webp) | ![A draft waiting for review, with why it was written and a box to ask for changes](docs/images/review.webp) |
| **Who AI names instead of you,** and how often | **Drafts to approve, edit or send back,** each with its reason |
| ![Home: what needs you, and the figures that matter](docs/images/home.webp) | ![Site health: which AI crawlers can read the site](docs/images/site-health.webp) |
| **What needs you today** | **Whether AI crawlers can read your site** |

The pictures show the [example workspace](examples/plausible/README.md), made from
Plausible Analytics' public website. `npx answerkit open --demo` opens it on
your computer.

> **Status: early.** This release sets a business up (it creates the
> workspace, learns from the website and the owner, and drafts the brand
> files), audits its website for search engines and AI crawlers, and
> tracks it: a weekly check of what ChatGPT, Perplexity, Gemini, Claude and
> Grok say, within spending caps you set. Then it plans what to publish,
> with a research pack per piece, and writes it: every draft checked against
> your fact base before you read it; then sends approved pieces to your site
> as drafts and re-checks them after they go live. It can run all of that
> on a schedule by itself, leaving you only the approvals. Optional
> add-ons bring in keyword data, AI visits, Bing, an AI crawler report and
> a connector for chat assistants.

## Start with one prompt

Open your coding agent in your website's repository (or an empty folder)
and paste, with your own address:

```text
Set up Answerkit for my business, https://example.com: read
https://raw.githubusercontent.com/naser01/answerkit/main/setup.md and follow it.
```

The agent checks Node.js and creates the workspace. It drafts your brand
files from your site, asks you only what it couldn't find, and gives you
a free site audit. Once you've added your keys, it quotes and runs your
first AI visibility report. See [docs/getting-started.md](docs/getting-started.md)
for Windows and macOS, and [examples/plausible](examples/plausible/README.md)
for a finished workspace.

## Quick start

You need [Node.js](https://nodejs.org) 22 or newer.

In your website's repository (or any folder of its own):

```sh
npx answerkit init --site https://example.com
```

Then copy `answerkit/.env.example` to `answerkit/.env` and type your keys
into it (or into Settings → Providers on the screens `npx answerkit open`
shows): an OpenAI key (for ChatGPT), an OpenRouter key (for Perplexity,
Gemini, Claude and Grok), or both. Type them in yourself; don't paste keys
into a chat with your agent. The workspace's `.gitignore` keeps `.env` out
of git.

That's all the kit needs. Google is covered by Gemini answering from
Google Search (through OpenRouter), and new topics for the plan come from
Google's search suggestions and Search Console, free. Paid data accounts
such as DataForSEO are optional extras; [docs/costs.md](docs/costs.md)
lists them and what each adds.

Check the setup:

```sh
npx answerkit doctor
```

Doctor says what's working, what's left to set up and what to fix, in
plain words. It never prints your keys and never spends anything: it checks
keys with free calls (`--offline` skips them). It exits with code 1 only
when something must be fixed, and `--json` gives the same result to your
agent.

### Open it in your browser

```sh
npx answerkit open           # this workspace, on this computer
npx answerkit open --demo    # the example workspace, read-only, no keys
```

The same files on screens you can work in: how often AI names you and
where it reads, the plan and its drafts to review and approve, the site's
health and what changed. Under Settings → Providers you can type your keys
in and test them; they go into the workspace's `.env` and are never shown
again. It listens on this computer alone, signs you in by itself, and stops
with Ctrl-C.

The screens are a program of their own ([`apps/web`](apps/web)), fetched
from this version's release the first time (about 15 MB, its checksum
checked) and kept in `~/.answerkit`. No other command needs them.

### Audit your site

```sh
npx answerkit audit                                  # the site in profile.yaml
npx answerkit audit --site http://localhost:3000     # a copy running on your computer
```

Free, no keys needed. It crawls the site (500 pages by default, up to
5,000, at a pace a small server won't notice) and keeps the crawl in
`crawl/`, so the next audit asks only for what changed and opens with what
did (pages now hidden from search engines, broken, gone or new). It checks:

- **Can they read you?** robots.txt rules for Googlebot, Bingbot and the AI
  crawlers (search, on-request and training, reported separately), and a
  live fetch of the home page as each one, which catches a firewall or CDN
  that turns crawlers away. Scripts and stylesheets Google needs that
  robots.txt blocks, and what robots.txt says about AI use (Content-Signal).
- **Is the content in the page?** Pages whose text only appears after
  JavaScript runs, which most AI crawlers never see. With Chrome, Edge or
  Chromium on the computer, up to five such pages (and key pages with few
  words) are also read as a browser draws them, so the report says "AI
  crawlers get 40 words of this page; a person gets 1,200". Nothing is
  installed for it; `ANSWERKIT_BROWSER=none` turns it off.
- **Basics per page:** status, server errors, "not found" pages that
  answer 200 (and whether a made-up address does), slow and heavy pages,
  redirects, canonical address, noindex, title, description (missing,
  shared or too long), main heading (missing or several), images without
  alt text, share picture, language and hreflang, broken links inside the
  site and a sample of those going out, key pages more than three clicks
  deep, orphan and thin pages, sitemap coverage, missing prices.
- **Content:** near-copies of the same page, articles with no date, an
  old one or no author, two pages competing for the same search (with
  Search Console).
- **Ready for AI answers:** pages that open with a preamble instead of the
  answer, articles with no question-shaped headings or no sources,
  comparisons with no table, pages that name a key page's subject without
  linking to it, and a pricing page whose prices aren't those in
  `facts.md`.
- **Structured data:** valid JSON-LD, the properties each type needs, and
  whether prices, FAQ questions, names and headlines match the page; the
  business named on the home page with its official profiles, articles
  with an author and date, breadcrumbs, and FAQ markup where a page
  answers questions under question headings.
- **Google's view** (optional, with Search Console): every page's visits and
  showings in the last 28 days against the 28 before, pages not indexed,
  pages losing clicks, searches that show you but aren't clicked.
- **Speed for real visitors** (optional, free, with `CRUX_API_KEY`): what
  Chrome users saw over the last 28 days for the site and its top pages,
  rated as Google's Core Web Vitals rate them.

It writes one fix list in order of what is at stake, and a readiness view
of every page, to `answerkit/audit/<date>.md` (every detail in `.json`).
The list opens with what to fix first: each item says what is at stake in
numbers (the visits from Google, the times it was shown, the times AI
answers cited the pages), how bad the fault is, who can fix it, the exact
change and how to confirm it worked. A fault in a template is one item,
not one per page. With no search data the order follows the site's shape
(key pages, depth, links), and the report says so. The score is a readiness assessment, not a ranking
prediction. The answerkit-audit skill adds the judgement (do key pages
answer the buyer questions? do they agree with the fact base?) and can
open the mechanical fixes as a pull request. `npx answerkit fixes --next`
makes one a day: with the site's repository set up, titles,
descriptions, structured data, redirects, robots.txt and sitemap.xml go
as draft pull requests; elsewhere, steps with the exact text.

### Your first check

```sh
npx answerkit check          # shows what it would cost; spends nothing
npx answerkit check --yes    # asks, within the caps in answerkit.yaml
```

Each buyer question is asked several times on each assistant. Every answer
is stored in full under `answerkit/checks/<date>/`, with the brands it
names (in order, and whether it recommends them) and the pages it cites.
The report (`answerkit/reports/<date>.md` and a self-contained `.html`)
shows how often you are named, by assistant and by question, who is
recommended instead, which sites the answers rely on, what moved since the
last check (with sample sizes), and, once your agent has reviewed the
answers, what they get wrong about you.

**Cost control.** You see a quote before anything is spent. A check never
starts a call that could take spending past the per-check or monthly cap,
counting each call at the most it could cost until its real cost is known.
If a check is cut off (the cap, Ctrl-C, a crash), `check --yes` picks it up
again without asking anything twice, and within seven days it adds to the
last check instead of starting over.

### Plan what to publish

```sh
npx answerkit plan                 # the ranked, dated queue: answerkit/plan.md
npx answerkit research --next 2    # research packs for the next two pieces
```

The plan comes from evidence: questions where AI doesn't name you, sites
AI relies on that don't mention you, Google searches just off the first
page and pages losing clicks (with Search Console), and facts that changed
while a page of yours still states the old one. Buying questions come
first. Each piece says what it should win, why, and in which format
(comparison, alternatives, pricing explainer, "best for" guide, how-to,
fact update, placement brief), and is dated at the pace you set in
`answerkit.yaml` (two a week by default). Refreshing the plan keeps
your decisions: pieces you started, dated or dismissed stay as you left
them.

A research pack (`content/<piece>/research.md`) holds what AI answered
and who it named, the pages it cited (read and outlined), your own pages
on the topic and the pages to link to (from the audit's crawl and the pages
`learn` read), the facts that apply and the evidence that touches it. The
answerkit-plan skill finishes it with summaries and an outline.

### Write, check and revise

```sh
npx answerkit draft <piece>               # content/<piece>/draft.md, header filled in
npx answerkit edit <piece>                # the automatic editor: a scorecard, a kept version
npx answerkit comment <piece> "Shorter opening, please"
npx answerkit diff <piece>                # what changed since the last version
npx answerkit refresh <piece> --file src/content/pricing.md   # change a live page as a patch
```

Your agent writes each piece from its research pack, the fact base and
your voice, in the piece's format (comparison, alternatives, "best for",
pricing explainer, how-to, checklist, worked example, FAQ hub, glossary,
landing page; add your own in `answerkit/formats/`). The automatic editor
then checks, before you see it:

- **every claim about you** (prices, numbers, years, customers, quotes,
  "leading", "the only") traces to `facts.md`, nothing breaks a "never
  claim" rule, and anything unverified is marked `[to confirm]`;
- others' numbers have a source linked; links work;
- the opening answers the question; the format's parts are there (a
  table, steps, an FAQ); the title, description, address, image alt text
  and structured data are right;
- it doesn't repeat one of your pages or drafts; no filler or AI clichés;
  length fits; it sounds like your pages; a translation is marked for a
  person to review.

A draft passes when nothing fails. Your comments are answered with
revisions, every version is kept, and the changes are shown. A change to
a live page becomes a patch checked with `git apply --check`.

### Publish

```sh
npx answerkit plan <piece> --status approved       # only on the owner's word
npx answerkit publish <piece> --to repo --push     # a branch and a draft pull request
npx answerkit publish <piece> --to wordpress       # a draft post
npx answerkit publish <piece> --to webflow         # a draft CMS item
npx answerkit publish <piece> --to document        # a Word document
npx answerkit published                            # which sent pieces are live now
npx answerkit published <piece> --url https://example.com/guides/...
npx answerkit rechecks                             # before, and at 2, 4 and 8 weeks
```

Nothing goes live from Answerkit: every target gets a draft for you to
review and make live. A piece is sent only when you've approved it, it
passes the editor, nothing is left `[to confirm]` or open, it uses your
own facts, and it fits the weekly limit. A repository branch is made in a
temporary worktree, so your checkout is never touched. When a page goes
live, the daily run finds it (WordPress or Webflow says it's published,
or GitHub that the pull request was merged, and the page shows the
article); a page it can't find you give with `--url`. It's registered
against its questions (and IndexNow is told, if you turn it on), and the
weekly check re-asks them at two, four and eight weeks, so the report
shows before and after. Setup for each target:
[skills/answerkit-publish/references/targets.md](skills/answerkit-publish/references/targets.md).

### Run unattended

```sh
npx answerkit run                             # do what's due today
npx answerkit schedule --install local        # shows the daily run it would add; --yes adds it
npx answerkit schedule --install github       # or a GitHub Actions workflow in the site's repository
npx answerkit status                          # the last run, this month's spending, what's waiting for you
```

Once a day the run does what's due: on tracking days (Monday by default)
the weekly check; on writing days (Monday and Thursday) it refreshes the
plan, gathers research, writes the pieces due (through the API when no
agent is present, then through the editor), revises drafts from your
comments, and sends pieces you've approved to your site as drafts. It
stays within your caps and logs what it did and spent. Approving drafts is
the one step left to you. The days, the writing model and the targets are
under `schedule:` in `answerkit.yaml`; see
[skills/answerkit-unattended/references/schedules.md](skills/answerkit-unattended/references/schedules.md).

### Add-ons

All optional; with none set up, everything above works the same.

```sh
npx answerkit keywords "client intake software" --serp   # quote; --yes fetches (needs a DataForSEO account)
npx answerkit crawlers /var/log/nginx/access.log*         # which AI crawlers fetched what, verified
npx answerkit mcp                                         # the workspace for Claude Desktop or another MCP client
```

- **Keyword data:** for those with a DataForSEO account, monthly
  searches, cost per click, difficulty and today's top results, shown in
  the research packs and added to new topics. Paid, quoted first, within
  your caps.
- **AI visits:** with `analytics:` in answerkit.yaml, each check's report
  shows the visits ChatGPT, Perplexity, Gemini, Copilot and Claude sent to
  each page (Google Analytics 4).
- **Bing:** with `bing:`, each report shows Bing clicks, searches and pages
  (Bing Webmaster Tools).
- **AI crawler report:** from your server or CDN logs, which search and AI
  crawlers fetched which pages and what they got. Each request is checked
  against the addresses the crawler's owner publishes. Visitors are left out.
- **Assistant connector:** an MCP server, so Claude or another assistant
  can read the workspace and run jobs. It asks before spending.

Setup for each: [skills/answerkit-addons/references/setup.md](skills/answerkit-addons/references/setup.md).

### With your coding agent

Point the agent at this repository's [`kit.md`](kit.md). The kit follows
[Kit Standard v1](https://docs.o11.ai/kit-standard/) in full: `kit.md`,
Agent Skills under [`skills/`](skills/), and artwork for catalogues under
[`visuals/`](visuals/). `node scripts/kit-check.mjs` checks it against the
standard.

## The workspace

`init` creates a folder of plain files you can read and edit:

```text
answerkit/
├── answerkit.yaml     settings: assistants, answers per question, spending caps
├── profile.yaml       who you are
├── facts.md           verified facts, each with its source
├── voice.md           how your pages sound
├── questions.yaml     questions buyers ask AI assistants
├── competitors.yaml   who buyers compare you with
├── log.jsonl          what each run did
├── sources/           pages read from the site, and evidence (git-ignored)
├── exports/           the fact base as Markdown and JSON
├── checks/            every check: answers, brands named, pages cited, cost
├── reports/           a report per check, Markdown and HTML
├── audit/             site audits: fix list and readiness view
├── plan.json, plan.md the content plan: queue and calendar
├── content/           per piece: research pack, draft, scorecard, versions, comments
├── cache/             locks, and the scheduled run's output (git-ignored)
├── keywords/          keyword data, if you use it
├── crawlers/          AI crawler reports, if you make them
├── proof/             what changed since the baseline, for a case study
├── fixes/             the fix-a-day queue and each day's fix
├── .env.example       the keys Answerkit can use
└── .gitignore         keeps .env out of git
```

The formats are described in
[skills/answerkit-setup/references/workspace-files.md](skills/answerkit-setup/references/workspace-files.md).

## Commands

| Command | What it does |
|---|---|
| `npx answerkit init [folder] [--site <url>]` | Creates a workspace (default `./answerkit`); adds missing files to an existing one and never overwrites |
| `npx answerkit doctor [--offline] [--json]` | Checks Node.js, the workspace files, the keys and git, and says what to fix |
| `npx answerkit learn [--site <url>] [--pages <n>]` | Reads the website's key pages (home, about, pricing, services, comparisons ...) into `sources/site/`; after an audit, chosen from the pages its crawl found |
| `npx answerkit voice <page...>` | Measures how three to five pages are written: sentence length, reading level, "you" and "we", favourite words |
| `npx answerkit evidence <file\|url\|-> [--label <text>]` | Keeps call notes, a sales email or a thread in `sources/evidence/` |
| `npx answerkit export` | Writes the fact base as Markdown and JSON to `exports/` |
| `npx answerkit audit [--site <url>] [--pages <n>] [--json]` | Audits the website for search engines and AI crawlers and writes a fix list to `audit/` (free) |
| `npx answerkit llms [--send [--push]] [--offline] [--answer-test [--yes]]` | Writes the site's llms.txt, llms-full.txt and robots.txt lines to `llms/` from the crawl and the fact base, every link checked and every number traced (free); `--send` puts them in the site's repository as a draft pull request the kit keeps current (on a Next.js or Astro site with Markdown posts, routes that make the file from the posts at every build; on WordPress, the kit's part to the Answerkit llms.txt plugin, which makes the files from the site's live content); `--answer-test` scores what a model says from the file alone (cents, quoted first) |
| `npx answerkit plan [piece] [--status <s>] [--date <day>]` | Makes or refreshes the content plan; with a piece, records its status or fixes its date |
| `npx answerkit research [piece...] [--next <n>] [--all]` | Gathers research packs into `content/<piece>/research.md` |
| `npx answerkit draft <piece>` | Starts a draft for a planned piece |
| `npx answerkit edit <piece> [--offline] [--json]` | Runs the automatic editor, keeps the version and writes `scorecard.json` (exit code 1 until it passes) |
| `npx answerkit diff <piece> [--from <n>] [--to <n>]` | Shows what changed between versions |
| `npx answerkit comment <piece> <text>` | Records the owner's comment for the next revision |
| `npx answerkit refresh <piece> [--file <path>]` | Starts a change to a live page from its source, then writes the patch and checks it applies |
| `npx answerkit publish <piece> --to <target> [--push] [--date <day>]` | Sends an approved piece as a draft to the repository, WordPress, Webflow or a Word document, and schedules its re-checks |
| `npx answerkit published` | Finds which pieces sent as drafts are live, and records them |
| `npx answerkit published <piece> --url <address>` | Records that a piece went live (and tells IndexNow) |
| `npx answerkit rechecks` | Shows published pieces' re-checks: before and after |
| `npx answerkit run [--json]` | Does what's due today: finishes a cut-off check; the weekly check on tracking days; on writing days plans, researches, writes due pieces, revises from comments and sends approved pieces as drafts; keeps llms.txt current after a crawl or a piece going live. Logged, within the caps |
| `npx answerkit schedule [--install local\|github] [--time <HH:MM>] [--yes] [--remove]` | Shows the daily run's schedule; adds it to this computer's scheduler or writes a GitHub Actions workflow (only with `--yes`) |
| `npx answerkit status [--json]` | The last run, this month's spending against the cap, the next tracking and writing days, and what's waiting for you |
| `npx answerkit keywords [term...] [--serp] [--yes]` | Quotes, then (with `--yes`) fetches monthly searches, cost per click, difficulty and top results from DataForSEO; without terms, shows what's stored |
| `npx answerkit crawlers <log...> [--offline]` | Reports which search and AI crawlers fetched which pages, from access logs, verified against their published addresses |
| `npx answerkit topics [--seeds <terms>] [--count <n>] [--yes]` | New topics that keep the content plan supplied, from Google's suggestions, Search Console and the competitors AI recommends, each with its evidence; none repeat what's planned or published |
| `npx answerkit fixes [--next] [--done <id>]` | The fix-a-day queue from the audit; `--next` makes today's fix |
| `npx answerkit images <piece>` | Draws a piece's cover in the site's colours and charts from its tables; they go with the draft when it's published |
| `npx answerkit proof [--json]` | Writes what changed since the baseline to `proof/`: the first check against the latest, each published page's re-checks, the audit then and now, each fix with its pages' visits 28 days before and after, the cost, and what didn't work |
| `npx answerkit connect [--code <code>] [--yes]` | Moves the workspace into a Growth Avenue hosted account, never keys; without `--yes` it only shows what would be sent |
| `npx answerkit pack [file]` / `unpack <file> [folder]` | The workspace as one file (keys left out), and back again, every name and checksum checked |
| `npx answerkit open [--demo] [--port <n>] [--no-browser]` | Opens the workspace in your browser, on this computer alone: visibility, content, site health, results, and your providers' keys |
| `npx answerkit mcp` | Serves the workspace to Claude or another assistant over the Model Context Protocol |
| `npx answerkit check [--yes] [--new] [--questions <n>] [--answers <n>] [--assistants <keys>]` | Quotes a check of what AI assistants say; with `--yes`, runs it within the caps and writes the report |
| `npx answerkit report [check] [--json]` | Writes the report for a check (default: the latest) to `reports/` |
| `npx answerkit answers [check] [--named] [--question <n>] [--assistant <key>]` | Prints a check's answers, for reading or review |
| `npx answerkit help` | Lists commands and options. Every command takes `--dir <folder>` to pick the workspace |

## Docs

- [Getting started](docs/getting-started.md), on Windows and macOS
- [What things cost](docs/costs.md)
- [Run your own server](docs/self-hosting.md), for a team or for clients
- [Every command](docs/commands.md)
- [When something goes wrong](docs/troubleshooting.md)
- [The setup file agents follow](setup.md)
- [An example workspace](examples/plausible/README.md): Plausible Analytics
- [Hosted, and moving between the kit and hosted](docs/hosted.md)
- [Changes in each release](CHANGELOG.md)

## This repository

```text
kit.md                 the kit's header and guide (Kit Standard v1)
skills/                Agent Skills
visuals/               the kit's artwork for catalogues (scripts/visuals.mjs draws it)
setup.md               what the one-prompt setup sends an agent to
docs/                  getting started, costs, running a server, commands, troubleshooting (images/: the pictures above)
examples/plausible/    a real workspace, made by following setup.md
packages/core/         @answerkit/core: the engine, with no database, and the Growth Avenue look
packages/cli/          answerkit: the command
apps/web/              the portal: the kit in a browser, for a team or for clients (AGPL-3.0, its own README)
wordpress/answerkit-llms/  the WordPress plugin that serves llms.txt and Markdown copies from live content
scripts/smoke.mjs      the clean-machine check
scripts/kit-check.mjs  the kit against Kit Standard v1
scripts/release-check.mjs  versions, changelog and setup file in step before a release
test/                  checks on the kit itself
```

### Development

```sh
npm install
npm test          # builds, type-checks and runs every test offline
npm run smoke     # packs both packages and runs them with npx in an empty folder
```

CI runs both on Windows, macOS and Linux. The portal in `apps/web` has its own
install and suites, and CI runs them when it or the core changes.

## Licence

The code is [MIT](LICENSE)-licensed, except the portal in `apps/web`,
which is [AGPL-3.0](apps/web/LICENSE): the kit never needs it. The Growth Avenue name and wordmark are
not covered by that licence: please don't use them for your own fork or
product.

`@answerkit/core` ships the Geist font (by Vercel and basement.studio) to
draw images, under the [SIL Open Font License 1.1](packages/core/assets/fonts/OFL.txt),
and draws them with [resvg-js](https://github.com/yisibl/resvg-js) (`@resvg/resvg-wasm`,
Mozilla Public License 2.0), installed from npm as it is published.
