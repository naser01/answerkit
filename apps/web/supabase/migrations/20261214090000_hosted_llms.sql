-- =====================================================================
-- llms.txt from this server: the last resort, for a site
-- that can't serve the file itself (no repository, plugin or setting of
-- its own). Off by default. Turned on, the brand's current llms.txt and
-- llms-full.txt, as its workspace has them, are served at
-- /h/<key>/llms.txt and /h/<key>/llms-full.txt, and the site forwards
-- /llms.txt there with one rule. It works only while the account does,
-- unlike everything else we publish, which lives on the brand's own site.
--
-- * hosted_llms  one row per brand that has turned it on at least once.
--                The key is random, made by the server, and stays the
--                same when it is turned off and on again, so the site's
--                rule keeps working. The address finds the brand from
--                this row, never from the address itself.
-- * The brand's client admins and managers (can_plan_content) read their
--   row, for the address; nothing is written from the portal; the server
--   writes after asking.
-- =====================================================================

create table public.hosted_llms (
  organization_id  uuid primary key references public.organizations (id) on delete cascade,
  key              text not null unique check (key ~ '^[A-Za-z0-9_-]{20,64}$'),
  enabled          boolean not null default false,
  changed_by       uuid references auth.users (id) on delete set null,
  changed_at       timestamptz not null default now()
);

alter table public.hosted_llms enable row level security;

revoke all on public.hosted_llms from public, anon, authenticated;
grant select on public.hosted_llms to authenticated;

create policy "client admins and managers see their brand's hosted llms.txt" on public.hosted_llms
  for select to authenticated
  using (public.can_plan_content(organization_id));
