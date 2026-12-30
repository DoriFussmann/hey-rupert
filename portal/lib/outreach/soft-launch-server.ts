import "server-only";
import { isDemoCampaignRow } from "@/lib/demo";
import { demoClients } from "@/lib/demo-server";
import type { createServiceClient } from "@/lib/supabase/admin";
import { sendAdminEmail } from "@/lib/email";
import { plainEmailHtml } from "@/lib/email-html";
import { sendClientEmail } from "@/lib/email-log";
import { loadEmailSettings } from "@/lib/email-settings";
import { renderEmail, SOFT_LAUNCH_SUMMARY_KEY } from "@/lib/email-templates";
import { clientAddress, firstNameOf, greetingFor, loadClientRow, PAUSED_REASON } from "@/lib/notify";
import { PORTAL_URL } from "@/lib/portal-url";
import { addDays, asLiveSettings, firstDayOf, goLiveReached, localDate, MAX_DAILY_EMAILS, nthSendingDay, paceCap, paceStartOf, type LiveSettings } from "@/lib/outreach/live";
import { dayText } from "@/lib/outreach/soft-launch";
import {
  adminEmail,
  releasePlan,
  resultsLines,
  cleanEmailEdit,
  clientEmailDueAtApproval,
  clientEmailValues,
  commitment,
  daysAtPace,
  EMPTY_REVIEW,
  emailsDue,
  gateChecks,
  goLiveFrom,
  goLiveUndo,
  NOTE_MAX,
  recommend,
  sendsCell,
  softLaunchBounceCell,
  softLaunchProgress,
  softLaunchResults,
  summaryUndoable,
  todayDone,
  type GateCheck,
  type Recommendation,
  type SoftLaunchProgress,
  type SoftLaunchResults,
  type SoftLaunchReview,
} from "@/lib/outreach/soft-launch";
import { loadWarRoom, type WarRoomClientData } from "@/lib/outreach/war-room-server";
import { loadSendDays } from "@/lib/outreach/sending-days-server";
import type { Cells } from "@/lib/outreach/war-room";

// The Soft Launch gate's loading, the one approval ("Release summary + Go Live") and emails (rules in
// soft-launch.ts). The pace itself is live.ts: Go Live writes outreach_campaigns.settings.full_pace_from,
// which every cap reads, and its undo clears it. The record of the approval (Go Live and the summary,
// each with its own undo), Rupert's note and the email claims are in soft_launch_reviews
// (supabase/soft_launch.sql; check_sent_at is no longer used). Without that table nothing can be approved and no
// email is sent: the pace stays at 15 after day 10.

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };
type Row = Record<string, unknown>;

export const SOFT_LAUNCH_TABLE_MISSING = "The Soft Launch table is missing. Run portal/supabase/soft_launch.sql in the Supabase SQL editor.";
export const SOFT_LAUNCH_PATH = "/admin/war-room/soft-launch";

const s = (value: unknown) => (value == null || value === "" ? null : String(value));

function tableMissing(error: { message: string; code?: string }) {
  return error.code === "42P01" || error.code === "PGRST205" || /soft_launch_reviews/.test(error.message) || error.message.toLowerCase().includes("schema cache");
}
const tableError = (error: { message: string; code?: string }) => (tableMissing(error) ? SOFT_LAUNCH_TABLE_MISSING : error.message);

function asReview(row: Row | null | undefined): SoftLaunchReview {
  if (!row) return EMPTY_REVIEW;
  const variant = row.client_email_variant === "live" || row.client_email_variant === "continuing" ? row.client_email_variant : null;
  return {
    goLiveApprovedAt: s(row.go_live_approved_at),
    goLiveApprovedBy: s(row.go_live_approved_by),
    summaryApprovedAt: s(row.summary_approved_at),
    summaryApprovedBy: s(row.summary_approved_by),
    note: String(row.client_note ?? ""),
    gateSentAt: s(row.gate_sent_at),
    clientEmailSentAt: s(row.client_email_sent_at),
    clientEmailVariant: variant,
    emailSubject: s(row.client_email_subject),
    emailBody: s(row.client_email_body),
  };
}

export const SOFT_LAUNCH_EDIT_SQL_MISSING = "Editing the client's email needs portal/supabase/soft_launch_email_edit.sql: run it in the Supabase SQL editor, or release the email as generated.";
const editColumnsMissing = (message: string) => /client_email_(subject|body)/.test(message);

/** Every review (or one client's). A missing table is said as such: the caller treats it as "nothing approved". */
async function loadReviews(supabase: ServiceClient, clientId?: string): Promise<Result<Map<string, SoftLaunchReview>>> {
  let query = supabase.from("soft_launch_reviews").select("*");
  if (clientId) query = query.eq("client_id", clientId);
  const { data, error } = await query;
  if (error) return { ok: false, error: tableError(error) };
  return { ok: true, value: new Map(((data ?? []) as Row[]).map((row) => [String(row.client_id), asReview(row)])) };
}

// ---------------------------------------------------------------------------
// One client's gate

export type SoftLaunchRow = {
  clientId: string;
  company: string;
  href: string;
  today: string;
  start: string;
  settings: LiveSettings;
  progress: SoftLaunchProgress;
  checks: GateCheck[];
  recommendation: Recommendation;
  results: SoftLaunchResults;
  committed: number;
  softPace: number;
  fullPace: number;
  review: SoftLaunchReview;
  /** The approved first full-pace day (settings.full_pace_from), or null. */
  fullPaceFrom: string | null;
  /** The first full-pace day if Go Live were approved now. */
  wouldStart: string;
  /** Go Live in force today. */
  live: boolean;
  goLiveUndo: { ok: true } | { ok: false; why: string };
  summaryUndo: boolean;
  /** The client's automatic emails are paused. */
  paused: boolean;
  /** A Test Pilot client: on the tab so Go Live can be approved; never any Soft Launch email. */
  testPilot: boolean;
  /** For the client's email. */
  data: WarRoomClientData;
  cells: Cells;
};

/**
 * Leads loaded since the Go Live approval for days at full pace: pushed after it (any push: weekly,
 * nightly, Swap), first email on or after `from`. A week planned at 15 before the approval doesn't
 * count. Unreadable: counted as one (an undo is refused rather than risked).
 */
async function loadedSinceApproval(supabase: ServiceClient, clientId: string, from: string | null, approvedAt: string | null, settings: LiveSettings) {
  if (!from) return 0;
  // No record of when (the record failed): every push from two weeks before its day, to be safe.
  const since = approvedAt ?? `${addDays(from, -14)}T00:00:00Z`;
  const { data, error } = await supabase
    .from("outreach_messages")
    .select("pushed_at, planned_send_day, first_sent_at")
    .eq("client_id", clientId)
    .gt("pushed_at", since)
    .limit(5000);
  if (error) return 1;
  return ((data ?? []) as Row[]).filter((m) => (firstDayOf({ pushed_at: s(m.pushed_at), planned_send_day: s(m.planned_send_day), first_sent_at: s(m.first_sent_at) }, settings) ?? "") >= from).length;
}

function rowFor(input: { id: string; company: string; data: WarRoomClientData; cells: Cells; review: SoftLaunchReview; loaded: number; paused: boolean; testPilot: boolean; now: number }): SoftLaunchRow | null {
  const { data: d, cells, review, now } = input;
  const settings = d.data.settings;
  const start = d.data.paceStart;
  const today = d.data.today;
  // Send Days (CEO, 2026-12-10): a day the client held, or the campaign was paused, isn't one.
  const holds = d.data.holds;
  const progress = softLaunchProgress({ start, today, todayDone: todayDone({ now, settings }), settings, holds });
  if (progress.days === 0) return null;
  const doneDays = Array.from({ length: progress.completed }, (_, i) => nthSendingDay(start, i + 1, holds));
  const results = softLaunchResults({ messages: d.data.messages, events: d.data.events, replies: d.data.replies, timeZone: settings.timezone, windowTo: settings.to, from: start, to: today, days: doneDays });
  const committed = commitment(settings, start, progress.completed, holds);
  const sentDone = results.daily.reduce((n, x) => n + x.sent, 0);
  const checks = gateChecks({
    sends: sendsCell({ sent: sentDone, committed, completed: progress.completed }),
    bounce: softLaunchBounceCell({ sent: results.sent, bounced: results.bounced }),
    inbox: cells.inbox,
    running: cells.running,
    copy: cells.copy,
    replies: cells.replies,
  });
  const softPace = settings.ramp[settings.ramp.length - 1] ?? Math.min(MAX_DAILY_EMAILS, settings.daily_limit);
  return {
    clientId: input.id,
    company: input.company,
    href: `/admin/clients/${input.id}/analytics`,
    today,
    start,
    settings,
    progress,
    checks,
    recommendation: recommend(checks, softPace),
    results,
    committed,
    softPace,
    fullPace: Math.min(MAX_DAILY_EMAILS, settings.daily_limit),
    review,
    fullPaceFrom: settings.full_pace_from,
    wouldStart: goLiveFrom(start, settings, now, holds),
    live: goLiveReached(settings, today),
    goLiveUndo: goLiveUndo({ fullPaceFrom: settings.full_pace_from, now, loadedSinceApproval: input.loaded, liveEmailSent: Boolean(review.clientEmailSentAt) }),
    summaryUndo: summaryUndoable(review),
    paused: input.paused,
    testPilot: input.testPilot,
    data: d,
    cells,
  };
}

/** Listed: in the Soft Launch, or Go Live not in force yet, or the summary undecided within 5 Send Days after it. */
const listed = (r: SoftLaunchRow) => r.progress.inSoftLaunch || !r.live || (!r.review.summaryApprovedAt && r.progress.today <= r.progress.days + 5);

export type SoftLaunchPage = { rows: SoftLaunchRow[]; tableError: string | null; emailEnabled: boolean; errors: string[] };

/** The War Room's Soft Launch tab: every live client (Test Pilot ones marked) in its Soft Launch or awaiting a decision. */
export async function loadSoftLaunch(supabase: ServiceClient, now = Date.now(), only?: string): Promise<SoftLaunchPage> {
  const keep = new Map<string, WarRoomClientData>();
  const [room, reviews, emailSettings] = await Promise.all([loadWarRoom(supabase, now, keep, only, { testPilots: true }), loadReviews(supabase, only), loadEmailSettings(supabase)]);
  const ids = room.clients.map((c) => c.id);
  const { data: clientRows, error: clientRowsError } = ids.length ? await supabase.from("clients").select("id, emails_paused, is_test_pilot").in("id", ids) : { data: [], error: null };
  // Unreadable: treat every client as paused and as a Test Pilot, so no client email can go on a guess.
  const unread = Boolean(clientRowsError);
  const paused = new Set(unread ? ids : ((clientRows ?? []) as Row[]).filter((c) => c.emails_paused === true).map((c) => String(c.id)));
  const pilots = new Set(unread ? ids : ((clientRows ?? []) as Row[]).filter((c) => c.is_test_pilot === true).map((c) => String(c.id)));
  const rows: SoftLaunchRow[] = [];
  for (const c of room.clients) {
    const d = keep.get(c.id);
    if (!d) continue;
    const review = reviews.ok ? (reviews.value.get(c.id) ?? EMPTY_REVIEW) : EMPTY_REVIEW;
    const loaded = await loadedSinceApproval(supabase, c.id, d.data.settings.full_pace_from, review.goLiveApprovedAt, d.data.settings);
    const row = rowFor({ id: c.id, company: c.company, data: d, cells: c.cells, review, loaded, paused: paused.has(c.id), testPilot: pilots.has(c.id), now });
    if (row && (only || listed(row))) rows.push(row);
  }
  rows.sort((a, b) => b.progress.completed - a.progress.completed || a.company.localeCompare(b.company));
  return { rows, tableError: reviews.ok ? null : reviews.error, emailEnabled: emailSettings.templates[SOFT_LAUNCH_SUMMARY_KEY].enabled, errors: room.errors };
}

async function oneRow(supabase: ServiceClient, clientId: string, now = Date.now()): Promise<Result<{ row: SoftLaunchRow; page: SoftLaunchPage }>> {
  const page = await loadSoftLaunch(supabase, now, clientId);
  if (page.tableError) return { ok: false, error: page.tableError };
  const row = page.rows[0];
  if (!row) return { ok: false, error: page.errors[0] ?? "This client isn't live." };
  return { ok: true, value: { row, page } };
}

// ---------------------------------------------------------------------------
// Approvals

async function upsertReview(supabase: ServiceClient, clientId: string, patch: Row) {
  const { error } = await supabase.from("soft_launch_reviews").upsert({ client_id: clientId, ...patch, updated_at: new Date().toISOString() }, { onConflict: "client_id" });
  // The edit's columns first: PostgREST names a missing column with the table, which reads as "table missing".
  return error ? { ok: false as const, error: editColumnsMissing(error.message) ? SOFT_LAUNCH_EDIT_SQL_MISSING : tableError(error) } : { ok: true as const };
}

/** Writes settings.full_pace_from only while it still holds `expected` (null: not approved), so two clicks can't both win. */
async function setFullPaceFrom(supabase: ServiceClient, clientId: string, expected: string | null, next: string | null): Promise<Result<null>> {
  const { data, error } = await supabase.from("outreach_campaigns").select("settings").eq("client_id", clientId).maybeSingle();
  if (error) return { ok: false, error: error.message };
  const raw = (data?.settings && typeof data.settings === "object" ? data.settings : {}) as Row;
  if ((s(raw.full_pace_from) ?? null) !== expected) return { ok: false, error: "Someone else changed Go Live meanwhile. Refresh the page." };
  const settings = { ...raw };
  if (next) settings.full_pace_from = next;
  else delete settings.full_pace_from;
  let update = supabase.from("outreach_campaigns").update({ settings, updated_at: new Date().toISOString() }).eq("client_id", clientId);
  update = expected ? update.eq("settings->>full_pace_from", expected) : update.is("settings->>full_pace_from", null);
  const { data: changed, error: writeError } = await update.select("client_id");
  if (writeError) return { ok: false, error: writeError.message };
  if (!changed?.length) return { ok: false, error: "Someone else changed Go Live meanwhile. Refresh the page." };
  return { ok: true, value: null };
}

/**
 * Undo Go Live: only until its first full-pace day is loaded, while no push loaded leads at full pace,
 * and never once the client summary went (every summary sent is the Live variant). A released summary
 * not sent yet is withdrawn FIRST (conditional on it not being sent), so the Soft Launch run can never
 * send it in between; only then is Go Live cleared.
 */
export async function undoGoLive(supabase: ServiceClient, clientId: string, now = Date.now()): Promise<Result<null>> {
  const loaded = await oneRow(supabase, clientId, now);
  if (!loaded.ok) return loaded;
  const { row } = loaded.value;
  if (!row.goLiveUndo.ok) return { ok: false, error: row.goLiveUndo.why };
  if (row.review.summaryApprovedAt) {
    // undoSummary only clears an approval whose email hasn't gone: sent meanwhile = refused, Go Live stays.
    const withdrawn = await undoSummary(supabase, clientId);
    if (!withdrawn.ok) return { ok: false, error: `Go Live not undone: ${withdrawn.error}` };
  }
  const set = await setFullPaceFrom(supabase, clientId, row.fullPaceFrom, null);
  if (!set.ok) return { ok: false, error: row.review.summaryApprovedAt ? `${set.error} (The client summary was withdrawn: Release again to restore it.)` : set.error };
  const saved = await upsertReview(supabase, clientId, { go_live_approved_at: null, go_live_approved_by: null, full_pace_from: null });
  if (!saved.ok) return { ok: false, error: `Go Live is undone (the pace stays at ${row.softPace}), but its record wasn't cleared: ${saved.error}` };
  return { ok: true, value: null };
}

const cleanNote = (note: unknown) => (typeof note === "string" ? note.replace(/\r\n/g, "\n").trim().slice(0, NOTE_MAX) : "");

/**
 * "Release summary + Go Live" (CEO, 2026-12-11): one action. Go Live (full pace from the later of Send
 * Day 11 and the next Send Day not loaded yet; conditional write on settings.full_pace_from) and the
 * client summary's release, saved in one record: if the record fails, Go Live is taken back. The
 * summary email goes at once when day 10's sending is done, else after it (the Soft Launch run). A Test
 * Pilot client: Go Live only, never a client email. Whatever was already done is left as it is.
 */
export async function releaseAndGoLive(
  supabase: ServiceClient,
  clientId: string,
  by: string | null,
  note: unknown,
  /** The first full-pace day Rupert saw (the preview's, or the page's): refused if it moved since. */
  expectedFrom: unknown,
  /** The client's email as Rupert edited it in the preview ({ subject, body }); nothing: the generated email. */
  edit?: unknown,
  now = Date.now(),
): Promise<Result<{ from: string | null; sent: boolean; reason?: string }>> {
  const loaded = await oneRow(supabase, clientId, now);
  if (!loaded.ok) return loaded;
  const { row } = loaded.value;
  const plan = releasePlan({ fullPaceFrom: row.fullPaceFrom, review: row.review, testPilot: row.testPilot, progress: row.progress });
  if (!plan.ok) return plan;
  const shown = plan.goLive ? row.wouldStart : row.fullPaceFrom;
  if (expectedFrom !== shown) return { ok: false, error: `The start day changed (now ${shown ? dayText(shown) : "none"}): preview again.` };
  const at = new Date(now).toISOString();
  const from = plan.goLive ? row.wouldStart : row.fullPaceFrom;
  // Rupert's wording, saved with the release: a held email (paused, switched off) goes later as he wrote it.
  const edited = plan.summary ? cleanEmailEdit(edit) : null;
  if (plan.summary && edit != null && !edited) return { ok: false, error: "The edited email needs a subject and a body." };
  if (plan.goLive) {
    const set = await setFullPaceFrom(supabase, clientId, null, row.wouldStart);
    if (!set.ok) return set;
  }
  const patch: Row = {};
  if (plan.goLive) Object.assign(patch, { go_live_approved_at: at, go_live_approved_by: by, full_pace_from: row.wouldStart });
  if (plan.summary) Object.assign(patch, { summary_approved_at: at, summary_approved_by: by, client_note: cleanNote(note) });
  // The two columns only when used (an edit, or an older one to clear), so a release without edits needs no SQL.
  if (edited) Object.assign(patch, { client_email_subject: edited.subject, client_email_body: edited.body });
  else if (plan.summary && (row.review.emailSubject || row.review.emailBody)) Object.assign(patch, { client_email_subject: null, client_email_body: null });
  const saved = await upsertReview(supabase, clientId, patch);
  if (!saved.ok) {
    if (!plan.goLive) return saved;
    // The record failed: take Go Live back, so the pace never changes without its record.
    const back = await setFullPaceFrom(supabase, clientId, row.wouldStart, null);
    if (!back.ok) return { ok: false, error: `Go Live is set (full pace from ${dayText(row.wouldStart)}) WITHOUT a record: saving the record failed (${saved.error}) and taking the approval back failed too (${back.error}). Check outreach_campaigns.settings.full_pace_from for this client.` };
    return saved;
  }
  if (!plan.summary) return { ok: true, value: { from, sent: false, reason: row.testPilot ? "Test Pilot client: Go Live only, no client email." : undefined } };
  if (!clientEmailDueAtApproval(row.progress, row.review)) return { ok: true, value: { from, sent: false, reason: "The client summary goes after the last Soft Launch day's sending." } };
  // The row just loaded, with the approval just saved: no second load.
  const released: SoftLaunchRow = {
    ...row,
    fullPaceFrom: from,
    settings: { ...row.settings, full_pace_from: from },
    review: { ...row.review, summaryApprovedAt: at, summaryApprovedBy: by, note: cleanNote(note), ...(plan.goLive ? { goLiveApprovedAt: at, goLiveApprovedBy: by } : {}) },
  };
  const sent = await sendClientSummary(supabase, clientId, "approval", now, released);
  return sent.ok ? { ok: true, value: { from, ...sent.value } } : { ok: true, value: { from, sent: false, reason: sent.error } };
}

/** Undo the client summary: only while its email hasn't gone (the claim is the sent time). */
export async function undoSummary(supabase: ServiceClient, clientId: string): Promise<Result<null>> {
  const { data, error } = await supabase
    .from("soft_launch_reviews")
    .update({ summary_approved_at: null, summary_approved_by: null, updated_at: new Date().toISOString() })
    .eq("client_id", clientId)
    .is("client_email_sent_at", null)
    .select("client_id");
  if (error) return { ok: false, error: tableError(error) };
  if (!data?.length) return { ok: false, error: "The client summary was already sent: it can't be undone." };
  // Rupert's edit goes with the release it was made for: the next preview starts from the numbers of its day.
  // Best effort (the columns may not exist): a release always sets or clears them itself.
  await supabase.from("soft_launch_reviews").update({ client_email_subject: null, client_email_body: null }).eq("client_id", clientId).is("client_email_sent_at", null).is("summary_approved_at", null);
  return { ok: true, value: null };
}

/** Saves the note to the client, until the summary is released (then: Undo Summary to change it). */
export async function saveNote(supabase: ServiceClient, clientId: string, note: unknown): Promise<Result<null>> {
  const reviews = await loadReviews(supabase, clientId);
  if (!reviews.ok) return reviews;
  const review = reviews.value.get(clientId);
  if (review?.clientEmailSentAt) return { ok: false, error: "The client summary was already sent." };
  if (review?.summaryApprovedAt) return { ok: false, error: "The client summary is released: Undo Summary to change the note." };
  const saved = await upsertReview(supabase, clientId, { client_note: cleanNote(note) });
  return saved.ok ? { ok: true, value: null } : saved;
}

// ---------------------------------------------------------------------------
// The client's email

type Rendered = { to: string; subject: string; body: string; paused: boolean; variant: "live" | "continuing" };

function renderFrom(row: SoftLaunchRow, client: Row, template: { subject: string; body: string }, signature: string, note: string, asLive = false): Result<Rendered & { clientResults: SoftLaunchResults }> {
  const to = clientAddress(client);
  if (!to) return { ok: false, error: "This client has no email address." };
  const { settings, start, progress } = row;
  const last = progress.lastDay ?? row.today;
  const end = last < row.today ? last : row.today;
  const d = row.data.data;
  const days = Array.from({ length: Math.min(progress.completed, progress.days) }, (_, i) => nthSendingDay(start, i + 1, d.holds));
  // What the client may count: only the replies Rupert passed to their Investor Inbox, as their Campaign Analytics.
  const results = softLaunchResults({ messages: d.messages, events: d.events, replies: d.replies.filter((r) => r.visibility === "released"), timeZone: settings.timezone, windowTo: settings.to, from: start, to: end, days });
  // `asLive`: the release's preview, as the email will go once Go Live is part of the action.
  const liveFrom = row.fullPaceFrom ?? (asLive ? row.wouldStart : null);
  const variant = liveFrom ? "live" : "continuing";
  const values = clientEmailValues({
    variant,
    days: progress.days,
    softPace: row.softPace,
    fullPace: row.fullPace,
    results,
    committed: commitment(settings, start, Math.min(progress.completed, progress.days), d.holds),
    inboxOk: row.cells.inbox.state === "ok",
    copyOk: row.cells.copy.state === "ok",
    fullDays: daysAtPace(results.daily, (day) => paceCap(settings, start, day, d.holds)),
    liveFrom,
    note,
  });
  const rendered = renderEmail(template, {
    greeting: greetingFor(client),
    first_name: firstNameOf(client),
    company: String(client.company_name ?? "").slice(0, 200),
    portal_link: `${PORTAL_URL}/portal/live-campaign/soft-launch`,
    signature,
    ...values,
  });
  return { ok: true, value: { to, subject: rendered.subject, body: rendered.body, paused: client.emails_paused === true, variant, clientResults: results } };
}

/**
 * The client's email as "Release summary + Go Live" would send it (the Live variant, from the day Go
 * Live would start, or its approved day), with the client's own numbers (released replies only) as
 * the summary counts them. Sends nothing.
 */
export async function previewClientSummary(supabase: ServiceClient, clientId: string, note?: unknown): Promise<Result<Rendered & { summary: string[]; from: string | null; final: boolean; edited: boolean }>> {
  const loaded = await oneRow(supabase, clientId);
  if (!loaded.ok) return loaded;
  const { row } = loaded.value;
  const [client, settings] = await Promise.all([loadClientRow(supabase, clientId), loadEmailSettings(supabase)]);
  const rendered = renderFrom(row, client, settings.templates[SOFT_LAUNCH_SUMMARY_KEY], settings.signature, note === undefined ? row.review.note : cleanNote(note), true);
  if (!rendered.ok) return rendered;
  const { clientResults, ...generated } = rendered.value;
  // Released with Rupert's wording: that is the email (as sent, or as it will go).
  const edited = Boolean((row.review.summaryApprovedAt || row.review.clientEmailSentAt) && row.review.emailSubject && row.review.emailBody);
  const email = edited ? { ...generated, subject: String(row.review.emailSubject), body: String(row.review.emailBody) } : generated;
  // `from`: the first full-pace day the email names (the release refuses if it moved). `final`: day 10's sending is done.
  const from = row.fullPaceFrom ?? row.wouldStart;
  return { ok: true, value: { ...email, summary: resultsLines(clientResults).map((l) => l.replace(/^- /, "")), from, final: row.progress.completed >= row.progress.days, edited } };
}

/**
 * Sends the client's summary once: only when approved, switched on (Forms → Emails), the client's
 * emails not paused, and day 10's sending done. Claimed on soft_launch_reviews.client_email_sent_at
 * before sending (given back if the send fails), so the cron and an approval at the same moment never
 * send it twice. `approval`: Rupert's click (logged as manual); `scheduled`: the Soft Launch run after day 10's sending.
 */
export async function sendClientSummary(
  supabase: ServiceClient,
  clientId: string,
  mode: "scheduled" | "approval",
  now = Date.now(),
  /** The client's row when the caller has just loaded it. */
  preloaded?: SoftLaunchRow,
): Promise<Result<{ sent: boolean; reason?: string }>> {
  const settings = await loadEmailSettings(supabase);
  const template = settings.templates[SOFT_LAUNCH_SUMMARY_KEY];
  if (!template.enabled) return { ok: true, value: { sent: false, reason: "The Soft Launch Summary email is switched off (Forms → Emails)." } };
  let row = preloaded;
  if (!row) {
    const loaded = await oneRow(supabase, clientId, now);
    if (!loaded.ok) return loaded;
    row = loaded.value.row;
  }
  if (row.testPilot) return { ok: true, value: { sent: false, reason: "Test Pilot clients never get the client summary." } };
  if (!row.review.summaryApprovedAt) return { ok: true, value: { sent: false, reason: "The client summary isn't approved." } };
  if (row.review.clientEmailSentAt) return { ok: true, value: { sent: false, reason: "Already sent." } };
  if (row.progress.completed < row.progress.days) return { ok: true, value: { sent: false, reason: "The Soft Launch's last day isn't done yet." } };
  // Only the Live variant is ever sent (CEO, 2026-12-11): without Go Live, no client email.
  if (!row.fullPaceFrom) return { ok: true, value: { sent: false, reason: "Go Live isn't approved: no client email." } };
  const client = await loadClientRow(supabase, clientId);
  if (client.is_test_pilot === true) return { ok: true, value: { sent: false, reason: "Test Pilot clients never get the client summary." } };
  if (client.emails_paused === true) return { ok: true, value: { sent: false, reason: PAUSED_REASON } };

  const at = new Date(now).toISOString();
  const { data: claimed, error } = await supabase
    .from("soft_launch_reviews")
    .update({ client_email_sent_at: at, updated_at: at })
    .eq("client_id", clientId)
    .is("client_email_sent_at", null)
    .not("summary_approved_at", "is", null)
    .select("*");
  if (error) return { ok: false, error: tableError(error) };
  if (!claimed?.length) return { ok: true, value: { sent: false, reason: "Already sent, or no longer approved." } };
  const release = () => supabase.from("soft_launch_reviews").update({ client_email_sent_at: null }).eq("client_id", clientId).eq("client_email_sent_at", at);

  const rendered = renderFrom(row, client, template, settings.signature, String((claimed[0] as Row).client_note ?? ""));
  // The client never sees Rupert's own count; the preview does (previewClientSummary).
  if (!rendered.ok) {
    await release();
    return { ok: true, value: { sent: false, reason: rendered.error } };
  }
  // Rupert's wording from the release's preview, word for word; else the email as generated now.
  const own = cleanEmailEdit({ subject: (claimed[0] as Row).client_email_subject, body: (claimed[0] as Row).client_email_body });
  const subject = own?.subject ?? rendered.value.subject;
  const body = own?.body ?? rendered.value.body;
  let sent: Awaited<ReturnType<typeof sendClientEmail>>;
  try {
    sent = await sendClientEmail(supabase, {
      clientId,
      kind: mode === "approval" ? "manual" : "automatic",
      templateKey: SOFT_LAUNCH_SUMMARY_KEY,
      to: [rendered.value.to],
      subject,
      text: body,
      html: plainEmailHtml(body),
    });
  } catch (err) {
    sent = { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  if (!sent.ok) {
    await release();
    return { ok: false, error: sent.reason };
  }
  const { error: variantError } = await supabase.from("soft_launch_reviews").update({ client_email_variant: rendered.value.variant }).eq("client_id", clientId);
  if (variantError) {
    console.error(`Soft Launch summary for ${clientId}: sent, but its variant wasn't recorded: ${variantError.message}`);
    return { ok: true, value: { sent: true, reason: `Sent, but its variant wasn't recorded: ${variantError.message}` } };
  }
  return { ok: true, value: { sent: true } };
}

// ---------------------------------------------------------------------------
// The Soft Launch run (/api/cron/soft-launch, 22:15 UTC weekdays, after the day's sending window):
// Rupert's day-10 gate email, the client's summary

async function sendGateOnce(supabase: ServiceClient, row: SoftLaunchRow, now: number) {
  const at = new Date(now).toISOString();
  // A row for the client first (the claim is an update), then the claim itself.
  await supabase.from("soft_launch_reviews").upsert({ client_id: row.clientId }, { onConflict: "client_id", ignoreDuplicates: true });
  const { data: claimed, error } = await supabase.from("soft_launch_reviews").update({ gate_sent_at: at, updated_at: at }).eq("client_id", row.clientId).is("gate_sent_at", null).select("client_id");
  if (error || !claimed?.length) return { sent: false, reason: error ? tableError(error) : "already sent" };
  const email = adminEmail({
    company: row.company,
    day: Math.min(row.progress.completed, row.progress.days),
    days: row.progress.days,
    checks: row.checks,
    results: row.results,
    link: `${PORTAL_URL}${SOFT_LAUNCH_PATH}`,
    softPace: row.softPace,
    goLive: row.fullPaceFrom ? `approved, ${row.fullPace} a day from ${dayText(row.fullPaceFrom)}` : `${row.fullPace} a day from ${dayText(row.wouldStart)} if released now`,
  });
  const sent = await sendAdminEmail(email.subject, email.body);
  if (!sent.ok) await supabase.from("soft_launch_reviews").update({ gate_sent_at: null }).eq("client_id", row.clientId).eq("gate_sent_at", at);
  return { sent: sent.ok, reason: sent.ok ? undefined : sent.reason };
}

/**
 * One client at the Soft Launch run: whichever Soft Launch email is due (emailsDue). Today counts as
 * done once its sending window has closed and it sent (a Send Day). Every email is claimed first, so
 * two runs never send one twice. Test Pilot clients, a missing table, a client outside its Soft
 * Launch: nothing.
 */
export async function softLaunchFor(supabase: ServiceClient, clientId: string, now = Date.now()): Promise<{ sent: string[]; errors: string[] }> {
  const out = { sent: [] as string[], errors: [] as string[] };
  // Cheap first: most days nothing is due, and the full gate reads Instantly.
  const [{ data: campaign }, reviews] = await Promise.all([
    supabase
      .from("outreach_campaigns")
      .select("settings, live_at, send_start_day, paused_at, holiday_paused_at, instantly_campaign_id, instantly_campaign_ids, group_campaigns")
      .eq("client_id", clientId)
      .maybeSingle(),
    loadReviews(supabase, clientId),
  ]);
  if (!campaign?.live_at) return out;
  if (!reviews.ok) {
    out.errors.push(reviews.error);
    return out;
  }
  const settings = asLiveSettings(campaign.settings);
  const start = paceStartOf({ liveAt: String(campaign.live_at), sendStartDay: s(campaign.send_start_day), settings });
  const holds = await loadSendDays(supabase, clientId, { ...campaign, settings }, now);
  const progress = softLaunchProgress({ start, today: localDate(now, settings.timezone), todayDone: todayDone({ now, settings }), settings, holds });
  const early = emailsDue({ progress, review: reviews.value.get(clientId) ?? EMPTY_REVIEW, goLiveApproved: Boolean(settings.full_pace_from) });
  if (!early.gate && !early.client) return out;
  const loaded = await oneRow(supabase, clientId, now);
  if (!loaded.ok) {
    out.errors.push(loaded.error);
    return out;
  }
  const row = loaded.value.row;
  // Test Pilot clients: on the tab for Go Live, never any Soft Launch email.
  if (row.testPilot) return out;
  const due = emailsDue({ progress: row.progress, review: row.review, goLiveApproved: Boolean(row.fullPaceFrom) });
  if (due.gate) {
    const result = await sendGateOnce(supabase, row, now);
    if (result.sent) out.sent.push("gate");
    else if (result.reason !== "already sent") out.errors.push(`gate: ${result.reason}`);
  }
  if (due.client) {
    const result = await sendClientSummary(supabase, clientId, "scheduled", now, row);
    if (!result.ok) out.errors.push(`client: ${result.error}`);
    else if (result.value.sent) out.sent.push("client");
  }
  return out;
}

/** The Soft Launch run: every live client, one by one (errors per client, never stopping the others). */
export async function runSoftLaunch(supabase: ServiceClient, now = Date.now()): Promise<{ clients: number; sent: string[]; errors: string[] }> {
  const { data, error } = await supabase.from("outreach_campaigns").select("client_id, instantly_campaign_id, instantly_campaign_ids, group_campaigns").not("live_at", "is", null);
  if (error) return { clients: 0, sent: [], errors: [error.message] };
  const sent: string[] = [];
  const errors: string[] = [];
  // Test Pilots are filtered per client (softLaunchFor); the demo client never gets that far.
  const demo = await demoClients(supabase);
  if (demo.note) errors.push(demo.note);
  const ids = ((data ?? []) as Row[]).filter((r) => !demo.ids.has(String(r.client_id)) && !isDemoCampaignRow(r)).map((r) => String(r.client_id));
  for (const id of ids) {
    try {
      const one = await softLaunchFor(supabase, id, now);
      sent.push(...one.sent.map((k) => `${id}: ${k}`));
      errors.push(...one.errors.map((e) => `${id}: ${e}`));
    } catch (err) {
      errors.push(`${id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { clients: ids.length, sent, errors };
}
