-- Site health and the website connection.
--
-- workspace_events records four new actions, each without a piece:
--   'fix'          a fix from the audit, by hand: marked done, ignored,
--                  brought back, or made now (detail.decision: done,
--                  dismissed, open, made; detail.fix: its id)
--   'audit'        "Check again": an audit of the site asked for from the
--                  portal (detail.outcome once it's done)
--   'test_draft'   a test draft sent to the connected site and taken back
--                  out (detail.kind, detail.removed)
--   'search_data'  the Google Search Console or Analytics property we read
--                  for the brand, set or cleared
--
-- The brand's client admins set the Google connection (Settings → Website
-- → Search data) through the server, which first asks the database, as
-- them, for can_plan_content, then checks the property with Google and
-- against the brand's own site, and writes it. Its rules for the
-- signed-in role (managers only, "managers connect analytics") stay as
-- they are: a property typed in can only be checked by the server.

alter table public.workspace_events
  drop constraint workspace_events_action_check,
  add constraint workspace_events_action_check
    check (action in ('comment', 'revise', 'approve', 'dismiss', 'restore', 'publish', 'live', 'connect', 'disconnect',
                      'kit_connect', 'export', 'handover_request', 'handover',
                      'edit', 'answer', 'topic', 'reschedule', 'preferences',
                      'track', 'question', 'statement', 'kind',
                      'fix', 'audit', 'test_draft', 'search_data')),
  drop constraint workspace_events_piece_named,
  add constraint workspace_events_piece_named
    check ((piece is null) = (action in ('connect', 'disconnect', 'kit_connect', 'export', 'handover_request', 'handover', 'preferences',
                                         'track', 'question', 'statement', 'kind',
                                         'fix', 'audit', 'test_draft', 'search_data')));
