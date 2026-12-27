# The labelled answers

166 answers from an AI assistant about well-known public brands, each with
the brands it really names, to measure how well a reading finds them.
Collected in December 2026 for this purpose; none comes from anyone's
workspace.

| File | Holds |
|---|---|
| `brands.json` | Nine groups of five brands, as a workspace would track them |
| `questions.json` | The questions by group and case, and who is asked (`m` the model's memory, `n` the same once more, `w` with web search) |
| `answers.jsonl` | The answers, in full |
| `labels.json` | The tracked brands each answer names |
| `readings.jsonl` | What this kit's reading made of each answer |
| `before.jsonl` | The brands the reading before it (reading 2) counted |

`node scripts/labelled.mjs` scores them; nothing is paid for.

**Languages:** English 71, Arabic 40, Japanese 30, Russian 25. **Cases:**
buyer questions, alternatives, criticism, a common word spelled like a
brand, another company, person or place of the same name, brands given by
their web address alone, and answers with no information.

**How they were labelled.** By an AI agent that read every answer before
seeing what either reading said, not by independent people. A brand is
named when the answer speaks of it, by any of its names, its own product
that carries its name, or its web address. It isn't when the name is an
ordinary word or someone else's, is only in the question, only labels a
source, or when all the answer says is that it has no information on it.

**What the scores don't show.** On its first try reading 3 was 97.0%
precise with 98.3% recall; its instructions and matching were then
improved after looking at those errors, so the scores on file are a little
kinder than new answers would be. All but five answers come from one
model's memory, and they are short.
