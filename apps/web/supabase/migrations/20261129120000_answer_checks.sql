-- =====================================================================
-- Answer checks
--
-- The data behind the free AI visibility check, the client portal and
-- the admin portal: we ask AI assistants the questions a client's
-- buyers ask, store each answer, and record which brands it named
-- (in order) and which pages it cited.
--
-- Security: row level security is ON for every table and there are no
-- policies yet, so the public (publishable) key can read and write
-- nothing. Server code uses the service role, which bypasses RLS.
-- Portal policies (per-organization access) come in a later migration.
-- =====================================================================

-- An agency account, a client, or a prospect who asked for a free check.
create table public.organizations (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  kind        text not null default 'client'
              check (kind in ('agency', 'client', 'prospect')),
  created_at  timestamptz not null default now()
);

-- Brands we track by name: the organization's own brand(s) and the
-- competitors it wants on its leaderboard.
create table public.brands (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  name             text not null,
  aliases          text[] not null default '{}',
  domains          text[] not null default '{}',
  role             text not null default 'self' check (role in ('self', 'competitor')),
  created_at       timestamptz not null default now(),
  unique (organization_id, name)
);

-- The buyer questions we ask on the organization's behalf.
create table public.questions (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  text             text not null,
  intent           text,
  locale           text not null default 'en',
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  unique (organization_id, text)
);

-- One way of asking: a provider, a model, with or without web search.
create table public.surfaces (
  key         text primary key,
  label       text not null,
  provider    text not null,
  model       text not null,
  web_search  boolean not null,
  settings    jsonb not null default '{}',
  created_at  timestamptz not null default now()
);

-- A batch of checks (a scheduled weekly run, a free check, a test).
create table public.check_runs (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  label            text not null,
  status           text not null default 'running'
                   check (status in ('running', 'done', 'stopped', 'failed')),
  budget_usd       numeric(10, 4),
  notes            text,
  started_at       timestamptz not null default now(),
  finished_at      timestamptz,
  unique (organization_id, label)
);

-- One question asked once on one surface. The unique key makes retries
-- safe: a re-run fills gaps instead of creating duplicates.
create table public.answers (
  id                uuid primary key default gen_random_uuid(),
  run_id            uuid not null references public.check_runs (id) on delete cascade,
  question_id       uuid not null references public.questions (id) on delete cascade,
  surface_key       text not null references public.surfaces (key),
  attempt           smallint not null default 1,
  status            text not null check (status in ('ok', 'error')),
  model             text,
  answer_text       text,
  error             text,
  input_tokens      integer,
  cached_tokens     integer,
  output_tokens     integer,
  reasoning_tokens  integer,
  search_calls      integer,
  cost_usd          numeric(10, 6),
  latency_ms        integer,
  -- filled by the mention extraction step
  extracted_at      timestamptz,
  extract_cost_usd  numeric(10, 6),
  target_named      boolean,
  target_position   smallint,
  raw               jsonb,
  created_at        timestamptz not null default now(),
  unique (run_id, question_id, surface_key, attempt)
);

-- Every company, product or tool an answer named, in order.
create table public.answer_mentions (
  id           uuid primary key default gen_random_uuid(),
  answer_id    uuid not null references public.answers (id) on delete cascade,
  position     smallint not null,
  name         text not null,
  name_key     text not null,
  kind         text,
  recommended  boolean not null default false,
  brand_id     uuid references public.brands (id) on delete set null,
  snippet      text,
  unique (answer_id, position)
);

-- Pages an answer cited as sources.
create table public.answer_citations (
  id         uuid primary key default gen_random_uuid(),
  answer_id  uuid not null references public.answers (id) on delete cascade,
  position   smallint not null,
  url        text not null,
  domain     text not null,
  title      text,
  unique (answer_id, url)
);

create index answers_question_idx on public.answers (question_id);
create index answers_run_surface_idx on public.answers (run_id, surface_key);
create index answer_mentions_name_key_idx on public.answer_mentions (name_key);
create index answer_mentions_brand_idx on public.answer_mentions (brand_id);
create index answer_citations_domain_idx on public.answer_citations (domain);

alter table public.organizations    enable row level security;
alter table public.brands           enable row level security;
alter table public.questions        enable row level security;
alter table public.surfaces         enable row level security;
alter table public.check_runs       enable row level security;
alter table public.answers          enable row level security;
alter table public.answer_mentions  enable row level security;
alter table public.answer_citations enable row level security;
