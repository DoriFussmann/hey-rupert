// After a bounce: what Rupert does with the contact. Pure module (bounce-server.ts acts on it).
//
// Every address passes the Web & Hunter Check before it is sent (presend.ts): Web first (a page
// shows this exact address, and the person is still at the fund); if Web doesn't confirm it,
// Hunter (the mailbox accepts mail and the address follows the firm's format). A few still
// bounce. When one does:
//   1. Hunter looks the person up at the fund's domain. A different address Hunter rates valid
//      goes back in line, first in the next batch, and the fund database is corrected for every
//      client.
//   2. Otherwise the next contact at the same fund is Swapped in: it takes the bounced contact's
//      place (first at that fund), is checked at once, and goes out the same day when the day
//      has room, else first thing in the next morning's batch.

import type { CheckSteps } from "../match/verify.ts";

export type BounceRecord = {
  /** The address that bounced. */
  email: string;
  at: string;
  /** new_address: a corrected address goes back in line. removed: Swapped (or no one left at the fund). */
  action: "new_address" | "removed";
  new_email?: string;
  /** The Swapped contact's name (Rupert's views only; the client sees "another partner at the fund"). */
  replaced_by?: string;
  /** How the bounced address had passed the Web & Hunter Check, in words. */
  passed?: string;
  /** While a run handles it (note CLAIM_NOTE): when it was claimed, and the record it replaced. */
  claimed_at?: string;
  /** The fund's mail server rejects this inbox (domainRejectsInbox): no Swap, the fund is set aside. */
  blocked?: boolean;
  prev_action?: "new_address" | "removed";
  note: string;
};

/** A claim this old belongs to a run that died: the nightly run may take it over. */
export const STALE_CLAIM_MS = 15 * 60 * 1000;

/**
 * Whether a bounced contact still needs Rupert's handling: no record yet, or it went back in line
 * with a new address and that address bounced too (then it is Swapped, without another lookup).
 */
export function needsRecovery(
  m: { bounced_at?: string | null; bounce?: BounceRecord | null; person: { email: string } },
  options: { retryStale?: boolean } = {},
) {
  if (!m.bounced_at) return false;
  if (!m.bounce) return true;
  // A claim whose run died before finishing (the nightly run retries it).
  if (options.retryStale && m.bounce.note === CLAIM_NOTE) {
    const claimed = Date.parse(m.bounce.claimed_at ?? "");
    return !Number.isFinite(claimed) || Date.now() - claimed > STALE_CLAIM_MS;
  }
  return m.bounce.action === "new_address" && (m.bounce.new_email ?? "").trim().toLowerCase() === m.person.email.trim().toLowerCase();
}

/** Bounces at one domain, with nothing ever delivered there, before Rupert treats it as rejecting this inbox. */
export const DOMAIN_BLOCK_BOUNCES = 2;

/** More bounces than this in one day for one client: no more same-day Swaps (they wait for the next morning). */
export const SAME_DAY_SWAP_BOUNCE_LIMIT = 3;

/**
 * The fund's mail server rejects mail from this client's inbox: at least DOMAIN_BLOCK_BOUNCES bounces
 * at the domain and not one email there opened or replied to. Then no Swap goes there: it would
 * bounce too (two funds did this on Dec 3, 2026: 22 bounces in a row). Checked per client, since a
 * block is against the sender.
 */
export function domainRejectsInbox(
  messages: { person: { email: string }; bounced_at?: string | null; bounce?: BounceRecord | null; opened_at?: string | null; replied_at?: string | null }[],
  domain: string,
) {
  const d = domain.trim().toLowerCase();
  if (!d) return false;
  const at = (email: string | undefined) => domainOf(email ?? "") === d;
  let bounces = 0;
  for (const m of messages) {
    const here = at(m.person.email) || at(m.bounce?.email);
    if (!here) continue;
    if (m.opened_at || m.replied_at) return false;
    if (m.bounced_at || m.bounce) bounces += 1;
  }
  return bounces >= DOMAIN_BLOCK_BOUNCES;
}

/** The note on a bounce record while one run is handling it. */
export const CLAIM_NOTE = "Being handled.";

/** The term, used the same way everywhere. */
export const CHECK_NAME = "Web & Hunter Check";

/**
 * Hunter rated the mailbox valid, but no page showed the address and the firm's other published
 * addresses use a different format. These bounce far more than any other pass, so they are not a
 * pass on their own: Hunter looks up the address in the firm's format first.
 */
export function validButFormatDiffers(steps: CheckSteps | null | undefined) {
  const role = steps?.role?.result;
  if (role === "left_firm" || role === "role_changed") return false;
  return Boolean(steps && steps.public?.result !== "found" && steps.mailbox?.result === "valid" && steps.pattern?.result === "differs");
}

/** How an address passed the Web & Hunter Check, from the check's steps (or the verdict note when it passed on earlier proof). */
export function passedText(steps: CheckSteps | null | undefined, note?: string | null) {
  if (steps?.public?.result === "found") return "Web: a page shows this exact address for this person.";
  const mailbox = steps?.mailbox?.result;
  if (mailbox) {
    const web = steps?.public ? "Web: no page showed this address. " : "";
    const format =
      steps?.pattern?.result === "matches"
        ? "the address follows the firm's format"
        : steps?.pattern?.result === "differs"
          ? "the firm's other addresses use a different format"
          : "the firm's format wasn't known";
    return `${web}Hunter: mailbox ${mailbox.replace("_", " ")}; ${format}.`;
  }
  return note?.trim() ? `Earlier proof: ${note.trim()}` : "No check on record.";
}

const HONORIFIC = /^(?:mr|mrs|ms|miss|mx|dr|prof|sir)\.?\s+/i;

/** First and last name for Hunter's finder, without "Mr." and the like. */
export function splitName(name: string, firstName?: string | null): { first: string; last: string } {
  const parts = name.replace(HONORIFIC, "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const first = (firstName ?? "").replace(HONORIFIC, "").trim() || parts[0] || "";
  const last = parts.length > 1 ? parts[parts.length - 1].replace(/[.,]$/, "") : "";
  return { first, last };
}

/** The domain an address is at. */
export function domainOf(email: string) {
  return email.trim().toLowerCase().split("@")[1] ?? "";
}

/** A Hunter result worth sending to again: a different address Hunter's verifier rates valid. */
export function usableNewAddress(bounced: string, found: string | null, status: string | null) {
  if (!found) return false;
  if (found.trim().toLowerCase() === bounced.trim().toLowerCase()) return false;
  return status === "valid";
}

/** Fund database corrections: the address to use for a contact whose original address is `email`. */
export type AddressCorrection = { firm_id: string; email_key: string; email: string };

/**
 * Which unsent campaign contacts should take a corrected address: same fund, still on the old
 * address. Returns [message id, new address] pairs.
 */
export function correctionsToApply(
  messages: { id: string; firm_id: string; pushed_at?: string | null; person: { email: string } }[],
  corrections: AddressCorrection[],
): [string, string][] {
  const byKey = new Map(corrections.filter((c) => c.email).map((c) => [`${c.firm_id}|${c.email_key.trim().toLowerCase()}`, c.email.trim()]));
  const out: [string, string][] = [];
  for (const m of messages) {
    if (m.pushed_at) continue;
    const current = m.person.email.trim().toLowerCase();
    const next = byKey.get(`${m.firm_id}|${current}`);
    if (next && next.toLowerCase() !== current) out.push([m.id, next]);
  }
  return out;
}

/**
 * The Comments cell for a bounced contact. Rupert (`people`) sees names; the client sees the fund
 * only, in calm words: it happens, and it's handled.
 */
export function bounceComment(bounce: BounceRecord | null | undefined, options: { people?: boolean; fund?: string } = {}) {
  if (!bounce) return "";
  if (bounce.note === CLAIM_NOTE) return "Rupert is on it.";
  const people = options.people ?? false;
  const fund = options.fund?.trim() || "the fund";
  const checked = bounce.passed && !/^No check on record/.test(bounce.passed) ? `Passed the ${CHECK_NAME}. ` : "";
  if (bounce.action === "new_address") {
    return people ? `New address found (${bounce.new_email}); first in the next batch.` : `${checked}A corrected address goes out next.`;
  }
  if (bounce.replaced_by) {
    return people ? `Swapped: ${bounce.replaced_by}.` : `${checked}Swapped with another partner at ${fund}.`;
  }
  if (bounce.blocked) {
    return people ? `${fund}'s mail server rejects this inbox: no more emails there.` : `${fund}'s mail server isn't accepting these emails, so we've stopped sending there.`;
  }
  return people ? "No other contact at this fund to Swap in." : `${checked}No one else at ${fund} to Swap in.`;
}

const etTime = (at: string | null | undefined) => {
  if (!at) return "";
  try {
    return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).format(new Date(at));
  } catch {
    return at;
  }
};

/** The admin email for a bounce: who, which client, how it had passed, what Rupert did. Pure text. */
export function bounceEmail(input: {
  portalUrl: string;
  company: string;
  clientId: string;
  message: { fund_name: string; person: { name: string }; sent_at?: string | null; last_step?: number | null };
  bouncedEmail: string;
  at: string;
  record: BounceRecord;
  lookupNote: string;
}) {
  const { message, record } = input;
  const sent = message.sent_at ? Date.parse(message.sent_at) : NaN;
  const lag = Number.isFinite(sent) ? Math.round((Date.parse(input.at) - sent) / 1000) : NaN;
  const lagText = Number.isFinite(lag) && lag >= 0 ? (lag < 120 ? `${lag}s later` : `${Math.round(lag / 60)} min later`) : "";
  const step = message.last_step && message.last_step > 1 ? `Follow-up ${message.last_step - 1}` : "First email";
  const did = record.blocked
    ? `${input.message.fund_name}'s mail server rejects mail from this inbox: every email there bounced and none was opened. No Swap; every unsent contact at ${input.message.fund_name} is set aside. Worth checking the inbox's reputation if more funds do this.`
    : record.action === "new_address"
      ? `${input.lookupNote} It goes out first in the next batch, and the fund database is corrected for every client.`
      : record.replaced_by
        ? `${input.lookupNote} Removed ${input.bouncedEmail} from the fund database.\nNext at ${message.fund_name}: ${record.replaced_by}, being checked now. If they pass, they go out today (or first tomorrow morning when it's late in the day). If no one at the fund passes, the next investor in line takes today's place.`
        : `${input.lookupNote} Removed ${input.bouncedEmail} from the fund database. No one else at ${message.fund_name} to Swap in. The next investor in line takes today's place when the day allows.`;
  const subject = `${record.blocked ? "Blocked fund" : "Bounce"} · ${input.company} · ${message.person.name.replace(/^(?:mr|mrs|ms|miss|mx|dr|prof|sir)\.?\s+/i, "")} (${message.fund_name})`;
  const text = [
    `Client: ${input.company}`,
    `Investor: ${message.person.name}, ${message.fund_name} <${input.bouncedEmail}>`,
    `${step} sent ${etTime(message.sent_at)} ET${lagText ? ` · bounced ${lagText}` : ""}.`,
    `${CHECK_NAME}: ${record.passed ?? "no check on record."}`,
    `What Rupert did: ${did}`,
    `Client sees: "${bounceComment(record, { people: false, fund: message.fund_name })}"`,
    `Analytics: ${input.portalUrl}/admin/clients/${input.clientId}/analytics#who-we-sent-to\nClient: ${input.portalUrl}/admin/clients/${input.clientId}`,
  ].join("\n\n");
  return { subject, text };
}

