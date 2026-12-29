-- =====================================================================
-- Article tracking
--
-- For each client article: daily views and AI-assistant visits from the
-- client's Google Analytics, Google clicks from their Search Console,
-- and how often our answer checks saw AI cite it.
--
-- Clients read their own rows (same rules as the portal's other tables); only server code
-- with the service role writes.
-- =====================================================================

-- One normal form for page addresses, so "https://www.acme.com/blog/x/",
-- "http://acme.com//blog/x?utm=1" and "acme.com/blog/x" all match.
-- hosted/google/targets.ts has the same function in TypeScript; the test
-- in hosted/tests/articles.ts checks the two agree.
create function public.url_key(url text)
returns text
language sql immutable parallel safe set search_path = ''
as $$
  select regexp_replace(
           regexp_replace(
             regexp_replace(lower(split_part(split_part(btrim(url), '#', 1), '?', 1)), '^[a-z][a-z0-9+.-]*://(www\.)?', ''),
             '/{2,}', '/', 'g'),
           '/$', '');
$$;

create index answer_citations_url_key_idx on public.answer_citations (public.url_key(url));

-- Which of the client's Google properties we read (read-only access they
-- grant to our service account).
create table public.analytics_connections (
  organization_id  uuid primary key references public.organizations (id) on delete cascade,
  ga4_property_id  text check (ga4_property_id ~ '^[0-9]{4,20}$'),
  gsc_site_url     text check (gsc_site_url ~ '^(sc-domain:[a-z0-9.-]+|https?://[^[:space:]]+/)$'),
  -- Last sync per source: {"ga4": {"status": "ok", "at": ..., "error": null, "rows": 12}, "gsc": {...}}
  last_sync        jsonb not null default '{}'::jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create table public.articles (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  url              text not null,
  url_key          text not null,
  title            text,
  published_on     date,
  status           text not null default 'published' check (status in ('planned', 'published', 'retired')),
  created_at       timestamptz not null default now(),
  unique (organization_id, url_key),
  check (url_key = public.url_key(url))
);

-- The tracked questions an article is meant to help win.
create table public.article_questions (
  article_id   uuid not null references public.articles (id) on delete cascade,
  question_id  uuid not null references public.questions (id) on delete cascade,
  primary key (article_id, question_id)
);

-- One row per article per day. Each sync rewrites the days it covers, so
-- running it twice never double-counts. Null means "not measured", which
-- the portal shows differently from zero.
create table public.article_daily (
  article_id       uuid not null references public.articles (id) on delete cascade,
  day              date not null,
  views            integer,
  sessions         integer,
  ai_sessions      integer,
  ai_sources       jsonb,
  gsc_clicks       integer,
  gsc_impressions  integer,
  gsc_position     numeric(6, 2),
  ga4_synced_at    timestamptz,
  gsc_synced_at    timestamptz,
  primary key (article_id, day)
);

create index articles_organization_idx on public.articles (organization_id);
create index article_questions_question_idx on public.article_questions (question_id);

alter table public.analytics_connections enable row level security;
alter table public.articles              enable row level security;
alter table public.article_questions     enable row level security;
alter table public.article_daily         enable row level security;

create policy "members read their analytics connection" on public.analytics_connections
  for select to authenticated
  using (public.can_read_org(organization_id));

create policy "members read their articles" on public.articles
  for select to authenticated
  using (public.can_read_org(organization_id));

create policy "members read their article questions" on public.article_questions
  for select to authenticated
  using (exists (
    select 1 from public.articles a
    where a.id = article_questions.article_id and public.can_read_org(a.organization_id)
  ));

create policy "members read their article traffic" on public.article_daily
  for select to authenticated
  using (exists (
    select 1 from public.articles a
    where a.id = article_daily.article_id and public.can_read_org(a.organization_id)
  ));
