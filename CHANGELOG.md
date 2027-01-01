# Changelog

Answerkit's releases. Each one is a git tag (`v<version>`) with a GitHub
release; both packages, `answerkit` and `@answerkit/core`, share the
version, and so does the kit (`kit.md`).

## Unreleased

- A server of your own that sells no plans no longer shows any. Admin →
  Plans is Admin → Limits, with the limits alone; prices, Paddle and the
  Billing page appear once Paddle is set up. A number that's reached says to
  ask whoever runs the server, not to buy a bigger plan. Admin → Sign-ups
  and the filters for free checks and trials are gone too, unless the
  server lets strangers sign up.
- The README shows the portal.
- Live pages are improved with no agent there. With `content:
  improvements_per_week:` (`plan --improvements 2`), the daily run takes the
  refreshes the plan is due, at a pace of their own beside the articles. It
  reads the page, writes down what it lacks against the pages AI cites, the
  facts and its format's guide, then changes its title and description,
  adds a summary, or rewrites it, with a few lines on what changed and why.
  A page whose text lacks nothing isn't rewritten, and a rewrite keeps the
  page's length, sections, pictures and figures.
  The same editor checks it, and it waits for the owner. A workspace
  without the setting works as before.
- An approved improvement never takes the page down: it's a pull request
  that changes the page's own file, an autosave in WordPress, a staged
  version in Webflow, or a document with steps where the site can't hold a
  change safely (a page builder, a form in the text). `improvements_live:
  true` puts it live at once on WordPress and Webflow. `plan <piece>
  --put-back` puts back the version before.
- A question a published page didn't settle no longer blocks it: four weeks
  after the page went live, the plan asks for an improvement of that page.
- A new page's research pack gets its outline, and what each cited page
  covers and misses, before the run writes it. The writer is told the
  site's own pages from the last crawl.
- The portal shows an improvement as the old page beside the new one, with
  what changed, why, and what was wrong before. Approve it, ask for
  changes or skip it; an approved one can be put back as it was. Settings →
  Content has how many pages are improved a week, and whether an approved
  one goes live by itself (off unless you turn it on).
- A plan's limits say how many of a month's improvements may be whole
  rewrites.
- Results decide what's improved, with nothing connected but the checks.
  Where pages are improved at a pace of their own, a page whose four-week
  re-check shows no rise gets an improvement; after one that didn't help,
  another format or a page beside it; after three rounds the kit stops and
  says so. A page that moved up is left, and one or two pages around it are
  proposed. A page AI stopped citing is improved. Nothing is proposed for a
  page changed less than four weeks ago, or one you left alone.
- With Search Console, two more signs: a page shown over 200 times and
  clicked under 1% gets a new title and description, and a page losing
  clicks two periods running gets an improvement. Losing clicks is now 28
  days against the 28 before; with daily checks it used to compare periods
  that were almost the same, and never showed.
- `plan --week`: this week's new pages and improvements, each with why and
  its figures, and what became of last week's. `plan <piece> --swap` takes
  the next in line instead.
- `plan <piece> --skip "<why>"`: the reason is kept in tracking.yaml, the
  topic doesn't come back in other words, and the next topic pick is told.
  "Not now" holds eight weeks.
- `plan --leave <page>`: the plan never proposes a change to that page,
  until `--allow <page>`.
- The plan and the proof keep each page's history: every change with its
  date, what changed, and the figures before and after.
- The brand brief: `brief --read` reads a dozen of the site's pages (free),
  quotes one call, and with `--yes` writes who the business is into
  profile.yaml, facts.md and voice.md: what it sells and its offers, two to
  four groups of buyers, why customers choose it, prices, proof and tone.
  Every line keeps the page and the sentence it came from
  (sources/brief.json). The code looks for the sentence, and every figure in
  the line, on the page: a claim that isn't there is a guess, and stays out
  of the files until you confirm it. `brief` shows it all, and what
  couldn't be found.
- Read again (`brief --read`, or by the daily run with `brief:
  every_days: 30`), the site's news is proposed, to `--take` or `--drop`.
  Nothing you wrote, changed or confirmed is replaced, and pages that say
  nothing new cost nothing.
- profile.yaml can hold `offers`, `customers`, `why_us` and `not_for`. They
  are optional; the writer is given them, and a file without them reads as
  before.
- Reading a site (`learn`, `brief`) takes its pages in one language: copies
  under /en/ or de.example.com are left out, going by the home page's own
  address rather than the language the pages declare.
- The portal reads the brief when a brand signs up, and its first article is
  written from it. A free check keeps its one-page draft.
- The portal has Content → This week: approve all that are ready or one at
  a time, swap, and skip with a reason. The Monday email has the same list.
  A page's history is on its piece and in Results, with "Leave this page
  alone".

- The editor no longer refuses a draft for saying what a "Never claim" line
  itself allows ("free trial", under "never that it's free (it has a free
  trial)"), for denying the claim ("without tracking visitors": now
  something to look at), or for counting ("the first page").

## 0.12.0

The portal, open source: `npx answerkit open` shows a workspace in your
browser, and a guide takes a team from an empty project to a server of its
own. Measuring is rebuilt: names in any script, questions that keep their
identity, ChatGPT and Gemini as people see them in the app, and margins
that don't call chance a change. Images that reach every site, the kit in full Kit Standard v1, the
audit's crawl kept on file and read by the rest of the kit, its fix
list in order of what is at stake, the site's llms.txt written from what
the kit knows and kept current, the report redrawn as a dashboard,
tracking that reads the whole answer, and tracking that says what moved
and why, raises alerts and proposes the questions worth asking.

- A piece's cover and charts go with its draft to every target. WordPress
  gets them in the media library with their alt text, the cover as the
  post's featured image and each chart in the post after its table.
  Webflow gets them as site assets (metadata with the file's MD5, then the
  file to the upload address Webflow returns, then the alt text), the
  cover in the collection's main image field (and a thumbnail or card
  image field) and each chart in the body. A Markdown post gets PNGs
  where the other posts keep their images, the cover named in the header
  the way they name theirs, and each chart after its table; with no image
  to copy, `public/images/<slug>/` (or `static/`, or `assets/` for
  Jekyll, or beside the posts) and `image:`, which the pull request says
  is a guess. A static page carries the cover as its share picture
  (`og:image`, `twitter:image`). The Word document has them in it.
- PNG copies are made at the moment of sending and never kept in the
  workspace, by `@resvg/resvg-wasm` (a new dependency of
  `@answerkit/core`, MPL-2.0) with the Geist font bundled in the package
  (SIL Open Font License 1.1, its licence beside it), so they're the same
  bytes on every computer. A title in a script Geist doesn't draw stops
  that image going, with a note. `answerkit doctor` checks the renderer.
- Sending again updates the same draft without uploading unchanged images
  twice: `publish.json` keeps each image's id on the site. A refused upload
  (a WordPress user who can't upload, a Webflow token without Assets: read
  and write, a collection without an image field) sends the draft without
  those images and says why. With `images: covers: none` and
  `charts: false`, every target gets what it got before.
- `publish.webflow` takes `site_id` and `image_field` (both optional;
  found from the token and the collection when left out), as do
  `publishPiece` (`webflowSite`, `webflowImageField`, and `uploadFetcher`
  for the upload to Webflow's storage) and `runScheduled`'s `publish`.
- Pieces are found once they're live. The daily run (and `answerkit
  published` with no address) asks where each piece sent in the last 120
  days went: WordPress for the post's status and link, Webflow for the
  item's live version at its collection's address, GitHub whether the
  pull request was merged (or the file reached the base branch). A static
  page is then at its own address; a Markdown post is looked for in the
  sitemap, the last crawl and where the site's other posts are. The page
  counts only on the site's own host, answering, with the article's
  title or most of its sentences in its HTML; then it's recorded exactly
  as `answerkit published <piece> --url` records it, dated the day it was
  published there. A page with the title but not the words is built in
  the visitor's browser: recorded, and said, since AI crawlers read none
  of it. What stands in the way (a draft, a pull request not merged, a
  page not found) is kept in `publish.json` as `liveCheck` and logged
  when it changes. `findLive` and `confirmLive` (an address given by
  hand, checked the same way) are exported; `runScheduled` uses
  `pageFetcher` for the pages and `publishFetcher` for the APIs.
- A site whose own code reads approved articles (from a content API a
  service offers) can be given the address its articles live at:
  `findLive`'s and `runScheduled`'s `articleAddress`, such as
  `https://example.com/blog/{slug}`. Approved pieces sent nowhere, in the
  last 120 days, are looked for there and recorded as live the same way;
  one not there yet writes nothing. `{slug}` is the draft's
  `addressName` (its slug's last part, in lowercase letters, digits and
  hyphens), exported with `articleAddressFor`.
- A repository on GitLab or Bitbucket Cloud gets its draft as a request
  there, as one on GitHub does: a merge request titled "Draft:" on GitLab
  (gitlab.com, or a server whose name starts with `gitlab.`; nested
  groups too), a draft pull request on Bitbucket. Each host's token comes
  from `GITLAB_TOKEN` or `BITBUCKET_TOKEN` (with `BITBUCKET_EMAIL` for an
  Atlassian API token), or from a caller's `credentials` (`gitlab`,
  `bitbucket`, beside `github`); without one, the link that opens it.
  One already open from the branch is pointed at, not duplicated. The
  same goes for fixes and llms.txt sent to the repository. The daily run
  (and `answerkit published`) asks the same host whether it was merged,
  dated the day it was merged. `repoHost` (where a remote lives) and
  `repoTokens` are exported; a repository function's `token` takes one
  token per host (a string is still GitHub's).
- A fix the daily run sends to the repository uses the tokens a caller
  gives in `runScheduled`'s `publish.credentials`, as a piece does; it
  read only `GITHUB_TOKEN` from the environment before.
- A piece that's live isn't sent to WordPress or Webflow again: the update
  would have turned the post back into a draft there, taking the page off
  the site. `publish` says so; change it there, or start a change from
  the live page with `answerkit refresh`.
- Bundles (`pack`, `connect`) leave out Word documents
  (`content/<piece>/*.docx`), which are made again whenever wanted, so a
  bundle stays as small as before; one that holds them still unpacks.
- Tables are numbered the same way for every target (Markdown tables
  with a divider, never inside code), and `markdownToHtml` takes
  `afterTable` to place something after each one. `withImages` is gone:
  use `figureHtml` with `afterTable`, or `chartsInMarkdown`.
- The kit meets [Kit Standard v1](https://docs.o11.ai/kit-standard/) in
  full. `kit.md` lists its visuals (`visuals/1.png` to `3.png`, 1600 by
  900, artwork drawn by `scripts/visuals.mjs` with the kit's own
  renderer), its category (marketing), seven settings for the team
  (website address, pieces a week, the two spending caps, where drafts go,
  images, the hosting offer) and `send` among its effects: the buyer
  questions go to the assistants it asks, `connect` sends a workspace and
  IndexNow is told when a page goes live. A catalogue that installs the kit
  with settings puts their values in `o11-settings.json`; setup applies
  them to `answerkit.yaml` as kit.md's new Settings section says.
- `scripts/kit-check.mjs` checks a kit folder against the standard's
  page, rule by rule: what blocks a kit and what goes to a reviewer.
  `npm test` runs it on the kit as it ships and on broken copies, packing
  stops on a problem, and the smoke check runs it on the kit inside the
  installed package. The package's `kit/` now has `visuals/` (about
  590 KB); `answerkit kit` still copies only kit.md and the skills into
  the workspace.
- The audit keeps its crawl: `crawl/<date>.jsonl`, one line a page
  (status, redirects, title, description, headings, words, a fingerprint
  of the content, links, structured data, timing). The last three are
  kept; a bundle takes only the latest. The next audit asks the site only
  for what changed (If-None-Match, If-Modified-Since), checks again every
  page the last crawl found, and opens with what changed since: pages now
  hidden from search engines (noindex, a canonical elsewhere, robots.txt),
  broken, gone, redirected, back, new, and pages whose content changed.
- Bigger sites, politely: 500 pages by default, up to 5,000 (`--pages`);
  four requests a second (fifty to a site on this computer); half the pace
  after a 429 or 503, waiting as Retry-After says, and stopping if the
  site keeps asking; 30 minutes at most. Over the limit, the key pages and
  the most linked go first. `auditSite` returns the audit and its crawl
  (`saveCrawl`, `latestCrawl`, `crawlChanges`); `runAudit` and
  `crawlSite` take `previous`, `perSecond` and `timeLimitMs`; crawled
  pages carry `fingerprint`, `etag`, `lastModified`, `ms`, `bytes`,
  `source` and `unchanged`.
- The fix list in order of what is at stake: what is at stake times how
  bad the fault is (can't be found, content hidden, weakened, polish)
  times how sure the check is. With Search Console, what is at stake is
  each page's visits from Google in the last 28 days and 3% of the times
  it was shown, its place in the site (kind, depth, links in) counted at
  the site's own rate, so a page a fault hides isn't put last; with no
  search data, the site's shape alone, and the report says so. Citations
  in the latest AI visibility check count too. One item per cause: a
  fault on most pages sharing an address pattern (five or more, such as
  `/blog/*`) is one template fix. The report opens with what to fix first
  (the top five), each with what is at stake in numbers, who can fix it
  (a file the kit can change in a pull request, the site's editor, a
  developer), the exact change and how to confirm it worked;
  `answerkit audit` prints the top ten. `AuditResult.order`,
  `orderFindings`, `importanceFrom` and `aiCitations` are new.
- Search Console in the audit reads every page's clicks and showings, now
  and in the 28 days before, with its top three searches
  (`SearchAudit.pages`), and inspects up to 50 addresses: new pages and
  key pages first, then the ones Google shows most. Over the page limit,
  the next crawl fetches first the pages Google shows most.
- `answerkit fixes` follows the order: a template is one fix, and the next
  fix is the one with the most at stake. A fix is marked done only when
  its fault is gone, not when it moved (one page's fix now part of a
  template's); an open page fix gives way to its template's.
- More checked, by rules and free: server errors apart from pages that
  are gone; pages that say "not found" while answering 200, and a
  made-up address on the site to see whether missing pages answer 404;
  pages over two seconds (on a live site) or over 1 MB of HTML; scripts
  and stylesheets Google needs that robots.txt blocks; a sample of 30
  links to other sites (the most linked first) for ones that lead
  nowhere; key pages more than three clicks from the home page; shared
  and overlong descriptions (a long one several pages share is one fix);
  several main headings; images without alt text; pages with no share
  picture. robots.txt's Content-Signal and Content-Usage lines are
  reported, not counted as faults (`AuditResult.robots.aiUse`).
- More checked about content and readiness for AI answers: near-copies
  (by the similarity hash, and length within 20%); articles with no date,
  last dated over two years ago, or with no author; pages that open with
  a preamble instead of the answer; articles with no question-shaped
  headings or, at 600 words or more, no links to sources; comparison
  pages with no table; pages that name a key page's subject without
  linking to it (kept per page in the crawl, so an unchanged page keeps
  what was found); a pricing page whose prices aren't those of the
  sourced facts in `facts.md` (`factPrices`, `runAudit`'s `factPrices`);
  and, with Search Console, two pages competing for the same search
  (`SearchAudit.competing`; the home page with the brand's own name is
  left out). Structured data: the home page's organisation without
  links to its profiles, articles without author or date (both under
  `structured-data-recommended`, which doesn't mark a page as having a
  problem), pages below the top level without breadcrumbs, question
  headings without FAQ markup, and home page markup that names no
  organisation.
- Speed for real visitors, an optional free add-on: with `CRUX_API_KEY`
  (Google's Chrome UX Report API), the audit adds what Chrome users saw
  over the last 28 days for the whole site and up to ten pages (the ones
  Google shows most, then the key pages), rated as Core Web Vitals rate
  them, and a fix when any is slower than good (`slow-for-visitors`).
  Pages with too few visits are said to have none. `answerkit doctor`
  lists it with the add-ons. `speedAudit`, `speedFindings`,
  `AuditResult.speed`.
- The crawl is read by the rest of the kit. Research packs and the plan
  know every page the latest audit found that search engines may index
  (its title, headings, description and opening lines), after the pages
  `learn` read in full (`sitePages`, `crawledPages`), so a new page
  isn't planned over one the site already has. A pack for a new piece
  lists the pages to link to: those sharing the topic's words, then the
  pricing and services pages (`linkTargets`). `answerkit learn` chooses
  from the pages an audit of the last 30 days found, without reading
  robots.txt and the sitemaps again (`learnSite`'s `known`).
- Pages the kit published are checked at every audit: each is fetched,
  even past the page limit, and named when it isn't live to search
  engines (not 200, noindex, a canonical elsewhere: `published-hidden`)
  or when no page links to it or the sitemap leaves it out
  (`published-unlinked`). `runAudit` takes `published`.
- More fixes made as draft pull requests, with the site's repository set
  up: a page's title or description in its own file (a static HTML file
  at its address, or the Markdown file its address names, by file name or
  by the header's slug or permalink, and only when it shows the page's
  title; when the template adds " | Brand", the header gets the page's
  own part, so the whole stays within 60 characters); structured data in
  a static page's head (the organisation, breadcrumbs named by each
  level's page, FAQ markup from the page's own questions and answers);
  and redirects for addresses that no longer work, to the live page whose
  address shares most of its words or else its parent, added before any
  catch-all in the site's `_redirects`, `netlify.toml`, `vercel.json`
  or `.htaccess` (one pull request for all of them). With no redirects
  file, the steps give each host's lines. A file Answerkit can't be sure
  of (two that could make the page, a value over several lines) goes as
  steps, saying why. Fixes read the page from the crawl on file before
  fetching it, and changes start from the repository's base branch, never
  the owner's checkout. `sendChangesToRepo` and `repoSnapshot` are new;
  robots.txt and sitemap.xml now replace a file already there.
- A rewrite of a page's text goes to the content plan, never to the fix
  list, so nothing is listed twice: thin pages, an opening that isn't the
  answer, headings that don't ask the buyer's questions, no sources, a
  comparison with no table, an article last dated over two years ago, and
  prices missing or not those in facts.md. The audit still lists them in
  its order, marked as rewrites; `answerkit plan` makes refreshes of the
  pages with the most at stake (eight at most, wrong prices first), one a
  page, joined to a refresh the search data asks for on the same page
  (`auditRefreshes`, a new piece source `audit`, `PlanInputs.audit`).
  `latestAudit` moved to the audit module.
- A fix marked done is followed in the search data for 28 days: its
  pages' visits and showings in the 28 days before it was sent and the
  first 28 days wholly after it landed, from the audits on file
  (`fixWatches`). `answerkit proof` has a section on fixes and what
  moved, says when a change is within chance, and lists a clear fall in
  visits under what didn't work; `answerkit fixes` says how many are
  being watched.
- What a browser sees, when it differs: with Chrome, Edge or Chromium on
  the computer (none is shipped), `answerkit audit` and the scheduled
  audit read up to five pages that look drawn by JavaScript, then key
  pages with under 300 words in their HTML, headless in a profile of
  their own, and count the words a person sees. A page that shows at
  least twice the words and 150 more needs JavaScript for its content
  ("AI crawlers get 0 words of this page; a person gets 901"); one the
  HTML alone called empty but the browser shows the same is taken off
  that finding. The report has a "What a browser sees" table;
  `answerkit doctor` says which browser it found. `ANSWERKIT_BROWSER`
  names one, or `none`. `runAudit` takes `render` (a function that
  draws a page) or `useBrowser`; `AuditResult.browser`, `findBrowser`,
  `browserRenderer`.
- A page's facts now carry its images, share picture, its own scripts and
  stylesheets, h2 and h3 headings, tables, dates, author, prices, opening
  lines and a similarity hash of its text (`simhash`, for near-copies);
  pages kept from a crawl by an earlier version are read again in full
  (`FACTS_VERSION`). `runAudit` takes `outgoing` (how many outside
  links to check; none with a fake fetcher) and `clock`.
- `answerkit llms` writes the site's llms.txt (llmstxt.org) from what the
  kit knows and nothing else: the name and summary from profile.yaml; the
  sourced facts in facts.md, those the latest reviewed check found AI
  getting wrong first (never the rules, nor anything unknown or to
  confirm); then every page of the latest crawl that is meant for a
  reader, in sections by what it is for (products and services, pricing,
  who it's for, customers, comparisons, questions, about, help, articles,
  a folder of three or more pages, more pages), most visited first (Search
  Console's visits and AI citations, else links in), each described by its
  own description, or its opening when several pages share one (a policy
  page only by its own description: its opening is small print). Policies
  and the long tail go under "Optional"; sign-in, cart, search, tag and
  noindex pages are left out. A page the kit published is listed from its
  draft before any crawl reads it. `llms/notes.md` holds the owner's own
  words, put in as written. It checks the format's rules, that every link
  answers (pages the crawl read count; the rest are asked) and that every
  number, price and year traces to its page or facts.md, and writes
  `llms/llms.txt`, `llms/sources.json` and `llms/report.md` (where each
  line comes from, and what changed since last time). Free; `--offline`
  skips the links.
- The doors for agents, found and checked by the audit: an A2A agent card
  (`/.well-known/agent-card.json`, or an older draft's `agent.json`), an
  AI catalog (`/.well-known/ai-catalog.json`) and the MCP server cards and
  agent cards it lists, an API catalog (RFC 9727, `/.well-known/api-catalog`)
  and the OpenAPI files it names, an agent-skills index, OpenAPI at its
  usual addresses or wherever the site links to one, an MCP endpoint's card
  at `<endpoint>/server-card`, a docs site's own llms.txt, and API,
  developer and MCP pages in the crawl. Each must answer and hold the
  fields that make it what it says; a page that answers every address
  isn't taken for one. What the owner lists under `for_agents` in
  profile.yaml (new, optional; asked at setup) is checked the same way,
  and the site's repository, when `publish.repo` names it, is read for an
  MCP library, an OpenAPI file or a skills folder. The doors that answer go
  in llms.txt under "For agents and developers"; a site with none gets no
  such section. Two new findings: `agent-door-unlinked` (one nothing on
  the site, its llms.txt or a catalog points to) and `agent-door-unlisted`
  (one the repository has but the site never names). The report has a new
  section, "Files for AI and agents", with the live llms.txt too.
  `runAudit` takes `agentFiles` (on for a real site; off with a fake
  fetcher unless asked), `declaredDoors` and `repo`.
- `answerkit llms` also writes `llms/llms-full.txt`: the pages llms.txt
  lists outside "Optional", in its order, each under its name and address
  with its main content as Markdown (navigation, scripts and forms left
  out; nothing added), the kit's own pieces from their drafts; at most 40
  pages and 400 kB. And `llms/robots.txt`: the site's robots.txt as it is,
  with the kit's lines in one block at the end that a later run replaces:
  the AI crawlers that read pages to answer people and those that gather
  pages for training, each allowed or not as the owner chose (the site's
  own rules for everyone kept for the allowed ones), the same choice as a
  `Content-Signal` line, and a line pointing to the llms files. The choice
  is `llms: ai_answers` and `ai_training` in answerkit.yaml (new), asked at
  setup and never assumed: until both are set, no crawler is named. Search
  engines are never touched, and a crawler the file already names is left
  as the owner set it.
- A static page the kit publishes has its Markdown copy beside it
  (`index.md`, the draft that passed the editor) and names it in its head
  (`<link rel="alternate" type="text/markdown">`), as llmstxt.org
  suggests.
- llms.txt keeps itself current. The daily run rebuilds it when there's a
  crawl and no file yet, after a newer crawl, and once a published piece
  is live that it doesn't list (a new `llms` step, free).
  `answerkit llms --send` (and the run, when `publish: repo:` is set)
  sends llms.txt, llms-full.txt and the kit's robots.txt lines to the
  site's repository, in the folder it serves at its root (`public/`,
  `static/`, the root for Jekyll, the static site's folder). They go as a
  draft pull request on `answerkit/llms`. The kit rebuilds that branch
  from the base each time, so it holds one commit, and leaves it alone
  once someone else commits to it. With `llms: send: auto` they're
  committed onto the base branch and pushed instead, falling back to the
  pull request if the push is refused. `send: off` keeps them in the
  workspace. Nothing is sent when the site makes its own llms.txt (a
  Next.js, Astro, SvelteKit, Remix or Nuxt route, or a plugin), when the
  file breaks the format's rules or a link doesn't answer, or when the
  repository already has it as written. robots.txt is sent only where the
  repository keeps it as a file. Without a repository, `llms/report.md`
  says where to put the file: a host's file manager, Webflow's SEO
  settings, a Shopify theme template, Wix's llms.txt setting (pasting
  over Wix's own stops Wix updating it) or Framer's hosted files.
- llms.txt made by the site itself. On a Next.js site (the app folder)
  or an Astro site whose posts are Markdown files in its repository, the
  pull request adds `answerkit/llms.mjs` (a small module with no
  dependencies) and three routes. Each time the site is built they make
  llms.txt, llms-full.txt and a Markdown copy of every post from the
  posts as they are, so a new post is listed, with its copy at its
  address plus `.md`, without the kit. On Next.js, `next.config` gets
  the rewrites for the copies (also served when a request asks for
  Markdown); where it already has rewrites, the pull request gives the
  lines to add. The part only the kit knows (the summary, the facts, the
  key pages, the doors for agents) is `answerkit/llms.json`, with the
  key pages' text in `answerkit/llms-full.md`; from then on the kit
  sends only those, as before. The posts' folder is found in the
  repository, and their addresses from the crawl (pages named like the
  files) or else from the site's routes. The routes always go by pull
  request, even with `send: auto`. A static `public/llms.txt` is taken
  out, since it would clash with the route. `llms: live: no` keeps the
  copy instead. Other sites keep the copy.
- llms.txt on WordPress, made by the site. The Answerkit llms.txt plugin
  (`wordpress/answerkit-llms` in this repository, MIT like the kit)
  serves llms.txt, llms-full.txt and a Markdown copy of every published
  post and page (its address plus `.md`, also served when a request asks
  for Markdown) from the site's live content, so a new post is listed as
  it's published. Without the kit it lists the site's posts and pages
  under its name and tagline. With `publish: wordpress:` set,
  `npx answerkit llms --send` sends it the kit's part (the summary, the
  facts, the key pages, the doors for agents) through the REST API and
  the application password the site's connection already has, and only
  when that part changed. The plugin keeps one option and nothing else;
  deleting it deletes that option. Where Yoast SEO or Rank Math makes
  llms.txt, the plugin leaves that file to it and serves the rest. The
  daily run sends the kit's part only with `llms: send: auto`, since
  WordPress has no pull request to ask with.
- The audit names the SEO plugin that made a site's llms.txt (Yoast SEO,
  Rank Math and others, from the line they sign it with), and its fixes
  say where that plugin's llms.txt settings are, or to hand the file to
  the Answerkit plugin.
- `npx answerkit llms` reads the workspace's `.env`, as the other
  commands do, so `--send` finds GITHUB_TOKEN (and the WordPress sign-in)
  there. A run given sign-ins by whoever runs the kit uses only those for
  llms.txt too.
- The audit checks the live llms.txt. `llms-missing` is a suggestion,
  with no effect on the score. `llms-format` covers the format's rules.
  `llms-dead-links` lists the site's own links that don't answer (those
  the crawl didn't read are fetched, at most 20). `llms-stale` lists
  links to addresses that moved, are noindex or name another canonical,
  and the pages a buyer's question lands on that it leaves out: the best
  three of each kind (prices, what's sold, comparisons, questions and
  answers, results, who it's for), and pieces published with the kit.
  `llms-disagrees` lists prices in the file that facts.md doesn't have.
  Their fix is to run `answerkit llms`, shown with the file as it would
  be today.
- Measured, not promised. The crawler report (`answerkit crawlers`) has
  a new section, "Files for AI and agents". It counts who fetched
  /llms.txt, /llms-full.txt and the Markdown copies (*.md), from any user
  agent, by name: a crawler, a tool such as curl or python-requests, or
  browsers and others. `answerkit llms --answer-test` puts the buyer
  questions (25 at most) to a model given only the llms.txt
  (gpt-5.6-luna by default, `--model` to choose). Rules, not another
  model, score each answer: answered from the file or not, the business
  named or not, every number in the file, prices as facts.md has them.
  It quotes first; `--yes` runs it within the caps (a few cents). The
  answers and the questions the file doesn't answer go in
  `llms/answer-test.md`. Its summary goes in `llms/report.md`, which
  says when the file has changed since the test. The spending counts
  against the monthly cap.
- `audit: pages:` in answerkit.yaml sets how many pages the audit's crawl
  reads (1 to 5000; 500 by default), in the daily run and in `answerkit
  audit`, where `--pages` still overrides it.
- For a service running the kit for other people's sites, `runScheduled`
  takes `publicOnly` (and `auditSite` and `refreshLlms` take it too): a
  site on this computer, or on a port other than 80 and 443, is refused
  before any request; a private address is refused at every request and
  redirect; and no browser is used, since its own requests can't be
  checked.
- A run with a time budget (`runScheduled`'s `deadline`, for a service
  whose runs must end in time) stops the audit's crawl before it, keeps
  it as `crawl/unfinished.jsonl`, and the next run, whatever its day,
  carries on from it: the pages already read are taken as read, without
  asking again, and the audit is made once the crawl is whole. With too
  little time left, the audit and llms.txt wait for the next run. An
  unfinished crawl is never packed in a bundle, and one over a week old
  is started again. `crawlSite` and `auditSite` take it as `carryOn`.
- The HTML report is a dashboard. It covers the days up to the check (28
  by default) with every check in them pooled, and compares them with the
  days before on the same questions and assistants only, so a question
  added since doesn't move the figures. Its measures, for you and each
  tracked competitor: named in (visibility), share of voice (your
  mentions out of all tracked brands' mentions, each brand once per
  answer), average position among the brands an answer names, first
  place, recommended, and your own site cited. Each change says whether
  it is more than the usual variation, as before. Questions with your
  name in them are left out of the figures, unless every question has it.
- What the dashboard shows: what to do next (up to 10 items from the fix
  list, the content plan, questions no page covers, sites where
  competitors are named and you aren't, and wrong statements, each with
  the evidence and its command); the figures with sparklines; your
  visibility over the checks against your competitors', with fixes and
  published pieces marked; the brands, tracked and found in answers;
  questions against assistants, where each question opens to its
  answers, the brands in them marked; the sites and pages AI relies on,
  the pages ChatGPT read and the searches behind the answers; what was
  done and how it moved. A part with nothing in it says so in one line.
- The page works with scripts blocked and makes no request: charts are
  SVG drawn when the report is written, the Geist font is in the page,
  and the page's Content-Security-Policy allows only its own short
  script, which sorts tables and filters questions. Answers are shown as
  escaped text; a link in an answer shows its words, the address in a
  tooltip. Printed, the first page is the summary.
- `answerkit report` takes `--period <days>` (1 to 366), `--assistant
  <key>` and `--intent <intent>`, which add to the file names
  (`<check>-90d-openai-luna-web.html`); `--summary`, which also writes a
  one-page summary for email (no fonts, no script); and `--csv`, which
  writes the answers, brands, questions, sources and searches as CSV
  (UTF-8 with a byte-order mark, a cell that a spreadsheet would read as
  a formula marked as text). `--json` includes `dashboard`. The Markdown
  report keeps its sections and adds the period's figures, what to do
  next, the brands, the grid, and the sources and searches.
- For code: `loadView` takes the period and filter, and `ReportView` has
  `dashboard`. `buildDashboard`, `dashboardHtml`, `summaryHtml`,
  `dashboardCsv` and `loadAnswerRows` are exported from
  `@answerkit/core`. The check's own report (`report`) and its numbers
  are unchanged.
- The re-checks of published pieces are brought up to date before the
  report is written, by `answerkit report` and by the daily run, so the
  report's "what was done" sees their latest results.
- Tracking reads the whole answer. The reading of each answer (reading 2)
  adds, for you and each tracked competitor, the tone (favourable,
  neutral, unfavourable or mixed) and up to four points made, each with
  its theme and the answer's own words. The report gains Sentiment (the
  favourable share of the answers that judge you, neutral left out) and
  "What the answers say about you" and about each competitor. The newest
  reading of an answer is the one counted.
- `answerkit reparse [check...]` reads stored answers again for the new
  reading: the reading call alone, nothing asked again, quoted first and
  within the caps (`--yes` to spend, `--all` to read every answer again).
- The pages the answers cite are read after each check (the 50 cited
  most, free, one request at a time per site; kept a month in
  `sources/cited/`, not committed; a refusal is kept, a failure tried
  again the next day). `answerkit gaps` reads them on demand.
- Each cited site and page has a kind (sites: yours, a competitor's,
  another company's, reviews and directories, forums, news, reference,
  social, education, other; pages: home, product, pricing, comparison,
  "best of" list, alternatives, review, discussion, how-to, article,
  documentation), read by rules. `answerkit kind <address> <kind>`
  corrects one, kept in `tracking.yaml` for every report.
- "Where competitors are named and you aren't": cited pages that name a
  competitor and not you, by gap score (the competitors named in the
  answers citing the page that don't name you, added up), each with its
  move: get listed, answer in the thread, pitch the writer, correct the
  entry, or write the better page. The leading ones go to what to do
  next; app stores' one-app pages, documentation and price lists aren't
  proposed as places to be named.
- The searches behind the answers are joined to your site: your site
  cited, Google shows you (Search Console), you have a page Google
  doesn't show for it (the audit's crawl), or nothing yet. A search run
  twice or more where you have nothing goes to what to do next.
- Wrong statements are proposed by rules: a price, number or product
  name said about you that `facts.md` doesn't have, or has differently,
  with the cited page it probably came from. `answerkit statements`
  lists them; `--add <n>` confirms one into the check's
  `statements.yaml`, `--reject <n>` remembers it as right.
- `answerkit competitors` lists brands recommended in two answers or more
  that aren't tracked, with their other spellings, and spellings that
  look like a tracked brand. `--add "Name"` adds one to competitors.yaml,
  `--alias "Spelling"` adds a spelling, `--reject "Name"` (or `"A = B"`)
  remembers the answer in `tracking.yaml`.
- `market:` in answerkit.yaml (a country, and a region, city and language
  if wanted) is where the questions are asked from: ChatGPT's web search,
  and Perplexity's and Claude's through OpenRouter, take it as the
  searcher's location; Gemini doesn't. The check and each answer asked
  with it keep it.
- `topic` and `tags` on questions in questions.yaml: the report shows the
  rate per topic and groups the grid by topic; `answerkit report
  --topic <topic>` and `--tag <tag>` report on one. Past checks gain them
  by the question's text.
- The CSVs gain columns at the end: the answers' topic, tags and your
  tone; the brands' sentiment; the sources' site and page kinds, the
  brands a page names, its gap score and move; the searches' state for
  your site. Words from answers and web pages in the Markdown report are
  written as text, so markup or links in them do nothing.
- Alerts: your visibility fell, a competitor rose, your site no longer
  cited for a question where it was, a new site among the five cited
  most, a new wrong statement. Only past the usual variation, on the same
  questions and assistants, and once: the next report doesn't raise it
  again. They open the report ("New since the last check", with what
  changed at the same time) and are logged by the daily run, and
  `answerkit status` shows them. `alerts: false` in answerkit.yaml turns
  them off.
- "Questions that moved" in the report: each question whose rate changed
  past the usual variation, with the evidence the answers give (pages
  newly cited or no longer cited, brands newly recommended or no longer,
  your pages that went live, an assistant's model that changed), or "the
  cause isn't visible in the answers". A model change is marked on the
  trend line.
- `answerkit questions` proposes questions worth adding, each with its
  evidence: what the assistants searched, question-shaped Google
  searches (with their real impressions from Search Console), the
  competitors named most ("alternatives to X", "X or you") and intents or
  topics with too few questions. And questions worth pausing: eight weeks
  of answers that never name you, or always do, on every assistant.
  Nothing changes without a yes: `--add <n>` (with what a check and a
  month then cost), `--pause <n>`, and `--reject <n>` or `--keep <n>`,
  remembered in `tracking.yaml` (`not_questions`, `keep_asking`). The
  report lists the same proposals.
- `answerkit schedule` prices tracking a month at its pace and daily,
  against the monthly cap. `--track daily` (or days such as
  `monday,thursday`) quotes it first and changes only the `track:` line
  of answerkit.yaml, with `--yes`.
- A comparison, an alternatives page or a "best for" guide must present
  the business itself: the editor's new check fails one when the fact
  base has fewer than three sourced facts, when the business has no
  section of its own (a title naming it doesn't count), or when the draft
  says the business can't be assessed or recommended. Such a page is
  written to get the business named; without its facts it recommended the
  competitors and left the business out. The three formats say so to the
  writer, and their headers carry `compares: true`, which a format of
  your own can set too.
- The daily run doesn't write a page that compares while the fact base is
  too thin to pass that check: it says the page waits for facts, writes
  the day's other pieces instead, and writes it once the facts are there.
- The editor's opening check names the question's words that the opening
  leaves out, as written ("bookkeeping", "cost"), instead of listing the
  short forms it compares ("bookkeep, onlin").
- Plan titles write brand names the way the brand files do: a topic found
  as "savvycal vs cal.com" is planned as "SavvyCal vs Cal.com".
- For a service running the kit for other people: `loadView(..., {
  commands: false })` draws the report and its summary without the kit's
  commands (`npx answerkit ...`), for readers who never type them; and
  `runScheduled`'s `citedPages` sets how many cited pages are read after
  a check (50 by default, 0 for none).
- The owner's own hand on the plan. `answerkit plan --add "a topic"`
  adds a topic of theirs as a new page: it ranks above what the evidence
  finds, so it's written on the next writing day with room, plan refreshes
  keep it until it's dismissed, and plan.md marks it "added by you". The
  same topic twice isn't added twice. `answerkit plan <piece> --next`
  fixes a planned piece to the next writing day; on a day with more due
  than the pace allows, a fixed piece is written first. `answerkit plan
  --pace 3 --days tuesday,friday` sets `content: per_week` and `days` in
  answerkit.yaml, changing only those lines (comments and the rest of the
  file stay as they were), and re-dates the plan; it says when the daily
  run doesn't run on those days (`schedule: write`).
- The owner's own hand on a draft. `answerkit edit <piece> --by-hand`
  (or `--from <file>` for the whole draft) checks a draft a person
  changed and keeps the version marked as theirs (`"by": "person"` in
  versions.json, and in the log). It waits for review if it passes the
  editor, and stays being written if not; the daily run doesn't write
  over it. `--answers 1,3` ticks the comments the change answers.
  `answerkit comment <piece> --done 2 "kept as it is"` ticks one by hand.
- For a service changing a workspace for its owner: `saveEdit`,
  `answerComment`, `addTopic`, `writeNext`, `setPace` and
  `setSettingText` (one setting in answerkit.yaml, the rest of the file
  kept) do what the commands do, so the workspace ends up the same
  whichever was used.
- Taking up what tracking proposes is in `@answerkit/core` too:
  `addCompetitor`, `addAlias`, `addQuestion`, `pauseQuestion` and
  `confirmStatement` write what `answerkit competitors --add` and
  `--alias`, `questions --add` and `--pause`, and `statements --add` write,
  keep the file's comments, and refuse (`ProposalError`) without writing
  anything. `takeBack` removes an answer from tracking.yaml
  (`not_competitors`, `not_aliases`, `not_wrong`, `not_questions`,
  `keep_asking`) so it can be proposed again, and `clearKind` removes a
  kind set for a site or a page. Confirming a statement twice, or a
  spelling a brand has already, leaves the file as it is and says so.
- An answer to what tracking proposes can be taken back:
  `answerkit competitors --undo "Name"` (or `"A = B"` for two spellings),
  `questions --undo "<the question>"` (a `--reject` or a `--keep`),
  `statements --undo "<what was said>"`, and `kind <address> --clear`,
  which gives the site or page back to the kit's own reading. Each says
  when there was nothing to take back.
- The fix list by hand: `answerkit fixes --done <id>` marks one done
  until an audit newer than the list says otherwise. One that no longer
  finds it confirms it (`confirmedAt` in fixes.json); one that still
  does opens it again and says when (`reopenedAt`). `--open <id>`
  brings back one dismissed, `--make <id>` makes the fix named as
  `--next` makes the next, and an id's first letters will do when only
  one fix starts with them (`fixesMatching`). `setFixStatus` takes the
  exact id.
- For a screen of the site's health: `auditHistory` (every audit on
  file, oldest first, with its score and counts), `llmsStatus` (when
  llms.txt was written, why it's due, its links, and whether the site
  serves that very file, without rebuilding anything), the crawl's
  progress (`onPage` in `auditSite`, `onAuditPage` in the run),
  `REPOSITORY_FIXES` (the findings a fix can change in the site's
  repository), and `makeFix`'s `repo` for a checkout of its own.
- `runScheduled`'s `only` runs some parts of the day's run alone (the
  audit, say, for a "check again"); the schedule still decides what's
  due, and the day's run doesn't do a part again.
- The scheduled run's audit reads Search Console as `answerkit audit`
  does: the property `search_console` names, when there's a Google
  service account to read it with. Until now only the command's audit
  had each page's clicks and Google's index check, so a fix done through
  the daily run never got its 28 days before and after. Without a
  service account the run's step says Search Console was left out.
- `runScheduled`'s `onProgress` says what the run is doing as it goes:
  each part as it starts (with its piece, for the writing), a check's
  answers as they come in (done of total, from `processCheck`'s own
  `onProgress`) and the audit's pages as they're read. For a screen
  that shows a first run working, or a scheduler's log.
- `answerkit facts` lists the fact base numbered, with each fact's
  source, and adds (`--add "..." --section <name> --source "..."`),
  corrects (`--change <n>`, its words or where it came from) or takes out
  (`--remove <n>`) a fact without opening facts.md. A fact goes at the end
  of its section's list, a section that isn't there is made at the end of
  the file, and nothing else in the file moves (explanations, examples,
  code blocks, line endings). Every fact keeps a source, or is marked
  `--unknown` or `--to-confirm`; "Never claim" items need none. The same
  writers are exported (`addFact`, `changeFact`, `removeFact`); a fact is
  changed only while it is still on the line it was read from.
- `resumeQuestion` asks a paused question again, `rewordQuestion` words
  one differently (its intent, topic and tags kept; the new wording starts
  a history of its own) and `removeCompetitor` stops tracking a brand,
  each keeping the file's comments, beside `pauseQuestion` and
  `addCompetitor`, whose new `source` says why a brand someone added
  by hand is on the list (`proposed by tracking` otherwise, as before).
- `answerkit connect`'s message for a code that doesn't look right, and
  docs/hosted.md, say where a Growth Avenue account now gives the code:
  the first step of getting started, or Settings → Workspace.
- `latestProof` reads the newest proof `saveProof` wrote (`proof/<date>.json`)
  without working it out again, for a screen that shows it.
- `removeFromWordPress` and `removeFromWebflow` take a draft back out (a
  test draft, once it has shown the connection works); one already gone
  is no error.
- Fixed: a fix marked done by hand (`fixes --done`) was open again the
  next time the list was read (`answerkit fixes`, a fix made, the daily
  run), while the audit was still the same one.
- The report's figures add First place: the share of answers that name
  you first, beside Position, with its change and its line over the
  checks (the brands table had it already).
- For a screen that draws the report itself: the headline as text
  (`headlineParts`, your rate the one run marked), each thing to do with
  what it's about (`target`: a fix, the audit, a piece, a question, a
  cited page, a site, a search or a statement), and an answer as runs of
  its own text with the names marked (`answerParts`, from
  `answerMarkers`), the same runs the report's page draws.
- Fixed: a brand named just before a semicolon ("Matomo; Umami…") is
  marked in the report's answers, as it is anywhere else.
- Fixed: a report drawn for one topic or tag (`--topic`, `--tag`) says
  so, in the line under its title and in how it was measured, as one
  drawn for an assistant or an intent already did.
- Fixed: tracking days closer than four days apart (daily, or Monday and
  Thursday) each get their check. A check in the last four days skipped
  the next tracking day, so `track: daily` checked about twice a week.
- Fixed: the audit's requests refuse a private address written as
  numbers (`http://10.0.0.5/`, `http://[::ffff:7f00:1]/`), in a link or
  a redirect. Only names were checked, as they resolve; an address in
  numbers is never looked up, so it went through. Private addresses also
  include IPv6 written as a web address writes it, and every IPv6
  address outside the global range.
- Fixed: an audit that stopped at its page limit no longer calls a page
  an orphan, since the pages linking to it may not have been read.
- Fixed: Search Console is asked only about pages meant to be indexed, so
  a login page the site marks noindex is no longer listed as missing from
  Google ("Google hasn't indexed some of the site's pages", no longer "key
  pages"). With Search Console connected but no visits yet, the order says
  so instead of "no search data". What is at stake for a group of pages
  counts the links among them ("are linked from 13 pages on the site"),
  not only links from outside the group, which made a group that is most
  of the site read "aren't linked from other pages".
- Fixed: a site reached through a redirect from the address typed
  (example.com to www.example.com) no longer reports its sitemap and its
  links to the home page as redirecting. Finding details name the host
  when an address is on another one.

- Brands are found in any script. A name's key keeps the letters of every
  script, so an Arabic, Chinese, Japanese or Cyrillic brand has a key of
  its own (they all shared an empty one: dropped from the reading's list,
  and in reports each tracked one was credited with the others' mentions). Arabic vowel marks, the stretching mark and the usual
  ways of typing one letter count as one spelling. The keys of names in
  Latin letters are unchanged. The text search matches whole words in
  scripts that have them, with what Arabic writes onto the front of a
  word: "سلة" is found in "وسلة" and not in "سلسلة".
- Reading 3: each answer's reading is told what your brand is
  (profile.yaml's summary) and each brand's site, and says which tracked
  brand a name means. Another company of the same name isn't counted, nor
  a brand the answer only says it knows nothing about. A brand named by
  its own web address alone is.
- A name found in the text that the reading didn't list is checked before
  it counts: one small call an answer that has any, yours and your
  competitors' together, written down first like every paid call. "The
  notion that tools matter" no longer names Notion. Grammatical forms
  ("Тильду", "الجرير") and a name found only inside a longer one
  ("Mercury Insurance") are checked the same way, and a brand the reading
  took from the question, not from the answer, doesn't count. Each answer in
  `mentions.jsonl` says how each brand was `found`: `listed`, `checked`,
  `unsure` or `rejected`; the last two don't count, and the report says
  how many possible mentions it left out. If the check can't be made the
  names stay unsure, and `reparse` offers the answer again.
- What this changes in a report: nothing for answers already read, except
  for brands whose name is in a script other than Latin: each now has its
  own mentions, and isn't counted inside a longer word. For new answers, and old ones after
  `answerkit reparse` (quoted first), rates can fall where a common word
  or another company was counted.
- A spelling the reading takes for a tracked brand that isn't on file
  ("نوشن" for Notion) is proposed as an alias, not counted until you agree.
- `processCheck` and `reparse` take `check`, beside `extract`, for a
  caller with its own reading; without it, names found only in the text
  stay unsure. `extractionUsd(model, "worst")` covers both calls.
- `test/fixtures/labelled/` has answers on public brands in English,
  Arabic, Russian and Japanese with who each one really names, and
  `scripts/labelled.mjs` scores a reading against them: 97.9% precise with
  100% recall, against 50.4% and 99.6% for the reading before (its README
  says how it was made and what it doesn't show).
- Ways of asking are kept apart: in the app (Google's AI answers), the
  API with search, and the model's memory. Every figure that adds answers
  up counts one of them (the app when it was asked, else search, else
  memory), and the others stand beside it. `report --mode` counts another.
  Comparisons, the trend line, re-checks and `answerkit proof` keep to the
  way their baseline counts.
- More measures, from the answers already stored: Google's AI Overviews as
  three rates (shown; naming you when shown; naming you over all
  searches), position among tracked brands, a sentiment score beside the
  favourable share, equal-weight visibility, consistency, and how many of
  the planned answers were collected, failed or wait. In the Markdown, the
  HTML and a new `<check>-measures.csv`, with their definitions; for code,
  `measureRows` and `measuresCsv`. The answers CSV gains `asked_through`.
- Margins count questions, not answers. Answers to one question move
  together, and the old margin took each as independent: with four answers
  a question a day and nothing changed, it called a clear change in 9% to
  52% of simulated periods; the new one in under 5%. With three questions
  or more the margin comes from how differently they moved; with fewer,
  from the quarters of each period. It is never narrower than before.
- A question keeps its identity when it's reworded. `npx answerkit
  questions --reword "<question>" --text "<new words>"` (and
  `rewordQuestion`) writes its `id` and its earlier wordings (`was:`) to
  questions.yaml, so its history, topic and the pieces aimed at it stay
  with it. The id is its first wording's, as checks have always stored it.
  Reports show each wording on its own, with the day it changed, and no
  comparison mixes two: not the figures, a question's own change, the last
  check, re-checks, alerts or `answerkit proof`. A check that has asked a
  question already keeps to that wording; the next new check asks the new
  one.
- A question can have a country of its own (`market:` on it in
  questions.yaml, or `questions --add <n> --country DE`), over the
  workspace's. The same words in two countries are two questions. Google's
  AI answers take it too, by Google's own location code (the country only).
  Each answer says what became of the country (`marketUse`: taken,
  ignored, or none where the assistant has no such setting).
- Reports break down by country and by language when there's more than one
  of either, and `report --country` and `--language` show one. Answers from
  two countries are never paired. The answers and questions CSVs gain the
  question's id, language and country.
- For code: `questionIdOf` (a question's id; `questionId(text)` is still a
  wording's), `seriesKey`, `compareChecks` (two checks, like for like),
  `resultOf`, `askedFrom`; an `Asker` is also given where to ask from.
  Reports of checks made before this read exactly as they did.
- ChatGPT and Gemini as people see them in the app: `chatgpt-app` and
  `gemini-app`, through DataForSEO (optional; about $0.004 an answer).
  ChatGPT's answers bring the searches it ran and every page they gave it,
  cited or not; Gemini's don't say. Pictures are left out of the text, so
  a caption never counts as naming a brand. Once one is asked, a report's
  headline counts the apps, with the API's answers beside them. `doctor`
  proposes them when a DataForSEO login works.
- An assistant asked through its maker's API is named so: "ChatGPT (API)",
  "Claude (API)", and "ChatGPT (API, no search)" from memory. An API's
  answers can differ from what people see in the app. Only names change in
  reports, not a figure.
- Any OpenRouter model can be asked: `openrouter:<maker>/<model>` under
  `assistants:`, with `@memory` at the end to ask it without search. The
  kit has no list price for it, so it needs the most it may charge under
  `price_ceilings:` and isn't asked without one. OpenRouter then refuses
  any host above that price, and the spending caps count with it.
- `doctor` tests every provider whose key or login is set, says what each
  can ask, whether it takes a country and what an answer costs, and says
  when a DataForSEO account still has to be verified.
- For code: a place answers come from is one `Provider` in one file (its
  assistants, keys, costs, how to ask); `registerProvider` adds it.
  `surfaceOf` finds any assistant by key, a named model's too.
- What these change in a report already made: a check that asked both with
  search and from memory (or in the app) no longer adds them up, so its
  counts are of one; and a change on several questions can have a wider
  margin, so fewer are called clear. Every other figure is the same.
- The apps' and Google's questions go through DataForSEO's queue, for
  under half the price ($0.0012 an answer, $0.0018 for an AI Overview;
  $0.004 asked at once). A check posts them first, asks the other
  assistants meanwhile and collects the answers when they're ready,
  usually within a quarter of an hour; `check --live` asks at once. Each
  posting is written down before it's paid for (`posted.jsonl` holds the
  queue's number for it), so a check cut off at any moment is collected
  by the next one and nothing is posted or paid for twice. One that never
  comes is a failed answer, not an answer that names nobody.
  Until its answers are all in, a check isn't the latest one in the
  trend, the plan, a proof or a page's before and after.
- `caps: answers_per_month`: a ceiling on answers beside the ones in
  dollars, checked before anything is sent.
- Several checks a day: `schedule: times: ["07:00", "19:00"]`, or
  `answerkit schedule --times`, which quotes the month first. Each time is
  a check of its own, made once however often the run starts. With `track:
  daily`, a check cut off one day no longer takes the next day's place.
- Reports read a compact copy of each finished check, kept in
  `cache/rows/`, and an answer's text only when they show it: under a
  tenth of the files over a month of daily checks. The stored answers
  aren't touched, and the copies are made again whenever they're missing
  or something changed. A large report is also worked out in about half
  the time. No figure changes.
- The GitHub Actions workflow passes the DataForSEO login on, so the apps
  can be asked there; write it again with `schedule --install github`.
- A question with a % or + in it reaches Google's assistants as written,
  and Google's highlighting no longer shows in their answers as
  "[Highlight start]". Answers already stored keep it.
- For code: a `Provider` can have a `queue`; `processCheck` takes `queue`,
  `settle` and `answersLeft`; `CheckStore.light` gives a check's records
  for reading.
- `runScheduled` takes `newPieces`: the most new pieces a run may write,
  for a service that counts articles by the month. Revisions, fixes and
  sending what's approved go on. With `queue: false` it asks every
  assistant at once instead of waiting for a queue.
- The report's cards for the assistants read through DataForSEO no longer
  carry the setup note about needing an account.
- The portal is here: `apps/web`, the kit in a browser for a team or for
  clients, with its database suites. It has its own licence (AGPL-3.0; the
  kit stays MIT) and its own install, and the packages don't need it.
- A server of your own, for a team or for clients:
  [`docs/self-hosting.md`](docs/self-hosting.md), with a `Dockerfile` and a
  `compose.yaml` (the portal, and its daily job) beside a Supabase project.
  `npm run check:server` says what is missing or set wrong and what to do
  about it, prints no secret and spends nothing. A database on a private
  network with no encryption takes `?sslmode=disable`; everything else is
  always encrypted.
- `npx answerkit open`: the workspace in your browser, on this computer
  alone. Visibility, content, site health and results with the figures the
  report gives, drafts to review and approve, and Settings → Providers,
  where a key typed in goes into the workspace's `.env`, is never shown
  again, and is tested the way `doctor` tests it. `open --demo` shows the
  example workspace, read-only, with no keys. In a folder with no workspace
  it gives the prompt that sets one up. The screens are the portal, fetched
  once a version (about 15 MB, its checksum in the package) into
  `~/.answerkit`; every other command works without them.
- For code: `setEnvValues` writes keys to a `.env` file and leaves every
  other line as it was; `testProvider` tests one provider's key as `doctor`
  does; `runScheduled` takes `auditNow`, an audit whatever the day.

## 0.11.0

A page and a fix a day, Google's AI answers, the proof of what changed,
and moving a workspace to a hosted account.

- `answerkit connect` sends to `/api/kit/connect` at the hosted site's
  root, whatever path the hosted address has, and says the connect code is
  on the account's Setup page. `bundleSecrets` in `@answerkit/core` names
  the files in a bundle that look like they hold a key, by the same test
  `pack` uses, so a service receiving bundles can refuse one before
  writing anything.
- A brand named by one of its aliases, or found by text search alone,
  now counts on its own leaderboard line under its own name, and an
  answer lists each recommended brand once ("Acme" and "Acme Analytics"
  are one line). Reports of past checks recount the same way. The
  portal-parity fixtures were regenerated after the same fix there.
- Questions can be paused (`paused: true` in `questions.yaml`): kept in
  the file and in past checks, skipped by new ones. Doctor says when
  every question is paused, and `answerkit check` stops with the fix.
- `writeProfile`, `writeQuestions` and `writeCompetitors` in
  `@answerkit/core` write the brand files the way the parsers read them,
  each in one step (a crash leaves the old file or the new one).
- `runScheduled` takes `envFile` (null reads no `.env`, so keys come only
  from the environment, for a service that runs the kit for others) and
  `questions` (ask at most that many, the first not paused).
- `signJwt` is exported from `@answerkit/core`, with tests for the
  Google service-account assertion.
- `answerkit revise <piece>` answers the owner's open comments through the
  writing model, within the caps, as scheduled runs do on writing days,
  and ticks each comment with what changed. `commentPiece`,
  `changePiece` and `revisePiece` in `@answerkit/core` are what
  `comment`, `plan <piece> --status` and `revise` do, for tools that work
  on a workspace for its owner. Fixed: the writing model was given a
  comment with part of its time still in front of it ("00, on v2: ...").
- `publishPiece` takes `credentials` (a GitHub token, a WordPress user and
  application password, a Webflow token) and `repo.format`; when given,
  they are the only sign-ins used and the environment isn't read for them,
  for a service that publishes for many sites. `runScheduled` takes the
  same as `publish`, for what it sends on writing days. Sign-ins are
  never written into the workspace.
- `runScheduled` takes `firstPieceToday`: when the run makes the
  workspace's first plan on a writing day, its best piece is written that
  day instead of from the next writing day, so a new workspace has a draft
  after its first run. Later plans keep their days, and without it nothing
  changes.
- `answerkit proof` writes what changed since the baseline: the first
  counted check against the latest, by assistant and question, each
  published page's questions before and at its re-checks with a verdict,
  the audit then and now, what it all cost, and a list of what didn't
  work. A change within the usual variation for its samples counts as no
  change.
- `track: [rechecks]` in `answerkit.yaml` runs the check only on the days
  a published page's re-check falls due, instead of every week (it can be
  combined with weekdays). `answerkit status` shows the next re-check.
- New skill, answerkit-proof, with a case study template that keeps
  clients anonymous unless they've agreed to be named.
- Nothing in the kit needs a paid data account. New topics come from
  Google's search suggestions (free, no key, kept a week), the searches
  Search Console shows the site for (with the page that ranked) and
  "X alternatives" and "brand vs X" for the competitors AI recommends.
  The writing model picks what buyers would search (a few cents; simple
  rules without a key), and each topic says where its evidence comes
  from, in words, with no invented numbers. A DataForSEO login, if you
  have one, adds search volumes and difficulty. `or-gemini-web` is now
  labelled as what it is: Google's Gemini answering from Google Search.
  Two topics now differ when one says "best" or "vs" and the other doesn't.
- Optional, for those with a DataForSEO account: Google's AI answers
  (stage A13) as two more assistants,
  `google-ai-overview` (the AI Overview above Google's results; when
  Google shows none, it counts as not naming anyone, and the report says
  for how many searches it showed one) and `google-ai-mode`. About $0.004
  a question each, from where `keywords: location` and `language` say.
  Doctor checks the DataForSEO login and balance when one is chosen.
- The way up (stage A12): one line offering hosting on Growth Avenue at
  four moments only (missing keys in `doctor`, `schedule --install`, a
  check stopping at its cap, the report's footer), with where it came
  from in the link; `offers: false` turns it off; silent until hosted
  plans exist. `answerkit connect` sends the workspace to a hosted
  account (never `.env`, key files or the cache; refused if a file looks
  like it holds a key); `pack` and `unpack` make and restore the same
  bundle, checking every name and checksum. See docs/hosted.md.
- A daily pace (stage A11): `daily` for every day in `content: days` and
  the schedule; `per_week` up to 21.
- Topics that don't run out: `answerkit topics` adds topics people search
  for, none repeating a buyer question, a planned piece, a page the site
  has or a topic found before; a topic the site already ranks for becomes
  a refresh.
  Scheduled writing days do it by themselves when the plan runs low.
- A fix a day: `answerkit fixes` turns the audit into a queue and makes
  the next fix (plain steps with the exact change, or a draft pull
  request for robots.txt and sitemap.xml on a static site);
  `schedule: fix` and `audit` days run it and mark fixes done.
- Images: a cover drawn in the site's colours and a chart for each table
  of numbers, with alt text (`answerkit images`, and after each draft on
  a schedule); static pages carry them.
- `format: html` for the repository target: a static page
  (`public/<slug>/index.html`) with its title, description, canonical
  address and structured data, for sites without a Markdown blog, such as
  single-page apps whose content AI crawlers can't read.

## 0.10.0

Packaging: from one pasted prompt to a first report.

- `setup.md`: the file the one-prompt setup sends a coding agent to. It
  checks Node.js, runs Answerkit from npm or, until it's published
  there, from the GitHub release, creates the workspace, copies the kit,
  and ends with the site audit and the first AI visibility report.
- `answerkit kit` copies the kit (kit.md and its skills) that matches the
  installed version into the workspace's `kit/` folder; `--claude` also
  puts the skills where Claude Code finds them. Doctor warns when the copy
  is from another release.
- A schedule installed from npx runs the same version from npm or, before
  it's there, from the GitHub release.
- Releases: a tag runs the tests, packs both packages, checks them on a
  clean machine, attaches them to a GitHub release, and publishes to npm
  when a token is set. `scripts/release-check.mjs` keeps versions, the
  changelog and the setup file in step.
- Docs in `docs/`: getting started on Windows and macOS, what things
  cost, troubleshooting, and every command.
- An example workspace from a real brand: `examples/plausible/`.

## 0.9.0

Optional add-ons, each off until set up: keyword data from DataForSEO
(`answerkit keywords`), AI visits from Google Analytics and Bing Webmaster
Tools in each check's report, an AI crawler report from access logs that
verifies crawlers against their published addresses (`answerkit
crawlers`), and an assistant connector over the Model Context Protocol
(`answerkit mcp`). Scheduled checks now include Search Console too.

## 0.8.0

Running unattended: `answerkit run` does what's due each day (the weekly
check, then planning, research, writing through the API when no agent is
present, revisions from comments, and sending approved pieces as drafts),
within the caps and logged. `answerkit schedule` installs it in Task
Scheduler, launchd, cron or GitHub Actions; `answerkit status` shows what
it did and what's waiting for the owner.

## 0.7.0

Publishing: approved pieces go out as drafts to a repository (a branch and
a draft pull request), WordPress, Webflow or a Word document, never live.
Re-checks at two, four and eight weeks show the numbers before and after.

## 0.6.0

Writing: drafts from research packs and the fact base, an automatic
editor that traces every claim to `facts.md`, revisions from the owner's
comments with every version kept, and patches for pages already live.

## 0.5.0

The content plan: a ranked, dated queue from the latest check, Search
Console and changed facts, with a research pack per piece.

## 0.4.0

The site audit: what search engines and AI crawlers can read, every page's
basics and structured data, an ordered fix list and a readiness score.

## 0.3.0

Tracking: the weekly check of what AI assistants say, within spending
caps, resumable without asking anything twice; Markdown and HTML reports.

## 0.2.0

Setup: learn from the website, draft the brand files, interview the owner,
keep evidence, export the fact base.

## 0.1.0

The skeleton: the kit layout, `answerkit init` and `doctor`, the workspace
file formats, and the Growth Avenue look.
