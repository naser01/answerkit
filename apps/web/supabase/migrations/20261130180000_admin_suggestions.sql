-- =====================================================================
-- Admin tools: staff roles, content suggestions, approvals
--
-- Staff:
-- * owner       sees and manages every brand
-- * strategist  sees and manages the brands assigned to them
-- * writer      sees the brands assigned to them and edits briefs only
--
-- A suggestion moves:  new → briefing → awaiting_client → approved
--                                                       → changes_requested → briefing …
--                                                       → rejected
--                      new / briefing → dismissed (by staff)
-- The database enforces who may make each move and logs every move.
-- Clients only ever see suggestions that were sent to them.
-- =====================================================================

create table public.agency_assignments (
  user_id          uuid not null references public.agency_members (user_id) on delete cascade,
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  created_at       timestamptz not null default now(),
  primary key (user_id, organization_id)
);
create index agency_assignments_org_idx on public.agency_assignments (organization_id);
alter table public.agency_assignments enable row level security;

-- ---------- Who may do what ----------

create function public.agency_role()
returns text
language sql stable security definer set search_path = ''
as $$
  select role from public.agency_members where user_id = (select auth.uid());
$$;

-- Replaces the first version: staff other than owners now see only their assigned brands.
create or replace function public.can_read_org(org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.agency_members m where m.user_id = (select auth.uid()) and m.role = 'owner')
      or exists (select 1 from public.agency_assignments a where a.user_id = (select auth.uid()) and a.organization_id = org)
      or exists (
        select 1 from public.organization_members m
        where m.organization_id = org and m.user_id = (select auth.uid())
      );
$$;

-- Run checks, find gaps, send work to the client.
create function public.can_manage_org(org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.agency_members m
    where m.user_id = (select auth.uid())
      and (m.role = 'owner'
           or (m.role = 'strategist'
               and exists (select 1 from public.agency_assignments a where a.user_id = m.user_id and a.organization_id = org)))
  );
$$;

-- Write and edit briefs.
create function public.can_write_content(org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.agency_members m
    where m.user_id = (select auth.uid())
      and (m.role = 'owner'
           or exists (select 1 from public.agency_assignments a where a.user_id = m.user_id and a.organization_id = org))
  );
$$;

revoke execute on function public.agency_role() from public, anon;
revoke execute on function public.can_manage_org(uuid) from public, anon;
revoke execute on function public.can_write_content(uuid) from public, anon;
grant execute on function public.agency_role() to authenticated;
grant execute on function public.can_manage_org(uuid) to authenticated;
grant execute on function public.can_write_content(uuid) to authenticated;

-- Free-check leads: owners and strategists (sales), not writers.
drop policy "agency reads leads" on public.leads;
create policy "sales staff read leads" on public.leads
  for select to authenticated
  using ((select public.agency_role()) in ('owner', 'strategist'));

-- Memberships: your own, or (for staff) those of brands you can see.
drop policy "people read their own memberships" on public.organization_members;
create policy "people read memberships they may see" on public.organization_members
  for select to authenticated
  using (user_id = (select auth.uid())
         or ((select public.agency_role()) is not null and public.can_read_org(organization_id)));

create policy "staff read assignments" on public.agency_assignments
  for select to authenticated
  using (user_id = (select auth.uid()) or (select public.agency_role()) = 'owner');

-- ---------- Suggestions ----------

create table public.content_suggestions (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  question_id      uuid references public.questions (id) on delete set null,
  run_id           uuid references public.check_runs (id) on delete set null,
  kind             text not null check (kind in ('new_article', 'get_listed')),
  -- What the gap is about ("question:<id>" or "site:<domain>"); one suggestion per gap,
  -- refreshed while new, never re-raised once dismissed or decided.
  fingerprint      text not null,
  title            text not null,
  rationale        text not null,
  evidence         jsonb not null default '{}'::jsonb,
  score            numeric(6, 2) not null default 0,
  status           text not null default 'new'
                   check (status in ('new', 'dismissed', 'briefing', 'awaiting_client', 'changes_requested', 'approved', 'rejected')),
  brief            jsonb,          -- the AI's structured first draft
  brief_md         text,           -- the brief as edited by staff; what the client sees
  brief_model      text,
  brief_cost_usd   numeric(10, 6),
  client_note      text,
  sent_at          timestamptz,
  decided_at       timestamptz,
  decided_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, fingerprint)
);
create index content_suggestions_queue_idx on public.content_suggestions (organization_id, status, score desc);

create table public.suggestion_events (
  id             bigint generated always as identity primary key,
  suggestion_id  uuid not null references public.content_suggestions (id) on delete cascade,
  actor          uuid references auth.users (id) on delete set null,
  action         text not null,
  from_status    text,
  to_status      text,
  note           text,
  created_at     timestamptz not null default now()
);
create index suggestion_events_suggestion_idx on public.suggestion_events (suggestion_id, created_at);

alter table public.content_suggestions enable row level security;
alter table public.suggestion_events   enable row level security;

create policy "staff and clients read suggestions" on public.content_suggestions
  for select to authenticated
  using (public.can_read_org(organization_id)
         and ((select public.agency_role()) is not null
              or status in ('awaiting_client', 'changes_requested', 'approved', 'rejected')));

create policy "managers create suggestions" on public.content_suggestions
  for insert to authenticated
  with check (public.can_manage_org(organization_id));

create policy "staff edit suggestions" on public.content_suggestions
  for update to authenticated
  using (public.can_write_content(organization_id))
  with check (public.can_write_content(organization_id));

-- History follows the suggestion's visibility; clients see only the steps that involve them.
create policy "read suggestion history" on public.suggestion_events
  for select to authenticated
  using (exists (select 1 from public.content_suggestions s where s.id = suggestion_events.suggestion_id)
         and ((select public.agency_role()) is not null
              or action in ('sent_to_client', 'approved', 'changes_requested', 'rejected', 'recalled')));

-- Rules for portal users (server code and decide_suggestion() check their own).
create function public.suggestion_rules()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  manager boolean;
begin
  new.updated_at := now();
  if current_user <> 'authenticated' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'new' or new.decided_at is not null or new.client_note is not null then
      raise exception 'New suggestions start as new' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.organization_id <> old.organization_id or new.fingerprint <> old.fingerprint or new.kind <> old.kind
     or new.decided_by is distinct from old.decided_by or new.decided_at is distinct from old.decided_at
     or new.client_note is distinct from old.client_note then
    raise exception 'That change is not allowed' using errcode = '42501';
  end if;

  if new.status <> old.status then
    manager := public.can_manage_org(new.organization_id);
    if not (
         (old.status = 'new' and new.status in ('briefing', 'dismissed') and manager)
      or (old.status = 'dismissed' and new.status = 'new' and manager)
      or (old.status in ('briefing', 'changes_requested') and new.status = 'awaiting_client' and manager
          and coalesce(length(btrim(new.brief_md)), 0) > 0)
      or (old.status in ('briefing', 'changes_requested') and new.status = 'dismissed' and manager)
      or (old.status = 'changes_requested' and new.status = 'briefing')
      or (old.status = 'awaiting_client' and new.status = 'briefing' and manager)
    ) then
      raise exception 'Moving a suggestion from % to % is not allowed', old.status, new.status using errcode = '42501';
    end if;
    if new.status = 'awaiting_client' then
      new.sent_at := now();
    end if;
  elsif old.status in ('awaiting_client', 'approved', 'rejected')
        and (new.brief_md is distinct from old.brief_md or new.title is distinct from old.title or new.brief is distinct from old.brief) then
    raise exception 'A brief can''t change while the client has it or after they decided' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger content_suggestions_rules
  before insert or update on public.content_suggestions
  for each row execute function public.suggestion_rules();

-- Every move is logged with who made it; an action can attach a note
-- with set_config('app.event_note', ..., true).
create function public.log_suggestion_event()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  action text;
begin
  if tg_op = 'INSERT' then
    action := 'created';
  elsif new.status <> old.status then
    action := case
      when new.status = 'awaiting_client' then 'sent_to_client'
      when new.status = 'briefing' and old.status = 'new' then 'accepted'
      when new.status = 'briefing' and old.status = 'awaiting_client' then 'recalled'
      when new.status = 'briefing' then 'back_to_briefing'
      when new.status = 'new' then 'restored'
      else new.status
    end;
  elsif new.brief is distinct from old.brief then
    action := 'brief_drafted';
  elsif new.brief_md is distinct from old.brief_md then
    action := 'brief_edited';
  else
    return null;
  end if;

  insert into public.suggestion_events (suggestion_id, actor, action, from_status, to_status, note)
  values (new.id, (select auth.uid()), action,
          case when tg_op = 'UPDATE' then old.status end, new.status,
          nullif(current_setting('app.event_note', true), ''));
  return null;
end;
$$;

create trigger content_suggestions_history
  after insert or update on public.content_suggestions
  for each row execute function public.log_suggestion_event();

-- The only way a client changes anything: approve, ask for changes, or decline
-- a suggestion that was sent to them. Client admins only.
create function public.decide_suggestion(suggestion uuid, decision text, note text default null)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  current public.content_suggestions;
begin
  if decision not in ('approved', 'changes_requested', 'rejected') then
    raise exception 'Unknown decision' using errcode = '22023';
  end if;

  select * into current from public.content_suggestions where id = suggestion for update;
  if not found or not exists (
    select 1 from public.organization_members m
    where m.organization_id = current.organization_id and m.user_id = (select auth.uid()) and m.role = 'client_admin'
  ) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if current.status <> 'awaiting_client' then
    raise exception 'This suggestion is not waiting for a decision' using errcode = '55000';
  end if;
  if decision = 'changes_requested' and coalesce(btrim(note), '') = '' then
    raise exception 'Say what should change' using errcode = '22023';
  end if;

  perform set_config('app.event_note', coalesce(btrim(note), ''), true);
  update public.content_suggestions
     set status = decision, client_note = nullif(btrim(note), ''), decided_at = now(), decided_by = (select auth.uid())
   where id = suggestion;
  return decision;
end;
$$;

revoke execute on function public.decide_suggestion(uuid, text, text) from public, anon;
grant execute on function public.decide_suggestion(uuid, text, text) to authenticated;
