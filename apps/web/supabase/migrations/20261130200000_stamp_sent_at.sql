-- Stamp sent_at whenever a suggestion is sent to the client, including
-- when server code (not a portal user) sends it. Otherwise unchanged
-- from 20261130180000_admin_suggestions.sql.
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
  elsif old.status in ('awaiting_client', 'approved', 'rejected')
        and (new.brief_md is distinct from old.brief_md or new.title is distinct from old.title or new.brief is distinct from old.brief) then
    raise exception 'A brief can''t change while the client has it or after they decided' using errcode = '42501';
  end if;
  return new;
end;
$$;
