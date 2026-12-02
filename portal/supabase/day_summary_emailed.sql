-- Rupert's per-client "Day done" email (lib/outreach/daily-summary-server.ts): the campaign day
-- (YYYY-MM-DD, campaign timezone) whose email was sent, so each client gets one a day.
-- Additive. Safe to re-run. Applied 2026-12-02.
alter table public.outreach_campaigns add column if not exists day_summary_on text;
-- Rollback: alter table public.outreach_campaigns drop column if exists day_summary_on;
