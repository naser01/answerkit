-- =====================================================================
-- Email log
--
-- One row per email we send (or would have sent). The dedupe key makes
-- each notification go out once, even if the action that triggers it is
-- repeated. Written only by server code; staff can read the log for the
-- brands they work on.
-- =====================================================================

create table public.email_log (
  id               bigint generated always as identity primary key,
  kind             text not null check (kind in ('brief_sent', 'brief_decided', 'invite', 'report_ready', 'test')),
  dedupe_key       text not null unique,
  organization_id  uuid references public.organizations (id) on delete cascade,
  suggestion_id    uuid references public.content_suggestions (id) on delete set null,
  to_email         text not null,
  delivered_to     text,                 -- differs from to_email while testing (EMAIL_REDIRECT_TO)
  subject          text not null,
  status           text not null check (status in ('sent', 'skipped', 'failed')),
  provider_id      text,
  error            text,
  created_at       timestamptz not null default now()
);

create index email_log_suggestion_idx on public.email_log (suggestion_id, created_at);
create index email_log_org_idx on public.email_log (organization_id, created_at);

alter table public.email_log enable row level security;

create policy "staff read their brands' email log" on public.email_log
  for select to authenticated
  using ((select public.agency_role()) is not null
         and (organization_id is null and (select public.agency_role()) in ('owner', 'strategist')
              or public.can_read_org(organization_id)));
