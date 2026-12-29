-- =====================================================================
-- Pages found live.
--
-- * workspace_events  a new action, 'live': a piece's page recorded as
--                     live, either found by the daily run (no person;
--                     its detail says by: "run") or given by hand by
--                     someone who plans the brand's content, after the
--                     page was checked. Always about a piece.
--
-- Nothing is written from the portal: the server writes after asking the
-- database, as the signed-in user, whether they may.
-- =====================================================================

alter table public.workspace_events
  drop constraint workspace_events_action_check,
  add constraint workspace_events_action_check
    check (action in ('comment', 'revise', 'approve', 'dismiss', 'restore', 'publish', 'live', 'connect', 'disconnect',
                      'kit_connect', 'export', 'handover_request', 'handover'));
