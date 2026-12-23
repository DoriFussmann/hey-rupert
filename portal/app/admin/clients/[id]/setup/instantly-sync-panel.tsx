"use client";

import { useEffect, useState } from "react";
import { checkCopySyncAction, importCopyFromInstantlyAction, lastCopySyncAction, pushCopyToInstantlyAction, recordCopyAgreedAction } from "@/app/admin/copy-sync-actions";
import { useRouter } from "next/navigation";
import { Rendered } from "@/app/admin/readiness/copy-panels";
import { askConfirm } from "@/components/confirm-dialog";
import { FlowPanel, flowButton, flowPrimaryButton } from "@/components/flow/flow-layout";
import { copyTextKey, syncHeadline, type CopySyncState, type ImportedCopy } from "@/lib/outreach/copy-sync";
import type { SourceCopy } from "@/lib/outreach/source-copy";
import { fromInstantlyVariables } from "@/lib/outreach/email-html";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const isMatch = (labels: string[]) => labels.length === 1 && labels[0] === "Matches";
// The same tabs as the editor's groups (source-copy-editor.tsx).
const tabClass = (active: boolean) =>
  `rounded-md px-md py-sm text-body-sm transition-colors duration-hover ${active ? "bg-primary text-white" : "border border-border bg-surface text-secondary hover:text-heading"}`;

/**
 * Email Copy ↔ Instantly (CEO, 2026-12-22). The portal's published copy is the only source of the
 * campaigns' text: Check reads Instantly and names every email that isn't identical, formatting
 * included; Push writes the published copy over Instantly's, after a before/after preview and a
 * confirmation; Import takes Instantly's current emails into the editor (the starting point).
 */
export function InstantlySyncPanel({
  clientId,
  version,
  status,
  dirty,
  copy,
  onImport,
}: {
  clientId: string;
  /** The emails in the editor, exactly as shown: what a comparison compares. */
  copy: SourceCopy;
  /** The published Email Copy version (0: none yet) and its status. */
  version: number;
  status: string | null;
  /** The editor has changes that aren't in the published version. */
  dirty: boolean;
  onImport: (imported: ImportedCopy) => void;
}) {
  const [state, setState] = useState<CopySyncState | null>(null);
  // Read from Instantly in this visit (a push needs it); otherwise the stored result of an earlier check.
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState<"check" | "push" | "import" | "agree" | null>(null);
  const router = useRouter();
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  // The emails the shown comparison was made of: once the editor changes, it is out of date.
  const copyKey = copyTextKey(copy);
  const [checkedKey, setCheckedKey] = useState<string | null>(null);
  // Which Instantly campaign is shown, like the group tabs of the editor above.
  const [tab, setTab] = useState(0);

  useEffect(() => {
    // The last stored comparison is of the portal's version: only shown while the editor still holds it.
    if (dirty) return;
    let off = false;
    void lastCopySyncAction(clientId).then((r) => {
      if (!off && r.ok && r.record && r.record.state.version === version) setState((current) => current ?? r.record!.state);
    });
    return () => {
      off = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId]);

  async function check() {
    setBusy("check");
    setMessage(null);
    const r = await checkCopySyncAction(clientId, copy);
    setBusy(null);
    if (!r.ok) return setMessage({ kind: "error", text: r.error });
    setState(r.state);
    setFresh(true);
    setCheckedKey(copyKey);
    if (r.note) setMessage({ kind: "error", text: r.note });
    else if (r.contacts && r.contacts.refreshed > 0) setMessage({ kind: "ok", text: `${r.contacts.refreshed} waiting ${r.contacts.refreshed === 1 ? "contact was" : "contacts were"} brought to this copy.` });
  }

  /** One click: reads Instantly, and if something differs asks once, then writes. */
  async function push() {
    if (dirty) {
      return setMessage({ kind: "error", text: "These emails aren't in the client's portal yet. Push them there first (How to Push, on the left), then click Push to Instantly." });
    }
    setBusy("push");
    setMessage(null);
    const checked = await checkCopySyncAction(clientId, copy);
    if (!checked.ok) {
      setBusy(null);
      return setMessage({ kind: "error", text: checked.error });
    }
    const now = checked.state;
    setState(now);
    setFresh(true);
    setCheckedKey(copyKey);
    const targets = now.campaigns.filter((c) => c.campaignId);
    const stop = (kind: "ok" | "error", text: string) => {
      setBusy(null);
      setMessage({ kind, text });
    };
    if (targets.length === 0) return stop("error", "Nothing to push: this client has no Instantly campaign yet.");
    if (now.unread > 0) return stop("error", "A campaign couldn't be read in Instantly, so nothing was written. Try again.");
    if (now.identical) return stop("ok", "Nothing to push: Instantly already has exactly these emails.");
    const unconfirmed = now.status !== "confirmed" ? ` The client has NOT confirmed v${now.version} yet.` : "";
    const ok = await askConfirm(
      `Write these emails into ${targets.length} Instantly ${targets.length === 1 ? "campaign" : "campaigns"} (${targets.map((c) => c.label).join(", ")})? ` +
        `${now.differing} ${now.differing === 1 ? "email changes" : "emails change"} in Instantly. ` +
        `Investors who already had the first email get the new follow-up.${unconfirmed}`,
    );
    if (!ok) return setBusy(null);
    const r = await pushCopyToInstantlyAction(clientId, now.token);
    setBusy(null);
    if (!r.ok) return setMessage({ kind: "error", text: r.error });
    const o = r.outcome;
    setState(o.state);
    const left = o.edited + o.unfilled;
    const text = [
      o.state.identical ? "Done: Instantly now has exactly these emails (read back and compared)." : `Written, but Instantly doesn't match yet: ${syncHeadline(o.state)}.`,
      o.note ? "" : `${o.refreshed} waiting ${o.refreshed === 1 ? "contact" : "contacts"} updated to the new emails${left ? `; ${left} left as they were (edited by hand, or a field has no value)` : ""}.`,
      ...o.notes,
    ].join(" ");
    setMessage({ kind: o.state.identical && o.notes.length === 0 ? "ok" : "error", text });
  }

  async function agreed() {
    if (!(await askConfirm(`Record v${version} as agreed with the client? Use this when they agreed to these emails with you directly. Their portal shows the version as confirmed, and they aren't asked again.`))) return;
    setBusy("agree");
    setMessage(null);
    const r = await recordCopyAgreedAction(clientId, version);
    setBusy(null);
    if (!r.ok) return setMessage({ kind: "error", text: r.error });
    setFresh(false);
    setMessage({ kind: "ok", text: `v${version} is recorded as agreed. Compare With Instantly now: it also brings the waiting contacts to this version.` });
    router.refresh();
  }

  async function importNow() {
    if (!(await askConfirm("Replace the emails in the editor with Instantly's current emails (formatting included)? Nothing changes in Instantly, and nothing reaches the client until you push to the client portal."))) return;
    setBusy("import");
    setMessage(null);
    const r = await importCopyFromInstantlyAction(clientId);
    setBusy(null);
    if (!r.ok) return setMessage({ kind: "error", text: r.error });
    onImport(r.imported);
    const footer = r.imported.footer.opt_out && r.imported.footer.address ? "" : " Instantly's emails don't all end with the opt-out line and the address, so those are switched off: the emails stay exactly as Instantly has them.";
    setMessage({ kind: "ok", text: `Instantly's emails are in the editor.${footer} ${r.imported.notes.join(" ")} Review them, push them to the client\u2019s portal (How to Push, on the left), then compare here.`.replace(/\s+/g, " ") });
  }

  // Out of date: the editor changed since the comparison, or (a stored one) a newer version was pushed.
  // Also out of date: compared before these emails reached the client's portal, and now they have.
  const stale = Boolean(state) && (fresh ? checkedKey !== copyKey || (state!.draftDiffers && !dirty) : dirty || state!.version !== version);
  const shown = state && !stale ? state : null;
  const headline = shown ? (shown.identical ? "Instantly has exactly these emails" : syncHeadline(shown)) : stale ? "The emails changed since the last comparison: compare again" : "Not compared yet";
  const campaign = shown ? shown.campaigns[Math.min(tab, shown.campaigns.length - 1)] : null;

  return (
    <FlowPanel title="Instantly">
      <div className="flex flex-wrap gap-sm">
        <button type="button" className={flowPrimaryButton} disabled={busy !== null || version === 0} onClick={() => void push()} title="Writes the emails above into Instantly. It asks once before writing.">
          {busy === "push" ? "Working…" : "Push to Instantly"}
        </button>
        <button type="button" className={flowButton} disabled={busy !== null || version === 0} onClick={() => void check()} title="Reads Instantly and shows what it holds. Changes nothing.">
          {busy === "check" ? "Reading Instantly…" : "Compare With Instantly"}
        </button>
      </div>
      <p className={`mt-sm text-body-sm ${shown ? (shown.identical ? "text-success" : "text-warning") : "text-muted"}`} role="status">
        {headline}
        {shown ? ` · ${fresh ? "compared" : "last compared"} ${when(shown.checkedAt)}` : ""}
      </p>
      {version === 0 ? (
        <p className="mt-xs text-body-sm text-muted">Push the emails to the client&apos;s portal first (How to Push, on the left).</p>
      ) : dirty ? (
        <p className="mt-xs text-body-sm text-warning">The emails above aren&apos;t in the client&apos;s portal yet. Push them there first (How to Push, on the left); then Push to Instantly.</p>
      ) : status && status !== "confirmed" ? (
        <p className="mt-xs text-body-sm text-warning">
          The client hasn&apos;t confirmed v{version} yet.{" "}
          {status === "with_client" ? (
            <button type="button" className="text-primary underline hover:text-primary-hover disabled:opacity-40" disabled={busy !== null} onClick={() => void agreed()}>
              Agreed with the client already
            </button>
          ) : null}
        </p>
      ) : null}
      {message ? (
        <p role={message.kind === "error" ? "alert" : "status"} className={`mt-sm text-body-sm ${message.kind === "error" ? "text-error" : "text-success"}`}>
          {message.text}
        </p>
      ) : null}

      {shown && campaign ? (
        <div className="mt-lg border-t border-border pt-md">
          <p className="text-label uppercase tracking-label text-muted">What Instantly holds now</p>
          <div className="mt-sm flex flex-wrap items-center gap-sm" role="tablist" aria-label="Instantly campaign">
            {shown.campaigns.map((c, i) => {
              const differs = (c.emails ?? []).some((e) => !isMatch(e.labels));
              return (
                <button key={c.bucket} type="button" role="tab" aria-selected={c === campaign} className={tabClass(c === campaign)} onClick={() => setTab(i)}>
                  {c.label} · {!c.campaignId ? "no campaign yet" : !c.emails ? "not read" : differs ? "differs" : "identical"}
                </button>
              );
            })}
          </div>
          {campaign.note ? <p className="mt-sm text-body-sm text-muted">{campaign.note}</p> : null}
          <ol className="mt-md space-y-lg">
            {(campaign.emails ?? []).map((e) => {
              const same = isMatch(e.labels);
              return (
                <li key={e.n}>
                  <div className="flex flex-wrap items-center gap-sm">
                    <p className="text-label uppercase tracking-label text-muted">{e.n === 1 ? "First email" : e.n === 2 ? "Follow-up" : `Email ${e.n}`}</p>
                    <span className={`rounded-full px-sm py-[1px] text-[11px] ${same ? "bg-[#DDEFE2] text-[#1F4D2C]" : "bg-[#FBEFD9] text-[#7A4E10]"}`}>
                      {same ? "Identical to the email above" : `Differs from the email above: ${e.labels.join(", ").toLowerCase()}`}
                    </span>
                  </div>
                  {e.instantly ? (
                    <div className="mt-sm rounded-md border border-border bg-background px-md py-md">
                      {/* Instantly's own field names ({{firstName}}) are shown as the editor's ({{first_name}}): the same fields. */}
                      <p className="text-body-sm text-secondary">Subject: {fromInstantlyVariables(e.instantly.subject) || "(none: sent as a reply in the same thread)"}</p>
                      <div className="mt-sm">
                        <Rendered body={fromInstantlyVariables(e.instantly.body)} />
                      </div>
                    </div>
                  ) : (
                    <p className="mt-sm text-body-sm text-muted">Instantly has no such email.</p>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}

      <p className="mt-lg border-t border-border pt-sm text-body-sm text-muted">
        One-off, for a client whose emails were formatted by hand in Instantly:{" "}
        <button type="button" className="underline hover:text-heading disabled:opacity-40" disabled={busy !== null} onClick={() => void importNow()}>
          {busy === "import" ? "reading Instantly…" : "bring Instantly\u2019s current emails into the editor"}
        </button>
        .
      </p>
    </FlowPanel>
  );
}
