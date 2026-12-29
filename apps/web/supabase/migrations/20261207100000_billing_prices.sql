-- =====================================================================
-- A plan's earlier prices
--
-- When the owner gives a plan a new Paddle price (a new amount), people
-- already paying stay on the old one at Paddle. Their notices must still
-- be read as that plan, so the old price ids are kept here.
-- =====================================================================

alter table public.billing_plans
  add column previous_price_ids text[] not null default '{}'
    check (array_position(previous_price_ids, null) is null);
