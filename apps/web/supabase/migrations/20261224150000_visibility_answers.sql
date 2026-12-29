-- Visibility, natively.
--
-- workspace_events records four new actions, each without a piece:
--   'track'      a brand the answers name: tracked as a competitor, turned
--                down as one, a spelling taken as one brand's or turned
--                down (detail.decision: track, not, alias, not_alias, undo)
--   'question'   a question proposed by tracking: added, turned down,
--                paused, or kept asked (add, not, pause, keep, undo)
--   'statement'  a statement proposed as wrong: confirmed, or said to be
--                right (confirm, right, undo)
--   'kind'       the kind of a cited site or page corrected (set, undo)
-- 'undo' is an answer taken back from tracking.yaml, so the kit proposes
-- it again. "Write a page for this" is the 'topic' action.

alter table public.workspace_events
  drop constraint workspace_events_action_check,
  add constraint workspace_events_action_check
    check (action in ('comment', 'revise', 'approve', 'dismiss', 'restore', 'publish', 'live', 'connect', 'disconnect',
                      'kit_connect', 'export', 'handover_request', 'handover',
                      'edit', 'answer', 'topic', 'reschedule', 'preferences',
                      'track', 'question', 'statement', 'kind')),
  drop constraint workspace_events_piece_named,
  add constraint workspace_events_piece_named
    check ((piece is null) = (action in ('connect', 'disconnect', 'kit_connect', 'export', 'handover_request', 'handover', 'preferences',
                                         'track', 'question', 'statement', 'kind')));
