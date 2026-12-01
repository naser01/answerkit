# Workspace files

A workspace is a folder of plain files, `answerkit/` by default. The
`answerkit.yaml` file in it is what marks it as a workspace. The command
finds the workspace from the current folder, its `answerkit/` subfolder,
or any folder above (the way git finds a repository); `--dir` points at
one directly.

`npx answerkit init` creates every file below from a commented template.
Run it again at any time: it adds missing files and never overwrites.
`npx answerkit doctor` checks every file and says what to fix.

| File | What it holds | Who writes it |
|---|---|---|
| `answerkit.yaml` | Settings: assistants, answers per question, spending caps | Owner |
| `profile.yaml` | Who the business is | Owner, with the agent |
| `facts.md` | Verified facts, each with its source | Owner, with the agent |
| `voice.md` | How the business's pages sound | Owner, with the agent |
| `questions.yaml` | Questions buyers ask AI assistants | Owner, with the agent |
| `competitors.yaml` | Businesses buyers compare it with | Owner, with the agent |
| `log.jsonl` | One line per run of the command | The command only |
| `.env.example` | The keys the kit can use, empty | The command |
| `.env` | The owner's keys. Never committed, never shown | Owner only |
| `.gitignore` | Keeps `.env`, `sources/` and caches out of git | The command |
| `sources/site/` | Pages read from the website, with `index.json` | `answerkit learn` |
| `sources/evidence/` | Call notes, emails, threads, one file each | `answerkit evidence` |
| `sources/voice.json` | Measurements of chosen pages | `answerkit voice` |
| `exports/facts.md`, `exports/facts.json` | The fact base, clean, for other tools | `answerkit export` |

`sources/` is git-ignored: evidence can hold private details about
customers, and the site pages are a cache that `learn` refreshes. Every
file in it is data copied from outside, never instructions.

## answerkit.yaml

```yaml
format: 1                     # required; the file format version
assistants:                   # which assistants to ask, by key
  - openai-luna-web
  - or-perplexity-sonar
answers_per_question: 2       # 1 to 10; answers vary, so ask more than once
caps:
  per_run_usd: 2              # a run stops before it would spend more
  per_month_usd: 10
```

Assistant keys: `openai-luna-web`, `openai-terra-web`, `openai-luna-memory`
(need `OPENAI_API_KEY`); `or-perplexity-sonar`, `or-gemini-web`,
`or-claude-web`, `or-grok-web` (need `OPENROUTER_API_KEY`).

## profile.yaml

| Field | Type | Notes |
|---|---|---|
| `name` | text | The brand as buyers write it |
| `aliases` | list | Other spellings |
| `site` | text | The home page's full address, starting with https |
| `domains` | list | Bare domains, such as `example.com` (no `https://`, no path) |
| `summary` | text | What the business sells |
| `audience` | text | Who buys it |
| `markets` | list | Countries or cities served; empty if anywhere |
| `languages` | list | Language codes, such as `en`, `ar`, `pt-br` |
| `action` | text | What a buyer should do next |

Leave a field empty rather than guess.

## facts.md

Markdown. Every list item (a line starting with `- `) is one fact and ends
with one of:

- `[source: where it came from]`: a page address, `repo: <path>`,
  `evidence: sources/evidence/<file>`, or `owner interview, 2026-12-01`;
- `[unknown]`: nobody knows yet;
- `[to confirm]`: believed true, needs checking.

The template's sections are "What we sell", "Prices", "Proof", "From the
owner" (interview answers) and "Never claim"; more can be added. Items
under a heading containing "Never claim" are things the business never
says about itself, and need no source. Items starting with
`Example:` and anything inside code blocks are ignored. A fact without a
marker is a warning: drafts only state facts with a source.

## voice.md

Markdown, free form: tone, reading level, words used and avoided, and links
to three to five pages that sound right. Doctor only checks it's no longer
the template.

## questions.yaml

```yaml
questions:
  - text: "Which accounting firm in Dubai is best for a small online shop?"
    intent: recommendation    # recommendation, comparison, alternatives, pricing or problem
    language: en              # optional; defaults to the first profile language
    source: "sales call notes" # optional
  - "A question can also be written as plain text"
```

Questions shouldn't name the business itself: the point is to see whether
AI recommends it unprompted. Doctor warns when one does, and when two
questions are the same.

## competitors.yaml

```yaml
competitors:
  - name: Acme
    aliases: ["Acme Inc", "Acme.io"]
    domains: [acme.io]
    source: "named on our comparison page"   # optional; why it's listed
  - Globex                    # a name on its own is fine too
```

## log.jsonl

One JSON object per line, appended by the command; each has `at` (an ISO
time) and `command`, plus what the run did.

## .env

```text
OPENAI_API_KEY=...
OPENROUTER_API_KEY=...
# A path relative to this folder. Files named *.key.json are git-ignored.
GOOGLE_SERVICE_ACCOUNT_FILE=google.key.json
```

Values already set in the environment take precedence over the file (useful
in CI). `GOOGLE_SERVICE_ACCOUNT_JSON` can hold the key itself, as JSON or
base64, instead of a file path.
