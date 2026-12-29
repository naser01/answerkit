-- =====================================================================
-- The bridge, continued: a client's request to be managed is
-- emailed to the owner and the brand's staff, and the email log records
-- it like the others.
-- =====================================================================

alter table public.email_log
  drop constraint email_log_kind_check,
  add constraint email_log_kind_check
    check (kind in ('brief_sent', 'brief_decided', 'invite', 'report_ready', 'test', 'signup', 'signup_exists', 'handover_request'));
