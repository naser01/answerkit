---
name: answerkit-proof
description: Shows what Answerkit's work changed, in real numbers, and writes it up as a case study. Compares the baseline check with the latest, reports each published page's questions before publishing and at its re-checks, shows the audit then and now and what it all cost, and lists what didn't work. Use when the owner asks whether it worked, what moved since they started, or wants a case study or results summary for one or several brands.
compatibility: Needs Node.js 22 or newer and an Answerkit workspace with at least one check; useful once a page has been live for two weeks or more.
---

# Proof and the case study

`npx answerkit proof` writes `proof/<date>.md` (and `.json`). It holds the
numbers since the baseline (the first counted check), each published
page's re-checks, the audit then and now, each fix marked done with its
pages' visits from Google in the 28 days before and after, the spending,
and a list of what didn't work. A fix's numbers say what moved after it,
not what it caused: say it that way. Everything in a case study comes from these files.

## Rules

- **Real numbers only.** Every figure comes from a proof file, a report or
  a check, with its sample size and date: "named in 3 of 12 answers", not
  "25% more visible".
- **"Not clear" means no change.** A change within the usual variation for
  its samples is reported as no clear change, however good it looks. Small
  samples (one question, one assistant) can't show a clear change; say so
  rather than round them up.
- **Publishing a page and a later rise aren't cause and effect.**
  Assistants change from week to week. Write "after the page went live,
  its questions were named in ...", not "the page made ...".
- **What didn't work goes in,** from the proof's list and anything else
  the owner knows: pages that never went live, no movement, fixes still
  open, wrong statements still repeated, costs that were higher than
  expected.
- **Clients stay anonymous** unless they've said in writing that they can
  be named. Describe them by what they do ("a 3D-studio software company"),
  and leave out anything that identifies them: their site, product names,
  quotes from their pages, and buyer questions that name them.
- **Nothing is published without the owner's OK.** A case study is a draft
  until they approve it.

## Steps

1. **For each brand**, in its workspace: `npx answerkit proof`. Read
   `proof/<date>.md`. If a re-check is due, run the check first
   (`npx answerkit check`, quote, then `--yes` with the owner's OK).
2. **Judge readiness.** A case study needs a baseline, at least one page
   live, and its 4-week re-check, ideally the 8-week one. Before that,
   write a progress note, not a case study.
3. **Write the case study** from the template in
   [references/case-study.md](references/case-study.md): one section per
   brand, then what held across brands, then what didn't work, then the
   costs and the time it took.
4. **Check every number** against the proof files before handing it over,
   and list the files you used at the end.

## Reference

- The case study template: [references/case-study.md](references/case-study.md)
- How to read rates and margins: the answerkit-tracking skill's
  `references/reading-the-report.md`
