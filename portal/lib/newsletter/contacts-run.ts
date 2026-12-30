// The newsletter's contacts in the database: the public subscribe, confirm
// and unsubscribe links, the admin's status changes, the sync from Clients
// and Prospects, and what a bounce or complaint changes. The database
// client, the email sender and the canceller are passed in, so tests run it
// with fakes and nothing is sent from a test. Relative imports only, no
// server code: send-server.ts calls it with the real Supabase client.
import { cancelContactSchedules, sendErrorMessage, type Canceller, type Db, type SendResult } from "./send-run.ts";
import {
  asContact,
  asTags,
  contactActions,
  isLikelyEmail,
  normaliseEmail,
  planContactSync,
  type ContactStatus,
  type ContactTag,
  type NewsletterContact,
} from "./send.ts";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
type DbError = { message: string; code?: string } | null;

const text = (raw: unknown) => (typeof raw === "string" ? raw.trim() : "");

// ---------------------------------------------------------------------------
// Paging: Supabase returns at most 1,000 rows per request.

export const PAGE_SIZE = 1000;
/** The most contacts the admin pages list at once. */
export const MAX_LISTED_CONTACTS = 20_000;
/** The sync reads everything, up to this safety stop. */
const SYNC_MAX_ROWS = 1_000_000;

/** Every row of a query, a page at a time. `cut` says the stop was reached with more possibly left. */
export async function pageAll<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: DbError }>, max: number, pageSize = PAGE_SIZE): Promise<{ rows: T[]; cut: boolean; error: DbError }> {
  const rows: T[] = [];
  for (let from = 0; from < max; from += pageSize) {
    const to = Math.min(from + pageSize, max) - 1;
    const { data, error } = await build(from, to);
    if (error) return { rows, cut: false, error };
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < to - from + 1) return { rows, cut: false, error: null };
  }
  return { rows, cut: true, error: null };
}

const CONTACT_COLUMNS = "id, email, name, tags, status, source, confirmed_at, unsubscribed_at, created_at";

/**
 * The contacts for the admin pages. Everyone who is not waiting to confirm
 * comes first and in full; sign-ups from the site that are still unconfirmed
 * come last, so a flood of them can never push a real contact out of the
 * list. `cut` is true when the list stopped at the limit.
 */
export async function loadContactList(db: Db, max = MAX_LISTED_CONTACTS): Promise<{ contacts: NewsletterContact[]; cut: boolean; error: string | null }> {
  const settled = await pageAll<Record<string, unknown>>((from, to) => db.from("newsletter_contacts").select(CONTACT_COLUMNS).neq("status", "pending").order("email").order("id").range(from, to), max);
  if (settled.error) return { contacts: [], cut: false, error: sendErrorMessage(settled.error) };
  const room = max - settled.rows.length;
  const pending = room > 0 ? await pageAll<Record<string, unknown>>((from, to) => db.from("newsletter_contacts").select(CONTACT_COLUMNS).eq("status", "pending").order("email").order("id").range(from, to), room) : { rows: [], cut: true, error: null };
  if (pending.error) return { contacts: [], cut: false, error: sendErrorMessage(pending.error) };
  return { contacts: [...settled.rows, ...pending.rows].map(asContact), cut: settled.cut || pending.cut, error: null };
}

// ---------------------------------------------------------------------------
// Sync and the admin's own changes

/** Brings the contact list up to date with Clients and Prospects, however many rows there are. Never changes anyone's status. */
export async function syncContactsRun(db: Db, newToken: () => string): Promise<Result<{ added: number; updated: number }>> {
  const [clientsRes, prospectsRes, existingRes] = await Promise.all([
    pageAll<Record<string, unknown>>((from, to) => db.from("clients").select("*").order("id").range(from, to), SYNC_MAX_ROWS),
    pageAll<Record<string, unknown>>((from, to) => db.from("prospects").select("email, name, client_id, status, archived_at").order("id").range(from, to), SYNC_MAX_ROWS),
    pageAll<Record<string, unknown>>((from, to) => db.from("newsletter_contacts").select("id, email, tags, status").order("id").range(from, to), SYNC_MAX_ROWS),
  ]);
  if (existingRes.error) return { ok: false, error: sendErrorMessage(existingRes.error) };
  if (clientsRes.error) return { ok: false, error: `Clients could not be read: ${clientsRes.error.message}` };
  if (prospectsRes.error) return { ok: false, error: `Prospects could not be read: ${prospectsRes.error.message}` };

  const clients = clientsRes.rows.map((row) => ({
    email: text(row.email) || text(row.founder_email),
    name: [text(row.first_name), text(row.last_name)].filter(Boolean).join(" ") || text(row.founder_name) || null,
    stage: typeof row.stage === "string" ? row.stage : null,
    archived: Boolean(row.archived_at),
    // The Match Sandbox, test pilots and the demo client are internal, not people.
    internal: row.is_match_sandbox === true || row.is_test_pilot === true || row.is_demo === true,
  }));
  const prospects = prospectsRes.rows.map((row) => ({
    email: text(row.email),
    name: text(row.name) || null,
    client_id: typeof row.client_id === "string" ? row.client_id : null,
    status: typeof row.status === "string" ? row.status : null,
    archived: Boolean(row.archived_at),
  }));
  const existing = existingRes.rows.map((row) => ({
    id: String(row.id),
    email: String(row.email ?? ""),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    status: String(row.status ?? ""),
  }));
  const plan = planContactSync({ clients, prospects, existing });

  let added = 0;
  for (const row of plan.inserts) {
    const { error } = await db.from("newsletter_contacts").insert({ ...row, status: "subscribed", source: "system", token: newToken() });
    // Added meanwhile (another tab, or the site): the next sync tags it.
    if (error && error.code !== "23505") return { ok: false, error: sendErrorMessage(error) };
    if (!error) added += 1;
  }
  let updated = 0;
  for (const row of plan.updates) {
    const { error } = await db.from("newsletter_contacts").update({ tags: row.tags, updated_at: new Date().toISOString() }).eq("id", row.id);
    if (error) return { ok: false, error: sendErrorMessage(error) };
    updated += 1;
  }
  return { ok: true, added, updated };
}

/** Looks a contact up by its address, stored and matched in lowercase (never as a pattern). */
export function findByEmail(db: Db, email: string) {
  return db.from("newsletter_contacts").select("id, email, name, tags, status, token, confirm_sent_at, confirm_count").eq("email", normaliseEmail(email)).maybeSingle();
}

export async function addContactRun(db: Db, raw: { email: string; name?: string; tags?: string[] }, newToken: () => string): Promise<Result> {
  const email = normaliseEmail(text(raw?.email));
  if (!isLikelyEmail(email)) return { ok: false, error: "Enter a valid email address." };
  const name = text(raw.name).slice(0, 100) || null;
  const existing = await findByEmail(db, email);
  if (existing.error) return { ok: false, error: sendErrorMessage(existing.error) };
  if (existing.data) return { ok: false, error: "That address is already in the list." };
  const { error } = await db.from("newsletter_contacts").insert({ email, name, tags: asTags(raw.tags ?? []), status: "subscribed", source: "manual", token: newToken() });
  if (error) return { ok: false, error: error.code === "23505" ? "That address is already in the list." : sendErrorMessage(error) };
  return { ok: true };
}

/**
 * Unsubscribes or resubscribes a contact from the admin, by the rules in
 * `contactActions`. An unsubscribe keeps any earlier `unsubscribed_at`
 * (the record that the person once asked to stop) and cancels the
 * contact's scheduled emails.
 */
export async function setContactStatusRun(db: Db, id: string, status: ContactStatus, confirmed: boolean, cancel: Canceller): Promise<Result> {
  if (status !== "subscribed" && status !== "unsubscribed") return { ok: false, error: "Unknown status." };
  const { data, error } = await db.from("newsletter_contacts").select("id, status, source, confirmed_at, unsubscribed_at").eq("id", id).maybeSingle();
  if (error) return { ok: false, error: sendErrorMessage(error) };
  if (!data) return { ok: false, error: "That contact no longer exists." };
  const contact = asContact(data);
  const allowed = contactActions(contact);
  const now = new Date().toISOString();
  if (status === "unsubscribed") {
    if (!allowed.canUnsubscribe) return { ok: false, error: "Only a subscribed or unconfirmed contact can be unsubscribed." };
    const { error: updateError } = await db.from("newsletter_contacts").update({ status: "unsubscribed", updated_at: now }).eq("id", id).in("status", ["subscribed", "pending"]);
    if (updateError) return { ok: false, error: sendErrorMessage(updateError) };
    await cancelContactSchedules(db, id, cancel);
    return { ok: true };
  }
  if (contact.status === "bounced") return { ok: false, error: "This address bounced, so it cannot be resubscribed." };
  if (contact.status === "pending") return { ok: false, error: "This person has not confirmed yet. They are subscribed when they confirm from the email they were sent." };
  if (contact.status === "subscribed") return { ok: false, error: "This person is already subscribed." };
  if (!allowed.canResubscribe) return { ok: false, error: "This person signed up on the site and never confirmed, so they cannot be resubscribed here. They can sign up again." };
  if (allowed.needsConfirm && !confirmed) return { ok: false, error: "This person unsubscribed. Resubscribe them only if they asked you to." };
  const { error: updateError } = await db.from("newsletter_contacts").update({ status: "subscribed", updated_at: now }).eq("id", id).eq("status", "unsubscribed");
  return updateError ? { ok: false, error: sendErrorMessage(updateError) } : { ok: true };
}

// ---------------------------------------------------------------------------
// The public links

/** Confirmation emails allowed across all addresses. */
export const CONFIRM_CAP_HOUR = 30;
export const CONFIRM_CAP_DAY = 150;
/** Per address while it stays unconfirmed. */
export const CONFIRM_MAX_PER_ADDRESS = 2;
export const CONFIRM_GAP_MS = 24 * 60 * 60_000;

export type SubscribeOutcome = "sent" | "invalid" | "nothing" | "address_limit" | "global_limit" | "busy" | "send_failed";

export type SubscribeDeps = {
  sendConfirmation: (email: string, token: string) => Promise<SendResult>;
  newToken: () => string;
  now?: () => number;
  log?: (line: string) => void;
};

type ContactRow = { id: string; email: string; status: string; token: string; confirm_sent_at: string | null; confirm_count: number | null };

/**
 * A subscribe request from the site. The caller answers the same way
 * whatever this returns, so nobody learns whether an address is on the list.
 *
 * A new address: an unconfirmed contact with no tags (it gets `subscriber`
 * when it confirms). A confirmation email goes to an unconfirmed address at
 * most twice ever and never twice in 24 hours, and to someone who had
 * unsubscribed and asked again (also not twice in 24 hours). Subscribed or
 * bounced: nothing happens. Across all addresses at most 30 confirmation
 * emails an hour and 150 a day.
 *
 * The right to send is taken with one conditional update on the values just
 * read (status, count and last time), so two requests at once send one
 * email. Then the global count is taken, the claim included; over a cap,
 * the claim is put back and nothing is sent.
 */
export async function subscribeRun(db: Db, rawEmail: string, rawName: string | null, deps: SubscribeDeps): Promise<SubscribeOutcome> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.error(line));
  const email = normaliseEmail(rawEmail);
  if (!isLikelyEmail(email)) return "invalid";

  let found = await findByEmail(db, email);
  if (found.error) throw new Error(found.error.message);
  let contact = found.data as ContactRow | null;
  if (!contact) {
    const inserted = await db
      .from("newsletter_contacts")
      .insert({ email, name: rawName ? rawName.slice(0, 100) : null, tags: [], status: "pending", source: "website", token: deps.newToken(), confirm_sent_at: null, confirm_count: 0 })
      .select("id, email, status, token, confirm_sent_at, confirm_count")
      .single();
    if (inserted.error && inserted.error.code !== "23505") throw new Error(inserted.error.message);
    if (inserted.error) {
      found = await findByEmail(db, email);
      if (found.error) throw new Error(found.error.message);
      contact = found.data as ContactRow | null;
      if (!contact) return "busy";
    } else {
      contact = inserted.data as ContactRow;
    }
  }

  if (contact.status !== "pending" && contact.status !== "unsubscribed") return "nothing";
  const count = Number(contact.confirm_count ?? 0);
  const last = contact.confirm_sent_at;
  if (contact.status === "pending" && count >= CONFIRM_MAX_PER_ADDRESS) return "address_limit";
  if (last && now() - Date.parse(last) < CONFIRM_GAP_MS) return "address_limit";

  // Someone who unsubscribed and asks again starts a new count: only they can reach that state.
  const nextCount = contact.status === "unsubscribed" ? 1 : count + 1;
  const stamp = new Date(now()).toISOString();
  let claim = db
    .from("newsletter_contacts")
    .update({ status: "pending", confirm_count: nextCount, confirm_sent_at: stamp, updated_at: stamp })
    .eq("id", contact.id)
    .eq("status", contact.status)
    .eq("confirm_count", count);
  claim = last ? claim.eq("confirm_sent_at", last) : claim.is("confirm_sent_at", null);
  const claimed = await claim.select("id");
  if (claimed.error) throw new Error(claimed.error.message);
  if (!claimed.data || claimed.data.length === 0) return "busy";

  const countSince = async (ms: number) => {
    const res = await db.from("newsletter_contacts").select("id", { count: "exact", head: true }).gte("confirm_sent_at", new Date(now() - ms).toISOString());
    return res.error ? Infinity : Number(res.count ?? Infinity);
  };
  const [hour, day] = [await countSince(60 * 60_000), await countSince(CONFIRM_GAP_MS)];
  if (hour > CONFIRM_CAP_HOUR || day > CONFIRM_CAP_DAY) {
    let undo = db.from("newsletter_contacts").update({ status: contact.status, confirm_count: count, confirm_sent_at: last, updated_at: new Date(now()).toISOString() }).eq("id", contact.id).eq("confirm_sent_at", stamp);
    undo = undo.eq("confirm_count", nextCount);
    await undo;
    log("Newsletter subscribe: the limit on confirmation emails is reached; none sent.");
    return "global_limit";
  }

  const sent = await deps.sendConfirmation(contact.email || email, contact.token);
  if (!sent.ok) {
    log(`Newsletter confirmation not sent: ${sent.reason}`);
    return "send_failed";
  }
  return "sent";
}

type TokenContact = { id: string; status: string; tags: string[] };

async function byToken(db: Db, token: string): Promise<TokenContact | null> {
  // Looked up by the unique index only; the token itself is never logged.
  const { data, error } = await db.from("newsletter_contacts").select("id, status, tags").eq("token", token).maybeSingle();
  if (error) throw new Error("The contact could not be read.");
  return data ? { id: String(data.id), status: String(data.status), tags: Array.isArray(data.tags) ? data.tags.map(String) : [] } : null;
}

/** The confirm button (a POST): an unconfirmed contact becomes subscribed and gets the `subscriber` tag. Safe to repeat. */
export async function confirmRun(db: Db, token: string): Promise<"subscribed" | "unknown"> {
  const contact = await byToken(db, token);
  if (!contact) return "unknown";
  if (contact.status === "subscribed") return "subscribed";
  if (contact.status !== "pending") return "unknown";
  const now = new Date().toISOString();
  const tags: ContactTag[] = asTags([...contact.tags, "subscriber"]);
  const { error } = await db.from("newsletter_contacts").update({ status: "subscribed", tags, confirmed_at: now, updated_at: now }).eq("id", contact.id).eq("status", "pending");
  if (error) throw new Error("The subscription could not be saved.");
  return "subscribed";
}

/** The unsubscribe button or a mail app's one-click. Also cancels the contact's scheduled emails. Safe to repeat. */
export async function unsubscribeRun(db: Db, token: string, cancel: Canceller): Promise<"unsubscribed" | "unknown"> {
  const contact = await byToken(db, token);
  if (!contact) return "unknown";
  if (contact.status === "subscribed" || contact.status === "pending") {
    const now = new Date().toISOString();
    const { error } = await db.from("newsletter_contacts").update({ status: "unsubscribed", unsubscribed_at: now, updated_at: now }).eq("id", contact.id).in("status", ["subscribed", "pending"]);
    if (error) throw new Error("The change could not be saved.");
  }
  await cancelContactSchedules(db, contact.id, cancel);
  return "unsubscribed";
}

/**
 * After the webhook stored an event: a newsletter email that bounced or was
 * marked as spam. The contact becomes bounced (an unsubscribe is kept) or
 * unsubscribed, and their scheduled emails are cancelled. Never throws.
 */
export async function applyContactEventRun(db: Db, resendId: string, type: string, cancel: Canceller): Promise<void> {
  if (type !== "bounced" && type !== "complained") return;
  try {
    const { data, error } = await db.from("newsletter_sends").select("contact_id").eq("resend_id", resendId).limit(1).maybeSingle();
    if (error || !data?.contact_id) return;
    const contactId = String(data.contact_id);
    const now = new Date().toISOString();
    const query = db.from("newsletter_contacts").update(type === "bounced" ? { status: "bounced", updated_at: now } : { status: "unsubscribed", unsubscribed_at: now, updated_at: now }).eq("id", contactId);
    const { error: updateError } = type === "bounced" ? await query.neq("status", "unsubscribed") : await query;
    if (updateError) console.error(`Newsletter contact not updated after a ${type} event: ${updateError.message}`);
    await cancelContactSchedules(db, contactId, cancel);
  } catch (err) {
    console.error(`Newsletter event not applied: ${err instanceof Error ? err.message : String(err)}`);
  }
}
