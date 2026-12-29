-- A suggestion nobody has acted on yet ('new') can be withdrawn by a manager,
-- for example when a fresh check shows the gap has closed. Anything accepted,
-- sent or decided stays, with its history.
create policy "managers withdraw untouched suggestions" on public.content_suggestions
  for delete to authenticated
  using (status = 'new' and public.can_manage_org(organization_id));
