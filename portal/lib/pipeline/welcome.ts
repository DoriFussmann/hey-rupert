// What happened to the welcome email, per person, for the Sales Pipeline's
// Onboarding Link Sent rows. Pure module (no imports): tested directly.

export type WelcomeLogRow = {
  client_id: string;
  recipients: string[];
  created_at: string;
  delivered_at: string | null;
  open_count: number;
  last_opened_at: string | null;
  click_count: number;
  first_clicked_at: string | null;
  bounced_at: string | null;
};

/** The furthest point the newest welcome email to one address has reached. */
export type WelcomeState = "sent" | "delivered" | "opened" | "clicked" | "bounced";

/** What the person did with their login. Null dates: not yet. */
export type WelcomeAccess = { passwordSet: string | null; lastSignIn: string | null; linkExpires: string | null };

/** The key of one person in an access map. */
export const accessKey = (clientId: string, email: string) => `${clientId}\n${email.trim().toLowerCase()}`;

export type WelcomeLine = {
  email: string;
  state: WelcomeState;
  /** Each step on its own, for the check marks. A click counts as opened too: nobody clicks an unopened email. */
  delivered: boolean;
  opened: boolean;
  clicked: boolean;
  /** Times opened (0 when not opened, or when opens could not be counted). */
  opens: number;
  /** When it reached that point (ISO). */
  at: string;
  /** A link clicked in any welcome sent to this address, an earlier one included. */
  everClicked: boolean;
  /** When that newest email went (ISO). */
  sentAt: string;
  /** Null when the logins couldn't be read: unknown, not "no". */
  access: WelcomeAccess | null;
};

function stateOf(row: WelcomeLogRow): { state: WelcomeState; at: string } {
  if (row.bounced_at) return { state: "bounced", at: row.bounced_at };
  if (row.click_count > 0 && row.first_clicked_at) return { state: "clicked", at: row.first_clicked_at };
  if (row.open_count > 0 && row.last_opened_at) return { state: "opened", at: row.last_opened_at };
  if (row.delivered_at) return { state: "delivered", at: row.delivered_at };
  return { state: "sent", at: row.created_at };
}

/**
 * Client id → one line per address that was sent a welcome email, from that
 * address's newest email (a welcome sent again replaces the earlier one).
 * Lines keep the order people were first written to: the signer first.
 */
export function welcomeLines(rows: WelcomeLogRow[], access: Map<string, WelcomeAccess> | null = null): Record<string, WelcomeLine[]> {
  const newest = new Map<string, WelcomeLogRow>();
  const first = new Map<string, string>();
  const everClicked = new Set<string>();
  for (const row of rows) {
    for (const address of row.recipients ?? []) {
      const email = String(address).trim().toLowerCase();
      if (!email) continue;
      const key = `${row.client_id}\n${email}`;
      if (row.click_count > 0) everClicked.add(key);
      const seen = newest.get(key);
      if (!seen || row.created_at > seen.created_at) newest.set(key, row);
      const started = first.get(key);
      if (!started || row.created_at < started) first.set(key, row.created_at);
    }
  }
  const out: Record<string, WelcomeLine[]> = {};
  const keys = Array.from(newest.keys()).sort((a, b) => first.get(a)!.localeCompare(first.get(b)!) || a.localeCompare(b));
  for (const key of keys) {
    // No entry in a map that was read: a removed colleague or an old address, no longer anyone's login.
    if (access && !access.has(key)) continue;
    const row = newest.get(key)!;
    const email = key.slice(key.indexOf("\n") + 1);
    const clicked = row.click_count > 0 && Boolean(row.first_clicked_at);
    const opened = clicked || (row.open_count > 0 && Boolean(row.last_opened_at));
    (out[row.client_id] ??= []).push({
      email,
      delivered: !row.bounced_at && (Boolean(row.delivered_at) || opened),
      opened: !row.bounced_at && opened,
      clicked: !row.bounced_at && clicked,
      opens: row.open_count,
      sentAt: row.created_at,
      access: access?.get(key) ?? null,
      everClicked: everClicked.has(key),
      ...stateOf(row),
    });
  }
  return out;
}

export const WELCOME_STATE_LABEL: Record<WelcomeState, string> = {
  sent: "Sent",
  delivered: "Accepted by their server, not opened",
  opened: "Opened",
  clicked: "Clicked the link",
  bounced: "Bounced",
};

/** "Opened 3×", "Clicked the link", "Accepted by their server, not opened". */
export function welcomeText(line: WelcomeLine) {
  if (line.state === "opened" && line.opens > 1) return `Opened ${line.opens}×`;
  return WELCOME_STATE_LABEL[line.state];
}
