-- =====================================================================
-- What the migrations expect of Supabase, for a Postgres that isn't
-- Supabase's: a local database for the suites, and later
-- for a workspace opened on one computer. Applied before the migrations,
-- as the database's owner. Applying it again changes nothing.
--
-- * The three roles a request runs as. None can sign in; the server's
--   connection becomes one of them for a transaction (hosted/lib/access.ts).
-- * Supabase's default grants on the public schema. Every new table,
--   sequence and function there is open to all three roles until a
--   migration revokes it, and row level security decides the rest. They
--   are copied so a revoke a migration forgets shows here as it would
--   there.
-- * auth.users, with the columns the code reads, and auth.uid(), word for
--   word Supabase's.
-- * storage.buckets, which one migration adds the backups' bucket to. The
--   files themselves aren't stood in for.
--
-- There is no sign-in here: who may act as whom is the server's to say.
-- =====================================================================

do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end
$$;

grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;

create table if not exists auth.users (
  id                  uuid primary key,
  aud                 varchar(255),
  role                varchar(255),
  email               varchar(255),
  encrypted_password  varchar(255),
  email_confirmed_at  timestamptz,
  invited_at          timestamptz,
  last_sign_in_at     timestamptz,
  raw_app_meta_data   jsonb,
  raw_user_meta_data  jsonb,
  created_at          timestamptz,
  updated_at          timestamptz,
  banned_until        timestamptz,
  deleted_at          timestamptz
);
create unique index if not exists users_email_key on auth.users (email);
alter table auth.users enable row level security;

create or replace function auth.uid()
returns uuid
language sql stable
as $$
  select
  coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

create schema if not exists storage;
create table if not exists storage.buckets (
  id                  text primary key,
  name                text not null unique,
  public              boolean default false,
  file_size_limit     bigint,
  allowed_mime_types  text[]
);
alter table storage.buckets enable row level security;
