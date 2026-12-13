---
name: answerkit-addons
description: Sets up and uses Answerkit's optional add-ons. Keyword data, for owners with a DataForSEO account, gives search volume, difficulty and today's top results. Google Analytics shows the visits AI assistants send to each page. Bing Webmaster Tools gives Bing clicks and searches. An AI crawler report from server or CDN logs shows which crawlers fetched which pages, checked against their published addresses. An assistant connector (MCP) lets Claude or another assistant read the workspace and run the kit's jobs. Use when the owner asks about keyword volume, AI traffic in Analytics, Bing, which AI bots visit the site, or using Answerkit from their chat assistant.
compatibility: Needs Node.js 22 or newer and an Answerkit workspace. Keyword data needs a DataForSEO account (paid; nothing else in the kit needs one); Analytics needs a Google service account; Bing needs a Bing Webmaster Tools API key; the crawler report needs access logs. All are optional.
---

# Add-ons

Every add-on is optional. With none set up, the kit works exactly the same.
`npx answerkit doctor` says which are on.

| Add-on | What it adds | Setup | Cost |
|---|---|---|---|
| Keyword data | Monthly Google searches, cost per click, difficulty (0 to 100), today's top ten results; shown in research packs | DataForSEO login in `.env` | Paid per call, quoted first |
| AI visits | Visits each page got from ChatGPT, Perplexity, Gemini, Copilot, Claude and others, in each check's report | `analytics:` in answerkit.yaml + Google service account | Free |
| Bing | Bing clicks, impressions and top searches and pages, in each check's report | `bing:` in answerkit.yaml + `BING_WEBMASTER_API_KEY` | Free |
| Speed for real visitors | Chrome users' own speed (Core Web Vitals) for the site and its top pages, in the audit, with a fix when it's slow | `CRUX_API_KEY` | Free |
| Crawler report | Which search and AI crawlers fetched which pages, with errors, verified against published addresses | Access logs from the server or CDN | Free |
| Assistant connector | Claude Desktop, Claude Code or another MCP client reads the workspace and runs jobs | One line of client config | Free |

## Rules

- **Keys.** The owner types every key into the workspace's `.env`. Never
  ask for one in chat, never print it.
- **Keyword data costs money.** Run `npx answerkit keywords "<term>" ...`
  first: it shows the quote and spends nothing. Run it again with `--yes`
  only after the owner agrees. It keeps to the caps in answerkit.yaml, and
  its spending counts toward the monthly cap.
- **Pick terms people search for, not buyer questions.** Use two-to-four-word
  phrases from the plan's topics, such as "client intake software". Full
  questions almost always show zero volume.
- **Crawler numbers aren't visitors.** Report them apart from traffic. Say
  "verified" only for requests from the owner's published addresses. "Not
  from its addresses" usually means a fake bot; "by name only" can't be
  checked either way.
- **AI visits are undercounted.** Many assistant apps send visitors without
  saying where from, so they arrive as "direct". Say so when you report the
  numbers.
- **The connector acts for the owner.** Through it, ask before anything
  that spends money or sends something out. The connector requires
  `confirm: true` for those commands, and it never installs schedules.

## Steps

1. **Pick the add-ons** the owner wants, and set each one up from
   [references/setup.md](references/setup.md). Then run `npx answerkit doctor`.
2. **Keyword data.** Quote it with `npx answerkit keywords "<term>" "<term>"`,
   then fetch with `--yes` once the owner agrees. Add `--serp` for today's
   top results. The data lands in `keywords/keywords.md`. Each research
   pack about a stored term shows it under "Search demand", so rebuild the
   packs with `npx answerkit research <piece>`. Use it to choose between
   pieces and phrasings; the ranking in the plan stays the same.
3. **AI visits and Bing** arrive with the next check by themselves. The
   report has an "AI visits (Google Analytics)" and a "Bing" section, each
   compared with the last check that had them.
4. **Crawler report:** `npx answerkit crawlers <access.log> [more logs, .gz too]`
   writes `crawlers/<date>.md`. Read it with the audit. A crawler the
   audit allows but that never shows up isn't visiting. Errors the
   crawlers got are pages they can't read. If robots.txt allows
   OAI-SearchBot and PerplexityBot but the logs show only fakes, the
   firewall or CDN may be blocking the real ones. Its "Files for AI and
   agents" section says who fetched llms.txt, llms-full.txt and the
   Markdown copies; nothing there means nothing reads them yet.
5. **Assistant connector:** add it to the owner's client (see the
   reference), restart the client, and try "what's the status of my
   Answerkit workspace?".

## Reference

- Setting up each add-on: [references/setup.md](references/setup.md)
- `npx answerkit help` lists every option.
