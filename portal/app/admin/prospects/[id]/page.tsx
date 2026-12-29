import Link from "next/link";
import { notFound } from "next/navigation";
import { AddClientButton } from "@/app/admin/add-client-panel";
import { BackLink } from "@/components/back-link";
import { PageHeader } from "@/components/page-header";
import { isServiceRoleConfigured } from "@/lib/env";
import { STATUS_LABEL, answerText, dayIn, describeLeadSource, formatWhen } from "@/lib/prospects/core";
import { clientPrefill } from "@/lib/prospects/prefill";
import { ADMIN_TIME_ZONE, loadProspect, type CallRow } from "@/lib/prospects/server";
import { createServiceClient } from "@/lib/supabase/admin";
import { FollowUpEditor } from "@/app/admin/pipeline-follow-up";
import { prospectStage } from "@/lib/pipeline/core";
import { itemsOf } from "@/lib/pipeline/server";
import { followUpView } from "@/lib/pipeline/view";
import { formatDay } from "@/lib/pipeline/core";
import { analysisStatusNow, factViews, reviewState, storedReview, wordCount } from "@/lib/prospects/call-review";
import { loadTranscripts } from "@/lib/prospects/call-review-server";
import { meetStatus, type MeetStatusView } from "@/lib/calls/meet";
import { lastAccessFailure, loadFetchRows, meetConnection } from "@/lib/calls/meet-server";
import { agreementState, relationshipOf, type RelationshipSource } from "@/lib/relationship";
import { CallTranscript, type TranscriptView } from "./call-transcript";
import { PrepBrief, PrepEmail, type PanelProspect } from "./prospect-panel";

// Refresh brief researches the web in a server action on this page.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const EMAIL_STATUS: Record<string, string> = {
  scheduled: "Scheduled",
  sent: "Sent",
  failed: "Failed",
  cancelled: "Cancelled",
};

function emailLine(label: string, status: CallRow["prep_email_status"], at: string | null, error?: string | null) {
  if (!status) return `${label}: not scheduled`;
  const when = at ? ` · ${formatWhen(at, null, ADMIN_TIME_ZONE)}` : "";
  return `${label}: ${EMAIL_STATUS[status] ?? status}${when}${status === "failed" && error ? ` (${error})` : ""}`;
}

export default async function ProspectPage({ params }: { params: { id: string } }) {
  if (!isServiceRoleConfigured() || !/^[0-9a-f-]{36}$/i.test(params.id)) notFound();
  const supabase = createServiceClient();
  const loaded = await loadProspect(supabase, params.id);
  if (!loaded.ok) {
    if (loaded.error === "Prospect not found.") notFound();
    return (
      <>
        <BackLink href="/admin" label="← Clients & Prospects" />
        <p className="text-body-sm text-error">{loaded.error}</p>
      </>
    );
  }
  const { prospect, calls } = loaded;
  const shownCalls = calls.filter((c) => c.status !== "RESCHEDULED");
  const latest = shownCalls[0] ?? calls[0] ?? null;
  const answers = Object.entries(latest?.responses ?? {})
    .filter(([name]) => !["name", "email", "location", "title", "rescheduleReason", "attendeePhoneNumber"].includes(name))
    .map(([name, a]) => ({ name, label: a.label, value: answerText(a.value) }))
    .filter((a): a is { name: string; label: string; value: string } => Boolean(a.value));
  const source = describeLeadSource(prospect.utm, ADMIN_TIME_ZONE);

  // Notes and the follow-up. Once the agreements are out they belong to the clients row.
  const person = prospect.client_id ? { clientId: prospect.client_id } : { prospectId: prospect.id };
  const [entries, linkedRead] = await Promise.all([
    itemsOf(supabase, person),
    // The clients row made from this prospect: a client only once signed and paid (lib/relationship.ts).
    prospect.client_id
      ? supabase
          .from("clients")
          .select("id, service_order_agreed_at, payment_received_at, archived_at, is_test_pilot, is_match_only, sow_confirmed_at, statement_of_work_content, service_order_content, setup_invoice_url")
          .eq("id", prospect.client_id)
          .maybeSingle<RelationshipSource & { id: string }>()
      : null,
  ]);
  const linkedClient = linkedRead?.data ?? null;
  // "client", "prospect" (Agreements) or null (no clients row, or one outside the rule, as a test pilot).
  const relationship = linkedClient ? relationshipOf(linkedClient) : null;
  const statusText =
    relationship === "client"
      ? "Client"
      : relationship === "prospect"
        ? ["Agreements", agreementState(linkedClient!)].filter(Boolean).join(" · ")
        : STATUS_LABEL[prospect.status];
  const live = shownCalls.filter((c) => c.status === "ACCEPTED" || c.status === "PENDING");
  const stage = prospect.client_id
    ? "link_sent"
    : prospectStage({
        status: prospect.status,
        hasUpcomingCall: live.some((c) => c.end_time && Date.parse(c.end_time) > Date.now()),
        hadCall: shownCalls.some((c) => c.status === "ACCEPTED" && c.end_time && Date.parse(c.end_time) <= Date.now()),
      }) ?? "lead";
  const followUp = followUpView({
    person,
    who: prospect.name || prospect.email,
    stage,
    items: entries.ok ? entries.items : [],
    today: dayIn(ADMIN_TIME_ZONE),
    timeZone: ADMIN_TIME_ZONE,
  });
  // Notes typed into the outcome form this panel replaced (2026-12-15) stay readable.
  if (prospect.outcome_notes?.trim()) {
    followUp.log.push({
      id: "outcome-notes",
      kind: "note",
      text: prospect.outcome_notes.trim(),
      when: `${prospect.outcome_at ? formatWhen(prospect.outcome_at, null, ADMIN_TIME_ZONE) : "Earlier"} · after the call`,
    });
  }

  // Call transcripts: one per call that has taken place (or already has one).
  const transcripts = await loadTranscripts(supabase, prospect.id);
  const today = dayIn(ADMIN_TIME_ZONE);
  const when = (iso: string | null) => (iso ? formatWhen(iso, null, ADMIN_TIME_ZONE) : null);
  const byCall = new Map((transcripts.ok ? transcripts.rows : []).map((row) => [row.prospect_call_id, row]));
  const pastCalls = shownCalls.filter(
    (c) => byCall.has(c.id) || (c.status === "ACCEPTED" && c.start_time && Date.parse(c.start_time) <= Date.now()),
  );
  const transcriptView = (callId: string): TranscriptView | null => {
    const row = byCall.get(callId);
    if (!row) return null;
    const review = storedReview(row.analysis);
    const state = reviewState(row.review);
    const facts = review ? factViews(review, state, { heard_from: prospect.heard_from }) : [];
    const shown = new Set(facts.map((f) => f.key));
    return {
      id: row.id,
      body: row.body,
      words: wordCount(row.body),
      source: row.source,
      added: [when(row.updated_at), row.added_by].filter(Boolean).join(" · "),
      status: analysisStatusNow(row.analysis_status, row.analysis_started_at),
      error: row.analysis_status === "running" ? "it did not finish" : row.analysis_error,
      analyzed: when(row.analyzed_at),
      review,
      facts,
      earlierAccepted: state.facts.filter((f) => f.decision === "accepted" && !shown.has(f.key)),
      followUpSet: state.followUp ? { text: state.followUp.text, day: formatDay(state.followUp.dueOn, today), when: when(state.followUp.at) ?? "" } : null,
      promisesNoted: state.promisesNoted ? when(state.promisesNoted.at) : null,
    };
  };
  // Google Meet fetch state for the calls still without a transcript.
  const waiting = pastCalls.filter((c) => !byCall.has(c.id));
  const connection = meetConnection();
  const [fetchRows, accessFailedAt] =
    waiting.length && connection.connected ? await Promise.all([loadFetchRows(supabase, waiting.map((c) => c.id)), lastAccessFailure(supabase)]) : [null, null];
  const meetView = (call: CallRow): MeetStatusView | null => {
    if (byCall.has(call.id)) return null;
    const row = fetchRows?.get(call.id) ?? null;
    return meetStatus(call, {
      connected: connection.connected,
      missing: connection.missing,
      problem: connection.problem,
      row,
      now: Date.now(),
      checkedText: when(row?.last_attempt_at ?? null),
      trackingOff: connection.connected && !fetchRows,
      accessFailedText: when(accessFailedAt),
    });
  };
  const openFollowUpNow = followUp.dueOn ? { text: followUp.nextStep, day: formatDay(followUp.dueOn, today) } : null;

  const panel: PanelProspect = {
    id: prospect.id,
    email: prospect.email,
    name: prospect.name,
    status: prospect.status,
    brief: prospect.brief,
    briefStatus: prospect.brief_status,
    briefError: prospect.brief_error,
    briefAt: prospect.brief_at,
    converted: Boolean(prospect.client_id),
  };

  return (
    <>
      <BackLink href="/admin" label="← Clients & Prospects" />
      <PageHeader
        title={prospect.name || prospect.email}
        description={[prospect.company_name, prospect.email, statusText].filter(Boolean).join(" · ")}
        actions={
          <div className="flex flex-wrap items-center gap-sm">
            <Link
              prefetch={false}
              href={`/admin/call-guide?prospect=${prospect.id}`}
              className="rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary no-underline transition-colors duration-hover hover:text-heading"
            >
              Open Call Guide
            </Link>
            {prospect.client_id ? (
              // Still a prospect: the clients row holds the SoW, Service Order and invoice steps.
              <Link prefetch={false} href={`/admin/clients/${prospect.client_id}`} className="rounded-md bg-primary px-md py-sm text-body-sm text-white no-underline hover:bg-primary-hover">
                {relationship === "client" ? "Open Client →" : "Agreements →"}
              </Link>
            ) : (
              <AddClientButton label="Convert to Client" initial={clientPrefill(prospect)} />
            )}
          </div>
        }
      />

      <div className="grid gap-lg lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <PrepBrief prospect={panel} />
        <div className="grid content-start gap-lg">
          <section className="rounded-card border border-border bg-surface px-lg py-md">
            <h2 className="text-h4">Calls</h2>
            {shownCalls.length === 0 ? <p className="mt-sm text-body-sm text-muted">No calls.</p> : null}
            <ul className="mt-sm grid gap-md">
              {shownCalls.map((call) => (
                <li key={call.id} className="text-body-sm">
                  <p className="text-body">
                    {formatWhen(call.start_time, call.end_time, ADMIN_TIME_ZONE)}
                    <span className="ml-sm text-label uppercase tracking-label text-muted">{call.status.toLowerCase()}</span>
                  </p>
                  <p className="text-muted">{call.event_title}</p>
                  {call.video_url && call.status === "ACCEPTED" ? (
                    <a href={call.video_url} target="_blank" rel="noreferrer" className="text-primary">
                      Join link
                    </a>
                  ) : null}
                  <p className="mt-xs text-muted">{emailLine("Prep email (30 min before)", call.prep_email_status, call.prep_email_at, call.prep_email_error)}</p>
                  {call.checkin_email_status ? <p className="text-muted">{emailLine("Check-in (after the call)", call.checkin_email_status, call.checkin_email_at)}</p> : null}
                  {call.cancellation_reason ? <p className="text-muted">Cancelled: {call.cancellation_reason}</p> : null}
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-card border border-border bg-surface px-lg py-md">
            <h2 className="text-h4">What They Told Us</h2>
            <dl className="mt-sm grid gap-sm text-body-sm">
              {answers.map((a) => (
                <div key={a.name}>
                  <dt className="text-label uppercase tracking-label text-muted">{a.label}</dt>
                  <dd className="text-body">{a.value}</dd>
                </div>
              ))}
              {prospect.heard_from && !answers.some((a) => /hear/i.test(a.name)) ? (
                <div>
                  <dt className="text-label uppercase tracking-label text-muted">Heard About Us</dt>
                  <dd className="text-body">{prospect.heard_from}</dd>
                </div>
              ) : null}
              {source.cameFrom ? (
                <div>
                  <dt className="text-label uppercase tracking-label text-muted">Came from (tracked by the site)</dt>
                  <dd className="text-body">{source.cameFrom}</dd>
                </div>
              ) : null}
              {source.firstVisit ? (
                <div>
                  <dt className="text-label uppercase tracking-label text-muted">First visit</dt>
                  <dd className="text-body">{source.firstVisit}</dd>
                </div>
              ) : null}
              {source.campaign ? (
                <div>
                  <dt className="text-label uppercase tracking-label text-muted">Campaign</dt>
                  <dd className="text-body">{source.campaign}</dd>
                </div>
              ) : null}
              {answers.length === 0 && !prospect.heard_from && !source.cameFrom ? <p className="text-muted">Nothing beyond name and email.</p> : null}
            </dl>
          </section>
          <section className="rounded-card border border-border bg-surface px-lg py-md">
            <h2 className="mb-md text-h4">Notes &amp; Follow-Up</h2>
            {entries.ok ? <FollowUpEditor view={followUp} /> : <p className="text-body-sm text-error">{entries.error}</p>}
          </section>
          <PrepEmail prospectId={prospect.id} />
        </div>
      </div>

      {pastCalls.length ? (
        <div className="mt-lg grid gap-lg">
          {transcripts.ok ? (
            pastCalls.map((call) => (
              <CallTranscript
                key={call.id}
                prospectId={prospect.id}
                callId={call.id}
                callWhen={formatWhen(call.start_time, call.end_time, ADMIN_TIME_ZONE)}
                today={today}
                transcript={transcriptView(call.id)}
                openFollowUp={openFollowUpNow}
                meet={meetView(call)}
              />
            ))
          ) : (
            <section className="rounded-card border border-border bg-surface px-lg py-md">
              <h2 className="text-h4">Call Transcript</h2>
              <p className="mt-sm text-body-sm text-error">{transcripts.error}</p>
            </section>
          )}
        </div>
      ) : null}
    </>
  );
}
