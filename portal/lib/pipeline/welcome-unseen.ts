// Welcome emails with no sign the person saw them: no click, no password set and no sign-in two
// business days after it went. For the evening email. Pure module: tested directly.

import { addDays } from "../outreach/live.ts";
import { isBusinessDay } from "../outreach/presend.ts";
import type { WelcomeLine } from "./welcome.ts";

export const UNSEEN_BUSINESS_DAYS = 2;

export type Unseen = {
  text: string;
  /** Raised for the first time today. */
  isNew: boolean;
};

/** Business days after `from` up to and including `to` (YYYY-MM-DD). */
export function businessDaysAfter(from: string, to: string) {
  let n = 0;
  for (let day = addDays(from, 1); day <= to; day = addDays(day, 1)) if (isBusinessDay(day)) n += 1;
  return n;
}

const SHORT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" });
const EASTERN_DAY = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "America/New_York" });
const dayOf = (iso: string) => EASTERN_DAY.format(new Date(iso));

/**
 * One line per person to chase. A bounced email is listed too. A person whose logins couldn't be
 * read is left out (unknown is not "no"). `today` is the Eastern day.
 */
export function unseenWelcomes(clients: { company: string; lines: WelcomeLine[] }[], today: string, now: number): Unseen[] {
  const out: Unseen[] = [];
  for (const client of clients) {
    for (const line of client.lines) {
      const access = line.access;
      if (!access || line.everClicked || access.passwordSet || access.lastSignIn) continue;
      const age = businessDaysAfter(dayOf(line.sentAt), today);
      if (age < UNSEEN_BUSINESS_DAYS) continue;
      const what = line.state === "bounced" ? "bounced" : "no click or sign-in";
      const expires = access.linkExpires
        ? `; set-password link ${Date.parse(access.linkExpires) <= now ? "expired" : "expires"} ${SHORT.format(new Date(access.linkExpires))}`
        : "";
      out.push({
        text: `${client.company} · ${line.email}: ${what} since ${SHORT.format(new Date(line.sentAt))}${expires}.`,
        isNew: age === UNSEEN_BUSINESS_DAYS && isBusinessDay(today),
      });
    }
  }
  return out;
}
