# STATUS — hey-rupert

Maintained by Claude at the end of every working session. Framework: "Operating Framework" doc in the Night Ventures Claude project.
Last updated: 2026-12-04 (Weekly Readiness, Stage 1, live since #253; Live Campaign page: one page with a toggle; Newsletter: first live draft and its fixes).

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

## Weekly Readiness (Stage 1, live since #253, 2026-12-04)
- **What it is:** per live client, whether next week's (Mon–Fri) campaign is ready. Checks only: how and when leads are pushed is unchanged (the nightly presend check and push still run every evening).
- **Page:** `/admin/readiness` (Activity → Weekly Readiness, next to War Room; also linked from the War Room header). A row per client, worst first. Columns: Sending days, Pace, Total sends, Follow-ups, New, Required, Waiting, Shortfall, Verified, Swapped, In Instantly, Inbox, Campaign, Copy, Bounce, Overall. Click a row for the per-day breakdown and each step's detail with a Re-do button. "Run check" (recheck) starts the run in its own request (`lib/outreach/readiness-kick.ts`, the kickPresend pattern); the page refreshes every 5 s while a run is in progress. There is no "Re-do all steps": a pass can't be re-verified through the existing check (a stored check is reused for 180 days), so Run check already re-runs everything that can be re-run.
- **Run lock:** one run at a time. A `readiness` or `readiness-run` row in `cron_runs` that started under 15 minutes ago and hasn't finished blocks the buttons (the page shows "A run is already in progress, started …"), a button run's route call (409) and the Saturday cron (which records the refusal and emails the admin). A killed run frees the lock after 15 minutes. Each step's save re-reads the row and replaces only that step, so a run never overwrites another run's newer steps.
- **Steps** (`lib/outreach/readiness.ts`, pure and tested): plan, verify, instantly, inbox, campaign, copy, bounce; each a War Room cell plus `ranAt` and `data`. Overall: Blocked (any problem), Needs you (any watch), Ready (all ran, ok or n/a), Not checked (a step not run yet).
  - plan: `weekPlan`, a wrapper on the War Room's `weekAhead` started the Sunday before. Required = new investors the week needs not yet in Instantly; Waiting = the War Room's waiting count; Available = what `dripQueue` can give as of Friday's push (second contacts held by the delay and repeated addresses don't count); Shortfall = max(0, Required − Available).
  - verify: the nightly Web & Hunter Check (`checkPresendAhead` in `presend-server.ts`) over the first Required + `spareFor` contacts in line as of the week's last push. Same verdicts and Swaps as the nightly run, also its address corrections and pending-bounce handling. Never pushes. A watch "N short" when fewer contacts are available than Required, even if all are verified. Each client's verify starts checks for at most min(230 s, time left − 200 s); with no time left it is a watch "Out of time", so the Saturday email and the `cron_runs` finish always happen.
  - instantly: leads per campaign (`POST /leads/list`, paged) vs Rupert's pushed record (plus one old lead left behind per corrected address), and not-yet-contacted vs pushed-not-sent.
  - campaign: War Room running cell + `GET /campaigns/{id}`: Mon–Fri schedule, timezone and window equal to the client's settings, daily limit ≥ the week's first sending day's cap (the evening push raises it as the ramp steps up).
  - copy: War Room copy cell + words compare (`copyWords`/`compareCopy`) of `expectedGroupSequences` (live-server.ts) against Instantly's steps. Instantly's raw step HTML is stored in the step's data (fixtures for the formatting fix). A single per-lead-variable campaign is n/a.
  - inbox, bounce: the War Room cells (`loadWarRoom`, once per run).
- **Scheduled runs are OFF (CEO, 2026-12-04):** both cron entries were removed from `vercel.json`; the routes remain, and Weekly Readiness runs only from the page's buttons (no email). To turn back on, re-add the two entries below.
- **Runs (when scheduled):** cron `/api/cron/readiness` Saturdays `0 20 * * 6` (recheck for the next week, then the summary email to `ADMIN_NOTIFY_EMAIL`); cron `/api/cron/readiness-preflight` Mondays `0 11 * * 1` (inbox and campaign for this week; emails only what turned not-ok since Saturday, no email if nothing did). Button runs go to `/api/cron/readiness?mode=&week=&client=&step=`, no email. Logged in `cron_runs` as `readiness`, `readiness-preflight`, `readiness-run`. Steps run column by column, verify last; each result is upserted at once; no step starts within its reserve of the 800 s limit.
- **Table:** `weekly_readiness` (`supabase/weekly_readiness.sql`, additive, applied 2026-12-04): `(week_start, client_id)` key, `steps` jsonb, `overall`, `updated_at`. Service role only.
- **Instantly endpoints assumed** (from the public v2 docs, not yet run against the live API): `GET /api/v2/campaigns/{id}` (status, daily_limit, campaign_schedule.schedules[].timing/days/timezone, sequences[0].steps[].variants[].subject/body); `POST /api/v2/leads/list` with `{ campaign, limit: 100, starting_after }` → `{ items[], next_starting_after }`; not contacted = lead status 1 with no `timestamp_last_contact` and no `status_summary.lastStep.timestamp_executed`. Unknown shapes are a watch, never ok.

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
- **Issue flow** (since the flow PR, 2026-12-05; replaces the Source / Angle / Draft steps): four steps, inputs on the left third, results on the right two thirds, one Continue per step, a stepper on top. (1) Sources: "Study the Sources" turns them into checkable points, "From the Sources" and "Relevant to <audience>" (audience points start ticked; points are editable; the admin can add his own). (2) Your View: the ticked points, "What I Want to Say" (required, the thesis), optional "Suggest Angles From My Points", and "Look for a Database Angle". (3) Draft: written from the view, supported only by ticked points and approved tables. (4) Send, unchanged apart from layout.
  - Code: `lib/newsletter/flow.ts` (points, database ideas, the requests, steps, the stale-draft check), `flow-prompts.ts`, `fund-data.ts` (pure: the database profile, spec validation, counting, folding), `fund-data-server.ts` (live database plus approved added funds, as the CSV download does), `md-table.ts` (tables in the draft preview). Columns `points`, `view`, `data_ideas`, `step`, `draft_basis` on `newsletter_issues` (`supabase/newsletter_flow.sql`, applied).
  - **Database statistics (CEO: allowed to publish from the whole database, 2026-12-05).** The AI returns only a spec (group by one or two of region, country, stage, type, industry, vertical, geography, founded decade; filters; funds, contacts or both); the code counts. Aggregate only: no fund or person can appear. Every number shown is 0 or at least 5: small values fold into "Other", a table is refused if anything from 1 to 4 would show or could be worked out by subtraction, and a table under 30 funds or 2 rows is not offered. Region comes from HQ country (United States and Canada separate; Europe includes the UK; Israel under Middle East and Africa; offshore domiciles "Not stated"). There is no fund size or check size in the database. Known gap: two tables with different filters can differ by a small count (a count, never a name).
  - Prompts: `newsletter_points` and `newsletter_data` are new (50 in the registry); `newsletter_angles` and `newsletter_draft` are at version 2. All seven newsletter prompts in the database match the registry text (checked by checksum, 2026-12-05).
- **Lessons from the first live draft, now in the code:** today's date goes with each AI request and "this week" about an older source is ruled out; the target keyword must not be the topic of an existing site article (`keywordOverlap` adds a note when it is); LinkedIn posts are short paragraphs; a page's `<article>` or `<main>` is read without the menus around it; a link that gave fewer than 1,200 words gets a note with the count.

## Open work
- Weekly Readiness: **not yet opened signed in on production by Claude** (no browser session on 2026-12-04); run once signed in and check the Instantly reads against the live API (endpoints above). Add the two readiness jobs to the War Room's Machinery list. Stage 2 (weekly push with a manual Push button, per-client switch) and the formatting fix (from the captured Instantly HTML) wait.
- Weekly Readiness, from the review (open): verify checks the queue as of Friday's push, not per sending day; the Saturday verify usually needs more than one run (a self-continuing run is a follow-up); the server paths (`readiness-server.ts`, the routes, the presend walk's database side) have no tests, only their pure rules. The lock's check-then-start isn't atomic: two clicks in the same second can both start.
- Weekly Readiness, known limits: a run started on a weekday for next week doesn't count the contacts Thursday's and Friday's pushes will take (Waiting is overstated; the Saturday run has none); a new investor added in the week gets no follow-up inside the same week (true while follow-up 1 waits ≥5 days); a button run and the nightly presend at the same minute could check the same contact twice (the Swap itself is guarded, as with Check Next Batch).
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
