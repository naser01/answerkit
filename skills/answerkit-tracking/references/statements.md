# Wrong statements

After a check, read every answer that names the business and compare what
it says about the business with the fact base (`facts.md`). A wrong
statement is one the fact base contradicts. You are the judge here; the
command only checks that the file is well formed.

## What counts

| Kind | Meaning | Example |
|---|---|---|
| `wrong` | The fact base says otherwise | The answer gives a price, location, product or founding year that `facts.md` contradicts |
| `outdated` | It was true once; the fact base says it changed | An old plan name, a feature that was retired |
| `unsupported` | A claim about the business the fact base has no basis for, and the owner would not make | "Rated #1 by Gartner", a guarantee the business doesn't offer |

Leave out:

- opinions and comparisons ("simpler than Bolt"), unless they state a fact;
- anything the fact base marks `[unknown]` or `[to confirm]`: list those
  for the owner to answer instead;
- statements about other businesses.

Check the "Never claim" section of `facts.md` too: an answer that makes a
claim the owner never makes is `unsupported`.

## The file

`answerkit/checks/<check>/statements.yaml`:

```yaml
statements:
  - answer: openai-luna-web/q-1a2b3c4d/1     # the id `npx answerkit answers` prints as the heading
    says: "Acme only works with retailers."  # the assistant's words, quoted exactly
    fact: "We work with retailers and wholesalers."   # the line in facts.md
    kind: wrong                               # wrong, outdated or unsupported
```

- Quote `says` word for word from the answer, short enough to read in one
  line. The command warns when it can't find the words in the answer.
- Write `fact` as the fact base says it, so the owner can find the line.
- One entry per wrong statement; the same mistake in several answers gets
  one entry per answer, so the report shows how widespread it is.
- Reviewed and found nothing: `statements: []`.

Then run `npx answerkit doctor` (it checks the file) and
`npx answerkit report`.

## Telling the owner

Wrong statements are usually the most useful part of a check: they show
what assistants have learned from somewhere. Group them by mistake, say
how many answers made it and on which assistants, and look at the pages
those answers cited (`npx answerkit answers --named` lists them): an old
directory listing or review page is often the source, and the fix is to
correct it there or publish a clear page with the right fact.
