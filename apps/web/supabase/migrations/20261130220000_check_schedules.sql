-- =====================================================================
-- Scheduled AI visibility checks
--
-- One schedule per brand: how often to check, on which assistants, how
-- many times each question is asked, and the most it may spend in a
-- calendar month. Off by default, so nothing spends money until a
-- manager turns it on. The daily job (scripts/daily-sync.ps1) runs
-- whatever is due and finishes any check that was interrupted.
-- =====================================================================

create table public.check_schedules (
  organization_id     uuid primary key references public.organizations (id) on delete cascade,
  cadence             text not null default 'off' check (cadence in ('off', 'weekly', 'monthly')),
  surfaces            text[] not null default '{openai-luna-web}',
  samples             smallint not null default 2 check (samples between 1 and 5),
  monthly_budget_usd  numeric(8, 2) not null default 5 check (monthly_budget_usd between 0 and 500),
  next_run_at         timestamptz,
  last_run_id         uuid references public.check_runs (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

alter table public.check_schedules enable row level security;

-- Staff of the brand read it; clients don't need it.
create policy "staff read check schedules" on public.check_schedules
  for select to authenticated
  using ((select public.agency_role()) is not null and public.can_read_org(organization_id));

create policy "managers create check schedules" on public.check_schedules
  for insert to authenticated
  with check (public.can_manage_org(organization_id));

create policy "managers change check schedules" on public.check_schedules
  for update to authenticated
  using (public.can_manage_org(organization_id))
  with check (public.can_manage_org(organization_id));

-- Only the runner records which check ran.
create function public.check_schedule_rules()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if tg_op = 'INSERT' and new.last_run_id is not null then
      raise exception 'That change is not allowed' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and (new.last_run_id is distinct from old.last_run_id or new.organization_id <> old.organization_id) then
      raise exception 'That change is not allowed' using errcode = '42501';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger check_schedules_rules before insert or update on public.check_schedules
  for each row execute function public.check_schedule_rules();
