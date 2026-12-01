# Reading the report

`npx answerkit report` writes `answerkit/reports/<check>.md` and a
self-contained `.html` page with the same content. `--json` gives you the
numbers directly.

## What each part means

- **Named in X of N answers.** The share of answers that name the business
  at all: by the model's list of brands, or by a plain text search for the
  name and its aliases. N is answers, not questions: each question is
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
  its date and whether it is more than the usual variation between two
  samples this size (about a 95% margin).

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
   - a site cited often where the business is absent: get listed,
     reviewed or featured there;
   - no answer cites the business's site: clear pages on pricing,
     comparisons and who it's for, which assistants can quote;
   - a wrong statement: correct the source, publish the right fact.

When you say why something moved, point to evidence in the answers: a
page of the business now cited, a competitor newly recommended, a site
that dropped out. If there is none, say the cause isn't visible in the
answers.

Remind the owner, once, that API answers can differ from what a person
sees in each app, and that answers vary between runs.
