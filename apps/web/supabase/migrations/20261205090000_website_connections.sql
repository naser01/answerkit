-- =====================================================================
-- Website connections
--
-- A brand connects its website once (WordPress, Webflow or a GitHub
-- repository), and approved drafts go to it as drafts: a WordPress draft
-- post, a Webflow draft item, or a pull request. Word documents need no
-- connection.
--
-- * website_connections  one per brand and kind: the site's settings, and
--                        its sign-in sealed by the server (AES-256-GCM,
--                        with a key the database never sees, bound to the
--                        brand and kind)
-- * The sealed sign-in can't be read through the portal at all: portal
--   users are only granted the other columns, and only the brand's
--   client admins and managers (can_plan_content) see the rows. Nothing
--   is written from the portal; the server writes after asking.
-- * workspace_events also records a piece sent to the site, and a site
--   connected or removed.
-- =====================================================================

create table public.website_connections (
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  kind             text not null check (kind in ('wordpress', 'webflow', 'github')),
  -- What isn't secret: the site's address and user, the collection, the repository, its branch and folder.
  settings         jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  -- The sign-in, sealed: v1.<key fingerprint>.<iv>.<ciphertext>.<tag>
  secret           text not null check (secret ~ '^v1\.[0-9a-f]{8}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  -- Its last four characters, so people can tell which one it is.
  secret_hint      text not null check (char_length(secret_hint) <= 8),
  checked_at       timestamptz,
  check_ok         boolean,
  check_detail     text check (char_length(check_detail) <= 500),
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_by       uuid references auth.users (id) on delete set null,
  updated_at       timestamptz not null default now(),
  primary key (organization_id, kind)
);

alter table public.website_connections enable row level security;

-- Portal users read some columns, never the sealed sign-in, and write none.
revoke all on public.website_connections from public, anon, authenticated;
grant select (organization_id, kind, settings, secret_hint, checked_at, check_ok, check_detail, created_at, updated_at)
  on public.website_connections to authenticated;

create policy "client admins and managers see their site's connections" on public.website_connections
  for select to authenticated
  using (public.can_plan_content(organization_id));

-- The history now has pieces sent to the site, and connections made or removed (which name no piece).
alter table public.workspace_events
  drop constraint workspace_events_action_check,
  add constraint workspace_events_action_check
    check (action in ('comment', 'revise', 'approve', 'dismiss', 'restore', 'publish', 'connect', 'disconnect')),
  alter column piece drop not null,
  add constraint workspace_events_piece_named
    check ((piece is null) = (action in ('connect', 'disconnect')));
