"use client";

import { useState, useTransition } from "react";
import {
  buildAction,
  clientChoiceAction,
  confirmComparablesAction,
  confirmDealsAction,
  proposeComparablesAction,
  researchDealsAction,
  saveProfileAction,
  setEngineAction,
  startRunAction,
  syncTecheuAction,
} from "./actions";

const btn = "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-heading hover:bg-surface-muted disabled:opacity-50";
const primary = "rounded-md bg-heading px-md py-sm text-body-sm text-surface disabled:opacity-50";

type Out = { ok: true; message: string } | { ok: false; error: string };

function useAction() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = (fn: () => Promise<Out>) =>
    start(async () => {
      const r = await fn();
      setMsg(r.ok ? { ok: true, text: r.message } : { ok: false, text: r.error });
    });
  const note = msg ? <p className={`mt-sm text-body-sm ${msg.ok ? "text-secondary" : "text-red-700"}`}>{msg.text}</p> : null;
  return { pending, run, note };
}

export function EngineControls({ clientId, engine }: { clientId: string; engine: string }) {
  const a = useAction();
  return (
    <div>
      <div className="flex flex-wrap items-center gap-sm">
        <span className="text-body-sm text-secondary">Engine: <b className="text-heading">{engine}</b></span>
        {engine !== "shadow" && (
          <button className={btn} disabled={a.pending} onClick={() => a.run(() => setEngineAction(clientId, "shadow"))}>Set to Shadow</button>
        )}
        {engine === "shadow" && (
          <button className={btn} disabled={a.pending} onClick={() => a.run(() => setEngineAction(clientId, "current"))}>Back to Current</button>
        )}
        <button className={primary} disabled={a.pending} onClick={() => a.run(() => startRunAction(clientId))}>Start a New Run</button>
      </div>
      {a.note}
    </div>
  );
}

export function JsonStep({
  label,
  initial,
  saveLabel,
  onSave,
  confirmLabel,
  onConfirm,
  rows = 16,
}: {
  label: string;
  initial: string;
  saveLabel?: string;
  onSave?: (json: string) => Promise<Out>;
  confirmLabel: string;
  onConfirm: (json: string) => Promise<Out>;
  rows?: number;
}) {
  const [text, setText] = useState(initial);
  const a = useAction();
  return (
    <div>
      <label className="text-body-sm text-secondary">{label}</label>
      <textarea className="mt-xs w-full rounded-md border border-border bg-surface p-sm font-mono text-[12px]" rows={rows} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="mt-sm flex gap-sm">
        {onSave && (
          <button className={btn} disabled={a.pending} onClick={() => a.run(() => onSave(text))}>{saveLabel ?? "Save"}</button>
        )}
        <button className={primary} disabled={a.pending} onClick={() => a.run(() => onConfirm(text))}>{confirmLabel}</button>
      </div>
      {a.note}
    </div>
  );
}

export function ProfileStep({ runId, json }: { runId: string; json: string }) {
  return (
    <JsonStep
      label="The run's profile (vertical must be from the list, or approved; markets are taxonomy geography ids)"
      initial={json}
      saveLabel="Save"
      onSave={(t) => saveProfileAction(runId, t, false)}
      confirmLabel="Confirm Step 1"
      onConfirm={(t) => saveProfileAction(runId, t, true)}
      rows={22}
    />
  );
}

export function ComparablesStep({ runId, json, hasProposal }: { runId: string; json: string; hasProposal: boolean }) {
  const a = useAction();
  return (
    <div className="space-y-md">
      <div>
        <button className={btn} disabled={a.pending} onClick={() => a.run(() => proposeComparablesAction(runId))}>
          {hasProposal ? "Propose Again (AI + database)" : "Propose Comparables (AI + database)"}
        </button>
        {a.note}
      </div>
      {hasProposal && (
        <JsonStep
          label="Comparables: edit tiers (1 direct, 2 adjacent, 3 analog, 4 up/downstream), remove or add, then confirm"
          initial={json}
          confirmLabel="Confirm Step 2"
          onConfirm={(t) => confirmComparablesAction(runId, t)}
        />
      )}
    </div>
  );
}

export function DealsStep({ runId, json, hasProposal }: { runId: string; json: string; hasProposal: boolean }) {
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Researches every comparable, a few per request, until none is left (direct competitors first). Keep the page open.
  const researchAll = async () => {
    setRunning(true);
    try {
      for (let i = 0; i < 100; i += 1) {
        const r = await researchDealsAction(runId, 0);
        if (!r.ok) {
          setMsg({ ok: false, text: r.error });
          return;
        }
        setMsg({ ok: true, text: r.message });
        if (!r.left) return;
      }
    } finally {
      setRunning(false);
    }
  };
  return (
    <div className="space-y-md">
      <div className="flex flex-wrap items-center gap-sm">
        <button className={btn} disabled={running} onClick={researchAll}>{running ? "Researching… keep this page open" : "Research All Rounds"}</button>
        <span className="text-body-sm text-secondary">Direct competitors first; companies already researched are skipped, so it can be pressed again after a stop.</span>
      </div>
      {msg && <p className={`text-body-sm ${msg.ok ? "text-secondary" : "text-red-700"}`}>{msg.text}</p>}
      {hasProposal && !running && (
        <JsonStep
          label="Researched rounds: fix or remove rows, then confirm (writes to the Funds Database through Add a Deal and publishes this run's batches)"
          initial={json}
          confirmLabel="Confirm Step 3 and Publish"
          onConfirm={(t) => confirmDealsAction(runId, t)}
        />
      )}
    </div>
  );
}

export function BuildButton({ runId }: { runId: string }) {
  const a = useAction();
  return (
    <div>
      <button className={primary} disabled={a.pending} onClick={() => a.run(() => buildAction(runId))}>Build List and Plan (Steps 4–9)</button>
      {a.note}
    </div>
  );
}

export function ChoiceButton({ runId, firmId, choice, label }: { runId: string; firmId: string; choice: "bring_back" | "undo_bring_back" | "remove" | "undo_remove"; label: string }) {
  const a = useAction();
  return (
    <span>
      <button className="text-body-sm text-secondary underline disabled:opacity-50" disabled={a.pending} onClick={() => a.run(() => clientChoiceAction(runId, firmId, choice))}>{label}</button>
      {a.note}
    </span>
  );
}

export function SourcesControls({ techeu }: { techeu: string }) {
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // One press reads what fits in one request; this keeps pressing until the copy is up to date or an error stops it.
  const syncAll = async () => {
    setRunning(true);
    try {
      // Keeps going until the copy is up to date; waits out Tech.eu's rate limit; stops on a real error.
      for (let i = 0; i < 500; i += 1) {
        const r = await syncTecheuAction();
        if (!r.ok) {
          setMsg({ ok: false, text: r.error });
          return;
        }
        setMsg({ ok: true, text: r.message });
        if (r.done) return;
        if (r.waitSeconds) await new Promise((res) => setTimeout(res, r.waitSeconds! * 1000));
      }
    } finally {
      setRunning(false);
    }
  };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-sm">
        <span className="text-body-sm text-secondary">Tech.eu Funding Explorer (CC BY 4.0): {techeu}</span>
        <button className={btn} disabled={running} onClick={syncAll}>{running ? "Syncing… keep this page open" : "Sync Tech.eu"}</button>
      </div>
      {msg && <p className={`mt-sm text-body-sm ${msg.ok ? "text-secondary" : "text-red-700"}`}>{msg.text}</p>}
    </div>
  );
}
