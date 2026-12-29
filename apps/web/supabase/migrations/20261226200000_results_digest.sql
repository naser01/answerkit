-- Results, the weekly digest, staff screens.
--
-- The weekly digest ('weekly_digest'): on Mondays, after the daily run,
-- each of the brand's client admins who takes it hears what was written,
-- approved and went live in the week, the lead figure and its change,
-- the fixes made and what's waiting for them. Each chooses it for each
-- brand in Settings → Notifications, beside the other emails
-- (report_emails); no row means on. sendLogged keeps it to one a week.
--
-- workspace_events records one new action, without a piece:
--   'results'  the brand's results worked out again by hand (Results →
--              Update), as the daily job does after its run: the kit's
--              proof, which also files the re-checks' results.

alter table public.report_emails
  add column weekly boolean not null default true;

alter table public.email_log
  drop constraint email_log_kind_check,
  add constraint email_log_kind_check
    check (kind in ('brief_sent', 'brief_decided', 'invite', 'report_ready', 'test', 'signup', 'signup_exists', 'handover_request',
                    'report_summary', 'report_alerts', 'draft_ready', 'password_reset', 'trial_note', 'weekly_digest'));

alter table public.workspace_events
  drop constraint workspace_events_action_check,
  add constraint workspace_events_action_check
    check (action in ('comment', 'revise', 'approve', 'dismiss', 'restore', 'publish', 'live', 'connect', 'disconnect',
                      'kit_connect', 'export', 'handover_request', 'handover',
                      'edit', 'answer', 'topic', 'reschedule', 'preferences',
                      'track', 'question', 'statement', 'kind',
                      'fix', 'audit', 'test_draft', 'search_data',
                      'business', 'fact', 'member', 'welcome',
                      'results'));
