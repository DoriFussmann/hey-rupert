// A client's sending inbox that stopped working in Instantly: how the portal
// reads its status, and when the client is told. Pure module.

/**
 * The inbox can't send: Instantly reports an error for it (a negative status:
 * the sign-in was revoked or the mailbox refuses the connection), or no longer
 * has it. A paused or never-checked inbox is not "down".
 */
export function inboxDown(status: number | null | undefined) {
  return typeof status === "number" && status < 0;
}

/**
 * The client is emailed once per outage: when the inbox is down and no
 * "reconnect" email went out since it was last connected.
 */
export function shouldEmailClient(input: { status: number | null; connectedAt: string | null; lastEmailAt: string | null }) {
  if (!inboxDown(input.status)) return false;
  if (!input.lastEmailAt) return true;
  if (!input.connectedAt) return false;
  return Date.parse(input.lastEmailAt) < Date.parse(input.connectedAt);
}

/** Why Rupert can't add leads or activate: the inbox, in his words. */
export function inboxBlockText(email: string, status: number | null) {
  if (inboxDown(status)) {
    return `The sending inbox ${email} is disconnected in Instantly (error ${status}). Nothing can be sent from it. The client has to reconnect it on their Go Live page; they are emailed about it.`;
  }
  if (status === 2) return `The sending inbox ${email} is paused in Instantly. Resume it there, then try again.`;
  return `The sending inbox ${email} isn't active in Instantly (status ${status ?? "unknown"}). Check it in Instantly, then try again.`;
}
