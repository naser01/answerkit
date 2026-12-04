# Publishing targets

Settings go in `answerkit.yaml` under `publish:`; credentials go in the
workspace's `.env`, typed in by the owner. (A tool that runs the kit for
many sites can pass each site's sign-ins to `publishPiece` as
`credentials` instead; then `.env` isn't read for them.)

## A repository (pull request)

```yaml
publish:
  repo:
    path: ..                    # the site's repository, relative to the workspace
    content_dir: content/blog   # optional: where posts live (found from existing posts)
    base: main                  # optional: the branch to start from
    format: markdown            # or html: a static page, for sites without a Markdown blog
```

- **`format: html`** is for sites with no Markdown blog, such as a
  single-page app whose content needs JavaScript (which most AI crawlers
  don't run) or a plain HTML site. The piece becomes
  `<content_dir, default public>/<slug>/index.html`: a complete page with
  its title, description, canonical address and structured data, readable
  without scripts, served at `/<slug>/`. On Netlify and similar hosts a
  real file comes before the app's catch-all route. Its look is plain;
  link the site's stylesheet in by hand if wanted.
- Otherwise the piece becomes a Markdown (or MDX) file next to the existing posts,
  with their frontmatter keys (title, description or excerpt, date or
  pubDate, slug, `draft: true` where they use it). With no posts yet it goes
  in `content/answerkit/`, and the pull request should say the site needs a
  way to show it.
- The branch (`answerkit/<piece>`) is made in a temporary worktree, so the
  owner's checkout, branch and uncommitted work are never touched.
- `--push` pushes the branch with the repository's own git credentials.
  To open the pull request, set `GITHUB_TOKEN` in `.env` (a fine-grained
  token with that repository under Repository access, and the
  permissions Contents: read-only and Pull requests: read and write), or
  install GitHub's `gh` and sign in; otherwise the command prints the
  link to open it by hand. Private repositories on GitHub's free plan
  can't have draft pull requests: the command then opens an ordinary one
  titled "Draft:".

## WordPress

```yaml
publish:
  wordpress:
    url: https://example.com
```

`.env`: `WORDPRESS_USER` and `WORDPRESS_APP_PASSWORD`, an application
password from Users → Profile → Application Passwords (WordPress 5.6 or
newer; the site must use https, or be a local test site). The piece
arrives as a draft post; sending it again updates that draft.
Structured data isn't sent: add it with the site's SEO plugin, from the
draft's header or the Word document.

## Webflow

```yaml
publish:
  webflow:
    collection_id: ""   # optional: found when the site has one blog collection
```

`.env`: `WEBFLOW_API_TOKEN`, a site API token (in the site's settings:
Apps & integrations → API access → Generate API token) with Sites: read
and CMS: read and write. A workspace token won't do: it doesn't reach the
site's CMS. Token permissions can't be changed later; make a new one.
The piece arrives as a draft item: the name and slug, the body in the
collection's rich text field and the description in its summary field.
Collections with other required fields need those filled by hand.

## A Word document

No setup. The `.docx` goes in `content/<piece>/`: the page, then a table of
its title, description, address, target questions and image suggestions,
and its structured data. It opens in Word and Google Docs, for owners who
paste pages into their site builder themselves.

## IndexNow

```yaml
publish:
  indexnow: true
```

`.env`: `INDEXNOW_KEY`, a key the owner makes (8 to 128 letters, digits
or hyphens), also served as a text file named after the key (the key
followed by `.txt`) at the root of the site, containing the key. When a page goes live (`answerkit published`), Bing, Yandex and the
other IndexNow engines are told about it. Google doesn't use IndexNow.
