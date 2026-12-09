"use client";
import { loadPanel } from "@/app/admin/clients/[id]/setup/panel-load";
import { askConfirm } from "@/components/confirm-dialog";

import { useCallback, useEffect, useState } from "react";
import {
  buildCampaignAction,
  draftBlurbAction,
  overrideKnownAction,
  saveBlurbAction,
} from "@/app/admin/outreach-campaign-actions";
import { FlowLayout, FlowPanel } from "@/components/flow/flow-layout";
import { InfoButton } from "@/components/flow/modal-button";
import { inputClass, primaryButton, secondaryButton } from "@/app/admin/clients/[id]/setup/shared";
import { WARM_INTRO_STATUSES } from "@/lib/outreach/campaign";
import type { CampaignState } from "@/lib/outreach/campaign-server";
import { formatDateTime } from "@/lib/format";

type Message = { kind: "ok" | "error"; text: string } | null;

const TIER_LABEL: Record<number, string> = { 1: "Core", 2: "Sphere", 3: "Tier 3", 4: "Tier 4" };

export function CampaignPanel({ clientId, claudeReady, bySource = false }: { clientId: string; claudeReady: boolean; bySource?: boolean }) {
  const [state, setState] = useState<CampaignState | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState("");
  const [blurb, setBlurb] = useState("");

  const apply = useCallback((next: CampaignState) => {
    setState(next);
    setAsk(next.blurb.ask);
    setBlurb(next.blurb.blurb);
  }, []);

  useEffect(() => {
    void (async () => {
      const result = await loadPanel("campaign", clientId);
      if (result.ok) apply(result.state);
      else setMessage({ kind: "error", text: result.error });
    })();
  }, [clientId, apply]);

  async function run<T extends { ok: boolean }>(label: string, work: () => Promise<T>, done: (result: T) => void) {
    setBusy(label);
    setMessage(null);
    try {
      const result = await work();
      if (!result.ok) setMessage({ kind: "error", text: (result as unknown as { error: string }).error });
      else done(result);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Something went wrong." });
    } finally {
      setBusy(null);
    }
  }

  const build = () =>
    run("Building", () => buildCampaignAction(clientId), (result) => {
      if (!result.ok) return;
      apply(result.state);
      setMessage({
        kind: result.unwritten.length ? "error" : "ok",
        text: `Built. ${result.contacts} ${bySource ? "" : "Sphere, Tier 3 and Tier 4 "}contacts written from the confirmed copy.${
          result.unwritten.length ? ` Not written: ${result.unwritten.join("; ")}.` : ""
        }`,
      });
    });

  const override = async (firmId: string, on: boolean, name: string) => {
    const text = on
      ? `Put ${name} back into the campaign? The client marked it as a fund they know; they'll see that you added it. Redraft the copy or rebuild the campaign afterwards so it's included.`
      : `Take ${name} out of the campaign again? The client approaches it directly.`;
    if (!(await askConfirm(text))) return;
    void run("Saving", () => overrideKnownAction(clientId, firmId, on), (result) => {
      if (result.ok) apply(result.state);
    });
  };

  const saveBlurb = () =>
    run("Saving", () => saveBlurbAction(clientId, ask, blurb), (result) => {
      if (!result.ok) return;
      setMessage({ kind: "ok", text: "Saved. The client sees it on Your warm intros." });
      setState((current) => (current ? { ...current, blurb: { ask: result.ask, blurb: result.blurb } } : current));
    });

  const draftBlurb = async () => {
    if ((ask || blurb) && !(await askConfirm("Replace the ask and blurb with a new AI draft? The client sees it right away."))) return;
    void run("Drafting", () => draftBlurbAction(clientId), (result) => {
      if (!result.ok) return;
      setAsk(result.ask);
      setBlurb(result.blurb);
      setState((current) => (current ? { ...current, blurb: { ask: result.ask, blurb: result.blurb } } : current));
      setMessage({ kind: "ok", text: "Drafted and saved. Edit it if needed." });
    });
  };

  const exportable = Boolean(state?.built && !state.stale);
  const blurbDirty = Boolean(state && (ask !== state.blurb.ask || blurb !== state.blurb.blurb));

  const summaryLine = state?.summary ? (
    <p className="text-body-sm text-secondary">
      {state.summary.funds} funds · {state.summary.contacts} contacts (
      {Object.entries(state.summary.byTier)
        .map(([tier, n]) => `${tier} ${n}`)
        .join(", ")}
      ) · wave 1: {state.summary.wave1} · wave 2: {state.summary.wave2}
      {state.notApproved ? ` · ${state.notApproved} edited since approval, left out of the export` : ""}
    </p>
  ) : null;

  return (
    <section id="setup-campaign" className="mt-lg">
      <FlowLayout
        left={
          <>
            <FlowPanel
              title="Campaign"
              actions={
                <InfoButton title="Campaign">
                  <p>
                    {bySource
                      ? "Once the client confirms the copy, build the campaign: every Plan fund gets its contacts (Primary and Backup first, leaving out anyone verification flagged) and its group's two emails, final and locked. Run Verify Emails on the Matching page first, then build."
                      : "Once the client confirms the copy and every Core contact is approved, build the campaign: every contact's emails, final and locked. Edited text is left out of the export until it's approved again."}
                  </p>
                  <p>
                    Nothing to do in Instantly. Go Live (below) creates the campaign there, adds the contacts each weekday and
                    starts sending, all through the API.
                  </p>
                </InfoButton>
              }
            >
              {state ? (
                <>
                  <p className="text-body-sm text-secondary">
                    {state.built
                      ? `Built ${state.builtAt ? formatDateTime(state.builtAt) : ""}${state.builtBy ? ` by ${state.builtBy}` : ""}.`
                      : "Not built yet."}
                  </p>
                  {state.stale ? <p className="text-body-sm text-warning">{state.stale}</p> : null}
                  {state.blockers.length ? (
                    <ul className="list-disc pl-lg text-body-sm text-warning">
                      {state.blockers.map((blocker) => (
                        <li key={blocker}>{blocker}</li>
                      ))}
                    </ul>
                  ) : null}
                  {state.unwritten.length ? (
                    <p className="text-body-sm text-warning">
                      Not written{bySource ? "" : " (no copy for their type)"}: {state.unwritten.join("; ")}
                    </p>
                  ) : null}

                  <button type="button" className={`${primaryButton} w-full`} disabled={Boolean(busy) || state.blockers.length > 0} onClick={build}>
                    {busy === "Building" ? "Building…" : state.built ? "Build Again" : "Build Campaign"}
                  </button>
                </>
              ) : null}
              {message ? (
                <p role={message.kind === "error" ? "alert" : "status"} className={`text-body-sm ${message.kind === "error" ? "text-error" : "text-success"}`}>
                  {message.text}
                </p>
              ) : null}
              {state ? (
                <details className="text-body-sm text-muted">
                  <summary className="cursor-pointer">Backup Only: Download the Contacts as CSV</summary>
                  <p className="mt-xs">Not needed for sending. For your records, or if you ever have to rebuild a campaign by hand.</p>
                  <div className="mt-xs flex flex-wrap gap-sm">
                    {[
                      { wave: "1", label: "Wave 1" },
                      { wave: "2", label: "Wave 2" },
                      { wave: "all", label: "All contacts" },
                    ].map((item) =>
                      exportable ? (
                        <a key={item.wave} className={secondaryButton} href={`/admin/clients/${clientId}/campaign/export?wave=${item.wave}`}>
                          {item.label}
                        </a>
                      ) : (
                        <span key={item.wave} className={`${secondaryButton} opacity-40`} aria-disabled="true">
                          {item.label}
                        </span>
                      ),
                    )}
                  </div>
                </details>
              ) : null}
            </FlowPanel>

            {bySource || !state || state.known.length === 0 ? null : (
              <FlowPanel title="Warm Intro Blurb">
                <p className="text-body-sm text-secondary">The blurb the client forwards to a connector (shown on Your warm intros)</p>
                <label className="block text-body-sm text-secondary">
                  Ask to the connector ({"{{fund_name}}"} is filled per fund)
                  <textarea className={`${inputClass} mt-xs`} rows={2} maxLength={1000} value={ask} onChange={(e) => setAsk(e.target.value)} />
                </label>
                <label className="block text-body-sm text-secondary">
                  Forwardable blurb
                  <textarea className={`${inputClass} mt-xs`} rows={5} maxLength={3000} value={blurb} onChange={(e) => setBlurb(e.target.value)} />
                </label>
                <div className="grid gap-sm">
                  <button type="button" className={`${secondaryButton} w-full`} disabled={Boolean(busy) || !blurbDirty} onClick={saveBlurb}>
                    Save
                  </button>
                  <button type="button" className={`${secondaryButton} w-full`} disabled={Boolean(busy) || !claudeReady} onClick={draftBlurb}>
                    {busy === "Drafting" ? "Drafting…" : "Draft with AI"}
                  </button>
                </div>
              </FlowPanel>
            )}
          </>
        }
        right={
          <>
            {summaryLine ? <FlowPanel title="What Was Built">{summaryLine}</FlowPanel> : null}
            {bySource ? null : (
              <FlowPanel
                title="Warm Intros: Funds the Client Knows"
                actions={
                  <InfoButton title="Warm Intros">
                    <p>
                      Left out of the emails; the client approaches them directly and tracks it on Your warm intros. Put one back to
                      email it anyway.
                    </p>
                  </InfoButton>
                }
              >
                {state && state.known.length === 0 ? <p className="text-body-sm text-muted">The client hasn&apos;t marked any fund as known.</p> : null}
                {state && state.known.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[640px] text-left text-body-sm">
                      <thead>
                        <tr className="text-label uppercase tracking-label text-muted">
                          <th className="py-xs pr-md font-medium">Fund</th>
                          <th className="py-xs pr-md font-medium">Contacts</th>
                          <th className="py-xs pr-md font-medium">Client&apos;s Progress</th>
                          <th className="py-xs font-medium" />
                        </tr>
                      </thead>
                      <tbody>
                        {state.known.map((fund) => (
                          <tr key={fund.firm_id} className="border-t border-border align-top">
                            <td className="py-sm pr-md">
                              <span className="text-heading">{fund.fund_name}</span>
                              <span className="text-muted"> · {TIER_LABEL[fund.tier] ?? fund.tier} · {fund.fund_type || "Other"}</span>
                            </td>
                            <td className="py-sm pr-md text-secondary">
                              {fund.contacts.map((c) => [c.name, c.title].filter(Boolean).join(", ")).join("; ") || "—"}
                            </td>
                            <td className="py-sm pr-md text-secondary">
                              {WARM_INTRO_STATUSES.find((s) => s.value === fund.status)?.label}
                              {fund.client_note ? <span className="block text-muted">{fund.client_note}</span> : null}
                            </td>
                            <td className="py-sm text-right">
                              {fund.override ? (
                                <button type="button" className="text-primary hover:text-primary-hover" disabled={Boolean(busy)} onClick={() => override(fund.firm_id, false, fund.fund_name)}>
                                  In the Campaign · Take Out
                                </button>
                              ) : (
                                <button type="button" className="text-primary hover:text-primary-hover" disabled={Boolean(busy)} onClick={() => override(fund.firm_id, true, fund.fund_name)}>
                                  Put Back in the Campaign
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </FlowPanel>
            )}
          </>
        }
      />
    </section>
  );
}
