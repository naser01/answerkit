-- =====================================================================
-- Payments, plans and limits
--
-- Hosted plans are paid through a payment provider (Paddle for now). An
-- account's plan changes only from what the provider itself confirms: its
-- signed notices, or an answer from its API to our server. Never from the
-- page a buyer lands on after paying.
--
-- * billing_plans           Starter, Growth and Pro as settings: name,
--                           price, a "regular" price to show beside it,
--                           whether it's offered, the provider's price id,
--                           and optional limits that replace the ones in
--                           hosted/plans.ts (edited in Admin → Plans)
-- * billing_subscriptions   one per brand: the provider's subscription,
--                           its plan and state (read by the brand's client
--                           admins and the owner; written by the server)
-- * billing_checkouts       each checkout started from the portal: which
--                           brand, plan and person, and the provider's
--                           transaction (so a payment is matched to the
--                           brand the server chose, not to the browser)
-- * billing_events          every notice from the provider, once (a repeat
--                           changes nothing), with what was done with it
-- * workspaces.paused_by    who paused a workspace: staff, or billing (a
--                           cancelled or unpaid plan). Billing resumes only
--                           what billing paused.
-- * can_manage_billing()    the brand's client admins, and the owner
-- =====================================================================

create table public.billing_plans (
  key                  text primary key check (key in ('starter', 'growth', 'pro')),
  name                 text not null check (char_length(name) between 2 and 40),
  -- What the plan gives, in a line, for the plans page.
  summary              text not null default '' check (char_length(summary) <= 300),
  price_cents          integer not null check (price_cents between 100 and 1000000),
  -- Shown struck through beside the price (a launch price), or null.
  regular_price_cents  integer check (regular_price_cents is null or regular_price_cents between 100 and 1000000),
  currency             text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  shown                boolean not null default false,
  position             integer not null default 0,
  -- The provider's price for this plan (Paddle: pri_ and 26 letters or digits).
  provider_price_id    text unique check (provider_price_id ~ '^pri_[a-z0-9]{26}$'),
  -- Replaces the plan's limits in hosted/plans.ts when set (checked by the server before use).
  limits               jsonb,
  updated_at           timestamptz not null default now(),
  updated_by           uuid references auth.users (id) on delete set null
);

insert into public.billing_plans (key, name, summary, price_cents, shown, position) values
  ('starter', 'Starter', 'A new article and a page fix every day, sent to your site as drafts. A monthly check of whether AI names you, on 10 buyer questions.', 2900, true, 1),
  ('growth', 'Growth', 'Everything in Starter, plus the full AI-visibility work: 50 buyer questions on 4 assistants, checked weekly.', 7900, true, 2),
  ('pro', 'Pro', 'Everything in Growth at larger scale: 150 questions, up to 3 languages, and a monthly call with a strategist.', 19900, true, 3);

create table public.billing_subscriptions (
  organization_id      uuid primary key references public.organizations (id) on delete cascade,
  provider             text not null default 'paddle' check (provider in ('paddle')),
  subscription_id      text not null unique check (subscription_id ~ '^sub_[a-z0-9]{26}$'),
  customer_id          text not null check (customer_id ~ '^ctm_[a-z0-9]{26}$'),
  plan                 text not null check (plan in ('starter', 'growth', 'pro')),
  status               text not null check (status in ('active', 'trialing', 'past_due', 'paused', 'canceled')),
  current_period_end   timestamptz,
  -- A cancellation the buyer asked for, taking effect at the end of the period.
  cancel_at            timestamptz,
  -- The provider's own time for this state: an older notice never undoes a newer one.
  provider_updated_at  timestamptz not null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create table public.billing_checkouts (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references public.organizations (id) on delete cascade,
  user_id              uuid references auth.users (id) on delete set null,
  plan                 text not null check (plan in ('starter', 'growth', 'pro')),
  transaction_id       text unique check (transaction_id ~ '^txn_[a-z0-9]{26}$'),
  completed_at         timestamptz,
  created_at           timestamptz not null default now()
);
create index billing_checkouts_org_idx on public.billing_checkouts (organization_id, created_at desc);

create table public.billing_events (
  id                   bigint generated always as identity primary key,
  provider             text not null default 'paddle',
  event_id             text not null,
  event_type           text not null check (char_length(event_type) <= 80),
  occurred_at          timestamptz,
  organization_id      uuid references public.organizations (id) on delete set null,
  subscription_id      text,
  -- applied, or why not (a repeat is never stored twice: event_id is unique).
  outcome              text not null default 'received' check (char_length(outcome) <= 300),
  detail               jsonb not null default '{}'::jsonb,
  received_at          timestamptz not null default now(),
  unique (provider, event_id)
);
create index billing_events_org_idx on public.billing_events (organization_id, received_at desc);

alter table public.workspaces
  add column paused_by text check (paused_by in ('staff', 'billing'));
update public.workspaces set paused_by = 'staff' where status = 'paused';

create function public.can_manage_billing(org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.agency_members m where m.user_id = (select auth.uid()) and m.role = 'owner')
      or exists (
        select 1 from public.organization_members m
        where m.organization_id = org and m.user_id = (select auth.uid()) and m.role = 'client_admin'
      );
$$;
revoke execute on function public.can_manage_billing(uuid) from public, anon;
grant execute on function public.can_manage_billing(uuid) to authenticated;

alter table public.billing_plans enable row level security;
alter table public.billing_subscriptions enable row level security;
alter table public.billing_checkouts enable row level security;
alter table public.billing_events enable row level security;

revoke all on public.billing_plans, public.billing_subscriptions, public.billing_checkouts, public.billing_events from public, anon, authenticated;
grant select on public.billing_plans, public.billing_subscriptions, public.billing_checkouts, public.billing_events to authenticated;

-- Plans aren't secret (a hidden one is only not offered); everyone signed in reads them.
create policy "signed-in people read plans" on public.billing_plans
  for select to authenticated using (true);

create policy "billing managers read their subscription" on public.billing_subscriptions
  for select to authenticated using (public.can_manage_billing(organization_id));

create policy "the owner reads checkouts" on public.billing_checkouts
  for select to authenticated using ((select public.agency_role()) = 'owner');

create policy "the owner reads billing notices" on public.billing_events
  for select to authenticated using ((select public.agency_role()) = 'owner');
