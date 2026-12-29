-- =====================================================================
-- Free checks from the website
--
-- * leads: what a visitor submits on the website, plus the question
--   set drafted from their site for the agency to review
-- * answers double as a job queue: rows are created as 'pending' when
--   a run is planned, then claimed one at a time by the processor
-- * check_runs get a private, expiring report link token
-- * organizations get a slug (prospects can share a brand name)
-- =====================================================================

alter table public.organizations add column slug text;
update public.organizations
  set slug = trim(both '-' from regexp_replace(lower(name), '[^a-z0-9]+', '-', 'g'))
  where slug is null;
alter table public.organizations alter column slug set not null;
alter table public.organizations add constraint organizations_slug_key unique (slug);
alter table public.organizations drop constraint if exists organizations_name_key;
alter table public.organizations add column website text;

alter table public.check_runs drop constraint if exists check_runs_status_check;
alter table public.check_runs add constraint check_runs_status_check
  check (status in ('queued', 'running', 'done', 'stopped', 'failed'));
alter table public.check_runs
  add column settings jsonb not null default '{}',
  add column report_token text unique,
  add column report_expires_at timestamptz;

alter table public.answers drop constraint if exists answers_status_check;
alter table public.answers add constraint answers_status_check
  check (status in ('pending', 'running', 'ok', 'error'));
alter table public.answers
  add column tries smallint not null default 0,
  add column claimed_at timestamptz;
create index answers_queue_idx on public.answers (run_id, status) where status <> 'ok';

create table public.leads (
  id               uuid primary key default gen_random_uuid(),
  brand_name       text not null,
  website          text not null,
  email            text not null,
  status           text not null default 'new'
                   check (status in ('new', 'drafted', 'checking', 'ready', 'sent', 'rejected')),
  -- drafted from the prospect's website: category, audience, questions, competitors
  draft            jsonb,
  draft_error      text,
  organization_id  uuid references public.organizations (id) on delete set null,
  run_id           uuid references public.check_runs (id) on delete set null,
  -- salted hash of the visitor's IP, only used for rate limiting
  ip_hash          text,
  source           text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index leads_created_idx on public.leads (created_at desc);
create index leads_ip_idx on public.leads (ip_hash, created_at);
create index leads_email_idx on public.leads (lower(email), created_at);

alter table public.leads enable row level security;
