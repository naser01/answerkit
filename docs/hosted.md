# Hosted, and moving between the kit and hosted

Answerkit is free and stays free; nothing in it is held back to make you
pay. Growth Avenue, which makes it, also runs it for people who would
rather not: the same kit, on Growth Avenue's servers, with our keys, in a
browser. Hosted plans aren't open yet; until they are, none of what's
below appears.

## What the plans will include

| A month | Starter, $39 | Growth, $99 | Pro, $249 |
|---|---|---|---|
| Sites | 1 | 1 | up to 3 |
| Buyer questions, each asked daily | 15 | 50 | 150 across the sites |
| Asked on | ChatGPT, Google AI Overviews | those, Gemini, Google AI Mode | as Growth |
| New articles | 10 | 30 | 60 across the sites |
| Page improvements | 10 | 30 | 60 across the sites |
| Countries and languages | 1 | 2 | 5 |
| Competitors a site | 3 | 10 | 25 |
| Pages an audit reads | 500 | 2,000 | 5,000 |

The kit has none of these limits: you set your own, and pay the
providers yourself.

## The one-line offer

At four moments, and only these, the kit prints one line about hosting:

- `doctor` finds your assistant keys missing;
- you're setting up a schedule (`schedule --install`);
- a check stops at its spending cap;
- the report's footer.

It never blocks or slows anything. The link says which moment it came
from, so we can tell whether the kit brings customers; that's recorded
only if you sign up. The kit sends nothing about its use anywhere.

To turn the line off everywhere, add to `answerkit.yaml`:

```yaml
offers: false
```

## Moving up: `answerkit connect`

```sh
npx answerkit connect                          # shows what would be sent; sends nothing
npx answerkit connect --code <code> --yes      # sends it to your hosted account
```

The connect code comes from your Growth Avenue account, before the
account's first run: the first step of getting started, or Settings →
Workspace ("Bring my Answerkit workspace"). It works once, within an hour. `connect` sends
the workspace as it is: settings, profile, facts, questions, every check
and report, the plan, drafts and their versions. It never sends `.env`,
key files (`*.key.json`) or the cache, and it refuses to send anything if
another file looks like it holds a key. `sources/` (copies of your site,
and your private evidence) stays behind unless you add `--with-sources`.
This folder stays as it was.

`connect` is the only command that sends your workspace anywhere, and only
when you run it with `--yes`.

## Moving back: export and `unpack`

A hosted account exports as an Answerkit bundle, the same format
`connect` sends. To carry on with the kit yourself:

```sh
npx answerkit unpack <export.answerkit.gz> answerkit
```

Every file name and checksum is checked before anything is written, and
existing files that differ are only replaced with `--overwrite`. Keys
never travel in a bundle: copy `.env.example` to `.env` and type yours in.

## Your own copy

`npx answerkit pack [file]` writes the same bundle to a file on this
computer, for a backup or to move the workspace to another machine.
Nothing leaves the computer. Word documents (`content/<piece>/*.docx`) are left out of
bundles, as they're made again from the draft whenever wanted; a bundle
that holds them, from an older kit, still unpacks.
