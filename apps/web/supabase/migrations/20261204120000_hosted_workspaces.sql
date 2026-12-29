-- =====================================================================
-- Hosted workspaces
--
-- Each organization's AI checks, brand files, plan and drafts now live in
-- an Answerkit workspace: a folder of plain files on the server, one per
-- organization, named by the organization's id. The database keeps who
-- may see and change what (as before), plus:
--
-- * workspaces       the plan an account is on, and a small summary of its
--                    workspace for lists (the staff's all-brands view)
-- * workspace_locks  one run at a time per workspace (server only)
-- * report_links     private report links (/r/<token>) to a check in a
--                    workspace (server only, like check_runs' tokens before)
-- * article_targets  the questions an article should help win, by the
--                    kit's question id (questions now live in the workspace)
--
-- The tables the old engine wrote (questions, brands, check_runs, answers,
-- answer_mentions, answer_citations, surfaces, article_questions) are kept
-- as they are, read-only in practice, until the owner decides to drop them.
-- =====================================================================

create table public.workspaces (
  organization_id  uuid primary key references public.organizations (id) on delete cascade,
  plan             text not null default 'managed'
                   check (plan in ('starter', 'growth', 'pro', 'managed', 'free_check')),
  status           text not null default 'active' check (status in ('active', 'paused')),
  -- Latest numbers, refreshed after each run: {"checks": n, "latest": {...}, "previous": {...}, "monthSpendUsd": n, "waiting": n}
  summary          jsonb not null default '{}'::jsonb,
  -- The last scheduled run: {"day": ..., "steps": [...], "spentUsd": n}
  last_run         jsonb,
  last_run_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

alter table public.workspaces enable row level security;

create policy "members read their workspace" on public.workspaces
  for select to authenticated
  using (public.can_read_org(organization_id));

-- A lease: a run (or an edit) holds it until it finishes or locked_until
-- passes, so a crashed run never blocks a workspace for long.
create table public.workspace_locks (
  organization_id  uuid primary key references public.organizations (id) on delete cascade,
  token            uuid not null,
  holder           text not null,
  acquired_at      timestamptz not null default now(),
  locked_until     timestamptz not null
);

alter table public.workspace_locks enable row level security;

create table public.report_links (
  token            text primary key check (token ~ '^[A-Za-z0-9_-]{20,64}$'),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  check_id         text not null check (check_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'),
  expires_at       timestamptz not null,
  created_at       timestamptz not null default now(),
  unique (organization_id, check_id)
);

alter table public.report_links enable row level security;

create table public.article_targets (
  article_id     uuid not null references public.articles (id) on delete cascade,
  -- The kit's id for the question's wording (q- and 8 hex digits).
  question_id    text not null check (question_id ~ '^q-[0-9a-f]{8}$'),
  question_text  text not null,
  created_at     timestamptz not null default now(),
  primary key (article_id, question_id)
);

alter table public.article_targets enable row level security;

create policy "members read their article targets" on public.article_targets
  for select to authenticated
  using (exists (
    select 1 from public.articles a
    where a.id = article_targets.article_id and public.can_read_org(a.organization_id)
  ));

create policy "staff link article targets" on public.article_targets
  for insert to authenticated
  with check (exists (
    select 1 from public.articles a
    where a.id = article_targets.article_id and public.can_write_content(a.organization_id)
  ));

create policy "staff unlink article targets" on public.article_targets
  for delete to authenticated
  using (exists (
    select 1 from public.articles a
    where a.id = article_targets.article_id and public.can_write_content(a.organization_id)
  ));

-- Suggestions keep the wording of their question, since questions now live
-- in the workspace (question_id stays for the ones made before).
alter table public.content_suggestions add column question_text text;
update public.content_suggestions s set question_text = q.text
  from public.questions q where q.id = s.question_id and s.question_text is null;

-- Unchanged from 20261130200000_stamp_sent_at.sql, except that the
-- question's wording joins the fields portal users can't change.
create or replace function public.suggestion_rules()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  manager boolean;
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' and new.status = 'awaiting_client' and old.status <> 'awaiting_client' then
    new.sent_at := now();
  end if;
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
     or new.client_note is distinct from old.client_note or new.question_text is distinct from old.question_text then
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
  elsif old.status in ('awaiting_client', 'approved', 'rejected')
        and (new.brief_md is distinct from old.brief_md or new.title is distinct from old.title or new.brief is distinct from old.brief) then
    raise exception 'A brief can''t change while the client has it or after they decided' using errcode = '42501';
  end if;
  return new;
end;
$$;
