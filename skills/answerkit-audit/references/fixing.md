# Fixing what the audit found

Only in the site's own repository, only with the owner's OK, and always
as a pull request they review. Find where the site produces each thing
before changing it: a framework usually generates robots.txt, the
sitemap, titles and structured data from code or config, and editing the
generated output does nothing.

## Mechanical fixes

| Finding | Where it usually lives | The change |
|---|---|---|
| No robots.txt, or it blocks search or AI search crawlers | `public/robots.txt`, or a robots route (Next.js `app/robots.ts`, Astro, Nuxt and WordPress plugins generate it) | Allow search and AI search crawlers; keep private areas (admin, account, cart) disallowed; name the sitemap. Leave training crawler rules as the owner set them |
| No sitemap, or it lists bad addresses | The framework's sitemap generator or plugin | Generate it from the real pages; list only final, indexable addresses |
| noindex on pages that should be found | A meta robots tag in a layout or page, or an X-Robots-Tag header in server or CDN config | Remove it where it's not meant to be. A site-wide noindex left from staging is the classic cause |
| Canonical pointing at another site or a broken page | The layout's head, often built from an environment variable such as SITE_URL | Point it at the page's own production address; fix the variable |
| Missing or duplicate titles and descriptions, no h1, no `lang` | Page metadata and the root layout | Write distinct ones from what each page actually says, in the site's voice (`voice.md`) |
| Structured data that disagrees with the page | Where the JSON-LD is built | Build it from the same data the page shows, so they can't drift apart |
| Broken links, redirect chains | The links in content and navigation; the redirect rules | Link to final addresses; make each redirect one hop |
| Content only shown by JavaScript | The page's rendering mode | Render on the server or at build time; this can be a large change, so describe it and ask before doing it |

Things you can't fix in the repository (a CDN or firewall blocking AI
crawlers, Search Console settings, DNS) go in the pull request
description as steps for the owner.

## The pull request

- One branch, such as `answerkit/audit-fixes-<date>`.
- One commit per kind of fix, each saying what and why.
- The description: the audit's readiness assessment, the findings each
  commit fixes, anything left for the owner to do, and how to check
  (`npx answerkit audit` after deploying).
- Don't merge it, and don't push to the main branch directly.
