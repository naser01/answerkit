<picture>
  <source media="(prefers-color-scheme: dark)" srcset="packages/core/assets/wordmark-light.png">
  <img src="packages/core/assets/wordmark-dark.png" alt="Growth Avenue" width="240">
</picture>

# Answerkit

**Answerkit by Growth Avenue.** GEO and SEO for your coding agent. It finds out what AI assistants
and Google say about your business, fixes what blocks you, writes the pages
most worth publishing, and tracks what moved.

You run it through a coding agent such as Claude Code, Codex, Cursor or
Gemini. The `answerkit` command does the exact work (files, API calls,
counting, checks); the kit's skills tell the agent how to do the rest.
You bring your own API keys, and nothing is published without your OK.

> **Status: early.** This release sets a business up: it creates the
> workspace, learns from the website and the owner, and drafts the brand
> files (profile, facts, voice, buyer questions, competitors). Tracking, the
> audit, the content plan, writing and publishing come in the next releases.

## Quick start

You need [Node.js](https://nodejs.org) 22 or newer.

In your website's repository (or any folder of its own):

```sh
npx answerkit init --site https://example.com
```

Then copy `answerkit/.env.example` to `answerkit/.env` and type your keys
into it: an OpenAI key (for ChatGPT), an OpenRouter key (for Perplexity,
Gemini, Claude and Grok), or both. Type them in yourself; don't paste keys
into a chat with your agent. The workspace's `.gitignore` keeps `.env` out
of git.

Check the setup:

```sh
npx answerkit doctor
```

Doctor says what's working, what's left to set up and what to fix, in
plain words. It never prints your keys and never spends anything: it checks
keys with free calls (`--offline` skips them). It exits with code 1 only
when something must be fixed, and `--json` gives the same result to your
agent.

### With your coding agent

Point the agent at this repository's [`kit.md`](kit.md). The kit follows
[Kit Standard v1](https://docs.o11.ai/kit-standard/): `kit.md` plus Agent
Skills under [`skills/`](skills/).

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
| `npx answerkit learn [--site <url>] [--pages <n>]` | Reads the website's key pages (home, about, pricing, services, comparisons ...) into `sources/site/` |
| `npx answerkit voice <page...>` | Measures how three to five pages are written: sentence length, reading level, "you" and "we", favourite words |
| `npx answerkit evidence <file\|url\|-> [--label <text>]` | Keeps call notes, a sales email or a thread in `sources/evidence/` |
| `npx answerkit export` | Writes the fact base as Markdown and JSON to `exports/` |
| `npx answerkit help` | Lists commands and options. Every command takes `--dir <folder>` to pick the workspace |

## This repository

```text
kit.md                 the kit's header and guide (Kit Standard v1)
skills/                Agent Skills
packages/core/         @answerkit/core: the engine, with no database, and the Growth Avenue look
packages/cli/          answerkit: the command
scripts/smoke.mjs      the clean-machine check
test/                  checks on the kit itself
```

### Development

```sh
npm install
npm test          # builds, type-checks and runs every test offline
npm run smoke     # packs both packages and runs them with npx in an empty folder
```

CI runs both on Windows, macOS and Linux.

## Licence

The code is [MIT](LICENSE)-licensed. The Growth Avenue name and wordmark are
not covered by that licence: please don't use them for your own fork or
product.
