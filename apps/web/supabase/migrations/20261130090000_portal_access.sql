-- =====================================================================
-- Client portal access
--
-- Who can read what, enforced by the database itself:
-- * agency members (owner, strategist, writer) can read every organization
-- * client users can read only the organizations they belong to
-- * anonymous visitors can read nothing
-- * nobody can write through the public API: the portal is read-only and
--   every write goes through server code that uses the service role
-- =====================================================================

create table public.agency_members (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  role        text not null check (role in ('owner', 'strategist', 'writer')),
  created_at  timestamptz not null default now()
);

create table public.organization_members (
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  user_id          uuid not null references auth.users (id) on delete cascade,
  role             text not null default 'client_viewer' check (role in ('client_admin', 'client_viewer')),
  created_at       timestamptz not null default now(),
  primary key (organization_id, user_id)
);

create index organization_members_user_idx on public.organization_members (user_id);

alter table public.agency_members       enable row level security;
alter table public.organization_members enable row level security;

-- Membership checks used by the policies below. SECURITY DEFINER so a
-- policy can look at the membership tables without recursing into their
-- own policies; search_path is pinned so the function can't be hijacked.
create function public.is_agency_member()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.agency_members where user_id = (select auth.uid()));
$$;

create function public.can_read_org(org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.agency_members where user_id = (select auth.uid()))
      or exists (
        select 1 from public.organization_members m
        where m.organization_id = org and m.user_id = (select auth.uid())
      );
$$;

revoke execute on function public.is_agency_member() from public, anon;
revoke execute on function public.can_read_org(uuid) from public, anon;
grant execute on function public.is_agency_member() to authenticated;
grant execute on function public.can_read_org(uuid) to authenticated;

-- Read policies (select only; there are no insert, update or delete policies)

create policy "people read their own agency role" on public.agency_members
  for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_agency_member()));

create policy "people read their own memberships" on public.organization_members
  for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_agency_member()));

create policy "members read their organization" on public.organizations
  for select to authenticated
  using (public.can_read_org(id));

create policy "members read their brands" on public.brands
  for select to authenticated
  using (public.can_read_org(organization_id));

create policy "members read their questions" on public.questions
  for select to authenticated
  using (public.can_read_org(organization_id));

create policy "members read their check runs" on public.check_runs
  for select to authenticated
  using (public.can_read_org(organization_id));

create policy "members read their answers" on public.answers
  for select to authenticated
  using (exists (
    select 1 from public.check_runs r
    where r.id = answers.run_id and public.can_read_org(r.organization_id)
  ));

create policy "members read their answer mentions" on public.answer_mentions
  for select to authenticated
  using (exists (
    select 1 from public.answers a join public.check_runs r on r.id = a.run_id
    where a.id = answer_mentions.answer_id and public.can_read_org(r.organization_id)
  ));

create policy "members read their answer citations" on public.answer_citations
  for select to authenticated
  using (exists (
    select 1 from public.answers a join public.check_runs r on r.id = a.run_id
    where a.id = answer_citations.answer_id and public.can_read_org(r.organization_id)
  ));

-- The list of assistants holds no client data.
create policy "signed-in users read surfaces" on public.surfaces
  for select to authenticated
  using (true);

-- Free-check requests are agency-only.
create policy "agency reads leads" on public.leads
  for select to authenticated
  using ((select public.is_agency_member()));
