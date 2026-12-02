# Changing an existing page

A refresh is a specific change to a live page: a clearer opening, a
missing section, a fact that changed. It's shown as a diff, so the owner
sees exactly what changes and nothing else.

1. **Find the page's source** in the site's repository (a Markdown or MDX
   file, a template, a content JSON file). If the site isn't in a
   repository (WordPress, Webflow), write the changed text in
   `content/<piece>/draft.md` instead, as a normal draft, and say which
   page it replaces.
2. **Start the change:** `npx answerkit refresh <piece> --file <path>`. It
   keeps the original and makes `content/<piece>/page.<ext>` for you to
   edit.
3. **Edit `page.<ext>` only where needed.** Keep the file's own structure,
   frontmatter and markup exactly as they are elsewhere; don't reflow
   lines you didn't change, so the diff shows only the change.
4. **Check it:** `npx answerkit edit <piece>` runs the editor on the
   changed page (claims, links, clichés, structured data).
5. **Make the patch:** `npx answerkit refresh <piece>`. It writes
   `content/<piece>/refresh.diff` and checks it applies to the repository
   with `git apply --check`. If the source changed meanwhile, start again.
6. **With the owner's OK,** apply it on a branch
   (`git apply content/.../refresh.diff` from the repository's root),
   commit, and open a pull request describing the change and why. Don't
   merge it.
