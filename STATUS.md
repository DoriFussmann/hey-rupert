# STATUS — hey-rupert

Maintained by Claude at the end of every working session. Framework: "Operating Framework" doc in the Night Ventures Claude project.
Last updated: 2026-12-05 (Weekly Readiness guided flow, Part A, on branch `readiness-guided`; Live Campaign page: one page with a toggle; Newsletter: first live draft and its fixes).

## What this is
- **`site/`**: public marketing site for Rupert (heyrupert.com), an expert-managed investor-outreach service for founders. It is not SaaS and not a CRM. Positioning is in `New Build Site.md`, brand in `Design Guide.md`, all copy in `site_copy.md`.
- **`portal/`**: client and admin portal at `/login`, `/admin`, `/portal`, `/auth`. It covers client setup, SOW/NDA signing, investor matching, outreach via Instantly, and Stripe/Resend/Cal webhooks.
- Articles are mostly generated and published by **The Night Ventures (TNV)**. TNV commits to `site/src/content/articles/` and `site/src/assets/articles/`. New articles merge straight to `main`, and edits arrive as PRs.

## Stack
- npm workspaces: `site`, `portal`.
- `site`: Astro 5, Tailwind 4, content collections in `src/content.config.ts` (`articles` with ~45 files, `services`, `team`). Site config is in `src/config/site.ts`.
- `portal`: Next 14 App Router, Tailwind 3, Supabase via `@supabase/ssr`. Clients are in `portal/lib/supabase/{client,server,admin}.ts`, auth and role gating in `portal/middleware.ts`.
- Shared: `seo-core` pinned as `github:DoriFussmann/seo-core#v1.11.1`. It is used in `astro.config.mjs` (sitemap, rehype/remark), `scripts/audit-dist.ts` and `site/middleware.js`.
- Hosting: Vercel, as two projects. The site's production environment is `Production – hey-rupert-site`, and the portal is at `hey-rupert-portal.vercel.app`.

## How to build / check
| Where | Command | Notes |
|---|---|---|
| site | `npm run build -w site` | `astro build` plus the seo-core dist audit. This is the only check the site has. |
| portal | `npm run build -w portal` | `next build`, which also type-checks |
| portal | `npm run lint -w portal` | next lint |
| portal | `npm test -w portal` | node:test over globs listed by hand in `package.json`. **A new test directory must be added to the script.** |
There are no site lint, typecheck or test scripts, and no CI build workflow.

**Building the portal in Claude's sandbox:** `next build` needs Google Fonts, which the sandbox cannot reach. Mock them: write a file exporting an object that maps each fonts.googleapis.com CSS URL the build asks for to a small `@font-face` CSS string, then run `NEXT_FONT_GOOGLE_MOCKED_RESPONSES=/path/to/fonts.js npx next build` in `portal/`. Worth doing whenever a module that client code imports gains a new import: `tsc` and the tests do not catch a Node-only module reaching the browser bundle (it broke the scan build on 2026-12-03 before merge).

## Deploy
- Merging to `main` deploys to production on Vercel.
- `site/vercel.json` has ~60 permanent redirects (old slugs, `/blog`, `/team`). It also has rewrites that proxy `/admin`, `/portal`, `/auth`, `/api`, `/_next` and `/login` to the portal host, which is hardcoded.
- `portal/vercel.json` has 8 crons (reminders, site-check, daily-summary, prospects, holidays, presend, inbox-check, newsletter-reminder), authenticated with `CRON_SECRET`.
- `.github/workflows/indexnow.yml` submits changed URLs to IndexNow after each successful site production deploy, or by hand.

## Data
- Supabase schema lives as about 80 **flat `.sql` files in `portal/supabase/`**. They have no numbering and no runner, and appear to be applied by hand. This is an exception to the framework's numbered-migrations rule. New schema changes go in as new files there and are applied via Supabase.
- `client_password_setups.sql` at the root duplicates `portal/supabase/client_password_setups.sql`.
- **Env var names** (values only in Vercel):
  - **portal:**
    - Supabase: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
    - URLs: `NEXT_PUBLIC_PORTAL_URL`, `NEXT_PUBLIC_LAUNCH_CALL_URL`
    - Email: `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `EMAIL_FROM`, `EMAIL_FROM_TRACKED`, `ADMIN_NOTIFY_EMAIL`, `ADMIN_TIME_ZONE`
    - Stripe: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`
    - AI and data: `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `HUNTER_API_KEY`
    - Outreach and scheduling: `INSTANTLY_API_KEY`, `INSTANTLY_WEBHOOK_SECRET`, `CRON_SECRET`, `CAL_WEBHOOK_SECRET`
    - `CAL_WEBHOOK_SECRET` and `ADMIN_TIME_ZONE` are missing from `.env.example`.
  - **site:** `PUBLIC_BOOKING_ENDPOINT`, `PUBLIC_CAL_COM_URL`, `PUBLIC_ANALYTICS_ID`, `PUBLIC_SEARCH_CONSOLE_VERIFICATION`, `TNV_BOT_TOKEN` (AI-crawler tracking; inert if unset).

## Sensitive areas (need CEO yes per framework)
- Portal auth and roles (`middleware.ts`, `lib/public-paths`), Stripe, outreach sends (Instantly, Resend), and anything that emails real people.

## Known quirks
- Redirects and rewrites are duplicated with and without a trailing slash. Keep both when adding new ones.
- `site/src/pages/index.astro` is ~550 lines and is the main home-page edit target.
- Large PNGs are duplicated in `Images/` and `site/src/assets/`.
- Installs need GitHub access, because `seo-core` is a git dependency.

## Current state
- HEAD at setup: `da6e36b` "Fixes from the Dayroom run (#191)".
- 2026-12-02 baseline: `npm test -w portal` passes (526), `tsc --noEmit` and `next lint` are clean. A local `next build` fails only because the sandbox can't fetch Google Fonts; Vercel builds it.
- Preview deploys need a portal login on the preview domain. Claude verifies on production via the signed-in built-in browser plus admin "view as client".

## Bounces and the Web & Hunter Check (since #224, 2026-12-02)
- **Held passes (since #253, 2026-12-04):** a pass can now wait days before its push (Weekly Readiness verifies on Saturday). Each nightly walk (`walkQueue` and `heldPassFailure` in `presend.ts`) gives contacts in its window that already passed and aren't pushed only `presendVerdict`'s two cheap fail cases: the address has bounced since (shared `contact_delivery`, any client) or Rupert removed it for this client. Those fail and are Swapped like a fresh fail; no new web or Hunter call. They go first in the walk and are never dropped when the run is over its time budget (left as a pass they would be pushed). `pushBatch` is unchanged.
- **Web & Hunter Check** (nightly pre-send, `lib/outreach/presend*.ts`): Web first (a page shows the exact address, and the person is still at the fund), then Hunter. Hunter "valid" passes only if the address follows the firm's format; if the format differs, Hunter's lookup runs in the firm's format, otherwise the contact is Swapped. Data on Dec 2: valid + format differs bounced 2 of 4; every other pass, 0 of 55.
- **Swapped** (the term used everywhere): the next contact at the same fund takes the failed or bounced contact's *position* (it becomes the fund's first contact and goes first in the queue).
- **Bounce** (`bounce-server.ts`): the webhook kicks `/api/cron/presend?client=&swap=1`. That claims the bounce, then:
  - a first-email bounce gets Hunter's lookup; a new address is checked again and sent first in the next batch, and the fund database is corrected for every client;
  - otherwise it Swaps (a follow-up bounce, or a corrected address that bounces too, Swaps directly);
  - then it checks the Swap and pushes only Swaps, the same day if ≥60 min remain in the window and the day has room.
  The nightly run retries claims older than 15 minutes.
- `SAME_DAY_SWAP_OVER_CAP` (`live.ts`), **on** (CEO, 2026-12-02): a bounce doesn't count toward the day's cap. Each bounce that day raises Instantly's campaign and inbox limits by one (the evening push resets them), so the Swap goes out that afternoon and the day reaches its declared number of delivered emails.
- Fund-database address corrections (`contact_corrections.email`, unflagged) apply to every client's unsent rows (`applyAddressCorrections`), including at the start of each nightly check.
- Client view: bounces are not red, show the fund only, and use calm wording ("Bounced · Swapped"). The Day Summary's check counts date a pass by the day its first email goes out once pushed (`firstEmailDay` of `pushed_at`), and by `send_check_at` only while unpushed, so Saturday's checks don't all land on Monday; a check made and pushed the same evening counts as before. The Day Summary card on `/portal/live-campaign` is the current sending day only (no period toggle); Campaign Analytics keeps the presets.

## Client Live Campaign page (2026-12-03)
- `/portal/live-campaign` is the whole live view. Order: title with a toggle on the right (Campaign Analytics, Investor Inbox, Engagement Tracker; `?view=analytics|inbox|tracker`, default analytics), the green Live banner, the chosen view, Day Summary, Next 5 Sending Days, Stop card.
- `/portal/campaigns`, `/portal/inbox`, `/portal/pipeline` redirect to it (range and tier carried over). The checklist ("0 of 3 complete") is gone from the page; `LIVE_ITEMS` still feeds the nav and admin progress.
- Numbers on this page are Inter (a wrapper overrides `.font-mono`); admin pages keep IBM Plex Mono.
- Code: `components/live-view-toggle.tsx`, `components/pipeline-board.tsx`, `components/day-summary-card.tsx`.

## Day done email (since 2026-12-02)
- One email per live client per day: "Day done · <client> · X of Y delivered · All well / Needs a look".
- **Service-role reads are never cached (#256, 2026-12-05):** `createServiceClient` sends every request with `cache: "no-store"`. Before, the Day done email replayed its first run's `outreach_events` and `outreach_replies` from Next's fetch cache ("0 sent today", "15 sent so far" for three days). Cause inferred from the data, not reproduced.
- **Not the investor (#256):** an emoji reaction email ("reacted via Gmail") in an investor's thread is logged in `outreach_events` only: no reply row, no alert, contact not marked replied. For any other reply the webhook asks Instantly who sent it (`getEmail`, `from_address_email`, field name from the public docs, not yet seen live); a sender at another domain than the investor's is saved for triage with "Sent by …, not the investor", alerts as "Not the investor", and doesn't mark the contact replied. Lookup failure: treated as the investor, as before. Instantly's own stop-on-reply still fires.
- **Swap reuse (#256):** `swapIn` no longer reuses a replacement that has itself bounced (Accel, Dec 3: "Ping Li: Swapped: Casey Aylward" when no Swap happened).
  - Y is the day's scheduled emails; a same-day Swap fills its bounce's place.
  - Each send or bounce webhook kicks `/api/cron/daily-summary?client=`. That request checks whether the day is finished (delivered ≥ planned, no Swap pending), waits 90s and sends.
  - The weekday 5pm ET cron sends any not yet sent, short days included. This replaces the old combined daily email.
  - Deduped on `outreach_campaigns.day_summary_on` (additive column, `supabase/day_summary_emailed.sql`). The admin "send summary now" button resends.

## War Room (since #237, 2026-12-03)
- `/admin/war-room` (Activity → War Room): every live campaign on one read-only page. A status grid (a row per client, an icon per check, worst first), Launching Next (Setup-stage clients who confirmed their email copy), Needs Attention, Week Ahead, and when the scheduled jobs last ran.
- Rules: `lib/outreach/war-room.ts` (pure, tested). Bounce 3% watch, 5% problem, counted from 30 sent (CEO). Delivered uses the same lines turned round, since launch; Bounce looks at the last 7 days. Warm-up off is not an alert. Replies is green when none waits for review.
- Data: `lib/outreach/war-room-server.ts`. Reads the portal's tables and, with the existing key, three Instantly endpoints (account, `accounts/warmup-analytics`, `campaigns/analytics` for each campaign's status). Writes nothing. If Instantly can't confirm a campaign is running, the check is a watch.
- Today's planned count is the Day done email's sum (`newInvestorRoom`), so the two agree.
- Loads every live client's contact rows on each page view: fine for a handful of clients; at a few dozen it needs a stored snapshot (open work).
- Not yet checked signed in on production by Claude: the built-in browser had no portal session on 2026-12-03.

## Weekly Readiness: the guided flow (Part A live since #258; Part B, the weekly push, on branch `readiness-push`, 2026-12-05, not merged, `readiness_push.sql` not applied)
- **What it is:** the admin walks next week (Mon–Fri) by hand at `/admin/readiness` (Activity → Weekly Readiness; also linked from the War Room header). Every step runs only when clicked, shows its result, and the next opens after Confirm. One Confirm per step covers every client; a problem (red) on any client not held out blocks it; watch (amber) and n/a don't. "Hold out" (per client, per week) takes a client out of every later step; bringing it back un-confirms steps 3 onward. Manual only: no scheduled runs, and the only email is step 19's, on Confirm, to `ADMIN_NOTIFY_EMAIL`. How and when leads are pushed is unchanged: the nightly presend check and push still run every evening.
- **Layout:** split screen. Left third: the week (at the weekend next week only; on a weekday a This week / Next week toggle), the numbered step list with each step's state (Locked, Ready, Running, Needs you, Confirmed + when), the current step's Run / Re-do / Confirm, and the per-client Hold toggles. Right two-thirds: the selected step's result. Stacked on narrow screens.
- **Steps:** A. 1 Week (calendar tiles, holiday named), 2 Clients in scope, 3 Sending days and pace (15 / 30 / off per day, aligned under the calendar), 4 Capacity (sends, follow-ups due, slots for new leads, totals). B. 5 What's already in Instantly (per campaign: leads, unsent, Rupert's record; mismatch or unreadable = watch), 6 New leads required (slots − unsent leftovers; waiting; available = what `dripQueue` can give as of Friday's push; shortfall > 0 = problem), 7 The lead list (Required + `spareFor` spares in `dripQueue` order; how many were verified in the last 180 days and are not re-checked). C. 8 Web check, 9 Hunter check, 10 Swaps, 11 Final list (Required vs Verified; short = problem). D. 12 Inbox connection, 13 Inbox health (Instantly's warm-up score: under 70 or under 90% landing = watch; no score = n/a), 14 Last week's bounce rate (War Room cell), 15 Campaign settings in Instantly, 16 Copy (confirmed in Rupert; words and links match Instantly; Instantly's raw HTML kept in the step data). E. 17 Push to Instantly (Part B, below), 18 Push landed (Instantly's lead count per campaign = step 5's count + everything Rupert pushed since; mismatch = problem, unreadable = watch), 19 Summary email (preview on the right with each client's push result; Confirm sends).
- **Order is enforced on the server** (`readiness-server.ts`): a step runs or confirms only when every earlier available step is confirmed for that week. Re-do re-runs a step and un-confirms (and un-runs) it and every later one; the page warns first. Everything is stored, with who ran and confirmed each step and when.
- **Steps 8 to 10, the split check:** `runCheckStage` (presend-server.ts, new) runs one stage over the week's leads, with the decisions in presend.ts (`webStageDecision`, `afterWebSearch`, `afterHunter`) that mirror the nightly `settle`. Web: every lead enters; one already passed (or with a check under 180 days old that passes) gets no search, only the free re-check for a bounce or a removal; a search that settles saves the check and, for a pass, the verdict. Hunter: only leads the web didn't settle (or Hunter's lookup in the firm's format). Swap: a fail is saved only here, then `replace` Swaps exactly as the nightly run does, and the replacement goes through the whole web → Hunter chain. Intermediate results (to Hunter, to Swap) live only in `readiness_leads`, never as an early `send_check` fail. Re-doing a stage never resets a lead that passed or was Swapped. The nightly functions are unchanged and pinned by a test (`presend-stages.test.ts`).
- **Live detail while 8 to 10 run:** progress per client (n of m, %) and in total, the latest results, a Swaps table (out, in, reason, the replacement's check) and the cost so far (searches, Hunter credits, dollars). The page polls every 2 s and, while a stage is incomplete and nothing holds the lock, starts the next chunk (`/api/cron/readiness?week=&step=`, through `readiness-kick.ts`); each chunk starts checks for at most `verifyBudget` (min(230 s, time left − 200 s)) under the run lock (`readiness-run` rows in `cron_runs`, 15 minutes). Close the page and it stops; reopen it and it resumes. "Running" comes from the stored state, so it survives reloads.
- **Safety rules (review fixes, 2026-12-05):**
  - The Swap stage reads the contact's current row before it fails and Swaps it (`swapStageDecision`): already sent, passed in a later run (and not failed by the cheap re-check), or already Swapped means it is left alone and the lead is marked gone. A fail is never written on a pushed contact.
  - The nightly check: steps 7 to 11 and every chunk refuse while a `presend` run is unfinished (under 15 minutes old) and from 00:30 to 01:30 UTC ("The nightly check is running. Try again after 8:30 pm ET."; in summer, 01:30 UTC is 9:30 pm ET). Chunks simply don't start after 00:30 UTC: a chunk lasts at most 800 s, so it ends before 00:45. The page waits and picks up again on its own.
  - Step 19 sends once: refused when confirmed; the send is claimed on `readiness_weeks.summary_sent_at` (set only while null) before sending, released if the send fails. A re-do that un-confirms 19 clears the claim; the next send says "Updated".
  - A stage can't stay running for ever: leads of a client no longer in scope count as done (and a chunk marks them gone); a result that can't be saved marks its lead an error; a chunk that changes no lead stops the page's auto-continue ("No progress: click Re-do or check the errors").
  - Confirm is refused while an active client has no result for the step.
  - Step 11 counts leads from the step-7 list (or their Swaps) the nightly push has sent since as verified.
  - Step 9 sends a lead whose address changed since the web check back to it (an error on step 9; re-do step 8).
  - Only the offered weeks (next; this week on a weekday) are accepted by the actions and `?week=`.
  - `readiness_weeks` changes are versioned (written only if nobody wrote in between); a second run of the same step is refused while the first holds its claim (5 minutes).
- **Part B, the weekly push (branch `readiness-push`):**
  - **Step 17** pushes, for each client not held out, the verified unpushed leads of the week's list, in the push's own queue order, up to the plan's slots left (and step 6's Required). It goes through `live-server.ts pushWeek` → `pushBatchDetailed` with a new optional `explicit` list: the same grouping, variables, footer and dedupe as every push. Each lead gets `pushed_at` and `planned_send_day`: the plan's slots filled day by day (`plannedDays`), so the plan and the stored days agree. Planned, not scheduled: Instantly decides the real day within its daily limit. The page shows the list (person, fund, campaign, planned day) before Run and asks before pushing.
  - **Safe to repeat:** a claim per week and client (`readiness_pushes.running_since`, taken only while free or older than 15 minutes) before pushing; the push never adds a lead that has `pushed_at`; a Re-do pushes only what isn't in yet. Refused during the nightly window. A failure or a held-back lead is a problem (red) for that client. Once a client's week is pushed it can't be held out or brought back.
  - **The nightly job is not stood down** (Claude, after review, 2026-12-05): it runs for every client. `newInvestorRoom` reads planned days (via `firstDayOf`), so each day of a pushed week is already full and the nightly push adds nothing; it only fills real gaps (a copy group that failed at step 17, a step-10 Swap left out, a second contact released mid-week, a bounce Swap, a lead that failed its held-pass re-check). Proven in `weekly-push.test.ts` (room 0 every evening for a fully pushed week, follow-ups and replies included; a failed group refilled up to each day's room; a Tuesday bounce's Swap; the next week normal). `checkPresend` and `runDueWaves` are as on main.
  - **No double push:** the weekly push sends 50 leads a request with Instantly's skip-if-in-campaign and records each accepted chunk (`pushChunking`), so a retry after a timeout adds no one twice. Today's push is unchanged (1,000 a request, its own skip flag).
  - **Re-check at push time:** each lead goes through `heldPassFailure` (bounced since, or removed) just before; one that fails isn't pushed, shows red with its reason, and is left for a Swap (re-do step 10, or the nightly run). Step-10 Swap replacements for listed leads are pushed with the week (`selectWeekLeads`).
  - **Planned day rule:** `firstDayOf` = the later of `planned_send_day` and `firstEmailDay(pushed_at)`; unpushed = not loaded (a bounce's corrected address keeps its old planned day but is dated by its new push).
  - **Re-doing an earlier step after a push:** the push can't be undone. A re-do un-confirms 17 to 19; leads already pushed stay in Instantly with their planned days, the plan counts them, and running 17 again pushes only what is missing (usually nothing).
- **Tables:** `weekly_readiness` (applied 2026-12-04) holds per-client results under `s1` … `s19` (the old Stage 1 keys stay in old rows); `readiness_weeks` (with `version`, `summary_sent_at`, `summary_sends`) and `readiness_leads` (`supabase/readiness_guided.sql`, **not applied yet**).
- **Instantly reads** (read-only, unchanged since #253, not yet run against the live API): `GET /api/v2/campaigns/{id}`; `POST /api/v2/leads/list` with `{ campaign, limit: 100, starting_after }`; `GET /accounts/{email}` and `POST /accounts/warmup-analytics` for inbox health.
- **Removed:** the all-at-once grid and its Run check button, the Saturday and pre-flight email builders, the pre-flight route.

## Newsletter (since #239, 2026-12-03)
- **What it is:** a weekly newsletter tool in the admin. Each issue will be an Article on the site (a "Newsletter" series) plus a Friday email with a link to it. The full plan and the CEO's choices are in `DECISIONS.md` (2026-12-03).
- **Live now:** `/admin/newsletter` (nav group Newsletter): Issues, Idea Bank, Sources, Settings (default audience, voice, standard ending). An issue page (`/admin/newsletter/issues/[id]`, since #242): sources (links, pasted text, PDFs) and audience → Suggest Angles → an angle → Write the Draft → the editable article (The Short Answer, FAQs, keywords, links), email version and two LinkedIn drafts. Nothing is published or emailed yet.
- **Code:** `lib/newsletter/`: `defaults.ts`, `core.ts` and `write.ts` (pure, tested: validators, the AI reply parsers and repairs, the link filter), `fetch-page.ts` (the safe reader for web addresses, tested against a local server), `server.ts`, `write-server.ts` (AI calls, link and PDF reading). Pages in `app/admin/newsletter/`; actions in `app/admin/newsletter-actions.ts` and `newsletter-write-actions.ts`.
- **Reading web addresses** (`fetch-page.ts`): http(s) only; private, loopback, link-local, CGNAT, metadata and their IPv6 forms are refused, checked on the address the connection goes to; at most 3 redirects, each re-checked; 500 KB cap while streaming (4 MB for the site's own feed); 10 s limit, which also ends a stalled compressed body. Any port on a public host is allowed (not restricted to 80/443).
- **Drafts** (`parseDraft`): links not to a source or to a site article are taken out of the body, email, The Short Answer, FAQs and LinkedIn posts, in every markdown form, raw HTML and bare addresses. The house rules (no invented facts, no guarantees, no em dashes or exclamation marks) are added by the code after the managed prompt.
- **Internal links** come from `https://www.heyrupert.com/rss.xml`, read on each draft.
- **Prompts:** `newsletter_angles`, `newsletter_draft`, `newsletter_pdf_text` are managed prompts (Agents → All Prompts → Newsletter; 46 prompts in the registry).
- **PDFs** go to Claude as a document and only the text is kept: up to 3 at a time, 3 MB each.
- **Tables** (`supabase/newsletter.sql`, `supabase/newsletter_issues.sql`, both applied 2026-12-03): `newsletter_settings` (key → `{"text"}`; no row means the default), `newsletter_sources`, `newsletter_ideas` (`sources` is a JSON list of links and pasted text), `newsletter_issues` (`inputs`, `angles`, `chosen_angle`, `article`, `email`, `linkedin`, `status`).
- **Run live 2026-12-03 (CEO, then checked by Claude signed in):** reading a link, Suggest Angles, Write the Draft, saving. Two issues exist. Not yet run live: a PDF, pasted text, the Idea Bank and Settings saves.
- **A site that refuses the reader** (403 and the like, e.g. Medium): Claude's web fetch gets one try (`newsletter_page_text`, a fourth managed prompt; 47 in the registry). It did not get through Medium on 2026-12-03, so Medium articles go in as pasted text.
- **Download .md** on an issue (`lib/newsletter/export.ts`): everything saved on it, built in the browser.
- **Scan for Potential Topics** (since the scan PR, 2026-12-03): `lib/newsletter/scan.ts` (pure, tested: feed discovery, feed entries with dates and summaries, headline-link fallback, the AI reply parser), `scan-server.ts`, `scan-prompt.ts` (the prompt text on its own, because `lib/prompts.ts` is loaded in the browser and must not import the page reader). Buttons in the Idea Bank and Sources sections. Reads each enabled source's feed (or headline links) through the safe reader, at most 30 sources and 120 posts, no new source started after 80 s; one AI call; ideas saved with origin `scan`, a score and its reason. An idea whose links all belong to existing ideas is skipped. A fifth managed prompt, `newsletter_scan` (48 in the registry). Sites that refuse the reader are reported as failed; the web-fetch fallback is not used for scans.
- **Send** (since the send PR, 2026-12-03):
  - `newsletter_contacts` (tags client / onboarding / prospect / subscriber; status pending / subscribed / unsubscribed / bounced; a secret `token` per contact; addresses stored lowercase and matched exactly), `newsletter_sends` (one row per issue and contact, written BEFORE the email goes out: the unique pair is what makes a double send impossible), `newsletter_feedback`. `supabase/newsletter_send.sql`, applied.
  - Code: `lib/newsletter/send.ts` (pure: markdown to email, the email itself, checks, sync plan, stats), `send-run.ts` and `contacts-run.ts` (the send loop and the contact rules, with the database, sender and canceller passed in, so tests run them against `fake-db.ts`), `send-server.ts` (passes in the real ones), `public-page.ts`, `reminder.ts`.
  - **Four public paths** (CEO yes, 2026-12-03), exact matches in `lib/public-paths.ts`: `/api/newsletter/subscribe`, `/confirm`, `/unsubscribe`, `/feedback`. No GET changes anything: each shows a page with a button that POSTs (mail scanners open every link). Subscribe answers the same whatever the address's state, acts only for the site's own origins, and is capped: 30 confirmation emails an hour, 150 a day, 2 per address, one per 24 hours.
  - Sending: one email per recipient, tracked, with `List-Unsubscribe` headers and the From Name setting as the sender's name (`lib/email-from.ts`); 200 people per run, about two a second, stops at 240 s and a second click continues. A timeout or 5xx is never retried. Scheduling uses Resend's `scheduled_at` (30 days at most); unsubscribing or bouncing cancels that person's scheduled emails. A postal address (Settings) is required before any send.
  - The Resend webhook marks a contact bounced or, on a spam complaint, unsubscribed (`applyNewsletterEvent`). Stats read `email_events` by Resend id; clicks on the unsubscribe, feedback and confirm links are not counted.
  - Contact sync ("Refresh from Clients and Prospects"): active clients (`client` when live, else `onboarding`), prospects that are not archived, not a fit, cancelled or no-shows. It never changes a contact's status. Test and sandbox clients are skipped.
  - Wednesday reminder: cron `/api/cron/newsletter-reminder`, `0 16 * * 3`, emails the admin only.
- **Lessons from the first live draft, now in the code:** today's date goes with each AI request and "this week" about an older source is ruled out; the target keyword must not be the topic of an existing site article (`keywordOverlap` adds a note when it is); LinkedIn posts are short paragraphs; a page's `<article>` or `<main>` is read without the menus around it; a link that gave fewer than 1,200 words gets a note with the count.

## Open work
- Weekly Readiness Part B: apply `supabase/readiness_push.sql` before merging (the push writes `planned_send_day`); walk a week signed in and watch the first Saturday push and the Sunday evening run (it should add nothing for a fully pushed client). The formatting fix (from the captured Instantly HTML) waits.
- Weekly push, known limits: a fund's second contact still within the 3-day delay at push time isn't pushed (the push reads the queue as of now, as every push does); a spare goes instead, and the nightly run adds it once released if a day has room. Forecast drift: the planned day is a plan; Instantly sends at its daily limit in its own order, so a lead can go a day earlier or later than planned, and the Day done and War Room numbers follow the plan, not Instantly. Step 17 doesn't pre-read Instantly's leads to mark ones already there (skip-if-in-campaign covers a double; such a lead is recorded as pushed). Same-day Swap pushes between steps 17 and 18 make 18 read a mismatch (re-do 18). The server paths of the push have no tests (only the pure rules and the pacing helper).
- Weekly Readiness, known gaps:
  - Pending address corrections and bounce recovery are not applied first by the flow (the nightly check does both before its walk); the flow's checks can run on an address the fund database already corrected (review item 8).
  - `checkPresendAhead` and `checkCampaign`'s `ahead` option are unused; left so the nightly function stays byte-for-byte; remove in their own change (item 11).
  - The pin (`presend-stages.test.ts`) covers the 11 nightly function bodies, not their callees, which can still change the nightly run: `loadChecks`, `loadDelivery`, `markDelivered`, `writtenFor`, `mapLimit` (presend-server.ts); `presendVerdict`, `stepsVerdict`, `heldPassFailure`, `walkQueue`, `spareFor`, `targetSendDay`, `pushInstant` (presend.ts); `dripQueue`, `newInvestorRoom`, `campaignWeek`, `capForWeek` (live.ts); `loadOutreachMessages`; `loadDecisions`; `applyAddressCorrections`, `recoverBounce`, `hunterAddress`, `saveAddressCorrection` (bounce-server.ts); `callClaudeAgent`; `verifyEmail`; `finalStatus`, `addCost` (match/verify.ts); `emailsHash`; `isTestPilot`.
  - The server paths (`readiness-server.ts`, `runCheckStage`, the route, the actions) have no tests, only their pure rules (item 12).
  - The lead list reads the queue as of Friday's push, not per sending day. The chunk lock's check-then-start isn't atomic (the page waits 15 s between starts). A client that goes live after step 2 is confirmed blocks later Confirms until the step is re-done (no result for it).
- Weekly Readiness, known limits: a new investor added in the week gets no follow-up inside the same week (true while follow-up 1 waits ≥5 days).
- Newsletter: the draft has no check against the existing articles' real target keywords (only their titles and addresses, from the RSS feed). TNV's publish step has a proper overlap check.
- Newsletter, known gap: Suggest Angles and Write the Draft write back the sources they loaded, so sources saved in another tab during a run are overwritten.
- Newsletter scan, known gaps: two scans at once (two tabs) can save the same ideas twice; undated posts always count as recent; used and dismissed idea titles are not sent to the AI, so it can propose them again from a new link.
- Newsletter, next: the site's Letters page and Subscribe form (branch `newsletter-site`, built, waiting for Send to be live); then "Push to Night Ventures" (TNV publishes; letters are articles with `category: Letters`; the draft must meet the site's article rules: a Where Things Stand block with its markers, title 55 to 60 characters, description 140 to 160, 4 to 6 tags).
- Newsletter send, known gaps: a confirmation Resend rejects still uses one of that address's two; a row left `queued` by a killed run cannot be cleared from the admin; no rate limit per IP on the public links.
- Newsletter, waiting on the CEO (asked 2026-12-03): a fifth public path, a ten-minute single-use link TNV reads a letter from. (No longer needed: a GitHub token or OpenAI key in the portal; TNV publishes.)
- Newsletter ideas accepted for later: none yet. Offered 2026-12-03: a subscribe box at the end of every article; a newsletter opt-in on the call booking form.
- War Room: confirm it signed in on production. Then, as clients grow, a snapshot table filled by a cron so the page doesn't recompute every client on each load.
- Suspected, not confirmed: `upcomingDays` (`presend.ts`, the client's "next five sending days") dates a contact's first email by the day it was added, so a contact added by the evening push shows a day early, and its follow-up too. The War Room uses `firstEmailDay` instead.
- Legal templates (Service Order 4.2 and package line, Statement of Work, Launch Confirmation) still say "up to 30 emails". Replacement wording has been drafted; the CEO publishes it as new versions in admin.
- Analytics: when a corrected address bounces too, the record no longer lists the first address, so that first bounce event isn't tied to the fund.
