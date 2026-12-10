-- Rupert's note on a client's sending plan (War Room Overview, Dec 10, 2026): a wave, a pause, a
-- planned gap. Shown with the client's next sending days; while it is set, the list running out and
-- empty sending days are not raised as alarms (war-room-server.ts).
alter table outreach_campaigns add column if not exists plan_note text;
comment on column outreach_campaigns.plan_note is 'Rupert''s note on the sending plan (a wave, a pause). While set, the War Room doesn''t flag the list running out or empty days.';
