# The answer check

AI assistants quote pages that answer a question directly. This check
tells the owner which buyer questions their site answers well, which it
answers badly, and which it doesn't answer at all.

## For each buyer question

Find the page that should answer it (pricing for cost questions, a
comparison page for "X or Y", the services page for "who can help me
with ..."). Then grade it:

| Grade | Meaning |
|---|---|
| Answered | The page answers the question in its first paragraph or a heading near the top, in plain text a crawler can read |
| Buried | The answer is there, but deep in the page, in an image, a PDF, a tab or accordion that needs JavaScript, or split across pages |
| Vague | The page talks around it ("flexible pricing", "tailored solutions") without saying the thing a buyer asked |
| Missing | No page answers it |

Quote the sentence that answers it (or say none does). Questions graded
Missing or Vague are gaps for the content plan; Buried ones are quick
fixes on an existing page.

## Facts against the fact base

For each key page, compare what it states with `facts.md`:

- a price, plan, product, location, number of customers, or result on the
  page that `facts.md` contradicts or doesn't have;
- a claim in the "Never claim" section of `facts.md` that the page makes;
- something `facts.md` marks `[to confirm]` that the page states as fact.

List each with the page, the page's words and the fact base's line. Don't
decide which is right: ask the owner, then update whichever is wrong.

## Writing it up

Add a section "Answer check" to the end of the audit's Markdown file
(`answerkit/audit/<date>.md`), with a table of questions, the page, the
grade and the quoted sentence, then the fact differences. Keep it short:
the owner reads it.
