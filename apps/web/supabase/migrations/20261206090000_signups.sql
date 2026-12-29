-- =====================================================================
-- Sign-up without an invite, setup and the free trial
--
-- Anyone can start an account from the website, the free check's report
-- or a link in the kit. The server makes the account (Supabase's own
-- public sign-up stays off), emails a confirmation link, and once the
-- address is confirmed makes the brand, its workspace on the trial plan
-- and the person's client-admin membership.
--
-- * signups               each request: who, which site, where they came
--                         from, and what became of it (server writes only;
--                         the owner reads all, other staff those of brands
--                         they work on)
-- * organizations.origin  where the brand's first account came from
--                         (kit-report, kit-doctor-keys, free-check, site...)
-- * workspaces            the trial plan; when setup was finished and the
--                         trial started (nothing runs before setup)
-- * email_log             two new kinds: the confirmation link, and the
--                         note to someone who already has an account
-- =====================================================================

alter table public.workspaces
  drop constraint workspaces_plan_check,
  add constraint workspaces_plan_check
    check (plan in ('starter', 'growth', 'pro', 'managed', 'free_check', 'trial')),
  add column setup_done_at timestamptz,
  add column trial_started_at timestamptz;

alter table public.organizations
  add column origin text check (origin ~ '^[a-z0-9][a-z0-9-]{0,39}$');

create table public.signups (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid references auth.users (id) on delete cascade,
  email            text not null check (char_length(email) <= 254),
  brand_name       text not null check (char_length(brand_name) between 2 and 80),
  website          text not null check (char_length(website) <= 200),
  origin           text check (origin ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  -- A sign-up from a free check's report: its lead (taken over only by the lead's own, confirmed, email).
  lead_id          uuid references public.leads (id) on delete set null,
  organization_id  uuid references public.organizations (id) on delete set null,
  status           text not null default 'pending'
                   check (status in ('pending', 'confirmed', 'refused', 'exists')),
  detail           text check (char_length(detail) <= 300),
  -- Salted hash of the visitor's address, only for rate limits.
  ip_hash          text,
  created_at       timestamptz not null default now(),
  confirmed_at     timestamptz
);

create index signups_created_idx on public.signups (created_at desc);
create index signups_ip_idx on public.signups (ip_hash, created_at);
create index signups_email_idx on public.signups (lower(email), created_at);
create index signups_user_idx on public.signups (user_id, created_at desc);

alter table public.signups enable row level security;

revoke all on public.signups from public, anon, authenticated;
grant select on public.signups to authenticated;

create policy "staff see sign-ups" on public.signups
  for select to authenticated
  using (
    public.agency_role() = 'owner'
    or (organization_id is not null and public.agency_role() is not null and public.can_read_org(organization_id))
  );

alter table public.email_log
  drop constraint email_log_kind_check,
  add constraint email_log_kind_check
    check (kind in ('brief_sent', 'brief_decided', 'invite', 'report_ready', 'test', 'signup', 'signup_exists'));
