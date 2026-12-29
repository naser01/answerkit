-- =====================================================================
-- The bridge: a kit workspace in, a workspace out, and a
-- hosted account handed over to Managed without starting again.
--
-- * kit_connect_codes: one-time codes a brand's client admins and
--   managers make on the Setup page, for `answerkit connect --code`.
--   Only a hash is kept (the code is shown once); each works once,
--   within an hour, and only before the account's first run. Only the
--   server reads or writes them.
-- * workspaces gains: when a kit workspace arrived and what the kit had
--   already spent that month (so the hosted plan's monthly cap isn't
--   eaten by spending with the person's own keys); how many articles the
--   workspace already had when its trial started (the trial counts only
--   the ones it writes); and, for a brand handed over to Managed, when
--   and from which plan (its writing, fixes and audit carry on as on
--   that plan), and when the client asked for it.
-- * workspace_events also records a workspace arriving from the kit, an
--   export, a request to be managed and the handover itself.
-- =====================================================================

create table public.kit_connect_codes (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  code_hash        text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null,
  -- Set when a bundle is being taken in (cleared again if it's refused, so the code can be retried).
  used_at          timestamptz,
  outcome          jsonb
);
create index kit_connect_codes_org_idx on public.kit_connect_codes (organization_id, created_at desc);

alter table public.kit_connect_codes enable row level security;
-- No policies: nobody reads or writes codes through the portal's database access.
revoke all on public.kit_connect_codes from anon, authenticated;

alter table public.workspaces
  add column connected_at          timestamptz,
  add column connected_spend_usd   numeric(10, 4) not null default 0 check (connected_spend_usd >= 0),
  add column trial_written_before  integer not null default 0 check (trial_written_before >= 0),
  add column managed_since         timestamptz,
  add column managed_from          text check (managed_from in ('starter', 'growth', 'pro')),
  add column handover_requested_at timestamptz,
  add constraint workspaces_managed_from_managed check (managed_from is null or plan = 'managed');

alter table public.workspace_events
  drop constraint workspace_events_action_check,
  add constraint workspace_events_action_check
    check (action in ('comment', 'revise', 'approve', 'dismiss', 'restore', 'publish', 'connect', 'disconnect',
                      'kit_connect', 'export', 'handover_request', 'handover')),
  drop constraint workspace_events_piece_named,
  add constraint workspace_events_piece_named
    check ((piece is null) = (action in ('connect', 'disconnect', 'kit_connect', 'export', 'handover_request', 'handover')));
