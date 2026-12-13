---
kit: 1
name: answerkit
title: Answerkit
summary: GEO and SEO for your coding agent. Find out what AI assistants and Google say about your business, fix what blocks you, write the pages most worth publishing, and track what moved.
release: 0.11.0
license: MIT
category: marketing
visuals:
  - visuals/1.png
  - visuals/2.png
  - visuals/3.png
entry: answerkit-setup
workflows:
  - id: setup
    title: Set up
    skill: answerkit-setup
    summary: Learn from the website and the owner, draft the profile, facts, voice, buyer questions and competitors, and check the setup.
  - id: evidence
    title: Add evidence
    skill: answerkit-evidence
    summary: Keep call notes, sales emails or threads as evidence and pull buyer questions and facts out of them.
  - id: audit
    title: Audit the site
    skill: answerkit-audit
    summary: Check what search engines and AI crawlers can read, every page's basics and structured data, and whether key pages answer the buyer questions; fix what's mechanical in a pull request.
  - id: plan
    title: Plan the content
    skill: answerkit-plan
    summary: Turn the latest check, Search Console and changed facts into a ranked, dated plan of pages to write, pages to fix and sites to be featured on, with a research pack per piece.
  - id: write
    title: Write and revise
    skill: answerkit-write
    summary: Draft planned pieces from their research packs and the fact base, pass the automatic editor, revise from the owner's comments, and turn changes to live pages into patches.
  - id: publish
    title: Publish
    skill: answerkit-publish
    summary: Send approved pieces to the site as drafts (a pull request, WordPress, Webflow or a Word document), record when they go live, and follow their re-checks.
  - id: track
    title: Track AI visibility
    skill: answerkit-tracking
    summary: Quote and run the weekly check of what AI assistants say, within the spending caps; flag wrong statements; explain the report and what moved.
  - id: unattended
    title: Run unattended
    skill: answerkit-unattended
    summary: Schedule a daily run on this computer or in GitHub Actions that tracks, plans, writes and sends approved pieces as drafts with nobody present, within the caps, logging what each run did and spent.
  - id: proof
    title: Proof and case study
    skill: answerkit-proof
    summary: Show what changed since the baseline in real numbers (each published page's questions before and at its re-checks, the audit then and now, the cost) and what didn't work, and write it up as a case study.
  - id: addons
    title: Add-ons
    skill: answerkit-addons
    summary: Optional extras, each off until set up. Keyword data (a DataForSEO account), AI visits from Google Analytics, Bing Webmaster Tools, a crawler report from access logs that verifies crawlers against their published addresses, and an MCP connector so Claude or another assistant can use the workspace.
settings:
  - id: site
    label: Website address
    type: text
    scope: team
    help: The business's website address, such as example.com. Setup reads the site first and makes the workspace for it.
  - id: pieces_per_week
    label: Pieces of writing a week
    type: number
    default: 2
    scope: team
    help: How many pages the content plan schedules each week.
  - id: cap_per_run_usd
    label: Spending cap per run (US dollars)
    type: number
    default: 2
    scope: team
    help: A check or a run stops before it would spend more than this on API calls, and quotes the cost first.
  - id: cap_per_month_usd
    label: Spending cap per month (US dollars)
    type: number
    default: 10
    scope: team
    help: Nothing paid runs once this month's spending would go over it.
  - id: drafts_go_to
    label: Where approved pieces go as drafts
    type: choice
    choices: [document, repo, wordpress, webflow]
    default: document
    scope: team
    help: document is a Word file; repo a pull request on the site's repository; wordpress and webflow a draft post there. The site's keys go in the workspace's .env file, never in a setting.
  - id: images
    label: Covers and charts for each piece
    type: boolean
    default: true
    scope: team
    help: A cover drawn in the site's colours and charts from the draft's tables of numbers. Free.
  - id: hosting_offers
    label: Show the hosting offer
    type: boolean
    default: true
    scope: team
    help: One line about hosting on Growth Avenue at four moments, such as when a check stops at its cap. Off turns it off everywhere.
uses:
  hosts:
    - registry.npmjs.org
    - api.openai.com
    - platform.openai.com
    - openrouter.ai
    - oauth2.googleapis.com
    - searchconsole.googleapis.com
    - schema.org
    - api.github.com
    - api.webflow.com
    - api.indexnow.org
    - api.dataforseo.com
    - suggestqueries.google.com
    - analyticsdata.googleapis.com
    - ssl.bing.com
    - openai.com
    - www.perplexity.ai
    - developers.google.com
    - www.bing.com
    - search.developer.apple.com
    - nodejs.org
  effects:
    - read
    - write
    - send
    - spend
    - publish
---

# Answerkit

Answerkit by Growth Avenue helps a business show up in the answers AI assistants give, and
in Google. You run it through your coding agent: the `answerkit` command
does the exact work (files, fetching, counting, checks) and the skills
tell the agent how to do the rest.

This release sets the business up (it learns from the website, the
repository and the owner, and drafts the brand files every later job is
built from), audits its website (what search engines and AI crawlers
can read, and what to fix), and tracks it: what AI assistants say about
the business each week, who they recommend instead, which sites they rely
on, and what moved; then plans what to publish, with a research pack per
piece, and writes it: drafts checked by an automatic editor against the
fact base, revised from the owner's comments; and publishes it as a draft for the
owner to make live, then re-checks it at two, four and eight weeks. It
can also run all of that by itself on a schedule, leaving the owner only
the approvals. Optional add-ons bring in keyword data, AI visits from
Google Analytics, Bing, a report of which AI crawlers fetch the site, and
a connector for chat assistants.

## Before the first run

- Node.js 22 or newer.
- The business's website address.
- For tracking: an OpenAI key (ChatGPT), an OpenRouter key
  (Perplexity, Gemini, Claude and Grok), or both. That covers Google
  too (Gemini answering from Google Search) and new topics for the plan.
  Optional: a Google service account, for Search Console.

The owner types the keys into the workspace's `.env` file. The agent never
asks for a key in chat and never reads, prints or commits that file.

At four moments (missing keys in `doctor`, setting up a schedule, a check
stopping at its cap, the report's footer) the kit prints one line offering
hosting on Growth Avenue; `offers: false` in `answerkit.yaml` turns it off.
Never press it on the owner, and never run `connect` unless they ask.

## Settings

A catalogue that installs this kit with its settings puts the values in
effect in `o11-settings.json`, next to this file, by setting id. Setup
applies them when it makes the workspace; after that `answerkit.yaml` is
the record, and a value there that differs from the file is the owner's
to choose: ask, don't overwrite. API keys are never settings.

| Setting | Where it goes |
| --- | --- |
| `site` | `npx answerkit init --site <value>` |
| `pieces_per_week` | `content.per_week` |
| `cap_per_run_usd`, `cap_per_month_usd` | `caps.per_run_usd`, `caps.per_month_usd` |
| `drafts_go_to` | `schedule.publish: [<value>]`, and the `publish:` entry it needs (the answerkit-publish skill) |
| `images` | `images: { covers: svg, charts: true }`, or `none` and `false` |
| `hosting_offers` | `offers: false` when it's off |

Starting from nothing, an agent follows `setup.md` in the kit's repository
(the one-prompt setup). Until Answerkit is published on npm, `npx answerkit`
in these skills stands for the longer command that file gives.

## Commands

- `npx answerkit init` creates the workspace folder `answerkit/`; `npx answerkit kit` copies this kit's guide and skills into it (`kit/`) for the agent (the visuals are for catalogues and stay out).
- `npx answerkit learn` reads the website's key pages.
- `npx answerkit voice` measures how chosen pages are written.
- `npx answerkit evidence` keeps call notes, emails and threads.
- `npx answerkit export` writes the fact base as Markdown and JSON.
- `npx answerkit audit` audits the site and writes a fix list (free).
- `npx answerkit plan` makes the content plan; `npx answerkit research` gathers research packs.
- `npx answerkit draft`, `edit`, `diff`, `comment` and `refresh` write, check and revise pieces.
- `npx answerkit publish`, `published` and `rechecks` send approved pieces as drafts and follow them up.
- `npx answerkit run` does what's due today; `schedule` sets it to run daily; `status` shows the last run and what's waiting.
- `npx answerkit topics`, `fixes` and `images` keep a daily pace going: new topics, a fix a day, covers and charts.
- `npx answerkit proof` writes what changed since the baseline, and what didn't work.
- `npx answerkit connect` moves the workspace to a Growth Avenue hosted account (never keys); `pack` and `unpack` make and restore a bundle.
- `npx answerkit keywords` quotes and fetches keyword data; `crawlers` reports AI crawlers from access logs; `mcp` serves the workspace to an assistant.
- `npx answerkit check` quotes a check; `--yes` runs it within the caps.
- `npx answerkit report` writes the report as Markdown and HTML.
- `npx answerkit answers` prints a check's answers for review.
- `npx answerkit doctor` checks the setup and says what to fix.

## The workspace

Plain files the owner can read and edit: settings, profile, facts, voice,
buyer questions and competitors, plus `sources/` (git-ignored) for what was
read from the web and the owner's evidence, `checks/` for every answer
stored, `reports/`, `audit/`, `plan.json` and `content/`. The formats are described in
`skills/answerkit-setup/references/workspace-files.md`.
