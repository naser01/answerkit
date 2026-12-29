-- Control of the content.
--
-- * workspaces.preferences  the client's own choices for their content
--   (Settings → Content): articles a week and the days they're written
--   (never above the plan's: hostedSettingsYaml writes the lower of the
--   two before every run), and hands-off approval after 3, 5 or 7 days
--   without a comment (off when absent). Written by server code only;
--   members read it with the rest of the row, as before.
-- * workspace_events records five new actions:
--     'edit'         a draft changed by hand (its version marked as theirs)
--     'answer'       a comment ticked as answered by hand
--     'topic'        a topic of the client's own added to the plan
--     'reschedule'   a piece's writing day chosen (write this next, or a
--                    day on the calendar) or given back to the plan
--     'preferences'  the content settings changed (no piece)
--   Hands-off approval is an 'approve' by the run (no person), with
--   handsOff: <days> in its detail.

alter table public.workspaces
  add column preferences jsonb not null default '{}'::jsonb;

alter table public.workspace_events
  drop constraint workspace_events_action_check,
  add constraint workspace_events_action_check
    check (action in ('comment', 'revise', 'approve', 'dismiss', 'restore', 'publish', 'live', 'connect', 'disconnect',
                      'kit_connect', 'export', 'handover_request', 'handover',
                      'edit', 'answer', 'topic', 'reschedule', 'preferences')),
  drop constraint workspace_events_piece_named,
  add constraint workspace_events_piece_named
    check ((piece is null) = (action in ('connect', 'disconnect', 'kit_connect', 'export', 'handover_request', 'handover', 'preferences')));
