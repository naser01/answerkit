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
  To open the pull request, set the token for where the repository
  lives in `.env`; otherwise the command prints the link to open it by
  hand:
  - GitHub: `GITHUB_TOKEN` (a fine-grained token with that repository
    under Repository access, and the permissions Contents: read-only and
    Pull requests: read and write), or install GitHub's `gh` and sign in.
    Private repositories on GitHub's free plan can't have draft pull
    requests: the command then opens an ordinary one titled "Draft:".
  - GitLab (gitlab.com, or a server whose name starts with `gitlab.`):
    `GITLAB_TOKEN`, a project access token with the `api` scope and the
    Developer role. It opens a merge request titled "Draft:", which
    GitLab shows as a draft.
  - Bitbucket Cloud: `BITBUCKET_TOKEN`, a repository access token with
    Pull requests: write; or an Atlassian API token with
    `BITBUCKET_EMAIL` (the account's email) beside it. It opens a draft
    pull request.
  The daily run (and `answerkit published`) asks the same host, with the
  same token, whether it was merged.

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
draft's header or the Word document. Images go to the media library
(see Images below), which needs a user who can upload files: an author,
editor or administrator. A contributor's drafts go without them.

## Webflow

```yaml
publish:
  webflow:
    collection_id: ""   # optional: found when the site has one blog collection
    site_id: ""         # optional: the site its images go to (found from the token)
    image_field: ""     # optional: the image field for the cover (found: "Main image" and the like)
```

`.env`: `WEBFLOW_API_TOKEN`, a site API token (in the site's settings:
Apps & integrations → API access → Generate API token) with Sites: read,
CMS: read and write, and Assets: read and write (for the cover and
charts). A workspace token won't do: it doesn't reach the site's CMS.
Token permissions can't be changed later; make a new one.
The piece arrives as a draft item: the name and slug, the body in the
collection's rich text field and the description in its summary field.
Collections with other required fields need those filled by hand (a
required image field is filled with the cover).

## A Word document

No setup. The `.docx` goes in `content/<piece>/`: the page, with its cover
under the title and each chart after its table, then a table of its
title, description, address, target questions and image suggestions,
and its structured data. It opens in Word and Google Docs, for owners who
paste pages into their site builder themselves.

## Images

The cover and charts `answerkit images` draws (SVG, in
`content/<piece>/images/`) go with the draft. Where a target needs a
picture file, a PNG copy is made at the moment of sending and never kept
in the workspace. The kit draws them itself, with a bundled renderer and
font (Geist), so a PNG looks the same on every computer. A title in a
script Geist doesn't draw (Arabic, Hebrew, Greek, Chinese, Japanese,
Korean, Hindi, and some Cyrillic and Vietnamese letters) stops that image
going, with a note; the draft goes anyway.

| Target | The cover | Each chart |
|---|---|---|
| WordPress | Uploaded to the media library with its alt text; the post's featured image | Uploaded the same way, in the post after its table |
| Webflow | A site asset with its alt text, in the collection's main image field (and a thumbnail or card image field, if there is one) | A site asset, in the body after its table |
| Markdown in a repository | A PNG where the other posts keep their images, named in the header the way they name theirs (`image`, `cover`, `heroImage`, `cover: image:` and so on) | A PNG beside it, after its table as Markdown |
| A static page (`format: html`) | The SVG under the heading, and a PNG copy as the page's share picture (`og:image`, `twitter:image`, at its full address from profile.yaml's site) | The SVG after its table |
| Word | Under the title | After its table |

- **Markdown with no image to copy**: when no post has an image in the
  repository, the images go in `public/images/<slug>/` (or
  `static/images/<slug>/`, or `assets/images/<slug>/` for Jekyll), linked
  from the site's root; with none of those folders, in
  `images/<slug>/` beside the posts, linked from the post (`./images/<slug>/`). The cover is
  named `image:`. The pull request says so, as a guess to check.
- **Sending again** updates the same draft. Images already on the site,
  unchanged, aren't uploaded again: `publish.json` keeps each one's id on
  the site. A redrawn image goes up as a new one (the old one stays in
  the site's library).
- **When an upload is refused** (a WordPress user who can't upload, a
  Webflow token without Assets permission, a collection without an image
  field), the draft still goes, without those images, and the command
  says why.
- **Switched off** (`images: covers: none`, `charts: false` in
  answerkit.yaml): nothing goes, and every target gets what it got
  before images existed.

## IndexNow

```yaml
publish:
  indexnow: true
```

`.env`: `INDEXNOW_KEY`, a key the owner makes (8 to 128 letters, digits
or hyphens), also served as a text file named after the key (the key
followed by `.txt`) at the root of the site, containing the key. When a page goes live (`answerkit published`), Bing, Yandex and the
other IndexNow engines are told about it. Google doesn't use IndexNow.
