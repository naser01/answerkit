# Example: Plausible Analytics

A real Answerkit workspace, made on 2 December 2026 for
[Plausible Analytics](https://plausible.io) by following
[setup.md](../../setup.md) step by step on Windows, with release 0.10.0.
Plausible isn't connected to Answerkit or Growth Avenue. The workspace
was made only from Plausible's public pages and from what AI assistants
answered that day.

## What to look at

| File | What it is |
|---|---|
| [reports/2026-12-02.md](answerkit/reports/2026-12-02.md) (and the [HTML](answerkit/reports/2026-12-02.html) version) | The AI visibility report: Plausible was named in 9 of 12 answers, by ChatGPT 5 of 6 and Perplexity 4 of 6; Matomo, Fathom and Simple Analytics were recommended most instead |
| [audit/2026-12-02.md](answerkit/audit/2026-12-02.md) | The free site audit: readiness 98/100 across 39 pages, three low-priority fixes |
| [profile.yaml](answerkit/profile.yaml), [facts.md](answerkit/facts.md), [voice.md](answerkit/voice.md), [questions.yaml](answerkit/questions.yaml), [competitors.yaml](answerkit/competitors.yaml) | The brand files, drafted from the site's pages; every fact has its source |
| [plan.md](answerkit/plan.md) | The content plan: a new page for the one question where Plausible wasn't named, and two placement briefs |
| [content/…/research.md](answerkit/content/how-can-i-see-how-much-traffic-chatgpt-and-other-a/research.md) | That page's research pack: what AI answers today, who it names, the pages it cites |
| [content/…/draft.md](answerkit/content/how-can-i-see-how-much-traffic-chatgpt-and-other-a/draft.md) and [scorecard.json](answerkit/content/how-can-i-see-how-much-traffic-chatgpt-and-other-a/scorecard.json) | The draft, written through the API and passed by the automatic editor at version 2; [versions/](answerkit/content/how-can-i-see-how-much-traffic-chatgpt-and-other-a/versions/v1.md) keeps version 1 |
| [checks/2026-12-02/](answerkit/checks/2026-12-02/run.json) | Everything the check stored: every answer, the brands and pages in each, and what each call cost |

## How it was made, and what it cost

```sh
npx answerkit init --site https://plausible.io
npx answerkit kit
npx answerkit learn                 # 12 pages
# the agent drafted the brand files from those pages
npx answerkit voice https://plausible.io/ https://plausible.io/about https://plausible.io/vs-google-analytics
npx answerkit doctor
npx answerkit audit --pages 40      # free
npx answerkit check                 # quote: usually about $0.39, at most $1.61
npx answerkit check --yes           # spent $0.19: 6 questions, ChatGPT and Perplexity, once each
npx answerkit report                # after reviewing the answers (statements.yaml: nothing wrong)
npx answerkit plan
npx answerkit research how-can-i-see-how-much-traffic-chatgpt-and-other-a
# the draft, through the API writer, then the editor: $0.08 with one revision
```

In all, $0.27. Left out of the repository, as in any workspace:
`sources/` (copies of the site's pages), `cache/` and `.env`. The kit
copy in `kit/` is left out too; it's the same as this repository's
[skills](../../skills/).

With the fact base drafted by an agent from public pages only, the
competitor list and the "From the owner" section are what an owner would
check and fill in first.
