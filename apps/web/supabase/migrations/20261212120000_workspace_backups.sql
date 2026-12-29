-- =====================================================================
-- Nightly workspace backups. The daily job packs each
-- workspace (the same bundle as the Setup page's download, never keys)
-- and keeps it in Supabase Storage, so one account can be put back on
-- its own: `npm run workspaces -- restore --org <brand> --backup latest`.
-- The host's volume backups cover the whole disk; these cover one account
-- at a time, and live off the host.
--
-- * Bucket workspace-backups: private. There are no Storage policies, so
--   only the server (with the service role key) reads or writes it.
-- * workspace_backups: one row per stored bundle. A workspace that hasn't
--   changed since its latest backup isn't stored again: that row's
--   checked_at moves on instead. The newest 14 per workspace are kept.
--   Only the server reads or writes it.
-- =====================================================================

create table public.workspace_backups (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  object_path      text not null unique check (object_path ~ '^[0-9a-f-]{36}/[0-9TZ-]+\.answerkit\.gz$'),
  taken_at         timestamptz not null default now(),
  -- When the workspace was last found unchanged from this backup.
  checked_at       timestamptz not null default now(),
  files            integer not null check (files >= 0),
  -- The workspace's size, and the stored (gzipped) bundle's.
  bytes            bigint not null check (bytes >= 0),
  stored_bytes     bigint not null check (stored_bytes > 0),
  -- Over every file's path and checksum: equal means nothing changed.
  content_sha256   text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  -- Of the stored bundle, checked again before a restore.
  file_sha256      text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  kit              text not null
);
create index workspace_backups_org_idx on public.workspace_backups (organization_id, taken_at desc);

alter table public.workspace_backups enable row level security;
-- No policies: nobody reads or writes backups through the portal's database access.
revoke all on public.workspace_backups from anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('workspace-backups', 'workspace-backups', false, 52428800, array['application/gzip'])
on conflict (id) do nothing;
