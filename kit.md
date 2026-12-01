---
kit: 1
name: answerkit
title: Answerkit
summary: GEO and SEO for your coding agent. Find out what AI assistants and Google say about your business, fix what blocks you, write the pages most worth publishing, and track what moved.
release: 0.1.0
license: MIT
entry: answerkit-setup
workflows:
  - id: setup
    title: Set up
    skill: answerkit-setup
    summary: Install the answerkit command, create the workspace, and check keys and access until nothing is left to fix.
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
does the exact work (files, API calls, counting, checks) and the skills
tell the agent how to do the rest.

This release sets up a workspace and checks it. Tracking, the audit, the
content plan, writing and publishing are added in later releases.

## Before the first run

- Node.js 22 or newer.
- At least one key for asking assistants: an OpenAI key (ChatGPT), an
  OpenRouter key (Perplexity, Gemini, Claude and Grok), or both.
- Optional: a Google service account, for Search Console and Analytics.

The owner types the keys into the workspace's `.env` file. The agent never
asks for a key in chat and never reads, prints or commits that file.

## Commands

- `npx answerkit init` creates the workspace folder `answerkit/`.
- `npx answerkit doctor` checks the setup and says what to fix.

## The workspace

Plain files the owner can read and edit: settings, profile, facts, voice,
buyer questions and competitors. The formats are described in
`skills/answerkit-setup/references/workspace-files.md`.
