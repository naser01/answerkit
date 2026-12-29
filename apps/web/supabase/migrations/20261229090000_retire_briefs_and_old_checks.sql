-- =====================================================================
-- The briefs and the first engine's tables, dropped. What they held is in
-- each brand's workspace: its questions, competitors, checks and answers
-- as the kit keeps them, and its content plan in place of the briefs.
--
-- Kept: the emails sent about briefs, in email_log, without the link to
-- the brief; the free checks' requests in leads, without the link to the
-- old engine's run.
-- =====================================================================

alter table public.leads drop column run_id;
alter table public.check_schedules drop column last_run_id;
alter table public.email_log drop column suggestion_id;

-- Named one by one, and no "cascade": anything still using one stops this.
drop function public.decide_suggestion(uuid, text, text);
drop table public.suggestion_events;
drop table public.content_suggestions;
drop table public.article_questions;
drop table public.answer_citations;
drop table public.answer_mentions;
drop table public.answers;
drop table public.surfaces;
drop table public.check_runs;
drop table public.brands;
drop table public.questions;

drop function public.log_suggestion_event();
drop function public.suggestion_rules();
drop function public.brand_rules();
drop function public.question_rules();

-- The schedules' rule, without the column it guarded: a schedule still
-- can't be moved to another brand.
create or replace function public.check_schedule_rules()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated' and tg_op = 'UPDATE' and new.organization_id <> old.organization_id then
    raise exception 'That change is not allowed' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
