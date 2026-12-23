"use client";

import { useEffect, useState } from "react";
import { checkCopySyncAction, importCopyFromInstantlyAction, lastCopySyncAction, pushCopyToInstantlyAction, recordCopyAgreedAction } from "@/app/admin/copy-sync-actions";
import { useRouter } from "next/navigation";
import { EmailBlock } from "@/app/admin/readiness/copy-panels";
import { askConfirm } from "@/components/confirm-dialog";
import { FlowPanel, flowButton, flowPrimaryButton } from "@/components/flow/flow-layout";
import { copyTextKey, syncHeadline, type CopySyncState, type ImportedCopy } from "@/lib/outreach/copy-sync";
import type { SourceCopy } from "@/lib/outreach/source-copy";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const isMatch = (labels: string[]) => labels.length === 1 && labels[0] === "Matches";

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

  async function push() {
    if (!state || !fresh) return;
    const targets = state.campaigns.filter((c) => c.campaignId);
    const unconfirmed = state.status !== "confirmed" ? ` The client has NOT confirmed v${state.version} yet.` : "";
    const ok = await askConfirm(
      `Write copy v${state.version} into ${targets.length} Instantly ${targets.length === 1 ? "campaign" : "campaigns"} (${targets.map((c) => c.label).join(", ")})? ` +
        `${state.differing} ${state.differing === 1 ? "email changes" : "emails change"} in Instantly, as shown below. ` +
        `Investors who already had the first email get the new follow-up.${unconfirmed}`,
    );
    if (!ok) return;
    setBusy("push");
    setMessage(null);
    const r = await pushCopyToInstantlyAction(clientId, state.token);
    setBusy(null);
    if (!r.ok) return setMessage({ kind: "error", text: r.error });
    const o = r.outcome;
    setState(o.state);
    setFresh(true);
    const left = o.edited + o.unfilled;
    const text = [
      `Written to Instantly: ${o.written.join(", ") || "nothing"}.`,
      o.state.identical ? "Read back: identical." : `Read back: ${syncHeadline(o.state)}.`,
      o.note ? "" : `${o.refreshed} waiting ${o.refreshed === 1 ? "contact" : "contacts"} updated to the new copy${left ? `; ${left} left as they were (edited by hand, or a field has no value)` : ""}.`,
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
    setMessage({ kind: "ok", text: `v${version} is recorded as agreed. Check Against Instantly now: it also brings the waiting contacts to this version.` });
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
  const canPush = Boolean(shown && fresh && !dirty && !shown.draftDiffers && !shown.identical && shown.differing > 0 && shown.unread === 0);
  const headline = shown ? (shown.identical ? "Identical to Instantly" : syncHeadline(shown)) : stale ? "The emails changed since the last comparison: compare again" : "Not compared yet";

  return (
    <FlowPanel title="Instantly">
      <p className="text-body-sm text-secondary">Instantly should hold exactly the emails above, formatting included. Compare reads Instantly and shows any difference; Push writes these emails to Instantly.</p>
      <p className={`mt-sm text-body-sm ${shown ? (shown.identical ? "text-success" : "text-warning") : "text-muted"}`} role="status">
        {headline}
        {shown ? ` · ${fresh ? "compared" : "last compared"} ${when(shown.checkedAt)}` : ""}
      </p>

      <div className="mt-md flex flex-wrap gap-sm">
        <button type="button" className={flowButton} disabled={busy !== null || version === 0} onClick={() => void check()} title="Reads Instantly and compares it with the emails above. Changes nothing in Instantly.">
          {busy === "check" ? "Reading Instantly…" : "Compare With Instantly"}
        </button>
        <button
          type="button"
          className={flowPrimaryButton}
          disabled={busy !== null || !canPush}
          title={canPush ? "Shows a confirmation first" : dirty ? "Push these emails to the client's portal first" : "Compare first; the push opens when an email differs"}
          onClick={() => void push()}
        >
          {busy === "push" ? "Writing to Instantly…" : "Push to Instantly…"}
        </button>
      </div>
      {/* Always say why Push is closed, or that it is open. */}
      {version > 0 && !dirty ? (
        <p className="mt-sm text-body-sm text-secondary">
          {canPush
            ? "Push to Instantly is open: it writes the emails above over Instantly\u2019s, after a confirmation."
            : !shown
              ? "Push to Instantly is closed until you compare: click Compare With Instantly."
              : shown.identical
                ? "Nothing to push: Instantly already has exactly these emails."
                : shown.unread > 0
                  ? "Push to Instantly is closed: a campaign couldn\u2019t be read. Compare again."
                  : !fresh
                    ? "This is the last stored comparison. Click Compare With Instantly to open the push."
                    : "Nothing to push: this client has no Instantly campaign yet."}
        </p>
      ) : null}
      {version === 0 ? (
        <p className="mt-sm text-body-sm text-muted">Push the emails to the client&apos;s portal first (How to Push, on the left).</p>
      ) : dirty ? (
        <p className="mt-sm text-body-sm text-warning">
          These emails aren&apos;t in the client&apos;s portal yet. To send them: first push them to the client&apos;s portal (How to Push, on the left), then Push to Instantly here.
        </p>
      ) : status && status !== "confirmed" ? (
        <p className="mt-sm text-body-sm text-warning">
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

      {shown && shown.differing > 0 ? (
        <p className="mt-md text-body-sm text-secondary">
          Left: the emails above. Right: what Instantly holds now. <mark className="rounded-sm bg-[#F8DCDC] px-[2px] text-[#7A1F1F]">Red</mark> is only here,{" "}
          <mark className="rounded-sm bg-[#DDEFE2] px-[2px] text-[#1F4D2C]">green</mark> only in Instantly.
        </p>
      ) : null}
      {shown
        ? shown.campaigns.map((c) => {
            const differ = (c.emails ?? []).filter((e) => !isMatch(e.labels));
            const same = (c.emails ?? []).filter((e) => isMatch(e.labels)).map((e) => e.n);
            return (
              <div key={c.bucket} className="mt-md border-t border-border pt-sm">
                <p className="text-body-sm text-heading">{c.label}</p>
                {c.note ? <p className="text-body-sm text-muted">{c.note}</p> : null}
                {same.length ? <p className="text-body-sm text-muted">Identical: email {same.join(", ")}.</p> : null}
                {differ.map((e) => (
                  <EmailBlock key={e.n} e={e} looks />
                ))}
              </div>
            );
          })
        : null}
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
