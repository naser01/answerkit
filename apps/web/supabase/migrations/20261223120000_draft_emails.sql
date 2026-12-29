-- An email when a new draft is waiting for the client's
-- review, after a run that wrote one (or revised one to answer their
-- comments). Each client admin can turn it off for each brand, beside the
-- summary and the alerts after a check (report_emails); no row means on.

alter table public.report_emails
  add column drafts boolean not null default true;

alter table public.email_log
  drop constraint email_log_kind_check,
  add constraint email_log_kind_check
    check (kind in ('brief_sent', 'brief_decided', 'invite', 'report_ready', 'test', 'signup', 'signup_exists', 'handover_request',
                    'report_summary', 'report_alerts', 'draft_ready'));
