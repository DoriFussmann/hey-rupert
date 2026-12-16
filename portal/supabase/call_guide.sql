-- Call Guide: the script the admin keeps open during a 30-minute sales call,
-- stored as text in public.form_templates under the slug `call_guide`, with
-- every saved version kept in public.form_template_versions (the tables the AI
-- prompts and legal documents already use). Edited at /admin/call-guide.
--
-- Another feature reads the guide as plain markdown text:
--   select content from public.form_templates where slug = 'call_guide';
-- (the active version; active_version says which one it is).
--
-- Saving goes through call_guide_save_version(): it adds the next version and
-- makes it active in one step. Versions cannot be changed or deleted (the
-- trigger from prompt_versions.sql). Saving the same text again is not a new
-- version. The function is locked to the one slug, so it cannot touch any
-- other template.
--
-- The seeded text is a FIRST DRAFT. Every [CONFIRM: ...] in it is a fact the
-- repository could not supply; the CEO settles each one in the editor.
--
-- Run once in the Supabase SQL editor BEFORE deploying: /admin/call-guide
-- reads this row and saves through this function. Additive: no existing table
-- or row is changed. Safe to re-run (the seed is written only when the guide
-- has no version yet). Needs prompt_versions.sql (form_template_versions,
-- active_version). The guide is kept under 20,000 characters so it also fits
-- before legal_versions.sql widens that limit to 60,000.
--
-- Rollback (versions are immutable, so the trigger is switched off for it):
--   drop function if exists public.call_guide_save_version(text, text, text);
--   alter table public.form_template_versions disable trigger form_template_versions_immutable;
--   delete from public.form_template_versions where slug = 'call_guide';
--   delete from public.form_templates where slug = 'call_guide';
--   alter table public.form_template_versions enable trigger form_template_versions_immutable;

create or replace function public.call_guide_save_version(
  p_content text,
  p_note text,
  p_actor text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_slug constant text := 'call_guide';
  v_content text := btrim(coalesce(p_content, ''));
  v_version integer;
  v_active integer;
  v_current text;
begin
  if v_content = '' then
    raise exception 'The Call Guide cannot be empty.';
  end if;
  if length(v_content) > 20000 then
    raise exception 'Keep the Call Guide under 20000 characters.';
  end if;

  insert into public.form_templates (slug, title, content, updated_at)
  values (v_slug, 'Call Guide', '', now())
  on conflict (slug) do nothing;
  -- One save at a time.
  select active_version, btrim(coalesce(content, ''))
    into v_active, v_current
  from public.form_templates
  where slug = v_slug
  for update;

  -- Saving the same text again is not a new version.
  if v_active is not null and v_current = v_content then
    return jsonb_build_object('version', v_active, 'unchanged', true);
  end if;

  select coalesce(max(version), 0) + 1 into v_version
  from public.form_template_versions
  where slug = v_slug;

  insert into public.form_template_versions (slug, version, content, note, created_by)
  values (v_slug, v_version, v_content, left(btrim(coalesce(p_note, '')), 300), p_actor);

  update public.form_templates
  set content = v_content,
      active_version = v_version,
      title = 'Call Guide',
      updated_at = now()
  where slug = v_slug;

  return jsonb_build_object('version', v_version, 'unchanged', false);
end;
$$;

revoke all on function public.call_guide_save_version(text, text, text) from public, anon, authenticated;
grant execute on function public.call_guide_save_version(text, text, text) to service_role;

-- The first version: a first draft, written once.
do $seed$
begin
  if exists (select 1 from public.form_template_versions where slug = 'call_guide') then
    return;
  end if;
  perform public.call_guide_save_version(
$guide$
# Call Guide

First draft. Every note that starts with CONFIRM, in square brackets, is a fact the repo could not supply: settle it, then edit the text here. Spoken lines are in quotes. Plan: 30 minutes. You talk about a third of the time; they talk the rest.

## 1. Before the call (30 sec)

Open their prospect page. Read, in this order:

- What they told us when booking: company, raise, stage, notes, and "How did you hear about us?"
- The brief and the matching-fund estimate. Use them to ask better questions, not to show off.
- Anything from an earlier email thread.

Pick the two things you most want to learn. Have the numbers in section 6 in mind. Water, camera on, notes open.

## 2. Opening and agenda (3 min)

Set the frame before anything else. Founders relax when they know where the call is going.

> "Thanks for making the time. We have 30 minutes. I'd like to start by hearing about the raise, then I'll explain how Rupert works, and we'll decide together whether it's a fit. Does that work for you?"

> "I'll take a few notes as we go. At the end I'll tell you honestly if I think it makes sense, and what happens next. Sound good?"

- Confirm they have the full 30 minutes. If they have less, shorten discovery, never the close.
- Do not pitch yet.

## 3. Discovery (10 min)

Ask first, pitch second. Let them talk. After each answer, ask one follow-up before moving on. Write down their exact words: you will use them in the close.

Ask in this order. The "Why" under each question is why it matters.

1. **The raise: how much, what round, by when.**
   > "Tell me about the raise. How much are you looking for, what round is it, and when do you want it closed? And why now?"

   Why: the amount and the round decide who the right investors are. Pre-Seed through Series A is where Rupert works best; the typical raise is roughly $500K to $10M.
2. **Traction.**
   > "What does traction look like today? Revenue, users, pilots, whatever you'd put first."

   Why: it tells you whether there is a story investors will respond to.
3. **Existing investors and money already in.**
   > "Who's already invested, and who's been involved so far?"

   Why: it shows what warm paths they have, and what the next investor will ask.
4. **Who they've already approached, and what happened.**
   > "Who have you already reached out to? What happened? Did anyone say why?"

   Why: this is the heart of it. Replies, silence and passes show what is broken: the list, the message, the follow-up, or the timing. Ask how many investors, how they were contacted, and who is doing it now.
5. **Materials: ready or not.**
   > "Where are the deck and the numbers? Could you send them tomorrow?"

   Why: Rupert reviews the deck in setup, but a founder with nothing written yet needs more time before launch.
6. **Who decides.**
   > "Is it just you deciding this, or does a co-founder or board member need to be part of it?"

   Why: you do not want to find out at the close.
7. **How they found Rupert.**
   > "How did you hear about Rupert?"

   Why: it tells you what they expect and what they have already read. Check it against the brief.

Then ask the question that puts a size on the problem:

> "How much of your week is going into the raise right now? And what's not getting done because of it?"

**Must know before pitching.** Do not move on until you have all of these:

- [ ] Amount, round and timing of the raise
- [ ] Traction in one sentence
- [ ] Who they have approached already, and the result
- [ ] Whether the deck and numbers are ready
- [ ] Who else decides
- [ ] How much of their time the raise is taking
- [ ] Why now

If one is missing, ask it now. Then bridge:

> "That's helpful. Here's what I'm hearing: [their words]. Let me tell you how Rupert would approach that."

## 4. The pitch (5 min)

Use their words from discovery. Keep it short and let them interrupt.

**What Rupert is, in two sentences:**

> "Rupert is expert-managed investor outreach. Rupert finds the investors most likely to fund a company like yours, writes the outreach, runs the follow-up, and you stay in control of every conversation."

> "It's not software you have to operate, and it's not a database. Every reply comes to you, and there's no percentage of your raise."

**How it works, in three steps:**

1. **Understand the raise and build the investor universe.** A direct conversation, then research from a proprietary investor database, filtered by stage, sector, geography, check size and genuine fit. Names are chosen with human judgment, not sprayed across a directory.
2. **Write the outreach and launch.** Messaging is written for your company and for each type of investor. You review the target list, the narrative and the exact text of every email. Nothing goes out until you approve it. Then Rupert runs the campaign and the follow-up.
3. **Meetings and momentum.** Replies land in your inbox. Rupert reviews each one and adds it to your portal with a recommended action. You own the relationship from the first reply: the conversations, the meetings, the negotiation.

> "So the weeks you'd spend on research, writing and chasing go back to the company."

**What the founder gets:**

- A tailor-made investor list. The fund names are theirs to keep.
- Outreach written for their company and approved by them.
- Sending and follow-up managed for them: one inbox of theirs, a steady pace, one follow-up per contact.
- A client portal with live campaign analytics and every investor reply.
- Dori available as the process runs, without sitting between them and the investor.

**What Rupert does not do.** Say it plainly; it builds trust:

- No guarantee of replies, meetings, introductions, term sheets or funding.
- No percentage of the raise.
- Rupert does not reply to investors for them, and does not negotiate or close.
- Not a broker, placement agent, legal advisor or financial advisor.
- Not a self-serve database or an export.

Then check in:

> "What questions does that raise for you?"

## 5. Proof (2 min)

Say what is true and checkable. Describe what Rupert and Dori have done, never what this founder will get.

- Dori's background: founded and led The Vets, which later merged with BetterVet. Earlier, investment banking at Citi, Morgan Stanley and Ion Pacific, advising on M&A, IPOs and strategic financing. Today CFO of BlueMark. Mentors founders at Cornell Tech's Runway Startups Program and Yale's Tsai CITY.
- Fractional CFO work on later-stage financings, including Snout's $100M facility.
- From the website: over $250m raised, over 50 clients engaged, over 10,000 funds to match with. [CONFIRM: these three figures are accurate to say aloud]
- The client logos on the site: [CONFIRM: which of these were Rupert clients and which were Dori's earlier founder, advisory or CFO work. Do not call them all Rupert clients]
- A story from a real client, if one can be shared: [CONFIRM: a client story or result you are allowed to tell, with their permission]

> "I've sat on both sides of the table. I've raised, I've advised companies that were raising, and I've run a company. That's why the outreach is built the way it is."

Never say "founders raise $X with us", "expect N meetings", or any average that sounds like a promise. Never invent a client or a number.

## 6. Pricing and terms (3 min)

State it once, calmly, then stop talking. Say it as a fact, not an apology.

> "There are two parts. A one-time setup fee of $250, and then $1,000 a month once the campaign goes live. The monthly fee is paid in advance, and it's month-to-month. You can cancel with 7 days' written notice before your next renewal date."

[CONFIRM: these fees and terms match the current Statement of Work and Service Order in Admin, Forms. The numbers here come from the default templates]

Facts to have ready:

- Setup typically takes 2 to 4 weeks, depending on how quickly they send information and approvals.
- The monthly fee covers a month of managed outreach at a steady, safe pace. It is not a price per email.
- Basic package: one inbox of theirs, up to 15 emails a day for the first 10 business days, then up to 30 a day. Each investor gets a first email and one follow-up. As a rough guide, not a commitment, month 1 reaches about 225 investor contacts.
- The campaign launches only when they confirm and pay the first monthly invoice. Nothing runs before that.
- Fees are non-refundable once paid. The Statement of Work and the Service Order spell this out.

Do:

- Say the price, then be quiet.
- Tie it back to their words: "You said the raise is taking [X] of your week."
- Point to the paperwork: the Statement of Work shows the fees before anything is binding.

Do not:

- Do not discount on the call. The price is the price.
- Do not apologise for it, and do not say "only" or "just".
- Do not promise results to justify it.
- Do not quote a number that is not in this guide.

## 7. FAQ

Short, spoken answers. If you do not know, say so and follow up in writing.

**Is Rupert a fundraising agency?**
> "No. Rupert is expert-managed outreach. Rupert researches the investors, writes the outreach and runs the campaign. You keep every relationship."

**Do you take a percentage of the raise?**
> "No. No percentage of the raise."

**Do you guarantee meetings or funding?**
> "No, and nobody honest can. The job is to improve the quality and the discipline of your outreach."

**Who is it best for?**
> "Founders of venture-scale companies preparing for or in a raise, from Pre-Seed through Series A."

**Do I approve the emails before they go out?**
> "Yes. You approve the list, the narrative, and the exact text of every email. Nothing goes out without your approval."

**Who gets the investor replies?**
> "You do. They land in your inbox. Rupert reviews each one and adds it to your portal with a recommended action. You decide what to do, and you do the replying."

**Do I keep the investor list?**
> "The names of the funds on your approved list are yours to keep. Contact details stay with Rupert."

**Where do the emails come from?**
> "From an inbox of yours that we both approve, in your name."

**What do you need from me?**
> "Accurate information, your deck and materials, your review and approval of everything, and a postal address for the emails. Then you reply to investors yourself."

**How much of my time does it take?**
> "Mostly in setup: the conversation, the materials, and your approvals." [CONFIRM: roughly how many hours a week founders spend during setup]

**How soon will I hear back from investors?**
> "It depends on the list and the timing. I won't promise you a number." [CONFIRM: whether you want to quote a typical time to first replies. No figure exists in the repo]

**Can I talk to a current client?**
> [CONFIRM: whether clients can be offered as references, and who]

**Is the database something I can buy?**
> "No. It's the research behind the campaign. You're buying the quality of the match and the outreach, not a spreadsheet."

## 8. Objections

First, listen to the whole objection. Ask one question to find the real concern. Then answer.

**"It's too expensive."**
> "I hear you. Let's look at what the raise is costing you now, in time and in meetings you're not getting. What are you comparing it to?"

Do not discount. Do not defend. Find out what they are comparing it to.

**"I can do this myself."**
> "You can, and some founders do. The question is what it costs you. The research, the writing and the chasing take weeks. Where would you rather spend them?"

**"I've tried outreach and it didn't work."**
> "Tell me what you did. Who did you contact, how, and what came back?"

Then find the cause: the list, the message, the follow-up or the timing. Be honest about what can and cannot be fixed.

**"Can you guarantee meetings?"**
> "No. Nobody can honestly guarantee that. What I can tell you is that the research is careful, you approve the outreach, and the follow-up is disciplined."

**"I need to think about it."**
> "Of course. What would you want to be clear on before deciding?"

Then agree a dated next step (section 10). Never leave it open.

**"I need to talk to my co-founder or board."**
> "Makes sense. Would it help if I joined a short call, or sent a summary you can share?"

Agree the date.

**"I already have investors in the pipeline."**
> "That's good. Rupert adds new, relevant conversations and keeps the process moving while you handle the ones you have."

**"I'm worried about what goes out in my name."**
> "You review the strategy, the target list and every email before anything is sent. Rupert doesn't reply to investors for you either."

**"I'm not sure it fits my sector."**
> "Let's look at it. Tell me who you'd want in the room, and I'll tell you honestly whether there are enough relevant investors." [CONFIRM: any sectors or geographies Rupert does not take]

## 9. Not a fit

Say so kindly and early. A clear "no" now saves everyone's time.

Signs:

- They want a guarantee of meetings, introductions or funding.
- They want someone to speak to investors for them, negotiate or close. Rupert is not a broker or placement agent.
- They want to pay a percentage instead of fees, or want a database export.
- They are outside Pre-Seed to Series A, or not raising venture capital.
- They are not ready: no story, no deck, no numbers, and no time to review. Say "not yet" rather than "no".
- [CONFIRM: any other hard no's]

> "I want to be honest with you. I don't think Rupert is the right fit right now, because [reason]. I'd rather tell you that than take your money."

> "Here's what I'd do in your seat: [one concrete suggestion]. If things change, I'm glad to talk again."

Afterward, on their prospect page, set the status to Not a Fit and note the reason. If it is "not yet", set a follow-up date.

## 10. Close and next step (5 min)

Never end the call without a specific, dated next step. Summarise first, in their words.

> "Here's what I heard: you're raising [amount], [round], by [date]. [Their problem, in their words]. And you'd like the raise to take less of your time. Did I get that right?"

Then ask for the decision:

> "Based on that, I think Rupert can help. Would you like to go ahead?"

**If yes:**

> "Great. Here's what happens. I'll send you a link to set up your account in the Rupert portal. You'll then see the Statement of Work, which summarises the scope, the timing and the fees. It isn't binding. After that come the Service Order and the setup invoice. Once the Service Order is signed and the $250 is paid, we kick off."

The path, step by step: onboarding link, Statement of Work, Service Order and setup invoice, NDA, intake, setup (typically 2 to 4 weeks), your approvals, launch confirmation and first monthly invoice, go-live. Work starts once the Service Order is signed and the setup fee is paid.

After the call: use Convert to Client on the prospect page to create the account and the onboarding link, then send it.

**If they need time:** agree the day.

> "What day should I check back in with you? Would [a specific day] work?" [CONFIRM: how you share your calendar for a follow-up call]

**If it is a no:** thank them, and leave the door open.

After every call, on their prospect page under Notes and Follow-Up: write what they said and set the next step with a date. Nobody is left without a next step.

$guide$,
    'First draft from the site copy, the default Statement of Work and Service Order, and the portal flow. Placeholders to confirm.',
    null
  );
end;
$seed$;
