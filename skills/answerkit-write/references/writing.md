# Writing a draft

Read first: the piece's `research.md` (with its outline), the format's
guide, `facts.md`, `voice.md`, and the business's own pages the pack lists.

## The page

- **The answer first.** The opening, right under the main heading, answers
  the target question in two or three sentences an assistant could quote
  on its own: plain, specific, true for this business.
- **Headings follow the buyer's sub-questions,** in the order a buyer
  would ask them, worded the way buyers ask (from the AI answers, the
  cited pages' outlines and the evidence).
- **The format's parts:** the comparison table, numbered steps, the FAQ,
  a section per option: the editor checks the format's guide requires.
- **First-hand evidence:** what only this business knows (its prices,
  process, results, examples) from `facts.md` and the interview. This is
  what makes a page worth citing; a page without it isn't ready.
- **Sources linked:** link the page each outside fact comes from, in the
  same paragraph.
- **Internal links:** two or three of the business's own pages a reader
  should go to next (the pack's "Pages to link to"), linked with words
  that say what they'll find there.
- **Fair to competitors.** Describe them accurately from their own pages;
  never disparage.
- **Plain words.** The business's voice from `voice.md`: its sentence
  length, its "you", its words. No filler ("in today's fast-paced world"),
  no hype, nothing the editor flags as a cliché unless it's the right word.
- **Length that fits the question,** within the format's range.
- **`[to confirm]`** after anything you believe but can't trace to
  `facts.md`. The owner settles each one before publishing.

## The header

```yaml
---
piece: <piece>                 # filled in by `answerkit draft`
title: "..."                   # 30 to 65 characters: what the page answers, brand at the end
description: "..."             # 110 to 165 characters: the answer, in a sentence
slug: /guides/...              # the address: lowercase, hyphens, matching the site's paths
language: en                   # one of profile.yaml's languages
format: comparison             # the format's id
target_questions:
  - "..."
images:                        # suggestions for the owner; nothing is generated
  - description: "A table comparing the three tools on price and setup"
    alt: "Comparison of price and setup time for three intake tools"
schema: |                      # structured data, as JSON-LD
  {
    "@context": "https://schema.org",
    "@type": "Article",
    "headline": "...the page's main heading...",
    "author": { "@type": "Organization", "name": "..." }
  }
---
```

Add an `FAQPage` to `schema` (as an `@graph` with the Article) when the page
has an FAQ, with each question and answer exactly as the page shows them.
The editor checks structured data says what the page says.

## Languages

Write in the language of the site's audience (`profile.yaml`
`languages`), not by translating English in your head. Arabic pages read
right to left and follow Arabic punctuation; numbers and prices follow the
site's usage.

A **translation** of another piece keeps the original's facts and claims
exactly. Add `translation_of: <piece>` to the header; the editor then marks
it for review, and it isn't ready until a person who reads the language
has checked it and their name is in `reviewed_by:`.
