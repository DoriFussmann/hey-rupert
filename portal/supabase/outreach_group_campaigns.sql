-- One Instantly campaign per copy group (lib/outreach/group-campaign.ts). Applied 2026-11-30.
alter table outreach_campaigns add column if not exists group_campaigns jsonb not null default '{}'::jsonb;
alter table outreach_campaigns add column if not exists instantly_campaign_ids text[] not null default '{}';
comment on column outreach_campaigns.group_campaigns is 'One Instantly campaign per copy group: {competitor|lookalike|market: {id, webhook_id}}.';
comment on column outreach_campaigns.instantly_campaign_ids is 'Every Instantly campaign of this client (group campaigns, and the single campaign of a client launched before groups).';
update outreach_campaigns set instantly_campaign_ids = array[instantly_campaign_id] where instantly_campaign_id is not null and cardinality(instantly_campaign_ids) = 0;
alter table outreach_messages add column if not exists bucket text;
alter table outreach_messages add column if not exists hook text;
comment on column outreach_messages.bucket is 'The copy group: competitor, lookalike or market.';
comment on column outreach_messages.hook is 'The value for the group''s hook field: the company the fund backed, or its matching sector.';
