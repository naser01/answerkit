-- 'results' (Results → Update) names no piece, like
-- the other workspace-wide actions; the check that a piece is named
-- exactly when the action is about one learns it. (Found by
-- test:results: recording an Update was refused.)

alter table public.workspace_events
  drop constraint workspace_events_piece_named,
  add constraint workspace_events_piece_named
    check ((piece is null) = (action in ('connect', 'disconnect', 'kit_connect', 'export', 'handover_request', 'handover', 'preferences',
                                         'track', 'question', 'statement', 'kind',
                                         'fix', 'audit', 'test_draft', 'search_data',
                                         'business', 'fact', 'member', 'welcome',
                                         'results')));
