-- =====================================================================
-- The plans' new prices, and several sites under one
-- subscription.
--
-- * workspaces.covered_by: the brand whose subscription covers this one.
--   Pro covers three sites: the brand that pays, and two more, each a
--   brand of its own with its own workspace, team and reports. They share
--   the plan's questions, answers, articles and improvements. A brand that
--   pays for others can't be deleted while they run on its plan.
-- * plan_sites(org): every brand under the same subscription, the one
--   that pays first; for someone who may read `org`, or the server. It
--   gives ids only, so a person on one site learns nothing of another
--   but that it exists (the portal shows the plan's totals).
-- * workspace_events also records a site added.
-- * The plans' prices and words. Nobody pays yet, and no plan has a
--   Paddle price, so nobody is moved.
-- =====================================================================

alter table public.workspaces
  add column covered_by uuid references public.organizations (id) on delete restrict,
  add constraint workspaces_covered_by_another check (covered_by is null or covered_by <> organization_id);
create index workspaces_covered_by_idx on public.workspaces (covered_by) where covered_by is not null;

create function public.plan_sites(org uuid)
returns table (organization_id uuid, pays boolean, runs boolean)
language sql stable security definer set search_path = ''
as $$
  with main as (
    select coalesce(w.covered_by, w.organization_id) as id
    from public.workspaces w
    where w.organization_id = org
      and ((select auth.uid()) is null or public.can_read_org(org))
  )
  select w.organization_id, w.organization_id = main.id, w.status = 'active'
  from main join public.workspaces w on w.organization_id = main.id or w.covered_by = main.id
  order by (w.organization_id = main.id) desc, w.created_at, w.organization_id;
$$;
revoke execute on function public.plan_sites(uuid) from public, anon;
grant execute on function public.plan_sites(uuid) to authenticated;

alter table public.workspace_events
  drop constraint workspace_events_action_check,
  add constraint workspace_events_action_check
    check (action in ('comment', 'revise', 'approve', 'dismiss', 'restore', 'publish', 'live', 'connect', 'disconnect',
                      'kit_connect', 'export', 'handover_request', 'handover',
                      'edit', 'answer', 'topic', 'reschedule', 'preferences',
                      'track', 'question', 'statement', 'kind',
                      'fix', 'audit', 'test_draft', 'search_data',
                      'business', 'fact', 'member', 'welcome',
                      'results', 'site')),
  drop constraint workspace_events_piece_named,
  add constraint workspace_events_piece_named
    check ((piece is null) = (action in ('connect', 'disconnect', 'kit_connect', 'export', 'handover_request', 'handover', 'preferences',
                                         'track', 'question', 'statement', 'kind',
                                         'fix', 'audit', 'test_draft', 'search_data',
                                         'business', 'fact', 'member', 'welcome',
                                         'results', 'site')));

update public.billing_plans set price_cents = 3900, updated_at = now(),
  summary = 'Know every day whether ChatGPT and Google name you, on 15 buyer questions, with 10 new articles and 10 page improvements a month.'
  where key = 'starter';
update public.billing_plans set price_cents = 9900, updated_at = now(),
  summary = 'The full AI-visibility work for one site: 50 questions asked daily on four assistants, and an article nearly every day.'
  where key = 'growth';
update public.billing_plans set price_cents = 24900, updated_at = now(),
  summary = 'For several sites or countries: 150 questions across up to 3 sites, 5 countries and languages, and a monthly call with a strategist.'
  where key = 'pro';
