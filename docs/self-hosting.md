# Run your own server

The portal for a team, or for your clients: people sign in, see the brands
they were given, and the daily job checks, writes and audits by itself. For
one person on one computer none of this is needed: `npx answerkit open` is
enough.

It runs in one container beside a [Supabase](https://supabase.com) project,
which keeps the database, the sign-ins and the nightly backups. It's the
same code a hosted service runs, but young: read
[what to know first](#what-to-know-first).

You need:

- a server that stays on, with [Docker](https://docs.docker.com/engine/install/),
  4 GB of memory for the build, and a disk that lasts;
- a Supabase project (the free one will do to start);
- a domain name, for people other than you;
- your own keys for the AI assistants (`docs/costs.md` says what they
  cost). Without them the site audits still run.

## 1. Supabase

Make a project, in a region near your server: each page asks the database a
few times.

1. **Authentication, Sign In / Providers:** turn **off** "Allow new users to
   sign up". The portal makes accounts itself, for the people you invite;
   with this on, anyone could make one.
2. **Authentication, URL Configuration:** set the Site URL to the address
   people will open.
3. Keep these at hand for the next step: the project's URL, its publishable
   and secret keys (Settings, API Keys), and the connection string
   (Connect).

You can host Supabase yourself too
([its guide](https://supabase.com/docs/guides/self-hosting)). A database
that has no encryption, on a private network, needs `?sslmode=disable` at
the end of `DATABASE_URL`.

## 2. The code and its settings

```sh
git clone https://github.com/naser01/answerkit.git
cd answerkit/apps/web
cp .env.example .env
```

A release's tag (`git clone --branch v0.12.0 ...`) stays as it is; `main`
is what comes next. Fill in `.env`. These are needed:

| Setting | What it is |
|---|---|
| `SITE_URL` | The address people open, like `https://portal.example.com`. No slash at the end |
| `DATABASE_URL` | Supabase's direct connection string, with your database password in it. A password with signs such as `@` or `#` has to be [percent-encoded](https://developer.mozilla.org/en-US/docs/Glossary/Percent-encoding) |
| `DATABASE_POOLER_HOST` | The host of Supabase's **session pooler** (Connect, Session pooler), like `aws-1-eu-central-1.pooler.supabase.com`. Needed unless your server has IPv6: the direct host answers on nothing else |
| `NEXT_PUBLIC_SUPABASE_URL` | The project's URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Its publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | Its secret key. It can do anything in the project: it goes here and nowhere else |
| `CONNECTIONS_KEY` | 32 random bytes. It seals the sign-ins to your clients' websites; keep a copy somewhere safe, since without it they have to connect again |
| `CRON_SECRET` | A long random value that starts the daily job |

For each of the last two, a new value from:

```sh
docker run --rm node:22-slim node -p "crypto.randomBytes(32).toString('base64')"
```

And these are worth setting:

| Setting | Without it |
|---|---|
| `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, or both | No question is asked and nothing is written |
| `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | ChatGPT and Gemini as people see them in the app, and Google's AI answers, can't be asked. The limits ask those until you [choose others](#4-the-first-brand) |
| `RESEND_API_KEY`, `EMAIL_FROM` | No email is sent. You give people their links yourself, and nobody can reset a password alone. The domain in `EMAIL_FROM` has to be verified in [Resend](https://resend.com/domains) |
| `NEXT_PUBLIC_INSTANCE_NAME`, `NEXT_PUBLIC_SUPPORT_EMAIL` | It's called Answerkit, and says no address to write to |

`.env.example` has the rest, each with a line on what it's for. The values
that start with `NEXT_PUBLIC_`, and `SITE_URL`, are built into the pages:
build again after changing one.

## 3. Build and start

```sh
docker compose build                                  # some minutes
docker compose run --rm web npm run db:migrate        # makes the tables
docker compose run --rm web npm run portal:users -- agency you@example.com --role owner
docker compose up -d
```

The third command prints a link, once: open it when the server is up and
choose your password. (It lasts an hour; `portal:users -- link you@example.com`
makes another.)

The server answers on `127.0.0.1:3000` only (`WEB_PORT` in `.env` changes
the number). Put a web server with a certificate in front of it. With
[Caddy](https://caddyserver.com), the whole of its file is:

```text
portal.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

Then ask whether everything is in place. It says what to do about anything
that isn't, prints no secret and spends nothing:

```sh
docker compose exec web npm run check:server
```

## 4. The first brand

Every brand has limits: how many questions, which assistants, how much
writing, and a cap in dollars that a run can't pass. There are three sets,
Starter, Growth and Pro, and you pick one for each brand. They're yours to
change, and nobody pays you or us for them: sign in, open **Admin, Limits**,
and set each as you want it.

![Admin, Limits: what each set allows, and the form that changes it](images/limits.webp)

**Without a DataForSEO account, do this first:** on the set you'll use, tick
other assistants (each says when it needs that account) and untick those
that need it, since the sets as they come ask the apps through DataForSEO.
Asked through an API, a question costs more (about $0.02), so ask fewer, or
weekly.

```sh
docker compose exec web npm run workspaces -- create --name "Acme" --website https://acme.example --plan starter
docker compose exec web npm run workspaces -- audit --org acme          # free: reads the site
docker compose exec web npm run workspaces -- questions --org acme      # first questions, from the site (about $0.001)
docker compose exec web npm run portal:users -- invite client@acme.example --org acme --role client_admin
```

A brand's facts, questions and competitors are on its Settings pages, and
drafts are only as good as its facts. A workspace you already have on your
computer comes along whole: `npx answerkit pack acme.json.gz` makes a file of
it (never the keys), then:

```sh
docker compose cp acme.json.gz web:/tmp/
docker compose exec web npm run workspaces -- restore --org acme --from /tmp/acme.json.gz
```

The next morning the daily job takes over. To run a brand now:
`npm run workspaces -- run --org acme` (it spends, within its caps).

## 5. The daily job, backups and updates

- **The daily job** is called at 04:00, 05:00 and 06:00 UTC by the `daily`
  service: `docker compose logs daily` shows what each call did. Another
  scheduler can do it instead, with
  `Authorization: Bearer <CRON_SECRET>` to `/api/cron/daily`; it answers when
  it's done, up to five minutes later.
- **Backups.** Before the day's runs, each workspace that changed is stored
  in a private Supabase bucket, the last 14 kept.
  `npm run workspaces -- backups --org acme` lists them, and
  `restore --org acme --backup latest --replace` puts one back. The database
  itself is backed up by Supabase according to your plan with them: the free
  one makes none.
- **Two things hold everything:** the database, and the `data` volume, with
  a folder for each brand.
- **Update** by taking the new code, then the same steps in the same order:

  ```sh
  git pull                                            # or: git fetch --tags && git checkout v<version>
  docker compose build
  docker compose run --rm web npm run db:migrate
  docker compose up -d
  ```

Run one copy of the web service: a brand's workspace is a folder on its
disk.

## Other hosts

Anything that runs a container and gives it a disk will do. Build
`apps/web/Dockerfile` from the repository's folder with the build
arguments it lists (`SITE_URL` and the `NEXT_PUBLIC_` ones), mount a disk at
`/data`, use `/api/health` as the health check, and call the daily job over
a private address, since many hosts cut a request off after a minute or
two. The container runs as the user `node` (1000), who has to be able to
write to `/data`.

## Optional

- **Sign in with Google**, for people who already have an account: make an
  OAuth client in Google Cloud, whose redirect URI is
  `https://<project>.supabase.co/auth/v1/callback`; turn Google on in
  Supabase (Authentication, Sign In / Providers) with it; add
  `<SITE_URL>/auth/callback` to Supabase's Redirect URLs; set
  `GOOGLE_SIGN_IN=on`.
- **Search Console and Google Analytics:** a Google service account's key,
  in base64, in `GOOGLE_SERVICE_ACCOUNT_JSON`. Each brand then adds that
  account's address to its own property.
- **Buttons that connect a repository.** Without them a brand pastes a
  GitHub token. Each host needs an app of yours:
  - GitHub (a GitHub App): callback `<SITE_URL>/api/connect/github/callback`,
    setup URL `<SITE_URL>/api/connect/github/setup` with "Redirect on
    update", no webhook, "Request user authorization during installation"
    off; Contents and Pull requests read and write, Metadata read-only.
  - GitLab: redirect URI `<SITE_URL>/api/connect/gitlab/callback`,
    confidential, scope `api`.
  - Bitbucket (an OAuth consumer): callback
    `<SITE_URL>/api/connect/bitbucket/callback`; Account read, Repositories
    write, Pull requests write.
- **Selling plans** with [Paddle](https://paddle.com): set the four
  `PADDLE_` settings (try its sandbox first, with
  `PADDLE_ENVIRONMENT=sandbox`), send its notifications (`subscription.*`,
  `transaction.completed`, `transaction.paid`, `adjustment.*`) to
  `<SITE_URL>/api/billing/paddle`, set its default payment link to
  `<SITE_URL>/pay`, then `npm run billing -- setup` makes a price for each
  plan. Until Paddle is set up there are no prices or payment screens
  anywhere; from then on **Admin, Limits** is **Admin, Plans**, with a price
  on each, and each brand has a Billing page. `signUps` in `apps/web/instance.config.ts` opens the free trial at
  `/start` to anyone: it spends your keys, so read what it does first.

## What to know first

- **Your clients' website sign-ins are yours to guard.** They're sealed with
  `CONNECTIONS_KEY` and never shown on a screen, but whoever has both that
  key and the database can open them.
- **The caps are the kit's own**: nothing starts a call that could pass a
  run's or a month's. They're the only thing between a mistake and your bill
  with a provider, so set the providers' own limits too.
- **The licence of the portal is AGPL-3.0.** Run it, change it, charge for
  it; if other people use a changed version over a network, offer them its
  source.
- **It needs Supabase's sign-in.** Another sign-in system, or a plain
  Postgres alone, isn't supported on a server.
- **The audit's browser** (for pages drawn by JavaScript) isn't in the
  container: such pages are read as crawlers get them.

When something fails, start with `npm run check:server` and
`docker compose logs web`.
