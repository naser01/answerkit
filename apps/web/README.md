# The Answerkit portal

The kit in a browser, for a team or for your clients: what AI assistants
say about each brand, the drafts waiting for a yes, the site's health, and
what changed. Next.js, Postgres and the kit itself
([`packages/core`](../../packages/core)): a brand's data is an ordinary
Answerkit workspace on the server's disk, and it can be downloaded whole.

On your own computer, for one workspace, there is nothing to set up:
`npx answerkit open` runs this app for you ([how](#on-one-computer)).

For a team or for clients, [Run your own server](../../docs/self-hosting.md)
goes from an empty Supabase project to a working one, with the
[`Dockerfile`](Dockerfile) and [`compose.yaml`](compose.yaml) here.

## Run it for development

Node 22.18 or later. The app installs a copy of the core, so build that first:

```sh
npm install && npm run build      # in the repository's own folder
cd apps/web
npm install
cp .env.example .env              # then fill in the database and sign-in
npm run db:migrate
npm run portal:users -- agency you@example.com --role owner
npm run dev
```

After changing `packages/core`, run `npm run kit` here: it builds the core
and replaces the app's copy.

## On one computer

`answerkit open` runs the same app for the one workspace in the folder it
is started in, signed in as its owner, listening on 127.0.0.1 alone. The
database is a real Postgres kept in a folder (PGlite), inside the app's own
process: no server and no port. What a screen changes, it changes in the
workspace's own files. Sign-up, teams, billing and the staff pages are
closed there, and Settings → Providers is open: keys go into the
workspace's `.env`, and nowhere else.

```sh
npm run pack                      # builds the app the command runs: .pack/answerkit-app-<version>.tgz
npm run test:local                # starts that with the command, and tries it whole
ANSWERKIT_APP_DIR=.pack/app node ../../packages/cli/dist/index.js open --demo
```

That database has one connection. Inside a transaction, use the `sql` you
were handed; asking `db()` for another there would wait for ever, so it is
refused with an error, and `test:local` looks for places that would.
`PORTAL_ONE_CONNECTION=1` puts the same rule on a server's database while
you develop.

## Test it

```sh
npm run typecheck
npm run lint
npm run test:plain                # every database suite, on a Postgres in Docker thrown away after
npm run test:plain -- billing     # one of them
```

`test:plain` needs Docker and nothing else: no keys, no account, no AI. It is
what the public CI runs. `npm run test:plain -- content-sites` is left out of
the whole because it installs two sites from npm and builds them (about two
minutes); the CI runs it on its own.

Three suites need more than a database, so the CI can't run them. They use the
Supabase project in `.env` (one of your own, made for testing), and clean up
after themselves:

| Suite | What it needs | Cost |
|---|---|---|
| `test:speed` | Supabase's sign-in, a production build (`npm run build`), and Chrome or Edge for the clicks | none |
| `test:browser` | Supabase's sign-in, the site running on port 3100, a test brand with a draft to review, and an AI key | a few cents |
| `test:signup-live` | the same, with open sign-ups on | up to $1.50, usually about $0.20 |

`test:backups` runs in both places: with Supabase's settings it also stores a
file in the real bucket, reads it back and removes it.

`npm run check:server` looks at a server that is set up: what is missing or
wrong, and what to do about it.

## What is where

```text
app/            pages and addresses
components/     what they are made of
hosted/         the work: brands, checks, drafts, billing, connections; no page code
hosted/commands/  the command line
hosted/tests/   the suites
hosted/local/   one workspace on one computer, and a stand-in for Supabase, so a plain Postgres will do
lib/server/     what a page or a button may call: every one checks who is asking
supabase/       the database's migrations
content/content-api/  the documented examples for a site built with code
```

## Make it yours

Its name, logo and help address are settings (`.env.example`). To change
more without editing the app, lay your own files over these:

| File | What it decides |
|---|---|
| `instance.config.ts` | the name, and which parts are on: open sign-up, managed brands |
| `app/(marketing)/` | the front page (as it is, it leads to the portal) |
| `app/layout.tsx`, `app/globals.css`, `components/site/Logo.tsx` | the look |
| `hosted/plan-caps.ts`, `hosted/plan-money.ts` | the plans' spending caps, and what a plan costs you |
| `hosted/tests/site-routes.ts` | your own pages, for the access test, which fails on a page it doesn't know |

## Licence

This folder is under the [GNU Affero General Public License 3.0](LICENSE)
(AGPL-3.0-only): run it, change it and share it, and if other people use your
changed version over a network, offer them its source. The rest of the
repository is MIT.
