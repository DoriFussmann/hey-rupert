-- Activate never sends at once: the campaigns' start date in Instantly (live-server.ts activateLaunch). Applied 2026-11-30.
alter table outreach_campaigns add column if not exists send_start_day date;
comment on column outreach_campaigns.send_start_day is 'The start date set on the client''s Instantly campaigns at Activate: the first send day, in the campaign timezone.';
