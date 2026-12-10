# Investor outreach copy by source (copy v3)

For investor lists pushed from the matching (the list holds the summaries, not rows). Replaces copy by fund type and the Core Quick Facts for these clients. The plan is in the project doc `claude/outreach-copy-plan.md`.

**Written by hand.** Rupert writes every email, client by client. There is no AI draft and no prompt for this copy (the "Email copy by source" prompt was retired; copy the AI wrote earlier opens in the editor as text).

| What | Where |
|---|---|
| Groups, hooks, checks, rendering, the editor's Plan data (pure) | `source-copy.ts` |
| The Plan's funds (current finalization → `match_plans`) | `source-server.ts` |
| Admin editor | Client → Setup → Email Copy (`source-copy-editor.tsx`); Plan data from `loadSourceWorkspaceAction` |
| Fields in colour, insert at the cursor | `components/email-body-field.tsx`, `lib/line-editor-dom.ts` (`paintFields`), `lib/merge-fields.ts` |
| Client review | `/portal/setup/email-copy` (`source-copy-review.tsx`) |

- **Which funds.** The Plan's planned funds, with their contact slots.
- **Groups**, first that applies: backed a competitor (Step 2), backed a company like this one (Step 3), market fit (everything else). Tier sets the order of outreach, not the copy.
- **The editor.** The approved narrative's points sit beside the emails. One tab per group with its fund count and status (Empty, Draft, Ready: nothing left that stops the push). A group the Plan has and the copy doesn't is added empty.
- **Fields.** A pill per field (`{{first_name}}`, `{{fund_name}}`, and the group's `{{backed_company}}` or `{{focus}}`) puts it at the cursor, in the subject or the body, whichever was used last. Fields show in colour in the body; a field the group doesn't have shows in the error colour. The colour uses the CSS Custom Highlight API; browsers without it show plain text.
- **Preview.** Both emails as one of the group's real funds gets them, with Next fund. First names are samples: the Plan holds funds, not people. A value the data doesn't have is marked.
- **Copy from** another group that has text.
- **Hook.** `{{backed_company}}` (the competitor backed at the client's stage first, else the first one; or the first company like this one) or `{{focus}}` (the sub-sector that placed the fund). Funds with no value are named above the emails.
- **Two emails:** a first email and one follow-up in the same thread (no subject).
- **Checks.** Unchanged. Errors block the push: missing subject or body, unknown fields, the hook field missing from a competitor or look-alike first email, the usual hype and placeholder checks. Warnings: "you backed" instead of "your fund backed", a follow-up subject, links. The word count is shown beside each email.
- **Storage.** The `email_copy` setup step with `copy_version: 3` and `by_source`.
- **Campaign and Go Live** (Setup → Campaign, then Go Live; no Core contacts). Build: every Plan fund gets the Plan's number of contacts from the fund data, ranked by the engine (Primary, Backup, then the rest), leaving out contacts verification flagged or Rupert removed; the next ones are reserves (`buildFromPlan` in `campaign-server.ts`, people from `planFundPeople` in `lib/match/tiers/server.ts`). Emails are the group's two, filled in (`renderSourceContact`), approved by the client's confirmation. A fund with no copy, no usable contact or an empty hook field is listed and not sent. Verify Emails (Matching page) checks the same funds and contacts: run it before building. Instantly gets two steps (first email, follow-up 7 days later, same thread); pacing counts one follow-up.
- **Test run for a real client.** Go Live panel → Sending settings → "Test run": every email goes to a + address of the test inbox (replies map back to the contact), at the real pace, after the client's own approval; "Contacts, at most" caps how many ever go out. Test Pilot clients keep the fast test mode (minutes, every day).

# Investor outreach copy (Phase 5, part 1)

Email copy by fund type for four-tier lists. The full plan (Core personalization, reserve contacts, warm intros, Go Live, reply triage) is in the project doc `claude/rupert-outreach-spec.md`.

| What | Where |
|---|---|
| Groups, styles, checks, rendering (pure) | `copy.ts` |
| Saved styles | `settings-server.ts`, table `outreach_settings` |
| Generator (one Claude call per fund type) | `draftTypedEmailCopy` in `lib/agents-server.ts`, prompt `email_copy_typed` |
| Styles editor | Emails → Investor email styles (`/admin/forms/outreach-styles`) |
| Admin editing | Client → Setup → Email Copy (`typed-copy-editor.tsx`) |
| Client review | `/portal/setup/email-copy` (`typed-copy-review.tsx`) |

**Setup:** run `supabase/outreach_settings.sql` once in the Supabase SQL editor. It creates the table and seeds the new prompt. Until then the default styles apply, and drafting fails with a clear "prompt missing" error.

## How it works

- **Which funds.** The confirmed list's rows, minus client exclusions, hidden duplicates and funds the client marked "I know them" (`outreachRows`). Known funds will get an admin override in a later part.
- **Groups.** Core (tier 1) and the rest (Sphere, Tier 3, Tier 4; approved generalists count as Tier 4), each split by fund type: VC, Family office, Angel group, PE, Other. A type with fewer than 3 funds in a section is written as part of Other.
- **Core.** Per fund type: an approach (the client sees it) and a 3-email template with `{{quick_fact}}`, the slot the per-contact Core emails fill later.
- **Others.** Per fund type: one 3-email sequence with `{{tier_line}}`, plus one sentence per tier.
- **Styles.** Presets with rules, a word cap, proof points, a call to action and an example email. Chosen per section × fund type, with a section default. The default preset, Direct, is the short, plain pattern: who I am, I'll be brief, three facts, one question.
- **Checks.** Errors block the push: missing subject or body, unknown fields, `[placeholders]`, exclamation marks, hype words, "Re:"/"Fwd:" subjects, missing tier lines. Words over the cap are a warning.
- **Opt-out line.** Set with the styles. It goes under the first email only; follow-ups stay in the same thread.
- **Redraft one group.** Only that group is rewritten; every other group, and unsaved edits, stay as they are. This is how Rupert supervises client change requests.
- **Storage.** The `email_copy` setup step, with `copy_version: 2` and `typed`. Older copy (one sequence per tier) and three-tier lists work exactly as before.

# Core contacts (Phase 5, part 2)

Each Core fund gets 2 active contacts with their own emails, written from the Core template of the fund's type and a few sourced Quick Facts. Rupert approves each one.

| What | Where |
|---|---|
| Contact selection, Quick Facts, checks, approval lock (pure) | `core.ts` |
| Sync, research, writing, edits, approvals | `core-server.ts`, tables `fund_research` and `outreach_messages` |
| Prompts | `core_quick_facts` (web search, up to 4 searches) and `core_email` |
| Admin | Client → Setup → Core contacts (`core-contacts-panel.tsx`) |
| Client | Email Copy → Core: "See all personal Core emails" (approved only) |

**Setup:** run `supabase/outreach_core.sql` once. It creates both tables and seeds both prompts.

## How it works

- **Line up contacts.** Reads the confirmed list's Core funds and their saved run.
  - Active contacts: the engine's Primary and Backup. A contact verification flagged (bad email, left firm, role changed, not found) or that Rupert removed is skipped, and the next best takes its place.
  - Everyone else with an email is a reserve.
  - Running it again adds new contacts and removes funds that left Core. It never touches contacts already there.
- **Write.** Per contact: Quick Facts research, then the three emails. Every fact needs a source link, or it's dropped.
  - Fund facts are cached for 60 days and shared across clients. A fund's second contact reuses them, and that fund's contacts are written one after another.
  - A fund that backed one of the company's competitors is flagged.
- **Review.** Rupert edits, approves, or rewrites one contact (keeping or refreshing its research), with an optional note for the rewrite.
  - Approval is blocked while a check fails. No `{{fields}}` may remain.
  - Editing approved text clears the approval: an approval is tied to the exact text (hash).
- **Rewrite all of a fund type.** After the Core template changes, for example after a client asks for changes, this rewrites every active contact of that type and keeps their Quick Facts.
- **Reserves.** Shown as "N more available" per fund. Activate puts one in the campaign, unwritten. Move to reserve takes one out.
- **The client** sees only approved, active contacts' emails and their Quick Facts, in an optional list under Core.

# Campaign and warm intros (Phase 5, part 3)

| What | Where |
|---|---|
| Rendering the other tiers, readiness, export (pure) | `campaign.ts` |
| Build, staleness, export, known funds, blurb | `campaign-server.ts`, `known-server.ts`, tables `outreach_campaigns` and `outreach_known_funds` |
| Admin | Client → Setup → Campaign (`campaign-panel.tsx`); CSV at `/admin/clients/[id]/campaign/export?wave=1\|2\|all` |
| Client | `/portal/setup/warm-intros`, linked from the confirmed investor list |
| Prompt | `warm_intro_blurb` |

**Setup:** run `supabase/outreach_campaign.sql` once.

## Build

- **When it can run:** the client has confirmed the copy (copy by fund type) and every active Core contact is approved. Otherwise the panel lists what's missing.
- **What it does:** Core rows keep Rupert's approved emails. Every Sphere, Tier 3 and Tier 4 fund gets its 2 contacts (same picking as Core), with its type's sequence filled in.
  - The tier line, first name and fund name are filled in; a missing first name gives "Hi,".
  - These rows are approved by the client's confirmation, recorded as `client confirmation (copy vN)`.
  - A fund whose type has no copy group is listed as not written.
- **Stale:** a newer confirmed copy version, or a different list run, makes the build stale. Export is refused until it's built again.

## Export (CSV backup)

Not needed for sending: Go Live pushes everything to Instantly through the API (part 5). The CSV is a backup copy.

- **Which rows:** only active contacts whose text matches its approval hash. Edited text is skipped until it's approved again.
- **Columns:** email, names, fund, tier, type, wave, then `subject_N`, `body_N` (text) and `body_N_html` for N = 1–3.
- **Opt-out line:** on body 1 only.
- **Waves:** wave 1 is each fund's first contact; wave 2 is the rest, sent a few days later.
- **Untested:** whether Instantly takes a whole body as one variable, and whether a blank subject variable keeps a follow-up in the thread. Send a test first.

## Warm intros

- **What the client sees:** funds marked "I know them" are out of automation. The page lists who to ask about at each fund (names and titles only), and a note to forward (ask + blurb, `{{fund_name}}` filled per fund). They set a progress status and a note.
- **What Rupert sees:** every known fund with the client's progress. **Put back in the campaign** includes a fund again, and the client sees that he did. Redraft or rebuild afterwards so it's included.

# Go Live, Instantly and replies (Phase 5, part 5)

| What | Where |
|---|---|
| Campaign payload, leads, gates, events, labels, client pipeline (pure) | `live.ts` |
| Instantly API calls | `lib/instantly.ts` |
| Inbox, invoice, Go Live, test send, waves, pause | `live-server.ts` |
| Webhook intake, triage decisions, client data | `replies-server.ts` (AI labelling in `reply-label-server.ts`) |
| Routes | `/api/instantly/webhook`, `/api/cron/outreach` (daily, wave 2) |
| Admin | Setup → Go Live panel; War Room → Replies (`/admin/war-room/replies`; `/admin/replies` redirects) |
| Client | `/portal/setup/go-live`; Investor Inbox, Engagement Tracker, Campaign Analytics on real data |

**Setup:**
- Run `supabase/outreach_live.sql`.
- Set `INSTANTLY_API_KEY` (scopes: accounts, campaigns, leads, webhooks) and `INSTANTLY_WEBHOOK_SECRET` (any long random string) in Vercel.
- `CRON_SECRET` is already used by the other crons.

## Flow

1. **The inbox.** The client signs in with Google or Microsoft through Instantly's OAuth: a popup, polled until connected. No password reaches the portal.
   - Warmup is switched on, and the account status is checked; only Instantly status 1 counts as healthy.
   - If the inbox is already in the workspace, Rupert links it by email.
2. **The invoice.** Rupert pastes the first monthly invoice link (Service Order 3.3). The Stripe webhook matches it by link before the Setup Fee flow; Rupert can also mark it paid.
3. **Launch Confirmation, then Go Live.** The client types their company's postal address, reads the Launch Confirmation (Forms → Launch Confirmation, filled in for them: funds, contacts, inbox, address, monthly fee, plan length; a client who signed an earlier Service Order version also gets the paragraph that moves them to the one in use), ticks the box and clicks Confirm and approve launch. No signature. The text they confirmed is kept in `signed_documents` (`doc_type` `launch_confirmation`) with its version, and the address on `clients.postal_address`. Run `supabase/launch_confirmation.sql` once. (enabled only when the campaign is built and fully approved, the inbox is healthy and the invoice is paid). They see the green Ready banner ("live within 24 hours"); Rupert gets an email and an in-app notification. Rupert clicks **Go Live now** in the admin Go Live panel; the client is emailed (`client:campaign_live`) and both see the Live banner. Run `supabase/launch_request.sql` once.
   - Go Live first checks that `${NEXT_PUBLIC_PORTAL_URL}/api/instantly/webhook` reaches the portal (`site/vercel.json` forwards `/api/*`), so replies can't silently go missing.
   - Go Live creates the Instantly campaign: three steps whose subject and body are per-lead variables; follow-ups go in the same thread; weekdays; stop on reply and stop for company.
   - It registers a webhook for that campaign with the secret header, adds wave 1, activates the campaign, records the consent and sets the client to Live.
   - Each step saves its progress, so a retry continues where it stopped.
4. **Daily batches.** Weekdays 9am–5pm Eastern (`America/Detroit`: Instantly rejects `America/New_York`). **Never more than 30 emails a day from one inbox, follow-ups included** (`MAX_DAILY_EMAILS`). The Soft Launch (the Service Order's warm-up): up to 15 a day for the first 10 sending days, then 15 until Rupert approves Go Live, then 30 (`live.ts paceWeek`, `settings.full_pace_from`; see `soft-launch.ts`). Follow-ups go 7 calendar days, which is 5 business days, after the email before them. The first email ends with the opt-out line and the client's postal address. Each day, follow-ups due come first and new investors fill the room left (`newInvestorRoom`). Instantly enforces it too: the campaign's daily limit follows the week's cap (updated by the daily cron) and the inbox's own daily limit is set to 30 at Go Live. The plan (`sendingPlan`) is shown to the client and on Campaign Analytics.
   - Each fund's second contact starts N days after its first (daily cron), or when Rupert releases them early.
   - **Daily summary.** `/api/cron/daily-summary`, weekdays 22:00 UTC (5pm Eastern in winter, 6pm in summer), emails Rupert: today's sends, replies to review, bounces with reserves, the campaign so far, tomorrow's batch. "Email me today's summary" in the Go Live panel sends it on demand.
   - **Analytics** (`analytics.ts`): per campaign week or range, by tier and by fund type, from `outreach_events`. Delivered = sent − bounced; opens are distinct per contact and email; only released replies count for the client.
   - **Add newly approved contacts** pushes reserves activated after launch.
   - Pause and Resume map to Instantly.
5. **Send test to me.** Before Go Live, a separate test campaign sends one approved contact's three emails to Rupert from the client's inbox, two minutes apart. Use it to confirm formatting and threading.
6. **Frozen after launch.** Rebuilding the campaign, re-syncing Core contacts and editing pushed contacts are refused.

## Replies

- **Intake.** Every webhook event is logged in `outreach_events` and updates the contact: sent, opened, replied, bounced, unsubscribed, meeting. Replies go into `outreach_replies` as **pending**, deduplicated by Instantly's email id, with who actually wrote them (`sender_email`, `sender_name`: a colleague may answer for the contact emailed). Automatic replies are saved as **other** and need no review. Rupert gets an email for each real reply: client, fund, sender, the whole reply, what was sent, and a link to that reply.
- **Draft** (`reply-brief-server.ts`). In its own request (`/api/cron/reply-brief?reply=`, kicked by the webhook; the admin page covers any it missed): Claude labels the reply (prompt `reply_triage`) and, for interested / question / not now / pass, drafts a fund brief, a contact brief, a recommendation and a suggested answer (prompt `reply_brief`, with web search). Sends nothing.
- **Gate** (`/admin/war-room/replies`). Rupert edits the texts and passes the reply to the client's Investor Inbox (**released**) or Other Replies (**other**), takes it back, or withholds mail that no investor wrote (**withheld**, never shown).
- **The client** (`/portal/live-campaign?view=inbox`) sees two lists: the Investor Inbox (released), each reply with Rupert's recommendation, a suggested answer, briefs on the fund and the person, what was sent, and a status they set (replied, meeting booked, closed); and Other Replies (other), to read only. The Engagement Tracker and Campaign Analytics count released replies only. They answer from their own email, in the thread; there is no reply box in the portal.
- **The client's email** (`reply-notify-server.ts`, template `client:investor_replies`, off until switched on in Forms → Emails): once a day at 5pm Eastern, naming what Rupert passed to the Investor Inbox since the last one; held while any of that client's replies waits for him, sent the moment he passes the last; Pass and Notify Now sends at once. Rupert gets a mid-afternoon reminder when replies wait.
