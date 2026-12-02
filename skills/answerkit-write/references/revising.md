# Revising from comments

The owner comments in plain words ("too long", "we don't do that any
more", "mention the free trial"). Each comment is a change request.

1. **Record it** in the owner's words:
   `npx answerkit comment <piece> "..."`. It goes into
   `content/<piece>/comments.md` against the current version.
2. **Change what it asks, and nothing else.** Don't rewrite paragraphs the
   comment didn't touch. If it asks for something the fact base doesn't
   support ("say we're the cheapest"), say so and suggest what you can
   say; if it gives a new fact, add that fact to `facts.md` with its
   source (`[source: owner, <date>]`) first.
3. **Check it:** `npx answerkit edit <piece>`. It keeps the new version and
   shows how many lines changed; `npx answerkit diff <piece>` shows the
   changes themselves. Show the owner those changes, not the whole draft
   again.
4. **Tick the comment** in `comments.md`: change `- [ ]` to `- [x]` and add
   what changed and in which version, such as
   `→ v4: opening cut to two sentences`.
5. Ask whether it's approved. When it is:
   `npx answerkit plan <piece> --status approved`.

Every version stays in `content/<piece>/versions/`, so any earlier wording
can be brought back.
