---
name: answerkit-unattended
description: Runs Answerkit on a schedule with nobody present. Sets up a daily `answerkit run` on this computer's scheduler or in GitHub Actions; on tracking days it runs the weekly AI visibility check, on writing days it plans, researches and writes the pieces due (through the API when no agent is present), revises from the owner's comments and sends approved pieces as drafts, all within the spending caps and logged. Use when the owner wants Answerkit to run by itself, asks to schedule it, or asks what the last runs did and what's waiting for them.
compatibility: Needs Node.js 22 or newer, an Answerkit workspace with its brand files filled in, and an OpenAI or OpenRouter key in the workspace's .env (or in the repository's secrets for GitHub Actions).
---

# Run unattended

`npx answerkit run` does whatever is due today and nothing twice. A
scheduler starts it once a day; the owner's only step is approving drafts.

| Day (answerkit.yaml `schedule:`) | What the run does |
|---|---|
| Every day | Finishes a check that was cut off |
| `track` days (default Monday) | The weekly check of what AI assistants say, then its report |
| `write` days (default Monday and Thursday) | Refreshes the plan; gathers research and writes the pieces due; revises drafts from the owner's open comments; sends approved pieces to the `publish` targets as drafts |

Pieces written by the run go through the automatic editor, and through up
to two revisions if it finds something. A draft that passes waits for the
owner (`review`); one that doesn't waits for the agent (`writing`).

## Rules

- **Approvals are the owner's.** Never mark a piece approved for them
  (`npx answerkit plan <piece> --status approved`) unless they say so in
  their own words, about that piece.
- **Show, then install, with the owner's OK.** `npx answerkit schedule
  --install local|github` only shows what it would do. Install it with
  `--yes` only after the owner agrees: it changes their computer or their
  repository. `--remove` takes it off this computer.
- **Targets in `schedule.publish` are a standing OK.** Every approved piece
  goes to them as a draft with nobody asked again; `repo` pushes a branch
  and opens a draft pull request. Add a target only when the owner says so.
  Nothing is ever published live.
- **Spending stays within the caps.** Checks and writing share
  `caps.per_run_usd` and `caps.per_month_usd`; a run stops before a call
  that could go over either. Before turning it on, tell the owner what it
  costs: the weekly check's quote (`npx answerkit check`), plus writing,
  usually $0.05 to $0.30 a piece with the default model (at most about
  $0.55: a draft and two revisions at their largest).
- **Keys.** The run reads the workspace's `.env` (on GitHub, the
  repository's secrets). The owner types keys in; never ask for them in
  chat, never print them, never commit `.env`.
- **Your own writing comes first.** When you're working with the owner,
  write due pieces yourself with the answerkit-write skill; the run only
  writes pieces nobody has drafted when they're due. `writer_model: none`
  leaves all writing to you.

## Steps

1. **Check the setup:** `npx answerkit doctor`. The brand files, an
   assistant key, and a plan or a first check should be in place.
2. **Agree the schedule** with the owner and set it in `answerkit.yaml`
   (see [references/schedules.md](references/schedules.md)): the days, the
   writing model, and where approved pieces go.
3. **Try one run now:** `npx answerkit run`. Read out what it did, what it
   spent, and what's waiting for the owner.
4. **Install the daily run** where the owner wants it:
   - this computer: `npx answerkit schedule --install local [--time 07:00]`.
     Windows runs it when the computer is next on if it was off; macOS
     and Linux skip the day.
   - GitHub Actions: `npx answerkit schedule --install github`, with the
     workspace inside the site's repository. It writes
     `.github/workflows/answerkit.yml`; the owner adds the keys as
     repository secrets, then commits and pushes it. Each run commits what
     it changed.

   Show the preview, get the owner's OK, then run the same command with
   `--yes`.
5. **Follow up:** `npx answerkit status` shows the last run, this month's
   spending against the cap, the next tracking and writing days, and what's
   waiting for the owner. `log.jsonl` has every run; on this computer the
   output is in `cache/run.log`. `npx answerkit doctor` warns when a run
   failed or none ran for more than two days. A check that raised alerts
   (visibility fell, a competitor rose, the site no longer cited, a new
   site among the top sources, a new wrong statement) logs them, and
   `status` shows them: tell the owner those first.

## Reference

- Settings, schedulers and the run log: [references/schedules.md](references/schedules.md)
- `npx answerkit help` lists every option.
