-- What is working on a brand's workspace right now ("scheduled run",
-- "revise <piece>" ...), for the people who can read the brand, so a
-- page can say a revision is under way. The lock table itself stays
-- server only (its holder names the server process).
create function public.workspace_busy(org uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select split_part(l.holder, ' (', 1)
  from public.workspace_locks l
  where l.organization_id = org and l.locked_until > now() and public.can_read_org(org);
$$;

revoke execute on function public.workspace_busy(uuid) from public, anon;
grant execute on function public.workspace_busy(uuid) to authenticated;
