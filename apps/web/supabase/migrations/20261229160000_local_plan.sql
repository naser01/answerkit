-- A workspace opened on its owner's own computer (`answerkit open`) has no
-- plan: its own answerkit.yaml says what it does. "local" names that. A
-- server never gives it to a brand.
alter table public.workspaces
  drop constraint workspaces_plan_check,
  add constraint workspaces_plan_check
    check (plan in ('starter', 'growth', 'pro', 'managed', 'free_check', 'trial', 'local'));
