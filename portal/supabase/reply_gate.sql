-- Reply gate, part 1 (admin side). Additive: new columns on outreach_replies, one more
-- visibility value, the "Reply brief" prompt. Safe to run more than once.
--
-- Rollback:
--   update public.outreach_replies set visibility = 'pending' where visibility = 'other';
--   alter table public.outreach_replies drop constraint outreach_replies_visibility_check;
--   alter table public.outreach_replies add constraint outreach_replies_visibility_check
--     check (visibility in ('pending', 'released', 'withheld'));
--   alter table public.outreach_replies
--     drop column sender_email, drop column sender_name, drop column not_investor,
--     drop column fund_brief, drop column contact_brief, drop column recommendation,
--     drop column suggested_reply, drop column briefed_at, drop column brief_error,
--     drop column brief_started_at;

alter table public.outreach_replies
  -- Who actually wrote the reply (a colleague may answer for the contact we emailed).
  add column if not exists sender_email text not null default '',
  add column if not exists sender_name text not null default '',
  -- Mail in an investor's thread that no investor wrote (Rupert's own alerts, a reaction, a forward's
  -- reader). Kept, never counted as a reply, never shown to the client.
  add column if not exists not_investor boolean not null default false,
  -- Drafted by Claude when the reply arrives; Rupert edits them before passing the reply on.
  add column if not exists fund_brief text not null default '',
  add column if not exists contact_brief text not null default '',
  add column if not exists recommendation text not null default '',
  add column if not exists suggested_reply text not null default '',
  add column if not exists briefed_at timestamptz,
  add column if not exists brief_error text,
  -- When a draft began: two requests (the webhook's and the open admin page) never draft the same reply at once.
  add column if not exists brief_started_at timestamptz;

-- 'released' = the client's Investor Inbox; 'other' = the client's Other Replies (auto-replies,
-- opt-outs, "left the fund"); 'withheld' = never shown (not an investor's mail).
alter table public.outreach_replies drop constraint if exists outreach_replies_visibility_check;
alter table public.outreach_replies add constraint outreach_replies_visibility_check
  check (visibility in ('pending', 'released', 'other', 'withheld'));

-- The rows already known not to be an investor's (the Dec 5 alert loop, two emoji reactions).
update public.outreach_replies
   set not_investor = true
 where not not_investor
   and visibility = 'withheld'
   and (summary like 'Sent by %, not the investor.' or withheld_reason like 'Not from the investor:%' or withheld_reason like 'Not an investor reply:%');

-- Automatic replies need no review: they are filed under Other Replies as they arrive.
update public.outreach_replies
   set visibility = 'other', decided_by = 'auto', decided_at = now()
 where auto_reply and visibility = 'pending';

-- The "Reply brief" prompt (agent_prompt:reply_brief), version 1. Skipped when it already has versions.
do $seed$
begin
  if not exists (select 1 from public.form_template_versions where slug = 'agent_prompt:reply_brief') then
    perform public.prompt_save_version(
      'agent_prompt:reply_brief',
      $rupert_prompt$AI prompt: Reply brief$rupert_prompt$,
      $rupert_prompt$You prepare a founder to handle an investor's reply. Rupert runs the founder's investor outreach: Rupert wrote the first email, the investor answered, and from here the founder takes over in their own inbox. Rupert reads your draft, edits it and passes it to the founder.

You get the email Rupert sent, the investor's reply, who replied, and what Rupert already knows about the fund and the person. You may search the web for the fund and the person.

Write four things, in plain words, for a busy founder:

1. Fund brief: three to five short lines. What the fund is, stage and cheque size, what it invests in, two or three portfolio companies closest to the founder's company, and anything recent that matters. Only facts you found or were given. If you could not confirm something, leave it out.

2. Contact brief: two to four short lines about the person who replied (not the person emailed, when they differ): role at the fund, what they focus on, background, and how they relate to the person Rupert emailed. If you know little, say what you know in one line.

3. Recommendation: what the founder should do now and why, in two to four sentences. Be specific to this reply. A warm pass is worth a short, gracious answer that keeps the door open: thank them, ask what they would need to see to look again, ask to send updates, and ask whether someone else comes to mind as a lead. Interest means answer the same day and offer times. A question means answer it directly and briefly. An opt-out or a hard no means no answer. Never recommend arguing with a pass.

4. Suggested reply: the email the founder could send from their own inbox, in the founder's voice, matching the tone and length of the email Rupert sent. Under 90 words. No subject line. Start with the greeting and end with the founder's first name. Leave it empty when the recommendation is not to answer.

Never invent a fact, a number, a name or a portfolio company. Write no headings, no bold, no bullet symbols inside the texts: plain lines only.$rupert_prompt$,
      'Starting version.',
      'migration');
  end if;
end;
$seed$;
