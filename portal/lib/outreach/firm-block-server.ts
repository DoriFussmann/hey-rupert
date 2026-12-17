import "server-only";
import { deleteLead, isInstantlyConfigured } from "@/lib/instantly";
import { selectAll } from "@/lib/match/db-server";
import { domainOf } from "@/lib/outreach/bounce";
import { blockedDomains, firmBlocks, pulledNote, type BounceRecordFact, type CheckFact, type DeliveryFact, type FirmBlock } from "@/lib/outreach/firm-block";
import type { createServiceClient } from "@/lib/supabase/admin";

// The shared firm block (rules in firm-block.ts): loads the evidence for every domain with a bounce,
// across all clients, and acts on a block (sets the domain's unsent contacts aside for every client
// and pulls loaded-but-never-sent leads out of Instantly). Reads are bounded: only bounced addresses,
// and only the delivery rows at their domains.

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const CACHE_MS = 60_000;
let cache: { at: number; value: Map<string, FirmBlock> } | null = null;

const str = (v: unknown) => (v == null ? null : String(v));

/** Bounced addresses (contact_delivery), with the reason once supabase/bounce_firm_block.sql is applied. */
async function bouncedRows(supabase: ServiceClient): Promise<Result<DeliveryFact[]>> {
  const read = (columns: string) =>
    selectAll<Record<string, unknown>>((from, to) => supabase.from("contact_delivery").select(columns).not("bounced_at", "is", null).order("email_key").range(from, to) as never);
  let rows = await read("email_key, delivered_at, replied_at, bounced_at, bounce_reason");
  // The reason column comes with the migration: until then, read without it.
  if (!rows.ok) rows = await read("email_key, delivered_at, replied_at, bounced_at");
  if (!rows.ok) return rows;
  return {
    ok: true,
    value: rows.rows.map((r) => ({ email_key: String(r.email_key), delivered_at: str(r.delivered_at), replied_at: str(r.replied_at), bounced_at: str(r.bounced_at), bounce_reason: str(r.bounce_reason) })),
  };
}

/** Every delivery row at these domains that shows a delivery or a reply. */
async function deliveredAt(supabase: ServiceClient, domains: string[]): Promise<Result<DeliveryFact[]>> {
  const out: DeliveryFact[] = [];
  const safe = domains.filter((d) => DOMAIN.test(d));
  for (let i = 0; i < safe.length; i += 25) {
    const likes = safe.slice(i, i + 25).map((d) => `email_key.like.*@${d}`).join(",");
    const rows = await selectAll<Record<string, unknown>>((from, to) =>
      supabase.from("contact_delivery").select("email_key, delivered_at, replied_at, bounced_at").or(likes).order("email_key").range(from, to) as never,
    );
    if (!rows.ok) return rows;
    for (const r of rows.rows) {
      if (!r.delivered_at && !r.replied_at) continue;
      out.push({ email_key: String(r.email_key), delivered_at: str(r.delivered_at), replied_at: str(r.replied_at), bounced_at: str(r.bounced_at) });
    }
  }
  return { ok: true, value: out };
}

/** The stored checks of these exact addresses: the web result and Hunter's. */
async function checksOf(supabase: ServiceClient, keys: string[]): Promise<CheckFact[]> {
  const out: CheckFact[] = [];
  for (let i = 0; i < keys.length; i += 200) {
    const batch = keys.slice(i, i + 200);
    // Keyed by the original address; a corrected address is checked under its original key, so the
    // checked address (email) is read too.
    for (const column of ["email_key", "email"] as const) {
      const { data, error } = await supabase
        .from("contact_checks")
        .select("email, email_key, web:steps->public->>result, hunter:steps->mailbox->>result")
        .in(column, batch);
      if (error) {
        console.error(`Firm block: checks not read: ${error.message}`);
        continue;
      }
      for (const r of (data ?? []) as Record<string, unknown>[]) {
        out.push({ email: String(r.email || r.email_key || ""), public: str(r.web), mailbox: str(r.hunter) });
      }
    }
  }
  return out;
}

/** Bounce records on campaign contacts, every client: a new address found, and the stored reason. */
async function bounceRecords(supabase: ServiceClient): Promise<BounceRecordFact[]> {
  const rows = await selectAll<Record<string, unknown>>((from, to) =>
    supabase.from("outreach_messages").select("id, email:bounce->>email, action:bounce->>action, reason:bounce->>reason").not("bounce", "is", null).order("id").range(from, to) as never,
  );
  if (!rows.ok) {
    console.error(`Firm block: bounce records not read: ${rows.error}`);
    return [];
  }
  return rows.rows.map((r) => ({ email: String(r.email ?? ""), action: str(r.action), reason: str(r.reason) }));
}

/** Instantly's bounce_reason per address, from the webhook log (before the delivery row kept it). */
async function eventReasons(supabase: ServiceClient, keys: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < keys.length; i += 200) {
    const { data, error } = await supabase
      .from("outreach_events")
      .select("lead_email, reason:payload->>bounce_reason")
      .eq("event_type", "email_bounced")
      .in("lead_email", keys.slice(i, i + 200));
    if (error) {
      console.error(`Firm block: bounce events not read: ${error.message}`);
      return out;
    }
    for (const r of (data ?? []) as Record<string, unknown>[]) {
      const reason = str(r.reason)?.trim();
      if (reason) out.set(String(r.lead_email).trim().toLowerCase(), reason);
    }
  }
  return out;
}

/**
 * Every domain with a bounce, judged (firm-block.ts). Cached for a minute within one instance;
 * `fresh` reads again (after a bounce). `extra`: a bounce not in contact_delivery yet.
 */
export async function loadFirmBlocks(
  supabase: ServiceClient,
  options: { fresh?: boolean; extra?: { email: string; at: string; reason?: string | null }[] } = {},
): Promise<Result<Map<string, FirmBlock>>> {
  if (!options.fresh && !options.extra?.length && cache && Date.now() - cache.at < CACHE_MS) return { ok: true, value: cache.value };
  const bounced = await bouncedRows(supabase);
  if (!bounced.ok) return bounced;
  const rows = bounced.value;
  for (const e of options.extra ?? []) {
    const key = e.email.trim().toLowerCase();
    const row = rows.find((r) => r.email_key === key);
    if (row) row.bounced_at = row.bounced_at ?? e.at;
    else rows.push({ email_key: key, bounced_at: e.at, delivered_at: null, replied_at: null, bounce_reason: e.reason ?? null });
  }
  const keys = rows.map((r) => r.email_key);
  const domains = Array.from(new Set(keys.map(domainOf).filter(Boolean)));
  const [delivered, checks, records, reasons] = await Promise.all([deliveredAt(supabase, domains), checksOf(supabase, keys), bounceRecords(supabase), eventReasons(supabase, keys)]);
  if (!delivered.ok) return delivered;
  // Bounced rows first: a key is read once (its own row carries both its bounce and any delivery).
  const value = firmBlocks({ delivery: [...rows, ...delivered.value], checks, records, eventReasons: reasons });
  if (!options.extra?.length) cache = { at: Date.now(), value };
  return { ok: true, value };
}

/** The blocked domains, or an empty set when the evidence can't be read (logged: the block is an extra layer). */
export async function loadBlockedDomains(supabase: ServiceClient, options: { fresh?: boolean } = {}): Promise<{ blocked: Set<string>; blocks: Map<string, FirmBlock>; error: string | null }> {
  const loaded = await loadFirmBlocks(supabase, options).catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }));
  if (!loaded.ok) {
    console.error(`Firm block not read: ${loaded.error}`);
    return { blocked: new Set(), blocks: new Map(), error: `Firm block not read: ${loaded.error}` };
  }
  return { blocked: blockedDomains(loaded.value), blocks: loaded.value, error: null };
}

/** Every client's unsent contacts at a blocked domain: set aside, never sent. Returns how many. */
export async function setDomainAside(supabase: ServiceClient, domain: string): Promise<number> {
  if (!DOMAIN.test(domain)) return 0;
  const { data, error } = await supabase
    .from("outreach_messages")
    .update({
      slot: "reserve",
      send_check: "fail",
      send_check_at: new Date().toISOString(),
      send_check_note: `Blocked: ${domain} refuses mail from our senders (every email there bounced). Not sent.`,
    })
    .ilike("person->>email", `%@${domain}`)
    .is("pushed_at", null)
    .is("bounce", null)
    .or("send_check.is.null,send_check.eq.pass")
    .select("id");
  if (error) {
    console.error(`Set aside at ${domain} failed: ${error.message}`);
    return 0;
  }
  return data?.length ?? 0;
}

/**
 * Leads at blocked domains already loaded in Instantly but never sent (every client): removed from
 * Instantly, then set aside with a note. Only pushed, first email not sent, not bounced, not replied.
 * Never throws; failures are returned (and logged).
 */
export async function pullBlockedLeads(supabase: ServiceClient, domains: Iterable<string>): Promise<{ pulled: number; errors: string[] }> {
  const errors: string[] = [];
  let pulled = 0;
  if (!isInstantlyConfigured()) return { pulled, errors };
  for (const domain of Array.from(domains)) {
    if (!DOMAIN.test(domain)) continue;
    const { data, error } = await supabase
      .from("outreach_messages")
      .select("id, client_id, instantly_lead_id, person")
      .ilike("person->>email", `%@${domain}`)
      .not("pushed_at", "is", null)
      .is("first_sent_at", null)
      .is("sent_at", null)
      .is("bounced_at", null)
      .is("replied_at", null);
    if (error) {
      errors.push(`${domain}: ${error.message}`);
      continue;
    }
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      const email = String((row.person as { email?: unknown } | null)?.email ?? "");
      // The pattern's "_" is a wildcard too: the domain is compared exactly.
      if (domainOf(email) !== domain) continue;
      const leadId = row.instantly_lead_id ? String(row.instantly_lead_id) : "";
      if (!leadId) {
        errors.push(`${email}: loaded in Instantly without a lead id; remove it there by hand.`);
        continue;
      }
      const removed = await deleteLead(leadId);
      if (!removed.ok) {
        errors.push(`${email}: ${removed.error}`);
        continue;
      }
      const { error: saveError } = await supabase
        .from("outreach_messages")
        .update({ slot: "reserve", send_check: "fail", send_check_at: new Date().toISOString(), send_check_note: pulledNote(domain), pushed_at: null, instantly_lead_id: null })
        .eq("id", String(row.id))
        .is("first_sent_at", null);
      if (saveError) errors.push(`${email}: removed from Instantly, not saved: ${saveError.message}`);
      else pulled += 1;
    }
  }
  for (const e of errors) console.error(`Pull blocked lead: ${e}`);
  return { pulled, errors };
}

/** A blocked domain, acted on for every client: unsent contacts set aside, loaded-but-unsent leads pulled from Instantly. */
export async function enforceBlock(supabase: ServiceClient, domains: Iterable<string>): Promise<{ setAside: number; pulled: number; errors: string[] }> {
  let setAside = 0;
  const list = Array.from(domains);
  for (const d of list) setAside += await setDomainAside(supabase, d).catch(() => 0);
  const pulled = await pullBlockedLeads(supabase, list).catch((err) => ({ pulled: 0, errors: [err instanceof Error ? err.message : String(err)] }));
  return { setAside, pulled: pulled.pulled, errors: pulled.errors };
}
