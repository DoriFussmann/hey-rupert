"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { askConfirm } from "@/components/confirm-dialog";
import { Select } from "@/components/select";
import {
  buildAction,
  clientChoiceAction,
  confirmComparablesAction,
  proposeComparablesAction,
  researchDealsAction,
  saveProfileAction,
  setEngineAction,
  startRunAction,
  syncTecheuAction,
} from "./actions";

export const btn = "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-heading hover:bg-background disabled:opacity-50";
export const primary = "rounded-md bg-primary px-md py-sm text-body-sm text-surface hover:bg-primary-hover disabled:opacity-50";

export type Out = { ok: true; message: string } | { ok: false; error: string };
type Msg = { ok: boolean; text: string } | null;

/** What a press answered: green for done, red for refused (announced to screen readers). */
export function Note({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <p role={msg.ok ? "status" : "alert"} className={`mt-sm text-body-sm ${msg.ok ? "text-success" : "text-error"}`}>
      {msg.text}
    </p>
  );
}

export function useAction() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const run = (fn: () => Promise<Out>) =>
    start(async () => {
      setMsg(null);
      try {
        const r = await fn();
        setMsg(r.ok ? { ok: true, text: r.message } : { ok: false, text: r.error });
      } catch {
        // A request that ran out of time or lost its connection: the work may still have been saved.
        setMsg({ ok: false, text: "The request stopped before it answered. Reload the page to see what was saved, then press again if needed." });
      }
    });
  return { pending, run, note: <Note msg={msg} />, error: msg && !msg.ok ? <Note msg={msg} /> : null };
}

/** Picks the client; opens it at once (no second button). */
export function RunClientPicker({ clients, selectedId }: { clients: { id: string; name: string }[]; selectedId: string | null }) {
  const router = useRouter();
  return (
    <label className="flex w-full items-center gap-sm text-label uppercase tracking-label text-muted sm:w-96">
      Client
      <Select
        value={selectedId && clients.some((c) => c.id === selectedId) ? selectedId : ""}
        onChange={(e) => router.push(e.target.value ? `/admin/matching/new-engine?client=${encodeURIComponent(e.target.value)}` : "/admin/matching/new-engine")}
        className="normal-case tracking-normal !py-[6px]"
        wrapperClassName="!mt-0 flex-1"
      >
        <option value="">Choose a client…</option>
        {clients.map((c) => (
          <option key={c.id} value={c.id}>{c.name}</option>
        ))}
      </Select>
    </label>
  );
}

/** Starts a run. With a run in progress it asks first: the run in progress is set aside. */
export function StartRunButton({ clientId, clientName, hasRun }: { clientId: string; clientName: string; hasRun: boolean }) {
  const a = useAction();
  const start = async () => {
    if (hasRun && !(await askConfirm(`Start over for ${clientName}?\n\nThe run in progress is set aside (kept in the history, not deleted) and a new one starts at Step 1 from the client's current profile. Research already paid for in this run is not carried over.`, { confirmLabel: "Start Over" }))) return;
    a.run(() => startRunAction(clientId));
  };
  return (
    <div>
      <button className={hasRun ? btn : primary} disabled={a.pending} onClick={start}>
        {a.pending ? "Starting…" : hasRun ? "Start Over" : "Start a Run"}
      </button>
      {a.note}
    </div>
  );
}

export function EngineControls({ clientId, engine }: { clientId: string; engine: string }) {
  const a = useAction();
  return (
    <div>
      <div className="flex flex-wrap items-center gap-sm">
        <span className="text-body-sm text-secondary">Engine flag for this client: <span className="font-medium text-heading">{engine}</span></span>
        {engine !== "shadow" && (
          <button className={btn} disabled={a.pending} onClick={() => a.run(() => setEngineAction(clientId, "shadow"))}>Set to Shadow</button>
        )}
        {engine === "shadow" && (
          <button className={btn} disabled={a.pending} onClick={() => a.run(() => setEngineAction(clientId, "current"))}>Back to Current</button>
        )}
      </div>
      <p className="mt-xs text-body-sm text-muted">A label only, for now: every run on this page is internal whatever the flag says. Switching a client to &quot;new&quot; is not available yet.</p>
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
        <button className={btn} disabled={a.pending} onClick={() => a.run(() => onConfirm(text))}>{a.pending ? "Working…" : confirmLabel}</button>
      </div>
      {a.note}
    </div>
  );
}

export function ProfileJson({ runId, json }: { runId: string; json: string }) {
  return (
    <JsonStep
      label="The run's profile (vertical must be from the list, or approved; markets are taxonomy geography ids)"
      initial={json}
      confirmLabel="Confirm Profile From This JSON"
      onConfirm={(t) => saveProfileAction(runId, t, true)}
      rows={22}
    />
  );
}

/** Step 2's AI search. The main button until there is a proposal; after that a quiet "Find Again". */
export function FindComparables({ runId, hasProposal }: { runId: string; hasProposal: boolean }) {
  const a = useAction();
  const find = async () => {
    if (hasProposal && !(await askConfirm("Find comparables again?\n\nThe AI runs a new search (about $0.70) and its list replaces the one on screen, including any edits you made. If Step 2 was confirmed, it needs confirming again.", { confirmLabel: "Find Again" }))) return;
    a.run(() => proposeComparablesAction(runId));
  };
  return (
    <div>
      <button className={hasProposal ? btn : primary} disabled={a.pending} onClick={find}>
        {a.pending ? "Finding comparables… 1 to 2 minutes, keep this page open" : hasProposal ? "Find Again" : "Find Comparables"}
      </button>
      {!hasProposal && !a.pending && <p className="mt-xs text-body-sm text-muted">AI web research plus the Funds Database. About $0.70 a search.</p>}
      {a.note}
    </div>
  );
}

export function ComparablesJson({ runId, json }: { runId: string; json: string }) {
  return (
    <JsonStep
      label="Comparables: tiers 1 direct, 2 adjacent, 3 analog, 4 up/downstream"
      initial={json}
      confirmLabel="Confirm Comparables From This JSON"
      onConfirm={(t) => confirmComparablesAction(runId, t)}
    />
  );
}

/**
 * Step 3's research: every comparable, a few per request, until none is left
 * (direct competitors first). The page must stay open; a stop loses nothing,
 * and the button carries on from where it stopped.
 */
export function ResearchRounds({ runId, total, left, onRunning }: { runId: string; total: number; left: number; onRunning?: (running: boolean) => void }) {
  const [running, setRunningState] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const setRunning = (v: boolean) => {
    setRunningState(v);
    onRunning?.(v);
  };
  const researchAll = async () => {
    setRunning(true);
    setMsg(null);
    try {
      let before = left;
      for (let i = 0; i < 100; i += 1) {
        const r = await researchDealsAction(runId, 0);
        if (!r.ok) {
          setMsg({ ok: false, text: r.error });
          return;
        }
        if (!r.left) {
          setMsg({ ok: true, text: r.message });
          return;
        }
        // A request that got no company done (each one failed) stops here: pressing on would pay for the same failures again.
        if (r.left >= before) {
          setMsg({ ok: false, text: `${r.message} Stopped: the last request finished no company. Press again to retry, or confirm the rounds found so far.` });
          return;
        }
        setMsg({ ok: true, text: r.message });
        before = r.left;
      }
    } catch {
      setMsg({ ok: false, text: "The request stopped before it answered. Nothing paid for is lost: reload the page, then press Research Rounds to carry on." });
    } finally {
      setRunning(false);
    }
  };
  const researched = total - left;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-sm">
        {left > 0 ? (
          <button className={primary} disabled={running} onClick={researchAll}>
            {running ? "Researching… keep this page open" : researched > 0 ? `Research the Remaining ${left}` : "Research Rounds"}
          </button>
        ) : null}
        <span className="text-body-sm text-secondary">
          {researched} of {total} companies researched{left === 0 ? ". All done." : running ? "." : ". Direct competitors go first; a stop loses nothing."}
        </span>
      </div>
      {running && !msg && <p className="mt-sm text-body-sm text-secondary">The first answer takes 1 to 3 minutes. The count above moves as companies finish.</p>}
      <Note msg={msg} />
    </div>
  );
}

export function BuildButton({ runId, built }: { runId: string; built: boolean }) {
  const a = useAction();
  return (
    <div>
      <button className={built ? btn : primary} disabled={a.pending} onClick={() => a.run(() => buildAction(runId))}>
        {a.pending ? "Building… up to a minute" : built ? "Rebuild the List" : "Build the List"}
      </button>
      {built && !a.pending && <span className="ml-sm text-body-sm text-muted">Rebuild after changing the profile or the Funds Database. Removals and bring-backs are kept.</span>}
      {a.note}
    </div>
  );
}

export function ChoiceButton({ runId, firmId, choice, label }: { runId: string; firmId: string; choice: "bring_back" | "undo_bring_back" | "remove" | "undo_remove"; label: string }) {
  const a = useAction();
  return (
    <span>
      <button className="text-body-sm text-secondary underline disabled:opacity-50" disabled={a.pending} onClick={() => a.run(() => clientChoiceAction(runId, firmId, choice))}>{a.pending ? "Rebuilding…" : label}</button>
      {a.error}
    </span>
  );
}

export function SourcesControls({ techeu }: { techeu: string }) {
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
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
    } catch {
      setMsg({ ok: false, text: "The sync stopped before it answered. Press Sync Tech.eu to carry on." });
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
      <p className="mt-xs text-body-sm text-muted">A free copy of European funding rounds that Step 3 reads before paying for AI research. Sync it now and then; a run doesn&apos;t need it.</p>
      <Note msg={msg} />
    </div>
  );
}
