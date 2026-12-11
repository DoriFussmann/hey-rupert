"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { acceptShortfallAction, confirmStepAction, continueStageAction, runStepAction, setDayChoiceAction, startOverAction, syncLoadedAction } from "@/app/admin/readiness-actions";
import { StepView } from "@/app/admin/readiness/step-views";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import { monthDay } from "@/lib/outreach/readiness";
import {
  GROUPS,
  GUIDED_STEPS,
  STARTED_STEPS,
  canConfirm,
  chunkDecision,
  isAutoStep,
  isAvailable,
  shouldAutoCompute,
  redoLoses,
  displayNo,
  inFlowOrder,
  leadPrep,
  replaceComplete,
  REPLACE_STEP,
  stepOrder,
  verifyComplete,
  VERIFY_STEP,
  stepStatus,
  stepTitle,
  DEFAULT_ACCEPT_REASON,
  type StepStatus,
} from "@/lib/outreach/readiness-flow";
import type { GuidedView } from "@/lib/outreach/readiness-server";
import type { CellState } from "@/lib/outreach/war-room";

/** The page refreshes this often while a lead stage is working. */
const POLL_MS = 2_000;
/** After starting a chunk, wait this long for its lock to show before starting another. */
const KICK_GAP_MS = 15_000;

const STATUS_TEXT: Record<StepStatus, string> = {
  locked: "Locked",
  unavailable: "Not available yet",
  ready: "Ready",
  running: "Running",
  needs_you: "Needs you",
  confirmed: "Confirmed",
};

const STATUS_ICON: Record<StepStatus, CellState> = { locked: "na", unavailable: "na", ready: "pending", running: "pending", needs_you: "watch", confirmed: "ok" };

const when = (at: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(at));

const button =
  "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:cursor-not-allowed disabled:opacity-40";
const quiet = "text-[13px] text-secondary underline-offset-2 hover:text-heading hover:underline disabled:opacity-40";
const primary = "rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-40";

export function GuidedFlow({ view, choices, initialStep }: { view: GuidedView; choices: { weekStart: string; label: string }[]; initialStep: number }) {
  const router = useRouter();
  const [selected, setSelected] = useState(initialStep);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "note" | "error"; text: string } | null>(null);
  const [warning, setWarning] = useState<{ kind: "redo"; n: number; loses: number[] } | { kind: "startOver" } | null>(null);
  // Auto steps computed since the page opened them (so an error shows a Retry instead of looping).
  const tried = useRef(new Set<string>());
  const lastKick = useRef(0);
  // During the nightly check's window the page waits until this time before asking again.
  const [blockedUntil, setBlockedUntil] = useState<number | null>(view.nightly?.retryAt ?? null);
  const [, setTick] = useState(0);
  const { flow, weekStart } = view;
  const scopeIds = view.clients.map((c) => c.id);

  const prepClients = view.clients.map((c) => ({ id: c.id, target: view.prep[c.id]?.target ?? 0, exhausted: Boolean(view.prep[c.id]?.exhausted) }));
  const complete = (n: number) =>
    n === VERIFY_STEP ? verifyComplete(view.leads, flow.held, scopeIds) : n === REPLACE_STEP ? replaceComplete(view.leads, prepClients, flow.held, scopeIds) : true;
  const statusOf = (n: number) => stepStatus(flow, n, { complete: complete(n) });
  const runningStage = statusOf(VERIFY_STEP) === "running" ? VERIFY_STEP : statusOf(REPLACE_STEP) === "running" ? REPLACE_STEP : null;
  // Replacements with nothing to replace for any client: it only needs Confirm (run and confirmed in one click).
  const nothingToReplace = view.clients
    .filter((c) => !c.held)
    .every((c) => leadPrep(view.leads.filter((l) => l.clientId === c.id), { target: view.prep[c.id]?.target ?? 0 }).need.length === 0);
  const lastChunk = runningStage ? ((view.weekResults[`chunk${runningStage}`] as { at: string; changed: number } | undefined) ?? null) : null;
  const decision = chunkDecision({
    running: runningStage != null,
    locked: view.lock != null,
    blockedUntil,
    now: Date.now(),
    ranAt: runningStage ? flow.ran[runningStage]?.at ?? null : null,
    lastChunk,
  });
  // Refresh every 2 s while a chunk works or the next one is due; slow down while waiting out the nightly window.
  const following = view.lock != null || decision === "continue";
  const waiting = decision === "wait" && !view.lock;

  useEffect(() => {
    if (!following && !waiting) return;
    const timer = setInterval(() => {
      if (following) router.refresh();
      else setTick((t) => t + 1);
    }, following ? POLL_MS : 30_000);
    return () => clearInterval(timer);
  }, [following, waiting, router]);
  useEffect(() => {
    if (decision !== "continue" || runningStage == null || Date.now() - lastKick.current < KICK_GAP_MS) return;
    lastKick.current = Date.now();
    continueStageAction(weekStart, runningStage).then((res) => {
      if (res.ok) return;
      if ("retryAt" in res) setBlockedUntil(res.retryAt);
      setMessage({ kind: "error", text: res.error });
    });
  }, [decision, runningStage, view, weekStart]);

  async function act(key: string, fn: () => Promise<{ ok: true; note?: string } | { ok: false; error: string }>, done?: string, onOk?: () => void) {
    setBusy(key);
    setMessage(null);
    setWarning(null);
    try {
      const res = await fn();
      if (res.ok) {
        // Saved, with something to know (a choice that couldn't apply, a clean-up that failed): shown, not an error.
        if (res.note) setMessage({ kind: "note", text: res.note });
        else if (done) setMessage({ kind: "ok", text: done });
        onOk?.();
        router.refresh();
      } else setMessage({ kind: "error", text: res.error });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't work. Try again." });
    } finally {
      setBusy(null);
    }
  }

  const run = (n: number) => {
    if (n === VERIFY_STEP || n === REPLACE_STEP) lastKick.current = Date.now();
    return act(`run-${n}`, () => runStepAction(weekStart, n));
  };
  const askRun = (n: number) => {
    const loses = redoLoses(flow, n);
    const laterRan = Object.keys(flow.ran).map(Number).filter((k) => stepOrder(k) > stepOrder(n));
    // Step 17 writes to Instantly: always asked first.
    // Refreshing a read-only step that nothing later depends on yet loses nothing: no question asked.
    const harmless = isAutoStep(n) && loses.length === 0 && laterRan.length === 0;
    if (!harmless && (n === 17 || loses.length || laterRan.length || flow.ran[n])) setWarning({ kind: "redo", n, loses: inFlowOrder(Array.from(new Set([...loses, ...laterRan, n]))) });
    else void run(n);
  };

  const status = statusOf(selected);
  // An auto step's "generation": the last confirmation before it, so it computes again after an earlier step is redone.
  const previous = GUIDED_STEPS.filter((st) => stepOrder(st.n) < stepOrder(selected) && isAvailable(st.n)).pop();
  const autoKey = `${weekStart}:${selected}:${previous ? flow.confirmed[previous.n]?.at ?? "" : ""}`;
  useEffect(() => {
    if (!shouldAutoCompute({ n: selected, status, tried: tried.current.has(autoKey), busy: Boolean(busy), locked: view.lock != null })) return;
    tried.current.add(autoKey);
    void run(selected);
    // run is stable enough for this: it only reads the current week and step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoKey, selected, status, busy, view.lock]);
  // The sending-side checks (inbox, bounce rate, campaign, copy) are pure reads of the moment: when one
  // is opened unconfirmed with nothing run after it, it is read again, once per page load, so the admin
  // never looks at a stale result.
  const freshKey = `${autoKey}:fresh`;
  const laterRanNow = Object.keys(flow.ran).map(Number).some((k) => stepOrder(k) > stepOrder(selected));
  useEffect(() => {
    if (![12, 13, 14, 15, 16].includes(selected)) return;
    if (!flow.ran[selected] || flow.confirmed[selected] || laterRanNow || busy || view.lock != null) return;
    if (tried.current.has(freshKey) || tried.current.has(autoKey)) return;
    tried.current.add(freshKey);
    void run(selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freshKey, selected, busy, view.lock, laterRanNow]);
  const autoFailed = isAutoStep(selected) && status === "ready" && tried.current.has(autoKey) && !busy;
  const retry = () => {
    tried.current.delete(autoKey);
    void run(selected);
  };
  const onDayChoice = (clientId: string, day: string, sending: boolean) => act(`day-${clientId}-${day}`, () => setDayChoiceAction(weekStart, clientId, day, sending));
  // Step 5's Sync: the list is shown before anything changes; the server checks each contact again.
  const onSync = (clientId: string, company: string, contacts: { id: string; name: string; email: string }[]) => {
    const list = contacts.map((x) => `• ${x.name} (${x.email})`).join("\n");
    if (!window.confirm(`${company}: put ${contacts.length === 1 ? "this contact" : `these ${contacts.length} contacts`} back in the queue? They aren't in Instantly and were never sent; their verification is kept.\n\n${list}`)) return;
    void act(`sync-${clientId}`, () => syncLoadedAction(weekStart, clientId, contacts.map((x) => x.id)));
  };
  // Step 6: accept a client's shortfall (a reason is asked, the default offered), or undo it.
  const onAccept = (clientId: string, company: string, accept: boolean) => {
    let reason: string | undefined;
    if (accept) {
      const typed = window.prompt(`${company}: accept the shortfall for this week? It turns amber and doesn't block Confirm; the push simply has fewer leads.\n\nReason:`, DEFAULT_ACCEPT_REASON);
      if (typed == null) return;
      reason = typed;
    } else if (!window.confirm(`${company}: undo the accepted shortfall? It is red again, and blocks Confirm.`)) return;
    void act(`accept-${clientId}`, () => acceptShortfallAction(weekStart, clientId, accept, reason));
  };
  const weekIndex = choices.findIndex((c) => c.weekStart === weekStart);
  const gate = canConfirm(flow, selected, { states: view.clientStates[selected] ?? {}, complete: complete(selected), names: Object.fromEntries(view.clients.map((c) => [c.id, c.company])) });
  const locked = Boolean(busy) || view.lock != null;

  // Nothing to replace: record the step as run (its cells say so) and confirm it.
  const confirmNothingToReplace = () =>
    act(`run-${REPLACE_STEP}`, async () => {
      const ran = await runStepAction(weekStart, REPLACE_STEP);
      if (!ran.ok) return ran;
      return confirmStepAction(weekStart, REPLACE_STEP);
    }, undefined, () => {
      const next = GUIDED_STEPS.find((st) => stepOrder(st.n) > stepOrder(REPLACE_STEP) && isAvailable(st.n));
      if (next) setSelected(next.n);
    });

  const confirm = () =>
    act(`confirm-${selected}`, () => confirmStepAction(weekStart, selected), selected === 19 ? `Sent to ${view.adminTo.join(", ") || "the admin address"}.` : undefined, () => {
      // Confirmed: on to the next step.
      const next = GUIDED_STEPS.find((st) => stepOrder(st.n) > stepOrder(selected) && isAvailable(st.n));
      if (next) setSelected(next.n);
    });

  return (
    <div className="grid gap-lg lg:grid-cols-4">
      <aside aria-label="Steps" className="min-w-0 lg:col-span-1">
        <p className="text-label uppercase tracking-label text-secondary">Weekly Readiness</p>
        <h1 className="mt-xs text-h2 font-light">Week of {monthDay(weekStart)}</h1>

        {flow.notice ? (
          <p role="status" className="mt-md text-body-sm text-[#7A4E10]">
            {flow.notice}
          </p>
        ) : null}

        {view.errors.length ? (
          <p role="alert" className="mt-md text-body-sm text-error">
            Couldn&apos;t load: {view.errors.join("; ")}
          </p>
        ) : null}

        <section aria-label="This step" className="mt-md rounded-card border border-border bg-surface p-md shadow-sm lg:sticky lg:top-md lg:z-10">
          {/* One row: the step and its state on the left, its main action on the right; quiet links beneath. */}
          <div className="flex items-start justify-between gap-sm">
            <div className="min-w-0">
              <h2 className="text-h4">
                <span className="font-mono text-secondary">{displayNo(selected)}</span> {stepTitle(selected)}
              </h2>
              <p className="mt-xs text-[13px] text-secondary">
                {busy === `run-${selected}` ? (STARTED_STEPS[selected] ? "Starting…" : "Computing…") : STATUS_TEXT[status]}
                {flow.confirmed[selected] ? ` · confirmed ${when(flow.confirmed[selected].at)}${flow.confirmed[selected].by ? ` by ${flow.confirmed[selected].by}` : ""}` : ""}
              </p>
            </div>
            <div className="flex flex-none items-center gap-xs">
              {status === "unavailable" || status === "locked" ? null : selected === REPLACE_STEP && !flow.ran[selected] && nothingToReplace ? (
                <button type="button" className={primary} disabled={locked} onClick={() => confirmNothingToReplace()}>
                  {busy === `run-${selected}` ? "Confirming…" : "Confirm"}
                </button>
              ) : STARTED_STEPS[selected] && !flow.ran[selected] ? (
                <button type="button" className={primary} disabled={locked} onClick={() => askRun(selected)}>
                  {busy === `run-${selected}` ? "Starting…" : STARTED_STEPS[selected]}
                </button>
              ) : status !== "confirmed" ? (
                <button type="button" className={primary} disabled={locked || !gate.ok} onClick={() => confirm()}>
                  {busy === `confirm-${selected}` ? (selected === 19 ? "Sending…" : "Confirming…") : selected === 19 ? "Send Summary" : "Confirm"}
                </button>
              ) : null}
            </div>
          </div>
          {status === "unavailable" ? (
            <p className="mt-xs text-body-sm text-secondary">Not available.</p>
          ) : status === "locked" ? (
            <p className="mt-xs text-body-sm text-secondary">Confirm the steps before this one first.</p>
          ) : (
            <div className="mt-xs flex flex-wrap items-center gap-md">
              {autoFailed ? (
                <button type="button" className={quiet} disabled={locked} onClick={retry}>
                  Retry
                </button>
              ) : STARTED_STEPS[selected] && flow.ran[selected] ? (
                <button type="button" className={quiet} disabled={locked} onClick={() => askRun(selected)}>
                  {selected === VERIFY_STEP ? "Retry failed" : selected === REPLACE_STEP ? "Replace again" : "Re-do"}
                </button>
              ) : !STARTED_STEPS[selected] && flow.ran[selected] ? (
                <button type="button" className={quiet} disabled={locked} onClick={() => askRun(selected)}>
                  {status === "confirmed" ? "Change" : "Refresh"}
                </button>
              ) : null}
              {selected === 1 ? (
                <button type="button" className={quiet} disabled={locked} onClick={() => setWarning({ kind: "startOver" })}>
                  Start over
                </button>
              ) : null}
            </div>
          )}
          {status !== "unavailable" && status !== "locked" && status !== "confirmed" && !gate.ok && flow.ran[selected] ? <p className="mt-sm text-[13px] text-[#7A4E10]">{gate.reason}</p> : null}
          {view.lock ? <p className="mt-sm text-[13px] text-secondary">A check is running (started {when(view.lock.startedAt ?? new Date().toISOString())}). The page follows it.</p> : null}
          {decision === "stalled" && runningStage === selected ? (
            <p role="alert" className="mt-sm text-[13px] text-error">
              No progress: the last chunk changed no lead. Click Re-do or check the errors.
              {(view.weekResults[`chunk${selected}`] as { errors?: string[] } | undefined)?.errors?.length ? ` ${(view.weekResults[`chunk${selected}`] as { errors: string[] }).errors[0]}` : ""}
            </p>
          ) : null}
          {view.nightly && [7, VERIFY_STEP, REPLACE_STEP, 11, 17].includes(selected) ? <p className="mt-sm text-[13px] text-[#7A4E10]">{view.nightly.reason} The page picks up again on its own.</p> : null}
          {warning?.kind === "redo" ? (
            <div role="alertdialog" aria-label="Re-do this step" className="mt-sm rounded-md border border-warning/40 bg-background p-sm text-[13px]">
              <p className="text-heading">
                {warning.n === 17 && !flow.ran[17]
                  ? "This pushes the week's verified leads to Instantly, for every client sending this week. A day whose full pace waits for Go Live is loaded at today's cap; the rest wait for the evening push after approval. A push can't be undone."
                  : `${isAutoStep(warning.n) ? "Computing" : "Re-doing"} step ${displayNo(warning.n)} again clears ${warning.loses.filter((k) => k !== warning.n && isAvailable(k)).length ? `steps ${warning.loses.filter((k) => k !== warning.n && isAvailable(k)).map(displayNo).join(", ")}` : "its confirmation"}: they need to be confirmed again.`}
                {warning.n === VERIFY_STEP ? " Only leads that errored are checked again; a lead that passed never is." : ""}
                {warning.n === REPLACE_STEP ? " Replacements that errored are checked again and the pipeline is read afresh; a lead that passed is never touched." : ""}
                {warning.n === 17 && flow.ran[17] ? " Only leads not in Instantly yet are pushed; nothing goes twice." : ""}
                {stepOrder(warning.n) < stepOrder(17) && flow.ran[17] ? " Leads already pushed stay in Instantly: a push can't be undone. Running Push to Instantly again pushes only what isn't in yet." : ""}
              </p>
              <div className="mt-sm flex gap-sm">
                <button type="button" className={primary} onClick={() => run(warning.n)}>
                  {warning.n === 17 && !flow.ran[17] ? "Push to Instantly" : isAutoStep(warning.n) ? "Go ahead" : warning.n === VERIFY_STEP ? "Retry failed" : warning.n === REPLACE_STEP ? "Replace again" : `Re-do step ${displayNo(warning.n)}`}
                </button>
                <button type="button" className={button} onClick={() => setWarning(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
          {warning?.kind === "startOver" ? (
            <div role="alertdialog" aria-label="Start over" className="mt-sm rounded-md border border-warning/40 bg-background p-sm text-[13px]">
              <p className="text-heading">Start this week over? Every step is un-confirmed and computed again. The day choices stay.</p>
              <div className="mt-sm flex gap-sm">
                <button type="button" className={primary} onClick={() => act("startOver", () => startOverAction(weekStart), undefined, () => setSelected(1))}>
                  Start over
                </button>
                <button type="button" className={button} onClick={() => setWarning(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
          {message ? (
            <p role={message.kind === "error" ? "alert" : "status"} className={`mt-sm text-[13px] ${message.kind === "error" ? "text-error" : message.kind === "note" ? "text-[#7A4E10]" : "text-secondary"}`}>
              {message.text}
            </p>
          ) : null}
        </section>

        <ol className="mt-md rounded-card border border-border bg-surface py-xs">
          {Object.keys(GROUPS).map((g) => (
            <li key={g}>
              <p className="px-md pb-[2px] pt-sm text-label uppercase tracking-label text-muted">
                {g}. {GROUPS[g]}
              </p>
              <ol>
                {GUIDED_STEPS.filter((st) => st.group === g && isAvailable(st.n)).map((st) => {
                  const st2 = statusOf(st.n);
                  const isSel = st.n === selected;
                  return (
                    <li key={st.n}>
                      <button
                        type="button"
                        onClick={() => setSelected(st.n)}
                        aria-current={isSel ? "step" : undefined}
                        className={`flex w-full items-center gap-sm px-md py-[6px] text-left text-body-sm ${isSel ? "bg-background" : "hover:bg-background"} ${st2 === "locked" || st2 === "unavailable" ? "text-muted" : "text-heading"}`}
                      >
                        <span className="w-[22px] flex-none font-mono text-[12px] text-secondary">{displayNo(st.n)}</span>
                        <span className="min-w-0 flex-1 truncate">{st.title}</span>
                        <span className="inline-flex flex-none items-center gap-xs text-[12px] text-secondary">
                          {st2 === "confirmed" && flow.confirmed[st.n] ? when(flow.confirmed[st.n].at) : STATUS_TEXT[st2]}
                          <StateIcon state={st2 === "needs_you" && view.states[st.n] === "problem" ? "problem" : STATUS_ICON[st2]} size={14} />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </li>
          ))}
        </ol>
      </aside>

      <section aria-label={`Step ${selected} result`} className="min-w-0 lg:col-span-3">
        <StepView
          n={selected}
          view={view}
          busy={Boolean(busy) || view.lock != null}
          onDayChoice={onDayChoice}
          onSync={onSync}
          onAccept={onAccept}
          weekNav={{ prev: weekIndex > 0 ? choices[weekIndex - 1] : null, next: weekIndex >= 0 && weekIndex < choices.length - 1 ? choices[weekIndex + 1] : null }}
        />
      </section>
    </div>
  );
}
