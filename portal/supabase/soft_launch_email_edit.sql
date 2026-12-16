-- Rollback: alter table public.soft_launch_reviews drop column if exists client_email_subject, drop column if exists client_email_body;
--
-- The client's Soft Launch Summary email as Rupert edited it (CEO, 2026-12-16;
-- lib/outreach/soft-launch-server.ts). "Release summary + Go Live" previews the client's email; the
-- subject and body can be edited there, and what Rupert confirms is sent word for word.
--
-- client_email_subject, client_email_body   his wording, saved with the release, so an email held
--                       (the client's emails paused, the email switched off) goes later as he wrote
--                       it. Both null: the email is generated when it is sent. Cleared by Undo Summary.
--
-- Without these columns: releasing the email as generated works as before; releasing an edited email
-- is refused with a message naming this file.
--
-- Additive. Safe to re-run.

alter table public.soft_launch_reviews
  add column if not exists client_email_subject text,
  add column if not exists client_email_body text;
