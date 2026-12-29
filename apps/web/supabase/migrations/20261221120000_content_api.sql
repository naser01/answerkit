-- =====================================================================
-- The content API and the build hook.
--
-- A site whose own code builds its pages (any framework, any host)
-- reads the brand's approved articles over an API, with a key, when it
-- is built or on its server, and is told to build again when they
-- change.
--
-- * content_api       one row per brand that has set it up: the address
--                     its articles live at (with {slug}, so the daily
--                     run can find each one live), its build hook and
--                     the secret the hook's calls are signed with (both
--                     sealed by the server, as a sign-in is), and what
--                     the API gave at its last change (each article's
--                     fingerprint, and when it changed), so the hook is
--                     called once per change.
-- * content_api_keys  the keys a site reads with. Only a hash of each is
--                     kept (the key is shown once, when made); two a
--                     brand at most, so one can be replaced; withdrawn by
--                     deleting the row, which ends it at once. The
--                     minute's request count is the per-key limit.
-- * The brand's client admins and managers (can_plan_content) read the
--   plain columns: never a sealed value, a hash or the article
--   fingerprints. Nothing is written from the portal; the server writes
--   after asking the database, as the signed-in user, whether they may.
-- * Keys made and withdrawn, and the API set up or removed, are in
--   workspace_events as 'connect' and 'disconnect' (kind "api-key" or
--   "api" in their detail), like the other website connections.
-- =====================================================================

create table public.content_api (
  organization_id  uuid primary key references public.organizations (id) on delete cascade,
  -- Where the site shows each article: https://example.com/blog/{slug}.
  article_address  text check (article_address is null or (char_length(article_address) <= 300 and position('{slug}' in article_address) > 0)),
  -- The build hook's address and the signing secret, sealed: v1.<key fingerprint>.<iv>.<ciphertext>.<tag>
  hook             text check (hook ~ '^v1\.[0-9a-f]{8}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  signing          text check (signing ~ '^v1\.[0-9a-f]{8}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  -- Enough of the hook to tell which it is (its host and last characters).
  hook_hint        text check (char_length(hook_hint) <= 120),
  -- slug -> { hash, piece, added, changed }: the articles as the API gave them at the last change.
  articles         jsonb not null default '{}'::jsonb check (jsonb_typeof(articles) = 'object'),
  version          integer not null default 0 check (version >= 0),
  changed_at       timestamptz,
  hook_called_at   timestamptz,
  hook_ok          boolean,
  hook_detail      text check (char_length(hook_detail) <= 500),
  updated_by       uuid references auth.users (id) on delete set null,
  updated_at       timestamptz not null default now(),
  check ((hook is null) = (signing is null) and (hook is null) = (hook_hint is null))
);

create table public.content_api_keys (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  -- sha256 of the key, in hex. The key itself is never stored.
  key_hash         text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  -- Its last four characters, so people can tell which one it is.
  key_hint         text not null check (char_length(key_hint) <= 8),
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  used_at          timestamptz,
  -- Requests in the current minute, for the per-key limit.
  minute           timestamptz,
  minute_count     integer not null default 0 check (minute_count >= 0)
);

create index content_api_keys_organization on public.content_api_keys (organization_id);

-- Two keys a brand at most (one in use, one replacing it), however many are made at once.
create function public.content_api_keys_at_most_two()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('content_api_keys:' || new.organization_id::text, 0));
  if (select count(*) from public.content_api_keys where organization_id = new.organization_id) >= 2 then
    raise exception 'two API keys at most' using errcode = 'check_violation', constraint = 'content_api_keys_at_most_two';
  end if;
  return new;
end;
$$;

create trigger content_api_keys_at_most_two
  before insert on public.content_api_keys
  for each row execute function public.content_api_keys_at_most_two();

alter table public.content_api enable row level security;
alter table public.content_api_keys enable row level security;

-- Portal users read some columns, never the sealed values, hashes or fingerprints, and write none.
revoke all on public.content_api from public, anon, authenticated;
revoke all on public.content_api_keys from public, anon, authenticated;
grant select (organization_id, article_address, hook_hint, version, changed_at, hook_called_at, hook_ok, hook_detail, updated_at)
  on public.content_api to authenticated;
grant select (id, organization_id, key_hint, created_at, used_at)
  on public.content_api_keys to authenticated;

create policy "client admins and managers see their brand's content API" on public.content_api
  for select to authenticated
  using (public.can_plan_content(organization_id));

create policy "client admins and managers see their brand's API keys" on public.content_api_keys
  for select to authenticated
  using (public.can_plan_content(organization_id));
