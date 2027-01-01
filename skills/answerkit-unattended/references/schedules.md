# Schedules

## answerkit.yaml

```yaml
schedule:
  track: [monday]             # days for the AI visibility check; daily: every day
  write: [monday, thursday]   # days to plan, research, write and send
  writer_model: gpt-5.6-terra # writes when no agent is present; none: leave it to the agent
  publish: [document]         # where approved pieces go as drafts
```

- `track` and `write` take weekday names; an empty list (`[]`) turns that
  job off. `track` can also hold `rechecks`: a check runs on the days a
  published page's re-check falls due (2, 4 and 8 weeks after it went
  live), alone (`[rechecks]`, the cheapest way to follow pages up) or
  with weekdays (`[monday, rechecks]`). Days are the computer's local days (UTC on GitHub Actions).
- A tracking day starts a new check unless one finished within the last
  four days, or fewer when the tracking days are closer than that (daily:
  only a check already that day). Daily costs about seven times weekly:
  `npx answerkit schedule --track daily` quotes a month of it against
  `caps: per_month_usd` and changes nothing without `--yes`. It's worth it
  around a launch, a page going live or a bad week; weekly is enough
  otherwise.
- `times: ["07:00", "19:00"]` makes several checks on each tracking day,
  one from each time on, each with its own `answers_per_question`. A check
  already made for a time isn't made again, however often the run starts.
  `npx answerkit schedule --times 07:00,19:00` quotes a month of it and
  changes nothing without `--yes`; install the schedule again after, so
  the run starts at each time. A day's answers are much alike, so this
  narrows margins less than its cost suggests. One a day is enough for
  most.
- The apps' and Google's questions go through DataForSEO's queue, and the
  run waits up to 45 minutes for them. Any that take longer are collected
  by the next run, before it starts a check of its own. A question the
  queue hasn't answered after 12 hours is given up as a failed answer; it
  never counts as one that doesn't name the business.
- `caps: answers_per_month` stops a check before it asks for more answers
  than that in a calendar month (UTC).
- `writer_model` is an OpenAI model. With `OPENAI_API_KEY` it's called
  directly; with only `OPENROUTER_API_KEY`, through OpenRouter.
- `publish` takes `repo`, `wordpress`, `webflow` and `document`, each set
  up as the answerkit-publish skill describes. `repo` pushes the branch
  and opens a draft pull request.
- How many pieces are written comes from `content.per_week` and
  `content.days`: on each writing day, the pieces dated that day or
  earlier, at most `per_week` divided by the number of days (rounded up).
- Live pages are improved at a pace of their own,
  `content.improvements_per_week`, on the same days; an improvement never
  takes an article's place. Left out or 0, the run improves none. An
  approved one is sent to `publish` as a change that waits while the page
  stays live: a pull request, a WordPress autosave, a staged Webflow item,
  or a document with steps where the site can't hold it.
  `content.improvements_live: true` puts it live at once on WordPress and
  Webflow.

## A page and a fix a day

The daily pace the hosted plans promise:

```yaml
content:
  per_week: 7
  days: daily                 # "daily" is every day of the week
schedule:
  track: [monday]
  write: daily                # write the day's piece, send approved ones
  fix: daily                  # the next fix from the audit
  audit: [sunday]             # re-audit weekly: fixes that landed are marked done
```

- **Topics don't run out.** On writing days, when fewer than two weeks
  of new pages are left in the plan, a round of topic finding adds more:
  Google's search suggestions, Search Console and the competitors AI
  recommends, picked by the writing model (simple rules without a key).
  No extra account; `keywords: research: false` turns it off. New topics
  never repeat a buyer question, a planned piece, a page the site has or
  a topic found before; one the site already shows for becomes a refresh
  of that page. A DataForSEO login, if the owner has one, adds search
  volumes.
- **Images.** Each piece written gets a cover in the site's colours and a
  chart for each table of numbers, with alt text (`images:` in
  answerkit.yaml).
- **A fix a day.** The latest audit's findings, most urgent first, one
  page at a time: plain steps with the exact change (a suggested title or
  description, the structured data to paste), or a draft pull request
  for robots.txt and sitemap.xml on a static site (`format: html`).
- **llms.txt kept current.** After each crawl, and once a published
  piece is live, the run rebuilds llms.txt; with `publish: repo:` set it
  goes to the site's repository as one draft pull request the kit keeps
  up to date (`llms: send: auto` commits it instead, `off` keeps it in
  the workspace). A site that makes its own llms.txt is left to it. On a
  Next.js or Astro site with Markdown posts, that pull request adds
  routes that make the file from the posts each time the site is built;
  after it's merged a new post is listed without a run, and the run
  sends only the kit's part (`answerkit/llms.json`). On WordPress
  (`publish: wordpress:`), the Answerkit llms.txt plugin makes the files
  from the site's live content; the run sends it the kit's part only
  with `llms: send: auto` (there is no pull request to ask with), and
  otherwise `npx answerkit llms --send` does. Free.
- **Cost.** Writing a page is about $0.04 to $0.10, a fix's suggestion a
  fraction of a cent, a round of topics a few cents, images nothing;
  checks are the expensive part.

## The schedulers

| Where | Installed by | Runs | If the computer is off |
|---|---|---|---|
| Windows | Task Scheduler task `Answerkit\answerkit-<folder>-<id>` | `cache/answerkit-run.cmd`, output to `cache/run.log` | Runs when it's next on |
| macOS | `~/Library/LaunchAgents/com.answerkit.<name>.plist` | `answerkit run`, output to `cache/run.log` | Skips the day |
| Linux | A crontab line marked `# answerkit:<name>` | `answerkit run`, output to `cache/run.log` | Skips the day |
| GitHub Actions | `.github/workflows/answerkit.yml` in the site's repository | `npx answerkit@<version> run`, then commits the workspace | Always on |

The local schedule runs the same Answerkit that installed it: the
installed command, or `npx answerkit@<version>` when it came from npx,
which keeps that version until you install the schedule again.

On GitHub, add the keys as repository secrets (Settings > Secrets and
variables > Actions): `OPENAI_API_KEY` and/or `OPENROUTER_API_KEY`,
`DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD` for the assistants asked in
their app, and
`WORDPRESS_USER`, `WORDPRESS_APP_PASSWORD` or `WEBFLOW_API_TOKEN` if
pieces go there. The workflow's own `GITHUB_TOKEN` opens pull requests in
that repository; set `path` under `publish: repo:` to the repository's
root relative to the workspace (usually `..`).

## The run log

Each run adds a line to `log.jsonl`:

```json
{"at":"2026-12-07T07:00:03.000Z","command":"run","day":"2026-12-07","weekday":"monday","jobs":["track","write"],"steps":[{"job":"check","outcome":"done","detail":"check 2026-12-07: 24 asked, 0 left"},{"job":"draft","piece":"what-it-costs","outcome":"done","detail":"v1 passes the editor; waiting for the owner"}],"spentUsd":0.41,"waiting":1}
```

and each call to the writing model a line with what it cost:

```json
{"at":"2026-12-07T07:01:12.000Z","command":"write","piece":"what-it-costs","kind":"draft","model":"gpt-5.6-terra","spentUsd":0.081}
```

`jobs` lists what's done for the day, so a second run that day doesn't
repeat it; a job with a failed step isn't listed, so the next run tries it
again. Step outcomes: `done`, `skipped` (nothing to do, or not set up),
`stopped` (the cap, or waiting for the agent) and `failed`.
