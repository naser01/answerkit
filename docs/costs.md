# What things cost

Answerkit is free and open source. You pay only for API calls, with your
own keys, straight to the providers. Every paid command shows a quote
first and spends nothing without `--yes`. Spending stops at the caps in
`answerkit/answerkit.yaml`:

```yaml
caps:
  per_run_usd: 2      # one check, one day's writing, one keyword lookup
  per_month_usd: 10   # everything in a calendar month (UTC)
```

## What you need

Everything in the kit works with an OpenAI key, an OpenRouter key, or
both. That includes Google: the `or-gemini-web` assistant is Google's
Gemini answering from Google Search, through OpenRouter. And it includes
new topics for the plan, which come from Google's search suggestions,
Search Console and the competitors your checks find.

Some extras need an account of their own. None is needed for anything
above; add one only if you already have it or want what it adds.

| Optional extra | Account it needs | What it adds |
|---|---|---|
| Search Console in reports, and its searches as topics | A Google service account (free) | Google clicks, impressions and positions |
| AI visits per page | A Google service account (free) | Visits from ChatGPT, Perplexity, Gemini and others, from Google Analytics 4 |
| Bing data | A Bing Webmaster Tools key (free) | Bing clicks, impressions and searches |
| Search volumes and difficulty (`keywords`, and on topics) | DataForSEO (paid, prepaid) | Monthly searches, cost per click, difficulty, today's top results |
| ChatGPT and Gemini as people see them in the app, Google's AI Overviews and AI Mode, as assistants | DataForSEO (paid, prepaid) | What people see, beside the APIs' answers |

## Free

- `init`, `kit`, `learn`, `voice`, `evidence`, `export`, `doctor`
- `audit`: the site crawl and readiness score
- `plan`, `research`, `draft`, `edit` (the automatic editor), `diff`,
  `comment`, `refresh`
- `publish`, `published`, `rechecks`: sending drafts to your site or a
  Word document
- `crawlers`, `mcp`, `images` (covers and charts are drawn on your computer)
- Search Console, Google Analytics and Bing data in reports. Each needs
  its own setup, but none charges.
- Finding topic candidates (`topics`): Google's search suggestions,
  Search Console and the competitors from your checks. With no writing
  key, simple rules pick from them and a round costs nothing.

## Paid

| What | Who charges | Typically |
|---|---|---|
| The AI visibility check (`check --yes`) | OpenAI and OpenRouter | About $0.02 an answer. Ten questions on two assistants, twice each, is 40 answers, about $0.80. |
| Optional: the ChatGPT or Gemini app, Google's AI Overviews or AI Mode in a check (`chatgpt-app`, `gemini-app`, `google-ai-overview`, `google-ai-mode`) | DataForSEO | About $0.0012 a question through its queue, the default (AI Overviews $0.0018); about $0.004 asked at once (`check --live`) |
| Finding brands in each answer | OpenAI or OpenRouter | About $0.001 an answer, included in the quote |
| Writing a page through the API (`run`, when no agent is present) | OpenAI or OpenRouter | About $0.04 a draft; at most about $0.55 with two revisions |
| The brand brief from your site (`brief --read --yes`; read again by itself with `brief: every_days:`) | OpenAI or OpenRouter, one call | Under $0.15 with the default writing model; quoted first. Nothing when no page says anything new |
| New topics for the plan (`topics --yes`, or by itself on a schedule) | OpenAI or OpenRouter: the writing model picks from the candidates | A few cents a round with the default writing model; nothing with rules |
| Optional: search volumes for those topics | DataForSEO | About $0.09 a round, plus $0.002 a topic for today's top results |
| Optional: keyword data (`keywords --yes`) | DataForSEO | About $0.09 for a few terms; $0.002 a term more for top results |
| A fix's suggested title or description (`fixes --next`) | OpenAI or OpenRouter | A fraction of a cent |

These are examples from real runs in late 2026. The quote uses list
prices and the largest an answer could cost, so real spending usually
comes in under it. What was actually spent is in each check's
`calls.jsonl` and in `log.jsonl`; `npx answerkit status` adds it up for the
month.

## Keeping it low

- Leave the apps' and Google's questions to the queue. They're posted
  first, the other assistants are asked meanwhile, and the answers are
  collected when they're ready, usually within a quarter of an hour. A
  check cut off while they wait loses nothing: the next check or run
  collects them, and a question is never posted or paid for twice.
- Set a ceiling on answers as well as on dollars, with
  `answers_per_month` under `caps:`. A check stops before it would send
  more.
- Start with one or two assistants and one answer per question
  (`answers_per_question: 1`); add more once the questions are right.
- Ask 10 to 15 good questions rather than 50 loose ones.
- Writing pages with your coding agent costs nothing extra: the API
  writer is only for unattended runs.
