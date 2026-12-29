-- =====================================================================
-- Connect a repository with a button.
--
-- * website_connections  two more kinds, 'gitlab' and 'bitbucket'. A
--                        GitHub repository connected through Growth
--                        Avenue's GitHub App keeps no secret at all: its
--                        settings hold the installation's number and the
--                        repository's, and each send asks GitHub for a
--                        token that lasts an hour and reaches that one
--                        repository. A pasted GitHub token, and what
--                        GitLab's and Bitbucket's consent screens return
--                        (a refresh token, renewed at each use), stay
--                        sealed as before. One repository per brand,
--                        whichever host it is on.
-- * repository_connects  a connection under way: the one-time value the
--                        person's browser carries to the host and back
--                        (only its hash is kept), the PKCE verifier
--                        (sealed), and, once the host has sent them back
--                        and said what they can reach, the repositories
--                        to choose from. Tied to the person and the
--                        brand; 20 minutes to come back, then 30 to
--                        choose. Only the server reads or writes it.
-- =====================================================================

alter table public.website_connections
  drop constraint website_connections_kind_check,
  add constraint website_connections_kind_check check (kind in ('wordpress', 'webflow', 'github', 'gitlab', 'bitbucket')),
  alter column secret drop not null,
  alter column secret_hint drop not null,
  -- No secret exactly when it's the GitHub App: an installation, no token.
  add constraint website_connections_secret_kept
    check ((secret is null) = (kind = 'github' and settings->>'installationId' is not null)),
  add constraint website_connections_hint_with_secret
    check (secret is not null or secret_hint is null);

-- Drafts go to one repository.
create unique index website_connections_one_repository
  on public.website_connections (organization_id) where kind in ('github', 'gitlab', 'bitbucket');

create table public.repository_connects (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  user_id          uuid not null references auth.users (id) on delete cascade,
  provider         text not null check (provider in ('github', 'gitlab', 'bitbucket')),
  -- sha256 (hex) of the one-time value, which only the browser's cookie and the host's return carry.
  state_hash       text not null unique check (state_hash ~ '^[0-9a-f]{64}$'),
  -- The PKCE verifier, sealed: v1.<key fingerprint>.<iv>.<ciphertext>.<tag>
  verifier         text not null check (verifier ~ '^v1\.[0-9a-f]{8}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  -- GitHub's setup address names an installation: kept only as a claim, checked against what the person can reach.
  installation     bigint,
  -- After the return: the repositories the person may choose (names and numbers, never a token).
  choices          jsonb check (choices is null or jsonb_typeof(choices) = 'array'),
  -- GitLab and Bitbucket: the refresh token their consent gave, sealed, until a repository is chosen.
  grant_sealed     text check (grant_sealed ~ '^v1\.[0-9a-f]{8}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  account          text check (char_length(account) <= 200),
  returned_at      timestamptz,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null,
  check ((returned_at is null) = (choices is null))
);

create index repository_connects_person on public.repository_connects (organization_id, user_id);

alter table public.repository_connects enable row level security;
-- The server's alone: no portal user reads or writes it, whatever the brand.
revoke all on public.repository_connects from public, anon, authenticated;
