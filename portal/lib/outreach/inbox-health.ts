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

export type InboxState = "connected" | "down" | "not_active" | "unchecked";

export type InboxLine = {
  client: string;
  inbox: string;
  state: InboxState;
  /** Down: whether the client was emailed how to reconnect it in this run. */
  clientEmailed?: boolean;
  /** Unchecked: why Instantly couldn't be asked. Not active: its status. */
  detail?: string;
};

/** How one checked inbox reads: Active (1) is connected; negative is down; anything else isn't active. */
export function inboxState(status: number | null | undefined): InboxState {
  if (inboxDown(status)) return "down";
  return status === 1 ? "connected" : "not_active";
}

const inboxes = (n: number) => `${n} ${n === 1 ? "inbox" : "inboxes"}`;

/**
 * The admin's daily email from the inbox check: one subject line that says whether all is well, and a
 * line per inbox. Nothing to check: no email (null).
 */
export function inboxSummary(lines: InboxLine[]): { subject: string; body: string } | null {
  if (lines.length === 0) return null;
  const count = (state: InboxState) => lines.filter((l) => l.state === state).length;
  const down = count("down");
  const notActive = count("not_active");
  const unchecked = count("unchecked");
  const problems = down + notActive + unchecked;
  let subject: string;
  if (problems === 0) {
    subject = `Inbox check · all ${inboxes(lines.length)} connected`;
  } else {
    const parts = [down ? `${down} down` : "", notActive ? `${notActive} not active` : "", unchecked ? `${unchecked} not checked` : ""].filter(Boolean);
    subject = `Inbox check · ${parts.join(", ")} of ${inboxes(lines.length)}`;
  }
  const text = (l: InboxLine) => {
    if (l.state === "connected") return "connected";
    if (l.state === "down") return `DOWN${l.clientEmailed ? " (client emailed how to reconnect)" : " (client already told, or not emailed)"}`;
    if (l.state === "not_active") return `not active${l.detail ? ` (${l.detail})` : ""}`;
    return `not checked${l.detail ? ` (${l.detail})` : ""}`;
  };
  const order: InboxState[] = ["down", "unchecked", "not_active", "connected"];
  const sorted = [...lines].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.client.localeCompare(b.client));
  return { subject, body: sorted.map((l) => `${l.client || "Unnamed client"} → ${l.inbox}: ${text(l)}`).join("\n") };
}
