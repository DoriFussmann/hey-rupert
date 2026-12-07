// The client's "new in your Investor Inbox" email: when it goes, and its wording. Pure module (tests
// in reply-notify.test.ts); the sending is in reply-notify-server.ts.

/** The email goes at 5pm Eastern (the cron runs at 22:00 UTC: 5pm in winter, 6pm in summer). */
export const DIGEST_TIME_ZONE = "America/New_York";
export const DIGEST_HOUR = 17;

/** Whether it is 5pm Eastern or later, so a client's held email may go as soon as their queue is clear. */
export function isAfterDigestTime(now: Date = new Date()) {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: DIGEST_TIME_ZONE, hour: "numeric", hourCycle: "h23" }).format(now));
  return hour >= DIGEST_HOUR;
}

/** The calendar day in Eastern time, e.g. "2026-12-07". */
export function easternDay(at: Date | string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: DIGEST_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

export type DigestStatus = "nothing" | "held" | "scheduled" | "due" | "off";

/**
 * Where a client's email stands. `nothing`: no reply passed to their Investor Inbox since the last
 * email. `held`: there is, but replies still wait for Rupert. `scheduled`: it goes at 5pm Eastern.
 * `due`: past 5pm with nothing waiting, so it goes now. `off`: the email is switched off.
 */
export function digestStatus(input: { enabled: boolean; toSend: number; pending: number; now?: Date }): DigestStatus {
  if (input.toSend === 0) return "nothing";
  if (!input.enabled) return "off";
  if (input.pending > 0) return "held";
  return isAfterDigestTime(input.now) ? "due" : "scheduled";
}

export type DigestReply = { investor: string; fund: string; label: string };

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const count = (n: number) => NUMBERS[n] ?? String(n);

/** The fill-ins of the email: who replied, and how many other replies were filed. */
export function digestValues(replies: DigestReply[], otherCount: number) {
  const n = replies.length;
  return {
    reply_intro: n === 1 ? "One investor replied, and Rupert has reviewed it:" : `${count(n)} investors replied, and Rupert has reviewed them:`,
    reply_list: replies.map((r) => `- ${[r.investor, r.fund].filter(Boolean).join(", ")}${r.label ? ` (${r.label})` : ""}`).join("\n"),
    other_line:
      otherCount > 0
        ? `Also ${count(otherCount).toLowerCase()} other ${otherCount === 1 ? "reply" : "replies"} (automatic replies, opt-outs and the like), under Other Replies.`
        : "",
  };
}
