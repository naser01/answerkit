---
name: answerkit-publish
description: Publishes approved Answerkit pieces as drafts, never live. Sends a piece to the site's repository as a pull request, to WordPress or Webflow as a draft, or as a Word document; records when it goes live; and follows its re-checks at two, four and eight weeks so the report shows before and after. Use when the owner approves a piece and asks to publish it, send it to their site or CMS, or asks whether a published page made a difference.
compatibility: Needs Node.js 22 or newer, an Answerkit workspace with an approved piece, and access to the chosen target (the repository, or credentials in .env).
---

# Publish

The command sends an approved piece to where the site is edited, as a
draft; the owner makes it live. Then the page is registered against its
questions and re-checked.

## Rules

- **Only approved pieces.** Mark a piece approved
  (`npx answerkit plan <piece> --status approved`) only when the owner
  says so in their own words. The command also refuses a piece that fails
  the editor, has anything `[to confirm]` or a comment open, uses none of
  the business's own facts, or would go over the weekly limit. Don't work
  around a refusal: fix what it names.
- **Drafts only.** Never publish, merge or schedule anything live. A pull
  request waits for the owner's review; a WordPress or Webflow draft
  waits for them to press publish.
- **Ask before anything leaves the computer.** Sending to WordPress or
  Webflow, and `--push` for a repository, put the piece somewhere others
  can see it: get the owner's OK for each.
- **Keys.** WordPress, Webflow, GitHub and IndexNow credentials go in the
  workspace's `.env`, typed in by the owner. Never ask for them in chat,
  never print them.
- **No outreach.** Placement briefs are the owner's to act on; never send
  messages or submit forms on other sites.

## Steps

1. **Pick the target** with the owner, and set it up once in
   `answerkit.yaml` under `publish:` and in `.env` (see
   [references/targets.md](references/targets.md)).
2. **Send the draft:**
   `npx answerkit publish <piece> --to repo|wordpress|webflow|document`.
   For a repository, add `--push` (with the owner's OK) to push the branch
   and open a draft pull request. `--date` sets the day it's planned to go
   live; re-checks count from it.
3. **Tell the owner where it is:** the pull request, the draft's edit link
   or the document, and what to check before making it live. The cover
   and charts (`npx answerkit images <piece>`) go with it; pass on any
   note the command gives about an image that didn't (see Images in
   [references/targets.md](references/targets.md)).
4. **When it's live:** the daily run finds it (WordPress or Webflow says
   it's published, or GitHub, GitLab or Bitbucket says the pull request
   was merged, and the
   page shows the article); `npx answerkit published` looks now. A page
   it can't find, or one live somewhere it wasn't sent:
   `npx answerkit published <piece> --url <address>`. Either way the plan
   marks it published, re-checks count from that day, and IndexNow is
   told if it's on. If it says the article's words aren't in the page's
   HTML, the site builds the page in the visitor's browser and AI
   crawlers read none of it: tell the owner, it matters more than the
   article. For Google, the owner can ask for indexing in Search
   Console's URL Inspection; the sitemap covers the rest.
5. **Follow the re-checks.** The weekly check (`npx answerkit check`) asks
   the piece's questions; `npx answerkit rechecks` and the report show the
   numbers before and at two, four and eight weeks. Explain them with
   their sample sizes, and say when a change is within the usual
   variation (the answerkit-tracking skill explains how).

## Reference

- Setting up each target: [references/targets.md](references/targets.md)
- `npx answerkit help` lists every option.
