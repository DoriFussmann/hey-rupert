# STATUS — hey-rupert

Maintained by Claude at the end of every working session. Framework: "Operating Framework" doc in the Night Ventures Claude project.
Last updated: 2026-12-03 (Live Campaign page: one page with a toggle; Newsletter: first live draft and its fixes).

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
- `portal/vercel.json` has 8 crons (reminders, site-check, outreach, daily-summary, prospects, holidays, presend twice a day), authenticated with `CRON_SECRET`.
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
- **Web & Hunter Check** (nightly pre-send, `lib/outreach/presend*.ts`): Web first (a page shows the exact address, and the person is still at the fund), then Hunter. Hunter "valid" passes only if the address follows the firm's format; if the format differs, Hunter's lookup runs in the firm's format, otherwise the contact is Swapped. Data on Dec 2: valid + format differs bounced 2 of 4; every other pass, 0 of 55.
- **Swapped** (the term used everywhere): the next contact at the same fund takes the failed or bounced contact's *position* (it becomes the fund's first contact and goes first in the queue).
- **Bounce** (`bounce-server.ts`): the webhook kicks `/api/cron/presend?client=&swap=1`. That claims the bounce, then:
  - a first-email bounce gets Hunter's lookup; a new address is checked again and sent first in the next batch, and the fund database is corrected for every client;
  - otherwise it Swaps (a follow-up bounce, or a corrected address that bounces too, Swaps directly);
  - then it checks the Swap and pushes only Swaps, the same day if ≥60 min remain in the window and the day has room.
  The nightly run retries claims older than 15 minutes.
- `SAME_DAY_SWAP_OVER_CAP` (`live.ts`), **on** (CEO, 2026-12-02): a bounce doesn't count toward the day's cap. Each bounce that day raises Instantly's campaign and inbox limits by one (the evening push resets them), so the Swap goes out that afternoon and the day reaches its declared number of delivered emails.
- Fund-database address corrections (`contact_corrections.email`, unflagged) apply to every client's unsent rows (`applyAddressCorrections`), including at the start of each nightly check.
- Client view: bounces are not red, show the fund only, and use calm wording ("Bounced · Swapped"). The Day Summary card on `/portal/live-campaign` is the current sending day only (no period toggle); Campaign Analytics keeps the presets.

## Client Live Campaign page (2026-12-03)
- `/portal/live-campaign` is the whole live view. Order: title with a toggle on the right (Campaign Analytics, Investor Inbox, Engagement Tracker; `?view=analytics|inbox|tracker`, default analytics), the green Live banner, the chosen view, Day Summary, Next 5 Sending Days, Stop card.
- `/portal/campaigns`, `/portal/inbox`, `/portal/pipeline` redirect to it (range and tier carried over). The checklist ("0 of 3 complete") is gone from the page; `LIVE_ITEMS` still feeds the nav and admin progress.
- Numbers on this page are Inter (a wrapper overrides `.font-mono`); admin pages keep IBM Plex Mono.
- Code: `components/live-view-toggle.tsx`, `components/pipeline-board.tsx`, `components/day-summary-card.tsx`.

## Day done email (since 2026-12-02)
- One email per live client per day: "Day done · <client> · X of Y delivered · All well / Needs a look".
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
- **Lessons from the first live draft, now in the code:** today's date goes with each AI request and "this week" about an older source is ruled out; the target keyword must not be the topic of an existing site article (`keywordOverlap` adds a note when it is); LinkedIn posts are short paragraphs; a page's `<article>` or `<main>` is read without the menus around it; a link that gave fewer than 1,200 words gets a note with the count.

## Open work
- Newsletter: the draft has no check against the existing articles' real target keywords (only their titles and addresses, from the RSS feed). TNV's publish step has a proper overlap check.
- Newsletter, known gap: Suggest Angles and Write the Draft write back the sources they loaded, so sources saved in another tab during a run are overwritten.
- Newsletter scan, known gaps: two scans at once (two tabs) can save the same ideas twice; undated posts always count as recent; used and dismissed idea titles are not sent to the AI, so it can propose them again from a new link.
- Newsletter, next packages: (4) Send: preview, test send, recipient list with tags (client, onboarding, prospect, subscriber), unsubscribe, schedule, stats, feedback, Wednesday reminder email to the admin; (5) Publish the article to `site/src/content/articles/`, a `/newsletter` page and a subscribe form with a confirmation email.
- Newsletter, waiting on the CEO (asked 2026-12-03): three public endpoints (subscribe, unsubscribe, feedback) in `lib/public-paths.ts`; a GitHub token and an OpenAI key in the portal's Vercel env; whether the first issue goes to all 14 addresses (12 active clients, 2 prospects).
- Newsletter ideas accepted for later: none yet. Offered 2026-12-03: a subscribe box at the end of every article; a newsletter opt-in on the call booking form.
- War Room: confirm it signed in on production. Then, as clients grow, a snapshot table filled by a cron so the page doesn't recompute every client on each load.
- Suspected, not confirmed: `upcomingDays` (`presend.ts`, the client's "next five sending days") dates a contact's first email by the day it was added, so a contact added by the evening push shows a day early, and its follow-up too. The War Room uses `firstEmailDay` instead.
- Legal templates (Service Order 4.2 and package line, Statement of Work, Launch Confirmation) still say "up to 30 emails". Replacement wording has been drafted; the CEO publishes it as new versions in admin.
- Analytics: when a corrected address bounces too, the record no longer lists the first address, so that first bounce event isn't tied to the fund.
