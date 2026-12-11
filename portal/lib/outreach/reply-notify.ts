// The client's "new in your Investor Inbox" email: when it goes, and its wording. Pure module (tests
// in reply-notify.test.ts); the sending is in reply-notify-server.ts.

/** The email goes once a day: the cron runs at 01:00 UTC, 5pm Pacific in winter (6pm in summer; Vercel has no time zones). */
export const DIGEST_LABEL = "5pm PT";

export type DigestStatus = "nothing" | "scheduled" | "off";

/**
 * Where a client's email stands. `nothing`: no reply passed to their Investor Inbox since the last
 * email. `scheduled`: there is, and it goes at the next daily run. `off`: the email is switched off.
 * Replies still waiting for Rupert don't hold it: the run takes what he has passed by then.
 */
export function digestStatus(input: { enabled: boolean; toSend: number }): DigestStatus {
  if (input.toSend === 0) return "nothing";
  return input.enabled ? "scheduled" : "off";
}

/** The panel's one line for a client: "goes at 5pm PT · 2 released", "nothing new" or "off". */
export function digestStatusText(status: DigestStatus, toSend: number) {
  if (status === "nothing") return "Nothing new";
  if (status === "off") return `Off · ${toSend} released, not emailed`;
  return `Goes at ${DIGEST_LABEL} · ${toSend} released`;
}

/** The note on the client's Desk that goes with the email. */
export const DESK_NOTICE_TITLE = "New replies in your Investor Inbox";
export const DESK_INBOX_PATH = "/portal/live-campaign?view=inbox";

export function deskNoticeBody(count: number) {
  return `${count === 1 ? "One new reply was" : `${count} new replies were`} passed to your Investor Inbox. Each has Rupert's recommendation and a suggested answer.`;
}

/** Stable key of one day's notice (the claim time of the run that sent it), so it is never recorded twice. */
export function deskNoticeRef(clientId: string, claimedAt: string) {
  return `investor-replies:${clientId}:${claimedAt}`;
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
