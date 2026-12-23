"use client";
import { askConfirm } from "@/components/confirm-dialog";

import { loadPanel } from "@/app/admin/clients/[id]/setup/panel-load";
import { useEffect, useRef, useState } from "react";
import {
  draftGoLiveEmailAction,
  checkReplyTrackingAction,
  activateNowAction,
  addLeadsPausedAction,
  resolveStuckLaunchAction,
  sendSummaryNowAction,
  goLiveTestAction,
  pushGoLiveAction,
  pollTestInboxAction,
  startTestInboxAction,
  checkInboxAction,
  setWarmupAction,
  stopCampaignAdminAction,
  linkInboxAction,
  loadLiveAction,
  markInvoiceAction,
  pushApprovedAction,
  createGroupCampaignsAction,
  saveLiveSettingsAction,
  sendTestAction,
  setPausedAction,
  startWave2Action,
} from "@/app/admin/outreach-live-actions";
import { FlowLayout, FlowPanel } from "@/components/flow/flow-layout";
import { InfoButton } from "@/components/flow/modal-button";
import { inputClass, primaryButton, secondaryButton } from "@/app/admin/clients/[id]/setup/shared";
import { StripeInvoicePicker } from "@/app/admin/stripe-invoice-picker";
import { AutoTextarea } from "@/components/email-body-field";
import type { LiveSettings } from "@/lib/outreach/live";
import type { LiveState } from "@/lib/outreach/live-server";
import { formatDateTime } from "@/lib/format";
import { LiveBanner } from "@/components/live-banner";
import { SendingPlanTable } from "@/components/sending-plan-table";
import { NextBatchCard } from "@/app/admin/clients/[id]/setup/next-batch-card";
import { batchComplete, firstSendText } from "@/lib/outreach/presend";
import { stopReasonLabel } from "@/lib/outreach/stop";
import { StopCampaign } from "@/components/stop-campaign";

type Message = { kind: "ok" | "error"; text: string } | null;
type StateResult = { ok: true; state: LiveState; [key: string]: unknown } | { ok: false; error: string };

function Check({ done, label, detail }: { done: boolean; label: string; detail?: React.ReactNode }) {
  return (
    <li className="flex gap-sm">
      <span className={done ? "text-success" : "text-muted"} aria-hidden="true">
        {done ? "✓" : "○"}
      </span>
      <span>
        <span className={done ? "text-heading" : "text-secondary"}>{label}</span>
        {detail ? <span className="block text-muted">{detail}</span> : null}
      </span>
    </li>
  );
}

export function LivePanel({ clientId }: { clientId: string }) {
  const [state, setState] = useState<LiveState | null>(null);
  const [settings, setSettings] = useState<LiveSettings | null>(null);
  const [invoice, setInvoice] = useState("");
  const [linkEmail, setLinkEmail] = useState("");
  const [rampText, setRampText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [email, setEmail] = useState<{ subject: string; body: string } | null>(null);

  async function draftEmail() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await draftGoLiveEmailAction(clientId, invoice);
      if (!result.ok) setMessage({ kind: "error", text: result.error });
      else {
        setEmail(result.email);
        if (result.paused) setMessage({ kind: "ok", text: "Automatic emails are paused for this client. This one still goes out, because you send it yourself." });
      }
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Something went wrong." });
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  // Test Pilot only: Rupert signs in with the test inbox, as the client would.
  // Waiting for the sign-in locks only the connect buttons, never the panel.
  const [connecting, setConnecting] = useState(false);

  function stopConnecting() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setConnecting(false);
  }

  async function connectTestInbox(provider: "google" | "microsoft") {
    setMessage(null);
    const popup = window.open("about:blank", "rupert-inbox", "width=520,height=680");
    setConnecting(true);
    const started = await startTestInboxAction(clientId, provider).catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : "Something went wrong." }));
    if (!started.ok) {
      popup?.close();
      setConnecting(false);
      setMessage({ kind: "error", text: started.error });
      return;
    }
    if (popup) popup.location.href = started.authUrl;
    else window.open(started.authUrl, "_blank");
    const until = Date.now() + 5 * 60_000;
    const poll = async () => {
      const result = await pollTestInboxAction(clientId).catch(() => null);
      if (!result || !result.ok || result.state === "failed" || (result.state === "pending" && Date.now() > until)) {
        stopConnecting();
        setMessage({ kind: "error", text: !result ? "Lost the connection. Try again." : !result.ok ? result.error : (result.message ?? "The sign-in timed out. Try again.") });
        return;
      }
      if (result.state === "connected") {
        popup?.close();
        const loaded = await loadLiveAction(clientId);
        if (loaded.ok) apply(loaded.state);
        stopConnecting();
        setMessage({ kind: "ok", text: "Inbox connected." });
        return;
      }
      timer.current = setTimeout(poll, 3000);
    };
    timer.current = setTimeout(poll, 3000);
  }

  function apply(next: LiveState) {
    setState(next);
    setSettings(next.settings);
    setRampText(next.settings.ramp.join(", "));
    setInvoice(next.invoice.url ?? "");
  }

  useEffect(() => {
    void (async () => {
      // With the page's other panels, in one request (`panel-load`): they read the same contacts.
      const result = await loadPanel("live", clientId);
      if (result.ok) apply(result.state);
      else setMessage({ kind: "error", text: result.error });
    })();
  }, [clientId]);

  // The result of Check Again, shown right under the inbox line (the panel's own message is at the bottom).
  const [inboxNote, setInboxNote] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  async function run(work: () => Promise<StateResult>, success?: (result: Extract<StateResult, { ok: true }>) => string) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await work();
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return false;
      }
      apply(result.state);
      // An action can succeed (fresh state) and still report a failure, e.g. Add leads.
      if (success) setMessage({ kind: (result as { failed?: unknown }).failed ? "error" : "ok", text: success(result) });
      return true;
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Something went wrong." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!state || !settings) {
    return message ? <p role="alert" className="mt-lg text-body-sm text-error">{message.text}</p> : null;
  }

  const live = state.live;
  const field = (patch: Partial<LiveSettings>) => setSettings((current) => (current ? { ...current, ...patch } : current));
  const settingsDirty = JSON.stringify(settings) !== JSON.stringify(state.settings);

  const stage = state.requested && !state.testMode && !live ? state.launch.stage : null;
  const rightEmpty = !live && !(state.requested && !state.testMode) && !(state.inbox && state.groupCampaigns.length > 0) && state.plan.length === 0;

  return (
    <section id="setup-go-live" className="mt-lg">
      {state.testMode || state.redirected || !state.instantlyReady ? (
        <div className="mb-md grid gap-sm">
          {state.testMode ? (
            <p className="rounded-card border border-warning/40 px-md py-sm text-body-sm text-warning">
              Test mode (Test Pilot client): every email goes to{" "}
              <strong>{state.testRecipient ? state.testRecipient.replace("@", "+…@") : "nobody yet — set a test inbox below"}</strong>, never to the
              investors on the list. You take the client&apos;s steps here: connect an inbox, mark the invoice paid, Go Live. Sends run every
              day, minutes apart, so the whole sequence arrives within the hour.
            </p>
          ) : null}
          {state.redirected ? (
            <p className="rounded-card border border-warning/40 px-md py-sm text-body-sm text-warning">
              Test run: every email goes to{" "}
              <strong>{state.testRecipient ? state.testRecipient.replace("@", "+…@") : "nobody yet — set a test inbox below"}</strong>, never to the
              investors on the list
              {settings.contact_limit > 0 ? `, and at most ${settings.contact_limit} contacts go out` : ""}. Everything else is real: the
              client&apos;s approval, the pace (weekdays, days between emails), the daily batches and reply tracking.
            </p>
          ) : null}
          {!state.instantlyReady ? (
            <p className="text-body-sm text-warning">
              Instantly isn&apos;t set up: add INSTANTLY_API_KEY and INSTANTLY_WEBHOOK_SECRET in Vercel.
            </p>
          ) : null}
        </div>
      ) : null}

      <FlowLayout
        left={
          <>
            <FlowPanel
              title="Go Live"
              tone={stage === "ready" || stage === "added" || stage === "stuck" ? "mine" : "plain"}
              actions={
                <InfoButton title="Go Live">
                  <p>
                    Setup step 4. Once the campaign is built, paste the first monthly invoice and send the launch package (the invoice and
                    an email). The client connects their inbox, pays and approves the launch; you get an email and click Go Live within
                    24 hours. Then the daily batches go out on their own.
                  </p>
                </InfoButton>
              }
            >
              {stage === "ready" ? (
                <div className="grid gap-sm">
                  <button
                    type="button"
                    className="w-full rounded-md px-lg py-sm text-body text-white disabled:opacity-40"
                    style={{ backgroundColor: "#2c4a6e" }}
                    disabled={busy || state.gaps.length > 0 || !batchComplete(state.nextBatch)}
                    title={state.gaps.join(" ") || (!batchComplete(state.nextBatch) ? "Check the next batch first: Add Leads opens once it is ready." : undefined)}
                    onClick={async () => {
                      if (!(await askConfirm(`Create the Instantly campaign, paused, and add the next batch (${state.nextBatch.ready} contacts)? Nothing is sent and the client isn't told. You check the leads in Instantly, then Activate.`))) return;
                      void run(
                        () => addLeadsPausedAction(clientId),
                        (r) => (r.failed ? `Not added: ${String(r.note)}` : `${String(r.added)} leads added to a paused campaign. Check every address in Instantly → Leads, then Activate.`),
                      );
                    }}
                  >
                    {busy ? "Working…" : "Add Leads (Paused)"}
                  </button>
                  {!batchComplete(state.nextBatch) ? (
                    <span className="text-body-sm text-warning">Opens once the next batch is checked and ready.</span>
                  ) : (
                    <span className="text-body-sm text-secondary">
                      Adds the {state.nextBatch.ready} ready contact{state.nextBatch.ready === 1 ? "" : "s"} to a paused Instantly campaign. Nothing is sent. Send yourself a test first (below) if you haven&apos;t.
                    </span>
                  )}
                </div>
              ) : stage === "added" ? (
                <div className="space-y-sm">
                  <p className="text-body text-heading">
                    {state.launch.addedCount} leads are in a <strong>paused</strong> Instantly campaign
                    {state.launch.addedAt ? ` (added ${formatDateTime(state.launch.addedAt)})` : ""}. Nothing has been sent.
                  </p>
                  <p className="text-body-sm text-secondary">
                    In Instantly, open “{state.redirected ? "TEST · " : ""}… · investor outreach”
                    {state.launch.campaignId ? ` (${state.launch.campaignId.includes(",") ? "ids" : "id"} ${state.launch.campaignId})` : ""} → Leads, and check every address
                    {state.redirected && state.testRecipient ? ` is ${state.testRecipient.replace("@", "+…@")}` : ""}. Then activate.
                  </p>
                  {state.launch.note ? <p className="text-body-sm text-warning">{state.launch.note}</p> : null}
                  <p className="rounded-md border border-border bg-surface px-md py-sm text-body text-heading">
                    First emails if you activate now: <strong>{firstSendText(settings)}</strong>.
                  </p>
                  <button
                    type="button"
                    className="w-full rounded-md px-lg py-sm text-body text-white disabled:opacity-40"
                    style={{ backgroundColor: "#2c4a6e" }}
                    disabled={busy}
                    onClick={async () => {
                      if (!(await askConfirm(`Activate the campaign? The first emails go out ${firstSendText(settings)}, and the client is emailed that they're live.`))) return;
                      void run(
                        () => activateNowAction(clientId),
                        (r) => (r.already ? "Already live." : `Live.${r.emailError ? ` The client email didn't go out: ${String(r.emailError)}` : " The client was emailed."}`),
                      );
                    }}
                  >
                    {busy ? "Working…" : "Activate"}
                  </button>
                </div>
              ) : stage === "stuck" ? (
                <div className="space-y-sm">
                  <p className="text-body-sm text-warning">
                    Adding leads started{state.launch.addingSince ? ` at ${formatDateTime(state.launch.addingSince)}` : ""} and didn&apos;t finish. Nothing more is added
                    from here until you say what Instantly shows: open the campaign{state.launch.campaignId ? ` (id ${state.launch.campaignId})` : ""} → Leads.
                  </p>
                  <div className="grid gap-sm">
                    <button
                      type="button"
                      className={`${primaryButton} w-full`}
                      disabled={busy}
                      onClick={async () => {
                        if (!(await askConfirm("Instantly shows leads in the campaign: keep them as the first batch (nothing more is added today)?"))) return;
                        void run(() => resolveStuckLaunchAction(clientId, "added"), () => "Kept as the first batch. Check them, then Activate.");
                      }}
                    >
                      Leads Are in Instantly: Keep Them
                    </button>
                    <button
                      type="button"
                      className={`${secondaryButton} w-full`}
                      disabled={busy}
                      onClick={async () => {
                        if (!(await askConfirm("Instantly shows NO leads in the campaign? Only then: Add leads can run again."))) return;
                        void run(() => resolveStuckLaunchAction(clientId, "empty"), () => "Cleared. Add leads can run again.");
                      }}
                    >
                      Instantly Has No Leads: Try Again
                    </button>
                  </div>
                </div>
              ) : null}

              <ul className="grid gap-sm text-body-sm">
                <Check done={state.campaignReady} label="Campaign built and approved" detail={state.campaignNote ?? undefined} />
                <Check
                  done={Boolean(state.step)}
                  label="Launch package sent (invoice and email)"
                  detail={
                    state.step
                      ? `Version ${state.step.version} · ${state.step.pushedAt ? formatDateTime(state.step.pushedAt) : ""}${state.step.emailedAt ? " · emailed" : " · not emailed"}`
                      : undefined
                  }
                />
                <Check
                  done={Boolean(state.inbox?.healthy)}
                  label={state.inbox ? `Inbox: ${state.inbox.email}` : "Client connects their inbox"}
                  detail={
                    state.inbox ? (
                      <>
                        <span className="flex flex-wrap items-center gap-sm">
                          <span className={state.inbox.down ? "text-error" : undefined}>
                            {state.inbox.statusText}
                            {state.inbox.checkedAt ? ` · checked ${formatDateTime(state.inbox.checkedAt)}` : ""}
                          </span>
                          <button
                            type="button"
                            className={secondaryButton}
                            disabled={busy}
                            onClick={() => {
                              setInboxNote(null);
                              void run(
                                () => checkInboxAction(clientId),
                                (result) => {
                                  const text = String((result as { inboxNote?: unknown }).inboxNote ?? "Checked.");
                                  setInboxNote({ kind: (result as { failed?: unknown }).failed ? "error" : "ok", text });
                                  return text;
                                },
                              );
                            }}
                          >
                            Check Again
                          </button>
                        </span>
                        {inboxNote ? (
                          <span role={inboxNote.kind === "error" ? "alert" : "status"} className={`mt-xs block ${inboxNote.kind === "error" ? "text-error" : "text-success"}`}>
                            {inboxNote.text}
                          </span>
                        ) : null}
                        <span className="mt-xs flex flex-wrap items-center gap-sm">
                          <span>
                            Instantly warm-up: <span className="text-heading">{state.warmup ? "On" : "Off"}</span> (the client&apos;s choice, off by default)
                          </span>
                          <button
                            type="button"
                            className={secondaryButton}
                            disabled={busy}
                            onClick={() => run(() => setWarmupAction(clientId, !state.warmup), () => `Warm-up switched ${state.warmup ? "off" : "on"} in Instantly.`)}
                          >
                            {state.warmup ? "Turn Warm-up Off" : "Turn Warm-up On"}
                          </button>
                        </span>
                      </>
                    ) : (
                      "They sign in with Google or Microsoft on their Go Live page."
                    )
                  }
                />
                <Check
                  done={Boolean(state.invoice.paidAt)}
                  label="First monthly invoice paid"
                  detail={state.invoice.paidAt ? `Paid ${formatDateTime(state.invoice.paidAt)}` : state.invoice.url ? "Sent; waiting for payment." : "Paste the Stripe invoice link and push."}
                />
                <Check
                  done={Boolean(state.requested) || Boolean(live)}
                  label="Client approved the launch"
                  detail={state.requested ? `${formatDateTime(state.requested.at)}${state.requested.by ? ` by ${state.requested.by}` : ""}` : state.testMode ? "Not needed for a Test Pilot." : undefined}
                />
                <Check
                  done={Boolean(state.confirmation)}
                  label="Launch Confirmation confirmed"
                  detail={
                    state.confirmation ? (
                      <>
                        {formatDateTime(state.confirmation.at)}
                        {state.confirmation.version ? ` · version ${state.confirmation.version}` : ""}
                        {state.postalAddress ? ` · postal address: ${state.postalAddress}` : ""}
                        <details className="mt-xs">
                          <summary className="cursor-pointer text-primary">What They Confirmed</summary>
                          <span className="mt-xs block whitespace-pre-wrap rounded-md border border-border bg-background px-md py-sm text-body">
                            {state.confirmation.text}
                          </span>
                        </details>
                      </>
                    ) : state.testMode ? (
                      "Not needed for a Test Pilot."
                    ) : (
                      "The client confirms it, with their postal address, when approving the launch."
                    )
                  }
                />
                <Check done={Boolean(live)} label="Live" detail={live ? `${formatDateTime(live.at)}${live.by ? ` by ${live.by}` : ""}` : "You click Go Live once the client approves."} />
              </ul>
            </FlowPanel>

            <FlowPanel title={!live ? "Launch Package" : "Daily Controls"}>
              {!live ? (
                <>
                  <label className="block text-body-sm text-secondary">
                    First monthly invoice (Stripe invoice link)
                    <input className={`${inputClass} mt-xs`} value={invoice} placeholder="https://invoice.stripe.com/…" onChange={(e) => setInvoice(e.target.value)} />
                  </label>
                  {!state.invoice.paidAt ? (
                    <StripeInvoicePicker
                      clientId={clientId}
                      kind="monthly"
                      disabled={busy}
                      onCreated={(url) => {
                        setInvoice(url);
                        // A drafted email carries the old link: draft it again.
                        setEmail(null);
                      }}
                    />
                  ) : null}
                  {email ? (
                    <div className="grid gap-sm rounded-card border border-border px-md py-md text-body-sm">
                      <p className="text-label uppercase tracking-label text-muted">Email to the client: draft, not sent yet</p>
                      <p className="text-muted">Review and edit it. Nothing goes out until you click Send Launch Package below.</p>
                      <input className={inputClass} value={email.subject} aria-label="Subject" onChange={(e) => setEmail({ ...email, subject: e.target.value })} />
                      <AutoTextarea className={inputClass} value={email.body} aria-label="Email" onChange={(e) => setEmail({ ...email, body: e.target.value })} />
                      <p className="text-muted">Check the invoice link in the email matches the one above.</p>
                      <div className="grid gap-sm">
                        <button
                          type="button"
                          className={`${primaryButton} w-full`}
                          disabled={busy || !state.campaignReady}
                          onClick={async () => {
                            if (!(await askConfirm(`${state.step ? "Send the launch package again" : "Send the launch package"} and email the client?`))) return;
                            void run(
                              () => pushGoLiveAction(clientId, invoice, email),
                              (r) => (r.emailError ? `Sent to the portal, but the email didn't go out: ${String(r.emailError)}` : "Launch package sent and emailed. It's the client's turn."),
                            ).then((done) => {
                              if (done) setEmail(null);
                            });
                          }}
                        >
                          {state.step ? "Send Again" : "Send Launch Package"}
                        </button>
                        <button type="button" className={`${secondaryButton} w-full`} disabled={busy} onClick={() => setEmail(null)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className={`${state.step ? secondaryButton : primaryButton} w-full`}
                      disabled={busy || !state.campaignReady}
                      title={state.campaignReady ? undefined : (state.campaignNote ?? "Build the campaign first.")}
                      onClick={() => void draftEmail()}
                    >
                      {busy ? "Working…" : state.step ? "Draft the Launch Email Again" : "Draft the Launch Email"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="justify-self-start text-body-sm text-primary hover:text-primary-hover"
                    disabled={busy}
                    onClick={() => run(() => markInvoiceAction(clientId, !state.invoice.paidAt), () => (state.invoice.paidAt ? "Marked unpaid." : "Marked paid."))}
                  >
                    {state.invoice.paidAt ? "Mark Unpaid" : "Mark Paid (Paid Outside Stripe)"}
                  </button>
                  {state.testMode && !state.inbox ? (
                    <div className="grid gap-sm">
                      <button type="button" className={`${secondaryButton} w-full`} disabled={busy || connecting || !state.instantlyReady} onClick={() => void connectTestInbox("google")}>
                        Connect Test Inbox (Google)
                      </button>
                      <button type="button" className={`${secondaryButton} w-full`} disabled={busy || connecting || !state.instantlyReady} onClick={() => void connectTestInbox("microsoft")}>
                        Microsoft
                      </button>
                      {connecting ? (
                        <span className="text-body-sm text-muted">
                          Finish signing in in the window that opened…{" "}
                          <button type="button" className="text-primary hover:text-primary-hover" onClick={stopConnecting}>
                            Cancel
                          </button>
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {state.testMode ? (
                    <button
                      type="button"
                      className={`${secondaryButton} w-full`}
                      disabled={busy || !state.campaignReady || !state.inbox?.healthy || !state.invoice.paidAt || !state.testRecipient}
                      title="Creates a TEST campaign in Instantly. Every email goes to the test inbox."
                      onClick={async () => {
                        if (!(await askConfirm(`Go Live in test mode? Emails go to ${state.testRecipient.replace("@", "+…@")}, not to investors.`))) return;
                        void run(() => goLiveTestAction(clientId), (r) => `Live in test mode: ${r.added} contacts added. The first emails arrive in a few minutes.`);
                      }}
                    >
                      Go Live (Test)
                    </button>
                  ) : null}
                  {!state.inbox ? (
                    <label className="block text-body-sm text-secondary">
                      Inbox already in Instantly? Link it
                      <div className="mt-xs flex gap-sm">
                        <input className={inputClass} value={linkEmail} placeholder="founder@company.com" onChange={(e) => setLinkEmail(e.target.value)} />
                        <button type="button" className={secondaryButton} disabled={busy || !linkEmail.trim()} onClick={() => run(() => linkInboxAction(clientId, linkEmail), () => "Linked.")}>
                          Link
                        </button>
                      </div>
                    </label>
                  ) : null}
                </>
              ) : (
                <>
                  <div className="grid gap-sm">
                    {!live.wave2PushedAt ? (
                      <button type="button" className={`${secondaryButton} w-full`} disabled={busy} onClick={() => run(() => startWave2Action(clientId), (r) => `Second contacts released: ${r.pushed} added now, the rest in the daily batches.`)}>
                        Release Second Contacts Now
                      </button>
                    ) : null}
                    <button type="button" className={`${secondaryButton} w-full`} disabled={busy} onClick={() => run(() => pushApprovedAction(clientId), (r) => `${r.pushed} contact${r.pushed === 1 ? "" : "s"} added.`)}>
                      Add Next Batch Now
                    </button>
                    {live.pausedAt ? (
                      <button
                        type="button"
                        className={`${secondaryButton} w-full`}
                        disabled={busy}
                        onClick={async () => {
                          if (!(await askConfirm("Resume the campaign? Emails start going out again in the next sending window."))) return;
                          void run(() => setPausedAction(clientId, false), () => "Resumed.");
                        }}
                      >
                        Resume
                      </button>
                    ) : null}
                    <button type="button" className={`${secondaryButton} w-full`} disabled={busy} onClick={() => run(() => sendSummaryNowAction(clientId), () => "Today's evening email (every live client) is on its way to your inbox.")}>
                      Email Me Today&apos;s Summary
                    </button>
                  </div>
                  {!live.pausedAt ? (
                    <StopCampaign
                      admin
                      disabled={busy}
                      explain="No emails go out from the client's inbox, first emails or follow-ups, and no new contacts are added, until you click Resume. The client isn't emailed about it."
                      onStop={async (input) => {
                        let result: { ok: true } | { ok: false; error: string } = { ok: true };
                        await run(async () => {
                          const stopped = await stopCampaignAdminAction(clientId, input);
                          if (!stopped.ok) result = { ok: false, error: stopped.error };
                          return stopped;
                        }, () => "Stopped. No emails go out until you resume.");
                        return result;
                      }}
                    />
                  ) : null}
                </>
              )}
              {state.inbox && state.groupCampaigns.some((g) => !g.id) && state.instantlyReady ? (
                <button
                  type="button"
                  className={`${secondaryButton} w-full`}
                  disabled={busy}
                  title="Creates the campaigns that are missing, with the current copy. Adds no leads and sends nothing. A campaign that already exists is not changed: its text is written from Email Copy, Push to Instantly."
                  onClick={async () => {
                    if (!(await askConfirm("Create the missing Instantly campaigns with this client's current copy? No leads are added and nothing is sent. Campaigns that already exist are not changed."))) return;
                    void run(() => createGroupCampaignsAction(clientId), (r) => {
                      const { created = [] } = r as { created?: string[] };
                      return `${created.length ? `Created: ${created.join(", ")}.` : "Nothing was missing."} No leads added.`;
                    });
                  }}
                >
                  Create Campaigns in Instantly
                </button>
              ) : state.inbox && state.groupCampaigns.length > 0 && state.instantlyReady ? (
                <p className="text-body-sm text-muted">The emails&apos; text is written to Instantly from Email Copy, Push to Instantly.</p>
              ) : null}
            </FlowPanel>

            {message ? (
              <p role={message.kind === "error" ? "alert" : "status"} className={`text-body-sm ${message.kind === "error" ? "text-error" : "text-success"}`}>
                {message.text}
              </p>
            ) : null}

            {!live ? (
              <FlowPanel
                title="Sending Settings"
                actions={
                  <InfoButton title="Sending Settings">
                    <p>
                      Follow-ups are sent as replies in the same thread. Weekdays only. Each day&apos;s batch mixes Core, Sphere, Tier 3 and
                      Tier 4 in proportion; a fund&apos;s second contact starts a few days after its first.
                    </p>
                  </InfoButton>
                }
              >
                <div className="grid gap-md text-body-sm text-secondary">
                  <label>
                    Window
                    <span className="mt-xs flex items-center gap-xs">
                      <input className={`${inputClass} w-20`} value={settings.from} onChange={(e) => field({ from: e.target.value })} />–
                      <input className={`${inputClass} w-20`} value={settings.to} onChange={(e) => field({ to: e.target.value })} />
                    </span>
                  </label>
                  <label>
                    Timezone (Instantly name; Eastern = America/Detroit)
                    <input className={`${inputClass} mt-xs w-48`} value={settings.timezone} onChange={(e) => field({ timezone: e.target.value })} />
                  </label>
                  <label>
                    {state.emailsPerContact === 2 ? "Follow-up after (days)" : "Follow-ups after (days)"}
                    <span className="mt-xs flex items-center gap-xs">
                      <input type="number" min={1} max={30} className={`${inputClass} w-16`} value={settings.followup_days[0]} onChange={(e) => field({ followup_days: [Number(e.target.value), settings.followup_days[1]] })} />
                      {state.emailsPerContact === 2 ? null : (
                        <input type="number" min={1} max={30} className={`${inputClass} w-16`} value={settings.followup_days[1]} onChange={(e) => field({ followup_days: [settings.followup_days[0], Number(e.target.value)] })} />
                      )}
                    </span>
                  </label>
                  <label>
                    Wave 2 after (days)
                    <input type="number" min={0} max={14} className={`${inputClass} mt-xs w-16`} value={settings.wave2_delay_days} onChange={(e) => field({ wave2_delay_days: Number(e.target.value) })} />
                  </label>
                  <label>
                    Emails a day, first weeks (ramp)
                    <input
                      className={`${inputClass} mt-xs w-28`}
                      value={rampText}
                      placeholder="10, 20"
                      onChange={(e) => {
                        setRampText(e.target.value);
                        field({ ramp: e.target.value.split(/[\s,]+/).filter(Boolean).map(Number).filter((n) => Number.isFinite(n) && n >= 0) });
                      }}
                    />
                  </label>
                  <label>
                    Then, emails a day (max 30)
                    <input type="number" min={1} max={30} className={`${inputClass} mt-xs w-20`} value={settings.daily_limit} onChange={(e) => field({ daily_limit: Number(e.target.value) })} />
                  </label>
                  {state.testMode || settings.redirect_to_test_inbox ? (
                    <label>
                      Test inbox{state.testMode ? " (Test Pilot)" : ""}
                      <input className={`${inputClass} mt-xs`} value={settings.test_recipient} placeholder="you@yourcompany.com" onChange={(e) => field({ test_recipient: e.target.value })} />
                    </label>
                  ) : null}
                  {!state.testMode ? (
                    <label className="flex items-center gap-xs">
                      <input type="checkbox" checked={settings.redirect_to_test_inbox} onChange={(e) => field({ redirect_to_test_inbox: e.target.checked })} />
                      Test run: send every email to a test inbox
                    </label>
                  ) : null}
                  {state.testMode || settings.redirect_to_test_inbox ? (
                    <label>
                      Contacts, at most (0 = all)
                      <input type="number" min={0} className={`${inputClass} mt-xs w-20`} value={settings.contact_limit} onChange={(e) => field({ contact_limit: Number(e.target.value) })} />
                    </label>
                  ) : null}
                  <label className="flex items-center gap-xs">
                    <input type="checkbox" checked={settings.track_opens} onChange={(e) => field({ track_opens: e.target.checked })} />
                    Track opens
                  </label>
                </div>
                <div className="grid gap-sm">
                  <button type="button" className={`${secondaryButton} w-full`} disabled={busy || !settingsDirty} onClick={() => run(() => saveLiveSettingsAction(clientId, settings), () => "Settings saved.")}>
                    Save Settings
                  </button>
                  <button
                    type="button"
                    className={`${secondaryButton} w-full`}
                    disabled={busy || !state.inbox || !state.instantlyReady}
                    title={`Sends one approved contact's ${state.emailsPerContact === 2 ? "first email, then its follow-up" : "three emails"} to you only, from the client's inbox, a couple of minutes apart in one thread.`}
                    onClick={async () => {
                      if (!(await askConfirm("Send yourself a test from the client's inbox? It will also appear in their Sent folder."))) return;
                      void run(() => sendTestAction(clientId), (r) => `Test started to ${r.testTo}: ${r.testFund}'s emails, two minutes apart. Check formatting and that the follow-ups stay in the thread.`);
                    }}
                  >
                    Send Test to Me
                  </button>
                  {state.testSentAt ? <span className="text-body-sm text-muted">Last test {formatDateTime(state.testSentAt)}</span> : null}
                  <button
                    type="button"
                    className={`${secondaryButton} w-full`}
                    disabled={busy}
                    title="Checks that Instantly can reach the portal to report sends, opens and replies. Go Live checks it too."
                    onClick={() => run(() => checkReplyTrackingAction(clientId), () => "Reply tracking is reachable.")}
                  >
                    Check Reply Tracking
                  </button>
                </div>
              </FlowPanel>
            ) : null}
          </>
        }
        right={
          <>
            {live ? (
              <LiveBanner since={live.at} label="Investor campaign" />
            ) : state.requested && !state.testMode ? (
              <LiveBanner since={state.requested.at} label="The client approved the launch" word="Ready" sincePrefix="Approved">
                <p className="text-body text-white">
                  They were told: live within 24 hours. Due by {formatDateTime(new Date(Date.parse(state.requested.at) + 86_400_000).toISOString())}.
                </p>
                {!state.testMode ? (
                  <div className="mt-md">
                    <NextBatchCard clientId={clientId} state={state} disabled={busy} onState={apply} />
                  </div>
                ) : null}
              </LiveBanner>
            ) : null}

            {live ? (
              <>
                <FlowPanel title="Campaign Status">
                  <p className="text-body-sm text-secondary">
                    Live
                    {live.pausedAt
                      ? live.stop
                        ? ` · stopped by ${live.stop.by === "client" ? "the client" : "you"} ${formatDateTime(live.pausedAt)} (${stopReasonLabel(live.stop.reason)}${live.stop.note ? `: ${live.stop.note}` : ""})`
                        : ` · paused ${formatDateTime(live.pausedAt)}`
                      : ""}
                    {live.holidayPausedAt && !live.pausedAt ? " · paused today by the Send Day Guard (a federal holiday or a day turned off), starts again on the next sending day" : ""} ·{" "}
                    {state.counts.pushed} contacts in Instantly · {state.counts.waiting} waiting
                    {` (emails a day: ${settings.ramp.length ? `${settings.ramp.join(" → ")} (Soft Launch) → ${settings.daily_limit} ${settings.full_pace_from ? `from ${settings.full_pace_from}` : "after Go Live is approved (War Room → Soft Launch)"}` : settings.daily_limit}, follow-ups first${state.testMode ? "" : ", weekdays"})`} ·{" "}
                    {live.wave2PushedAt ? "second contacts released" : `second contacts start ${settings.wave2_delay_days} days after the first`}
                  </p>
                </FlowPanel>
                {!state.testMode ? <NextBatchCard clientId={clientId} state={state} disabled={busy} onState={apply} /> : null}
              </>
            ) : null}

            {state.plan.length > 0 ? (
              <FlowPanel title="Sending Plan" meta={live ? undefined : "(if it starts the next weekday)"} flush>
                <div className="px-md py-md">
                  <SendingPlanTable weeks={state.plan} pause={state.planPause} />
                </div>
              </FlowPanel>
            ) : null}

            {state.inbox && state.groupCampaigns.length > 0 ? (
              <FlowPanel title="Instantly Campaigns">
                <p className="text-body-sm text-secondary">
                  Instantly campaigns:{" "}
                  {state.groupCampaigns.map((g, i) => (
                    <span key={g.bucket}>
                      {i > 0 ? " · " : ""}
                      {g.label} <span className={g.id ? "text-heading" : "text-warning"}>{g.id ? "created" : "not yet"}</span>
                    </span>
                  ))}
                </p>
              </FlowPanel>
            ) : null}

            {rightEmpty ? <p className="text-body-sm text-muted">Nothing to show yet.</p> : null}
          </>
        }
      />
    </section>
  );
}
