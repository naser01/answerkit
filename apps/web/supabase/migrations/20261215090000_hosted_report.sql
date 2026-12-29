-- =====================================================================
-- Tracking and the report on hosted.
--
-- * shared_reports  a read-only link to one report: a check, drawn for a
--                   period, an assistant and a topic. Made by the brand's
--                   client admins and managers; it works for 30 days at
--                   most, and ends at once when withdrawn. The page finds
--                   the brand from this row, never from the address.
-- * report_emails   each person's choice, per brand, of the emails after
--                   a check: the summary, and alerts. No row means both
--                   are on (only the brand's client admins get them).
-- * email_log       two new kinds: the summary after a check, and alerts
--                   on their own (for someone who turned the summary off).
-- * workspaces.reread_at  when the brand's older answers were read again
--                   for tone and the points made, once.
--
-- Read by the people concerned; nothing is written from the portal: the
-- server writes after asking the database, as the signed-in user, whether
-- they may.
-- =====================================================================

create table public.shared_reports (
  token            text primary key check (token ~ '^[A-Za-z0-9_-]{20,64}$'),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  check_id         text not null check (check_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'),
  -- The view it shows: { days, assistant, topic }, each checked again when the page is drawn.
  view             jsonb not null default '{}'::jsonb,
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null,
  withdrawn_at     timestamptz,
  withdrawn_by     uuid references auth.users (id) on delete set null,
  check (expires_at > created_at and expires_at <= created_at + interval '30 days')
);

create index shared_reports_org_idx on public.shared_reports (organization_id, created_at desc);

alter table public.shared_reports enable row level security;

revoke all on public.shared_reports from public, anon, authenticated;
grant select on public.shared_reports to authenticated;

create policy "client admins and managers see their brand's shared reports" on public.shared_reports
  for select to authenticated
  using (public.can_plan_content(organization_id));

create table public.report_emails (
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  user_id          uuid not null references auth.users (id) on delete cascade,
  summary          boolean not null default true,
  alerts           boolean not null default true,
  updated_at       timestamptz not null default now(),
  primary key (organization_id, user_id)
);

alter table public.report_emails enable row level security;

revoke all on public.report_emails from public, anon, authenticated;
grant select on public.report_emails to authenticated;

create policy "each person sees their own report emails" on public.report_emails
  for select to authenticated
  using (user_id = (select auth.uid()) and public.can_read_org(organization_id));

alter table public.email_log
  drop constraint email_log_kind_check,
  add constraint email_log_kind_check
    check (kind in ('brief_sent', 'brief_decided', 'invite', 'report_ready', 'test', 'signup', 'signup_exists', 'handover_request',
                    'report_summary', 'report_alerts'));

alter table public.workspaces add column reread_at timestamptz;
