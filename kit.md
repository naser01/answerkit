---
kit: 1
name: answerkit
title: Answerkit
summary: GEO and SEO for your coding agent. Find out what AI assistants and Google say about your business, fix what blocks you, write the pages most worth publishing, and track what moved.
release: 0.2.0
license: MIT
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
uses:
  hosts:
    - registry.npmjs.org
    - api.openai.com
    - platform.openai.com
    - openrouter.ai
    - oauth2.googleapis.com
    - nodejs.org
  effects:
    - read
    - write
---

# Answerkit

Answerkit by Growth Avenue helps a business show up in the answers AI assistants give, and
in Google. You run it through your coding agent: the `answerkit` command
does the exact work (files, fetching, counting, checks) and the skills
tell the agent how to do the rest.

This release sets the business up: it learns from the website, the
repository and the owner, and drafts the brand files every later job is
built from. Tracking, the audit, the content plan, writing and publishing
are added in later releases.

## Before the first run

- Node.js 22 or newer.
- The business's website address.
- For tracking later: an OpenAI key (ChatGPT), an OpenRouter key
  (Perplexity, Gemini, Claude and Grok), or both. Optional: a Google
  service account, for Search Console and Analytics.

The owner types the keys into the workspace's `.env` file. The agent never
asks for a key in chat and never reads, prints or commits that file.

## Commands

- `npx answerkit init` creates the workspace folder `answerkit/`.
- `npx answerkit learn` reads the website's key pages.
- `npx answerkit voice` measures how chosen pages are written.
- `npx answerkit evidence` keeps call notes, emails and threads.
- `npx answerkit export` writes the fact base as Markdown and JSON.
- `npx answerkit doctor` checks the setup and says what to fix.

## The workspace

Plain files the owner can read and edit: settings, profile, facts, voice,
buyer questions and competitors, plus `sources/` (git-ignored) for what was
read from the web and the owner's evidence. The formats are described in
`skills/answerkit-setup/references/workspace-files.md`.
