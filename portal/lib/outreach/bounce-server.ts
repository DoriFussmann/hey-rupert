import "server-only";
import { DEMO_REFUSAL } from "@/lib/demo";
import { demoClients, demoRefusal, idList } from "@/lib/demo-server";
import { sendAdminEmail } from "@/lib/email";
import { findEmail, isHunterConfigured, verifyEmail } from "@/lib/hunter";
import { emailKey, type CheckSteps } from "@/lib/match/verify";
import { selectAll } from "@/lib/match/db-server";
import { emailsHash } from "@/lib/outreach/core";
import type { OutreachMessageView } from "@/lib/outreach/core-server";
import {
  bounceEmail,
  CLAIM_NOTE,
  correctionsToApply,
  domainOf,
  needsRecovery,
  passedText,
  splitName,
  usableNewAddress,
  type AddressCorrection,
  type BounceRecord,
} from "@/lib/outreach/bounce";
import { enforceBlock, loadFirmBlocks } from "@/lib/outreach/firm-block-server";
import { PORTAL_URL } from "@/lib/portal-url";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;

function writtenFor(message: OutreachMessageView) {
  return message.emails.some((e) => e.body.trim()) && !message.emails.some((e) => /\{\{[^}]*\}\}/.test(`${e.subject}\n${e.body}`));
}

async function storedSteps(supabase: ServiceClient, firmId: string, email: string): Promise<CheckSteps | null> {
  const { data } = await supabase
    .from("contact_checks")
    .select("steps, email")
    .eq("firm_id", firmId)
    .eq("email_key", emailKey(email))
    .maybeSingle<{ steps: CheckSteps | null }>();
  if (data) return data.steps ?? null;
  const { data: byEmail } = await supabase.from("contact_checks").select("steps").eq("firm_id", firmId).ilike("email", email.trim()).limit(1);
  return ((byEmail?.[0] as { steps?: CheckSteps } | undefined)?.steps ?? null) as CheckSteps | null;
}

/** Hunter's address for the person at the fund's domain, when it is a different one Hunter rates valid. */
export async function hunterAddress(person: { name: string; first_name?: string | null; email: string }): Promise<{ email: string; note: string } | { email: null; note: string }> {
  if (!isHunterConfigured()) return { email: null, note: "Hunter is not set up." };
  const current = person.email.trim();
  const { first, last } = splitName(person.name, person.first_name);
  const found = await findEmail({ domain: domainOf(current), firstName: first, lastName: last });
  if (!found.ok) return { email: null, note: `Hunter's lookup failed: ${found.reason}` };
  if (!found.value) return { email: null, note: "Hunter's lookup found no other address for this person." };
  if (found.value.email.trim().toLowerCase() === current.toLowerCase()) return { email: null, note: "Hunter's lookup returned the same address." };
  const verified = await verifyEmail(found.value.email);
  const status = verified.ok ? verified.value.status : null;
  if (!usableNewAddress(current, found.value.email, status)) {
    return { email: null, note: `Hunter's lookup suggested ${found.value.email}, but rates it ${status ?? "unknown"}.` };
  }
  return { email: found.value.email.trim(), note: `Hunter's lookup found ${found.value.email} and rates it valid.` };
}

/**
 * Puts the fund database's corrected addresses into unsent campaign contacts: one client's
 * (`clientId`) or every client's at the given funds (`firmIds`). Each one is checked again
 * before it goes out. Returns how many contacts changed. The demo client's contacts are seeded
 * and stay as they are; when its flag can't be read the real ones are still corrected, and a
 * one-client run then throws the reason, which its caller reports.
 */
export async function applyAddressCorrections(supabase: ServiceClient, scope: { clientId?: string; firmIds?: string[] }): Promise<number> {
  const demo = await demoClients(supabase);
  if (scope.clientId && demo.ids.has(scope.clientId)) return 0;
  const changed = await correctContacts(supabase, scope, demo.ids);
  if (demo.note && scope.clientId) throw new Error(demo.note);
  return changed;
}

async function correctContacts(supabase: ServiceClient, scope: { clientId?: string; firmIds?: string[] }, demo: ReadonlySet<string>): Promise<number> {
  const rows = await selectAll<Record<string, unknown>>((from, to) => {
    let query = supabase.from("outreach_messages").select("id, firm_id, person").is("pushed_at", null);
    if (demo.size) query = query.not("client_id", "in", idList(demo));
    if (scope.clientId) query = query.eq("client_id", scope.clientId);
    if (scope.firmIds?.length) query = query.in("firm_id", scope.firmIds);
    return query.order("id").range(from, to);
  });
  if (!rows.ok || rows.rows.length === 0) return 0;
  const firmIds = Array.from(new Set(rows.rows.map((r) => String(r.firm_id))));
  const corrections: AddressCorrection[] = [];
  for (let i = 0; i < firmIds.length; i += 200) {
    const batch = firmIds.slice(i, i + 200);
    const found = await selectAll<Record<string, unknown>>((from, to) =>
      supabase
        .from("contact_corrections")
        .select("firm_id, email_key, email")
        .in("firm_id", batch)
        .not("email", "is", null)
        // A contact flagged (left, removed) is not re-addressed.
        .is("flag", null)
        .order("email_key")
        .range(from, to),
    );
    if (!found.ok) return 0;
    for (const c of found.rows) corrections.push({ firm_id: String(c.firm_id), email_key: String(c.email_key), email: String(c.email ?? "") });
  }
  const messages = rows.rows.map((r) => ({ id: String(r.id), firm_id: String(r.firm_id), pushed_at: null, person: (r.person ?? {}) as { email: string } & Record<string, unknown> }));
  const changes = correctionsToApply(messages, corrections);
  let changed = 0;
  for (const [id, email] of changes) {
    const m = messages.find((x) => x.id === id)!;
    const { error: saveError } = await supabase
      .from("outreach_messages")
      .update({
        person: { ...m.person, email },
        send_check: null,
        send_check_at: null,
        send_check_note: `Address corrected in the fund database (was ${m.person.email}); checked again before it goes out.`,
      })
      .eq("id", id)
      .is("pushed_at", null);
    if (!saveError) changed += 1;
  }
  return changed;
}

/** Saves a corrected address in the fund database and puts it into every client's unsent contacts. */
export async function saveAddressCorrection(
  supabase: ServiceClient,
  input: { firmId: string; oldEmail: string; newEmail: string; fund: string; person: string; note: string; clientId: string | null },
) {
  const now = new Date().toISOString();
  await supabase.from("contact_corrections").upsert(
    {
      firm_id: input.firmId,
      email_key: emailKey(input.oldEmail),
      firm_name: input.fund,
      person_name: input.person,
      email: input.newEmail,
      note: input.note.slice(0, 500),
      from_client: input.clientId,
      updated_by: "bounce",
      updated_at: now,
    },
    { onConflict: "firm_id,email_key" },
  );
  return applyAddressCorrections(supabase, { firmIds: [input.firmId] });
}

/** Instantly's bounce type and reason for an address, from the webhook's latest email_bounced event (often no reason). */
async function bounceWhy(supabase: ServiceClient, email: string): Promise<{ bounce_type?: string; reason?: string }> {
  const { data } = await supabase
    .from("outreach_events")
    .select("type:payload->>bounce_type, reason:payload->>bounce_reason")
    .eq("event_type", "email_bounced")
    .eq("lead_email", email.trim().toLowerCase())
    .order("received_at", { ascending: false })
    .limit(1);
  const row = (data?.[0] ?? {}) as { type?: unknown; reason?: unknown };
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : undefined);
  const out: { bounce_type?: string; reason?: string } = {};
  if (text(row.type)) out.bounce_type = text(row.type);
  if (text(row.reason)) out.reason = text(row.reason);
  return out;
}

/**
 * Swaps in the next contact at the same fund: it takes the bounced contact's place in the fund's
 * order (so it goes out as the fund's first contact, first in line), and is checked before it is
 * added, as always. Returns its name.
 */
async function swapIn(supabase: ServiceClient, bounced: OutreachMessageView, messages: OutreachMessageView[], blocked: ReadonlySet<string> = new Set()): Promise<string | null> {
  // Already Swapped (a run that died before writing its record): reuse it.
  // Not one that has bounced itself: when two contacts were Swapped for each other in turn (A caught by
  // the check, B bounced, A back in), A's bounce found B as its "Swap" and reported a Swap that never happened.
  const existing = messages.find((m) => m.replaces_message_id === bounced.id && m.slot === "active" && !m.bounced_at && !m.bounce);
  if (existing) return existing.person.name;
  const reserve = messages
    // Never into a domain that refuses our senders.
    .filter((m) => m.firm_id === bounced.firm_id && m.slot === "reserve" && m.id !== bounced.id && m.send_check !== "fail" && !m.pushed_at && writtenFor(m) && !blocked.has(domainOf(m.person.email)))
    .sort((a, b) => a.position - b.position)[0];
  if (!reserve) return null;
  const { data, error } = await supabase
    .from("outreach_messages")
    .update({
      slot: "active",
      position: bounced.position,
      status: "approved",
      approved_by: `Swapped for ${bounced.person.name} (bounced)`,
      approved_at: new Date().toISOString(),
      approved_hash: emailsHash(reserve.emails),
      replaces_message_id: bounced.id,
      send_check: null,
      send_check_at: null,
      send_check_note: null,
    })
    .eq("id", reserve.id)
    // Only if it is still a reserve: two bounces at once never take the same contact.
    .eq("slot", "reserve")
    .select("id");
  if (error || !data?.length) return null;
  await supabase.from("outreach_messages").update({ position: reserve.position }).eq("id", bounced.id);
  return reserve.person.name;
}

/**
 * After an email bounces: Hunter looks the person up at the fund's domain (first emails only; a
 * follow-up that bounces means the mailbox closed after the first one arrived, so the person is
 * Swapped). A different valid address goes back in line, checked again like any address, first in
 * the next batch (the fund database is corrected for every client). Otherwise the address is
 * removed for good (flagged in the fund database) and the next contact at the same fund is Swapped
 * in. A corrected address that bounces too is Swapped without another lookup. Claimed first, so
 * two runs never handle one bounce. Best effort: a failure here leaves the bounce recorded.
 */
export async function recoverBounce(
  supabase: ServiceClient,
  clientId: string,
  message: OutreachMessageView & { bounce?: BounceRecord | null },
  messages: OutreachMessageView[],
  at: string,
  options: { retryStale?: boolean } = {},
): Promise<BounceRecord | null> {
  const refused = await demoRefusal(supabase, clientId);
  if (refused?.error === DEMO_REFUSAL) return null;
  // Every caller reports a throw; the bounce stays unhandled and the next nightly run takes it.
  if (refused) throw new Error(refused.error);
  if (!needsRecovery({ bounced_at: message.bounced_at ?? at, bounce: message.bounce, person: message.person }, options)) return null;
  const bounced = message.person.email.trim();
  const stale = message.bounce?.note === CLAIM_NOTE;
  const second = message.bounce?.action === "new_address" || (stale && message.bounce?.prev_action === "new_address");

  // The claim: only one run handles this bounce.
  const claim: BounceRecord = {
    email: bounced,
    at,
    action: "removed",
    note: CLAIM_NOTE,
    claimed_at: new Date().toISOString(),
    ...(second ? { prev_action: "new_address" as const } : {}),
  };
  let claimQuery = supabase.from("outreach_messages").update({ bounce: claim }).eq("id", message.id);
  claimQuery = stale
    ? claimQuery.eq("bounce->>note", CLAIM_NOTE).eq("bounce->>claimed_at", message.bounce?.claimed_at ?? "")
    : second
      ? claimQuery.eq("bounce->>action", "new_address")
      : claimQuery.is("bounce", null);
  const { data: claimed, error: claimError } = await claimQuery.select("id");
  if (claimError || !claimed?.length) return null;

  const steps = await storedSteps(supabase, message.firm_id, bounced);
  const passed = second ? `New address from Hunter's lookup (${message.bounce?.note ?? ""}).` : passedText(steps, message.send_check_note);
  const followUp = (message.last_step ?? 1) > 1;
  const why = await bounceWhy(supabase, bounced).catch(() => ({}) as { bounce_type?: string; reason?: string });
  // The shared firm block (firm-block.ts), with this bounce counted: a domain that refuses our
  // senders gets no lookup and no Swap (they'd bounce too). Unreadable: not blocked (logged).
  const domain = domainOf(bounced);
  const firm = await loadFirmBlocks(supabase, { fresh: true, extra: [{ email: bounced, at, reason: why.reason ?? null, followUp }] }).catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }));
  if (!firm.ok) console.error(`Firm block not read for ${bounced}: ${firm.error}`);
  const blockedSet = new Set(firm.ok ? Array.from(firm.value.values()).filter((b) => b.blocked).map((b) => b.domain) : []);
  const blocked = blockedSet.has(domain);
  const found = blocked
    ? { email: null, note: `${domain} refuses mail from our senders.` }
    : second
    ? { email: null, note: "The corrected address bounced too." }
    : followUp
      ? { email: null, note: "A follow-up bounced: the first email had arrived, so the mailbox has closed since." }
      : await hunterAddress(message.person);

  let record: BounceRecord;
  const now = new Date().toISOString();
  if (found.email) {
    record = { email: bounced, at, action: "new_address", new_email: found.email, passed, ...why, ...(followUp ? { follow_up: true } : {}), note: found.note };
    const { error } = await supabase
      .from("outreach_messages")
      .update({
        person: { ...message.person, email: found.email },
        bounce: record,
        pushed_at: null,
        instantly_lead_id: null,
        sent_at: null,
        last_step: null,
        opened_at: null,
        bounced_at: null,
        // Checked again (the Web & Hunter Check) before it goes out.
        send_check: null,
        send_check_at: null,
        send_check_note: `New address after a bounce: ${found.note}`,
      })
      .eq("id", message.id);
    if (error) return null;
    await saveAddressCorrection(supabase, {
      firmId: message.firm_id,
      oldEmail: bounced,
      newEmail: found.email,
      fund: message.fund_name,
      person: message.person.name,
      note: `Bounced ${at.slice(0, 10)}; ${found.note}`,
      clientId,
    });
  } else {
    const swapped = blocked ? null : await swapIn(supabase, message, messages, blockedSet);
    // Every client: unsent contacts at the domain set aside, loaded-but-never-sent leads pulled from Instantly.
    const enforced = blocked ? await enforceBlock(supabase, [domain]).catch((err) => ({ setAside: 0, pulled: 0, errors: [err instanceof Error ? err.message : String(err)] })) : null;
    record = {
      email: bounced,
      at,
      action: "removed",
      ...(swapped ? { replaced_by: swapped } : {}),
      ...(blocked ? { blocked: true } : {}),
      passed,
      ...why,
      ...(followUp ? { follow_up: true } : {}),
      note: blocked
        ? `${domain} refuses mail from our senders (nothing ever delivered there, any client): no Swap; ${enforced?.setAside ?? 0} unsent contacts set aside and ${enforced?.pulled ?? 0} loaded leads removed from Instantly, every client.${enforced?.errors.length ? ` ${enforced.errors.length} not removed: ${enforced.errors.slice(0, 2).join("; ")}` : ""}`.slice(0, 600)
        : found.note,
    };
    await supabase.from("outreach_messages").update({ bounce: record }).eq("id", message.id);
    await supabase.from("contact_corrections").upsert(
      {
        firm_id: message.firm_id,
        email_key: emailKey(second ? message.bounce?.email ?? bounced : bounced),
        firm_name: message.fund_name,
        person_name: message.person.name,
        flag: "removed",
        flag_reason: `Bounced ${at.slice(0, 10)}. ${found.note}`.slice(0, 500),
        from_client: clientId,
        updated_by: "bounce",
        updated_at: now,
      },
      { onConflict: "firm_id,email_key" },
    );
  }

  const { data: client } = await supabase.from("clients").select("company_name").eq("id", clientId).maybeSingle();
  const email = bounceEmail({
    portalUrl: PORTAL_URL,
    company: String(client?.company_name ?? "Client"),
    clientId,
    message,
    bouncedEmail: bounced,
    at,
    record,
    lookupNote: found.note,
  });
  await sendAdminEmail(email.subject, email.text).catch(() => undefined);
  return record;
}
