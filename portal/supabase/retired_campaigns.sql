-- Start fresh: a client's campaign stopped for good, and the contacts in it (live-server.ts activeCampaignIdsOf, live.ts newInvestorRoom). Applied 2026-11-30.
alter table outreach_campaigns add column if not exists retired_campaign_ids text[] not null default '{}';
comment on column outreach_campaigns.retired_campaign_ids is 'Instantly campaigns stopped for good: kept for replies and analytics, never activated, paused or capped again.';
alter table outreach_messages add column if not exists sequence_stopped_at timestamptz;
comment on column outreach_messages.sequence_stopped_at is 'Their campaign was stopped for good: no follow-ups are coming, so none takes a day''s room.';
