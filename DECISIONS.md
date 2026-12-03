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
