-- Settings, team, account and getting started.
--
-- Team (Settings → Team): the brand's client admins, and the agency's
-- owner, see who has access and invite, change or remove people. The
-- server asks the database, as them, for can_manage_members before it
-- changes organization_members with its own connection; the last client
-- admin is never removed or made a viewer (checked by the server, inside
-- one transaction that locks the brand's members). People read the list
-- through brand_members(), which gives nothing to anyone else: a viewer
-- still sees only their own membership row.
--
-- workspace_events records four new actions, each without a piece:
--   'business'  what the brand sells and who buys it, changed in Settings
--   'fact'      a fact added, corrected or taken out (detail.decision:
--               add, change, remove; detail.section)
--   'member'    someone invited, their role changed, removed, or their
--               invitation sent again (detail.decision: invite, role,
--               remove, resend; detail.member: their user id; no address)
--   'welcome'   a step of getting started saved (detail.step)
-- Questions and competitors changed in Settings use 'question' and
-- 'track', as on Visibility (detail.decision adds resume, reword and
-- remove).
--
-- Getting started runs the site's first audit while the person fills in
-- setup (decision 10). It works on a copy of the workspace, so setup's
-- saves are never kept waiting, and files its result back under the
-- workspace's lock; workspaces.first_audit says how far it has got.
--
-- Two new emails: 'password_reset' (asked for on the sign-in page) and
-- 'trial_note' (when the trial's last article is written, and three days
-- before its end). password_resets counts the requests, so an address
-- gets at most three a day and a visitor can't ask for hundreds; the
-- page's reply is the same whether or not the address has an account.

create function public.can_manage_members(org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.agency_members m where m.user_id = (select auth.uid()) and m.role = 'owner')
      or exists (
        select 1 from public.organization_members m
        where m.organization_id = org and m.user_id = (select auth.uid()) and m.role = 'client_admin'
      );
$$;
revoke execute on function public.can_manage_members(uuid) from public, anon;
grant execute on function public.can_manage_members(uuid) to authenticated;

create function public.brand_members(org uuid)
returns table (user_id uuid, email text, role text, since timestamptz, signed_in boolean)
language sql stable security definer set search_path = ''
as $$
  select m.user_id, u.email::text, m.role, m.created_at, u.last_sign_in_at is not null
  from public.organization_members m
  join auth.users u on u.id = m.user_id
  where m.organization_id = org and public.can_manage_members(org)
  order by m.created_at, u.email;
$$;
revoke execute on function public.brand_members(uuid) from public, anon;
grant execute on function public.brand_members(uuid) to authenticated;

alter table public.workspaces
  add column first_audit jsonb;

create table public.password_resets (
  id          bigint generated always as identity primary key,
  email       text not null,
  ip_hash     text,
  created_at  timestamptz not null default now()
);
create index password_resets_email_idx on public.password_resets (lower(email), created_at);
create index password_resets_ip_idx on public.password_resets (ip_hash, created_at);
alter table public.password_resets enable row level security;
revoke all on public.password_resets from public, anon, authenticated;

alter table public.email_log
  drop constraint email_log_kind_check,
  add constraint email_log_kind_check
    check (kind in ('brief_sent', 'brief_decided', 'invite', 'report_ready', 'test', 'signup', 'signup_exists', 'handover_request',
                    'report_summary', 'report_alerts', 'draft_ready', 'password_reset', 'trial_note'));

alter table public.workspace_events
  drop constraint workspace_events_action_check,
  add constraint workspace_events_action_check
    check (action in ('comment', 'revise', 'approve', 'dismiss', 'restore', 'publish', 'live', 'connect', 'disconnect',
                      'kit_connect', 'export', 'handover_request', 'handover',
                      'edit', 'answer', 'topic', 'reschedule', 'preferences',
                      'track', 'question', 'statement', 'kind',
                      'fix', 'audit', 'test_draft', 'search_data',
                      'business', 'fact', 'member', 'welcome')),
  drop constraint workspace_events_piece_named,
  add constraint workspace_events_piece_named
    check ((piece is null) = (action in ('connect', 'disconnect', 'kit_connect', 'export', 'handover_request', 'handover', 'preferences',
                                         'track', 'question', 'statement', 'kind',
                                         'fix', 'audit', 'test_draft', 'search_data',
                                         'business', 'fact', 'member', 'welcome')));
