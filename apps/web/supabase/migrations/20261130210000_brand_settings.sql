-- =====================================================================
-- Brand settings from the admin portal
--
-- Managers (owners, assigned strategists) maintain a brand's tracked
-- questions, competitors and Google connection; anyone working on the
-- brand (writers too) can register articles. Clients still can't write.
-- Triggers stop the edits that would corrupt history.
-- =====================================================================

-- ---------- Questions: add, pause and resume. Wording is fixed once created,
-- because stored answers belong to the question as it was asked.

create policy "managers add questions" on public.questions
  for insert to authenticated
  with check (public.can_manage_org(organization_id));

create policy "managers pause and resume questions" on public.questions
  for update to authenticated
  using (public.can_manage_org(organization_id))
  with check (public.can_manage_org(organization_id));

create function public.question_rules()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and (new.text <> old.text or new.organization_id <> old.organization_id or new.locale <> old.locale) then
    raise exception 'A question''s wording can''t change; pause it and add a new one' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger questions_rules before update on public.questions
  for each row execute function public.question_rules();

-- ---------- Brands: managers add, edit and remove competitors, and edit the
-- brand's own aliases and domains. Nobody turns a brand into a competitor
-- (or back) or removes the brand itself from the portal.

create policy "managers add competitors" on public.brands
  for insert to authenticated
  with check (public.can_manage_org(organization_id) and role = 'competitor');

create policy "managers edit brands" on public.brands
  for update to authenticated
  using (public.can_manage_org(organization_id))
  with check (public.can_manage_org(organization_id));

create policy "managers remove competitors" on public.brands
  for delete to authenticated
  using (public.can_manage_org(organization_id) and role = 'competitor');

create function public.brand_rules()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated' and (new.role <> old.role or new.organization_id <> old.organization_id) then
    raise exception 'That change is not allowed' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger brands_rules before update on public.brands
  for each row execute function public.brand_rules();

-- ---------- Articles: anyone working on the brand registers and retires them.
-- The address can't change afterwards (its traffic history belongs to it).

create policy "staff add articles" on public.articles
  for insert to authenticated
  with check (public.can_write_content(organization_id));

create policy "staff update articles" on public.articles
  for update to authenticated
  using (public.can_write_content(organization_id))
  with check (public.can_write_content(organization_id));

create policy "staff link article questions" on public.article_questions
  for insert to authenticated
  with check (exists (
    select 1 from public.articles a
    join public.questions q on q.id = article_questions.question_id and q.organization_id = a.organization_id
    where a.id = article_questions.article_id and public.can_write_content(a.organization_id)
  ));

create policy "staff unlink article questions" on public.article_questions
  for delete to authenticated
  using (exists (
    select 1 from public.articles a
    where a.id = article_questions.article_id and public.can_write_content(a.organization_id)
  ));

create function public.article_rules()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and (new.url <> old.url or new.url_key <> old.url_key or new.organization_id <> old.organization_id) then
    raise exception 'An article''s address can''t change; retire it and add the new address' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger articles_rules before update on public.articles
  for each row execute function public.article_rules();

-- ---------- Google connection: managers set which properties we read.
-- Only the sync (server code) writes the sync results.

create policy "managers connect analytics" on public.analytics_connections
  for insert to authenticated
  with check (public.can_manage_org(organization_id));

create policy "managers change analytics" on public.analytics_connections
  for update to authenticated
  using (public.can_manage_org(organization_id))
  with check (public.can_manage_org(organization_id));

create function public.analytics_connection_rules()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if tg_op = 'INSERT' and new.last_sync <> '{}'::jsonb then
      raise exception 'That change is not allowed' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and (new.last_sync is distinct from old.last_sync or new.organization_id <> old.organization_id) then
      raise exception 'That change is not allowed' using errcode = '42501';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger analytics_connections_rules before insert or update on public.analytics_connections
  for each row execute function public.analytics_connection_rules();
