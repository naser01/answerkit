-- =====================================================================
-- Screens over the workspace
--
-- Clients and staff now work on a brand's content plan and drafts in the
-- browser: comment on a draft, ask for a revision, approve it, dismiss a
-- planned piece or bring it back. The change itself is made in the
-- brand's workspace by the kit's own functions, exactly as the kit's
-- commands make it. The database decides who may do each, and keeps a
-- record of who did what (the workspace's files don't say who).
--
-- * can_review_drafts   comment on a draft and ask for a revision
-- * can_approve_drafts  approve a draft
-- * can_plan_content    dismiss a planned piece, or bring it back
-- * workspace_events    who did what, from the browser (server only)
-- =====================================================================

-- Comment and revise: the brand's client admins, and staff who write for the brand.
create function public.can_review_drafts(org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.can_write_content(org)
      or exists (
        select 1 from public.organization_members m
        where m.organization_id = org and m.user_id = (select auth.uid()) and m.role = 'client_admin'
      );
$$;

-- Approve: the brand's client admins, and the agency's owner on their behalf.
create function public.can_approve_drafts(org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.agency_members m where m.user_id = (select auth.uid()) and m.role = 'owner')
      or exists (
        select 1 from public.organization_members m
        where m.organization_id = org and m.user_id = (select auth.uid()) and m.role = 'client_admin'
      );
$$;

-- Dismiss or restore a piece in the plan: the brand's client admins, and staff who manage the brand.
create function public.can_plan_content(org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.can_manage_org(org)
      or exists (
        select 1 from public.organization_members m
        where m.organization_id = org and m.user_id = (select auth.uid()) and m.role = 'client_admin'
      );
$$;

revoke execute on function public.can_review_drafts(uuid) from public, anon;
revoke execute on function public.can_approve_drafts(uuid) from public, anon;
revoke execute on function public.can_plan_content(uuid) from public, anon;
grant execute on function public.can_review_drafts(uuid) to authenticated;
grant execute on function public.can_approve_drafts(uuid) to authenticated;
grant execute on function public.can_plan_content(uuid) to authenticated;

-- Written by the server after a change it was allowed to make (no insert
-- policy: a portal user can't add or alter history).
create table public.workspace_events (
  id               bigint generated always as identity primary key,
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  actor            uuid references auth.users (id) on delete set null,
  by_agency        boolean not null,
  action           text not null check (action in ('comment', 'revise', 'approve', 'dismiss', 'restore')),
  -- The piece's id in the workspace's plan (its folder under content/).
  piece            text not null check (piece ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  detail           jsonb not null default '{}'::jsonb,
  created_at       timestamptz not null default now()
);
create index workspace_events_piece_idx on public.workspace_events (organization_id, piece, created_at);

alter table public.workspace_events enable row level security;

create policy "members read their workspace history" on public.workspace_events
  for select to authenticated
  using (public.can_read_org(organization_id));
