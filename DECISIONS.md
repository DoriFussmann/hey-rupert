# DECISIONS

Append-only log. Newest at the bottom. Format: date · decision · why · alternatives rejected. Declined ideas are logged here too so they aren't re-pitched.

## 2026-11-27 · Adopted the CEO ↔ Claude (CTO/PM) operating framework
- **Why:** run work through Claude as tech lead with sub-agents; CEO sets goals, Claude owns execution and quality.
- **Key terms (CEO decisions):** Claude merges to main on green checks; silence on a plan = go; additive DB migrations may be applied straight to production (no paid Supabase branches); model choice per agent is Claude's call.
- **Rejected:** Claude Code as the working environment (CEO preference: Claude app chat).

## 2026-12-02 · Bounces: "Swapped", the Web & Hunter Check, client transparency (#224)
- **Decided (CEO):**
  - "Swapped" is the term.
  - Clients see "another partner at <fund>", never names. Focus is funds, not people.
  - Bounces are shown calmly, without red.
  - A Day Summary with period presets.
  - The Ping Li data fix (Argentl and Dex World now use pli@accel.com; Ping Li replaces Miles Clements as Argentl's Swap at Accel).
- **Decided (Claude):**
  - Hunter valid + firm format differs is no longer a pass (2 of 4 bounced vs 0 of 55).
  - A Swap takes the bounced contact's position.
  - A same-day Swap pushes only Swaps (Instantly skip_if_in_campaign); each bounce is claimed first; the webhook hands recovery to its own request (Hunter can outlast the 90s webhook).
  - Corrections apply to every client.
  - Greta Anderson (Dayroom Labs, Balderton) is moved to position 0, the same as a new Swap.
- **Pending CEO:** same-day Swap over the daily cap (count delivered emails only). Built behind `SAME_DAY_SWAP_OVER_CAP`, off.
- **Rejected:**
  - Pushing the whole queue mid-day: it could exceed the cap and double-push.
  - Changing `skip_if_in_campaign` globally: it was left as is for the existing pushes.

## 2026-12-02 · Same-day Swap over the cap: on
- **CEO decision:** reach the declared daily quota whenever we can, so a bounce doesn't count toward the day's cap. Built as `SAME_DAY_SWAP_OVER_CAP = true`. Portal wording changed to "delivered emails".
- **Legal templates:** wording is drafted for the CEO to publish as new versions (contract text isn't published by Claude).

## 2026-12-03 · War Room (#237)
- **Decided (CEO):**
  - A status grid on top (a row per client, icons per check, Today and Next 7 Days), details on click, then Needs Attention and Week Ahead. Client cards were dropped.
  - Bounce: 3% is a watch, 5% a problem, counted from 30 sent.
  - Warm-up off on a client's inbox is fine: not an alert.
  - "Launching Next" is clients who reached the Go Live step, not everyone in Setup.
  - Read whatever Instantly's API offers for health.
- **Decided (Claude):**
  - Read-only, computed on each page load, no schema change. A snapshot table waits until the client count needs it.
  - Delivered and Bounce are the same number turned round, so Delivered is since launch and Bounce the last 7 days.
  - An Instantly status that can't be read is a watch, never "all good".
  - The week estimate is the War Room's own (`weekAhead`), not `upcomingDays`.

## 2026-12-03 · Newsletter tool (#239 and following)
- **Decided (CEO):**
  - A weekly email every Friday morning with an article, which also lives on the site.
  - One tool in Rupert Admin: paste a link, text or PDF plus an Audience (default "Founders Looking to Raise Capital") → suggested angles → finish and send from there.
  - "Scan for Potential Topics" over an editable list of sites and RSS feeds. LinkedIn profiles are out (no API, scraping breaks their terms); a post's link or text can be pasted instead.
  - An Idea Bank to log ideas with sources for later.
  - A voice input with a default, taken from the AEO Playbook.
  - A standard ending on every issue, with share, "forwarded this? subscribe" and feedback.
  - Repurposing into LinkedIn drafts (personal profile and the Business Page).
  - "The Short Answer" in the AEO block of each article.
  - Contacts tagged (client, onboarding, prospect, subscriber); a subscribe option on the site.
  - A reminder email to the CEO on Wednesday is enough.
  - The first issue explains itself to existing contacts; unsubscribe on every email.
- **Declined (CEO):** subject-line A/B testing; a different intro per segment; an auto-prepared draft on Thursday; a separate sending subdomain for now (revisit when strangers subscribe and the list reaches the hundreds).
- **Decided (Claude):**
  - The tool lives in the portal, not TNV: the contacts, Resend, click tracking and heyrupert.com endpoints are there.
  - Issues are Articles in a Newsletter series, not a separate site section, plus a `/newsletter` page.
  - Feedback in v1 is reply-by-email and a one-click useful / not useful; public comments on the site wait.
  - LinkedIn output is drafts to paste; posting to the Page through LinkedIn's API waits.
  - The suggested source list is applied in code and saved on request, not seeded in SQL, so deleting a source sticks.

## 2026-12-03 · Newsletter Write step (#242)
- **Decided (Claude):**
  - The three newsletter prompts are managed prompts like every other AI call (the repo's tests require it), so the CEO can edit them under Agents. The house rules are added by the code and cannot be edited away.
  - Web addresses are read by the portal's own reader with no new dependency; keywords are suggested by the AI for now (no Semrush key in the portal).
  - PDFs are read by Claude as documents, with no storage bucket: only the text is kept.
  - Merged without a signed-in browser check or a live AI run: both need a portal login Claude does not have, and the pages are admin-only and additive.
- **Rejected:** restricting the reader to ports 80 and 443 (low risk for an admin-only tool; noted in STATUS).

## 2026-12-03 · Client Live Campaign page: one page with a toggle
- **Decided (CEO):** remove "0 of 3 complete"; a toggle beside the title (Campaign Analytics, Investor Inbox, Engagement Tracker) with the chosen view under the Live banner, then Day Summary and Next 5 Sending Days; Day Summary is today only (no period toggle); a much shorter Web & Hunter Check text; numbers in Inter on this page.
- **Decided (Claude):**
  - The three old pages redirect to the new one rather than staying as duplicates, so old links and emails still work.
  - Campaign Analytics is the default view.
  - Inter for numbers is scoped to the client Live Campaign page with a wrapper; admin pages keep the Design Guide's mono face. The Design Guide still says mono for pipeline data.
  - The Web & Hunter Check line no longer splits "confirmed on the web / with Hunter"; that detail stays in admin.

## 2026-12-03 · Newsletter: first person, and fixes from the first live draft (#244, #246, #248)
- **Decided (CEO):** newsletter articles are written in the first person (Dori), although the site's other articles speak of Rupert in the third person. A "Download .md" on each issue.
- **Decided (Claude):**
  - A site that refuses the portal's reader gets one try through Claude's web fetch; if that fails, the text is pasted. It did not get through Medium.
  - Rules from the first live draft go in the code's fixed part of the request, not the editable prompts: today's date and no "this week" about an older source; a target keyword no existing site article already has; LinkedIn posts in short paragraphs.

## 2026-12-03 · Newsletter: Letters, sending, and TNV as the publisher
- **Decided (CEO):**
  - Letters are public: a Letters section on the website next to Articles, and Subscribe on the home page. Only the tool lives in the portal.
  - The subscribe, confirm, unsubscribe and feedback links work without a login.
  - TNV stays the publication source: an issue is pushed to TNV, which publishes it like an article. The email is sent from the admin's newsletter controls.
  - Recipients are picked from a checklist before each send. Existing clients and prospects are on the list as subscribed without a confirmation step.
- **Decided (Claude):**
  - Letters are articles with `category: Letters`, at `/articles/<slug>/`, listed on `/letters/` and left out of the Articles and topic lists. A separate `/letters/<slug>/` address would mean changing about ten hard-coded paths in TNV's publishing code.
  - The portal gets no GitHub token and no image key: TNV has both.
  - Every public link shows a button and acts on the POST, never on the GET, confirm included.
  - Subscribe is capped and origin-checked; addresses are matched exactly.
  - The From Name setting is the sender's display name; a postal address is required before the first send.
- **Rejected:** publishing from the portal straight to the site's repo; a shared password between the portal and TNV (a one-time link is proposed instead, pending the CEO's yes).

## 2026-12-03 · Weekly Readiness, staged (Stage 1: checks only)
- **Decided (CEO):**
  - Move to a weekly push, with the daily run kept as a check. Staged: Stage 1 is checks only (the Weekly Readiness page, a Saturday run, a Monday pre-flight, a summary email to the admin); how and when leads are pushed doesn't change.
  - Stage 2: the weekly push, with a manual Push button and a per-client switch. Manual push for a few weeks, then automatic.
  - The formatting fix (Instantly's hand-corrected HTML vs Rupert's plain text) waits for the Instantly HTML the copy step captures.
  - No cap on Hunter use for the weekly verify.
- **Decided (Claude):**
  - The verify step reuses the nightly check unchanged, through one optional parameter on `checkCampaign` (absent = the nightly behaviour) and a new `checkPresendAhead`. It keeps the nightly run's address corrections and pending-bounce handling rather than adding a second path.
  - The War Room's loader and cells are reused as they are (inbox, bounce, running, copy confirmed), loaded once per run; no change to war-room*.ts.
  - The campaign daily-limit check compares with the week's first sending day's cap, not the week's highest: the evening push sets the limit for each next day, so a mid-week ramp step would otherwise always read as a fault.
  - A fourth overall state, "Not checked", for a client whose steps haven't all run, so a half-run week never reads as Ready.
  - Button runs start in their own request (the kickPresend pattern) and the page polls; no server action waits minutes.
  - In the admin nav under Activity next to War Room (the nav test's count went from 4 to 5 with it), and linked from the War Room header.

## 2026-12-03 · Weekly Readiness: fixes from the review
- **Decided (Claude):**
  - Shortfall and verify count only the contacts `dripQueue` can give the week, so a short week is never Ready.
  - One run at a time: a 15-minute lock on unfinished `readiness`/`readiness-run` rows in `cron_runs`, for the buttons, button runs and the Saturday cron (which emails the admin when it is refused). Each step's save replaces only that step in a freshly read row.
  - The nightly check re-checks held passes cheaply (bounced since, or removed by Rupert) and Swaps them like a fresh fail; `pushBatch` is unchanged and no new web or Hunter calls are made.
  - Verify is bounded per client by min(230 s, time left − 200 s), so the Saturday email always goes.
  - The client's Day Summary dates a pass by its first email's day once pushed.
  - Copy compare also compares link targets; nothing compared is n/a, not ok.
  - "Re-do all steps" was removed: re-verifying a pass would need clearing its verdict and bypassing the 180-day check reuse, which changes the check functions. Run check re-runs everything that can be re-run.
- **Rejected:** a separate verify implementation (would drift from the nightly verdicts); writing anything to Instantly in Stage 1.

## 2026-12-04 · Weekly Readiness Stage 1 merged (#253)
- **Decided (CEO):** merge with the two changes to live code the review asked for: the nightly check re-checks held passes (bounced since, or removed) before they are pushed; the client's Day Summary dates a check by the day its email goes out.
- **Decided (Claude):** held passes that now fail go first and are exempt from the run's time budget; a verify finished earlier in the week stands when a later run is out of time. Merged without a signed-in browser check (no browser session); the table was added first.

## 2026-12-04 · Weekly Readiness scheduled runs cancelled
- **Decided (CEO):** cancel the automation. Both scheduled jobs (Saturday run, Monday pre-flight) removed from `vercel.json` before either ever fired. The page and its buttons stay.
- **Why both (Claude):** the pre-flight compares against Saturday's stored state; without it every watch would be emailed as a change.

## 2026-12-05 · Weekly Readiness becomes a guided flow (Part A)
- **Decided (CEO):** replace the all-at-once page with a guided flow walked by hand: every step runs only when clicked and the next opens after Confirm; one Confirm per step for all clients; a red result on any client blocks that step's Confirm until fixed and re-done; split-screen layout (steps on the left third, the selected step's result on the right); manual only (no scheduled runs; the only email is the summary, sent on Confirm to the admin address). Part B, the push to Instantly (steps 17 and 18), is pending: listed and locked.
- **Decided (Claude):**
  - Per-client "Hold this client out of this week" is kept as the escape hatch, so one broken client can't block the others; bringing a client back un-confirms every step after Clients in scope, since none of them covered it.
  - The check is split into three stages by new code that reuses the nightly pieces (web search, Hunter, lookup, verdict save, `replace`), not by an option on `checkCampaign`/`settle`: the nightly functions stay byte-for-byte as on main (71ff102) and a test pins them. Fails are held in `readiness_leads` until the Swap stage saves them, so a fail is never left un-Swapped.
  - Every lead enters the web stage so a reused pass is saved on the contact (the nightly push reads `send_check`); a lead already verified gets no search.
  - Inbox health: a watch under 70 or under 90% landing, never a problem; no score (warm-up off) is n/a.
  - Removed the all-at-once grid, its Run check, the Saturday and pre-flight emails and the pre-flight route. `checkPresendAhead` stays (unused) so the nightly function isn't edited here.

## 2026-12-05 · Weekly Readiness guided flow: fixes from the review
- **Decided (Claude):**
  - The Swap stage re-reads the contact before failing it, so a later nightly pass or push is never overwritten; a fail is never written on a pushed contact.
  - Nightly lock: the lead steps (7 to 11) and chunks refuse from 00:30 to 01:30 UTC and while a `presend` run is unfinished. Of the two options for a chunk running into the nightly run, refusing to start after 00:30 UTC was taken (simpler than shortening budgets): a chunk lasts at most 800 s, so it ends by 00:44. The steps use the same window (15 minutes earlier than the review asked) so there is one rule.
  - Step 19 sends once per week, claimed on `readiness_weeks.summary_sent_at` before sending; a re-do that un-confirms 19 allows a new send marked "Updated".
  - `readiness_weeks` writes are versioned (optimistic concurrency), and each non-stage step holds a 5-minute run claim.
  - A stalled stage (a chunk that changed no lead) stops auto-continuing and says so, instead of starting chunks for ever.
- **Left for later (STATUS open work):** applying pending corrections and bounce recovery first; removing `checkPresendAhead`; the pin's callees; tests for the server paths.

## 2026-12-05 · Weekly Readiness Part B: the weekly push
- **Decided (CEO):** build and merge the weekly push: step 17 pushes the week's verified leads to Instantly, step 18 checks they landed; the nightly job stands down per pushed client-week (no new leads, still housekeeping); the planned day is a plan, Instantly decides the real day.
- **Decided (Claude):**
  - The push reuses `pushBatchDetailed` through a new optional `explicit` list (ids, limit, planned days); without it the push is unchanged.
  - `readiness_pushes` records each client's push for the week (and is its claim).
  - One helper, `firstDayOf`, for every first-day rule; with no planned day it returns `firstEmailDay(pushed_at)`.
  - A second contact not due yet at push time isn't pushed early: the wave-2 delay is kept, a spare goes instead.
  - The page asks before every push, shows the step's panel at the top of the left column (sticky), and moves to the next step after Confirm.

## 2026-12-05 · Weekly push: fixes from the review
- **Decided (Claude, after review):** the weekly push carries the week, and the nightly job is NOT stood down: it fills only gaps. A stand-down would strand, for the whole week, a copy group that failed at step 17, step-10 Swaps, second contacts released mid-week and leads that fail a later re-check. Because the pacing rules read planned days, a pushed week's days are already full for the nightly run. `checkPresend` and `runDueWaves` are back to main.
- **Decided (Claude):** the weekly push goes in chunks of 50 with skip-if-in-campaign, recorded per chunk, so a retry never adds anyone twice; leads are re-checked (bounced since, removed) just before the push; step-10 Swap replacements go with the week; `firstDayOf` takes the later of the planned day and the push day, and an unpushed contact is never counted.
- **Not done:** pre-reading Instantly's leads at push time to mark ones already there (skip-if-in-campaign already prevents the double).
- **Open:** forecast drift between the planned day and the day Instantly really sends.

## 2026-12-05 · Newsletter: a guided flow built on the CEO's view
- **Decided (CEO):** inputs on the left third, results on the right two thirds, a Continue per step. Sources are studied into checkable points in two layers (from the sources; relevant to the audience). The checked points and his own view ("what I want to say") drive the letter. The tool looks for an angle from Rupert's own database only when relevant, and Rupert is allowed to publish statistics from the whole database, provider data included. Content first: the push to TNV and the site's article-field rules come last.
- **Decided (Claude):** the AI chooses what to count and the code counts, so no figure can be invented; database output is counts only, never below 5 and never derivable below 5; "Suggest Angles" stays as an optional helper in step 2, not a step; audience points start ticked.
- **Rejected:** masking small cells as "<5" (the review showed they could be recovered from row totals; small values are folded into "Other" instead).

## 2026-12-05 (evening) · Weekly Readiness: the CEO's walk-through of steps 1 to 5
- **Decided (CEO):** steps that only read or compute have no Run: they compute when opened and offer only Confirm (plus a quiet Refresh); only steps that spend money or write keep a named start (8 Start web check, 9 Start Hunter check, 10 Start Swaps, 17 Push to Instantly; 19 Send summary). Step 1 shows the week's dates with arrows over this week, next week and the week after. Step 2 is one clients-by-days table with the Hold toggle in the row. Step 3 is a clients-by-days table of checkboxes with the pace, a warm-up icon and totals; the choices must really apply. Step 5 shows the math New-lead slots − Already loaded = To add, one row per client plus totals; step 6 shows To add vs Approved and waiting → Short by. These terms replace Required, unsent, Rupert pushed, leftovers. Step 5 renamed "Already loaded", step 6 "Leads to add". Right-aligned headers over numbers; no sentence above a table that says what the table shows. A Start over link on step 1.
- **Decided (Claude):**
  - "Already loaded" is Rupert's record (pushed, first email not gone yet): always readable, counted per contact the way the plan counts its slots, and already what steps 6 and 17 subtract. Instantly's own count is in the detail.
  - Step 5's match is by address across all of a client's campaigns (retired ones too): Rupert never removes a lead from Instantly (there is no delete call), so every address it pushed should be there, plus the old address a bounce's correction leaves. What remains (leads Instantly skipped as duplicates or blocked, leads added or removed by hand) is listed address by address. Amber only.
  - Day choices (D2) extend the one holiday rule (`offDayFor`) used by the holiday guard, the evening push, the same-day Swap and the client's Next 5 Sending Days; the pinned nightly check is unchanged (its target day is listed as a gap). No Instantly schedule change is needed: holidays already work by pause and resume. A day before the start can't be turned on (Instantly's start date).
  - The summary email's line now reads "To add … · verified … · swapped …" (the one pre-existing test line changed for it).

## 2026-12-05 (late) · Day choices made safe for live clients (review)
- **Decided (Claude):** the live jobs' read is authoritative: a stored day choice counts only while its week has step 3 confirmed and its client isn't held; deletes stay as clean-up (retried, reported). A day is fixed once its leads are loaded (on or before the day the next evening push loads: from 5 pm ET the day before; Monday all weekend) and keeps what was in force. Once any client's week is pushed, the days are fixed (no re-do of steps 1 to 3, no choice changes, no bringing a client back). Holding a client clears its choices.
- **Then (second review):** re-opening the week's days or holding a client is refused while a confirmed choice sits on a day already set (`fixedDayBlock`), so a day can't flip after its push decision; at Confirm a too-late choice keeps its default and is named; the pushed and day checks fail closed.

## 2026-12-05 · Newsletter: Publish through Night Ventures, the site's article rules, review fixes (branch `newsletter-push`)
- **Decided (CEO):**
  - A fifth public path, `/api/newsletter/export`: a ten-minute single-use link Night Ventures reads a finished letter from (yes given 2026-12-05).
  - Nothing goes to real people without two separate confirmations: the review of who gets it, then the final yes.
- **Decided (Claude):**
  - Five steps: 1 Sources, 2 Your View, 3 Draft, 4 Publish, 5 Send. The live check and the address editing moved to Publish; Send shows the address read-only and checks it on open. Step 4 counts as done once pushed; "live" is not stored, so Continue waits for the check and the server still refuses to send until the page is there.
  - The site's article rules live in one pure function (`siteRuleProblems`) used by the editor checklist, the push, the parser and the tests. They are added in the code's fixed part of the draft request and the tool schema, which state that they supersede the managed prompt's 70-character title and 3 to 5 tags; the managed prompt text and its SQL seed are unchanged.
  - The parser repairs only what is safe (description cut at a word, extra tags dropped, Where Things Stand cut at a sentence) and never pads or rewrites a title: what it cannot repair becomes a note. Saving is not blocked by the site rules; pushing is.
  - Where Things Stand must say "As of <Month Year>", so it reads correctly months later.
  - One extra column beyond the planned schema, `newsletter_issues.pushed_basis`: a fingerprint of the article as pushed, for "Edited since the last push" and so the export serves only the version pushed (an edited letter answers 404 without using the token up).
  - The export reads the row by hash first (so a refusal never uses the token up), then uses it with ONE conditional update and serves only if that changed a row. Every refusal, a foreign `Origin` included, is the same 404, checked before the token for the origin and before any database call for the token's shape.
  - The push checks that the article the page shows is the one saved (its fingerprint), so what was previewed is what is pushed.
  - `window.open(..., "noopener")` returns null even when the tab opens, so a blocked popup cannot be detected: the fallback link is always shown after a push.
  - Review fixes: the final send and schedule dialogs are "cautious" (Cancel focused first; Enter, Space and clicks on confirm ignored for 800 ms; Enter is yes only on the confirm button), with a re-entry guard and the recipients locked during review; other confirm dialogs are unchanged. The live check is strict (the page's `<title>` or `<h1>` must equal the letter's title, at the same path) and tells "not published" (404, other title, redirect elsewhere) from "could not check" (timeout, DNS, 403, 429, 5xx). A new slug clears a saved address that equals the one derived from the old slug; anything else counts as set by hand. Draft previews are capped and refuse pathological nesting before the markdown renderer, inside an error boundary. Key Takeaways are cleaned of links before they are cut.
- **Rejected:** trimming an over-long title to fit (a cut headline reads badly; it is noted instead); blocking saves on the site rules (he could not save half-finished edits); serving whatever the article is at read time (TNV could get a version that never passed the push's checks); a data rewrite moving old step-4 issues to step 5 (nothing has been sent yet).

## 2026-12-05 · Newsletter push: matching Night Ventures' importer, review fixes
- **Decided (Claude):**
  - The Site Rules mirror TNV's importer (`letterImport.js` at TNV 868d90b) exactly: whatever `parseLetterPayload` refuses would use the single-use link up, so the portal refuses it before the push. TNV's limits are copied into a contract test with the file they came from. The portal's storage caps are all within TNV's limits except link addresses, which the Site Rules cap at 2,000.
  - What the parser can repair safely it repairs, with a note: tags and keywords rewritten as plain words (or left out), line breaks in single-line fields joined, links to site articles written as `https://www.heyrupert.com/articles/<slug>/`. Everything else is a problem the admin fixes.
  - TNV's publish checks become Site Rules too (an H1, YAML-unsafe values, heyrupert.com links that are relative or not to a known article, whitespace-collapsed lengths), so a pushed letter can be published. The article list is checked where it is loaded (the push and the draft step); the editor in the browser checks the form only and says so. If the feed cannot be read at push time, the push goes ahead on the form check (TNV's publish check still catches an unknown article).
  - TNV's advice (2 to 4 FAQs, a 40 to 100 word Short Answer) is a warning, never a block; the draft asks for 3 to 4 FAQs.
  - The export requires `Origin` to equal TNV's origin exactly: TNV reads it with a browser fetch, which always sends `Origin` on a cross-origin request. A missing, empty or `null` Origin is refused without using the token up. HEAD gets 405 (Next would otherwise run GET for it); only GET can use a token up.
  - The live check's title comparison decodes entities and evens out apostrophes, dashes and quotes on both sides.
  - Smaller fixes: the cautious dialog's 800 ms uses `performance.now()` and ignores auto-repeated Enter; each push deletes export rows over a day old; a scheduled or sent issue always opens step 5; a title changed by house style is noted with its new length.
- **Note:** this machine's copy of TNV's `origin/main` predates the importer's merge and nothing external may be fetched, so the rules were read from TNV's `letter-import` branch head (868d90b). Check it against TNV's main once.

## 2026-12-06 · Email verification: one step on the lead table
- **Decided (CEO):** steps 8, 9 and 10 become one step, "Email verification", on the same table as the lead list: Verify all goes name by name, client by client; each client collapses to a one-line panel when done. The step card's button sits on the right of its title row.
- **Decided (Claude):** an orchestration and display change only: the web, Hunter and Swap stages and their writes are unchanged (`runCheckStage`). Batches of four; within a client, Hunter and Swaps for the batch already web-checked go before the next names. Internal ids stay (8 = Email verification; 9 and 10 retired and confirmed with 8) so stored weeks keep their meaning; shown numbers are contiguous. A Swap's replacement is checked inside the Swap as before, so it appears with its result rather than stage by stage.

## 2026-12-06 · Starting pace: the first 10 sending days at 15
- **Decided (CEO):** every client's first 10 sending days are 15 a day, then 30. Holidays and weekends don't count toward the ten. It is not Instantly's warm-up, and it is never called "Warm-up": it is "Starting pace". Step 4 is renamed "Emails this week" (Emails this week − Follow-ups = New-lead slots); the lead tables show two leads per row on wide screens.
- **Decided (Claude):**
  - One pure rule in `live.ts` (`paceStartOf`, `sendingDayNumber`, `paceWeek`, `paceWeekOf`); `ramp` entries are blocks of 5 sending days, so `capForWeek` and every call site keep their shape. The pinned `checkCampaign` changed by one line, on purpose, with its pin.
  - Without `send_start_day`, the first sending day is Activate's rule applied to `live_at`, so no backfill is needed.
  - Analytics reporting weeks stay calendar weeks from launch (changing them would move past charts); the client's plan weeks are 5 sending days.
  - Step 3's day choices are not counted toward the ten (not every cap site can read them consistently; open work).
  - Internal names stay (`warmup` on the stored step-3 cell, `capacityOf`, the matching tool's `warmup` fields); only what people read changed. Instantly's warm-up (toggle, inbox health score) and the legal templates are untouched.
- **Rejected:** counting calendar weeks from launch (the old rule; it gave a Friday launch one sending day of its first "week"); naming it after the warm-up.

## 2026-12-06 · Lead prep: spares on top, Replacements, funds not reached
- **Decided (CEO):** the week's target is To add + spares, all verified ("spares are on top of the required and verified"); a lead that ends not verified is replaced by the next investor in the pipeline, checked the same way; the funds a week won't reach are shown in the lead-prep summary (no notifications yet). Step 7 shows the list per client in panels. Counts must say "swapped" apart from "verified".
- **Decided (Claude):**
  - Replacements gets a new internal id (20), placed after Email verification by the step list's order; display numbers stay contiguous (1–18). Every step comparison uses `stepOrder`. Retired ids 9 and 10 are never reused.
  - A stored week with Email verification confirmed and Replacements never run: Replacements is current and what was run or confirmed after it is taken back on read (`asFlow`), with a note; it was worked out without the replacements.
  - Counting is per listed place, following its replacements (`leadPrep`): verified as listed, swapped, replaced, to replace, not replaced. Replacement candidates come from the same queue the list came from, in order, skipping the list, Instantly, Swaps of listed leads and repeated addresses. Only as many as the target still needs (a place still being checked holds its spot).
  - Stored on `readiness_leads`: `kind` and `replaces_message_id` (new, additive). The "not reached" reason is the failed lead's existing `reason`; the list is derived, not stored. Pipeline exhaustion is kept on the week.
  - Errored leads are retried, not replaced. Step 17's selection is unchanged: replacements are on the week's list, so they are included like Swaps.
- **Rejected:** reusing id 9 or 10 (stored weeks have them confirmed with 8); letting spares absorb failures (the CEO's rule); replacing errored leads (they may pass on retry).

## 2026-12-06 · Copy step: both sides, the difference named, panels
- **Decided (CEO):** the Copy step's clients in collapsed panels whose title says the issue; inside, what differs side by side with the kind of issue named.
- **Decided (Claude):** both sides stored per email (Rupert's expected HTML and text, Instantly's first active variant; all variants compared). The footer pieces come from `expectedGroupSequences` (the opt-out line and postal address it appends), not hard-coded. "Formatting differs" is information (same words, links and variables; different lines, lists or emphasis) and keeps the step ok. Read-only toward Instantly; nothing is fixed from here.
- **Reading of production's "Words differ":** Rupert's email 1 ends with the opt-out line and then the client's postal address (`groupSequenceSteps`); Instantly's stored email 1 ends at the opt-out line, so the address is the likely difference (to confirm on the first re-read).

## 2026-12-06 · The week is filled on push day; no topping up during the week
- **Decided (CEO):** "The point of the weekly is there should be no daily maintenance." If the week is short on Sunday, it is fixed on Sunday.
- **What changed:** the lead list, the plan's "available" count and the replacements now read the queue as it stands today, the same queue the push reads (they used to look ahead to Friday's push). A fund's second contact still inside its delay is not listed; the next fund is taken, and the second contact comes up in a later week.
- **Why:** Dex World showed Final List green with 38 ready and then pushed 22 of 29, because 16 listed leads were second contacts not yet released.

## 2026-12-06 · Instantly's skip flag is never used; pushes guard against a double add themselves
- **Found:** `skip_if_in_campaign` on `/leads/add` skips an address that is in ANY campaign of the workspace, not only the target campaign. In the first weekly pushes 19 of 54 leads (Argentl 8, Dex World 11), every one an investor already in another client's campaign, were left out while Rupert recorded them as pushed. With the CEO's yes, those 19 rows had `pushed_at` and `planned_send_day` cleared, and the re-push landed all of them.
- **Decided (Claude; the Swap part with the CEO's go):** no caller sends the flag any more. The weekly push and the same-day Swap push read the target campaign's own leads first: an address already in that campaign is recorded, not sent again; a lead Instantly does not create is reported and not recorded as pushed. The nightly push is unchanged (it never used the flag).
- **Checked:** no Swap-in had been dropped by the flag before this (every pushed Swap-in has an Instantly id).
- **Open:** five addresses are in Rupert's record but not in the client's Instantly campaigns (Dayroom Labs: itay@10d.vc, ma@a16z.com, rotem@10d.vc, zwaheed@balderton.com; Dex World: cbiggio@accel.com). All were created in Instantly when pushed. Cause not established. Two more "mismatches" are address corrections seen as different addresses by the comparison (bvp.com, accel.com).

## 2026-12-07 · The admin client page becomes nine steps, inputs left and outputs right
- **Decided (CEO):** the admin view of a client, from the Statement of Work to Go Live, looks like a Newsletter issue: the steps in one row across the full width, with a small icon for whose move it is instead of words; inputs, buttons and comments on the left quarter; outputs on the right three quarters. Where a button that opens a dialog can replace text shown by default, use the button. No change to logic. The prospect page stays as it is. Matching and other outside pages stay where they are.
- **Decided (Claude):** nine steps (SOW, Service Order, NDA, Intake, Narrative, Investor List, Email Copy, Campaign, Go Live): Materials sit in Intake, the Company Brief room is the Narrative step, Core Contacts sits in Campaign. Steps are not gated: any step with something to show can be opened, because more than one can be open at once. Every step stays mounted while another is open. Progress Overview, Completed Steps, Other Steps and the Next Action banner (except for test pilots) are removed: the row says the same.
- **Alternatives rejected:** a native `<dialog>` for the dialogs (the "Are you sure?" dialog is appended to the page and would sit under it); loading one step per page load (unsaved fields would be lost when switching); moving every part's buttons of the Company Brief room to the left column (that needs state lifted out of each part, a logic change).
- **Ideas declined (CEO, 2026-12-07):** days waiting on the Clients list; splitting the Company Brief file by part.

## 2026-12-07 · Replying to a change request can hand the narrative over in the same click
- **Why:** on Lucyd, the client asked for one change to point 1. Rupert could not see the comment while editing the points, and replying and handing the step back were in two places.
- **Decided (CEO):** three buttons on the feedback card: Respond (stays Rupert's turn), Respond & Client's Turn, Respond & Apply. One email carries the replies and what happened to the narrative, not two.
- **Decided (Claude):** Narrative step only for now: the Investor List and Email Copy editors hold unsaved work that a push from the feedback card would not include. The push comes before the replies, so a failed push sends nothing. Apply is refused when a reply says "Need your input" (a confirmed narrative has nowhere for the client to answer). The line in the email does not claim a change was made ("Version N of the Outreach Narrative is now in your portal…"), since a reply can also be "Not changing". The left column of every step stays in view while the right scrolls.
- **Known:** if the email fails after the push, the version is in the portal and the card says the client was not told; two tabs clicking in the same second could each push a version.

## 2026-12-07 · Reply gate: Rupert screens every investor reply, then the client takes over
- **Decided (CEO):** every reply goes to the client's portal, in one of two places: the Investor Inbox (the ones Rupert approves, with his recommendation, what was sent, and a brief on the fund and the person) or a lower list of all the others (auto-replies, "remove me", "left the fund"). Auto-replies skip the gate and don't count as replies. The client is emailed once a day, only after that day's replies have all passed the gate; nothing is emailed for a reply Rupert hasn't passed. Rupert's engagement ends at the reply: the client answers from their own inbox. Client emails are approved but stay off until the flow is agreed. A real reply stops every other contact at the fund. Contact details may be shown in the portal for people who replied. The 238 non-investor rows (Dec 5 alert loop, two reactions) are deleted.
- **Decided (Claude):** three PRs (admin, portal, emails), with the fund-level stop as its own PR because it touches sending. The existing `visibility` column carries the gate (`released` = Investor Inbox, new `other` = Other Replies, `withheld` kept for mail no investor wrote) instead of a second column. The brief is drafted on arrival in its own request, so the gate is review and edit; only interested / question / not now / pass get one. The lower list is named "Other Replies", not "Irrelevant", because the client reads it. The delete was backed up to `admin_backups` first.
- **Alternatives rejected:** drafting the brief when Rupert clicks pass (slower gate; the client already has the investor's email in their own inbox); emailing the client per reply (they would arrive before Rupert's recommendation); keeping the 238 rows and only excluding them from counts.
- **Ideas accepted, not done:** log admin emails like client emails, if easy (CEO, 2026-12-07).

## 2026-12-07 · Fund-level stop: a fund that replied gets no more contacts
- **Decided (CEO):** a real reply (interested, question, not now, pass, opt-out) stops every other contact at that fund; auto-replies and "wrong person / left" do not.
- **Decided (Claude):** stop first, release later: the fund is stopped the moment a real reply is saved, before it has a label, and released if the label turns out to be wrong person / left, out of office or bounce. The stop is a column on the contacts (`fund_stopped_at`) read by `dripQueue`, the one place every push goes through, so no caller changed. Nothing is removed from Instantly: contacts already there are covered by the campaign's `stop_for_company`, which was already on.
- **Alternatives rejected:** deleting the fund's leads from Instantly through the API (untested calls on live sending, and the campaign setting already covers it); deciding only after the label (a failed label would leave the fund open).

## 2026-12-07 · A narrative older than its selling points cannot be sent
- **Why:** on Lucyd, the change to point 1 was made and confirmed in the selling points, but the narrative the client sees kept the old wording; two versions went out unchanged with replies saying it was done.
- **Decided (Claude):** block every push of the narrative while the points were confirmed after it was finalized, and say what to do (Unlock to Edit, Refresh From Selling Points, Finalize). By time, not by comparing text, so a narrative Rupert edits by hand and finalizes afterwards stays sendable. Not chosen: re-confirming the points unlocking the narrative on its own (a change to another action's behaviour, and it would silently drop hand edits on refresh).

## 2026-12-07 · Reply gate, part 3: the client's email follows the gate
- **Decided (CEO):** the client is emailed about replies only after Rupert's gate: once a day, after all of that day's replies have passed it. Rupert needs a place to see and control these emails. Client emails approved, to be switched on once the flow is agreed.
- **Decided (Claude):** the email is a Forms → Emails template, switched off by default, so its wording is editable like every other client email and the template's switch is the on/off. Sent at 5pm Eastern from a daily cron (22:00 UTC; 6pm in summer, as the Day done email), held while a reply waits, and sent on the pass of the last one after 5pm. Pass and Notify Now for hot replies. Rupert's afternoon reminder is on from the start (admin email). A per-reply `client_notified_at`, claimed before sending, instead of a per-day log, so nothing is told twice and nothing is lost when a send fails.
- **Alternatives rejected:** one email per reply (arrives before Rupert's recommendation, and too many); a separate on/off setting on the Replies page (a second switch to keep in step with Forms → Emails).

## 2026-12-07 · War Room becomes management central: clearing, and Replies as a tab
- **Decided (CEO):** Needs Attention and "problems need you now" can be cleared; Replies lives in the War Room; the War Room is where the live campaigns are managed.
- **Decided (Claude):** clearing is an acknowledgement, not a fix: the checks are worked out on every load, so a cleared line is saved by key (client or job, check, state) and comes back when the check gets worse or recurs. The status grid keeps the real state, so a cleared fault is never invisible. Replies moved to `/admin/war-room/replies` with a redirect from the old address; email links unchanged.
- **Alternatives rejected:** clearing for a fixed time (a snooze returns lines that haven't changed); hiding cleared checks in the grid too (a paused campaign could look healthy); keeping Replies as its own menu item as well (two homes for one page).

## 2026-12-07 · War Room hub: Analytics, Weekly Readiness, Timeline, Waiting on You, compact look
- **Decided (CEO):** go on all three ideas (Analytics tab for all clients and per client; a "waiting on you" strip; Weekly Readiness and Timeline as tabs), and a tighter look: smaller type, slicker tables.
- **Decided (Claude):** the all-clients total works its rates out from the summed counts, not by averaging clients. One client's analytics reuses the existing Campaign Analytics view inside the tab. Old addresses redirect; email links unchanged. The look lives in one file of shared classes for the War Room only; the rest of the admin keeps its sizes.
- **Alternatives rejected:** changing the admin-wide type scale (touches every page, the client portal's included); moving the readiness components' files (many imports, no gain).

## 2026-12-08 · Client Live Campaign: cards, Investor Inbox, Engagement Tracker
- **Decided (CEO):** cards show a count with a rate (Delivered of sent; Opened and Replied of delivered, each footnoted); Booked a count only. Investor Inbox one line per reply (investor, fund, status) with the reply, recommendation and the rest beneath. Engagement Tracker without Queued, tables one under the other, and Replied must count the funds that answered.
- **Decided (Claude):** Replied was 0 because every answer was a pass, and a fund whose answers are all passes sat in a separate Passed column. Replied now holds every fund that answered, with a Their Answer column (Pass, Interested…); the Passed column is gone. Meeting Booked stays as its own table. Long words in replies now wrap, which is what widened the page.
- **Alternatives rejected:** keeping Passed as a fourth table (the CEO counts a pass as a reply); changing fundStage (tests and other callers rely on it; the board groups instead).

## 2026-12-08 · Daily Check in the War Room
- **Decided (CEO):** a daily quick check after the weekly: all good, or a fix now and a lesson for the next weekly; lessons carried into Weekly Readiness.
- **Decided (Claude):**
  - Its own tab right after Overview (the first thing looked at each morning).
  - "Planned today" is reconstructed from what is stored: the weekly push's `planned_send_day` for new leads (with no weekly plan in that week, what the evening push loaded), plus follow-ups from each first email (`followupDaysFor`, as the plan forecasts them); the cap from the pace rule. No new stored plan.
  - A lost Swap is read from the data (a passed Swap not pushed on its bounce's day); the push's own reason isn't stored, so the text says "the day was full or the window had closed".
  - Instantly's limit is the lowest across the client's running campaigns (the evening push sets each to the cap).
  - History in a new additive table `daily_checks`, saved on open and Refresh, only for a real sending day; the page works without it. `loadWarRoom` takes an optional map to hand back each client's loaded data, so the Daily Check doesn't load it twice.
- **Rejected:** a cron (the CEO asked for compute on open); saving a weekend's look at Monday as Monday's check.

## 2026-12-09: Speed passes (#310 and the pass after it)
- **Decision:** the portal loads Setup statuses by default and content only where a page shows it; pages verify the session token locally after the middleware has asked Supabase (CEO yes on the auth change, 2026-12-08); Matching's reads on open are parallel GETs, not server actions; the match snapshot skips the duplicate search; date formatters are kept.
- **Why:** audit on 2026-12-08: the database was healthy; pages were slow because every portal page loaded and sent megabytes of Setup content, each request asked Supabase Auth twice, Matching's loads queued behind each other, and date formatting inside loops took most of a second per page.
- **Alternatives rejected:** a signed header from the middleware to the page (custom auth crypto); one combined Matching load (rewrites six large components at once); a request-wide cache on `loadOutreachMessages` (code that writes and re-reads in one request would see old rows); stored daily campaign numbers (a new table; the computing turned out to be the formatter, not the counting).
- **Not done:** keeping the Fund Database snapshot between cold starts (needs a paid store or a file over the 2 MB cache limit).

## 2026-12-09: The middleware verifies sessions locally
- **Decision:** the middleware checks the session token's signature and expiry itself instead of asking Supabase on every request. CEO yes, 2026-12-09.
- **Why:** the call was 0.1–0.5 s of every page, prefetch and server action, admin and portal alike.
- **Accepted cost:** a session ended elsewhere stays valid until its token expires (an hour at most).
- **Alternatives rejected:** keeping the call only on admin routes (admin pages are the ones that felt slow).


## 2026-12-10 · The Soft Launch: the first 10 sending days end in a gate
- **Decided (CEO):**
  - "Soft Launch" replaces "Starting pace" everywhere in the product (admin and client UI, emails, hover text). Legal documents (Service Order, SOW, NDA and their tests) keep "the warm-up"; Instantly's inbox warm-up keeps its name.
  - After the 10 Soft Launch sending days the cap stays at 15 until the admin approves Go Live; then full pace (30) from the later of sending day 11 and the next sending day after the approval. No approval = 15 indefinitely; no deadline, nothing automatic. Approval can be undone until its day arrives.
  - Rupert gets a gate email on sending day 9 after that day's sending ("Soft Launch gate · <client> · Day 9 of 10 · <recommendation>": checks, results, a recommendation, a link) and a lighter check on day 5 ("Soft Launch check · … · All well / Needs a look"), no decisions asked.
  - Two independent approvals on a War Room tab: Approve Client Summary and Approve Go Live, each with undo, a note to the client, Preview Client Email.
  - The client's email `client:soft_launch_summary`, off by default: after day 10's sending if approved by then, else at approval; never without approval; once; two variants (Live at 30 from its date; continuing at 15 with the note). No open rates, no investor names.
  - Existing clients inside their first 10 days simply continue at 15 and wait for approval.
- **Decided (Claude):**
  - The approved day lives in `outreach_campaigns.settings.full_pace_from`, read by the one pace rule (`paceWeek`), rather than a new column: every pace caller already reads `settings` (the pinned nightly `checkPresend` select included, so no pinned function changed), a column that isn't there yet can't crash a select, and settings are frozen once live, so nothing else writes them. The record (who, when, the note, the email claims) is a new table, `soft_launch_reviews`; without it nothing can be approved.
  - "The next sending day after the approval" (after review, coordinator 2026-12-10): a day counts as already loaded only once its evening push has run (presend cron, 01:00 UTC; counted from 00:30 UTC so in doubt the later day), not from 5 pm ET. Friday 6 pm or the weekend before Sunday's push gives Monday. Undo until that push for the first full-pace day, never once leads were loaded at full pace since the approval (a week planned at 15 before it doesn't block), never once the client was told they are Live.
  - The emails hang off the Day done path (after that day's Day done email, webhook kick or 5pm cron), each claimed on its own column; no new cron.
  - The gate reuses the War Room's cells (inbox, running, copy, replies) and its bounce lines (counted since the first sending day), and the Daily Check's dot rule for sends against the 15-a-day commitment. Results are counted as Campaign Analytics counts them; the client's email counts only replies passed to their Investor Inbox.
  - The client's plan assumes Go Live from day 11 until day 10 is over (pre-launch plans and the Launch Confirmation unchanged), marked "once Rupert approves the full pace"; after day 10 without approval it shows the held 15, as sent. One pass over the days (the per-day version was quadratic).
  - A client summary approved but held (paused emails, switch off) goes at the 5pm run once allowed, up to 5 sending days after day 10; after that not automatically (no stale email weeks on): Undo and Approve again sends it.
  - The Soft Launch emails follow only a day that really ended (a finished day's Day done, or the 5pm run), never Rupert's manual "send now"; their errors can't fail the Day done email.
  - Test Pilot clients are on the tab so Go Live can be approved, and never get a Soft Launch email.
  - Checked in the database on 2026-12-10: no client past day 10 (Argentl day 7, Dex World day 6, Aegis360 day 1, settings {}), so no backfill.
- **Alternatives rejected:** a `full_pace_from` column on `outreach_campaigns` (needs the pinned select changed, and crashes explicit selects until applied); a separate pace function next to `capForWeek(paceWeek)` (two rules to keep in step); a new cron for the gate emails (the Day done path already runs after each day's sending).
- **Declined (CEO):** filtering machine opens on the client's Campaign Analytics; Focus Investors (repeat opens) left out for now.

## 2026-12-10 · Soft Launch counts Send Days
- **Decided (CEO):** the Soft Launch's 10 days count only Send Days, days the client's campaign actually sends. "Only days we are sending; client can say I don't want to send this upcoming Monday, so it is not a Send Day." Not Send Days: weekends, federal holidays, a day the client held (Weekly Readiness turned it off), days the campaign was paused or stopped. Every "day N of 10", the day-5 and day-9 emails, the day-10 client summary and the earliest full-pace day follow.
- **Decided (Claude):**
  - Past days (and today after the window closes) need the campaign to have sent at least one email that day, as well as being a day the client meant to send. Chosen over "a pace day not recorded as held" because a past pause leaves no record (`paused_at` is cleared on restart), so only the sends show it; and because it errs the safe way: a technical-failure day with nothing sent adds a day at 15 rather than ending the Soft Launch early. Cost: such a day doesn't count although the campaign meant to send (the CEO's words allow either; this keeps the commitment of 10 real days at 15).
  - Today before the window closes and later days: a day the client means to send, not held now. A pause holds today only; later days are forecast and held as they arrive (an open-ended pause would otherwise leave no day 10 to show).
  - Full pace is gated by the count first (`paceWeek`), so a stored `full_pace_from` made too early by a later held day can't bring 30 before Send Day 11. `goLiveFrom` skips held days.
  - Held days are loaded once per client per request (`SendDayHolds`: from `loadCampaignData`'s own event read, or `loadSendDays`) and passed to every pace function as an optional last argument; without them each function is exactly what it was. The Send Days are walked once per holds object and kept, so plans stay one pass.
  - Read errors fail safe: unreadable sends count no past day (never a shorter Soft Launch, never a higher cap); unreadable choices count none (only forecasts move).
  - The pinned nightly `checkCampaign` changed on purpose (one read before its rounds, one argument); pin updated.
  - "Send Day(s)" replaces "sending day(s)" on admin Soft Launch text (the tab, the sends check, the email setting's description); the client's email keeps "sending days".
- **Alternatives rejected:** a pace day counting unless recorded as held (misses past pauses, ends the Soft Launch early after a failure day); a pause history table (new SQL, and the sends already say it); counting Instantly's own log per day (an API call per client per request); loading the holds inside each pace function (a read per call, and no single answer per request).

## 2026-12-11 · Recurring jobs review (CEO with Claude)
- **Decided (CEO):** the holiday guard becomes the Send Day Guard, with a War Room → This Week grid to switch a client off any weekday (current or next week) with Submit and a notification; inbox check at 7:30am EST with an "all good" email every day; one evening email to the admin for all clients at 4:45pm PST with a Jobs section; Soft Launch gate on day 10 with one "Release summary + Go Live" action and a preview first (day-5 and day-9 emails dropped); reply reminder to Rupert at 3pm PST; client reply email automatic at 5pm PST, only when replies were released, with a Desk notification (no Notify/Send Now buttons); no post-call check-in email (prep email stays); site check, newsletter reminder and the Daily Check page removed; nudges stay one click by Rupert (nothing goes to a client automatically).
- **Decided (Claude):**
  - Schedules stay in UTC (Vercel has no time zones): exact in PST, an hour later in PDT. Inbox check 12:30 UTC is before the 9am ET window all year.
  - This Week choices live in their own table (`send_day_choices`), merged over Weekly Readiness step 3, so re-doing step 3 never wipes them. Editable until 09:55 UTC on the day (5 min before the guard).
  - Leads already loaded for a day turned off count against the next Send Day in the push room (`newInvestorRoom` carry), so no lasting backlog. Not applied to the pinned nightly check's sizing (extra spares checked, nothing pushed).
  - Only the Live Soft Launch summary can be sent; Rupert's note goes into it.
  - The client reply email no longer waits while a reply is pending; what's released goes at 5pm, the rest the next day.
- **Rejected:** a `source` column on `readiness_day_overrides` (step 3's clean-up deletes by week and upserts by day); per-job "all good" emails (the evening email's Jobs section covers every job).
- **Declined for now (CEO):** reviewing article publishing, IndexNow, SEO audit and the Night Ventures replies digest.

## 2026-12-13 · Potential Prospects to Follow Up
- **Decided (CEO):** a panel on the admin page for people to check on later who are not prospects yet (email exchanges, a call that didn't happen, a Statement of Work sent before the portal). First three: Kriti Mukesh Bhayani, Siddika Shaikj, Greg Spittle.
- **Decided (Claude; the CEO left these open):** stored as prospects with a status of their own (`potential`), a note and a check-back date; someone already in Calls Booked moves to the panel instead of showing in both; overdue dates are marked in the panel; a booking moves them to Calls Booked; kept off the newsletter contact sync. The three check-back dates are Claude's first guess, to be edited.
- **Rejected:** a separate table (the brief, the prospect page, Convert to Client and the booking webhook would each need a second path; Siddika already is a prospect row).
- **Not built:** an email on the check-back day; an admin form for a call set by email (done by hand in the database for one call).

## 2026-12-13 · Portal speed: admin client page (#334)
- **Asked (CEO):** the portal loads slowly; every page change is noticeable. Go on the plan and on the ideas.
- **Found (Supabase API log, 03:38-03:42 UTC):** an admin client page open cost about 60 queries and 4-7 s of reading. The Campaign, Core Contacts and Email Copy panels each sent a request on open and each re-read the setup steps, the campaign row and every contact row (4-7 MB): 130 ms alone, 1-1.7 s when three ran together. The page's own reads ran in three groups, one after another. Not the cause: region (app and database both US East), indexes, the session check.
- **Decided (Claude):**
  - The panels ask in one request and share their reads inside it (`lib/shared-reads.ts`, AsyncLocalStorage). The sharing is switched on by the route, not by the loaders, so crons, webhooks and server actions read exactly as before.
  - The page's reads all start once the client row is in; the client row and its steps are read together.
  - Not done: contact reads without the email text. With one read per page the gain is small, and it needs a second view type across about 12 callers, some of them on the sending path.
  - Shipped without a signed-in browser check (none could be attached to the session; CEO said to continue without). Checked by build, types, lint, 1083 tests, a script for the batcher, an independent review, and the API log after deploy.
- **Rejected:** React `cache()` for the shared reads (it does nothing in a route handler, and the repeats were across requests); a cache kept between requests (stale rows on the sending path).
- **Ideas accepted by the CEO, not built:** a stored War Room snapshot; a larger database tier (costs money: asked again before anything is bought, and only if the log still shows the pile-up).

## 2026-12-14 · Portal speed, second day (#335, #336)
- **Asked (CEO):** the best that can be done without raising prices; then see whether Supabase is the bottleneck. All approved.
- **Found:** the Go Live panel read every contact twice (#335). Every Instantly webhook event read every contact of the client to find one. The client page signed each file link on each load (one outlier of 1.8 s held the page). Supabase is on the Free plan; about 10 connections serve the API, so ~30 small reads together take about half a second each. After an idle spell nearly every request starts a new server instance.
- **Decided (Claude):**
  - The webhook looks its contact up by address and falls back to the whole list when unsure; a reply and a bounce keep the whole list. Checked against every stored address first (all 6,883 qualify; at most 2 rows per address).
  - Admin file links sign on click through an admin-only route limited to the client's folder. Portal pages unchanged (a client-facing file route is an authorization change of its own).
  - Fluid Compute switched on for the portal project (no new service; reversible in the project settings).
  - Timing lines in the function log instead of guessing: no browser could be attached, and Vercel's per-route timings are a paid add-on.
  - War Room summary table NOT built yet: its database part measured 1.8 s of a reported 5 s, and the Instantly part was unmeasured. The timing lines decide what to build.
- **Rejected:** a cache kept between requests for contacts (stale rows on the sending path); making the client page's 30 reads fewer by hand (one "round" of about 150 ms on a 10-connection pool; small for the churn).

## 2026-12-14 · Database Versions Controls (step 1 of the Fund Database re-work)
- **Asked (CEO):** store the Fund Database versions inside Rupert under Matching > Fund Database: a "Database Versions Controls" button; inside, every version, downloads, how versioning works, what matters from the handoff, and required and non-mandatory fields. No change to matching or to how things work. Not verbose; stable, solid, clear.
- **Decided (Claude):**
  - A page of its own (`/admin/fund-database/versions`), not a pop-up: it has a link and room for the re-work.
  - Versions, rules, fields and decisions are constants in code; no table and no migration in this step.
  - Files in the existing private bucket; download by a 60-second storage link; a stored version is never replaced.
  - The files are not committed (the repo is public and they hold 56k contacts) and could not be moved by Claude (no Drive download, no storage key in the session): the page takes all ten in one drop, matched by file name.
  - Contact Status sits under Set by the App, not Required: it is never entered, and blank means matchable.
  - Left out of the page: the handoff's open work items and design links (they change; the page is reference).
- **Rejected:** a link to the Drive folder instead of storing the files (the ask was to store them in Rupert); reading each workbook on upload to check its contents (slow, and the import path is the re-work's job).
- **Ideas raised, awaiting the CEO:** make the repo private; versions as a table with Add Version.


## 2026-12-14 · Portal speed: browser numbers and what was left out (#338)
- **Measured (built-in browser, signed in, production, warm):** before #338 the clients list took 0.5 s, a client page 1.5 s to content and 3.5-4.2 s until its panels filled, the War Room overview 1.7 s (3.3 s on an instance's first visit). After #338 a client page is 0.9-1.0 s to content and 2.3-2.4 s with panels. The 5 s loads of Dec 13 were measured minutes after deploys, before these fixes.
- **Decided (Claude):**
  - Go Live's load joins the single panel request; its rebuild runs before the shared reads start.
  - Keep-warm cron NOT shipped: the guard test requires every cron to log to `cron_runs`, a 5-minute job would flood the list the War Room and the evening email read, and its gain was unproven. The guard was left as it is.
  - War Room summary table NOT built: the email text is needed to tell whether a contact is approved, so a summary would have to be invalidated by every write to contacts, events and choices. Storing the approval fingerprint on the row is the smaller, safer change and helps every list reader; proposed as the next piece, with its own plan.
- **Open (CEO):** Supabase is on the Free plan. It is not what slows a warm page change (two small counts take 50-270 ms), but it is why reading several clients' contacts at once takes over a second. First-visit delay is on the Vercel side.

## 2026-12-14 · Email fingerprints (#341, #342)
- **Asked (CEO):** go, and merge live. The database change was approved by the CEO at the Supabase prompt.
- **Decided (Claude):**
  - The app is the only place a fingerprint is worked out; the database only forgets it (trigger) and guards the three columns. A missing fingerprint means "read the text", as before.
  - After review: the row version comes from one sequence (never reused), the columns are writable only through `set_email_fingerprints()`, and the stored value names its formula ("v1-").
  - Shipped behind `?contacts=slim` and compared with the full read on production before any default changed.
  - NOT made the default: it measured no faster (see STATUS). My estimate that leaving out the email text would roughly halve the read was wrong; the bytes were not what the time went on.
- **Left in place:** the columns, trigger and functions. They are verified and nothing depends on them; removing them drops columns, which is the CEO's call. A read of named columns only (49 ms against 143 ms in the database for the largest client) is what they make possible.
- **Rejected:** computing the fingerprint in SQL (it would have to match the app's hash of JS-escaped text exactly, for every character).

## 2026-12-14 · Speed: first visits, sign-in, client portal (#344)
- **Asked (CEO):** go on the first-visit delay, the double load after sign-in, and timing the client-facing portal.
- **Decided (Claude):**
  - Live Campaign views answer the click at once (#344). The wait itself (about a second: the page reads the client's contacts for every view) is unchanged.
  - Sign-in's double load left alone: it cannot be tested without typing a password, which Claude does not do.
  - Signing keys not embedded: it would save 0.2-0.5 s on a first visit, but it changes how a session is verified. Put to the CEO as a yes/no.

## 2026-12-14 · Update the DB (step 2 of the Fund Database re-work)
- **Asked (CEO):** on Database Versions Controls, "Update the DB": drag and drop a file or paste text, Submit, a table of the lines with Required Fields and Additional Fields green or not, Enrich All with AI or Enrich Required Fields Only with AI, add to the DB, and a new version by the versioning rules, saved and stored. Input is never standardized; the v7.2 schema is the source. **Nothing to do with the app for now: no logic applied to matching.** Email already in the database: skip. AI: yes, capped at 200 lines per update.
- **Decided (Claude):**
  - The versioned database stays as workbooks in storage; the app reads the latest file, appends, writes the next file. No contact table: nothing to load, and the file is what the CEO downloads.
  - Versions moved to a table so the app can create them. The Google Doc "Versions Evolution" is no longer needed from v7.2 on.
  - A new version is saved only after the written file is read back and checked against the one before it.
  - List values are taken from the database itself, not from a list in code: the database is the schema.
  - A firm already in the database keeps its fields; an upload cannot change them.
  - Website is required for a new firm and is not guessed from the email domain; AI or Edit fills it.
  - "Same name already at this firm" lines are ready but left out by default (the CEO decides).
  - One open update at a time.
  - The AI prompts are managed prompts like every other AI call (house rule, enforced by a test).
- **Rejected:** applying v7.2 to the live matching data first (CEO: not now); a per-line delete (Leave Out covers it).

## 2026-12-14 · Update the DB: files in the database's layout
- **Found** on the CEO's first test file (25 landscape contacts in the v7.2 layout, FirmIDs LND-…): an unknown FirmID was treated as an error, and Notes, Status Note and Source were dropped. Fixed before the file was run.
- **Decided (CEO):** an individual angel needs no website.
- **Decided (Claude):** a FirmID not in the database is the upload's ID for a new firm; the app columns except Changed In are carried from the file; a line's own Source wins over the one typed on the form.

## 2026-12-15 · Sales Pipeline, notes and follow-ups
- **Asked (CEO):** Calls Booked, Potential Prospects to Follow Up and Prospects are too messy; a basic, practical CRM: details, follow-up dates, a reminder; some follow-ups are a standard nudge, some a date agreed on the call.
- **Decided (CEO):** reminders show at the top of Clients & Prospects only (not the morning email, a nav badge or the Desk). A standard nudge reminds; the CEO sends it (the Nudge draft), nothing goes out by itself. The first standard follow-up is 7 days after the onboarding link. The outcome form and the AI follow-up email are removed; notes stay possible and visible.
- **Decided (Claude):** one list by stage instead of three panels; the stage is derived (a call whose time has passed is Call Done, nothing to log); one table `pipeline_items` for notes and follow-ups, pointing at a prospect or a client, so no existing table or row changes; one open follow-up per person; anyone open with no follow-up is listed as "No next step"; a prospect's entries move to the client when the onboarding link goes out; a day agreed before the link wins over the standard nudge; the section is called Sales Pipeline (clients already have a Pipeline page for investors).
- **Rejected:** follow-up columns on both `prospects` and `clients` (two code paths, no history); reusing `check_back_on` (prospects only); a new status per stage (the outcome form was not being filled in, so a stage that needs logging would be wrong most of the time); auto-sending the nudge (emails real people unseen).
- **Ideas offered, awaiting a go / no-go:** a form to add a call set by email (S); a no-show or cancelled call sets a follow-up for the next day (S); source through to close on client rows (S to M).


## 2026-12-16 · Email senders
- **Found** (live data, 2026-12-15): Workspace has 14 Rupert inboxes; Instantly had 13 of them, all on "Rupert Outreach December 2026"; the app emailed clients from two addresses (team@heyrupert.com untracked, dori@updates.heyrupert.com tracked) and the admin from team@heyrupert.com.
- **Decided (CEO):** every client email from dori@heyrupert.com; every email to the CEO from dori@updates.heyrupert.com to dori@thenightventures.com; keep open and click tracking on client updates; dori@heyrupert.com added to Instantly and to the Rupert campaign (by the CEO).
- **Decided (Claude):** two optional settings instead of changing what the existing ones mean: `ADMIN_EMAIL_FROM` and `EMAIL_REPLY_TO` (#356). Reply-to stays dori@heyrupert.com so clients never see the thenightventures.com address. Tracked updates and the newsletter moved to dori@heyrupert.com the same day, once the CEO had switched tracking on for heyrupert.com in Resend (CEO: accepts that sign-in and agreement links are tracked too; newsletter moves as well).
- **Watch:** cold outreach, the newsletter and client email now share dori@heyrupert.com; inbox test sends go to the thenightventures.com address unless a client's test recipient is set.


## 2026-12-16 · Letters out of the header nav
- **Asked (CEO):** remove "Letters" from the nav on the home page and every other page.
- **Done (Claude):** removed from the header list in `site/src/components/Header.astro` (desktop and mobile menus share it). The `/letters/` page, the footer link and the home page "Read past letters" link stay, so the page is still reachable and linked.


## 2026-12-16 · Call Guide
- **Asked (CEO):** one admin page to keep open during a sales call: what to say, the questions, answers to common questions and objections; editable with no deploy; readable by another feature as text.
- **Decided (Claude):** store it in `form_templates` under slug `call_guide` with versions in `form_template_versions`, saved through a new function `call_guide_save_version` locked to that slug. Alternatives rejected: reusing `legal_save_version` (its slug list is fixed in SQL, so it would have meant changing the legal-document function) and `prompt_save_version` (the guard trigger and the prompt registry treat `agent_prompt:` slugs as AI prompts, and the slug had to be exactly `call_guide`).
- **Decided (Claude):** one markdown text, not a structured form: sections are `## ` headings with an optional "(10 min)" time box, so the other feature gets plain text and the CEO edits one box. Limit 20,000 characters so the seed works whether or not `legal_versions.sql` has widened the version limit.
- **Decided (Claude):** the link is in the nav's Admin menu (with the other documents), not under Activity, which has a test pinning it at two pages. No link on the prospect page: another builder owns it.
- **Decided (Claude):** the first draft uses the fees in the default Statement of Work and Service Order ($250 setup, $1,000 a month, month-to-month) and marks them CONFIRM, because the live templates are editable in the database and could differ. Site figures ($250m, 50 clients, 10,000 funds) and the client logos are also marked CONFIRM: `New Build Site.md` says a statistic stays only if it is supportable, and the logos may include Dori's advisory work, not only Rupert clients.
- **Watch:** the page does not check which version the other feature graded a call against; it reads the active text at the time.

## 2026-12-16 · Call Transcripts (branch `call-transcripts`)
- **Asked (CEO):** after a sales call, attach the transcript (paste for now; Google Meet fetch later, by someone else), have AI review it, and review the result on the prospect page: facts to accept, the next step as the follow-up, a scorecard.
- **Decided (Claude):** one new table `call_transcripts`, one per call, with `source` and `external_doc_id` so the later fetch only inserts a row. No columns added to `prospects`: only "how they heard of Rupert" maps to an existing column (`heard_from`); the brief's raise and company fields are AI output, so call facts don't overwrite them. Other accepted facts stay on the transcript row.
- **Decided (Claude):** the talk ratio is counted by the code from the speaker names, not estimated by the AI; scoring 5 at ≤45% host share, 4 ≤55%, 3 ≤65%, 2 ≤75%, else 1. No speaker names = not scored, and the review says so.
- **Decided (Claude):** quotes the AI gives are checked against the transcript; a quote not found is shown with a warning rather than dropped, so the admin judges it.
- **Decided (Claude):** save and analyze are two server actions run one after the other, so a failed or slow review never loses the pasted text. Analyze claims the row (status running) so two runs can't overlap; a run older than 10 minutes counts as failed.
- **Decided (Claude):** the next step and the promises go through the existing `savePipelineEntry` (one open follow-up, the log), not a new write path. Promises are one note; the open follow-up is passed back unchanged so it stays.
- **Decided (Claude):** the new prompt is registered in `lib/prompt-list.ts`, so the Agents menu gains one item; the prompt and nav count tests moved from 54 to 55 (`lib/nav.test.ts`, one number).


## 2026-12-16 · Call Guide: the company on this call (branch `call-guide-company`)
- **Asked (CEO):** on the Call Guide, pick a company and see what Rupert knows about it, plus a smart thing to say that shows he knows their space and, most important, why Rupert is a fit for them.
- **Decided (Claude):** the choice lives in the address (`/admin/call-guide?prospect=<id>`), so it survives a reload and the prospect page links to it. Picker order: a call today (even one already over) or still to come, soonest first; then other open prospects, newest call or record first. Archived and Not a Fit are left out; a converted prospect only while a call is still to come. A prospect opened by link that the list leaves out still shows.
- **Decided (Claude):** "What we know" is built only from stored data, by pure code (`lib/call-guide/company.ts`). "Not known yet" follows the guide's "Must know before pitching" list and counts only what the founder said (booking answers whose question matches, facts accepted from call reviews); the brief's researched raise is shown but does not tick the item, because it still has to be confirmed on the call. Matching is by words, so a loosely worded booking question can tick or miss an item.
- **Decided (Claude):** no web search for the talking points: the brief already researched the company, and a second search would bring in facts the admin has not seen on the page. One AI call (`call_prep`, 2 minutes max), stored per prospect in `call_prep`.
- **Decided (Claude):** honesty is enforced in code as well as the prompt: each reason must name one stored item by its key, and the page shows that item's stored value, not the AI's wording; a point with promise words (guarantee, "we will get you…", "you'll have term sheets…") or with a number not written the same way in the stored data or the guide is removed and listed under "Removed by the checks". The promise check is deliberately strict ("Rupert can get your deck in front of…" is removed too). Rupert's capabilities come only from the Call Guide text; with no guide, the "Rupert:" line is left empty and the page says so.
- **Decided (Claude):** staleness is by what the points were written from (brief time, estimate time, accepted fact keys, newest note or follow-up, latest booking, guide version), stored with them; the page lists what changed. A fact dismissed later is not news.
- **Decided (Claude):** layout: on a wide screen (xl) a third column beside the script, sticky; on a laptop (lg) above the script next to the section list; on a phone above the script, collapsible (Hide). The read view is otherwise unchanged; Edit shows no panel.
- **Decided (Claude):** prompt and nav count tests moved from 55 to 56.
- **Review fixes (2026-12-16, same branch):** the caution and the no-remark note now go through the same checks; a removed caution is replaced by a warning, never silently dropped. Promise check widened to outcome promises in general, sentence by sentence, with negated sentences (honest disclaimers) kept; "Rupert can get your deck in front of…" is now allowed (no outcome promised). Numbers are compared as values, digits or words ("one" alone is not counted: too common). Spelled-out small numbers in plain speech ("the two founders") are removed unless the same number is stored: strict on purpose. The picker reads calls first with caps; the final write reports a lost claim instead of ok.
- **CEO, 2026-12-16 (after the merge):** talking points are written automatically when a company is chosen and none are stored; they are never rewritten automatically when the stored data changes (he may be reading them mid-call; the stale line and Rewrite stay). A run that failed in the last 5 minutes shows the error and Try Again, never a retry loop. What We Know is folded into one "This Call" block above section 1 of the script (talking points first, Why Rupert fits them first), no sidebar; Not known yet stays visible as the questions to ask. No schema change: the existing claim on `call_prep` makes a second start a no-op that waits, and the page polls every 5 seconds while a run is going.

## 2026-12-16 · More than one person per company; welcome email tracked
- **Decided (CEO):** one signer, the rest viewers, on every step (Statement of Work, NDA, intake, approvals). Track the welcome email; no email to the CEO on open. New welcome wording.
- **Decided (Claude):** viewers reuse `client_viewers` (no new role, no database change). One draft with per-person fill-ins, not a draft per person. A `{team_note}` line so a viewer is not told to "click to confirm". The "See How It Works" sentence waits for the feature. "hopefully working together" became "working together".
- **Rejected:** everyone can sign (needs a role change, and the confirmation is one person's act).

## 2026-12-16 · See How It Works; conversion estimate; Add Client from a prospect
- **Decided (CEO):** the sample portal must show only what clients really have; the "who" lists stay at fund level; See How It Works is removed for a client once the Statement of Work is confirmed. An estimate of the chance to convert per pipeline person, judged later. Add Client can start from a pipeline person.
- **Decided (Claude):** the tour renders the real components with sample data, never look-alike pages. It shows only at stage `sow` (a client further along with no confirmation date must not see it). Estimates are scored on the first one, with the latest as a toggle. Add Client fills from the stored brief, with no new AI call.
- **Decided (CEO, later the same day):** only estimates made before the onboarding link went out are scored; a deal with no movement for 45 days counts as lost.
- **Decided (Claude):** "no movement" also needs no next step ahead (an open follow-up due today or later, or an upcoming call), so a deal that is simply waiting for an agreed date is not written off.

- **Open, for the CEO:** whether an estimate entered after the link was sent should count; whether a quiet deal should count as lost after a set time.

## 2026-12-16 · Soft Launch: the client's email can be edited before release
- **Decided (CEO):** the email shown by "Release summary + Go Live" must be editable before it is sent.
- **Decided (Claude):**
  - Subject and body are edited in the preview; the confirmed text is stored with the release and sent word for word, so a held email goes later as written (its numbers are those of the preview).
  - Two nullable columns on `soft_launch_reviews` rather than passing the text straight to the send: a held email would otherwise lose the edit silently.
  - Undo Summary discards the edit: the next preview starts from that day's numbers.
- **Alternatives rejected:** editing the template in Forms → Emails (changes every client's email, and the numbers are tokens); only the existing note field (adds a paragraph, can't change a line).

## 2026-12-16 · Service Order: per-client fees and text
- **Decided (CEO):** a Service Order's fees can be set per client (e.g. 20% off setup = $200, 40% off monthly = $600) and its text edited, for that client's copy only; the default stays the default.
- **Decided (Claude):** fee inputs rewrite the four fee places (summary + 5.1 + 5.2) by pattern, so the existing fee reads (portal Pay button, onboarding, reminders, invoice check) pick up the new amounts with no other change. Free text editing in the same draft; no new table: the edited draft is what is pushed, as before.
- **Alternatives rejected:** fee columns on `clients` with tokens in the template (needs a migration and a template change for every client); editing the Forms template per client (changes it for everyone).

## 2026-12-17 · Service Order: SOW fee differences don't block custom terms
- **Decided (CEO):** the push warning for Skeepy (SOW $250/$1,000 vs Service Order $200/$600) was noise; fix it.
- **Decided (Claude):** with custom terms, SOW differences are shown as information, not a mismatch; the invoice check stays blocking. Without custom terms the SOW check still blocks, since there a difference is likely a mistake.

## 2026-12-17 · Reply brief v2: the recommendation as a suggestion (#368)
- **Decided (CEO):** the recommendation reads as Rupert's view ("I'd…", "I would suggest…"), casual, for CEOs: no directives, nothing obvious. The brief needs only who was emailed and who replied, not every contact at the fund.
- **Decided (Claude):** the label stays in the input as a hint, not a rule; research facts are limited to the fund and those two people; the prompt moved to v2 only because the live text was still the v1 default.

## 2026-12-17 · Bounces: a shared firm block replaces the per-client domainRejectsInbox (branch `bounce-firm-block`)
- **Why:** 39 of 46 bounces (Dec 2026) were at six domains where nothing was ever delivered (Balderton, Bessemer, Accel, DN Capital, F-Prime, Fine Structure), all behind Mimecast. The old block was per client, read only `outreach_messages` (the Dec 3 bounce rows were lost there), was switched off by any open (security scanners "open" mail), needed two bounces, and didn't stop leads already loaded in Instantly.
- **Decided (Claude):** one rule per email domain across all clients (`lib/outreach/firm-block.ts`): blocked when nothing was delivered there (a reply, or delivered with no bounce; a follow-up bounce counts as delivered; opens ignored) and either one strong firm-level bounce (the address had a web page or Hunter "valid") or two firm-level bounces. Address-level bounces (address reason, a new address found, an address corrected in the fund database) and soft bounces don't count; free-mail domains are never judged; `mail_servers.block_override` allows or blocks by hand. Unblocked as soon as anything is delivered. Fails safe: when its evidence can't be read, nothing is blocked.
- **Decided (CEO, approved):** a block sets the domain's unsent contacts aside for every client and pulls loaded-but-never-sent leads out of Instantly (Dex's Accel lead included).
- **Decided (CEO):** security gateways (Mimecast, Proofpoint...) are flagged in Weekly Readiness, not blocked; the CEO decides after two weeks of data.
- **Reoon:** CEO ran power mode on bounced addresses at refusing firms: steve@dncapital.com and andrew.braccia@accel.com came back safe (98), jwise@balderton.com unknown; all three bounced. It repeats Hunter (both check the mailbox over SMTP and can't see a gateway refusing our senders), so not integrated. Its MX data showed DN Capital, Accel and Balderton all on Mimecast.
- **Alternatives rejected:** keeping the per-client block (blocks are against our senders across clients, and each client re-learned them by bouncing); blocking every Mimecast domain now (no data yet that all of them refuse us); adding another paid verifier as a layer (same blind spot as Hunter).

## 2026-12-17 · Google Meet transcripts fetched automatically (branch `meet-fetch`)
- **Decided (CEO):** after a sales call, its Google Meet transcript comes in by itself from the host account (team@heyrupert.com) and the existing call review runs on it with no paste.
- **Decided (CEO/coordinator):** a Google Cloud service account with domain-wide delegation, pinned to ONE impersonated address (`GOOGLE_MEET_IMPERSONATE`), scope `meetings.space.readonly` only. The code takes the subject from that variable alone (never from a request, the database or a transcript) and refuses anything but a single email address.
- **Decided (Claude):**
  - No Google SDK (`googleapis` / `google-auth-library`): the RS256 JWT is signed with node's `crypto` and exchanged at `oauth2.googleapis.com/token`; four Meet REST list calls with paging. Less code to audit than an SDK, no new dependency.
  - A pasted transcript always wins and is never replaced: the fetch only inserts (the unique call id refuses a second row) and skips any call that has a transcript.
  - The call's conference: started 30 minutes before to 3 hours after the booked start, one with a transcript first, then the closest start (a Meet link can be reused). Several transcript sessions of one conference are joined in time order; all must be FILE_GENERATED first, so the stored id (transcript name, or the conference record name when joined) is stable.
  - Text as "Name: text" lines, one per turn, so the talk-ratio count reads it unchanged; unknown participants "Unknown speaker", phone callers "Phone caller".
  - Tries are tracked in a new table `call_transcript_fetches` (additive) instead of a column on an existing table. "Not ready yet" isn't a failed try; 8 empty tries, an unusable transcript or day 29 = give up; Check Now tries again.
  - A new cron every 30 minutes from 13:10 to 04:40 UTC (not every 15: each run writes a `cron_runs` row and the War Room reads only the newest 200, so a faster job would push the weekday jobs out over a weekend). The project has 10 crons (Pro allows 40; Pro shown by the 800 s `presend` function). At most 5 calls and ~60 s a run. The review runs in its own request (`?review=<id>` on the same route, cron_runs job `meet-review`), so a run never waits for the AI.
  - Not added to the evening email's job list (`lib/outreach/scheduled-jobs.ts`): it models one run a day and was outside this change; the War Room/evening email don't watch the fetch.
- **Alternatives rejected:** Drive/Docs API to read the transcript document (needs a Drive scope); OAuth with a refresh token for the host user (a token to keep alive, tied to a password); storing tries on `call_transcripts` (a row there means "has a transcript"); running the review inside the cron run (up to 4 minutes a call).
- **Decided (Claude, after the independent review, same day):** the call's conference is the closest start in -20..+60 min, never one saved for another call or closer to another call on the same link (a record with a transcript no longer wins over a closer one: it could be the next call's); errors count toward the 8-try give-up and "not ready" stops 3 days after the call; calls are tried by last attempt, not age; a refused service account is logged as `errors` and shown on the prospect page; reviews run inside the cron invocation (awaited, so their outcome is logged) instead of a 3-second fire-and-forget request; a 240 s deadline on Google requests; the schedule uses two range-only entries (`*/30 13-23`, `*/30 0-4`) since Vercel's docs don't show comma lists.

## 2026-12-17 · Fund Database v11 schema and Add a Version From a File (branch `fund-db-v11-schema`)
- **Asked (CEO):** upload v11 on Database Versions Controls with no data lost; update DB Overview for deals and the new data points; update Fields; define the required fields for a new fund; make Fill Required / Fill All with AI work on the new schema.
- **Decided (CEO, earlier in the session):** one Overview row per fund in the same tab (Record Type), not a second tab; the Overview row is the source of the fund's fields; deals as one column, "Mon YYYY, $Xm Round, Company; …"; website check per client, redone after 30 days, not in bulk; investor replies only where they change fund data; outreach plans and history stay out of the database.
- **Decided (Claude):**
  - A separate "Add a Version From a File" path instead of widening the missing-file drop: a known version's file is still stored unread, while a new version is read, compared with the latest and recorded only after the admin has seen what it drops.
  - The comparison is by email for contacts and FirmID for funds; dropped items block Add until ticked, they don't refuse it (v11 replaces two corrected emails on purpose).
  - The index and overview are built once at check time and kept beside the waiting file, so Add doesn't read 65k rows again.
  - HQ Country is added to a new fund's required fields: every v11 fund from the provider has it, it is shown to clients, and Fill Required can find it. Reversible in `REQUIRED_NEW_FIRM`.
  - Cheque size stays in GBP (the v11 column) and AI converts; the managed prompt text is left alone (its seed SQL and versions are tested) and the new fields' meaning is sent by the code.
- **Rejected:** storing v11 through Update the DB (it only appends new emails and can't change existing records or add Overview rows); a second "Funds" tab (the CEO wants one tab); counting Overview rows as contacts in DB Overview.

## 2026-12-17 · Funds Database v13 as tables in the portal (branch `fdb-v13`)
- **Asked (CEO):** make Funds Database v13 the master in the portal (Part K1): tables in v13's shape with staging and review, upload v13 with zero loss proven cell by cell, browse and search, add flows per the Guide's section 8, publish v13.1, AI fill on the new tables; live matching untouched; ask before any merge and any production write.
- **Decided (Claude):**
  - Tables prefixed `fdb_`: production already has `clients`, and `fund_*` belongs to live matching.
  - Every column text, as every v13 cell is: the round trip is exact; typed sorting casts in SQL.
  - Rules live in Postgres (triggers for no-delete, audit columns and the change log; publish and find rules as functions), so they hold whatever calls them, and the logic was tested against the real data on a local Postgres. The portal talks to the tables only through `fdb_` functions, each well under the 8 s PostgREST limit.
  - Load in pieces of ≤2,000 rows / ~1 MB, keyed by `row_order`, so a timeout never leaves a half load and a resent piece adds nothing. A workbook loads only into empty tables.
  - Adds are staged and applied at Publish in staged order; fill-empty-only by default; a person's one-field edit wins and is logged; differences go to Review.
  - Publish in three resumable steps; a failed check records the version as failed (changes stay, logged); the next publish takes the next number.
  - Firm Similarity: profile reproduces v13 exactly; v13's thematic and network script wasn't kept, so both are re-implemented (closest found: company-level network weighted by 1/ln(1+firms)); recomputed only for firms a publish touches, Source `computed`.
  - Own small xlsx reader (jszip): exceljs's streaming reader dropped tabs of workbooks written by a streamed writer (the portal's own exports).
  - Is Partner on new contacts uses partner-level titles only; existing values untouched.
  - First Added of v13 rows = the load time, Added In 13.0: earlier arrival dates aren't known and aren't invented.
- **Rejected:** loading through Update the DB (single-tab, contacts only); editing the master directly from forms (no review, no versions); recomputing all 171k lookalike rows at every publish (slow, and it would replace v13's values wholesale).
- **After the independent review (same day), fixed:** an impossible date (2024-02-30) could block every publish → dates validated in the form and in SQL (`fdb_safe_date`), bad ones skipped with a note; a publish that fails its checks no longer closes as "failed" with its changes folded into the next version → it stays open and Finish Publishing re-checks and completes it; a firm added to a round where it is a name-only row now links that row instead of duplicating it (and the duplicate check sees it); a batch others depend on can't be discarded, and a row whose parent is missing is skipped with the reason; name copies refreshed at publish (Guide 8.6 step 2); a merge keeps the removed round-investor row's follow-on, partner and text on the survivor; Name Variants appended, not overwritten; a stale review can't overwrite a newer value; AI fill pages get the 300 s limit; an export can be re-read; the reader's self-closing `<t/>` case. Not changed: exports carry raw numbers as text (all v13 cells are text).

## 2026-12-18 · Reply brief v3: say why we reached out when it's "not a fit" (#379)
- **Decided (CEO):** on a not-a-fit reply, the recommendation explains why Rupert reached out (website, a similar company they backed, the stage they list, a loose definition), so the client sees it was a legitimate bet.
- **Decided (Claude):** evidence comes only from what the matching recorded and what the brief finds, never guessed; the model is told to name the reason, admit thin evidence, and skip this for passes on traction, team or valuation. The Fund Database snapshot gets an 8s cap so a cold start can't stall a brief.

## 2026-12-18 — Funds Database: import and Fill With AI inside the Add forms
- **Decision:** add from a file or pasted text through AI reading plus the same checks as the forms, staged like any add; Fill With AI moved inside each Add form (empty fields only, marked); firm form uses the database's own value lists, Stage as checkboxes; Geography and Industry-or-Vertical required; cheques stored in GBP with a currency converter. CEO asked for all of these.
- **Why:** one path for every add (find first, stage, Publish), whatever the source; values chosen from the database's lists keep matching clean.
- **Rejected:** importing straight into the tables (no review); a separate import page (the CEO wants it inside each Add); free-text Stage and Financing (spelling drift).

## 2026-12-18 — Funds Database ready for the new matching engine
- **Decisions (CEO):** Sector = the taxonomy's 13 groups, Vertical = the categories under them; new verticals proposed, not active, until approved. Companies need sector + vertical (AI backfill after a 20-company priced test). Mezzanine, Royalties, Leases count as debt; Fund of Funds flagged (Invests in Funds). Matching auto-publishes its own batches. Board Seat on round investors.
- **Why proposals live in `fdb_vertical_proposals`, not `tax_nodes`:** `tax_nodes.status` only allows active / retired and the taxonomy drives live client matching and intake; a separate table keeps live matching untouched until a person approves.
- **Why auto-publish is batch-scoped and export-free:** a client run must not publish someone else's staged work, and a full 30 MB workbook per step would pile up; the next manual Publish exports.
- **Rejected:** a round-type list now (not asked; raised as an idea); requiring contacts on every new firm (the queue makes gaps visible instead).

## 2026-12-19 — New matching engine: decisions from the Phase 0 plan and the CEO walkthrough
- Engine per client via `mx_engine_flags` (current / shadow / new); new code path and new tables only; current clients untouched. Switching to "new" waits for the backtest gate and a CEO yes.
- Vertical is inferred, never asked of the client. A vertical matching none of the 61 is decided by the admin at Step 1 (the proposal or one of the 1–3 nearest); the run never uses a pending vertical.
- Geography = the fund's Geography covers one of the client's markets (current or planned). HQ is not used. A fund with blank Geography counts as Global (in the engine; the database is not rewritten). Replaces the brief's "HQ or markets".
- The client is asked for 3–5 direct competitors as a starting list; tiers are set by what each company is, never by who named it.
- Step 3 researches rounds of the last 5 years; older rounds already in the database still count.
- Short description, niche, buyer, business model: drafted by AI, confirmed by the admin, correctable by the client at step 9.
- Funds of funds dropped for startup clients except approved exceptions (`match_fof_exceptions`). Generalists are not set aside (weight never removes). Today's exclusions kept: hidden for all clients, earlier rejections, existing investors, already pitched, bounce-blocked domains.
- Stage closeness counts distance either way; Pre-Seed and Seed are one rung. Wave cuts round to the nearest fund (a 3-fund list still has a Wave 1).
- Funds the client named stay on the list (Wave 1 section) whatever the filters say; exclusions still apply. (Assumed; confirm with the CEO.)
- Open, assumed for now: a client's monthly Stop halts the next month's sending only; billing unchanged.
- Declined/not done: send_later check-ins (not available in this chat); an hourly scheduled task on the CEO's computer restarts the company backfill instead.

## 2026-12-19 — New matching engine: outside sources
- Added (CEO yes to incorporate): Tech.eu Funding Explorer (free, CC BY 4.0) for step 3 deals and the backtest; SEC Form D and UK Companies House for board seats at direct competitors; Exa (pay as you go) for step 2 comparables; an email-finder credit pack (Anymail Finder or Icypeas) as Hunter's fallback once step 8's contact search is built.
- Considered, not used for matching: FundingData free tier (12 months only; kept as the Funds DB "Find New Data" idea), FundFinder (its 359 funds already in the DB; Tech.eu supersedes its deals), People Data Labs (contacts hidden on free, Pro is a fixed monthly fee), Firecrawl (pay-as-you-go needs a paid plan), Fireround (pricing unpublished, feed offline when checked), Companies House/Visible/Mercury as deal sources (no investors).
- Board seats from filings: a director matches a fund only when the name matches contacts at exactly one fund; ambiguous names are not guessed. A seat is written to the Funds Database only on the round-investor row of a fund already in that company's round.

## 2026-12-20 — New engine: sector filter stays on for funds found through deals

CEO said no to turning off the sector filter for funds found through comparables' deals. Funds whose sectors do not include the client's sector stay filtered out even when they backed a comparable. Rejected: no sector filter on deal-found funds.

## 2026-12-20 — Correction: no sector filter for funds found through deals

The entry above was a misread. CEO: remove the filter; "action is the proof". A fund that invested in a comparable passes the sector filter whatever its declared sectors. Siblings and co-investors keep the sector filter (no deal proves them). All other filters (geography, stage, financing, funds of funds, cheque) still apply to deal-found funds.

## 2026-12-21 — Day done email: only what needs the CEO, and quiet while everyone is paused
- **Decided (CEO):** remove the false alarms (planned pauses, advice for paused clients, replies from a second address), lay the email out as Decide / Fix / Chase then the numbers, and send nothing while every client is paused unless there is a reply, a failed job or a restart coming up.
- **Decided (Claude):** rates per investor, not per email (follow-ups diluted them); the return date is read from the plan note or stop note instead of a new field; a pause with no date at all is raised on Mondays so it can't be forgotten; replies are listed since the last email, so weekend and late replies show up; a reply to chase doesn't break the quiet on its own.
- **Rejected:** a `resume_on` column and form field (the notes already carry it); backfilling `replied_at` on the two contacts who answered from another address (a data rewrite; counted on load instead).

## 2026-12-21 · Blueprint redesign across the site, portal and admin
- **Decided (CEO):** the login screen's direction (blue `#2C4A6E`, blueprint grid) replaces the site's ink, brass and mint and the portal's sage. Approved on a side-by-side of ten pages, then "across the site". Font, sizes and no-bold stay.
- **Includes:** a full blue home hero; the "Live" card in blue (it was a fixed green the CEO had picked); lighter colors for the rotating "AI Slop" words, for contrast on blue.
- **Claude's choices:** green stays for "done" only; no grid behind long reading; the admin gets the colors but keeps its white top bar.
- **Rejected:** an all-blue "done" state (finished steps stop standing out).
- **Emails (CEO, same day):** moved to the same palette, colors only.

## 2026-12-21 · Portal on www.heyrupert.com; Cal.com in Rupert blue
- **Decided (CEO):** clients sign in at heyrupert.com, not `hey-rupert-portal.vercel.app`; the booking calendar uses Rupert blue.
- **How (Claude):** no DNS or settings change. The site already passed `/portal`, `/admin`, `/auth`, `/api` and `/_next` to the portal; `/login` was redirected to vercel.app, and the portal's middleware built its redirects from its own host, so www visitors ended up on vercel.app. Now `/login` passes through, the header's Login link is `https://heyrupert.com/login` (bare domain because the dist audit takes www links for site pages), and portal redirects are path-only. `NEXT_PUBLIC_PORTAL_URL` is unset, so emails and webhooks already used www.
- **Rejected:** a `portal.heyrupert.com` subdomain (DNS and Supabase settings for no gain over the pass-through that already existed); loosening the shared seo-core audit for `/login`.

## 2026-12-21 — Sidebar blue stops at the sidebar
- **Decision:** removed the rule that ran the sidebar's blue out to the window's left edge.
- **Why:** on wide screens it made a ~700px blue block with the menu pushed to its right side (CEO flagged it). The space beside the centered page is page background again, as before the redesign.

## 2026-12-21 — Holiday break instead of "stopped" on the client's page
- **Decided (CEO):** the December pause reads as a holiday break to clients ("Ho ho ho!"), back to sending Mon Jan 4, 2027, with no charge for the break. Applies to Argentl, Dex World and Aegis360; Aegis360's return moves from Jan 15 to Jan 4.
- **Decided (Claude):** a new admin-only stop reason rather than a special case per client, so the next holiday is one click; the return day lives in the stop note. Campaigns don't resume by themselves.

## 2026-12-21 — Campaign Summary replaces the Engagement Tracker
- **Decided (CEO):** a Campaign Summary tab with the highlights since launch, the replies waiting on the founder, a mini CRM of funds that answered, why funds passed and a note from Rupert. Not the default tab; it sits last on the right. Headers in title case.
- **Decided (Claude):** the CRM stage is the existing per-reply client status, widened (In Discussions, Due Diligence, Term Sheet) and relabelled, so the Inbox and the Summary never disagree; no separate table. "Worth Knowing" is written by Rupert in the War Room (no AI draft yet). Pass reasons are shown in the investors' own words, not categorised.
- **Rejected:** a separate per-fund stage table (two sources of truth with the Inbox); AI-categorised pass reasons (unreliable on 6 replies; revisit with volume); listing funds that never answered.

## 2026-12-21 — Case Studies becomes the track record page; Snout named
- **Why:** F003 fell from 63 to 46 and 47 of 90 answers naming Rupert in 19 days. ChatGPT's searches stopped returning articles and returned providers' own pages; the Quality persona (asks for a "track record") named Rupert in 0 to 2 of 15.
- **Decided (CEO):** no distinction between Dori Fussmann's earlier raises and Rupert: same method and tools, Rupert is the name. All five raises count, all closed in 2025 and 2026; Rupert launched in 2026. The $100M case is Snout: a $100M facility plus a $10M Series A (over $110M), per Snout's PR Newswire release of 2026-01-28. The rule against retitling pages protects positions we hold; it can bend where a page holds none.
- **Decided (Claude):** `/case-studies/` keeps its address and becomes the track record page (one page for the proof, not two that compete). Dori's role at Snout is stated only as Fractional CFO (the release names another firm as the transaction's adviser). Snout's founder quote is held back until she agrees to be quoted by name. Wording that criticised the client was softened once the client was named. Articles and the bio say "$100M financing facility", not "Series B".
- **Rejected:** a second, separate track record page; naming the other four clients without their agreement; summing the five raises into a new total (the site's approved figure, over $250m, stays the only total).


## 2026-12-22 — Mandate Match: a fifth way onto the new engine's list
- **Decided (CEO):** before a run the admin ticks boxes about the founders and the business; funds whose mandate covers a box join the list as their own track, industry-agnostic unless the fund clearly states a sector. Name: Mandate Match. The fund side is stored as columns on Firms, not searched for in descriptions (only 357 of 8,644 firms have a description; a text search found about 20 mandate funds where about 50 are known by name). Boxes may be suggested from onboarding; the admin always confirms. v1 list: the ten identity boxes, the umbrella, Student, First-Time Founder, Outside Major Hubs, Serves Underserved Communities.
- **Decided (Claude):** a second track that adds funds and never removes any; stage, geography, cheque and financing still apply; Exclusive ranks above Priority and a fund found by deals too is boosted (0.8 / 0.5 / ×1.2, first values); the umbrella matches any identity box; mandate funds are not sources for siblings or co-investors; a fund that invests only in founders the client did not tick is flagged, not removed; founder identity is never inferred, only taken from what the client said.
- **Rejected:** searching fund descriptions (too few exist); removing exclusive-mandate funds that don't fit the client (flag first, decide with data); boxes for faith, diaspora, employer alumni, solo and repeat founders (too few funds for now).
- **Decided (CEO, same day):** add the onboarding question, with the reason given first and an example or two of dedicated funds.
- **Decided (Claude):** the topic is optional and can't be made required; suggestions are keyword matches on the founder's own sentence, shown but not pre-ticked (a wrong tick on identity is worse than one more click).
- **Open for the CEO:** the paid AI check of the rest of the database.

## 2026-12-22 — Matching Only clients (#400)
- **Decided (CEO):** a client kind that only uploads files and runs matching, for prospects and partners; it replaces the Test pilot checkbox in Add Client; no email needed (the Test Pilot placeholder login); the match can be shared with the partner through a portal login.
- **Decided (Claude):** the flag sits on top of `is_test_pilot` + `emails_paused`, so every existing exclusion applies. The partner login is the existing view-only viewer login, not the placeholder. Never linked to a prospect, and a typed email goes to notes (a link or a client email would mark the prospect converted). Build Profile does not reuse the Test Pilot intake prompt (it invents details); it uses the Match Profile prompt with "only what the files and website say". For these clients the Final Roster is the match: no campaign plan, and nothing the partner sees depends on sending capacity. Archiving ends partner access.
- **Rejected:** changing the placeholder login's email to the partner's (touches the signer login); publishing the capacity-capped plan as "matched" (380 of 500 roster funds would read as not matched); keeping both checkboxes.

## 2026-12-22 — Dedicated Funds in the Matching Only match
- **Decided (CEO):** mandated funds must take effect in the Matching Only flow; of the three options, a separate "Dedicated Funds" group from boxes the admin ticks, not filtered by stage or geography.
- **Decided (Claude):** the group is its own section beside the Final Roster and never changes the roster or its counts; boxes are stored on the client and never reach the partner's browser; the partner line does not say the funds back founders "like this one" (with one box ticked that states the founder's identity), and the admin is warned that the listed funds let a reader work out what was ticked; unticking can be taken off the portal at once with its own button; a roster mark needs more than a shared website.
- **Rejected (for now):** filtering the group with the new engine's rules (L; revisit when the new engine can publish); removing a roster fund that invests only in other founders automatically (the admin sees "Mandate: check" and decides in Step 4).

## 2026-12-22 — Email copy controls Instantly
- **Decided (CEO):**
  - The portal controls the campaigns' text and formatting; Instantly mirrors it; anything not completely identical is flagged.
  - A write to Instantly only from a button with a confirmation ("too sensitive" for an automatic push).
  - Clients cannot edit the emails: they comment and confirm, as today. Every change goes through Rupert.
  - Each client's starting copy is Instantly's current emails (imported), not the portal's older text.
  - The opt-out line and the postal address under the emails: undecided ("it looks strange to pitch an investor and put your address there"). Until decided, both are off for a client whose Instantly emails don't have them, so nothing is added.
  - Campaigns stay paused until 2026-01-04 and are not switched on before this works.
- **Decided (Claude):**
  - One canonical HTML form (`email-html.ts`) for storing, sending and comparing, written without a library: a tolerant reader and a fixed set of tags. The editor is a contentEditable with the browser's own commands; its output is always passed through the canonical form.
  - `html` is stored beside `body` instead of replacing it: every reader of the text (checks, per-contact emails, `matchesGroup`, client pages) keeps working, and copy nobody edits is sent as before.
  - The push sends the *published* copy (what the client portal shows), never the draft; an unconfirmed version is allowed with a warning, since the CEO is the gate.
  - After a push, and after a check that finds Instantly identical, contacts not yet in Instantly are rewritten from the copy. Left alone: pushed contacts, text edited after approval, contacts with a missing field.
  - What Instantly held before a push is kept in `copy_sync_log`.
  - "Update Text in Instantly" on Go Live removed: one writer of campaign text only.
  - Reviewer on the same tier as the builder (Fable): the change decides what investors receive.
- **Rejected:** a rich-text library (TipTap): its own HTML would have to be translated to Instantly's and back; pushing automatically on save or on the client's confirmation (CEO); a client-side editor (CEO); converting old typed "•" bullets to real lists on open (an unrelated edit would have restructured the email).
- **Ideas declined (CEO):** flagging copy that names a date already past.

## 2026-12-22 — A dated break is part of the Send Days
- **Why:** with all three clients on the holiday break (paused Dec 18, back Jan 4), the Sending Plan and the client's Next 5 Sending Days still showed full pace through the holidays: a pause was only known for today, and the return day lived in the note's text.
- **Decided (CEO):** fix the forecasts now; then one calendar function for every view, an operations calendar in the War Room, and breaks as data (in that order).
- **Decided (Claude):** the return day goes into the one rule (`isSendDay`, through the holds) rather than into each view; it is read from the notes as the evening email already does (no new field yet: package 4); only an exact day counts; a pause with no day keeps the old forecast and says so. Held follow-ups are shown going first on the days back. The evening push is not changed here (it acts on campaigns; flagged as a gap).
- **Alternatives rejected:** writing `send_day_choices` rows for the break days (This Week only reaches next week, and resuming early would leave stale rows); hiding the tables while paused (the client loses the view of what comes next).

## 2026-12-22 — Copy agreed outside the portal
- **Decided (CEO):** when a client has agreed to the emails with Rupert directly, they are not asked to confirm again in the portal.
- **Decided (Claude):** an explicit admin action records that version as confirmed and says who recorded it (the record never claims the client clicked Confirm). The rule that waiting contacts only move to a confirmed version stays.
- **Rejected:** dropping the confirmed-only rule for the contact refresh (an unconfirmed version would reach contacts without anyone saying the client agreed).

## 2026-12-22 — The push counts what still waits in Instantly
- **Why:** on resuming Jan 4 the evening push would have loaded a full day of new investors behind 27 (Argentl) and 14 (Dex World) leads never emailed and a week of follow-ups the break held.
- **Decided (CEO):** fix it before Jan 4.
- **Decided (Claude):** read what waits from the records, not from the pause (the pause is gone once resumed): unsent loaded leads, and the next follow-up from `last_step` / `sent_at`. Only overdue follow-ups from days with no sends count, so a missed webhook can't shrink every later day. It rides on the carry the push already passes, so nothing pinned changes.
- **Alternatives rejected:** a one-off manual hold of the push for the first week back (forgotten next time); lowering Instantly's daily limit (it already caps the total; the problem is leads loaded early and going out of order).

## 2026-12-23 — Email Copy: three ways to push
- **Decided (CEO):** Email Copy has three pushes: with an email that asks for confirmation; with an email as an FYI, no confirmation required; with no email and no confirmation (logged as something the admin did). The email draft is written for the chosen one. The comparison with Instantly sits in the wide column between the emails and the Narrative, not in the left column ("3 words in a line", unreadable).
- **Decided (Claude):** one push button with the three choices as a radio group above it, so the email and the button can't disagree; a no-confirmation push records `response.by = "rupert"` and the client's page says Rupert updated it (never "You confirmed"); a first version and the answer to a client's change request still need the client's confirmation; the Narrative and Investor List keep their two buttons.
- **Superseded:** the "Agreed with the client already" link of 2026-12-22 stays only for a version that already waits for the client.

## 2026-12-23 — The comparison is of the editor
- **Decided (CEO):** the flow is: write the emails in the portal, push to Instantly, compare; the comparison only proves that what is seen in the portal is what Instantly holds. Importing from Instantly is a one-off for the current clients, not part of the flow.
- **Why:** after an import, the comparison still used the client-portal version (with the old P.S.), so it showed a difference that was in neither the editor nor Instantly.
- **Decided (Claude):** compare the editor's emails as shown; keep the order portal first, then Instantly (Instantly never holds emails the client's portal doesn't show), with the panel saying so instead of a silent mismatch. Rejected: one button that publishes to the client's portal and Instantly together (a client-facing publish would happen without choosing how to tell the client).

## 2026-12-22 — One calendar function every sending view reads (package 2)
- **Why:** the break rule lived in `isSendDay`, but the War Room week strip, This Week, Weekly Readiness, the Daily Check and the Next Batch cell each decided days themselves, so the strip showed follow-ups going out during the break and the Next Batch cell showed room the push would not use.
- **Decided (Claude):** one rule, `dayStatus`, with one reason per day; `isSendDay` is the same code (checked against the old body on every kind of holds). The week strip's numbers come from one per-contact forecast that reads what waits the way #406's push does, so strip and push agree. "Planned today" (War Room and Day done) counts what waits too, or Jan 4 would have read "0 loaded" in red. Emails due on their own day stay uncapped in the strip (unchanged numbers for a client with nothing held).
- **Test changed, on purpose:** the "no held day, identical numbers" test now gives past contacts their send record and stops its comparison at a federal holiday: with the holds, a holiday's follow-ups move to the next Send Day (they do, in Instantly), which the calendar alone never showed.
- **Alternatives rejected:** patching each view with the break check (four more copies of the rule); moving the week strip onto `upcomingDays` (it needs the queue's rows and lists sending days only); capping emails due on their own day (changes every client's numbers; left as a known gap).
- **Review (Opus):** found the 30-a-day fallback during a break, "Weekend" labels on break days, the closed-window count, a missed past day counted twice, the first-day-back red cell, and the This Week note on an off today; all fixed before the PR. Left as known gaps: see STATUS.md.

## 2026-12-22 — Operations calendar in the War Room (package 3)
- **Decided (Claude):** Monday to Friday only (nothing is ever sent at a weekend); past days show real sends, later days the same forecast as the week strip, told apart by shading; one grid for all clients with a filter per client rather than a row per client under the month (three clients fit in a cell; the filter carries the detail). Read-only: days are changed in This Week. Two months ahead at most: the forecast thins with distance, and day choices are only loaded five weeks ahead.
- **Alternatives rejected:** a seven-column month (two always-empty columns); a stored snapshot (not needed at three clients; the same open item as the Overview's).
- **Ideas offered (2026-12-22), waiting for a CEO go:** an email from the Send Day Guard on a return day nobody resumed; the client's own month on Live Campaign in place of Next 5 Sending Days.

## 2026-12-23 — Instantly panel, made plain
- **Decided (CEO):** the editor shows clearly whether it is saved; under it "Push to Instantly" (no "…") and "Compare With Instantly"; below them only Instantly's emails, by campaign tab like the editor's, as they look. No Rupert column, no second format.
- **Decided (Claude):** Push does its own comparison (one click, one confirmation), so "compare first" is never a precondition; each Instantly email carries a chip naming whether and how it differs from the one above; the word-by-word diff stays only in Weekly Readiness.

## 2026-12-23 — The Calendar controls sending: a day on or off, and a day's own email cap
- **Decided (CEO):** the War Room's Calendar is the main hub and the source of truth for sending: per day and client, on/off and a number of emails; everything else follows it. Go to build and merge given in the same message.
- **Decided (Claude):** one table stays the truth (`send_day_choices`, which every job already read): the Calendar writes the day choice there and a new `cap` column, rather than a second store the jobs would have to learn. The number can only lower the day (never above the Soft Launch pace or 30 a day): raising it would undo the protections the pace exists for. Nothing is sent to Instantly at Save; the Send Day Guard and the evening push apply it, as they do for an off day. This Week stays (same rows, two weeks). Calendar colours (#413): grey no sending, amber Soft Launch, green full pace.
- **Alternatives rejected:** a number that can also raise the day (breaks the Soft Launch and the inbox ceiling); updating Instantly at Save (two writers of one limit); removing This Week (it carries the knock-on notes and locks the Calendar doesn't show).
- **Ideas still waiting for a CEO go:** stop or resume a campaign from the Calendar with the return day as a field (package 4); the return-day nudge email; the client's own month on Live Campaign.
- **Review (Opus) before merge:** found that a field typed for one client could be left in another client's boxes (the form is now keyed by month, client and read), a cap ignored when a campaign is restarted after the guard's run (the restart sets the limit first), follow-ups held by a cap forgotten the next day (they wait now), past caps not read, and an unreadable cap taken for "none". All fixed in the second commit; the rest are STATUS.md's known gaps.


## 2026-12-24 — New engine screen: a guided flow of four steps
- **Why:** the CEO ran Pikiner and could not tell whether it worked or what to press. It had worked: Step 2 was waiting for a confirm.
- **Decision:** the screen shows four steps (the engine's 4–9 as one "List and Plan"), one main button each, later steps locked until the one before is confirmed, a "Do this next" line from `lib/mx/flow.ts`.
- **Gates added:** Build needs steps 1–3 confirmed (it used to build an empty list); Find Again is refused once Step 3 is confirmed; Start Over and Confirm Rounds ask first; Step 3 stays open when none of the rounds sent could be added (it used to lock with nothing written).
- **Removed:** the JSON editor for Step 3 (it could confirm a partial list with no question asked).
- **Rejected:** a separate wizard page per step (more navigation, same information); disabling Confirm Rounds until every company is researched (one company that always fails would block the run, so it asks instead).

## 2026-12-24 — What live matching finds goes into the Funds Database (From Matching)
- **Why:** the CEO ran Pikiner on live (legacy) matching and asked that what it learned not be lost: the new Funds Database has other columns and structure, and nothing carried live matching's records into it after the v13 load.
- **Decision:** a one-way carry-over through the database's own flows (Add a Firm, Add a Contact, Add a Deal): staged, then published by a person. Never a direct insert.
- **CEO rule (24 Dec), replacing Claude's first plan:** nothing incomplete goes in. A fund needs every required field; a round needs its date. The missing value is found first; if it can't be found, the record stays out. (Claude had proposed bringing incomplete funds in marked "needs completing" and rounds in undated; the CEO said no.)
- **CEO (24 Dec):** keep the live-matching FirmID (`RUP-…`) as the fund's ID in the database, so both sides join. New funds added in the portal still get `F` numbers.
- **Decided (Claude):** the lookup uses the existing AI prompts (`fund_db_enrich`, `fdb_deal_research`), no new prompt; a looked-up date is taken only when the round found is the same type and size and fits the year on record; a lead flag on a row naming several rounds is not counted for any of them; an investor held back stays in its round by name; Check runs by itself at Finalize, looking up and sending are a person's click; staging only, Publish stays a person's.
- **Alternatives rejected:** inserting straight into `fdb_*` (skips find-before-create, the change log and Review); writing the looked-up values back into `added_funds` (would change what live matching reads mid-client); auto-publishing at Finalize (rows can't be deleted once published); a default of Equity for financing (a default is not a found value).
- **Review (Fable) before merge:** found nine ways wrong or unlooked-up values could reach staging: "$5 million" read as 5; a piece naming two rounds read as one; "(non-lead)" read as lead; a name before a year read as a month; co-investors put on the wrong round when a company has two of one type; a lookup that never searched the web taken as found; a found date taken with no proof it was this round; investments of unapproved added funds carried by name; a stale CompanyID passed to Add a Deal. Also: two Sends could stage one item twice, Check could overwrite a lookup made meanwhile, and a FirmID could be posted from the Add a Firm form. All fixed in the second commit (the reader is now strict: what it can't read exactly is held), with tests for each rule.
- **Second review (Fable):** two of the nine were still open in a variant (two rounds of one type told apart only by their dates were merged; the firm lookup counted as "searched" when the tool was offered but not used) and the fixes had opened two more (a discarded send left its "who went" list behind, so a re-send was partial; Send used the Check's snapshot, so a fund rejected since could still go). Fixed in the third commit: conflicting dates are held, `searched` means a search ran, a discarded send is forgotten, Send starts with a Check and re-reads approval.

## 2026-12-24 — Required is required (standing rule, CEO)
- **Rule:** nothing enters the Funds Database with a required field empty, by any way in (Add a Firm, an import, From Matching, a bulk load). The missing value is found first; if it can't be found, the record stays out.
- **Already enforced in:** `addFirm` / `addDeal` (`firmMissing`, the date rule) and From Matching (`firmGaps`, `dealGaps`).
- **A stated assumption for one data set is allowed when the CEO sets it** (it is not a silent default): it is written in the record's Source or Notes so it can be told apart from a researched value. First use: the ACA angel-group directory (24 Dec), see STATUS.
- **Fix the same day:** From Matching listed Lucyd (finalized 18 Dec 04:55 UTC, before the v13 load at 16:17 UTC, so already in the database). `CARRY_SINCE` moved to 17:00 UTC.

## 2026-12-24 — A round can't hold one investor twice (bug found at the first From Matching publish)
- **What happened:** publishing Pikiner's 206 batches as v13.11 stopped at the integrity check "Duplicate RoundID + FirmID (or name)": CodeWords' Seed round (R01700) got Illusian twice, once linked (RUP-EE5F5740) and once by name alone. Live matching listed Illusian both as an investor and, under another investor's row, as a co-investor; Add a Deal doesn't link a name to a firm that is only staged, so it kept both.
- **Fix:** `addDeal` now keeps one row per investor by FirmID and by name: a name-only row that matches a linked investor of the same call is dropped (noted).
- **Data:** the one duplicate row (round investor id 4037) has to be removed for v13.11 to finish; a delete in production, so it waits for the CEO's yes.

## 2026-12-25 · 13 deleted articles restored; 14-day change freeze on the public site
- **Decision (CEO):** restore the 13 articles from the Oct 25 consolidation that had Bing AI citations or that Google still shows, at their original URLs and text, and freeze structural changes to the public site until 2027-01-08.
- **Why:** measured loss of AI citations after Oct 25 and Nov 3; a full rewind was rejected because Google impressions are up 84% on the current site.
- **Not decided:** prices on the pricing page; reverting the Nov 3 rewrite of `biggest-venture-capital-firms`.

## 2026-12-25 · Signal and Signal+: LinkedIn outreach as a paid add-on
- **Decision (CEO):** the email package is named Signal ($1,000 a month); Signal+ adds LinkedIn outreach from the client's own LinkedIn account ($1,250 a month, same $250 Setup Fee). The client picks the package on the Statement of Work and again on the Service Order; the monthly invoice follows it. The three live clients get Signal+ at no added cost for as long as they keep paying $1,000, after agreeing to a LinkedIn Addendum and connecting their account; for them LinkedIn applies only to investors not yet emailed.
- **Decision (CEO):** accept that LinkedIn does not permit automation and may restrict a client's account; plain disclosure and the client's acknowledgment are the protection. A restricted account does not change the package or the fee. Provider: Unipile (trial started 2026-12-25).
- **Reverses for outreach:** the earlier "no LinkedIn" positions (newsletter scan, call prep) stay as they are for those features.
- **Flow agreed:** LinkedIn profile and fund check before a contact is sent; already connected to the client = hold email and LinkedIn and flag; email first; connection request 48 hours later with no reply (or on a bounce); one message and one follow-up on acceptance; withdraw after 10 days and try the next person, up to 3 per fund; a reply on either channel stops both. The client approves the people and the LinkedIn text.
- **Decided (Claude):** the choice is a required pick between two options, not a pre-ticked box (the CEO suggested pre-ticked; open); client-facing choice ships switched off until the agreement wording is published; a negotiated fee wins over the package and such a client is not asked.
- **Rejected:** finding LinkedIn profiles by web or Google search (0 confirmed of 49 and 0 of 4 in tests; a paid search API would return the same); HeyReach and Linked API as provider.

## 2026-12-25 · Admin top bar and Clients & Prospects layout
- **Asked (CEO):** menus open on hover; Admin holds Legal (Statement of Work, NDA, Service Order, and the Launch Confirmation if it is a legal document), Newsletter, Agents and Emails as they are; Notify & Nudge out of Activity; no Activity; War Room in the bar; order Clients, War Room, Desk, Notify & Nudge, Admin. On Clients: Active Clients on top, smaller panel titles, Rupert's Turn and Client's Turn columns aligned, no "9 of 12 complete" and no next action for live clients, Matching Only as the last part of Active Clients, and everyone in touch who isn't a client in one Prospects table (name, company, stage, last interaction, comment; one line; a click opens the details; remove, archive, nudge kept).
- **Decided (Claude):** Matching (not mentioned) goes under Admin as a fifth sub-menu, so the bar is exactly the five named. Alternative rejected: leaving Matching in the bar.
- **Decided (Claude):** the Launch Confirmation is a legal document (the client confirms it and its versions are kept like the other three), so it is under Legal.
- **Decided (Claude):** Follow Up Today stays, under Active Clients (CEO decision of 15 Dec that reminders live at the top of this page). Alternative rejected: folding it into the Prospects table only; the table marks those rows "Due" or "No next step" as well.
- **Decided (Claude):** a client signed and paid but not yet live keeps its steps and next action; only live clients show "Live campaign · package".
- **Decided (Claude):** the grouping into Rupert's Turn and Client's Turn is not changed (`nextTurn`), so a live client with an open Live checklist item is still listed under Rupert's Turn. Open question for the CEO: should live clients have a turn at all.
- **Decided (Claude):** the Admin menu is one panel (sub-menu names on the left, the hovered sub-menu beside them) instead of separate fly-outs: the pointer never crosses a gap, the Agents list gets the room to the right, and the same panel works on a phone.

## 2026-12-25 · Follow Up Today folded into Prospects
- **Asked (CEO):** merge Follow Up Today and Prospects into a single table, one line each.
- **Decided (CEO):** one table. Replaces the 15 Dec decision of a separate reminders panel.
- **Decided (Claude):** follow-ups due are sorted to the top and counted in the header, so the reminder isn't lost; a Follow Up column opens the form in one click; the "+1 Week" row button is dropped to keep the line short.

## 2026-12-25 · Active Clients: Live part, one Status column
- **Decided (CEO):** no page title or description on Clients; no hint under Active Clients; live clients have no turn; one Status column instead of Stage and Campaign; a live client's status is Live, or Paused while paused. This answers the open question of the entry above (live clients have no turn).
- **Decided (Claude):** live clients get their own part, "Live", first; parts with no clients are hidden (Rupert's Turn and Client's Turn used to show when empty). Paused means Rupert's pause or the client's stop, not a one-day holiday pause. A client not live yet shows its stage, with the next step on hover; the progress count is gone with the Campaign column. Add Client moved into the Active Clients header.

## 2026-12-25 · LinkedIn lookup: found only on name-spelling links, the rest reviewed by an admin
- **Decision:** a LinkedIn profile read from a fund's website is stored as `found` only when the link's address spells the contact's name and sits on their own card or page. Links tied to a person by position or label go to `needs_review` for an admin.
- **Why:** three review rounds kept finding page layouts where position-based matching gave a contact someone else's profile. A wrong profile means a connection request to the wrong person from the client's account.
- **Rejected:** more layout heuristics (did not converge); auto-accepting positional matches with a "Not them" button only (wrong matches would sit unseen).
- **Also decided:** results live in `linkedin_lookups`, not the Funds Database, so a wrong match cannot spread; the job identifies itself honestly (RupertLookup) like the newsletter reader, not as a desktop browser; LinkedIn is never fetched by this job.

## 2026-12-25 · Profile views are the LinkedIn "opened" (CEO)
- **Decision:** Signal+ reporting will show which contacted investors viewed the client's profile, as the counterpart of email opens.
- **Why and limits:** confirmed on Unipile v2 (`/linkedin/analytics/profile-views`). LinkedIn names only some viewers (1 of 7 on the test account) and gives coarse timing, so it is reported as "at least N viewed", matched on LinkedIn id, with the first-seen day recorded by a daily check.

## 2026-12-27 · Funds Database: Materials (a place for files not yet clean enough)
- **Decision (CEO):** raw files are kept inside the Funds Database (tab Materials), scanned on upload, worked on version by version against a to-do list, audited, and sent to the database in one click when ready. One click = stage and publish. Rows that still fail stay behind as a leftover file. A firm needs 1 contact by default, adjustable per file.
- **Decided (Claude):** columns are mapped once (aliases, then one AI call) and rows are checked by code, not read by AI row by row: a re-scan is free, the same file always gets the same answer, and the 500-record limit of Add › From a File does not apply. The tick is the CEO's; the audit's count is shown beside it and never changes the tick. Type of Firm, Stage, Financing and Region must use values already in the database (the Add form's pick lists; free text was rejected on 2026-12-18). Files live in storage, never in git.
- **Alternatives rejected:** extending Add › From a File (reads every row with AI, keeps nothing between sessions); storing cleaned rows in a table and editing them in the browser (the CEO cleans in Excel); auditing with AI (not repeatable, costs per version).
- **Built in two parts:** part 1 writes nothing to the data tables; Send to Database follows.
- **Ideas offered, awaiting go / no-go:** Fill With AI on a material's missing required fields, saved as a new version (M); Find New Data candidates landing in Materials (M).

## 2026-12-28 · Materials: a different file can't become a version of another (Claude)
- **Decision:** a new version is compared with the one before by its column headers; under half shared (of the narrower one) = refused, with a prompt to add it as its own material; the CEO can confirm it is the same file reshaped.
- **Why:** the CEO asked that files and their to-do lists never blend. Each material was already separate in the data; the only way to mix two was uploading the wrong file as a version.
- **Rejected:** comparing file names (they change between versions); blocking with no override (renaming columns to the database's headers is a normal step).

## 2026-12-28 · Materials: the audit ticks the to-dos it finds done (CEO)
- **Decision (CEO):** when a new version is uploaded, the audit checks the boxes of the to-dos it finds completed and gives a short summary of what the version changed.
- **Replaces** the 2026-12-27 rule that the tick is only the CEO's. Kept from it: a tick made by hand is never changed by the audit; the audit only takes back ticks it made itself.

## 2026-12-28 · Materials: no contact needed to enter the database (CEO)
- **Decision (CEO):** the default number of contacts a firm needs is 0. Complete fund data goes in without a contact; the firm can still be matched; the effort of finding a contact is spent only once a firm is matched.
- **Replaces** the 2026-12-27 default of 1. In line with the 2026-12-18 rule (a firm with no contact goes to the Needs Contacts queue).
- **Not built, by the same reasoning:** a "find the people" chat task and an email-finder step inside Materials.

## 2026-12-29 · Prospect until signed and paid (CEO)
- **Decision (CEO):** a person is a prospect until the Service Order is signed and the Setup Fee is paid; only then a client. Never both. Prospects get the SoW, SO and invoice emails. On Clients & Prospects a client row opens the client page and a prospect row the prospect page.
- **How:** one rule (`lib/relationship.ts`, on `kickoffDate`). The clients row stays the vehicle for the agreements; only labels, lists and links follow the rule. Prospects at Agreements are listed once, under Prospects, and lead to their prospect page.
- **Rejected:** a new status or table for "Agreements" (no schema change needed: signed and paid is already stored); creating the clients row only at signing (the agreements, the login and Stripe all hang on it).
- **Left as before, for the CEO:** test pilots, Matching Only and the sandbox (outside the rule).

## 2026-12-29: Welcome email visibility
- **CEO:** build honest status plus the "not seen" flag; sender stays dori@heyrupert.com.
- **Claude:** proof of receipt is a click, a password set or a sign-in; opens don't count. No age limit on the flag (archive the prospect to clear it).

## 2026-12-28 · Declined: Fill With AI on a material (CEO)
- **Declined:** running the firm lookup over a material's rows that miss required fields and saving the result as a new version. Do not offer again.
- **Still awaiting go / no-go:** Find New Data candidates landing in Materials (M).

## 2026-12-29 · Materials: Send to Database (CEO go)
- **Decision (CEO):** a material that passes its audit is staged and published from its own page in one click; what doesn't pass stays behind as a leftover material.
- **Decided (Claude):** it builds the staged rows from the audit's plan (one `fdb_stage` call per 100 firms) instead of calling Add a Firm once per row: a file of thousands of rows would otherwise need thousands of batches and minutes of round trips, and the audit has already applied the same rules. Deals keep the Add a Deal flow (company, round and investors each found before they are created). Where the file disagrees with a filled field, the database's value is kept by default (CEO can switch a file to Review).
- **Alternatives rejected:** one batch per row (`stageImported` for everything): correct but slow and it floods Staged & Publish; writing straight to the data tables: against the staging rule; a new SQL function for bulk IDs: a migration for a few seconds saved.

## 2026-12-29 — Dedicated Funds tab in the Funds Database
- **Decided (CEO):** a tab for the funds dedicated to a group (LGBTQ+, Black, Latino, women founders…): see them by group, totals overall and per group, add funds by hand with fields from lists, and research them by a click. Yes to the push, the prompt seed and the merge (same day).
- **Decided (Claude):** no new table or column: the tab is a view of Firms' three Mandate columns, so matching and the tab can't disagree; reads are plain SELECTs; research proposes and never stages; a fund already on the list is edited (replaces, logged), a fund new to the list is filled (conflicts go to Review); Find More Funds checks each result against the database before offering Add; one managed prompt for both research calls; a source named without a web search is not kept; inactive funds are listed and marked, merged-away ones left out.
- **Rejected:** a separate list of dedicated funds outside Firms (two sources of truth); a bulk AI run over all firms (paid, still needs the 20-fund cost test and a yes); letting research stage on its own.
- **Ideas offered, not decided:** load the rest of the 22 Dec seed research; a Dedicated badge on Firms; a "last verified" date per mandate.


## 2026-12-29 · Demo client for sales calls
- **Decided (CEO):** a demo inside the real portal, for founders on a sales call, driven by the CEO only (no leave-behind link); real fund names shown; the company, emails, sends, opens, replies and meetings are mock; the mock company is Tallybird; the real setup is run for it (competitors, comparables, matching on the new engine), about $34, without paid contact checks; demo volumes at the size real clients run. Yes to merging #446 and applying `demo_client.sql`.
- **Decided (Claude):** a demo client inside the portal instead of a separate mock page (a mock drifts from the product); a flag of its own on top of test pilot, because test pilots can go live and the nightly jobs include them; two layers of protection (campaign id prefix in `lib/instantly.ts`, and exclusion in every job and sender); a failed read of the flag never holds up a real client (the campaign row decides); demo research may add new investment facts to shared matching data but never change an existing row; seeded rates stay inside what real clients have reached (65% opened, 6% replied).
- **Rejected:** a standalone clickable mock; invented replies under real partners' names (people are shown by role, with a Sample data tag); rates above any real client's; relying on `is_test_pilot` alone.
- **Ideas offered:** a prospect's own top 10 before the call (Matching Only); a demo checklist in the Call Guide; store investor research per fund and reuse it across clients (investor research is about $31 a client at $0.13 a call).
- **Open:** whether Tallybird's New Engine run may publish its researched rounds into the live Funds Database (permanent).

## 2026-12-30 · New engine: the list is planned against the service (CEO)
- **Trigger:** Argentl's first full run gave 281 funds, 193 with a contact: 18 sending days. Half came from lookalikes and co-investors, but each source fund could bring only its top 5 of each, out of 10 read, out of 20 stored.
- **Decided (CEO):** no count caps anywhere in matching ("if you limit by number that's a mistake": a busy vertical has many funds to reach). Lookalikes are taken by score. A profile-match tier is added. The build step gets a slider, a Recalculate button and the length of the campaign in weeks and months (5 days a week, 4.3 weeks a month, 15 a day for 10 sending days then 30, one follow-up), counting the contacts we have and assuming one is found for each fund without one. No need to find contacts before matching: the fund is needed for matching, contacts are found when its sending day is near. The engine must connect to the plan and the service, not stand alone.
- **Decided (CEO), then changed by the data:** the CEO asked for "top 50%" of lookalikes and a rewrite of the stored table without its cap of 20. Scoring every pair showed a percentage has no stable meaning without a cap: top 50% of pairs above 0.2 is 5,405 funds for Argentl, top 50% of pairs at 0.5 and above is 76. The CEO then asked for a slider on "similarity score or % or whatever makes sense".
- **Decided (Claude):** the slider is a similarity score (default 0.5, range 0.3 to 0.8), with the fund count and campaign length shown for it and for other settings, and a "months live" box that picks the setting. Lookalikes are computed live at build time instead of read from `fdb_firm_similarity` (11 seconds for every pair in the database; a build needs about 260 funds' worth), so storage never limits matching. The stored table is left at top 20: rewriting it is no longer needed for matching and would add about 55 MB on a free plan at 319 of 500 MB. Co-investors: 2 or more shared rounds, no cap (one shared round with no cap would let in every co-investor of every fund). Profile matches need positive evidence (stated stage, sector and geography all fit) and are always Wave 4. Plan months are months of service, not calendar months (a start on 30 Dec made "Month 1" one day long).
- **Rejected:** a percentage slider (above); storing every pair above 0.4 (1.7 million rows: over the free plan and over Excel's row limit for the workbook tab); keeping a "minimum top 20" floor (CEO: no minimum); a separate planner page (the plan belongs where the list is built).
- **Ideas offered:** a find-a-contact step in Weekly Readiness and the nightly cycle for funds due to send with none (paid lookups; awaiting yes); near-name review of investors in Step 3; filter non-investors ("previous investors") out of round research.
- **Not done / open:** the hand-off from the new engine to copywriting and outreach (needs CEO yes); the five Step 3 retry bugs (STATUS, New matching engine); the research window is 5 years, so HighRadius's March 2021 Series C and Chaser's 2019 round were not found (CEO: leave it).

## 2026-12-30 · New engine: the current plan and the live campaign (CEO)
- **Found:** Argentl's legacy plan has 278 funds, 111 emailed. Last night's new list (281, old caps) held 69 of them, and 32 funds the campaign had already emailed: the engine knew nothing of live sending.
- **Decided (CEO):** the legacy list is the 278 planned funds, not the 1,227 roster. A checkbox keeps the planned funds not emailed yet on the new list, counted by Recalculate. The screen shows how much of the old list the new one covers.
- **Decided (Claude):** funds already emailed or queued are kept off the list always, not as a choice (emailing a fund twice as if new is a mistake); they stay sources, because the evidence holds. A carried-over fund the engine did not find goes after Wave 3 and before the profile matches, keeps the old plan's order, and skips this engine's stage and geography filters (legacy matching chose it) but not exclusions or conflicts. The comparison counts the engine's own findings, so it reads the same with the box ticked or not. The carry-over is on by default.
- **Idea accepted in principle (CEO), not built:** a view the client can flip through in the portal showing the method step by step (profile, comparables, rounds, lookalikes and the similarity used, the numbers at each step), in the style of the investor-list summaries deck. To be planned once a run is built under the new rules.

## 2026-12-30 · New engine: stated specialists, the vertical rule, busy co-investors (CEO)
- **Found:** for Argentl, Bonfire Ventures was not on the new list. It states Fintech as a vertical, but its sectors read Software / IT Services, so the sector check failed before the vertical was read; and none of its deals (Branch, Credit Key, Cube) is in the database. The list's top seven funds had no deal in a comparable: all were co-investors of Y Combinator in two or three rounds.
- **Decided (CEO yes to changes 1 to 3, as a preview):** a stated vertical passes the sector check; profile matches that state the client's vertical among few verticals go to Wave 3 ahead of the carried-over funds; co-investor links to a fund that is in many rounds count for less.
- **Decided (Claude):** `focusMax` 4 and `coinvestorBusy` 6 as first values (the database's 90th percentile is 6 rounds per fund; Y Combinator has 27, a16z 40). Stated verticals are read beside the verticals from deals for this rule only; the fit used to score lookalikes and co-investors is unchanged. Specialists stay behind every fund with a link to a comparable: an order by way instead of by score would have re-cut Waves 1 and 2 (a list of about 210 ranked funds would have become one of about 500).
- **Rejected:** a second sector on the client (the vertical rule covers the case without a new field); removing busy sources' co-investors (weight never removes).
- **Open (needs CEO, costs money):** researching the recent deals of specialist funds that have none on record (about $0.13 a fund), so that a fund like Bonfire reaches Wave 1 on evidence.

## 2026-12-31 · New engine: tightening after the first rebuilds on mx-4 (CEO)
- **Method (CEO):** one case at a time: a fund that should be on the list and is not (or sits too low), the reason, the rule change, a rebuild, then a fund-by-fund comparison with the list before: is the case fixed by this change, and is every fund that arrived or moved up a good one. The CEO's lists of ten funds for Argentl and for Dex World are the answer keys ("not what they expect, what is correct"). Aegis360 is left alone: its list was shaped by hand with the founder.
- **Decided (CEO yes):** only a stated vertical passes the sector check; a co-investor way is capped; no specialists for a broad vertical. Merge, then stop for the day.
- **Decided (Claude):** the cap at 0.6 and the list of broad verticals, as first values. Lookalike ways left uncapped: capping them reorders the top of Argentl's list, which the CEO has not looked at.
- **Corrected:** on 30 Dec Claude let a deal on record in the vertical pass the sector check, against the reviewer's note. The rebuild showed 25 wrong arrivals; reversed.
- **Open:** the customer's industry on the client profile (the fundamental change for Dex World); researching the deals of specialist funds with none on record (about $47 for Argentl's 359; CEO: wait); adding RezTechFund, Cultivate Next, Wedbush Ventures, ScOp Venture Capital and Aventura Capital to the Funds Database.


## 2026-12-31 · Replies: Dismiss (CEO)
- **Trigger (CEO):** 97212 Ventures answered Dex World's email by adding the sender to its newsletter; the newsletter landed in Replies as a reply waiting for review. Nothing to label, tell the client or put in the portal.
- **Decided (CEO):** a one-click Dismiss on the reply; a dismissed reply leaves Replies.
- **Decided (Claude):** a button at the top right of the card, not a label in the dropdown (a label would still leave the reply waiting and counted). Dismiss reuses `withheld` + `not_investor`, so no migration; it also un-counts the reply and frees the fund's other contacts, since a newsletter is not the fund answering. No confirmation box; Take Back under All replies is the undo.
- **Rejected:** deleting the row (a retried webhook delivery would save and alert again; the unique email id is what stops that).
