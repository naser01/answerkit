=== Answerkit llms.txt ===
Contributors: answerkit
Tags: llms.txt, ai, markdown, seo
Requires at least: 6.0
Tested up to: 6.9
Requires PHP: 7.4
Stable tag: 1.0.0
License: MIT
License URI: https://opensource.org/licenses/MIT

llms.txt, llms-full.txt and a Markdown copy of every post and page, made from the site's live content.

== Description ==

The plugin serves three things from the site as it is right now, so a new
post is listed the moment it's published:

* `/llms.txt` (llmstxt.org): the site's title and summary, the facts worth
  stating, its key pages, then its posts, newest first.
* `/llms-full.txt`: the key pages' text, then every post in full.
* A Markdown copy of every published post and page, at its address with
  `.md` added (`/2026/12/a-post.md`), and at its own address when a
  request asks for Markdown (`Accept: text/markdown`). Each page names its
  copy in a `<link rel="alternate" type="text/markdown">` tag.

The part only Answerkit knows (the summary, the facts from its fact base,
the key pages, the doors for agents) comes from Answerkit, through the
site's REST API with the application password it already uses: a user
who can edit others' posts (an editor or an administrator). Until it has
sent it, the file uses the site's title and tagline, its posts and its
pages.

Where Yoast SEO or Rank Math already makes llms.txt, the plugin leaves
/llms.txt to them and serves the rest.

It keeps one option (`answerkit_llms`). Deleting the plugin deletes it;
the plugin adds no tables, rewrite rules or scheduled tasks, so the site
is left as it was.

Pretty permalinks are needed for the `.md` addresses.

== Changelog ==

= 1.0.0 =
* First version.
