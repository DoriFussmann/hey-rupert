// The shared firm block: a fund's email domain that refuses mail from our senders. Pure module
// (firm-block-server.ts loads the data and acts on it).
//
// Dec 2026: 39 of 46 bounces were at six domains where nothing was ever delivered (Balderton,
// Bessemer, Accel, DN Capital, F-Prime, Fine Structure; all behind Mimecast). The block used to be
// per client, read only outreach_messages and was switched off by any open (security scanners
// "open" mail), so later sends went out. Now it is one rule for every client:
//   - Per email domain, across ALL clients, from contact_delivery (shared proof per address).
//   - Delivered at the domain: any address there that replied, or was delivered with no bounce.
//     Opens are ignored entirely.
//   - A bounce is ADDRESS-level (says nothing about the firm) when its reason is an address reason
//     (invalid recipient, user unknown, mailbox not found...), or when Rupert's bounce recovery
//     found a different valid address for that person (bounce record action "new_address").
//   - A bounce is STRONG when the bounced address had a strong confirmation in contact_checks: a
//     page showed that exact address (public "found") or Hunter rated it valid.
//   - BLOCKED: nothing delivered there AND (a strong firm-level bounce OR two firm-level bounces).
//     Unblocked as soon as anything is delivered there, for any client.

import { domainOf } from "./bounce.ts";

/** Firm-level bounces (not strong) at a domain with nothing delivered, before it is blocked. */
export const FIRM_BLOCK_BOUNCES = 2;

/** Bounce reasons that point at the address, not the firm (Instantly's `bounce_reason`, or an SMTP text). */
const ADDRESS_REASON =
  /invalid[_ -]?recipient|invalid[_ -]?(?:email|address|mailbox)|user[_ -]?unknown|unknown[_ -]?(?:user|recipient)|no[_ -]such[_ -]?(?:user|mailbox|recipient|address)|mailbox[_ -]?(?:not[_ -]?found|unavailable|does[_ -]?not[_ -]?exist)|(?:recipient|address)[_ -]?not[_ -]?found|does[_ -]?not[_ -]?exist|5\.1\.[0-1]/i;
/** Reasons that point at the firm refusing the sender (policy, reputation, spam filters). */
const FIRM_REASON = /policy|blocked|block[_ -]?list|blacklist|spam|reputation|rejected[_ -]?by|denied|not[_ -]?authori[sz]ed|5\.7\.\d/i;

export type BounceReasonKind = "address" | "firm" | "unknown";

/** What a bounce reason says: the address is wrong, the firm refuses us, or nothing known. */
export function bounceReasonKind(reason: string | null | undefined): BounceReasonKind {
  const r = (reason ?? "").trim();
  if (!r) return "unknown";
  if (ADDRESS_REASON.test(r)) return "address";
  if (FIRM_REASON.test(r)) return "firm";
  return "unknown";
}

/** One address's shared proof (contact_delivery). */
export type DeliveryFact = {
  email_key: string;
  delivered_at?: string | null;
  replied_at?: string | null;
  bounced_at?: string | null;
  bounce_reason?: string | null;
};

/** A stored Web & Hunter Check (contact_checks): the address checked and its two strong signals. */
export type CheckFact = { email: string; public?: string | null; mailbox?: string | null };

/** A bounce record on a campaign contact (outreach_messages.bounce), any client. */
export type BounceRecordFact = { email: string; action?: string | null; reason?: string | null };

export type DomainBounce = {
  email: string;
  reason: string | null;
  /** Address-level: an address reason, or the recovery found a new address for the person. */
  addressLevel: boolean;
  strong: boolean;
};

export type FirmBlock = {
  domain: string;
  blocked: boolean;
  /** Addresses at the domain delivered or replied to (any client). */
  delivered: number;
  /** Every bounced address at the domain. */
  bounces: DomainBounce[];
  firmBounces: number;
  strongBounces: number;
};

/** Delivered: replied, or delivered with no bounce. Opens are never read. */
export function isDelivered(row: Pick<DeliveryFact, "delivered_at" | "replied_at" | "bounced_at">) {
  return Boolean(row.replied_at) || (Boolean(row.delivered_at) && !row.bounced_at);
}

/** Strong confirmation of this exact address before it was sent. */
export function isStrongCheck(check: CheckFact | undefined) {
  return Boolean(check && (check.public === "found" || check.mailbox === "valid"));
}

/** The verdict for one domain from its bounces and how many addresses were delivered there. */
export function firmBlockVerdict(domain: string, delivered: number, bounces: DomainBounce[]): FirmBlock {
  const firm = bounces.filter((b) => !b.addressLevel);
  const strong = firm.filter((b) => b.strong).length;
  const blocked = delivered === 0 && (strong >= 1 || firm.length >= FIRM_BLOCK_BOUNCES);
  return { domain, blocked, delivered, bounces, firmBounces: firm.length, strongBounces: strong };
}

/**
 * Every domain with at least one bounce, judged. `delivery`: contact_delivery rows (any client) at the
 * domains concerned; `checks`: stored checks of the bounced addresses; `records`: bounce records on
 * campaign contacts (any client); `eventReasons`: Instantly's bounce_reason per address from the
 * webhook log (used when the delivery row has none yet).
 */
export function firmBlocks(input: {
  delivery: DeliveryFact[];
  checks?: CheckFact[];
  records?: BounceRecordFact[];
  eventReasons?: ReadonlyMap<string, string>;
}): Map<string, FirmBlock> {
  const key = (e: string | null | undefined) => (e ?? "").trim().toLowerCase();
  const checks = new Map<string, CheckFact>();
  for (const c of input.checks ?? []) {
    const k = key(c.email);
    if (!k) continue;
    // Several checks of one address (two funds): any strong one counts.
    if (!checks.has(k) || isStrongCheck(c)) checks.set(k, c);
  }
  const newAddress = new Set<string>();
  const recordReason = new Map<string, string>();
  for (const r of input.records ?? []) {
    const k = key(r.email);
    if (!k) continue;
    if (r.action === "new_address") newAddress.add(k);
    if (r.reason) recordReason.set(k, r.reason);
  }
  const delivered = new Map<string, Set<string>>();
  const bounces = new Map<string, DomainBounce[]>();
  const seen = new Set<string>();
  for (const row of input.delivery) {
    const k = key(row.email_key);
    const domain = domainOf(k);
    if (!domain || seen.has(k)) continue;
    seen.add(k);
    if (isDelivered(row)) {
      if (!delivered.has(domain)) delivered.set(domain, new Set());
      delivered.get(domain)!.add(k);
    }
    if (!row.bounced_at) continue;
    const reason = row.bounce_reason?.trim() || recordReason.get(k) || input.eventReasons?.get(k) || null;
    const list = bounces.get(domain) ?? [];
    list.push({ email: k, reason, addressLevel: newAddress.has(k) || bounceReasonKind(reason) === "address", strong: isStrongCheck(checks.get(k)) });
    bounces.set(domain, list);
  }
  const out = new Map<string, FirmBlock>();
  for (const [domain, list] of Array.from(bounces)) out.set(domain, firmBlockVerdict(domain, delivered.get(domain)?.size ?? 0, list));
  return out;
}

/** The blocked domains only. */
export function blockedDomains(blocks: ReadonlyMap<string, FirmBlock>): Set<string> {
  return new Set(Array.from(blocks.values()).filter((b) => b.blocked).map((b) => b.domain));
}

/** The reason a contact at a blocked domain is not sent (nightly check, Weekly Readiness, the push). */
export function blockedReason(domain: string) {
  return `Blocked: ${domain} refuses mail from our senders (every email there bounced). Not sent.`;
}

/** The note on a lead pulled out of Instantly because its domain is blocked. */
export function pulledNote(domain: string) {
  return `Blocked: ${domain} refuses mail from our senders (every email there bounced). Removed from Instantly.`;
}

/** Whether an address is at a blocked domain: the reason, or null. */
export function blockedFor(email: string | null | undefined, blocked: ReadonlySet<string>): string | null {
  const domain = domainOf(email ?? "");
  return domain && blocked.has(domain) ? blockedReason(domain) : null;
}

export type BounceKind = "firm" | "address" | "unknown";

/**
 * One bounce for Weekly Readiness step 14's split: the address was wrong (an address reason, or the
 * recovery found a new address), the firm refused us (its domain is blocked, or a policy reason),
 * or not known.
 */
export function classifyBounce(input: { email: string; reason?: string | null; action?: string | null }, blocked: ReadonlySet<string>): BounceKind {
  const kind = bounceReasonKind(input.reason);
  if (input.action === "new_address" || kind === "address") return "address";
  if (blocked.has(domainOf(input.email)) || kind === "firm") return "firm";
  return "unknown";
}

/** Step 14's split counts. */
export function bounceSplit(bounces: { email: string; reason?: string | null; action?: string | null }[], blocked: ReadonlySet<string>) {
  const out = { firm: 0, address: 0, unknown: 0 };
  for (const b of bounces) out[classifyBounce(b, blocked)] += 1;
  return out;
}

/**
 * Leads to pull out of Instantly at blocked domains: loaded (pushed) but never sent, not bounced,
 * not replied. Pure filter over campaign contacts.
 */
export function leadsToPull<T extends { pushed_at?: string | null; first_sent_at?: string | null; bounced_at?: string | null; replied_at?: string | null; person: { email: string } }>(
  messages: T[],
  blocked: ReadonlySet<string>,
): T[] {
  return messages.filter((m) => m.pushed_at && !m.first_sent_at && !m.bounced_at && !m.replied_at && blocked.has(domainOf(m.person.email)));
}
