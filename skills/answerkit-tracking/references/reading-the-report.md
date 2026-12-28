# Reading the report

`npx answerkit report` writes `answerkit/reports/<check>.md` and a
self-contained `.html` dashboard. `--json` gives you the numbers
directly: `report` for the check itself, `dashboard` for the period.

The dashboard pools every check in the 28 days up to the check
(`--period` to change it) and compares them with the 28 days before, on
the questions and assistants asked in both. Questions with the
business's name in them are left out of its figures, unless all are.
Its measures, for the business and each competitor:

- **Visibility**: answers that name the brand, out of all answers.
- **Share of voice**: the brand's mentions out of all tracked brands'
  mentions, each brand counted once per answer.
- **Position**: where the brand comes among the brands an answer names,
  from 1, averaged over the answers that name it. Lower is better.
- **First place**: answers that name the brand first.
- **Recommended**: answers that present it as something to hire or buy.
- **Your site cited**: answers citing one of the business's domains.
- **Sentiment**: of the answers that judge the brand (favourable,
  unfavourable or mixed), the share that are favourable, 0 to 100.
  Neutral answers are left out. Only answers read for tone count: older
  checks need `npx answerkit reparse`, and the figure says how many were.

**One way of asking at a time.** An assistant is asked in the app (what
people see: Google's AI answers), through the API with search, or from
the model's memory. The figures count one: the app when it was asked,
else the API with search, else memory. The others stand beside it under
"Ways of asking", each with its own rate; never add two up, and never
give one as the other. `--mode search` draws the report for another.

"More measures", under By assistant, looks at the same answers in other
ways, each with its count:

- **Position among tracked brands**: the same place, counting only the
  business and its competitors.
- **Sentiment score**: 100 for a favourable answer, 50 for a neutral or
  mixed one, 0 for an unfavourable one, averaged over the answers that
  name the brand. Not the same number as Sentiment; say which one it is.
- **Equal-weight visibility**: each question on each assistant counting
  once. When it differs much from Visibility, some were asked more.
- **Consistency**: of the questions asked more than once on an
  assistant, the share whose answers all agree on naming the business.
- **Google's AI Overviews**: how often Google shows one, how often it
  names the business when it does, and how often over all searches.
- **Answers collected**: planned, collected, failed and waiting for each
  assistant, and the day of its newest answer. Look here first when a
  number seems odd.

`--csv` writes them all to `<check>-measures.csv`.

Its first part, "What to do next", lists what the kit found worth doing,
biggest first, each with the evidence and the command; use it for step 5
below. In the questions grid, each question opens to its answers.

Above it, **New since the last check** lists the alerts, only when there
are any: the business's visibility fell, a competitor rose, its site is
no longer cited for a question where it was, a new site among the five
cited most, or a new wrong statement. Each is past the usual variation
on the same questions and assistants, and is shown once: the next report
doesn't repeat it unless it happens again. "Changed at the same time"
lists what the answers show moved with it (an assistant's model, a page
newly cited, a brand newly recommended); it isn't proof of the cause.
The daily run writes the same alerts to `log.jsonl`. `alerts: false` in
`answerkit.yaml` turns them off.

The dashboard also shows:

- **What the answers say.** The points made about the business and each
  competitor (price, features, ease, support, audience, trust,
  weaknesses), each with how many answers made it and the answer's own
  words.
- **Kinds of sites and pages.** Each cited site is the business's, a
  competitor's, another company's, reviews and directories, forums, news,
  reference, social, education or other; each page a home page, product,
  pricing, comparison, "best of" list, alternatives, review, discussion,
  how-to, article or documentation. Read by rules: correct a wrong one
  with `npx answerkit kind <address> <kind>`.
- **Where competitors are named and you aren't.** Cited pages, as read,
  that name a competitor and not the business, by gap score: for each
  answer citing the page that doesn't name the business, the competitors
  it names, added up. Each comes with its move: get listed (a list or a
  directory), answer in the thread (a forum), pitch the writer (news),
  correct the entry (reference), or write the better page (a
  competitor's own page).
- **Names.** "ChatGPT (API)" was asked through OpenAI's API, which can
  answer differently from the app; a name without "(API)" was read from
  what people see. Say which when you quote a figure.
- **The searches behind the answers.** What ChatGPT searched to answer,
  and for each search: the business's site cited, Google shows it
  (Search Console), it has a page Google doesn't show for it (the audit's
  crawl), or nothing yet.
- **Topics.** Where `questions.yaml` gives questions a `topic`, the rate
  per topic; `--topic` and `--tag` report on one.
- **By country, by language.** When questions are asked from more than one
  country, or in more than one language, each has a line of its own under
  "More measures"; `--country DE` and `--language de` report on one. A line
  says how many of its answers came from assistants that didn't take the
  country, and each answer says it too: don't present those as what people
  there see.
- **Asked differently before.** A reworded question (or one moved to
  another country) keeps its history: each wording with its dates and its
  own rate, and the day it changed. Don't compare the two rates; the
  difference may be the words.
- **Questions that moved.** Each question whose rate changed past the
  usual variation, with what the answers show changed with it: pages
  newly cited or no longer cited, brands newly recommended or no longer,
  the business's pages that went live, and an assistant's model that
  changed. Where none shows, it says the cause isn't visible in the
  answers. A model change is also marked on the trend line.
- **Questions worth adding, and worth pausing.** Proposals, each with its
  evidence: what assistants searched, question-shaped Google searches
  (with Google's real impressions where a search matches; no number
  where none does), the competitors named most, and intents or topics
  with too few questions. Worth pausing: eight weeks of answers that
  never name the business, or always do, on every assistant. Nothing
  changes until the owner says yes: `npx answerkit questions`.
- **Wrong statements, proposed.** A price, number or product name said
  about the business that `facts.md` doesn't have, or has differently,
  with the cited page it probably came from. Confirm or turn each down
  with `npx answerkit statements`; none is wrong until confirmed.

The sections below are the check's own report, in the Markdown and the
JSON's `report`.

## What each part means

- **Named in X of N answers.** The share of answers that name the business
  at all: by the model's list of brands, or by its name or an alias found
  in the text, once a second look at the passage says it is the business
  and not a common word or another company of that name. An answer that
  only says it knows nothing about the business doesn't name it. "Possible
  mentions not counted" are the ones that couldn't be told. N is answers, not questions: each question is
  asked several times on each assistant.
- **By assistant.** The same share per assistant, plus the average
  position (where the business comes among the brands an answer names,
  from 1) and how many answers cited the business's own site.
- **By question.** Which buyer questions name the business, and which
  don't. Questions with 0 are the gaps worth a page.
- **Who AI recommends.** Brands presented as something the reader could
  hire, buy or sign up for, counted once per answer. Share is of all
  answers. The business can appear on more than one line when assistants
  spell it differently; read them together.
- **Sites AI relies on.** Domains cited, counted once per answer. These
  are the pages that shape the answers: reviews, directories, comparisons.
- **Wrong statements.** What you recorded in `statements.yaml`.
- **Google Search.** Only when `search_console` is set: 28 days of clicks,
  impressions and position, ending three days before the check.
- **Against the last check.** Each change comes with the earlier figure,
  its date and whether it is more than the usual variation (about a 95%
  margin). Answers to one question move together, so the margin comes
  from how differently the questions moved, not from how many answers
  there are: asking the same few questions more often narrows it little.

## How to explain it

Write for the owner, not for an analyst. Three to five sentences:

1. The headline with its sample: "ChatGPT, Perplexity, Gemini and Claude
   named you in 9 of 80 answers (11%)."
2. What moved, only if the report marks it as more than the usual
   variation; otherwise say it held steady. Never call a change within
   the margin a rise or a fall.
3. Who is recommended instead, and on which questions.
4. Any wrong statement, and where it probably comes from.
5. The one or two next steps most likely to help, with the evidence:
   - a question with 0 named and clear rivals: a page that answers that
     question directly;
   - a page that leads "where competitors are named and you aren't":
     its move, named plainly ("ask listly's editor to add you; it's
     cited in 4 answers to 3 questions");
   - a search the assistants ran where the business has nothing, or a
     page Google doesn't show: a page that answers it, or that page made
     to answer it;
   - a site cited often where the business is absent: get listed,
     reviewed or featured there;
   - no answer cites the business's site: clear pages on pricing,
     comparisons and who it's for, which assistants can quote;
   - a wrong statement: correct the source, publish the right fact.

When you say why something moved, point to evidence in the answers: a
page of the business now cited, a competitor newly recommended, a site
that dropped out, an assistant's model that changed. "Questions that
moved" gives it per question. If there is none, say the cause isn't
visible in the answers.

Remind the owner, once, that API answers can differ from what a person
sees in each app, and that answers vary between runs.
