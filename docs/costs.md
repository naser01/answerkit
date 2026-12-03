# What things cost

Answerkit is free and MIT-licensed. You pay only for API calls, with your
own keys, straight to the providers. Every paid command shows a quote
first and spends nothing without `--yes`. Spending stops at the caps in
`answerkit/answerkit.yaml`:

```yaml
caps:
  per_run_usd: 2      # one check, one day's writing, one keyword lookup
  per_month_usd: 10   # everything in a calendar month (UTC)
```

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

## Paid

| What | Who charges | Typically |
|---|---|---|
| The AI visibility check (`check --yes`) | OpenAI and OpenRouter | About $0.02 an answer. Ten questions on two assistants, twice each, is 40 answers, about $0.80. |
| Google's AI Overviews or AI Mode in a check (`google-ai-overview`, `google-ai-mode`) | DataForSEO | About $0.004 a question, about a sixth of a ChatGPT answer |
| Finding brands in each answer | OpenAI or OpenRouter | About $0.001 an answer, included in the quote |
| Writing a page through the API (`run`, when no agent is present) | OpenAI or OpenRouter | About $0.04 a draft; at most about $0.55 with two revisions |
| Keyword data (`keywords --yes`) | DataForSEO | About $0.09 for a few terms; $0.002 a term more for top results |
| New topics for the plan (`topics --yes`, or by itself on a schedule) | DataForSEO, and the writing model for seed terms | About $0.05 a round of 200 ideas, 14 topics checked |
| A fix's suggested title or description (`fixes --next`) | OpenAI or OpenRouter | A fraction of a cent |

These are examples from real runs in late 2026. The quote uses list
prices and the largest an answer could cost, so real spending usually
comes in under it. What was actually spent is in each check's
`calls.jsonl` and in `log.jsonl`; `npx answerkit status` adds it up for the
month.

## Keeping it low

- Start with one or two assistants and one answer per question
  (`answers_per_question: 1`); add more once the questions are right.
- Ask 10 to 15 good questions rather than 50 loose ones.
- Writing pages with your coding agent costs nothing extra: the API
  writer is only for unattended runs.
